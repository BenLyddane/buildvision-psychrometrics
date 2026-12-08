"""Manual post-recovery purge allowance, four-station balances and chain flow."""
from copy import deepcopy

import pytest
from fastapi.testclient import TestClient

from app import app
from psychro.engine import CFM_PER_M3_S, LB_PER_KG, ProcessRequest, simulate_process
from psychro.presets import get_preset
from psychro.service import decode_chart, execute


def request_for(units="SI", wheel_type="enthalpy", purge=.1):
    request = deepcopy(get_preset(f"{wheel_type}_wheel", units)["request"])
    request["dry_air_mass_flow"] = 2 * (LB_PER_KG * 60 if units == "IP" else 1)
    request["steps"][0].update(exhaust_flow_ratio=.8, purge_fraction=purge)
    return request


@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("wheel_type", ["dry", "enthalpy"])
@pytest.mark.parametrize("fraction", [.05, .2, .6])
def test_purge_conserves_all_four_stations_and_reduces_delivered_recovery(units, wheel_type, fraction):
    result = simulate_process(request_for(units, wheel_type, fraction))
    wheel = result["segments"][0]["wheel"]
    inlet, outlet = result["states"]
    exhaust, final = wheel["exhaust_inlet"], wheel["exhaust_outlet"]
    m1, m2 = wheel["supply_dry_air_mass_flow"], wheel["supply_outlet_dry_air_mass_flow"]
    m3, m4 = wheel["exhaust_dry_air_mass_flow"], wheel["exhaust_outlet_dry_air_mass_flow"]
    purge = wheel["purge_dry_air_mass_flow"]
    assert purge == pytest.approx(m1 * fraction)
    assert m2 == pytest.approx(m1 - purge)
    assert m4 == pytest.approx(m3 + purge)
    assert m1 + m3 == pytest.approx(m2 + m4)
    for property in ("enthalpy", "humidity_ratio"):
        entering = m1 * inlet[property] + m3 * exhaust[property]
        leaving = m2 * outlet[property] + m4 * final[property]
        assert entering == pytest.approx(leaving, rel=1e-8, abs=1e-7)
        expected = (m3 * wheel["exhaust_core_outlet"][property] + purge * outlet[property]) / m4
        assert final[property] == pytest.approx(expected, abs=1e-8)
    assert wheel["enthalpy_balance_residual"] == pytest.approx(0, abs=1e-10)
    assert wheel["humidity_ratio_balance_residual"] == pytest.approx(0, abs=1e-12)
    assert wheel["delivered_total_load"] == pytest.approx(wheel["total_load"] * (1 - fraction))
    assert wheel["delivered_total_load"] + wheel["purge_total_load"] == pytest.approx(wheel["total_load"])
    assert wheel["delivered_sensible_load"] + wheel["delivered_latent_load"] == pytest.approx(wheel["delivered_total_load"])
    assert wheel["delivered_moisture_transfer_rate"] == pytest.approx(wheel["moisture_transfer_rate"] * (1 - fraction))
    assert result["state_dry_air_mass_flows"] == pytest.approx([m1, m2])
    if wheel_type == "dry":
        assert outlet["humidity_ratio"] == inlet["humidity_ratio"]
        assert wheel["moisture_transfer_rate"] == 0


@pytest.mark.parametrize("units", ["SI", "IP"])
@pytest.mark.parametrize("field", ["purge_fraction", "purge_volume_flow"])
def test_zero_and_omitted_purge_produce_identical_states_transfers_and_flows(units, field):
    request = request_for(units, purge=0)
    del request["steps"][0]["purge_fraction"]
    baseline = simulate_process(request)
    request["steps"][0][field] = 0
    explicit = simulate_process(request)
    for key in ("states", "segments", "state_dry_air_mass_flows", "chart_points_si", "chart_paths_si"):
        assert explicit[key] == baseline[key]
    wheel = baseline["segments"][0]["wheel"]
    assert wheel["exhaust_core_outlet"] == wheel["exhaust_outlet"]
    assert wheel["delivered_total_load"] == wheel["total_load"]
    assert wheel["purge_dry_air_mass_flow"] == wheel["purge_volume_flow"] == 0


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_actual_purge_volume_and_fraction_describe_the_same_diversion(units):
    fraction_request = request_for(units, purge=.15)
    expected = simulate_process(fraction_request)
    volume_request = deepcopy(fraction_request)
    del volume_request["steps"][0]["purge_fraction"]
    volume_request["steps"][0]["purge_volume_flow"] = expected["segments"][0]["wheel"]["purge_volume_flow"]
    actual = simulate_process(volume_request)
    a, b = actual["segments"][0]["wheel"], expected["segments"][0]["wheel"]
    assert a["purge_fraction"] == pytest.approx(.15)
    assert actual["states"] == expected["states"]
    assert a["exhaust_outlet"] == b["exhaust_outlet"]
    assert a["purge_dry_air_mass_flow"] == pytest.approx(b["purge_dry_air_mass_flow"])
    assert a["purge_volume_flow"] == volume_request["steps"][0]["purge_volume_flow"]
    assert "purge_fraction" not in actual["process_steps"][0]


