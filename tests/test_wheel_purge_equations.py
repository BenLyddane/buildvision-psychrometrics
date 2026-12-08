"""Manual wheel purge input bases and delivered recovery contracts."""
import pytest
from fastapi.testclient import TestClient

from app import app
from psychro.equation_calculators import CALCULATORS, calculate_equation, convert_equation_inputs
from psychro.methodology import METHODOLOGY


CATALOG = {item["id"]: item for item in CALCULATORS}
WHEELS = ("dry-wheel", "enthalpy-wheel")


def request(calculator, **purge):
    inputs = {field["key"]: field["default"] for field in CATALOG[calculator]["inputs"]
              if field["key"] != "purge_fraction"}
    return {"calculator_id": calculator, "inputs": inputs | purge}


def values(result):
    return {row["key"]: row["value"] for row in result["results"]}


@pytest.mark.parametrize("calculator", WHEELS)
def test_omitted_fraction_zero_and_actual_zero_preserve_same_operation(calculator):
    baseline = values(calculate_equation(request(calculator)))
    for purge in ({"purge_fraction": 0}, {"purge_volume_flow": 0}):
        assert values(calculate_equation(request(calculator, **purge))) == baseline
    assert baseline["purge_fraction"] == baseline["purge_volume_flow"] == baseline["purge_dry_air_mass_flow"] == 0
    assert baseline["total_load"] == baseline["delivered_total_load"]
    assert baseline["supply_dry_air_mass_flow"] == baseline["supply_outlet_dry_air_mass_flow"]
    assert baseline["exhaust_dry_air_mass_flow"] == baseline["exhaust_outlet_dry_air_mass_flow"]


@pytest.mark.parametrize("calculator", WHEELS)
@pytest.mark.parametrize("fraction", [.03, .25])
def test_purge_preserves_core_and_conserves_final_mass_water_and_energy(calculator, fraction):
    baseline_result = calculate_equation(request(calculator))
    baseline = values(baseline_result)
    result = calculate_equation(request(calculator, purge_fraction=fraction))
    actual = values(result)
    ms, me = baseline["supply_dry_air_mass_flow"], baseline["exhaust_dry_air_mass_flow"]
    mp = fraction * ms
    assert actual["purge_dry_air_mass_flow"] == pytest.approx(mp)
    assert actual["purge_volume_flow"] == pytest.approx(mp * baseline["supply_outlet_specific_volume"])
    assert actual["supply_outlet_dry_air_mass_flow"] == pytest.approx(ms - mp)
    assert actual["exhaust_outlet_dry_air_mass_flow"] == pytest.approx(me + mp)
    assert actual["supply_outlet_airflow"] == pytest.approx((ms - mp) * actual["supply_outlet_specific_volume"])
    assert actual["exhaust_outlet_airflow"] == pytest.approx((me + mp) * actual["exhaust_outlet_specific_volume"])
    for prop in ("dry_bulb", "humidity_ratio", "enthalpy"):
        assert actual["supply_outlet_" + prop] == pytest.approx(baseline["supply_outlet_" + prop])
    for key in ("total_load", "sensible_load", "latent_load", "moisture_transfer_rate"):
        assert actual[key] == pytest.approx(baseline[key])
        assert actual["delivered_" + key] == pytest.approx((1 - fraction) * baseline[key])
    assert actual["purge_total_load"] == pytest.approx(actual["total_load"] - actual["delivered_total_load"])
    for prop in ("enthalpy", "humidity_ratio"):
        expected_exhaust = (me * baseline["exhaust_outlet_" + prop] + mp * baseline["supply_outlet_" + prop]) / (me + mp)
        assert actual["exhaust_outlet_" + prop] == pytest.approx(expected_exhaust)
        supply_in = baseline_result["resolved_states"]["entering"][prop]
        exhaust_in = baseline_result["resolved_states"]["leaving"][prop]
        assert ((ms - mp) * actual["supply_outlet_" + prop] + (me + mp) * actual["exhaust_outlet_" + prop]
                == pytest.approx(ms * supply_in + me * exhaust_in))
    assert "Q̇gross =" in result["substitution"] and "Q̇delivered =" in result["substitution"]


