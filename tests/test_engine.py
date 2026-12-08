"""Physical reference, conservation, unit, and public-input regression checks."""
import concurrent.futures
import json
import math
import xml.etree.ElementTree as ET

import pytest
from pydantic import ValidationError

from psychro.charts import render_svg
from psychro.engine import (
    CalculationRequest,
    StateInput,
    calculate_process,
    calculate_state,
    mix_air,
    simulate_process,
)


def test_sea_level_reference_state():
    result = calculate_state({"dry_bulb": 25, "relative_humidity": 50})
    # Independently rounded engineering reference at 101.325 kPa.
    assert result["humidity_ratio"] == pytest.approx(0.009881, abs=0.000001)
    assert result["enthalpy"] == pytest.approx(50.322, abs=0.002)
    assert result["dew_point"] == pytest.approx(13.864, abs=0.002)
    assert result["wet_bulb"] == pytest.approx(17.889, abs=0.01)
    assert result["specific_volume"] == pytest.approx(0.8580, abs=0.0002)


def test_temperature_units_and_parallel_requests_do_not_mutate_psychrolib():
    def run(index):
        is_ip = index % 2
        result = calculate_process({
            "states": [{"dry_bulb": 77 if is_ip else 25, "relative_humidity": 50}],
            "units": "IP" if is_ip else "SI",
        })
        return result["states"][0]
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as executor:
        results = list(executor.map(run, range(200)))
    for index, state in enumerate(results):
        assert state["humidity_ratio"] == results[0]["humidity_ratio"]
        assert state["dry_bulb"] == (77 if index % 2 else 25)
        if index % 2:
            assert state["enthalpy"] * 2.326 == pytest.approx(results[0]["enthalpy"], abs=1e-8)


def test_equivalent_moisture_inputs():
    base = calculate_state({"dry_bulb": 25, "relative_humidity": 50})
    for field in ("wet_bulb", "dew_point", "humidity_ratio", "enthalpy"):
        result = calculate_state({"dry_bulb": 25, field: base[field]})
        assert result["humidity_ratio"] == pytest.approx(base["humidity_ratio"], abs=4e-7)
        assert result["enthalpy"] == pytest.approx(base["enthalpy"], abs=0.002)


def test_pressure_and_elevation_equivalence():
    request = {"states": [{"dry_bulb": 25, "relative_humidity": 50}], "elevation": 1609.344}
    elevated = calculate_process(request)
    assert elevated["pressure"] == pytest.approx(83.42, abs=0.1)
    equivalent = calculate_process({"states": request["states"], "pressure": elevated["pressure"]})
    for key, value in elevated["states"][0].items():
        if isinstance(value, float):
            assert equivalent["states"][0][key] == pytest.approx(value, rel=0, abs=1e-8)
        else:
            assert equivalent["states"][0][key] == value
    imperial = calculate_process({"states": [{"dry_bulb": 77, "relative_humidity": 50}], "units": "IP", "elevation": 5280})
    assert imperial["pressure_pa"] == elevated["pressure_pa"]
    assert imperial["states"][0]["humidity_ratio"] == elevated["states"][0]["humidity_ratio"]


def test_cooling_and_reheat_conserve_water_and_energy():
    result = simulate_process({
        "initial": {"label": "Outside", "dry_bulb": 35, "relative_humidity": 55},
        "steps": [
            {"kind": "cooling_coil", "target_dry_bulb": 12, "relative_humidity": 95},
            {"kind": "sensible", "target_dry_bulb": 18},
        ],
        "dry_air_mass_flow": 2,
    })
    first, second, third = result["states"]
    cooling, reheat = result["segments"]
    assert cooling["total_load"] < 0
    assert reheat["total_load"] > 0
    assert second["humidity_ratio"] == third["humidity_ratio"]
    assert cooling["condensate_rate"] == pytest.approx((first["humidity_ratio"] - second["humidity_ratio"]) * 2 * 3600, abs=1e-5)
    for segment in result["segments"]:
        assert segment["sensible_load"] + segment["latent_load"] == pytest.approx(segment["total_load"], abs=1e-8)
    assert reheat["latent_load"] == 0
    assert cooling["total_load"] + reheat["total_load"] == pytest.approx(2 * (third["enthalpy"] - first["enthalpy"]), abs=1e-8)


