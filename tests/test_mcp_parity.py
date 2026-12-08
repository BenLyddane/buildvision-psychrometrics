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
from psychro.equation_calculators import CALCULATORS, calculate_equation, convert_equation_inputs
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


def without_svg(result):
    """MCP returns structured processes plus images, without duplicate SVG markup."""
    result = {key: value for key, value in result.items()
              if key not in {"process_diagram_svg", "psychrometric_chart_svg", "psychrometric_chart_result"}}
    if "process_diagrams" in result:
        result["process_diagrams"] = [{key: value for key, value in diagram.items() if key != "svg"}
                                       for diagram in result["process_diagrams"]]
    return result


def test_feature_catalog_and_read_only_annotations():
    tools = {item.name: item for item in asyncio.run(mcp.list_tools())}
    assert {"calculate_state", "calculate_process", "simulate_process", "mix_air",
            "list_presets", "get_preset", "search_locations", "get_location_conditions",
            "get_equations", "calculate_equation", "convert_equation_inputs", "explain_parameter", "export_calculation"} <= tools.keys()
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
    equation_schema = tools["calculate_equation"].inputSchema["$defs"]["EquationCalculationRequest"]
    assert "input_units" in equation_schema["properties"]
    assert "output_units" in equation_schema["properties"]
    conversion_schema = tools["convert_equation_inputs"].inputSchema["$defs"]["EquationInputConversionRequest"]
    assert "target_units" in conversion_schema["properties"]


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
    assert {entry["id"] for entry in presets} == {
        "cooling", "heating", "dehumidification", "evaporative", "mixing", "humidification",
        "dry_wheel", "enthalpy_wheel",
    }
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
    fields = [field for equation in catalog["equations"] for calculator in equation["calculators"] for field in calculator["inputs"]]
    assert all(field["unit"] in field["units"] and len(field["units"]) >= 2 for field in fields)
    assert all(set(field["units"]) == set(field["unit_conversions"]) for field in fields)
    filtered = structured(call("get_equations", equation_id="wet_bulb"))
    assert [item["id"] for item in filtered["equations"]] == ["wet-bulb"]
    filtered = structured(call("get_equations", category="Process models", query="mixing"))
    assert [item["id"] for item in filtered["equations"]] == ["mixing", "wheel"]
    assert structured(call("get_equations", query="no matching equation"))["equations"] == []


@pytest.mark.parametrize("calculator", CALCULATORS, ids=lambda item: item["id"])
def test_every_equation_calculator_matches_shared_evaluator(calculator):
    request = {"calculator_id": calculator["id"], "inputs": {field["key"]: field["default"] for field in calculator["inputs"]}}
    actual = structured(call("calculate_equation", request=request))
    assert actual == without_svg(calculate_equation(request))
    assert actual == structured(call("calculate_equation", request=request))
    assert actual["method"] == calculator["method"]
    assert actual["approximate"] == calculator["approximate"]
    assert actual["substitution"] and actual["formula"]
    assert all(row["unit"] for row in actual["results"])
    assert "<svg" not in json.dumps(actual), "Chart markup belongs in the browser renderer, not the tool's numeric response."


@pytest.mark.parametrize("calculator", CALCULATORS, ids=lambda item: item["id"])
def test_all_equation_calculators_preserve_values_when_field_units_change(calculator):
    native = {"calculator_id": calculator["id"], "inputs": {field["key"]: field["default"] for field in calculator["inputs"]}}
    conversion = {**native, "target_units": {field["key"]: next(unit for unit in field["units"] if unit != field["unit"]) for field in calculator["inputs"]}}
    converted = structured(call("convert_equation_inputs", request=conversion))
    assert converted == convert_equation_inputs(**conversion)
    result = structured(call("calculate_equation", request={key: converted[key] for key in ("calculator_id", "inputs", "input_units")}))
    expected = structured(call("calculate_equation", request=native))
    assert result["normalized_inputs"] == pytest.approx(native["inputs"])
    assert result["effective_input_units"] == converted["input_units"]
    assert [(row["key"], row["unit"]) for row in result["results"]] == [(row["key"], row["unit"]) for row in expected["results"]]
    assert [row["value"] for row in result["results"]] == pytest.approx([row["value"] for row in expected["results"]], rel=1e-8, abs=1e-8)


