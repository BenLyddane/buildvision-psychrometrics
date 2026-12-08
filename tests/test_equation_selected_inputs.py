"""Selectable state inputs and equation inverses share the public API contract."""
import asyncio

import pytest
from fastapi.testclient import TestClient
from mcp.types import CallToolResult

from app import app
from psychro.equation_calculators import CALCULATORS, calculate_equation, convert_equation_inputs
from psychro.mcp_server import mcp


CATALOG = {item["id"]: item for item in CALCULATORS}
STATE_CALCULATORS = [item for item in CALCULATORS if item.get("state_groups")]
INVERSE_CALCULATORS = [item for item in CALCULATORS if item.get("solve_for_options")]


def defaults(calculator):
    return {field["key"]: field["default"] for field in calculator["inputs"]}


def values(result):
    return {row["key"]: row["value"] for row in result["results"]}


def replace_pairs(calculator, pair):
    inputs = defaults(calculator)
    baseline = calculate_equation({"calculator_id": calculator["id"], "inputs": inputs})
    for group in calculator["state_groups"]:
        for field in group["properties"]:
            inputs.pop(field["key"], None)
        state = baseline["resolved_states"][group["id"]]
        for prop in pair:
            field = next(field for field in group["properties"] if field["property"] == prop)
            inputs[field["key"]] = state[prop]
    return inputs, baseline


@pytest.mark.parametrize("calculator", STATE_CALCULATORS, ids=lambda item: item["id"])
@pytest.mark.parametrize("pair", [("enthalpy", "humidity_ratio"), ("wet_bulb", "dew_point"),
                                  ("dry_bulb", "specific_volume")])
def test_selected_pairs_preserve_every_state_calculator(calculator, pair):
    inputs, baseline = replace_pairs(calculator, pair)
    result = calculate_equation({"calculator_id": calculator["id"], "inputs": inputs})
    assert values(result) == pytest.approx(values(baseline), rel=1e-6, abs=.00003)
    assert result["normalized_inputs"] == inputs
    assert result["resolved_states"].keys() == baseline["resolved_states"].keys()
    fields = [field for group in calculator["state_groups"] for field in group["properties"] if field["key"] in inputs]
    units = {field["key"]: field["preferred_units"]["IP"] for field in fields}
    converted = convert_equation_inputs(calculator["id"], inputs, target_units=units)
    converted_result = calculate_equation({"calculator_id": calculator["id"], "inputs": converted["inputs"],
                                          "input_units": converted["input_units"]})
    assert values(converted_result) == pytest.approx(values(result), rel=1e-6, abs=.00003)


@pytest.mark.parametrize("calculator", INVERSE_CALCULATORS, ids=lambda item: item["id"])
def test_each_unknown_recovers_original_value_in_mixed_units(calculator):
    baseline = calculate_equation({"calculator_id": calculator["id"], "inputs": defaults(calculator)})
    known = defaults(calculator) | values(baseline)
    for option in calculator["solve_for_options"]:
        inputs = {field["key"]: known[field["key"]] for field in option["inputs"]}
        units = {field["key"]: field["preferred_units"]["SI"] for field in option["inputs"]}
        converted = convert_equation_inputs(calculator["id"], inputs, target_units=units, solve_for=option["key"])
        result = calculate_equation({"calculator_id": calculator["id"], "solve_for": option["key"],
                                     "inputs": converted["inputs"], "input_units": converted["input_units"]})
        assert values(result)[option["key"]] == pytest.approx(known[option["key"]])
        assert result["formula"] == option["formula"]
        assert set(result["normalized_inputs"]) == set(inputs)


def test_temperature_difference_inverse_uses_no_absolute_offset():
    result = calculate_equation({"calculator_id": "hvac-sensible-cfm", "solve_for": "delta_temperature",
                                 "inputs": {"heat_btuh": -19530, "cfm": 1000},
                                 "output_units": {"delta_temperature": "°C"}})
    assert values(result)["delta_temperature"] == pytest.approx(-10)
    assert result["results"][0]["native_value"] == -18
    assert result["substitution"] == "ΔT = (-19530 Btu/h) / (1.085 × (1000 ft³/min)) = -18 °F"


@pytest.mark.parametrize("calculator_id,target,inputs,expected", [
    ("hvac-sensible-cfm", "cfm", {"heat_btuh": -21700, "delta_temperature": -20},
     "CFM = (-21700 Btu/h) / (1.085 × (-20 °F)) = 1000 ft³/min"),
    ("hvac-sensible-cfm", "delta_temperature", {"heat_btuh": -21700, "cfm": 1000},
     "ΔT = (-21700 Btu/h) / (1.085 × (1000 ft³/min)) = -20 °F"),
    ("hvac-total-cfm", "cfm", {"heat_btuh": -45000, "delta_enthalpy": -10},
     "CFM = (-45000 Btu/h) / (4.5 × (-10 Btu/lb dry air)) = 1000 ft³/min"),
    ("hvac-total-cfm", "delta_enthalpy", {"heat_btuh": -45000, "cfm": 1000},
     "Δh = (-45000 Btu/h) / (4.5 × (1000 ft³/min)) = -10 Btu/lb dry air"),
    ("hvac-latent-cfm", "cfm", {"heat_btuh": -13600, "delta_grains": -20},
     "CFM = (-13600 Btu/h) / (0.68 × (-20 grains/lb dry air)) = 1000 ft³/min"),
    ("hvac-latent-cfm", "delta_grains", {"heat_btuh": -13600, "cfm": 1000},
     "Δgrains = (-13600 Btu/h) / (0.68 × (1000 ft³/min)) = -20 grains/lb dry air"),
    ("hvac-moisture-cfm", "cfm", {"net_moisture_lbh": -9, "delta_grains": -14},
     "CFM = (-9 lb/h) / ((4.5 / 7000) × (-14 grains/lb dry air)) = 1000 ft³/min"),
    ("hvac-moisture-cfm", "delta_grains", {"net_moisture_lbh": -9, "cfm": 1000},
     "Δgrains = (-9 lb/h) / ((4.5 / 7000) × (1000 ft³/min)) = -14 grains/lb dry air"),
])
def test_inverse_displays_completed_arithmetic_with_native_units(calculator_id, target, inputs, expected):
    result = calculate_equation({"calculator_id": calculator_id, "solve_for": target, "inputs": inputs})
    assert result["substitution"] == expected
    if calculator_id == "hvac-moisture-cfm":
        assert "(4.5 / 7000)" in result["formula"]