def test_load_and_mass_flow_unit_conversions():
    si = calculate_process({"states": [{"dry_bulb": 20, "relative_humidity": 30}, {"dry_bulb": 30, "relative_humidity": 60}], "dry_air_mass_flow": 1})
    ip = calculate_process({"states": [{"dry_bulb": 68, "relative_humidity": 30}, {"dry_bulb": 86, "relative_humidity": 60}], "dry_air_mass_flow": 132.27735731092654, "units": "IP"})
    assert ip["segments"][0]["total_load"] / 3412.14163312794 == pytest.approx(si["segments"][0]["total_load"], abs=1e-8)
    assert ip["segments"][0]["water_added_rate"] / 2.2046226218487757 == pytest.approx(si["segments"][0]["water_added_rate"], abs=1e-8)


def test_adiabatic_mixing_conserves_enthalpy_and_moisture():
    result = mix_air({"stream_a": {"dry_bulb": 35, "relative_humidity": 55}, "stream_b": {"dry_bulb": 24, "relative_humidity": 45}, "fraction_a": 0.25})
    a, b, mixed = result["states"]
    for key in ("enthalpy", "humidity_ratio"):
        assert mixed[key] == pytest.approx(a[key] * .25 + b[key] * .75, abs=1e-9)
    assert 24 < mixed["dry_bulb"] < 35
    assert result["segments"] == []
    assert result["mixing"]["enthalpy_balance_residual_kj_per_kg"] == 0


@pytest.mark.parametrize("efficiency", [0, .5, .85, 1])
def test_adiabatic_evaporative_process(efficiency):
    result = simulate_process({"initial": {"dry_bulb": 40, "relative_humidity": 15}, "steps": [{"kind": "evaporative", "efficiency": efficiency}], "dry_air_mass_flow": 1})
    inlet, outlet = result["states"]
    assert outlet["enthalpy"] == pytest.approx(inlet["enthalpy"], abs=1e-8)
    assert outlet["humidity_ratio"] >= inlet["humidity_ratio"]
    assert outlet["dry_bulb"] <= inlet["dry_bulb"]
    assert result["segments"][0]["total_load"] == pytest.approx(0, abs=1e-8)
    if efficiency == 1:
        assert outlet["relative_humidity"] == pytest.approx(100, abs=1e-7)


def test_isothermal_humidification():
    result = simulate_process({"initial": {"dry_bulb": 25, "relative_humidity": 30}, "steps": [{"kind": "humidification", "delta_humidity_ratio": .002}], "dry_air_mass_flow": 1})
    inlet, outlet = result["states"]
    assert inlet["dry_bulb"] == outlet["dry_bulb"]
    assert outlet["humidity_ratio"] - inlet["humidity_ratio"] == pytest.approx(.002, abs=1e-9)
    assert result["segments"][0]["water_added_rate"] == pytest.approx(7.2)


@pytest.mark.parametrize("state", [
    {"dry_bulb": 20},
    {"dry_bulb": 20, "relative_humidity": 50, "dew_point": 10},
    {"dry_bulb": 20, "relative_humidity": 101},
    {"dry_bulb": 20, "humidity_ratio": -.01},
    {"dry_bulb": 20, "dew_point": 21},
    {"dry_bulb": 20, "wet_bulb": 21},
    {"dry_bulb": 40, "wet_bulb": -10},
    {"dry_bulb": 20, "humidity_ratio": .03},
    {"dry_bulb": 20, "enthalpy": -10},
    {"dry_bulb": float("nan"), "relative_humidity": 50},
    {"dry_bulb": 20, "relative_humidity": float("inf")},
    {"dry_bulb": 100, "relative_humidity": 50},
])
def test_impossible_and_ambiguous_inputs_are_rejected(state):
    with pytest.raises(ValueError):
        calculate_state(state)


