"""Regression checks across the HTTP, MCP, and share-link boundaries."""

import base64
import json
import zlib

import pytest
from fastapi.testclient import TestClient

from app import app
from psychro import engine
from psychro.diagnostic_inputs import safe_arguments
from psychro.mcp_failures import failure_details
from psychro.presets import get_preset
from psychro.service import decode_chart


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as client:
        yield client


def tool(client, name, args):
    reply = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                      "params": {"name": name, "arguments": {**args, "include_image": False}}})
    assert reply.status_code == 200
    return reply.json()["result"]


def test_ashrae_example_across_calculators_and_chart(client):
    # ASHRAE Fundamentals, Psychrometrics, Example 1. Rounded reference
    # values and tolerances also used by PsychroLib's SI test_AllPsychrometrics.
    state = {"dry_bulb": 40, "wet_bulb": 20}
    result = client.post("/api/calculate", json={"states": [state], "pressure": 101.325}).json()
    air = result["states"][0]
    assert air["humidity_ratio"] == pytest.approx(.0065, abs=.0001)
    assert air["dew_point"] == pytest.approx(7, abs=.5)
    assert air["relative_humidity"] == pytest.approx(14, abs=1)
    assert air["enthalpy"] == pytest.approx(56.7, abs=.1)
    assert air["specific_volume"] == pytest.approx(.896, rel=.01)
    assert client.get(result["interactive_chart_url"] + ".json").json()["states"] == [air]
    assert tool(client, "calculate_state", state)["structuredContent"]["states"] == [air]
    ip = tool(client, "calculate_state", {"state": {"dry_bulb": 104, "wet_bulb": 68},
                                         "units": "IP"})["structuredContent"]["states"][0]
    assert ip["humidity_ratio"] == pytest.approx(air["humidity_ratio"], abs=1e-12)
    assert ip["enthalpy"] * 2.326 == pytest.approx(air["enthalpy"], abs=1e-9)
    assert ip["specific_volume"] / 16.01846337396014 == pytest.approx(air["specific_volume"], abs=1e-9)
    assert (ip["dew_point"] - 32) / 1.8 == pytest.approx(air["dew_point"], abs=1e-9)


@pytest.mark.parametrize("path", [
    "/api/calculate?units=IP", "/api/chart?pressure=14.7", "/api/simulate?elevation=5000",
    "/api/mix?fraction_a=0.5", "/api/equations/calculate?input_units=IP",
    "/api/equations/convert-inputs?target_units=SI", "/api/equations/export?scale=2&scale=1",
    "/mcp/?units=IP",
])
def test_misplaced_parameters_never_use_defaults(client, path):
    response = client.post(path, json={"states": [{"dry_bulb": 75, "relative_humidity": 50}]})
    assert response.status_code == (400 if path.startswith("/mcp") else 422)
    assert "JSON body" in response.json()["detail"]


@pytest.mark.parametrize("at_root", [True, False])
def test_mcp_units_outside_arguments_do_not_produce_si_answers(client, caplog, at_root):
    payload = {"jsonrpc": "2.0", "method": "tools/call", "id": "one",
               "params": {"name": "calculate_state", "_meta": {"client": "example"},
                          "arguments": {"dry_bulb": 75, "relative_humidity": 50, "label": "private"}}}
    layer = payload if at_root else payload["params"]
    layer["units"] = "IP"
    response = client.post("/mcp", json=payload).json()
    assert response["id"] == "one" and response["error"]["code"] == -32602
    assert "params.arguments" in response["error"]["message"]
    assert "mcp_request_rejected code=misplaced_arguments fields=units" in caplog.text
    assert "private" not in caplog.text
    payload["params"]["arguments"]["units"] = layer.pop("units")
    result = client.post("/mcp", json=payload).json()["result"]["structuredContent"]
    assert result["units"]["system"] == "IP"


DUPLICATE = r'{"dry_bulb":25,"relative_humidity":30,"relative_humidit\u0079":99}'


@pytest.mark.parametrize("path,body", [
    ("/api/calculate", '{"units":"IP","units":"SI","states":[{"dry_bulb":75,"relative_humidity":50}]}'),
    ("/api/calculate", '{"states":[' + DUPLICATE + ']}'),
    ("/mcp", '{"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":"calculate_state","arguments":'
             + DUPLICATE + '}}'),
])
def test_repeated_measurements_rejected_before_decoding(client, path, body):
    response = client.post(path, content=body, headers={"Content-Type": "application/json"})
    assert response.status_code == (400 if path == "/mcp" else 422)
    assert "Duplicate JSON field" in response.json()["detail"]