def test_inverse_numeric_equation_normalizes_mixed_input_units():
    native = {"heat_btuh": -21700, "delta_temperature": -20}
    converted = convert_equation_inputs("hvac-sensible-cfm", native, solve_for="cfm",
                                       target_units={"heat_btuh": "kW", "delta_temperature": "°C"})
    result = calculate_equation({"calculator_id": "hvac-sensible-cfm", "solve_for": "cfm",
                                 "inputs": converted["inputs"], "input_units": converted["input_units"],
                                 "output_units": {"cfm": "m³/s"}})
    assert result["substitution"] == "CFM = (-21700 Btu/h) / (1.085 × (-20 °F)) = 1000 ft³/min"
    assert result["results"][0]["unit"] == "m³/s"


@pytest.mark.parametrize("calculator_id,difference", [
    ("hvac-sensible-cfm", "delta_temperature"), ("hvac-total-cfm", "delta_enthalpy"),
    ("hvac-latent-cfm", "delta_grains"), ("hvac-moisture-cfm", "delta_grains"),
])
def test_forward_shortcuts_parenthesize_negative_operands(calculator_id, difference):
    result = calculate_equation({"calculator_id": calculator_id, "inputs": {"cfm": 1000, difference: -20}})
    assert "× (-20)" in result["substitution"]


@pytest.mark.parametrize("inputs,target", [
    ({"heat_btuh": 1000, "delta_temperature": 0}, "cfm"),
    ({"heat_btuh": 0, "delta_temperature": 0}, "cfm"),
    ({"heat_btuh": 1000, "cfm": 0}, "delta_temperature"),
    ({"heat_btuh": 1000, "delta_temperature": -20}, "cfm"),
])
def test_undefined_or_negative_airflow_inverses_fail(inputs, target):
    with pytest.raises(ValueError):
        calculate_equation({"calculator_id": "hvac-sensible-cfm", "inputs": inputs, "solve_for": target})


@pytest.mark.parametrize("inputs", [
    {"wet_bulb": 18, "pressure": 101.325},
    {"dew_point": 13, "humidity_ratio": .009, "pressure": 101.325},
    {"dry_bulb": 25, "relative_humidity": 50, "wet_bulb": 18, "pressure": 101.325},
    {"wet_bulb": 18, "dew_point": 13, "pressure": 101.325, "unknown": 1},
])
def test_invalid_state_pairs_cannot_silently_fall_back(inputs):
    with pytest.raises(ValueError):
        calculate_equation({"calculator_id": "dew-point-from-state", "inputs": inputs})


def test_unknown_solve_targets_and_old_fields_for_new_target_are_rejected():
    with pytest.raises(ValueError, match="solve_for"):
        calculate_equation({"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 20}, "solve_for": "dry_bulb"})
    with pytest.raises(ValueError, match="Invalid calculator inputs"):
        calculate_equation({"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 20}, "solve_for": "cfm"})


@pytest.mark.parametrize("payload", [
    {"calculator_id": "dew-point-from-state", "inputs": {"wet_bulb": 18, "dew_point": 13, "pressure": 101.325}},
    {"calculator_id": "hvac-sensible-cfm", "solve_for": "cfm", "inputs": {"heat_btuh": -21700, "delta_temperature": -20}},
])
def test_selected_inputs_have_rest_and_mcp_parity(payload):
    expected = calculate_equation(payload)
    client = TestClient(app)
    response = client.post("/api/equations/calculate", json=payload)
    assert response.status_code == 200, response.text
    assert response.json() == expected
    converted = client.post("/api/equations/convert-inputs", json=payload)
    assert converted.status_code == 200, converted.text
    assert converted.json() == convert_equation_inputs(**payload)
    client.close()
    result = asyncio.run(mcp.call_tool("calculate_equation", {"request": payload}))
    assert (result.structuredContent if isinstance(result, CallToolResult) else result[1]) == expected
    result = asyncio.run(mcp.call_tool("convert_equation_inputs", {"request": payload}))
    assert (result.structuredContent if isinstance(result, CallToolResult) else result[1]) == convert_equation_inputs(**payload)


@pytest.mark.parametrize("water,expected", [(2250, 3500), (-2250, -3500)])
def test_inverse_boundary_roundoff_does_not_reject_valid_result(water, expected):
    result = calculate_equation({"calculator_id": "hvac-moisture-cfm", "solve_for": "delta_grains",
                                 "inputs": {"net_moisture_lbh": water, "cfm": 1000}})
    assert values(result)["delta_grains"] == expected
