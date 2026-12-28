"""End-to-end REST, chart export, and official MCP SDK interoperability."""
import asyncio
import base64
import json
import struct

import httpx
import pytest
from fastapi.testclient import TestClient
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from app import app


STATE = {"label": "Reference air", "dry_bulb": 25, "relative_humidity": 50}
HEADERS = {"Accept": "application/json, text/event-stream"}


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as client:
        yield client


def rpc(client, method, params=None, request_id=1):
    return client.post("/mcp", headers=HEADERS, json={"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}})


def test_public_rest_calculation_and_deterministic_exports(client):
    body = {"states": [STATE], "title": "Deterministic reference"}
    first = client.post("/api/calculate", json=body)
    second = client.post("/api/calculate", json=body)
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    result = first.json()
    assert result["states"][0]["enthalpy"] == pytest.approx(50.322, abs=.002)
    svg = client.get(result["chart_url"])
    assert svg.status_code == 200
    assert svg.headers["content-type"].startswith("image/svg+xml")
    assert svg.text == result["chart_svg"]
    assert svg.content == client.get(result["chart_url"]).content
    png = client.get(result["chart_png_url"])
    assert png.status_code == 200
    assert png.content.startswith(b"\x89PNG\r\n\x1a\n")
    assert struct.unpack(">II", png.content[16:24])[0] >= 1280
    assert png.content == client.get(result["chart_png_url"]).content
    regenerated = client.get(result["interactive_chart_url"] + ".json")
    assert regenerated.json() == result


def test_simulation_and_mixing_routes(client):
    simulation = client.post("/api/simulate", json={
        "initial": {"dry_bulb": 35, "relative_humidity": 55},
        "steps": [{"kind": "cooling_coil", "target_dry_bulb": 12, "relative_humidity": 95},
                  {"kind": "sensible", "target_dry_bulb": 18}],
        "dry_air_mass_flow": 1,
    })
    assert simulation.status_code == 200
    data = simulation.json()
    assert len(data["states"]) == 3
    assert data["segments"][0]["total_load"] < 0
    assert data["chart_paths_si"][0]["illustrative"] is True
    assert data["chart_paths_si"][1]["illustrative"] is False
    mixing = client.post("/api/mix", json={"stream_a": STATE,
                        "stream_b": {"dry_bulb": 30, "relative_humidity": 40}, "fraction_a": .3})
    assert mixing.status_code == 200
    assert mixing.json()["kind"] == "mixing"
    assert len(mixing.json()["chart_paths_si"]) == 2


def test_mcp_initialize_list_and_stateless_tool_result(client):
    initialization = rpc(client, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "verification", "version": "1"}})
    assert initialization.status_code == 200
    assert "mcp-session-id" not in initialization.headers
    assert initialization.json()["result"]["serverInfo"]["name"] == "BuildVision Psychrometrics"
    listed = rpc(client, "tools/list")
    assert listed.status_code == 200
    tools = {item["name"]: item for item in listed.json()["result"]["tools"]}
    assert {"calculate_state", "calculate_process", "simulate_process", "mix_air", "search_locations", "get_location_conditions"} <= tools.keys()
    assert all(tool["annotations"]["readOnlyHint"] for tool in tools.values())
    response = rpc(client, "tools/call", {"name": "calculate_state", "arguments": {"state": STATE}})
    assert response.status_code == 200
    result = response.json()["result"]
    assert not result["isError"]
    assert result["structuredContent"]["states"][0]["humidity_ratio"] == pytest.approx(.009881, abs=.000001)
    text = next(item["text"] for item in result["content"] if item["type"] == "text")
    assert json.loads(text) == result["structuredContent"]
    image = next(item for item in result["content"] if item["type"] == "image")
    assert image["mimeType"] == "image/png"
    assert base64.b64decode(image["data"]).startswith(b"\x89PNG\r\n\x1a\n")
    no_image = rpc(client, "tools/call", {"name": "calculate_state", "arguments": {"state": STATE, "include_image": False}})
    assert [item["type"] for item in no_image.json()["result"]["content"]] == ["text"]


@pytest.mark.parametrize("name,fields", [
    ("calculate_state", {"state": {"dry_bulb": 75, "relative_humidity": 50}}),
    ("calculate_process", {"states": [{"dry_bulb": 75, "relative_humidity": 50},
                                      {"dry_bulb": 80, "relative_humidity": 40}]}),
    ("simulate_process", {"initial": {"dry_bulb": 75, "relative_humidity": 50},
                          "steps": [{"kind": "sensible", "target_dry_bulb": 80}]}),
    ("mix_air", {"stream_a": {"dry_bulb": 75, "relative_humidity": 50},
                 "stream_b": {"dry_bulb": 80, "relative_humidity": 40}, "fraction_a": .5}),
])
def test_calculation_layouts_preserve_units_pressure_and_image_choice(client, name, fields):
    def calculate(args):
        result = rpc(client, "tools/call", {"name": name, "arguments": args}).json()["result"]
        assert not result["isError"], result["content"][0]["text"][:400]
        assert [item["type"] for item in result["content"]] == ["text"]
        return result["structuredContent"]

    options = {"units": "IP", "pressure": 14.7}
    if name == "calculate_state":
        state = fields["state"]
        expected = calculate({**fields, **options, "include_image": False})
        variants = [{**state, **options}, {"state": {**state, **options}},
                    {"request": {**fields, **options}}, {"state": json.dumps(state), **options},
                    {"db": 75, "rh": 50, **options}]
    else:
        expected = calculate({"request": {**fields, **options}, "include_image": False})
        variants = [{**fields, **options}, {"request": fields, **options},
                    {"request": json.dumps(fields), **options}]
        assert calculate({"request": {**fields, **options, "include_image": False}}) == expected
    assert expected["inputs"]["units"] == "IP"
    for args in variants:
        assert calculate({**args, "include_image": False}) == expected