@pytest.mark.parametrize("field", ["state", "request"])
def test_repeated_fields_in_stringified_mcp_arguments(client, field):
    args = {field: DUPLICATE}
    reply = tool(client, "calculate_state", args)
    assert reply["isError"] and "Duplicate JSON field" in reply["content"][0]["text"]
    assert not safe_arguments("calculate_state", args)


@pytest.mark.parametrize("compressed", [False, True])
def test_share_links_cannot_replay_ambiguous_fields(compressed):
    body = ('{"mode":"states","inputs":{"states":[' + DUPLICATE + ']}}').encode()
    token = base64.urlsafe_b64encode(zlib.compress(body) if compressed else body).decode().rstrip("=")
    with pytest.raises(ValueError, match="Invalid chart URL"):
        decode_chart(("z." if compressed else "") + token)


@pytest.mark.parametrize("value", ["1e-999", '"1e-999"', '"1_0"', "1e999", "NaN", "Infinity"])
def test_invalid_numbers_cannot_turn_into_measurements(client, value):
    response = client.post("/api/calculate", headers={"Content-Type": "application/json"},
                           content='{"states":[{"dry_bulb":' + value + ',"relative_humidity":50}]}')
    assert response.status_code == 422
    assert not safe_arguments("calculate_state", {"db": json.loads(value) if value.startswith('"') else value})


def test_coil_cannot_silently_change_target_humidity(client):
    request = {"initial": {"dry_bulb": 10, "relative_humidity": 40},
               "steps": [{"kind": "cooling_coil", "target_dry_bulb": -80, "relative_humidity": 1}]}
    response = client.post("/api/simulate", json=request)
    assert response.status_code == 422
    assert response.json()["issues"][0]["path"] == ["steps", 0, "relative_humidity"]
    reply = tool(client, "simulate_process", {"request": request})
    assert reply["isError"] and "minimum humidity ratio" in reply["content"][0]["text"]
    with pytest.raises(engine.InputError) as error:
        engine.simulate_process(request)
    kind, issues = failure_details(error.value, known=True)
    assert kind == "calculation_rejected"
    assert issues[0]["code"] == "below_minimum_humidity_ratio"
    request["steps"][0]["relative_humidity"] = 40
    result = client.post("/api/simulate", json=request).json()
    assert result["states"][1]["relative_humidity"] == pytest.approx(40, abs=1e-8)


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_dry_wheel_reports_exactly_zero_latent_load(units):
    request = get_preset("dry_wheel", units)["request"]
    request["steps"][0]["purge_fraction"] = .05
    segment = engine.simulate_process(request)["segments"][0]
    wheel = segment["wheel"]
    assert wheel["latent_load"] == wheel["delivered_latent_load"] == segment["latent_load"] == 0
    assert wheel["moisture_transfer_rate"] == 0


@pytest.mark.parametrize("fraction", [0, 1])
def test_full_mixing_bypass_preserves_wet_bulb(fraction):
    a = {"dry_bulb": 5, "wet_bulb": 0}
    b = {"dry_bulb": 5, "wet_bulb": -.1}
    result = engine.mix_air({"stream_a": a, "stream_b": b, "fraction_a": fraction})
    assert result["states"][-1]["wet_bulb"] == (a if fraction else b)["wet_bulb"]


@pytest.mark.parametrize("prop,value", [("density", .1), ("enthalpy", float("nan")), ("wet_bulb", 26)])
def test_inconsistent_state_cannot_reach_results_or_exports(client, monkeypatch, prop, value):
    original = engine._from_tw

    def inconsistent(*args, **kwargs):
        return {**original(*args, **kwargs), prop: value}

    monkeypatch.setattr(engine, "_from_tw", inconsistent)
    state = {"dry_bulb": 25, "relative_humidity": 50}
    for path in ("/api/calculate", "/api/chart"):
        response = client.post(path, json={"states": [state]})
        assert response.status_code == 422
        assert "inconsistent" in response.json()["detail"]
    assert tool(client, "calculate_state", state)["isError"]


def test_mixing_rejects_valid_state_that_fails_the_energy_balance(client, monkeypatch):
    original = engine.psy.GetTDryBulbFromEnthalpyAndHumRatio
    monkeypatch.setattr(engine.psy, "GetTDryBulbFromEnthalpyAndHumRatio", lambda h, w: original(h, w) + 1)
    request = {"stream_a": {"dry_bulb": 24, "humidity_ratio": .006},
               "stream_b": {"dry_bulb": 30, "humidity_ratio": .012}, "fraction_a": .25}
    response = client.post("/api/mix", json=request)
    assert response.status_code == 422
    assert "conserve" in response.json()["detail"]