def test_purge_si_ip_conversion_preserves_every_stream_and_signed_load():
    si = simulate_process(request_for())
    ip = simulate_process(request_for("IP"))
    a, b = si["segments"][0]["wheel"], ip["segments"][0]["wheel"]
    for key in ("purge_dry_air_mass_flow", "supply_outlet_dry_air_mass_flow", "exhaust_outlet_dry_air_mass_flow"):
        assert a[key] == pytest.approx(b[key] / (LB_PER_KG * 60))
    for key in ("purge_volume_flow", "supply_outlet_volume_flow", "exhaust_outlet_volume_flow"):
        assert a[key] == pytest.approx(b[key] / CFM_PER_M3_S)
    for key in ("total_load", "delivered_total_load", "delivered_sensible_load", "delivered_latent_load", "purge_total_load"):
        assert a[key] == pytest.approx(b[key] / 3412.14163312794)
    for key in ("exhaust_core_outlet", "exhaust_outlet"):
        assert a[key]["dry_bulb"] == pytest.approx((b[key]["dry_bulb"] - 32) / 1.8)
        assert a[key]["humidity_ratio"] == b[key]["humidity_ratio"]


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_downstream_coil_uses_remaining_supply_mass(units):
    request = request_for(units, purge=.25)
    request["steps"].append({"kind": "sensible", "target_dry_bulb": 104 if units == "IP" else 40})
    result = simulate_process(request)
    wheel, downstream = result["segments"]
    remaining = request["dry_air_mass_flow"] * .75
    assert result["dry_air_mass_flow"] == request["dry_air_mass_flow"]
    assert result["state_dry_air_mass_flows"] == pytest.approx([request["dry_air_mass_flow"], remaining, remaining])
    assert downstream["dry_air_mass_flow"] == pytest.approx(remaining)
    mass_si = remaining / (LB_PER_KG * 60 if units == "IP" else 1)
    dh_si = (result["states"][2]["enthalpy"] - result["states"][1]["enthalpy"]) * (2.326 if units == "IP" else 1)
    assert downstream["total_load"] == pytest.approx(mass_si * dh_si * (3412.14163312794 if units == "IP" else 1), rel=1e-8)
    assert wheel["total_load"] == pytest.approx(wheel["wheel"]["total_load"])


def test_serial_wheels_apply_purge_to_each_wheels_own_entering_flow():
    request = request_for(purge=.1)
    second = {"kind": "wheel", "wheel_type": "dry", "exhaust": {"dry_bulb": 24, "relative_humidity": 45},
              "sensible_effectiveness": .4, "exhaust_volume_flow": .8, "purge_fraction": .2}
    request["steps"].append(second)
    result = simulate_process(request)
    first = result["segments"][0]["wheel"]
    last = result["segments"][1]["wheel"]
    assert last["supply_dry_air_mass_flow"] == pytest.approx(first["supply_outlet_dry_air_mass_flow"])
    assert last["supply_outlet_dry_air_mass_flow"] == pytest.approx(2 * .9 * .8)
    assert last["purge_dry_air_mass_flow"] == pytest.approx(2 * .9 * .2)
    assert last["exhaust_flow_ratio"] == pytest.approx(.8 / last["exhaust_inlet"]["specific_volume"] / 1.8, rel=1e-8)
    assert result["state_dry_air_mass_flows"] == pytest.approx([2, 1.8, 1.44])
    assert last["enthalpy_balance_residual"] == pytest.approx(0, abs=1e-10)


