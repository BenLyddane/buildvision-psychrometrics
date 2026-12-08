"""One-value effectiveness and forward/inverse station contracts."""
from copy import deepcopy
from itertools import product

import pytest

from psychro.engine import LB_PER_KG, calculate_state, simulate_process
from psychro.equation_calculators import CALCULATORS, calculate_equation, convert_equation_inputs
from psychro.presets import get_preset


CATALOG = {item["id"]: item for item in CALCULATORS}


def inputs_for(mode="total", ratio=1, winter=False, purge="none"):
    calculator = "dry-wheel" if mode == "dry" else "enthalpy-wheel"
    inputs = {field["key"]: field["default"] for field in CATALOG[calculator]["inputs"]}
    if mode == "total":
        inputs.pop("sensible_effectiveness")
        inputs.pop("latent_effectiveness")
        inputs["total_effectiveness"] = .67
    else:
        inputs["sensible_effectiveness"] = .67
        if mode == "separate":
            inputs["latent_effectiveness"] = .58
    states = [calculate_state({"dry_bulb": t, "humidity_ratio": w}) for t, w in
              (((8, .002), (22, .004)) if winter else ((35, .012), (24, .008)))]
    for prefix, side, state, mass in zip(("entering", "leaving"), ("supply", "exhaust"), states, (1.3, 1.3 * ratio)):
        inputs[prefix + "_temperature"] = state["dry_bulb"]
        inputs[prefix + "_rh"] = state["relative_humidity"]
        inputs[side + "_airflow"] = mass * state["specific_volume"]
    if purge == "fraction":
        inputs["purge_fraction"] = .08
    elif purge == "volume":
        inputs.pop("purge_fraction")
        inputs["purge_volume_flow"] = .05
    return calculator, inputs


@pytest.mark.parametrize("ratio", [.25, .7, 1, 2, 4])
@pytest.mark.parametrize("effectiveness", [0, .7, 1])
def test_total_meets_entered_enthalpy_effectiveness_and_conserves_both_streams(ratio, effectiveness):
    request = deepcopy(get_preset("enthalpy_wheel")["request"])
    step = request["steps"][0]
    step.pop("sensible_effectiveness")
    step.pop("latent_effectiveness")
    step.update(total_effectiveness=effectiveness, exhaust_flow_ratio=ratio)
    result = simulate_process(request)
    outside, supply = result["states"]
    wheel = result["segments"][0]["wheel"]
    return_air, exhaust = wheel["exhaust_inlet"], wheel["exhaust_outlet"]
    for key in ("enthalpy", "humidity_ratio"):
        expected = outside[key] + effectiveness * min(1, ratio) * (return_air[key] - outside[key])
        assert supply[key] == pytest.approx(expected, rel=1e-10, abs=1e-12)
        assert outside[key] + ratio * return_air[key] == pytest.approx(supply[key] + ratio * exhaust[key], abs=1e-10)
    assert wheel["total_effectiveness"] == effectiveness
    assert wheel["effectiveness_mode"] == "total"
    assert "moisture effectiveness" in wheel["basis"].lower()
    if effectiveness == 0:
        assert wheel["total_load"] == 0


@pytest.mark.parametrize("bad", [-.01, 1.01, float("nan"), float("inf")])
def test_total_invalid_values_and_conflicts_fail(bad):
    calculator, inputs = inputs_for()
    with pytest.raises(ValueError):
        calculate_equation({"calculator_id": calculator, "inputs": inputs | {"total_effectiveness": bad}})
    for other in ("sensible_effectiveness", "latent_effectiveness"):
        with pytest.raises(ValueError, match="not both"):
            calculate_equation({"calculator_id": calculator, "inputs": inputs | {other: 0}})


def test_total_is_not_accepted_on_a_dry_wheel_or_unrelated_process():
    for kind in ("dry", "sensible"):
        step = {"kind": "wheel", "wheel_type": kind, "exhaust": {"dry_bulb": 24, "relative_humidity": 50}, "total_effectiveness": .7}
        if kind == "sensible":
            step = {"kind": kind, "target_dry_bulb": 30, "total_effectiveness": .7}
        with pytest.raises(ValueError):
            simulate_process({"initial": {"dry_bulb": 35, "relative_humidity": 50}, "steps": [step]})