def test_mixed_fahrenheit_pascal_and_grams_per_kg_equation_inputs():
    payload = {"calculator_id": "enthalpy-from-temperature-humidity", "inputs": {"dry_bulb": 77, "humidity_ratio": 10, "pressure": 101325},
               "input_units": {"dry_bulb": "°F", "humidity_ratio": "g/kg dry air", "pressure": "Pa"}}
    result = structured(call("calculate_equation", request=payload))
    native = {"calculator_id": payload["calculator_id"], "inputs": {"dry_bulb": 25, "humidity_ratio": .01, "pressure": 101.325}}
    assert result["results"] == structured(call("calculate_equation", request=native))["results"]
    assert result["normalized_inputs"] == native["inputs"]
    assert result["inputs"] == payload["inputs"]
    assert result["input_units"] == payload["input_units"]
    assert result["normalized_input_units"] == {"dry_bulb": "°C", "humidity_ratio": "kg/kg dry air", "pressure": "kPa"}


def test_unit_conversion_preserves_unselected_units_and_converts_bounds():
    payload = {"calculator_id": "enthalpy-from-temperature-humidity", "inputs": {"dry_bulb": 77, "humidity_ratio": 10, "pressure": 101325},
               "input_units": {"dry_bulb": "°F", "humidity_ratio": "g/kg dry air", "pressure": "Pa"}, "target_units": {"dry_bulb": "K"}}
    result = structured(call("convert_equation_inputs", request=payload))
    assert result["inputs"] == pytest.approx({"dry_bulb": 298.15, "humidity_ratio": 10, "pressure": 101325})
    assert result["input_units"] == {**payload["input_units"], "dry_bulb": "K"}
    assert result["constraints"]["dry_bulb"]["min"] == pytest.approx(193.15)
    assert result["constraints"]["dry_bulb"]["max"] == pytest.approx(353.15)
    assert result["constraints"]["humidity_ratio"] == {"min": 0, "max": None, "unit": "g/kg dry air"}
    assert result["constraints"]["pressure"] == {"min": 50000, "max": 120000, "unit": "Pa"}


def test_hvac_temperature_difference_has_no_absolute_temperature_offset():
    payload = {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 10}, "input_units": {"delta_temperature": "°C"}}
    result = structured(call("calculate_equation", request=payload))
    assert result["normalized_inputs"]["delta_temperature"] == 18
    assert result["results"][0]["value"] == 19530
    converted = structured(call("convert_equation_inputs", request={**payload, "target_units": {"delta_temperature": "°F"}}))
    assert converted["inputs"]["delta_temperature"] == 18
    assert converted["constraints"]["delta_temperature"] == {"min": -300, "max": 300, "unit": "°F"}


def test_equation_output_units_preserve_calculation_through_mcp():
    payload = {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 20},
               "output_units": {"heat_btuh": "kW"}}
    result = structured(call("calculate_equation", request=payload))
    assert result == without_svg(calculate_equation(payload))
    output = next(item for item in result["results"] if item["key"] == "heat_btuh")
    assert output["unit"] == "kW"
    assert output["value"] == pytest.approx(6.3596417, rel=1e-6)
    assert output["native_unit"] == "Btu/h"
    assert output["native_value"] == pytest.approx(21700)


@pytest.mark.parametrize("input_units", [{"unknown": "°C"}, {"cfm": "°F"}, {"delta_temperature": "psi"}, {"delta_temperature": True}])
@pytest.mark.parametrize("tool_name", ["calculate_equation", "convert_equation_inputs"])
def test_equation_tools_reject_unknown_or_incompatible_input_units(tool_name, input_units):
    with pytest.raises(ToolError):
        call(tool_name, request={"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 20}, "input_units": input_units})


@pytest.mark.parametrize("target_units", [{"unknown": "°C"}, {"cfm": "°F"}, {"delta_temperature": "psi"}])
def test_equation_conversion_rejects_invalid_targets(target_units):
    with pytest.raises(ToolError):
        call("convert_equation_inputs", request={"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 20}, "target_units": target_units})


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
