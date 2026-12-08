"""Physical process diagrams survive each public export and MCP boundary."""

import asyncio
import base64
from io import BytesIO
import json
from xml.etree import ElementTree

from mcp.server.fastmcp.exceptions import ToolError
from PIL import Image
from pptx import Presentation
from pypdf import PdfReader
import pytest

from psychro.engine import ProcessRequest
from psychro.equation_calculators import CALCULATORS, calculate_equation
from psychro.exports import render_report, render_slides
from psychro.mcp_server import mcp
from psychro.service import execute


WHEEL = {
    "units": "SI", "dry_air_mass_flow": 1.2,
    "initial": {"label": "Outdoor supply", "dry_bulb": 35, "relative_humidity": 50},
    "steps": [{"kind": "wheel", "wheel_type": "enthalpy", "sensible_effectiveness": .75,
               "latent_effectiveness": .65, "exhaust_flow_ratio": .8,
               "exhaust": {"label": "Return exhaust", "dry_bulb": 24, "relative_humidity": 45}}],
}


@pytest.fixture(autouse=True)
def public_origin(monkeypatch):
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://example.test")


def call(name, **arguments):
    return asyncio.run(mcp.call_tool(name, arguments))


def equation_request(identifier="enthalpy-wheel"):
    calculator = next(item for item in CALCULATORS if item["id"] == identifier)
    return {"calculator_id": identifier,
            "inputs": {field["key"]: field["default"] for field in calculator["inputs"]}}


def test_mcp_process_images_and_text_describe_the_same_streams():
    response = call("simulate_process", request=WHEEL)
    assert [item.type for item in response.content] == ["text", "image", "image"]
    result = response.structuredContent
    assert json.loads(response.content[0].text) == result
    assert "process_diagram_svg" not in result
    assert "svg" not in result["process_diagrams"][0]
    assert len(result["process_diagrams"][0]["streams"]) == 4
    assert result["process_diagrams"][0]["equations"]
    assert result["process_diagram_url"].endswith(".process.svg")
    image = Image.open(BytesIO(base64.b64decode(response.content[1].data)))
    assert image.width >= 1000 and image.height >= 500
    text_only = call("simulate_process", request=WHEEL, include_image=False)
    assert [item.type for item in text_only.content] == ["text"]
    assert text_only.structuredContent == result


@pytest.mark.parametrize("format", ["svg", "png"])
def test_mcp_process_exports_embed_the_same_diagram_as_the_link(format):
    response = call("export_calculation", mode="process", request=WHEEL,
                    format=format, visual="process", scale=2, include_file=True)
    result = execute("process", ProcessRequest.model_validate(WHEEL), "https://example.test")
    metadata = response.structuredContent
    assert metadata["visual"] == "process"
    assert metadata["url"] == result["interactive_chart_url"] + f".process.{format}" + ("?scale=2" if format == "png" else "")
    if format == "svg":
        assert response.content[1].resource.text == result["process_diagram_svg"]
        ElementTree.fromstring(response.content[1].resource.text)
    else:
        image = Image.open(BytesIO(base64.b64decode(response.content[1].data)))
        assert image.size == (metadata["width"], metadata["height"])


def test_process_export_rejects_single_states_and_unsupported_format():
    with pytest.raises(ToolError, match="no process diagram"):
        call("export_calculation", mode="states", request={"states": [{"dry_bulb": 24, "relative_humidity": 50}]}, visual="process")
    with pytest.raises(ToolError, match="supports SVG and PNG"):
        call("export_calculation", mode="process", request=WHEEL, visual="process", format="pdf")


def test_equation_mcp_image_preserves_calculated_values_and_can_be_disabled():
    request = equation_request()
    response = call("calculate_equation", request=request)
    evaluated = calculate_equation(request)
    assert [item.type for item in response.content] == ["text", "image"]
    assert response.structuredContent["results"] == evaluated["results"]
    assert response.structuredContent["resolved_states"] == evaluated["resolved_states"]
    assert json.loads(response.content[0].text) == response.structuredContent
    assert all("svg" not in diagram for diagram in response.structuredContent["process_diagrams"])
    text_only = call("calculate_equation", request=request, include_image=False)
    assert [item.type for item in text_only.content] == ["text"]
    assert text_only.structuredContent == response.structuredContent


@pytest.mark.parametrize("format", ["svg", "png"])
def test_process_equation_export_returns_a_usable_artifact(format):
    request = equation_request()
    response = call("export_equation", request=request, format=format)
    assert response.structuredContent["calculator_id"] == "enthalpy-wheel"
    if format == "svg":
        assert response.content[1].resource.text == calculate_equation(request)["process_diagram_svg"]
    else:
        image = Image.open(BytesIO(base64.b64decode(response.content[1].data)))
        assert image.size == (response.structuredContent["width"], response.structuredContent["height"])
    with pytest.raises(ToolError, match="no physical process diagram"):
        call("export_equation", request=equation_request("enthalpy-from-temperature-humidity"), format=format)


def test_report_and_slides_add_a_dedicated_process_visual_and_preserve_values():
    result = execute("process", ProcessRequest.model_validate(WHEEL))
    pdf = PdfReader(BytesIO(render_report(result)))
    assert len(pdf.pages[1].images) >= 2  # Branding plus the physical wheel diagram.
    assert max(image.image.width for image in pdf.pages[1].images) >= 3000
    text = "\n".join(page.extract_text() for page in pdf.pages)
    assert "Outdoor supply" in text and "75.0%" in text and "65.0%" in text
    deck = Presentation(BytesIO(render_slides(result)))
    diagram_slide = deck.slides[1]
    pictures = [shape for shape in diagram_slide.shapes if shape.shape_type == 13]
    assert len(pictures) == 2
    assert any(shape.image.size[0] >= 3000 for shape in pictures)
    notes = diagram_slide.notes_slide.notes_text_frame.text
    for equation in result["process_diagrams"][0]["equations"]:
        assert equation["formula"] in notes and equation["substitution"] in notes
    assert result["calculation_id"] in notes
    for picture in pictures:
        assert picture.left >= 0 and picture.top >= 0
        assert picture.left + picture.width <= deck.slide_width
        assert picture.top + picture.height <= deck.slide_height
