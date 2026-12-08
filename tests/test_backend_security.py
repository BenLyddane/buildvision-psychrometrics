"""Hostile inputs must stay bounded and remain text throughout export rendering."""

import base64
from io import BytesIO
import json
import xml.etree.ElementTree as ET
from zipfile import ZipFile

from pptx import Presentation
from pypdf import PdfReader
import pytest

from psychro.engine import CalculationRequest
from psychro.exports import render_report, render_slides
from psychro.service import decode_chart, execute, render_png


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
def test_untrusted_chart_tokens_revalidate_calculation_limits(inputs):
    payload = json.dumps({"version": "1.0.0", "mode": "states", "inputs": inputs})
    token = base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")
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
