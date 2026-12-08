"""REST failures retain the fields needed to correct a process or air state."""

import pytest
from fastapi.testclient import TestClient

from app import app
from psychro.engine import StateInput, calculate_process, calculate_state


@pytest.fixture(scope="module")
def client():
    # REST validation does not need the single-use MCP session manager.
    connection = TestClient(app)
    yield connection
    connection.close()


def paths(response):
    assert response.status_code == 422
    return {tuple(issue["path"]) for issue in response.json()["issues"]}


def test_cooling_moisture_error_identifies_the_later_step(client):
    response = client.post("/api/simulate", json={
        "initial": {"dry_bulb": 24, "relative_humidity": 40},
        "steps": [{"kind": "sensible", "target_dry_bulb": 28},
                  {"kind": "cooling_coil", "target_dry_bulb": 23, "relative_humidity": 95}],
    })
    assert paths(response) == {("steps", 1, "target_dry_bulb"), ("steps", 1, "relative_humidity")}
    assert "cannot add moisture" in response.json()["detail"]
    assert all(issue["message"] == response.json()["detail"] for issue in response.json()["issues"])


@pytest.mark.parametrize("step,fields", [
    ({"kind": "cooling_coil", "target_dry_bulb": 30, "relative_humidity": 50}, {"target_dry_bulb"}),
    ({"kind": "sensible", "target_dry_bulb": 0}, {"target_dry_bulb"}),
    ({"kind": "humidification", "delta_humidity_ratio": .1}, {"delta_humidity_ratio"}),
    ({"kind": "evaporative", "efficiency": 1.1}, {"efficiency"}),
])
def test_process_errors_identify_editable_parameters(client, step, fields):
    response = client.post("/api/simulate", json={
        "initial": {"dry_bulb": 24, "relative_humidity": 50}, "steps": [step],
    })
    assert paths(response) == {("steps", 0, field) for field in fields}


@pytest.mark.parametrize("bad_state", [
    {"dry_bulb": 20, "dew_point": 30},
    {"dew_point": 10, "humidity_ratio": .009},
])
def test_custom_state_errors_identify_the_supplied_pair(client, bad_state):
    response = client.post("/api/calculate", json={
        "states": [{"dry_bulb": 24, "relative_humidity": 50}, bad_state],
    })
    assert paths(response) == {("states", 1, field) for field in bad_state}


def test_initial_state_errors_do_not_point_to_step_parameters(client):
    response = client.post("/api/simulate", json={
        "initial": {"dry_bulb": 20, "wet_bulb": 30},
        "steps": [{"kind": "sensible", "target_dry_bulb": 25}],
    })
    assert paths(response) == {("initial", "dry_bulb"), ("initial", "wet_bulb")}


def test_exhaust_state_errors_keep_the_wheel_and_nested_fields(client):
    response = client.post("/api/simulate", json={
        "initial": {"dry_bulb": 35, "relative_humidity": 50},
        "steps": [{"kind": "sensible", "target_dry_bulb": 36},
                  {"kind": "wheel", "wheel_type": "enthalpy",
                   "exhaust": {"dry_bulb": 20, "wet_bulb": 30},
                   "sensible_effectiveness": .75, "latent_effectiveness": .65}],
    })
    assert paths(response) == {("steps", 1, "exhaust", "dry_bulb"), ("steps", 1, "exhaust", "wet_bulb")}


def test_purge_error_identifies_the_active_airflow_field(client):
    response = client.post("/api/simulate", json={
        "initial": {"dry_bulb": 35, "relative_humidity": 50},
        "dry_air_mass_flow": 1,
        "steps": [{"kind": "wheel", "wheel_type": "enthalpy",
                   "exhaust": {"dry_bulb": 24, "relative_humidity": 45},
                   "sensible_effectiveness": .75, "latent_effectiveness": .65,
                   "purge_volume_flow": 10}],
    })
    assert paths(response) == {("steps", 0, "purge_volume_flow")}


def test_wheel_schema_errors_and_global_conditions_keep_precise_paths(client):
    response = client.post("/api/simulate", json={
        "initial": {"dry_bulb": 35, "relative_humidity": 50},
        "steps": [{"kind": "wheel", "wheel_type": "dry",
                   "exhaust": {"dry_bulb": 24, "relative_humidity": 45},
                   "sensible_effectiveness": .75, "latent_effectiveness": .65}],
    })
    assert paths(response) == {("steps", 0, "wheel_type"), ("steps", 0, "latent_effectiveness")}
    response = client.post("/api/calculate", json={
        "states": [{"dry_bulb": 24, "relative_humidity": 50}], "elevation": 6000,
    })
    assert paths(response) == {("elevation",)}


def test_mixing_identifies_the_invalid_inlet(client):
    response = client.post("/api/mix", json={
        "stream_a": {"dry_bulb": 24, "relative_humidity": 50},
        "stream_b": {"dry_bulb": 20, "dew_point": 30}, "fraction_a": .5,
    })
    assert paths(response) == {("stream_b", "dry_bulb"), ("stream_b", "dew_point")}


@pytest.mark.parametrize("temperature,pressure", [(-80, 101325), (-10, 50000), (5, 120000), (35, 50000)])
@pytest.mark.parametrize("units", ["SI", "IP"])
def test_saturated_results_remain_valid_when_reused_as_known_properties(temperature, pressure, units):
    temperature = temperature * 9 / 5 + 32 if units == "IP" else temperature
    state = calculate_state({"dry_bulb": temperature, "relative_humidity": 100}, units, pressure)
    assert 0 <= state["relative_humidity"] <= 100
    supplied = StateInput(dry_bulb=state["dry_bulb"], relative_humidity=state["relative_humidity"])
    recalculated = calculate_state(supplied, units, pressure)
    assert recalculated["humidity_ratio"] == pytest.approx(state["humidity_ratio"], abs=1e-12)


@pytest.mark.parametrize("step,fields", [
    ({"kind": "sensible"}, {"target_dry_bulb"}),
    ({"kind": "cooling_coil", "target_dry_bulb": 13}, {"relative_humidity"}),
    ({"kind": "evaporative"}, {"efficiency"}),
    ({"kind": "humidification"}, {"delta_humidity_ratio"}),
    ({"kind": "wheel", "wheel_type": "dry"}, {"exhaust", "sensible_effectiveness"}),
])
def test_missing_process_parameters_highlight_only_the_missing_fields(client, step, fields):
    response = client.post("/api/simulate", json={
        "initial": {"dry_bulb": 24, "relative_humidity": 50}, "steps": [step],
    })
    assert paths(response) == {("steps", 0, field) for field in fields}


@pytest.mark.parametrize("pressure", [50, 120])
def test_pressure_endpoints_survive_ip_conversion_and_result_round_trip(pressure):
    request = {"units": "IP", "pressure": pressure / 6.894757293168,
               "states": [{"dry_bulb": 75, "relative_humidity": 50}]}
    original = calculate_process(request)
    assert original["pressure_pa"] == pressure * 1000
    repeated = calculate_process({**request, "pressure": original["pressure"]})
    assert repeated["pressure_pa"] == original["pressure_pa"]


@pytest.mark.parametrize("pressure", [49.999, 120.001])
def test_pressure_outside_endpoints_is_still_rejected(client, pressure):
    response = client.post("/api/calculate", json={
        "states": [{"dry_bulb": 24, "relative_humidity": 50}], "pressure": pressure,
    })
    assert paths(response) == {("pressure",)}
