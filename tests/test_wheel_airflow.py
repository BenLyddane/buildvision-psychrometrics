"""Actual exhaust airflow remains an independent, reproducible wheel input."""
from copy import deepcopy

import psychrolib as psy
import pytest
from fastapi.testclient import TestClient

from app import app
from psychro.engine import CFM_PER_M3_S, LB_PER_KG, ProcessRequest, simulate_process
from psychro.presets import get_preset
from psychro.service import decode_chart, execute


def request_for(units="SI", wheel_type="enthalpy", volume_si=.7, supply_mass_si=1.2):
    request = deepcopy(get_preset(f"{wheel_type}_wheel", units)["request"])
    step = request["steps"][0]
    del step["exhaust_flow_ratio"]
    step["exhaust_volume_flow"] = volume_si * (CFM_PER_M3_S if units == "IP" else 1)
    request["dry_air_mass_flow"] = supply_mass_si * (LB_PER_KG * 60 if units == "IP" else 1)
    return request


def exhaust_specific_volume(temperature=24, rh=45, pressure=101325):
    humidity = psy.GetHumRatioFromRelHum(temperature, rh / 100, pressure)
    return psy.GetMoistAirVolume(temperature, humidity, pressure)


@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("wheel_type", ["dry", "enthalpy"])
def test_actual_exhaust_flow_matches_independently_resolved_mass_ratio(units, wheel_type):
    request = request_for(units, wheel_type)
    volume = exhaust_specific_volume()
    expected_mass = .7 / volume
    expected_ratio = expected_mass / 1.2
    legacy = deepcopy(request)
    del legacy["steps"][0]["exhaust_volume_flow"]
    legacy["steps"][0]["exhaust_flow_ratio"] = expected_ratio
    result = simulate_process(request)
    reference = simulate_process(legacy)
    wheel = result["segments"][0]["wheel"]
    assert wheel["exhaust_flow_ratio"] == pytest.approx(expected_ratio, rel=1e-12)
    assert wheel["exhaust_dry_air_mass_flow"] == pytest.approx(expected_mass * (LB_PER_KG * 60 if units == "IP" else 1))
    assert result["states"] == reference["states"]
    assert wheel["exhaust_outlet"] == reference["segments"][0]["wheel"]["exhaust_outlet"]
    assert wheel["enthalpy_balance_residual"] == pytest.approx(0, abs=1e-10)
    assert wheel["humidity_ratio_balance_residual"] == pytest.approx(0, abs=1e-12)


def test_actual_flow_si_ip_requests_have_equivalent_states_and_loads():
    si = simulate_process(request_for())
    ip = simulate_process(request_for("IP"))
    a, b = si["segments"][0]["wheel"], ip["segments"][0]["wheel"]
    assert a["exhaust_flow_ratio"] == pytest.approx(b["exhaust_flow_ratio"], rel=1e-12)
    assert a["total_load"] == pytest.approx(b["total_load"] / 3412.14163312794)
    assert a["exhaust_dry_air_mass_flow"] == pytest.approx(b["exhaust_dry_air_mass_flow"] / (LB_PER_KG * 60))
    for first, second in [(si["states"][1], ip["states"][1]), (a["exhaust_outlet"], b["exhaust_outlet"])]:
        assert first["dry_bulb"] == pytest.approx((second["dry_bulb"] - 32) / 1.8)
        assert first["humidity_ratio"] == second["humidity_ratio"]


@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("temperature,rh,pressure", [(24, 45, 80000), (30, 35, 101325), (19, 55, 95000)])
def test_air_state_and_pressure_edits_keep_actual_volume_and_recompute_mass(units, temperature, rh, pressure):
    request = request_for(units)
    del request["elevation"]
    request["pressure"] = pressure / (6894.757293168 if units == "IP" else 1000)
    request["steps"][0]["exhaust"] = {"dry_bulb": temperature * 1.8 + 32 if units == "IP" else temperature, "relative_humidity": rh}
    before = deepcopy(request)
    result = simulate_process(request)
    wheel = result["segments"][0]["wheel"]
    expected_mass = .7 / exhaust_specific_volume(temperature, rh, pressure)
    assert wheel["exhaust_dry_air_mass_flow"] == pytest.approx(expected_mass * (LB_PER_KG * 60 if units == "IP" else 1))
    assert wheel["exhaust_flow_ratio"] == pytest.approx(expected_mass / 1.2)
    assert result["process_steps"][0]["exhaust_volume_flow"] == before["steps"][0]["exhaust_volume_flow"]
    assert "exhaust_flow_ratio" not in result["process_steps"][0]
    assert request == before