def test_supersaturated_mix_rejected():
    with pytest.raises(ValueError, match="supersaturated"):
        mix_air({"stream_a": {"dry_bulb": 30, "relative_humidity": 100}, "stream_b": {"dry_bulb": 0, "relative_humidity": 100}, "fraction_a": .5})


@pytest.mark.parametrize("kwargs", [{"pressure": 40}, {"pressure": 101.325, "elevation": 0}, {"elevation": 6000}, {"units": "kelvin"}, {"dry_air_mass_flow": 0}, {"unexpected": 1}])
def test_request_boundaries(kwargs):
    with pytest.raises(ValueError):
        calculate_process({"states": [{"dry_bulb": 25, "relative_humidity": 50}], **kwargs})


def test_sensible_cooling_below_dew_point_is_rejected():
    with pytest.raises(ValueError, match="supersaturated"):
        simulate_process({"initial": {"dry_bulb": 30, "relative_humidity": 80}, "steps": [{"kind": "sensible", "target_dry_bulb": 10}]})


def test_cooling_coil_cannot_add_heat_or_moisture():
    for temperature, humidity in [(40, 20), (25, 95)]:
        with pytest.raises(ValueError, match="cannot"):
            simulate_process({"initial": {"dry_bulb": 30, "relative_humidity": 40}, "steps": [{"kind": "cooling_coil", "target_dry_bulb": temperature, "relative_humidity": humidity}]})


def test_deterministic_escape_safe_chart_with_accessible_interaction_hooks():
    request = {"title": 'Cooling <script>alert(1)</script>', "states": [{"label": '<img src=x onerror="alert(1)">', "dry_bulb": 25, "relative_humidity": 50}, {"dry_bulb": 15, "relative_humidity": 80}]}
    result = calculate_process(request)
    assert json.dumps(result, sort_keys=True, allow_nan=False) == json.dumps(calculate_process(request), sort_keys=True, allow_nan=False)
    svg = render_svg(result)
    assert svg == render_svg(calculate_process(request))
    assert "<script>" not in svg
    assert "<img" not in svg
    tree = ET.fromstring(svg)
    markers = tree.findall('.//{http://www.w3.org/2000/svg}g[@data-state-index]')
    assert len(markers) == 2
    assert all(marker.attrib["tabindex"] == "0" for marker in markers)
    assert "BUILDVISION PSYCHROMETRICS" in svg


def test_single_and_extreme_state_charts_are_finite_xml():
    for t, rh, p in [(-80, 20, 50), (80, 90, 50), (0, 0, 101.325), (25, 100, 101.325)]:
        result = calculate_process({"states": [{"dry_bulb": t, "relative_humidity": rh}], "pressure": p})
        json.dumps(result, allow_nan=False)
        svg = render_svg(result)
        assert "NaN" not in svg and "Infinity" not in svg
        ET.fromstring(svg)


def test_evaporative_chart_path_preserves_enthalpy_between_endpoints():
    result = simulate_process({"initial": {"dry_bulb": 40, "relative_humidity": 15}, "steps": [{"kind": "evaporative", "efficiency": .85}]})
    path = result["chart_paths_si"][0]
    assert not path["illustrative"]
    for point in path["points"]:
        assert point["enthalpy"] == pytest.approx(result["states"][0]["enthalpy"], abs=1e-8)
    assert len(path["points"]) == 21


def test_mixing_paths_follow_dry_air_mass_balances():
    result = mix_air({"stream_a": {"dry_bulb": 35, "relative_humidity": 55}, "stream_b": {"dry_bulb": 24, "relative_humidity": 45}, "fraction_a": .25})
    for path in result["chart_paths_si"]:
        assert path["kind"] == "mixing"
        start = result["states"][path["from"]]
        end = result["states"][path["to"]]
        for index, point in enumerate(path["points"]):
            fraction = index / (len(path["points"]) - 1)
            for key in ("enthalpy", "humidity_ratio"):
                assert point[key] == pytest.approx(start[key] * (1-fraction) + end[key] * fraction, abs=1e-9)


