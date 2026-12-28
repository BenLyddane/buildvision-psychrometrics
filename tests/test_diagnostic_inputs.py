"""Only known calculation values can reach MCP diagnostics."""

import json

import pytest

from psychro.diagnostic_inputs import safe_arguments
from psychro.equation_calculators import CALCULATORS, calculate_equation


def test_original_layout_and_invalid_numbers_survive_without_free_text():
    state = {"dry_bulb": 78, "rh": 105, "wet_bulb": None}
    args = {
        "state": json.dumps({**state, "label": "private site", "notes": {"rh": 42}}),
        "units": "IP", "pressure": 14.7, "include_image": False,
        "chart_options": {"layers": ["grid", "private", "rh"], "show_logo": True},
        "title": "private project", "_meta": {"token": "secret", "dry_bulb": 32},
        "headers": {"Authorization": "Bearer secret"}, "https://private.example": 1,
    }
    assert safe_arguments("calculate_state", args) == {
        "state": state, "units": "IP", "pressure": 14.7, "include_image": False,
        "chart_options": {"layers": ["grid", "rh"], "show_logo": True},
    }
    assert safe_arguments("calculate_state", state) == state
    assert safe_arguments("calculate_state", {"request": {"state": state}}) == {"request": {"state": state}}
    assert isinstance(args["state"], str)


def test_process_and_export_inputs_keep_nested_calculation_shapes():
    request = {
        "initial": {"dry_bulb": 35, "relative_humidity": 45}, "dry_air_mass_flow": 1,
        "steps": [
            {"kind": "wheel", "wheel_type": "enthalpy", "total_effectiveness": .7,
             "exhaust": {"dry_bulb": 23, "humidity_ratio": .009}, "purge_fraction": .05},
            {"kind": "sensible", "heat_source": "hot_gas_reheat", "target_dry_bulb": 21},
        ],
    }
    assert safe_arguments("simulate_process", request) == request
    wrapped = json.dumps({**request, "title": "private"})
    assert safe_arguments("simulate_process", {"request": wrapped}) == {"request": request}
    export = {"request": request, "format": "png", "scale": 3, "mode": "process",
              "include_file": True, "visual": "process"}
    assert safe_arguments("export_calculation", export) == export
    mixing = {"stream_a": {}, "stream_b": request["initial"], "fraction_a": -.3}
    assert safe_arguments("mix_air", mixing) == mixing


@pytest.mark.parametrize("calculator", CALCULATORS, ids=lambda item: item["id"])
def test_public_equation_input_catalog_roundtrip(calculator):
    request = {"calculator_id": calculator["id"],
               "inputs": {item["key"]: item["default"] for item in calculator["inputs"]},
               "input_units": {item["key"]: item["unit"] for item in calculator["inputs"]}}
    assert safe_arguments("calculate_equation", {"request": request}) == {"request": request}


@pytest.mark.parametrize("calculator", CALCULATORS, ids=lambda item: item["id"])
def test_public_equation_output_units_survive_for_every_default_result(calculator):
    request = {"calculator_id": calculator["id"],
               "inputs": {item["key"]: item["default"] for item in calculator["inputs"]}}
    for row in calculate_equation(request)["results"]:
        for unit in row["units"]:
            args = {"request": {"output_units": {row["key"]: unit}}}
            assert safe_arguments("calculate_equation", args) == args


def test_decimal_strings_retain_only_numeric_values_at_known_calculation_fields():
    args = {"dry_bulb": "75", "relative_humidity": "101", "units": "IP",
            "pressure": " 1.4696e+1 ", "label": "123456", "private": "9001"}
    assert safe_arguments("calculate_state", args) == {
        "dry_bulb": 75, "relative_humidity": 101, "units": "IP", "pressure": 14.696,
    }
    assert args["dry_bulb"] == "75"
    states = {"states": [{"db": "-2.5", "rh": "+50"}], "elevation": "1000"}
    assert safe_arguments("calculate_process", {"request": json.dumps(states)}) == {
        "request": {"states": [{"db": -2.5, "rh": 50}], "elevation": 1000},
    }
    process = {"initial": {"dry_bulb": "35"}, "dry_air_mass_flow": ".75",
               "steps": [{"kind": "wheel", "exhaust": {"db": "20"}, "total_effectiveness": "1.2"}]}
    assert safe_arguments("simulate_process", process) == {
        "initial": {"dry_bulb": 35}, "dry_air_mass_flow": .75,
        "steps": [{"kind": "wheel", "exhaust": {"db": 20}, "total_effectiveness": 1.2}],
    }
    mix = {"stream_a": {"humidity_ratio": "3.1E-3"}, "stream_b": {"wb": "15."}, "fraction_a": "-.1"}
    assert safe_arguments("mix_air", mix) == {
        "stream_a": {"humidity_ratio": .0031}, "stream_b": {"wb": 15}, "fraction_a": -.1,
    }


