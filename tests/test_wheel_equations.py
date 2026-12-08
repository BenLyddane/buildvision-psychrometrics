"""Independent wheel balances, selectable state pairs, and public unit contracts."""
from itertools import combinations

import pytest
from fastapi.testclient import TestClient

from app import app
from psychro.engine import STATE_PROPERTIES, calculate_state
from psychro.equation_calculators import CALCULATORS, calculate_equation, convert_equation_inputs
from psychro.methodology import METHODOLOGY


CATALOG = {item["id"]: item for item in CALCULATORS}
WHEELS = ("dry-wheel", "enthalpy-wheel")
PAIRS = [pair for pair in combinations(STATE_PROPERTIES, 2) if set(pair) != {"dew_point", "humidity_ratio"}]


def defaults(calculator):
    return {field["key"]: field["default"] for field in CATALOG[calculator]["inputs"]}


def values(result):
    return {row["key"]: row["value"] for row in result["results"]}


@pytest.mark.parametrize("calculator", WHEELS)
@pytest.mark.parametrize("supply_mass,exhaust_mass", [(1, 1), (2, .5), (.5, 2)])
@pytest.mark.parametrize("supply_tw,exhaust_tw", [((35, .012), (22, .008)), ((5, .002), (22, .006))])
def test_wheel_matches_independent_heat_and_moisture_balances(calculator, supply_mass, exhaust_mass, supply_tw, exhaust_tw):
    supply = calculate_state(dict(zip(("dry_bulb", "humidity_ratio"), supply_tw)))
    exhaust = calculate_state(dict(zip(("dry_bulb", "humidity_ratio"), exhaust_tw)))
    inputs = defaults(calculator) | {
        "entering_temperature": supply["dry_bulb"], "entering_rh": supply["relative_humidity"],
        "leaving_temperature": exhaust["dry_bulb"], "leaving_rh": exhaust["relative_humidity"],
        "supply_airflow": supply_mass * supply["specific_volume"],
        "exhaust_airflow": exhaust_mass * exhaust["specific_volume"],
    }
    actual = values(calculate_equation({"calculator_id": calculator, "inputs": inputs}))
    cs = supply_mass * (1.006 + 1.86 * supply["humidity_ratio"])
    ce = exhaust_mass * (1.006 + 1.86 * exhaust["humidity_ratio"])
    ts = supply["dry_bulb"] + .75 * min(cs, ce) / cs * (exhaust["dry_bulb"] - supply["dry_bulb"])
    ws = supply["humidity_ratio"] + (0 if calculator == "dry-wheel" else .65) * min(supply_mass, exhaust_mass) / supply_mass * (exhaust["humidity_ratio"] - supply["humidity_ratio"])
    hs = 1.006 * ts + ws * (2501 + 1.86 * ts)
    he = exhaust["enthalpy"] - supply_mass / exhaust_mass * (hs - supply["enthalpy"])
    we = exhaust["humidity_ratio"] - supply_mass / exhaust_mass * (ws - supply["humidity_ratio"])
    te = (he - 2501 * we) / (1.006 + 1.86 * we)
    q = supply_mass * (hs - supply["enthalpy"])
    water = 3600 * supply_mass * (ws - supply["humidity_ratio"])
    assert actual["supply_outlet_dry_bulb"] == pytest.approx(ts)
    assert actual["supply_outlet_humidity_ratio"] == pytest.approx(ws)
    assert actual["exhaust_outlet_dry_bulb"] == pytest.approx(te)
    assert actual["exhaust_outlet_humidity_ratio"] == pytest.approx(we)
    assert actual["total_load"] == pytest.approx(q)
    assert actual["exhaust_total_load"] == pytest.approx(-q)
    assert actual["sensible_load"] == pytest.approx(cs * (ts - supply["dry_bulb"]))
    assert actual["latent_load"] == pytest.approx(q - actual["sensible_load"], abs=1e-9)
    assert actual["moisture_transfer_rate"] == pytest.approx(water, abs=1e-9)
    assert actual["exhaust_moisture_transfer_rate"] == pytest.approx(-water, abs=1e-9)
    assert actual["supply_dry_air_mass_flow"] == pytest.approx(supply_mass)
    assert actual["exhaust_dry_air_mass_flow"] == pytest.approx(exhaust_mass)
    assert actual["exhaust_flow_ratio"] == pytest.approx(exhaust_mass / supply_mass)
    assert actual["supply_outlet_airflow"] == pytest.approx(supply_mass * actual["supply_outlet_specific_volume"])
    assert actual["exhaust_outlet_airflow"] == pytest.approx(exhaust_mass * actual["exhaust_outlet_specific_volume"])