@pytest.mark.parametrize("fraction,index", [(0, 1), (1, 0)])
def test_mixing_allows_full_bypass(fraction, index):
    result = mix_air({"stream_a": {"dry_bulb": 35, "relative_humidity": 50},
                     "stream_b": {"dry_bulb": 20, "relative_humidity": 40},
                     "fraction_a": fraction})
    for key in ("dry_bulb", "humidity_ratio", "enthalpy"):
        assert result["states"][2][key] == pytest.approx(result["states"][index][key], rel=0, abs=1e-10)
    assert result["mixing"]["fraction_a"] == fraction


@pytest.mark.parametrize("temperature", [-80, 80])
@pytest.mark.parametrize("fraction", [0, .1, .5, .9, 1])
@pytest.mark.parametrize("units", ["SI", "IP"])
def test_mixing_supported_temperature_endpoints_survives_roundoff(temperature, fraction, units):
    display_temperature = temperature * 1.8 + 32 if units == "IP" else temperature
    inlet = {"dry_bulb": display_temperature, "relative_humidity": 50}
    result = mix_air({"units": units, "stream_a": inlet, "stream_b": inlet, "fraction_a": fraction})
    mixed = result["states"][2]
    assert mixed["dry_bulb"] == display_temperature
    assert mixed["humidity_ratio"] == pytest.approx(result["states"][0]["humidity_ratio"], abs=1e-14)
    assert mixed["enthalpy"] == pytest.approx(result["states"][0]["enthalpy"], abs=1e-10)


@pytest.mark.parametrize("temperature", [-80.000001, 80.000001])
def test_temperature_roundoff_tolerance_does_not_expand_supported_range(temperature):
    with pytest.raises(ValueError, match="between -80 and 80"):
        simulate_process({"initial": {"dry_bulb": 25, "relative_humidity": 50},
                          "steps": [{"kind": "sensible", "target_dry_bulb": temperature}]})


def test_humidification_uses_saturation_instead_of_an_arbitrary_moisture_cap():
    result = simulate_process({"initial": {"dry_bulb": 75, "relative_humidity": 10},
                               "steps": [{"kind": "humidification", "delta_humidity_ratio": .2}]})
    assert result["states"][1]["humidity_ratio"] - result["states"][0]["humidity_ratio"] == pytest.approx(.2)
    assert result["states"][1]["relative_humidity"] <= 100
    with pytest.raises(ValueError, match="supersaturated"):
        simulate_process({"initial": {"dry_bulb": 25, "relative_humidity": 50},
                          "steps": [{"kind": "humidification", "delta_humidity_ratio": .2}]})


def test_mass_flow_limit_has_the_same_physical_value_in_both_unit_systems():
    mass_si = 900_000
    mass_ip = mass_si * 2.2046226218487757 * 60
    si = calculate_process({"states": [{"dry_bulb": 20, "relative_humidity": 40},
                                        {"dry_bulb": 30, "humidity_ratio": .005}],
                            "dry_air_mass_flow": mass_si})
    ip = calculate_process({"units": "IP", "states": [{"dry_bulb": 68, "relative_humidity": 40},
                                                       {"dry_bulb": 86, "humidity_ratio": .005}],
                            "dry_air_mass_flow": mass_ip})
    assert ip["segments"][0]["total_load"] / 3412.14163312794 == pytest.approx(si["segments"][0]["total_load"])
    for units, mass in [("SI", 1_000_001), ("IP", 1_000_001 * 2.2046226218487757 * 60)]:
        with pytest.raises(ValueError, match="must not exceed"):
            calculate_process({"units": units, "states": [{"dry_bulb": 25, "relative_humidity": 50}],
                               "dry_air_mass_flow": mass})


@pytest.mark.parametrize("temperature", [-80., 80.])
def test_boundary_temperatures_tolerate_unit_conversion_roundoff(temperature):
    perturbed = math.nextafter(temperature, math.copysign(math.inf, temperature))
    result = calculate_state({"dry_bulb": perturbed, "relative_humidity": 50})
    assert result["dry_bulb"] == temperature
    with pytest.raises(ValueError, match="between -80 and 80"):
        calculate_state({"dry_bulb": temperature + math.copysign(.001, temperature), "relative_humidity": 50})