@pytest.mark.parametrize("calculator", WHEELS)
def test_percent_and_actual_cfm_match_and_support_output_units(calculator):
    percent_payload = request(calculator, purge_fraction=5)
    percent_payload["input_units"] = {"purge_fraction": "%"}
    percent = calculate_equation(percent_payload)
    native = values(percent)
    volume_payload = request(calculator, purge_volume_flow=native["purge_volume_flow"])
    converted = convert_equation_inputs(calculator, volume_payload["inputs"], target_units={"purge_volume_flow": "CFM"})
    actual_payload = {**volume_payload, "inputs": converted["inputs"], "input_units": converted["input_units"]}
    assert values(calculate_equation(actual_payload)) == pytest.approx(native)
    # Every result can be requested together, including the added purge and delivered rows.
    actual_payload["output_units"] = {row["key"]: row["preferred_units"]["IP"] for row in percent["results"]}
    ip_result = calculate_equation(actual_payload)
    for row in ip_result["results"]:
        conversion = row["unit_conversions"][row["unit"]]
        assert row["value"] * conversion["scale"] + conversion["offset"] == pytest.approx(native[row["key"]], abs=1e-9)
    assert values(ip_result)["purge_fraction"] == pytest.approx(5)


@pytest.mark.parametrize("purge", [
    {"purge_fraction": 0, "purge_volume_flow": 0},
    {"purge_fraction": -.1}, {"purge_fraction": 1}, {"purge_fraction": 1.1},
    {"purge_volume_flow": -.1}, {"purge_volume_flow": 100},
])
def test_invalid_or_overconstrained_purge_is_rejected(purge):
    with pytest.raises(ValueError):
        calculate_equation(request("enthalpy-wheel", **purge))


def test_fraction_upper_limit_and_optional_volume_catalog_contract():
    calculator = CATALOG["enthalpy-wheel"]
    assert calculator["input_basis"] == {"id": "purge", "label": "Purge input", "default": "fraction", "options": [
        {"key": "fraction", "label": "Percentage", "field": "purge_fraction"},
        {"key": "volume", "label": "Actual airflow", "field": "purge_volume_flow"},
    ]}
    assert calculator["optional_inputs"][0]["key"] == "purge_volume_flow"
    converted = convert_equation_inputs("enthalpy-wheel", request("enthalpy-wheel", purge_fraction=.05)["inputs"],
                                        target_units={"purge_fraction": "%"})
    assert converted["constraints"]["purge_fraction"] == {"unit": "%", "min": 0, "max": 100, "exclusiveMax": True}
    assert converted["inputs"]["purge_fraction"] == 5
    with pytest.raises(ValueError, match="less than 100"):
        calculate_equation({**request("enthalpy-wheel", purge_fraction=100), "input_units": {"purge_fraction": "%"}})
    for inputs in (request("enthalpy-wheel")["inputs"], request("enthalpy-wheel", purge_fraction=.05)["inputs"]):
        with pytest.raises(ValueError, match="Unknown input_units"):
            convert_equation_inputs("enthalpy-wheel", inputs, {"purge_volume_flow": "CFM"})


def test_purge_metadata_and_live_calculation_are_available_through_rest():
    client = TestClient(app)
    response = client.post("/api/equations/calculate", json={**request("dry-wheel", purge_volume_flow=100),
                                                           "input_units": {"purge_volume_flow": "CFM"}})
    client.close()
    assert response.status_code == 200, response.text
    assert values(response.json())["purge_volume_flow"] == pytest.approx(100 / 2118.880003289315)
    wheel = next(entry for entry in METHODOLOGY["equations"] if entry["id"] == "wheel")
    assert all(calculator.get("input_basis") for calculator in wheel["calculators"])
    assert "purge is diverted from supply" in wheel["note"]
    assert any("Q̇delivered" in formula for formula in wheel["formula"])
