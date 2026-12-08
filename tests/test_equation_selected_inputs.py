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