@pytest.mark.parametrize("name,args", [
    ("calculate_state", {"state": {**STATE, "units": "IP"}, "units": "SI"}),
    ("calculate_state", {"state": STATE, "dry_bulb": 30}),
    ("calculate_state", {"state": STATE, "rh": 52}),
    ("calculate_state", {**STATE, "units": "IP", "unrecognized": 99}),
    ("calculate_state", {"state": STATE, "pressure": 100, "elevation": 200}),
    ("calculate_process", {"request": {"states": [STATE], "units": "IP"}, "units": "SI"}),
    ("calculate_process", {"request": {"states": [STATE]}, "dry_air_flow": 10}),
    ("simulate_process", {"initial": STATE, "steps": [{"kind": "sensible"}]}),
    ("simulate_process", {"request": "not a JSON object"}),
])
def test_mcp_ambiguous_or_invalid_arguments_remain_errors(client, name, args):
    response = rpc(client, "tools/call", {"name": name, "arguments": args})
    assert response.status_code == 200
    assert response.json()["result"]["isError"] is True


def test_mcp_equations_and_exports_preserve_outer_unit_options(client):
    def result(tool, **arguments):
        response = rpc(client, "tools/call", {"name": tool, "arguments": arguments}).json()["result"]
        assert not response["isError"], response["content"][0]["text"][:300]
        return response["structuredContent"]

    source = {"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 10}}
    units = {"delta_temperature": "°C"}
    equation = result("calculate_equation", request=source, input_units=units, output_units={"heat_btuh": "kW"})
    assert equation["normalized_inputs"]["delta_temperature"] == 18
    assert equation["results"][0]["unit"] == "kW"
    converted = result("convert_equation_inputs", **source, input_units=units, target_units={"delta_temperature": "°F"})
    assert converted["inputs"]["delta_temperature"] == 18
    assert result("get_preset", id="cooling") == result("get_preset", name="cooling")
    states = [{"dry_bulb": 75, "relative_humidity": 50}]
    metadata = result("export_calculation", mode="states", request={"states": states}, units="IP", format="json")
    original = result("calculate_process", request={"states": states, "units": "IP"}, include_image=False)
    assert metadata["units"] == "IP"
    assert metadata["calculation_id"] == original["calculation_id"]
    assert client.get(metadata["url"]).json()["inputs"] == original["inputs"]


@pytest.mark.parametrize("tool,args", [
    ("calculate_state", {"dry_bulb": True, "rh": 50}),
    ("calculate_state", {"state": STATE, "elevation": True}),
    ("simulate_process", {"initial": STATE, "steps": [{"kind": "sensible", "target_dry_bulb": True}]}),
    ("mix_air", {"stream_a": STATE, "stream_b": STATE, "fraction_a": False}),
    ("calculate_equation", {"request": {"calculator_id": "hvac-sensible-cfm",
                                        "inputs": {"cfm": 1000, "delta_temperature": 20}},
                            "units": "SI"}),
    ("export_calculation", {"mode": "states", "request": {"states": [STATE], "units": "SI"}, "units": "IP"}),
    ("get_preset", {"name": "cooling", "id": "heating"}),
])
def test_mcp_rejects_boolean_measurements_and_conflicting_units(client, tool, args):
    response = rpc(client, "tools/call", {"name": tool, "arguments": args})
    assert response.json()["result"]["isError"]


def test_rest_rejects_boolean_measurements_without_changing_chart_flags(client):
    assert client.post("/api/calculate", json={"states": [{**STATE, "dry_bulb": True}]}).status_code == 422
    assert client.post("/api/calculate", json={"states": [STATE], "dry_air_mass_flow": True}).status_code == 422
    response = client.post("/api/calculate", json={"states": [STATE], "chart_options": {"show_logo": False}})
    assert response.json()["chart_options"]["show_logo"] is False


def test_real_official_mcp_client_roundtrip(client):
    async def roundtrip():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app)) as http_client:
            async with streamable_http_client("http://testserver/mcp", http_client=http_client) as (read, write, session_id):
                async with ClientSession(read, write) as session:
                    initialized = await session.initialize()
                    assert initialized.serverInfo.name == "BuildVision Psychrometrics"
                    assert session_id() is None
                    tools = await session.list_tools()
                    assert any(item.name == "simulate_process" for item in tools.tools)
                    result = await session.call_tool("calculate_state", {"state": STATE, "include_image": False})
                    assert not result.isError
                    assert result.structuredContent["states"][0]["dry_bulb"] == 25
                    resources = await session.list_resources()
                    assert any(str(item.uri) == "psychro://methodology" for item in resources.resources)
    client.portal.call(roundtrip)