def test_exports_retain_chart_options_and_units_without_parsing_strict_fields():
    args = {"mode": "states", "format": "png", "scale": "3", "chart_options": {"show_logo": False},
            "request": {"states": [{"dry_bulb": "76", "label": "1234"}], "units": "IP",
                        "chart_options": {"layers": ["grid", "private", "rh"]}}}
    assert safe_arguments("export_calculation", args) == {
        "mode": "states", "format": "png", "chart_options": {"show_logo": False},
        "request": {"states": [{"dry_bulb": 76}], "units": "IP", "chart_options": {"layers": ["grid", "rh"]}},
    }
    request = {"inputs": {"cfm": "1000", "delta_temperature": 20},
               "output_units": {"dry_air_density": "kg dry air/m³", "private": "kW"}, "diagram_units": "SI"}
    for tool in ("export_equation", "calculate_equation", "convert_equation_inputs"):
        assert safe_arguments(tool, {"request": request, "scale": "2"}) == {
            "request": {"inputs": {"delta_temperature": 20}, "diagram_units": "SI",
                        "output_units": {"dry_air_density": "kg dry air/m³"}},
        }


@pytest.mark.parametrize("value", ["", "private", "70 °F", "7_0", "10,000", "NaN", "+Infinity",
                                    "1e999", "9" * 33, "https://private.example", "123-45-6789"])
def test_nonstandard_or_unbounded_strings_never_reach_diagnostics(value):
    assert safe_arguments("calculate_state", {"state": {"db": value}, "pressure": value}) == {"state": {}}


def test_equation_maps_filter_both_keys_and_values():
    args = {"calculator_id": "hvac-sensible-cfm", "solve_for": "heat_btuh",
            "inputs": {"cfm": 1100, "delta_temperature": 12.5, "private": 999},
            "input_units": {"cfm": "CFM", "delta_temperature": "https://private.example"},
            "target_units": {"delta_temperature": "°C", "token": "kW"},
            "output_units": {"heat_btuh": "kW", "private": "W"},
            "wheel_points": {"supply": "outlet", "exhaust": "private"}}
    assert safe_arguments("convert_equation_inputs", args) == {
        "calculator_id": "hvac-sensible-cfm", "solve_for": "heat_btuh",
        "inputs": {"cfm": 1100, "delta_temperature": 12.5}, "input_units": {"cfm": "CFM"},
        "target_units": {"delta_temperature": "°C"}, "output_units": {"heat_btuh": "kW"},
        "wheel_points": {"supply": "outlet"},
    }


@pytest.mark.parametrize("tool, args, expected", [
    ("unlisted", {"dry_bulb": 20, "units": "IP"}, {}),
    ("get_location_conditions", {"location_id": "private"}, {}),
    ("search_locations", {"query": "private", "limit": 100}, {"limit": 100}),
    ("get_equations", {"query": "private", "equation_id": "unknown"}, {}),
    ("get_preset", {"name": "cooling", "units": "private"}, {"name": "cooling"}),
    ("explain_parameter", {"name": "private"}, {}),
    ("calculate_equation", {"calculator_id": "private", "solve_for": "private"}, {}),
    ("calculate_state", {"pressure": "101.3", "include_image": 1, "state": "{private"}, {"pressure": 101.3}),
    ("calculate_state", {"state": "[" * 2000 + "]" * 2000, "request": " " * 70000 + "{}"}, {}),
    ("calculate_state", {"state": {"dry_bulb": float("nan"), "rh": float("inf"),
                                    "density": float("-inf"), "enthalpy": 10 ** 500}}, {"state": {}}),
])
def test_omit_unknown_or_unsafe_values(tool, args, expected):
    assert safe_arguments(tool, args) == expected


def test_lists_and_nesting_are_bounded_by_the_public_schema():
    nested = {"initial": {"initial": {"dry_bulb": 50}}, "steps": [{"exhaust": {"exhaust": {}}}] * 500}
    assert safe_arguments("simulate_process", nested) == {"initial": {}, "steps": [{"exhaust": {}}] * 11}
    assert safe_arguments("calculate_process", {"states": [{"dry_bulb": 20}] * 500}) == {
        "states": [{"dry_bulb": 20}] * 12,
    }