def test_supply_and_exhaust_flow_can_change_independently():
    base = simulate_process(request_for())["segments"][0]["wheel"]
    supply = simulate_process(request_for(supply_mass_si=2.4))["segments"][0]["wheel"]
    exhaust = simulate_process(request_for(volume_si=1.4))["segments"][0]["wheel"]
    assert supply["exhaust_dry_air_mass_flow"] == pytest.approx(base["exhaust_dry_air_mass_flow"])
    assert supply["exhaust_flow_ratio"] == pytest.approx(base["exhaust_flow_ratio"] / 2)
    assert exhaust["supply_dry_air_mass_flow"] == base["supply_dry_air_mass_flow"]
    assert exhaust["exhaust_flow_ratio"] == pytest.approx(base["exhaust_flow_ratio"] * 2)


def test_legacy_ratio_and_state_only_wheels_keep_existing_behavior():
    request = request_for()
    del request["dry_air_mass_flow"]
    del request["steps"][0]["exhaust_volume_flow"]
    result = simulate_process(request)
    assert result["process_steps"][0]["exhaust_flow_ratio"] == 1
    assert result["segments"][0]["wheel"]["exhaust_dry_air_mass_flow"] is None
    request["steps"][0]["exhaust_flow_ratio"] = .7
    assert simulate_process(request)["segments"][0]["wheel"]["exhaust_flow_ratio"] == .7


def test_volume_and_ratio_are_mutually_exclusive():
    request = request_for()
    request["steps"][0]["exhaust_flow_ratio"] = 1
    with pytest.raises(ValueError, match="not both"):
        ProcessRequest.model_validate(request)


def test_actual_exhaust_flow_requires_supply_mass():
    request = request_for()
    del request["dry_air_mass_flow"]
    with pytest.raises(ValueError, match="requires supply dry_air_mass_flow"):
        ProcessRequest.model_validate(request)


@pytest.mark.parametrize("value", [0, -1, float("nan"), float("inf"), -float("inf")])
def test_actual_exhaust_flow_rejects_invalid_volume(value):
    request = request_for()
    request["steps"][0]["exhaust_volume_flow"] = value
    with pytest.raises(ValueError):
        simulate_process(request)


def test_volume_is_rejected_for_non_wheel_steps():
    request = request_for()
    request["steps"] = [{"kind": "sensible", "target_dry_bulb": 40, "exhaust_volume_flow": 1}]
    with pytest.raises(ValueError, match="requires exactly"):
        ProcessRequest.model_validate(request)


@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("ratio", [1e-6, 1e6])
def test_derived_ratio_accepts_supported_boundaries(units, ratio):
    request = request_for(units, "dry", exhaust_specific_volume(), 1 / ratio)
    request["steps"][0]["sensible_effectiveness"] = 0
    wheel = simulate_process(request)["segments"][0]["wheel"]
    assert wheel["exhaust_flow_ratio"] == pytest.approx(ratio, rel=1e-12)


@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("ratio", [0.999e-6, 1.001e6, 1e-320, 1e308])
def test_derived_ratio_rejects_outside_limits_and_overflow(units, ratio):
    request = request_for(units, "dry", exhaust_specific_volume() * ratio, 1)
    with pytest.raises(ValueError, match="mass-flow ratio|finite"):
        simulate_process(request)


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_actual_exhaust_mass_limit_is_checked_before_wheel_transfer(units):
    request = request_for(units, "dry", exhaust_specific_volume() * 1_000_001, 1_000_000)
    with pytest.raises(ValueError, match="exhaust dry-air mass flow must not exceed"):
        simulate_process(request)
    request = request_for(units, "dry", exhaust_specific_volume() * 1_000_000, 1_000_000)
    request["steps"][0]["sensible_effectiveness"] = 0
    assert simulate_process(request)["segments"][0]["wheel"]["exhaust_flow_ratio"] == pytest.approx(1)


def test_tiny_ip_supply_flow_fails_cleanly_instead_of_dividing_by_zero():
    request = request_for("IP")
    request["dry_air_mass_flow"] = 5e-324
    with pytest.raises(ValueError, match="positive supply"):
        simulate_process(request)


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_api_and_share_round_trip_preserve_volume_without_derived_ratio(units):
    request = request_for(units)
    model = ProcessRequest.model_validate(request)
    before = model.model_dump(exclude_none=True)
    response = TestClient(app).post("/api/simulate", json=request)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["inputs"] == before
    assert result["inputs"]["steps"][0]["exhaust_volume_flow"] == request["steps"][0]["exhaust_volume_flow"]
    assert "exhaust_flow_ratio" not in result["inputs"]["steps"][0]
    mode, restored = decode_chart(result["interactive_chart_url"].rsplit("/", 1)[1])
    assert restored.model_dump(exclude_none=True) == before
    assert execute(mode, restored, include_svg=False)["segments"] == result["segments"]
    simulate_process(model)
    assert model.model_dump(exclude_none=True) == before
