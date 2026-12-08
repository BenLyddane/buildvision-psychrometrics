"""Result relationships support useful units without merging distinct quantities."""
import pytest

from psychro.equation_calculators import CALCULATORS, calculate_equation, convert_equation_inputs


CATALOG = {item["id"]: item for item in CALCULATORS}
CONVERTERS = [item for item in CALCULATORS if item["method"] == "unit_conversion"]
CALCULATION_CASES = [(calculator, option) for calculator in CALCULATORS
                     for option in [None, *calculator.get("solve_for_options", [])]]


def defaults(calculator):
    return {field["key"]: field["default"] for field in calculator["inputs"]}


@pytest.mark.parametrize("calculator", CONVERTERS, ids=lambda item: item["id"])
@pytest.mark.parametrize("system", ["SI", "IP"])
def test_converter_results_identify_their_source_and_preserve_api_defaults(calculator, system):
    fields = {field["key"]: field for field in calculator["inputs"]}
    converted = convert_equation_inputs(calculator["id"], defaults(calculator),
                                       target_units={key: field["preferred_units"][system]
                                                     for key, field in fields.items()})
    result = calculate_equation({"calculator_id": calculator["id"], "inputs": converted["inputs"],
                                 "input_units": converted["input_units"]})
    assert calculator["unit_system"] == "SI ↔ IP"
    assert {row["conversion_input"] for row in result["results"]} == set(fields)
    for row in result["results"]:
        source = row["conversion_input"]
        assert row["quantity"] == fields[source]["quantity"]
        affine = row["unit_conversions"][converted["input_units"][source]]
        assert row["native_value"] == pytest.approx(
            converted["inputs"][source] * affine["scale"] + affine["offset"], abs=1e-9)
        assert row["unit"] == row["native_unit"]
        assert row["value"] == row["native_value"]


@pytest.mark.parametrize("calculator,option", CALCULATION_CASES,
                         ids=[calculator["id"] + (":" + option["key"] if option else "")
                              for calculator, option in CALCULATION_CASES])
def test_equivalent_rows_have_one_direct_target_and_the_same_physical_value(calculator, option):
    inputs = defaults(option or calculator)
    request = {"calculator_id": calculator["id"], "inputs": inputs}
    if option:
        request["solve_for"] = option["key"]
    result = calculate_equation(request)
    rows = {row["key"]: row for row in result["results"]}
    for row in rows.values():
        if "equivalent_to" not in row:
            continue
        primary = rows[row["equivalent_to"]]
        assert "equivalent_to" not in primary
        assert row["quantity"] == primary["quantity"]
        affine = row["unit_conversions"][primary["native_unit"]]
        assert row["native_value"] == pytest.approx(
            primary["native_value"] * affine["scale"] + affine["offset"], abs=1e-9)


@pytest.mark.parametrize("calculator_id,expected", [
    ("humidity-ratio-from-vapor-pressure", {"humidity_gkg": "humidity_ratio", "humidity_grains": "humidity_ratio"}),
    ("enthalpy-from-temperature-humidity", {"enthalpy_ip": "enthalpy"}),
    ("specific-volume-and-airflow", {"mass_flow_ip": "dry_air_mass_flow"}),
    ("dew-point-from-state", {"dew_point_f": "dew_point"}),
    ("wet-bulb-from-state", {"wet_bulb_f": "wet_bulb"}),
    ("saturation-vapor-pressure", {"saturation_kpa": "saturation_pa", "saturation_psi": "saturation_pa"}),
    ("standard-atmosphere-pressure", {"pressure_psi": "pressure_kpa"}),
    ("actual-cfm-heat-loads", {"total_load_kw": "total_load"}),
    ("moisture-mass-balance", {"net_moisture_ip": "net_moisture"}),
    ("hvac-moisture-cfm", {"net_moisture_kgh": "net_moisture_lbh"}),
    *[(key, {"heat_kw": "heat_btuh", "refrigeration_tons": "heat_btuh"}) for key in
      ("hvac-sensible-cfm", "hvac-total-cfm", "hvac-latent-cfm", "hvac-water-gpm", "hvac-water-tons", "hydronic-fluid-heat")],
])
def test_all_alternate_unit_copies_are_identified(calculator_id, expected):
    result = calculate_equation({"calculator_id": calculator_id, "inputs": defaults(CATALOG[calculator_id])})
    assert {row["key"]: row["equivalent_to"] for row in result["results"] if "equivalent_to" in row} == expected


def test_equal_values_do_not_mark_distinct_heat_and_moisture_results_as_equivalent():
    for calculator_id in ("sensible-treatment", "dry-wheel", "enthalpy-wheel", "state-heat-loads"):
        result = calculate_equation({"calculator_id": calculator_id, "inputs": defaults(CATALOG[calculator_id])})
        assert all("equivalent_to" not in row for row in result["results"])
    result = calculate_equation({"calculator_id": "hvac-moisture-cfm", "inputs": {"cfm": 1000, "delta_grains": 20}})
    rows = {row["key"]: row for row in result["results"]}
    assert rows["moisture_added"]["value"] == rows["net_moisture_lbh"]["value"]
    assert "equivalent_to" not in rows["moisture_added"]
    assert "equivalent_to" not in rows["moisture_removed"]


def test_explicit_result_units_stay_independent_for_equivalent_rows():
    result = calculate_equation({"calculator_id": "hvac-sensible-cfm", "inputs": {"cfm": 1000, "delta_temperature": 20},
                                 "output_units": {"heat_btuh": "kW", "heat_kw": "Btu/h", "refrigeration_tons": "W"}})
    rows = {row["key"]: row for row in result["results"]}
    assert rows["heat_btuh"]["unit"] == "kW"
    assert rows["heat_kw"]["unit"] == "Btu/h"
    assert rows["refrigeration_tons"]["unit"] == "W"
    assert rows["heat_kw"]["value"] == pytest.approx(21700)
    assert rows["heat_kw"]["equivalent_to"] == "heat_btuh"