def test_public_cors_and_request_limits(client):
    preflight = client.options("/mcp", headers={"Origin": "https://external-ai.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,mcp-protocol-version"})
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == "*"
    assert "access-control-allow-credentials" not in preflight.headers
    oversized = client.post("/mcp", content="x" * 65537, headers={"Content-Type": "application/json", **HEADERS})
    assert oversized.status_code == 413
    oversized_rest = client.post("/api/calculate", content="x" * 65537, headers={"Content-Type": "application/json"})
    assert oversized_rest.status_code == 413


def test_invalid_rest_and_mcp_inputs_are_errors_not_calculations(client):
    invalid = client.post("/api/calculate", json={"states": [{"dry_bulb": 20, "dew_point": 30}]})
    assert invalid.status_code == 422
    assert "cannot exceed" in invalid.text
    invalid = client.post("/api/calculate", json={"states": [STATE], "units": "K"})
    assert invalid.status_code == 422
    malformed = client.post("/api/calculate", content='{"states":[', headers={"Content-Type": "application/json"})
    assert malformed.status_code == 422
    invalid_chart = client.get("/charts/not-valid-base64.svg")
    assert invalid_chart.status_code == 422
    mcp_error = rpc(client, "tools/call", {"name": "calculate_state", "arguments": {"state": {"dry_bulb": 20, "relative_humidity": 101}}})
    assert mcp_error.status_code == 200
    assert mcp_error.json()["result"]["isError"] is True
    unknown = rpc(client, "tools/call", {"name": "not_a_tool", "arguments": {}})
    assert unknown.json()["result"]["isError"] is True


def test_locations_provenance_and_static_path_boundary(client):
    search = client.get("/api/locations", params={"q": "Chicago"})
    assert search.status_code == 200
    assert search.json()["locations"]
    assert search.json()["database"]
    assert client.get("/api/locations/does-not-exist").status_code == 404
    assert client.get("/api/locations", params={"limit": 101}).status_code == 422
    assert client.get("/..%2Fapp.py").status_code == 404
    assert client.get("/.env").status_code == 404


def test_equation_calculator_api_and_documented_inputs(client):
    catalog = client.get('/api/methodology').json()
    assert all(entry.get('variables') and entry.get('calculators') for entry in catalog['equations'])
    sensible = next(item for item in catalog['calculators'] if item['id'] == 'hvac-sensible-cfm')
    assert all(item['description'] and item['unit'] for item in sensible['inputs'])
    response = client.post('/api/equations/calculate', json={
        'calculator_id': 'hvac-sensible-cfm',
        'inputs': {'cfm': 1000, 'delta_temperature': -20},
    })
    assert response.status_code == 200
    result = response.json()
    assert result['results'][0]['value'] == -21700
    assert result['results'][0]['unit'] == 'Btu/h'
    assert result['approximate'] is True
    assert result['substitution'] and result['assumptions']
    for payload in [
        {'calculator_id': 'hvac-sensible-cfm', 'inputs': {'cfm': 1000}},
        {'calculator_id': 'hvac-sensible-cfm', 'inputs': {'cfm': '1000', 'delta_temperature': 20}},
        {'calculator_id': 'unlisted-formula', 'inputs': {'value': 2}},
    ]:
        assert client.post('/api/equations/calculate', json=payload).status_code == 422


def test_equation_input_units_and_conversion_route(client):
    body = {
        'calculator_id': 'enthalpy-from-temperature-humidity',
        'inputs': {'dry_bulb': 77, 'humidity_ratio': 10, 'pressure': 101325},
        'input_units': {'dry_bulb': '°F', 'humidity_ratio': 'g/kg dry air', 'pressure': 'Pa'},
    }
    response = client.post('/api/equations/calculate', json=body)
    assert response.status_code == 200
    result = response.json()
    assert result['results'][0]['value'] == pytest.approx(50.625)
    assert result['normalized_inputs']['dry_bulb'] == pytest.approx(25)
    converted = client.post('/api/equations/convert-inputs', json={
        **body, 'target_units': {'dry_bulb': '°C', 'humidity_ratio': 'kg/kg dry air'},
    })
    assert converted.status_code == 200
    data = converted.json()
    assert data['inputs']['dry_bulb'] == pytest.approx(25)
    assert data['inputs']['humidity_ratio'] == pytest.approx(.01)
    assert data['input_units']['pressure'] == 'Pa'
    assert data['constraints']['dry_bulb'] == {'min': -80, 'max': 80, 'unit': '°C'}
    invalid = client.post('/api/equations/calculate', json={**body, 'input_units': {'dry_bulb': 'CFM'}})
    assert invalid.status_code == 422
