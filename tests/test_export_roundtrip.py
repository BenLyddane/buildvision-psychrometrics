"""Public exports retain physical balances and exactly replay their inputs."""

import asyncio
import json
from xml.etree import ElementTree

from fastapi.testclient import TestClient
import pytest

from app import app
from psychro.mcp_server import mcp
from psychro.presets import PRESETS, get_preset


@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("preset_id", list(PRESETS))
def test_export_links_and_mcp_json_preserve_every_preset(units, preset_id, monkeypatch):
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://testserver")
    preset = get_preset(preset_id, units)
    request = preset["request"]
    request["chart_options"] = {"layers": ["rh", "density"], "show_logo": False}
    endpoint = "/api/mix" if preset["mode"] == "mixing" else "/api/simulate"
    client = TestClient(app)
    response = client.post(endpoint, json=request)
    assert response.status_code == 200
    original = response.json()

    replay = client.get(original["interactive_chart_url"] + ".json")
    assert replay.status_code == 200
    assert replay.json() == original
    assert replay.json()["inputs"]["chart_options"] == request["chart_options"]
    for url_key, svg_key in (("chart_url", "chart_svg"), ("process_diagram_url", "process_diagram_svg")):
        exported = client.get(original[url_key])
        assert exported.status_code == 200
        assert exported.text == original[svg_key]
        ElementTree.fromstring(exported.text)

    exported = asyncio.run(mcp.call_tool("export_calculation", {
        "mode": preset["mode"], "request": request, "format": "json", "include_file": True,
    }))
    assert not exported.isError
    assert json.loads(exported.content[1].resource.text) == original
    assert exported.structuredContent["calculation_id"] == original["calculation_id"]

    # Check the exported numbers against the mass and energy identities, using
    # the exported states rather than another rendering of the same report.
    if preset["mode"] == "mixing":
        a, b, mixed = original["states"]
        fraction = original["mixing"]["fraction_a"]
        for key in ("enthalpy", "humidity_ratio"):
            assert mixed[key] == pytest.approx(fraction * a[key] + (1 - fraction) * b[key], abs=1e-10)
    else:
        for segment in original["segments"]:
            before, after = (original["states"][segment[key]] for key in ("from", "to"))
            mass = segment["dry_air_mass_flow"]
            expected = mass * (after["enthalpy"] - before["enthalpy"]) * (60 if units == "IP" else 1)
            assert segment["total_load"] == pytest.approx(expected, abs=1e-8)
            assert segment["total_load"] == pytest.approx(segment["sensible_load"] + segment["latent_load"], abs=1e-8)


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_total_wheel_purge_and_downstream_flow_survive_json_export(units):
    preset = get_preset("enthalpy_wheel", units)
    request = preset["request"]
    wheel_step = request["steps"][0]
    wheel_step.pop("sensible_effectiveness")
    wheel_step.pop("latent_effectiveness")
    wheel_step.update(total_effectiveness=.72, purge_fraction=.125, exhaust_flow_ratio=.8)
    request["steps"].append({"kind": "sensible", "target_dry_bulb": 32 if units == "SI" else 89.6})
    client = TestClient(app)
    response = client.post("/api/simulate", json=request)
    assert response.status_code == 200
    result = response.json()
    replay = client.get(result["interactive_chart_url"] + ".json")
    assert replay.status_code == 200
    assert replay.json() == result
    wheel = result["segments"][0]["wheel"]
    inlet_flow = request["dry_air_mass_flow"]
    delivered_flow = inlet_flow * .875
    assert result["segments"][1]["dry_air_mass_flow"] == pytest.approx(delivered_flow)
    assert wheel["supply_outlet_dry_air_mass_flow"] == pytest.approx(delivered_flow)
    assert wheel["exhaust_outlet_dry_air_mass_flow"] == pytest.approx(inlet_flow * (.8 + .125))
    assert result["segments"][0]["condensate_rate"] == 0
    assert len(result["chart_states"]) == 5
    assert result["inputs"]["steps"][0]["total_effectiveness"] == .72
