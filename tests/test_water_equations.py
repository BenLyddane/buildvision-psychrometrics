"""Water-side reference loads, unit boundaries, inverses, and public discovery."""
import asyncio

import pytest
from fastapi.testclient import TestClient
from mcp.types import CallToolResult

from app import app
from psychro.equation_calculators import CALCULATORS, calculate_equation
from psychro.mcp_server import mcp


WATER_IDS = ("hvac-water-gpm", "hvac-water-tons", "hydronic-fluid-heat")
CATALOG = {item["id"]: item for item in CALCULATORS}


@pytest.fixture(scope="module")
def client():
    client = TestClient(app)
    yield client
    client.close()


def values(result):
    return {row["key"]: row["value"] for row in result["results"]}


def evaluate(calculator_id, **inputs):
    return calculate_equation({"calculator_id": calculator_id, "inputs": inputs})


def tool(name, arguments):
    result = asyncio.run(mcp.call_tool(name, arguments))
    return result.structuredContent if isinstance(result, CallToolResult) else result[1]


@pytest.mark.parametrize("calculator_id", WATER_IDS[:2])
def test_water_reference_load_and_signed_heat(calculator_id):
    result = evaluate(calculator_id, gpm=24, delta_temperature=10)
    assert values(result)["heat_btuh"] == pytest.approx(120000)
    assert values(result)["heat_kw"] == pytest.approx(35.16852842)
    assert values(result)["refrigeration_tons"] == pytest.approx(10)
    assert result["approximate"] is True
    assert result["sources"]
    assert values(evaluate(calculator_id, gpm=24, delta_temperature=-10))["heat_btuh"] == -120000
    assert values(evaluate(calculator_id, gpm=0, delta_temperature=10))["heat_btuh"] == 0
    assert values(evaluate(calculator_id, gpm=24, delta_temperature=0))["heat_btuh"] == 0


@pytest.mark.parametrize("calculator_id,load_key,load", [
    ("hvac-water-gpm", "heat_btuh", 120000),
    ("hvac-water-tons", "refrigeration_tons", 10),
])
@pytest.mark.parametrize("sign", [1, -1])
def test_water_flow_and_temperature_inverses(calculator_id, load_key, load, sign):
    flow = calculate_equation({"calculator_id": calculator_id, "solve_for": "gpm",
                               "inputs": {load_key: sign * load, "delta_temperature": sign * 10},
                               "output_units": {"gpm": "L/s"}})
    assert values(flow)["gpm"] == pytest.approx(1.5141647136)
    difference = calculate_equation({"calculator_id": calculator_id, "solve_for": "delta_temperature",
                                     "inputs": {load_key: sign * load, "gpm": 24},
                                     "output_units": {"delta_temperature": "K"}})
    assert values(difference)["delta_temperature"] == pytest.approx(sign * 50 / 9)


@pytest.mark.parametrize("calculator_id", WATER_IDS[:2])
def test_fixed_water_shortcuts_accept_metric_flow_and_temperature_intervals(calculator_id):
    result = calculate_equation({"calculator_id": calculator_id,
                                 "inputs": {"gpm": 1.5141647136, "delta_temperature": 50 / 9},
                                 "input_units": {"gpm": "L/s", "delta_temperature": "°C"}})
    assert values(result)["heat_btuh"] == pytest.approx(120000)
    assert result["normalized_inputs"] == pytest.approx({"gpm": 24, "delta_temperature": 10})


def test_supplied_liquid_properties_use_native_and_si_heat_balances():
    native = evaluate("hydronic-fluid-heat", gpm=24, delta_temperature=10,
                      fluid_density=8.5, specific_heat=.9)
    assert values(native)["heat_btuh"] == pytest.approx(110160)
    assert native["engine"]["name"] == "Liquid sensible heat balance"
    assert native["approximate"] is True
    metric = calculate_equation({"calculator_id": "hydronic-fluid-heat",
                                 "inputs": {"gpm": 2, "delta_temperature": -5,
                                            "fluid_density": 1000, "specific_heat": 4},
                                 "input_units": {"gpm": "L/s", "delta_temperature": "K",
                                                 "fluid_density": "kg/m³", "specific_heat": "kJ/(kg·K)"}})
    # Two kg/s, four kJ/(kg K), and a five K drop remove 40 kW.
    assert values(metric)["heat_kw"] == pytest.approx(-40)


LIQUID_TARGETS = ("heat_btuh", "gpm", "delta_temperature", "fluid_density", "specific_heat")


