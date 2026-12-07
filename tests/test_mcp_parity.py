"""Exercise public feature parity through the SDK's registered tool dispatcher."""

import asyncio
import base64
import io
import json
import struct
import zipfile

import pytest
from mcp.server.fastmcp.exceptions import ToolError
from mcp.types import CallToolResult
from pypdf import PdfReader

from psychro.mcp_server import mcp
from psychro.equation_calculators import CALCULATORS, calculate_equation
from psychro.methodology import DEFINITIONS, EQUATIONS
from psychro.presets import get_preset
from psychro.service import decode_chart, execute


REQUEST = {"units": "IP", "title": "Air state", "states": [{"dry_bulb": 75, "relative_humidity": 50}]}


@pytest.fixture(autouse=True)
def public_origin(monkeypatch):
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://example.test")


def call(tool_name, **arguments):
    return asyncio.run(mcp.call_tool(tool_name, arguments))


def structured(result):
    return result.structuredContent if isinstance(result, CallToolResult) else result[1]


def test_feature_catalog_and_read_only_annotations():
    tools = {item.name: item for item in asyncio.run(mcp.list_tools())}
    assert {"calculate_state", "calculate_process", "simulate_process", "mix_air",
            "list_presets", "get_preset", "search_locations", "get_location_conditions",
            "get_equations", "calculate_equation", "explain_parameter", "export_calculation"} <= tools.keys()
    assert all(item.annotations.readOnlyHint and item.annotations.idempotentHint
               and not item.annotations.destructiveHint for item in tools.values())
    export_schema = tools["export_calculation"].inputSchema
    assert set(export_schema["properties"]["format"]["enum"]) == {"svg", "png", "pdf", "pptx", "json", "interactive"}
    assert export_schema["properties"]["include_file"]["default"] is False
    assert export_schema["properties"]["scale"]["maximum"] == 3
    options = export_schema["$defs"]["ChartOptions"]
    assert set(options["properties"]["layers"]["items"]["enum"]) == {"grid", "rh", "enthalpy", "wetbulb", "volume", "density", "dewpoint"}
    assert "show_logo" in options["properties"]
    assert "chart_options" in tools["calculate_state"].inputSchema["properties"]


def test_capabilities_resource_matches_registered_tools_and_options():
    contents = list(asyncio.run(mcp.read_resource("psychro://capabilities")))
    capability = json.loads(contents[0].content)
    tools = {item.name for item in asyncio.run(mcp.list_tools())}
    assert {tool for names in capability["tasks"].values() for tool in names} <= tools
    assert capability["authentication"] == "none"
    assert capability["units"]["calculation_default"] == "SI"
    assert capability["units"]["website_default"] == "IP"
    assert capability["exports"]["default_png_scale"] == 3
    assert "show_logo" in capability["chart_options"]["properties"]
    assert {item["id"] for item in capability["equation_calculators"]} == {item["id"] for item in CALCULATORS}


def test_presets_and_chart_explanations_are_discoverable():
    presets = structured(call("list_presets"))["presets"]
    assert len(presets) == 6
    for entry in presets:
        example = structured(call("get_preset", name=entry["id"], units="IP"))
        assert example["request"]["units"] == "IP"
        assert example["mode"] == entry["mode"]
    for name, expected in DEFINITIONS.items():
        explanation = structured(call("explain_parameter", name=name))
        assert explanation["explanation"] == expected["explanation"]
        assert explanation["equation_details"]["id"] == expected["equation"]
        assert explanation["equation_details"]["formula"]
        assert explanation["sources"]


def test_equation_catalog_exact_filters_and_search():
    catalog = structured(call("get_equations"))
    assert catalog["equations"] == EQUATIONS
    assert {item["id"] for item in catalog["catalog"]} == {item["id"] for item in EQUATIONS}
    assert {item["id"] for equation in catalog["equations"] for item in equation["calculators"]} == {item["id"] for item in CALCULATORS}
    filtered = structured(call("get_equations", equation_id="wet_bulb"))
    assert [item["id"] for item in filtered["equations"]] == ["wet-bulb"]
    filtered = structured(call("get_equations", category="Process models", query="mixing"))
    assert [item["id"] for item in filtered["equations"]] == ["mixing"]
    assert structured(call("get_equations", query="no matching equation"))["equations"] == []


@pytest.mark.parametrize("calculator", CALCULATORS, ids=lambda item: item["id"])
def test_every_equation_calculator_matches_shared_evaluator(calculator):
    request = {"calculator_id": calculator["id"], "inputs": {field["key"]: field["default"] for field in calculator["inputs"]}}
    actual = structured(call("calculate_equation", request=request))
    assert actual == calculate_equation(request)
    assert actual == structured(call("calculate_equation", request=request))
    assert actual["method"] == calculator["method"]
    assert actual["approximate"] == calculator["approximate"]
    assert actual["substitution"] and actual["formula"]
    assert all(row["unit"] for row in actual["results"])


