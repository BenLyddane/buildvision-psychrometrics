"""Physical process precision and complete state presentation."""
import pytest

from psychro.engine import LB_PER_KG, calculate_state, simulate_process
from psychro.equation_calculators import CALCULATORS, calculate_equation


CATALOG = {item["id"]: item for item in CALCULATORS}


@pytest.mark.parametrize("kind", ["sensible", "humidification"])
def test_small_valid_process_flows_and_transfers_do_not_round_to_zero(kind):
    step = {"kind": "sensible", "target_dry_bulb": 30} if kind == "sensible" else {"kind": "humidification", "delta_humidity_ratio": 1e-11}
    request = {"initial": {"dry_bulb": 25, "relative_humidity": 30}, "dry_air_mass_flow": 1e-12, "steps": [step]}
    result = simulate_process(request)
    segment = result["segments"][0]
    assert segment["dry_air_mass_flow"] == 1e-12
    assert segment["total_load"] > 0
    assert segment["total_load"] == pytest.approx(segment["delta_enthalpy"] * 1e-12, rel=1e-12, abs=0)
    if kind == "humidification":
        assert segment["delta_humidity_ratio"] == pytest.approx(1e-11, rel=1e-6, abs=0)
        assert segment["water_added_rate"] == pytest.approx(1e-11 * 1e-12 * 3600, rel=1e-6, abs=0)
    ip_step = {**step, "target_dry_bulb": 86} if kind == "sensible" else step
    ip = simulate_process({**request, "units": "IP", "initial": {"dry_bulb": 77, "relative_humidity": 30},
                           "dry_air_mass_flow": 1e-12 * LB_PER_KG * 60, "steps": [ip_step]})["segments"][0]
    assert ip["total_load"] / 3412.14163312794 == pytest.approx(segment["total_load"], rel=1e-10, abs=0)


def test_roundoff_tolerance_does_not_allow_cooling_coil_to_add_heat_or_water():
    inlet = calculate_state({"dry_bulb": 25, "relative_humidity": 30})
    result = simulate_process({"initial": {"dry_bulb": 25, "humidity_ratio": inlet["humidity_ratio"] - 1e-12},
                               "steps": [{"kind": "cooling_coil", "target_dry_bulb": 25 + 1e-10, "relative_humidity": 30}],
                               "dry_air_mass_flow": 1})
    segment = result["segments"][0]
    assert segment["total_load"] == 0
    assert segment["water_added_rate"] == 0
    assert result["states"][1]["dry_bulb"] == result["states"][0]["dry_bulb"]
    assert result["states"][1]["humidity_ratio"] == result["states"][0]["humidity_ratio"]


def test_zero_evaporative_effectiveness_is_exact_bypass():
    result = simulate_process({"initial": {"dry_bulb": 33, "relative_humidity": 17},
                               "steps": [{"kind": "evaporative", "efficiency": 0}], "dry_air_mass_flow": 3.7})
    assert result["segments"][0]["total_load"] == 0
    assert result["segments"][0]["delta_humidity_ratio"] == 0


@pytest.mark.parametrize("calculator", ["sensible-treatment", "specified-cooling-coil", "isothermal-humidification", "direct-evaporative-cooling", "state-heat-loads", "actual-cfm-heat-loads", "adiabatic-air-mixing"])
def test_process_equations_return_complete_distinct_station_groups_and_charts(calculator):
    inputs = {field["key"]: field["default"] for field in CATALOG[calculator]["inputs"]}
    result = calculate_equation({"calculator_id": calculator, "inputs": inputs, "diagram_units": "IP"})
    groups = ("stream_a", "stream_b", "mixed") if calculator == "adiabatic-air-mixing" else ("entering", "leaving")
    for group in groups:
        rows = [row for row in result["results"] if row.get("group_id") == group]
        assert len(rows) == 8
        assert all(row["group_label"] and row["key"].startswith(group + "_") for row in rows)
        assert {row["key"].removeprefix(group + "_") for row in rows} == {"dry_bulb", "relative_humidity", "humidity_ratio", "enthalpy", "wet_bulb", "dew_point", "specific_volume", "density"}
    chart = result["psychrometric_chart_result"]
    assert chart["units"]["system"] == "IP"
    assert len(chart["states"]) == len(groups)
    assert result["psychrometric_chart_svg"] == chart["chart_svg"]
    assert len({row["key"] for row in result["results"]}) == len(result["results"])