def test_liquid_heat_publishes_every_solve_direction_with_consistent_defaults():
    calculator = CATALOG["hydronic-fluid-heat"]
    assert calculator["default_solve_for"] == "heat_btuh"
    assert {option["key"] for option in calculator["solve_for_options"]} == set(LIQUID_TARGETS)
    expected = {"heat_btuh": 119952, "gpm": 24, "delta_temperature": 10,
                "fluid_density": 8.33, "specific_heat": 1}
    for option in calculator["solve_for_options"]:
        assert {field["key"] for field in option["inputs"]} == set(LIQUID_TARGETS) - {option["key"]}
        result = calculate_equation({"calculator_id": calculator["id"], "solve_for": option["key"],
                                     "inputs": {field["key"]: field["default"] for field in option["inputs"]}})
        assert values(result)[option["key"]] == pytest.approx(expected[option["key"]])
        assert result["formula"] == option["formula"]
        assert result["substitution"]


@pytest.mark.parametrize("target", LIQUID_TARGETS)
@pytest.mark.parametrize("sign", [1, -1])
@pytest.mark.parametrize("unit_case", ["metric", "mixed"])
def test_each_liquid_unknown_matches_independent_metric_balance(target, sign, unit_case):
    # 2 L/s at 1000 kg/m³ and cp = 4 kJ/(kg K) transfers 40 kW per 5 K.
    known = {"heat_btuh": sign * 40, "gpm": 2, "delta_temperature": sign * 5,
             "fluid_density": 1, "specific_heat": 4000}
    units = {"heat_btuh": "kW", "gpm": "L/s", "delta_temperature": "K",
             "fluid_density": "kg/L", "specific_heat": "J/(kg·K)"}
    if unit_case == "mixed":
        known.update(gpm=2 / .0630901964, delta_temperature=sign * 9)
        units.update(gpm="US GPM", delta_temperature="°F")
    result = calculate_equation({"calculator_id": "hydronic-fluid-heat", "solve_for": target,
                                 "inputs": {key: value for key, value in known.items() if key != target},
                                 "input_units": {key: value for key, value in units.items() if key != target},
                                 "output_units": {target: units[target]}})
    assert values(result)[target] == pytest.approx(known[target])
    assert next(row for row in result["results"] if row["key"] == target)["unit"] == units[target]


@pytest.mark.parametrize("target,zero_field", [
    ("gpm", "delta_temperature"), ("delta_temperature", "gpm"),
    ("fluid_density", "gpm"), ("fluid_density", "delta_temperature"),
    ("specific_heat", "gpm"), ("specific_heat", "delta_temperature"),
])
@pytest.mark.parametrize("load", [120000, 0])
def test_liquid_inverses_reject_zero_denominators_including_indeterminate_zero(target, zero_field, load):
    known = {"heat_btuh": load, "gpm": 24, "delta_temperature": 10,
             "fluid_density": 8.33, "specific_heat": 1}
    known.pop(target)
    known[zero_field] = 0
    with pytest.raises(ValueError, match="divisor is zero"):
        calculate_equation({"calculator_id": "hydronic-fluid-heat", "solve_for": target, "inputs": known})


@pytest.mark.parametrize("target", ["gpm", "fluid_density", "specific_heat"])
def test_liquid_inverses_reject_negative_physical_properties(target):
    known = {"heat_btuh": 120000, "gpm": 24, "delta_temperature": -10,
             "fluid_density": 8.33, "specific_heat": 1}
    known.pop(target)
    with pytest.raises(ValueError, match="outside its supported range"):
        calculate_equation({"calculator_id": "hydronic-fluid-heat", "solve_for": target, "inputs": known})


@pytest.mark.parametrize("target", ["gpm", "delta_temperature", "fluid_density", "specific_heat"])
def test_zero_liquid_heat_solves_only_physically_supported_zero_unknowns(target):
    known = {"heat_btuh": 0, "gpm": 24, "delta_temperature": 10,
             "fluid_density": 8.33, "specific_heat": 1}
    known.pop(target)
    request = {"calculator_id": "hydronic-fluid-heat", "solve_for": target, "inputs": known}
    if target in ("gpm", "delta_temperature"):
        assert values(calculate_equation(request))[target] == 0
    else:
        with pytest.raises(ValueError, match="outside its supported range"):
            calculate_equation(request)


@pytest.mark.parametrize("zero_field", ["gpm", "delta_temperature"])
def test_liquid_heat_allows_zero_flow_or_temperature_change(zero_field):
    inputs = {"gpm": 24, "delta_temperature": 10, "fluid_density": 8.33, "specific_heat": 1}
    inputs[zero_field] = 0
    assert values(evaluate("hydronic-fluid-heat", **inputs))["heat_btuh"] == 0