@pytest.mark.parametrize("mode,ratio,winter,purge", list(product(("dry", "separate", "total"), (.45, 1, 1.7), (False, True), ("none", "fraction", "volume"))))
def test_all_known_station_combinations_recover_the_same_four_states(mode, ratio, winter, purge):
    calculator, inputs = inputs_for(mode, ratio, winter, purge)
    baseline = calculate_equation({"calculator_id": calculator, "inputs": inputs})
    for supply_point, exhaust_point in product(("inlet", "outlet"), repeat=2):
        selected = dict(inputs)
        names = {"supply": "outside_air" if supply_point == "inlet" else "supply_outlet",
                 "exhaust": "return_air" if exhaust_point == "inlet" else "exhaust_outlet"}
        for prefix, side in (("entering", "supply"), ("leaving", "exhaust")):
            state = baseline["wheel_states"][names[side]]
            selected[prefix + "_temperature"] = state["dry_bulb"]
            selected[prefix + "_rh"] = state["relative_humidity"]
            selected[side + "_airflow"] = baseline["wheel_airflows"][names[side]]
        result = calculate_equation({"calculator_id": calculator, "inputs": selected,
                                     "wheel_points": {"supply": supply_point, "exhaust": exhaust_point}})
        for station, state in baseline["wheel_states"].items():
            for property in ("dry_bulb", "humidity_ratio", "enthalpy", "relative_humidity"):
                assert result["wheel_states"][station][property] == pytest.approx(state[property], abs=1e-6)
        assert result["wheel_airflows"] == pytest.approx(baseline["wheel_airflows"], abs=1e-8)


def test_inverse_station_supports_other_property_pairs_and_ip_units():
    calculator, inputs = inputs_for(purge="volume")
    baseline = calculate_equation({"calculator_id": calculator, "inputs": inputs})
    points = {"supply": "outlet", "exhaust": "outlet"}
    for prefix, station, side in (("entering", "supply_outlet", "supply"), ("leaving", "exhaust_outlet", "exhaust")):
        state = baseline["wheel_states"][station]
        inputs.pop(prefix + "_temperature")
        inputs.pop(prefix + "_rh")
        inputs[prefix + "_enthalpy"] = state["enthalpy"]
        inputs[prefix + "_humidity_ratio"] = state["humidity_ratio"]
        inputs[side + "_airflow"] = baseline["wheel_airflows"][station]
    units = {key: "Btu/lb dry air" if key.endswith("enthalpy") else "grains/lb dry air" if key.endswith("humidity_ratio")
             else "CFM" if key.endswith("airflow") or key == "purge_volume_flow" else "%" if key == "total_effectiveness"
             else "psi" for key in inputs}
    converted = convert_equation_inputs(calculator, inputs, target_units=units, wheel_points=points)
    result = calculate_equation({"calculator_id": calculator, "inputs": converted["inputs"], "input_units": converted["input_units"],
                                 "wheel_points": points, "diagram_units": "IP"})
    assert converted["wheel_points"] == points
    assert result["wheel_states"]["outside_air"]["dry_bulb"] == pytest.approx(35)
    assert result["wheel_airflows"] == pytest.approx(baseline["wheel_airflows"])
    chart = result["psychrometric_chart_result"]
    assert chart["units"]["system"] == "IP"
    assert chart["states"][0]["dry_bulb"] == pytest.approx(95)
    assert chart["dry_air_mass_flow"] == pytest.approx(1.3 * LB_PER_KG * 60)
    assert len(chart["chart_states"]) == 4


@pytest.mark.parametrize("mode", ["separate", "total"])
def test_singular_two_outlet_inverse_fails_explicitly(mode):
    calculator, inputs = inputs_for(mode)
    for key in ("sensible_effectiveness", "latent_effectiveness", "total_effectiveness"):
        if key in inputs:
            inputs[key] = .5
    baseline = calculate_equation({"calculator_id": calculator, "inputs": inputs})
    for prefix, station, side in (("entering", "supply_outlet", "supply"), ("leaving", "exhaust_outlet", "exhaust")):
        state = baseline["wheel_states"][station]
        inputs[prefix + "_temperature"] = state["dry_bulb"]
        inputs[prefix + "_rh"] = state["relative_humidity"]
        inputs[side + "_airflow"] = baseline["wheel_airflows"][station]
    with pytest.raises(ValueError, match="unique"):
        calculate_equation({"calculator_id": calculator, "inputs": inputs, "wheel_points": {"supply": "outlet", "exhaust": "outlet"}})


def test_impossible_inverse_airflow_and_moisture_fail():
    calculator, inputs = inputs_for()
    with pytest.raises(ValueError, match="positive|ratio"):
        calculate_equation({"calculator_id": calculator, "inputs": inputs | {"purge_fraction": .9, "exhaust_airflow": .01},
                            "wheel_points": {"supply": "inlet", "exhaust": "outlet"}})
    inputs.pop("entering_rh")
    inputs["entering_humidity_ratio"] = .001
    with pytest.raises(ValueError, match="negative|invalid"):
        calculate_equation({"calculator_id": calculator, "inputs": inputs,
                            "wheel_points": {"supply": "outlet", "exhaust": "inlet"}})


def test_station_selection_is_rejected_for_other_calculators():
    calculator = CATALOG["temperature-unit-conversion"]
    with pytest.raises(ValueError, match="only supported"):
        calculate_equation({"calculator_id": calculator["id"], "inputs": {field["key"]: field["default"] for field in calculator["inputs"]},
                            "wheel_points": {"supply": "outlet"}})
