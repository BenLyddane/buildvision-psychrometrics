"""Shared REST/MCP execution, reproducible identities, and stateless chart links."""

import base64
import binascii
import hashlib
import json
import math
import zlib
from pathlib import Path
from typing import Literal
from xml.etree import ElementTree

import resvg_py
from pydantic import BaseModel, ConfigDict

from psychro.charts import chart_display_data, render_svg
from psychro.json_inputs import load_inputs
from psychro.process_visuals import build_process_diagrams, render_process_svg
from psychro.engine import (
    CalculationRequest,
    MixingRequest,
    ProcessRequest,
    calculate_process,
    mix_air,
    simulate_process,
)

VERSION = "1.0.0"
MAX_CHART_TOKEN_LENGTH = 16000
MAX_CHART_PAYLOAD_BYTES = 65536
FONT = Path(__file__).resolve().parent.parent / "data" / "fonts" / "Inter.ttf"
Mode = Literal["states", "process", "mixing"]
MODELS = {"states": CalculationRequest, "process": ProcessRequest, "mixing": MixingRequest}
CALCULATORS = {"states": calculate_process, "process": simulate_process, "mixing": mix_air}


class ChartEnvelope(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal["1.0.0"] = VERSION
    mode: Mode
    inputs: dict


def canonical_json(value: dict) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False)


def encode_chart(mode: Mode, inputs: BaseModel) -> tuple[str, str]:
    payload = canonical_json({"version": VERSION, "mode": mode, "inputs": inputs.model_dump(exclude_none=True)}).encode()
    token = base64.urlsafe_b64encode(payload).decode().rstrip("=")
    # Long, valid Unicode labels can exceed the URL ceiling after JSON escaping
    # and base64 encoding. Compress only oversized links so existing links and
    # calculation identities remain stable.
    if len(token) > MAX_CHART_TOKEN_LENGTH:
        token = "z." + base64.urlsafe_b64encode(zlib.compress(payload)).decode().rstrip("=")
    if len(token) > MAX_CHART_TOKEN_LENGTH or len(payload) > MAX_CHART_PAYLOAD_BYTES:
        raise ValueError("Chart URL exceeds the supported size.")
    return token, hashlib.sha256(payload).hexdigest()


def decode_chart(token: str) -> tuple[Mode, BaseModel]:
    if len(token) > MAX_CHART_TOKEN_LENGTH:
        raise ValueError("Chart URL exceeds the supported size.")
    try:
        compressed = token.startswith("z.")
        if compressed:
            token = token[2:]
        payload = base64.b64decode(token + "=" * (-len(token) % 4), altchars=b"-_", validate=True)
        if compressed:
            decoder = zlib.decompressobj()
            payload = decoder.decompress(payload, MAX_CHART_PAYLOAD_BYTES + 1)
            if (len(payload) > MAX_CHART_PAYLOAD_BYTES or not decoder.eof
                    or decoder.unused_data or decoder.unconsumed_tail):
                raise ValueError("Invalid compressed chart payload.")
        envelope = ChartEnvelope.model_validate(load_inputs(payload.decode("utf-8")))
        return envelope.mode, MODELS[envelope.mode].model_validate(envelope.inputs)
    except (ValueError, binascii.Error, zlib.error, RecursionError) as exc:
        raise ValueError("Invalid chart URL. Generate a new chart from the calculation tools.") from exc


def execute(mode: Mode, inputs: BaseModel, base_url: str = "", include_svg: bool = True) -> dict:
    result = CALCULATORS[mode](inputs)
    if any(segment.get("wheel") for segment in result.get("segments", [])):
        result.update(chart_display_data(result))
    if inputs.chart_options is not None:
        result["chart_options"] = inputs.chart_options.model_dump()
    token, digest = encode_chart(mode, inputs)
    result.update({
        "calculation_id": digest,
        "service_version": VERSION,
        "interactive_chart_url": f"{base_url.rstrip('/')}/charts/{token}",
        "chart_url": f"{base_url.rstrip('/')}/charts/{token}.svg",
        "chart_png_url": f"{base_url.rstrip('/')}/charts/{token}.png",
        "chart_png_hires_url": f"{base_url.rstrip('/')}/charts/{token}.png?scale=3",
        "report_url": f"{base_url.rstrip('/')}/charts/{token}.pdf",
        "slides_url": f"{base_url.rstrip('/')}/charts/{token}.pptx",
        "inputs": inputs.model_dump(exclude_none=True),
    })
    if include_svg:
        result["chart_svg"] = render_svg(result)
    diagrams = build_process_diagrams(result)
    if diagrams:
        result["process_diagrams"] = diagrams
        result["process_diagram_url"] = f"{base_url.rstrip('/')}/charts/{token}.process.svg"
        result["process_diagram_png_url"] = f"{base_url.rstrip('/')}/charts/{token}.process.png?scale=3"
        if include_svg:
            result["process_diagram_svg"] = render_process_svg(result)
        else:
            result["process_diagrams"] = [{key: value for key, value in diagram.items() if key != "svg"} for diagram in diagrams]
    return result


def png_geometry(svg: str, scale: int = 1) -> tuple[float, int, int]:
    """Return bounded raster zoom and pixel dimensions for a generated SVG."""
    # Enforce the raster cost ceiling at the shared boundary, including callers
    # outside REST/MCP parameter validation. Pixel memory grows as scale squared.
    if type(scale) is not int or not 1 <= scale <= 3:
        raise ValueError("PNG scale must be an integer from 1 to 3.")
    # Bound raster memory for tall, multi-step diagrams while retaining all steps.
    root = ElementTree.fromstring(svg)
    box = root.get("viewBox", "").split()
    if len(box) == 4:
        width, height = float(box[2]), float(box[3])
    else:
        width, height = float(root.get("width", 1)), float(root.get("height", 1))
    if not all(math.isfinite(value) and value > 0 for value in (width, height)):
        raise ValueError("SVG dimensions must be finite and positive.")
    zoom = min(scale, math.sqrt(24_000_000 / (width * height)))
    # resvg rounds each scaled dimension to the nearest pixel, with ties up.
    return zoom, max(1, math.floor(width * zoom + 0.5)), max(1, math.floor(height * zoom + 0.5))


def render_png(svg: str, scale: int = 1) -> bytes:
    zoom, _, _ = png_geometry(svg, scale)
    # Pin the font and renderer; do not depend on the host's installed fonts.
    return resvg_py.svg_to_bytes(
        svg_string=svg,
        zoom=zoom,
        skip_system_fonts=True,
        font_files=[str(FONT)],
        font_family="Inter",
        sans_serif_family="Inter",
        serif_family="Inter",
        monospace_family="Inter",
    )