def test_overflowed_liquid_inverse_denominator_cannot_report_zero_flow():
    with pytest.raises(ValueError, match="finite"):
        calculate_equation({"calculator_id": "hydronic-fluid-heat", "solve_for": "gpm",
                            "inputs": {"heat_btuh": 120000, "delta_temperature": 10,
                                       "fluid_density": 1e200, "specific_heat": 1e200}})


def test_liquid_specific_heat_inverse_has_rest_and_mcp_parity(client):
    payload = {"calculator_id": "hydronic-fluid-heat", "solve_for": "specific_heat",
               "inputs": {"heat_btuh": -40, "gpm": 2, "delta_temperature": -5, "fluid_density": 1000},
               "input_units": {"heat_btuh": "kW", "gpm": "L/s", "delta_temperature": "K", "fluid_density": "kg/m³"},
               "output_units": {"specific_heat": "kJ/(kg·K)"}}
    expected = calculate_equation(payload)
    assert values(expected)["specific_heat"] == pytest.approx(4)
    response = client.post("/api/equations/calculate", json=payload)
    assert response.status_code == 200, response.text
    assert response.json() == expected
    assert tool("calculate_equation", {"request": payload}) == expected


@pytest.mark.parametrize("calculator_id", WATER_IDS)
def test_negative_liquid_flow_is_rejected(calculator_id):
    inputs = {field["key"]: field["default"] for field in CATALOG[calculator_id]["inputs"]}
    inputs["gpm"] = -1
    with pytest.raises(ValueError):
        calculate_equation({"calculator_id": calculator_id, "inputs": inputs})


@pytest.mark.parametrize("calculator_id,load_key", [
    ("hvac-water-gpm", "heat_btuh"), ("hvac-water-tons", "refrigeration_tons"),
])
@pytest.mark.parametrize("target,known,value,load", [
    ("gpm", "delta_temperature", 0, 10),
    ("gpm", "delta_temperature", 0, 0),
    ("delta_temperature", "gpm", 0, 10),
    ("gpm", "delta_temperature", -10, 10),
])
def test_undefined_or_negative_water_flow_inverses_fail(calculator_id, load_key, target, known, value, load):
    with pytest.raises(ValueError):
        calculate_equation({"calculator_id": calculator_id, "solve_for": target,
                            "inputs": {load_key: load, known: value}})


@pytest.mark.parametrize("field", ["fluid_density", "specific_heat"])
def test_liquid_properties_must_be_positive(field):
    inputs = {"gpm": 24, "delta_temperature": 10, "fluid_density": 8.33, "specific_heat": 1}
    inputs[field] = 0
    with pytest.raises(ValueError):
        calculate_equation({"calculator_id": "hydronic-fluid-heat", "inputs": inputs})


def test_web_and_mcp_publish_water_catalog_with_liquid_specific_help(client):
    response = client.get("/api/methodology")
    assert response.status_code == 200
    web_catalog = response.json()
    mcp_catalog = tool("get_equations", {"category": "Water and hydronics"})
    assert {item["id"] for item in mcp_catalog["equations"]} == {
        "hvac-water", "hvac-water-tons", "hydronic-fluid-heat"}
    web_equations = {item["id"]: item for item in web_catalog["equations"]}
    for equation in mcp_catalog["equations"]:
        assert equation == web_equations[equation["id"]]
        for variable in equation["variables"]:
            assert "air" not in variable["explanation"].lower()
            assert "air" not in variable["description"].lower()
    for calculator_id in WATER_IDS:
        calculator = next(item for item in web_catalog["calculators"] if item["id"] == calculator_id)
        assert calculator["approximation_label"] == ("Fluid estimate" if calculator_id == "hydronic-fluid-heat" else "Water estimate")
        fields = [*calculator["inputs"], *[field for option in calculator.get("solve_for_options", []) for field in option["inputs"]]]
        for field in fields:
            assert field["help_key"] is None
            assert "air" not in field["explanation"].lower()
            assert "air" not in field["description"].lower()
        flow = next(field for field in calculator["inputs"] if field["key"] == "gpm")
        assert flow["unit"] == "US GPM"
        assert "CFM" not in flow["units"]


def test_water_calculation_has_rest_and_mcp_parity(client):
    payload = {"calculator_id": "hvac-water-gpm", "solve_for": "gpm",
               "inputs": {"heat_btuh": 10, "delta_temperature": 10},
               "input_units": {"heat_btuh": "refrigeration tons"}}
    expected = calculate_equation(payload)
    assert values(expected)["gpm"] == pytest.approx(24)
    response = client.post("/api/equations/calculate", json=payload)
    assert response.status_code == 200, response.text
    assert response.json() == expected
    assert tool("calculate_equation", {"request": payload}) == expected