@pytest.mark.parametrize("calculator", WHEELS)
@pytest.mark.parametrize("pair", PAIRS)
@pytest.mark.parametrize("display_system", ["SI", "IP"])
def test_both_inlets_support_every_independent_state_pair_and_units(calculator, pair, display_system):
    inputs = defaults(calculator)
    baseline = calculate_equation({"calculator_id": calculator, "inputs": inputs})
    units = {}
    for group in CATALOG[calculator]["state_groups"]:
        for field in group["properties"]:
            inputs.pop(field["key"], None)
        for field in group["properties"]:
            if field["property"] in pair:
                inputs[field["key"]] = baseline["resolved_states"][group["id"]][field["property"]]
                units[field["key"]] = field["preferred_units"][display_system]
    converted = convert_equation_inputs(calculator, inputs, target_units=units)
    actual = calculate_equation({"calculator_id": calculator, "inputs": converted["inputs"], "input_units": converted["input_units"]})
    assert values(actual) == pytest.approx(values(baseline), rel=2e-6, abs=3e-5)


@pytest.mark.parametrize("calculator", WHEELS)
def test_all_eight_outlet_properties_and_output_unit_choices(calculator):
    baseline = calculate_equation({"calculator_id": calculator, "inputs": defaults(calculator)})
    expected = values(baseline)
    for prefix in ("supply_outlet_", "exhaust_outlet_"):
        assert all(prefix + prop in expected for prop in STATE_PROPERTIES)
    units = {row["key"]: row["preferred_units"]["IP"] for row in baseline["results"]}
    converted = calculate_equation({"calculator_id": calculator, "inputs": defaults(calculator), "output_units": units})
    for row in converted["results"]:
        conversion = row["unit_conversions"][row["unit"]]
        assert row["value"] * conversion["scale"] + conversion["offset"] == pytest.approx(expected[row["key"]], abs=1e-9)


@pytest.mark.parametrize("calculator", WHEELS)
def test_zero_effectiveness_is_full_bypass(calculator):
    inputs = defaults(calculator) | {"sensible_effectiveness": 0}
    if calculator == "enthalpy-wheel":
        inputs["latent_effectiveness"] = 0
    actual = values(calculate_equation({"calculator_id": calculator, "inputs": inputs}))
    assert actual["supply_outlet_dry_bulb"] == pytest.approx(inputs["entering_temperature"])
    assert actual["exhaust_outlet_dry_bulb"] == pytest.approx(inputs["leaving_temperature"])
    for key in ("total_load", "latent_load", "sensible_load", "moisture_transfer_rate"):
        assert actual[key] == pytest.approx(0, abs=1e-8)


@pytest.mark.parametrize("calculator", WHEELS)
def test_equal_actual_airflows_are_not_assumed_equal_mass_flows(calculator):
    actual = values(calculate_equation({"calculator_id": calculator, "inputs": defaults(calculator)}))
    assert actual["exhaust_flow_ratio"] != pytest.approx(1, abs=.001)


@pytest.mark.parametrize("key,value", [("supply_airflow", 0), ("exhaust_airflow", -1),
                                      ("sensible_effectiveness", 1.01), ("latent_effectiveness", -.01)])
def test_invalid_flows_and_effectiveness_are_rejected(key, value):
    with pytest.raises(ValueError):
        calculate_equation({"calculator_id": "enthalpy-wheel", "inputs": defaults("enthalpy-wheel") | {key: value}})


def test_dry_wheel_rejects_latent_input_and_condensation():
    with pytest.raises(ValueError, match="unknown"):
        calculate_equation({"calculator_id": "dry-wheel", "inputs": defaults("dry-wheel") | {"latent_effectiveness": .5}})
    with pytest.raises(ValueError, match="[Ss]aturat|[Cc]ondens"):
        calculate_equation({"calculator_id": "dry-wheel", "inputs": defaults("dry-wheel") | {
            "entering_temperature": 35, "entering_rh": 90, "leaving_temperature": 10,
            "sensible_effectiveness": .9}})


@pytest.mark.parametrize("calculator", WHEELS)
def test_wheels_are_available_in_methodology_and_rest(calculator):
    entry = next(item for item in METHODOLOGY["equations"] if item["id"] == "wheel")
    assert entry["group"] == "Process models"
    assert calculator in {item["id"] for item in entry["calculators"]}
    payload = {"calculator_id": calculator, "inputs": defaults(calculator)}
    client = TestClient(app)
    response = client.post("/api/equations/calculate", json=payload)
    client.close()
    assert response.status_code == 200, response.text
    assert response.json() == calculate_equation(payload)
