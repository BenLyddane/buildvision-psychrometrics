"""Hostile inputs must stay bounded and remain text throughout export rendering."""

import base64
import hashlib
from io import BytesIO
import json
import xml.etree.ElementTree as ET
import zlib
from zipfile import ZipFile

from pptx import Presentation
from pypdf import PdfReader
import pytest

from psychro.engine import CalculationRequest, ProcessRequest
from psychro.exports import render_report, render_slides
from psychro.service import (
    MAX_CHART_PAYLOAD_BYTES, MAX_CHART_TOKEN_LENGTH, canonical_json,
    decode_chart, encode_chart, execute, render_png,
)


@pytest.mark.parametrize("scale", [0, 4, 1000000, -1, 1.5, True, "3", float("inf")])
def test_raster_scale_ceiling_precedes_native_renderer(monkeypatch, scale):
    def forbidden(**kwargs):
        pytest.fail("Invalid scale reached the native raster renderer")

    monkeypatch.setattr("psychro.service.resvg_py.svg_to_bytes", forbidden)
    with pytest.raises(ValueError, match="integer from 1 to 3"):
        render_png("<svg/>", scale)


def test_oversized_chart_tokens_rejected_before_decoding(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("Oversized token reached base64 decoding")

    monkeypatch.setattr("psychro.service.base64.b64decode", forbidden)
    with pytest.raises(ValueError, match="supported size"):
        decode_chart("A" * 16001)


@pytest.mark.parametrize("inputs", [
    {"states": [{"dry_bulb": 25, "relative_humidity": 50}] * 13},
    {"states": [{"dry_bulb": float("inf"), "relative_humidity": 50}]},
    {"states": [{"dry_bulb": 25, "relative_humidity": 50}], "title": "x" * 101},
])
@pytest.mark.parametrize("compressed", [False, True])
def test_untrusted_chart_tokens_revalidate_calculation_limits(inputs, compressed):
    payload = json.dumps({"version": "1.0.0", "mode": "states", "inputs": inputs}).encode()
    token = base64.urlsafe_b64encode(zlib.compress(payload) if compressed else payload).decode().rstrip("=")
    if compressed:
        token = "z." + token
    with pytest.raises(ValueError, match="Invalid chart URL"):
        decode_chart(token)


def test_long_unicode_process_labels_produce_replayable_share_links():
    # All labels and the process chain are inside the public schema limits.
    label = "\U0001f321" * 64
    request = ProcessRequest(
        title="\U0001f321" * 100,
        initial={"dry_bulb": 25, "relative_humidity": 50, "label": label},
        steps=[{"kind": "wheel", "wheel_type": "dry", "sensible_effectiveness": 0,
                "exhaust": {"dry_bulb": 25, "relative_humidity": 50, "label": label},
                "label": label} for _ in range(11)],
    )
    original_payload = canonical_json({"version": "1.0.0", "mode": "process",
                                       "inputs": request.model_dump(exclude_none=True)}).encode()
    assert len(base64.urlsafe_b64encode(original_payload)) > MAX_CHART_TOKEN_LENGTH
    token, digest = encode_chart("process", request)
    assert len(token) <= MAX_CHART_TOKEN_LENGTH
    assert digest == hashlib.sha256(original_payload).hexdigest()
    mode, restored = decode_chart(token)
    assert mode == "process"
    assert restored == request


def test_existing_uncompressed_chart_links_and_identities_remain_stable():
    request = CalculationRequest(states=[{"dry_bulb": 25, "relative_humidity": 50}])
    payload = canonical_json({"version": "1.0.0", "mode": "states",
                              "inputs": request.model_dump(exclude_none=True)}).encode()
    token, digest = encode_chart("states", request)
    assert token == base64.urlsafe_b64encode(payload).decode().rstrip("=")
    assert digest == hashlib.sha256(payload).hexdigest()
    assert decode_chart(token) == ("states", request)


@pytest.mark.parametrize("compressed", [
    b"not zlib",
    zlib.compress(b"{}")[:-1],
    zlib.compress(b"{}") + b"trailing bytes",
    zlib.compress(b" " * (MAX_CHART_PAYLOAD_BYTES + 1)),
])
def test_compressed_chart_tokens_reject_malformed_or_oversized_payloads(compressed):
    token = "z." + base64.urlsafe_b64encode(compressed).decode().rstrip("=")
    with pytest.raises(ValueError, match="Invalid chart URL"):
        decode_chart(token)


def test_hostile_labels_remain_literal_and_xml_safe_in_exports():
    # The URL is deliberately inert. An injected image must never become an
    # export relationship or a ReportLab image instruction.
    label = '<img src="https://example.invalid/x"/>\x07\ufffe'
    result = execute("states", CalculationRequest(
        title="Air\x00process\uffff",
        states=[{"label": label, "dry_bulb": 25, "relative_humidity": 50}],
    ))
    svg = ET.fromstring(result["chart_svg"])
    assert not svg.findall(".//{http://www.w3.org/2000/svg}image")
    pdf = PdfReader(BytesIO(render_report(result)))
    text = " ".join(page.extract_text() for page in pdf.pages)
    assert '<img src="https://example.invalid/x"/>' in text
    slides = render_slides(result)
    deck = Presentation(BytesIO(slides))
    text = "\n".join(cell.text for slide in deck.slides for shape in slide.shapes
                     if shape.has_table for row in shape.table.rows for cell in row.cells)
    assert '<img src="https://example.invalid/x"/>��' in text
    with ZipFile(BytesIO(slides)) as archive:
        for name in archive.namelist():
            if name.endswith(".rels"):
                relationships = ET.fromstring(archive.read(name))
                assert all(node.attrib.get("Target") != "https://example.invalid/x"
                           for node in relationships)