def test_hvac_shortcut_discovery_calculation_and_assumptions():
    discovery = structured(call("get_equations", query="1.085"))
    calculator = next(item for equation in discovery["equations"] for item in equation["calculators"] if item["id"] == "hvac-sensible-cfm")
    assert calculator["approximate"] is True
    assert calculator["unit_system"] == "IP"
    assert next(field for field in calculator["inputs"] if field["key"] == "delta_temperature")["unit"] == "°F"
    result = structured(call("calculate_equation", request={"calculator_id": calculator["id"], "inputs": {"cfm": 1000, "delta_temperature": -20}}))
    assert result["results"][0]["value"] == -21700
    assert result["results"][0]["unit"] == "Btu/h"
    assert result["method"] == "approximation"
    assert result["approximate"] is True
    assert result["assumptions"]


@pytest.mark.parametrize("payload", [
    {"calculator_id": "unknown", "inputs": {"cfm": 1000}},
    {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000}},
    {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 20, "unknown": 1}},
    {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": "1000", "delta_temperature": 20}},
    {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": True, "delta_temperature": 20}},
    {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": float("nan"), "delta_temperature": 20}},
    {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": float("inf"), "delta_temperature": 20}},
    {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": -1, "delta_temperature": 20}},
    {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 20}, "units": "SI"},
])
def test_equation_tools_reject_ambiguous_or_invalid_inputs(payload):
    with pytest.raises(ToolError):
        call("calculate_equation", request=payload)


@pytest.mark.parametrize("format", ["svg", "png", "pdf", "pptx", "json", "interactive"])
def test_every_export_defaults_to_a_reproducible_link(format):
    result = call("export_calculation", mode="states", request=REQUEST, format=format)
    assert [item.type for item in result.content] == ["text"]
    metadata = result.structuredContent
    assert json.loads(result.content[0].text) == metadata
    expected_suffix = ".png?scale=3" if format == "png" else "" if format == "interactive" else f".{format}"
    assert metadata["url"] == metadata["interactive_chart_url"] + expected_suffix
    assert metadata["units"] == "IP"
    assert "byte_size" not in metadata
    assert result == call("export_calculation", mode="states", request=REQUEST, format=format)


@pytest.mark.parametrize("preset_id", ["cooling", "mixing"])
def test_exports_support_process_and_mixing_requests(preset_id):
    preset = get_preset(preset_id, "IP")
    result = call("export_calculation", mode=preset["mode"], request=preset["request"], format="json", include_file=True)
    exported = json.loads(result.content[1].resource.text)
    assert exported["inputs"]["units"] == "IP"
    assert exported["calculation_id"] == result.structuredContent["calculation_id"]
    assert len(exported["states"]) == 3


def test_chart_options_preserved_in_links_and_single_point_tool():
    options = {"layers": ["density", "dewpoint"], "show_logo": False}
    result = call("export_calculation", mode="states", request=REQUEST, chart_options=options, format="svg", include_file=True)
    metadata = result.structuredContent
    mode, replay = decode_chart(metadata["interactive_chart_url"].rsplit("/", 1)[1])
    assert replay.chart_options.model_dump() == options
    assert result.content[1].resource.text == execute(mode, replay, "https://example.test")["chart_svg"]
    point = call("calculate_state", state=REQUEST["states"][0], units="IP", chart_options=options, include_image=False)
    assert point.structuredContent["inputs"]["chart_options"] == options
    assert point.structuredContent["states"][0]["dry_bulb"] == 75


def test_embedded_png_is_high_resolution_and_deterministic():
    first = call("export_calculation", mode="states", request=REQUEST, format="png", include_file=True)
    second = call("export_calculation", mode="states", request=REQUEST, format="png", include_file=True)
    assert first == second
    png = base64.b64decode(first.content[1].data)
    assert png.startswith(b"\x89PNG\r\n\x1a\n")
    width, height = struct.unpack(">II", png[16:24])
    assert width >= 4320
    assert (width, height) == (first.structuredContent["width"], first.structuredContent["height"])
    assert len(png) == first.structuredContent["byte_size"]


@pytest.mark.parametrize("format", ["pdf", "pptx"])
def test_embedded_reports_and_slides_are_readable(format):
    exported = call("export_calculation", mode="states", request=REQUEST, format=format, include_file=True)
    file = base64.b64decode(exported.content[1].resource.blob)
    assert len(file) == exported.structuredContent["byte_size"]
    if format == "pdf":
        report = PdfReader(io.BytesIO(file))
        assert len(report.pages) >= 2
        assert any("75" in page.extract_text() for page in report.pages)
    else:
        with zipfile.ZipFile(io.BytesIO(file)) as slides:
            assert "ppt/presentation.xml" in slides.namelist()
            assert any(item.startswith("ppt/media/") for item in slides.namelist())


@pytest.mark.parametrize("arguments", [
    {"scale": 0}, {"scale": 4}, {"scale": 1.5}, {"format": "html"}, {"mode": "unknown"},
    {"format": "interactive", "include_file": True},
    {"request": {**REQUEST, "unknown": True}},
    {"request": {**REQUEST, "states": [{"dry_bulb": 75, "relative_humidity": 50, "unknown": True}]}},
    {"request": {**REQUEST, "pressure": 14.7, "elevation": 0}},
    {"chart_options": {"layers": ["unknown"]}},
    {"chart_options": {"layers": ["rh", "rh"]}},
    {"chart_options": {"layers": ["rh"], "unknown": True}},
])
def test_exports_reject_invalid_or_ambiguous_requests(arguments):
    with pytest.raises(ToolError):
        call("export_calculation", **{"mode": "states", "request": REQUEST, **arguments})