def test_fixed_actual_purge_volume_uses_new_supply_outlet_specific_volume_after_edits():
    request = request_for()
    del request["steps"][0]["purge_fraction"]
    request["steps"][0]["purge_volume_flow"] = .15
    before = simulate_process(request)["segments"][0]["wheel"]
    request.pop("elevation")
    request["pressure"] = 80
    request["initial"]["dry_bulb"] = 38
    result = simulate_process(request)
    after = result["segments"][0]["wheel"]
    assert before["purge_volume_flow"] == after["purge_volume_flow"] == .15
    assert before["purge_dry_air_mass_flow"] != pytest.approx(after["purge_dry_air_mass_flow"])
    assert after["purge_dry_air_mass_flow"] == pytest.approx(.15 / result["states"][1]["specific_volume"], rel=1e-8)


@pytest.mark.parametrize("field,value", [("purge_fraction", -1), ("purge_fraction", 1), ("purge_fraction", 1.1),
                                         ("purge_fraction", float("nan")), ("purge_volume_flow", -1), ("purge_volume_flow", float("inf"))])
def test_invalid_purge_inputs_fail_validation(field, value):
    request = request_for()
    del request["steps"][0]["purge_fraction"]
    request["steps"][0][field] = value
    with pytest.raises(ValueError):
        simulate_process(request)


def test_conflicting_purge_bases_and_non_wheel_purge_are_rejected():
    request = request_for()
    request["steps"][0]["purge_volume_flow"] = 0
    with pytest.raises(ValueError, match="not both"):
        simulate_process(request)
    request["steps"] = [{"kind": "sensible", "target_dry_bulb": 40, "purge_fraction": 0}]
    with pytest.raises(ValueError, match="requires exactly"):
        simulate_process(request)


@pytest.mark.parametrize("field", ["purge_fraction", "purge_volume_flow"])
def test_positive_purge_requires_flow_but_zero_purge_preserves_state_only_use(field):
    request = request_for()
    del request["dry_air_mass_flow"]
    del request["steps"][0]["purge_fraction"]
    request["steps"][0][field] = .1
    with pytest.raises(ValueError, match="purge requires supply"):
        simulate_process(request)
    request["steps"][0][field] = 0
    result = simulate_process(request)
    assert result["segments"][0]["wheel"]["supply_outlet_dry_air_mass_flow"] is None


@pytest.mark.parametrize("factor", [1, 1.01, 100])
def test_purge_cannot_consume_all_or_more_than_available_supply(factor):
    request = request_for(purge=0)
    available = simulate_process(request)["segments"][0]["wheel"]["supply_outlet_volume_flow"]
    del request["steps"][0]["purge_fraction"]
    request["steps"][0]["purge_volume_flow"] = available * factor
    with pytest.raises(ValueError, match="less than gross supply"):
        simulate_process(request)


def test_final_exhaust_mass_cap_includes_purge():
    request = request_for(purge=.1)
    request["dry_air_mass_flow"] = 1_000_000
    request["steps"][0]["exhaust_flow_ratio"] = 1
    with pytest.raises(ValueError, match="exhaust outlet dry-air mass flow including purge"):
        simulate_process(request)


def test_supersaturated_exhaust_mix_is_rejected_even_when_both_core_outlets_are_valid():
    request = request_for(wheel_type="dry")
    request["initial"] = {"dry_bulb": 35, "relative_humidity": 100}
    request["steps"][0].update(exhaust={"dry_bulb": 0, "relative_humidity": 100}, sensible_effectiveness=0)
    with pytest.raises(ValueError, match="after purge:.*supersaturated"):
        simulate_process(request)


@pytest.mark.parametrize("units", ["SI", "IP"])
def test_purge_recipe_and_four_station_result_survive_api_share_round_trip(units):
    request = request_for(units)
    before = deepcopy(request)
    response = TestClient(app).post("/api/simulate", json=request)
    assert response.status_code == 200, response.text
    result = response.json()
    mode, model = decode_chart(result["interactive_chart_url"].rsplit("/", 1)[1])
    assert model.steps[0].purge_fraction == .1
    assert model.steps[0].purge_volume_flow is None
    restored = execute(mode, model, include_svg=False)
    assert restored["segments"] == result["segments"]
    assert restored["state_dry_air_mass_flows"] == result["state_dry_air_mass_flows"]
    assert request == before
    assert "purge_volume_flow" not in ProcessRequest.model_validate(request).model_dump(exclude_none=True)["steps"][0]
