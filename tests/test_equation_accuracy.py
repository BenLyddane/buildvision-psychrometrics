"""Numerical checks independent of the calculators' unit metadata and handlers."""

import pytest

from psychro.equation_calculators import CALCULATORS, calculate_equation, convert_equation_inputs


def values(result):
    return {row["key"]: row["value"] for row in result["results"]}


@pytest.mark.parametrize("calculator", [
    "wet-bulb-from-state", "humidity-ratio-from-enthalpy", "temperature-from-enthalpy-humidity",
])
def test_state_rows_keep_the_measured_wet_bulb_phase(calculator):
    result = calculate_equation({"calculator_id": calculator,
                                 "inputs": {"dry_bulb": 5, "wet_bulb": 0, "pressure": 101.325}})
    assert values(result)["wet_bulb"] == result["resolved_states"]["state"]["wet_bulb"] == 0


def test_process_bypass_keeps_the_input_wet_bulb_branch():
    result = calculate_equation({"calculator_id": "sensible-treatment", "inputs": {
        "dry_bulb": 5, "wet_bulb": 0, "pressure": 101.325, "dry_air_mass_flow": 1, "target_temperature": 5}})
    rows = values(result)
    assert rows["entering_wet_bulb"] == result["psychrometric_chart_result"]["states"][0]["wet_bulb"] == 0
    assert rows["leaving_wet_bulb"] == 0


def test_coil_only_keeps_selected_outlet_wet_bulb_when_moisture_agrees():
    inputs = {"dry_bulb": 30, "humidity_ratio": .01, "dry_air_mass_flow": 1,
              "pressure": 101.325, "target_temperature": 5, "leaving_wet_bulb": 0}
    result = calculate_equation({"calculator_id": "specified-cooling-coil", "inputs": inputs})
    assert values(result)["leaving_wet_bulb"] == 0
    # The coil solver caps a very small implied moisture increase at inlet W.
    # Its actual outlet then differs from the requested state.
    inputs["humidity_ratio"] = values(result)["leaving_humidity_ratio"] - 1e-10
    with pytest.raises(ValueError, match="specified wet bulb"):
        calculate_equation({"calculator_id": "specified-cooling-coil", "inputs": inputs})


@pytest.mark.parametrize("supply", ["inlet", "outlet"])
@pytest.mark.parametrize("exhaust", ["inlet", "outlet"])
def test_no_transfer_wheel_preserves_known_wet_bulb_on_both_sides(supply, exhaust):
    result = calculate_equation({"calculator_id": "dry-wheel", "wheel_points": {"supply": supply, "exhaust": exhaust},
        "inputs": {"entering_temperature": 5, "entering_wet_bulb": 0, "leaving_temperature": 5,
                   "leaving_wet_bulb": 0, "pressure": 101.325, "supply_airflow": 1, "exhaust_airflow": 1,
                   "sensible_effectiveness": .6, "purge_fraction": 0}})
    rows = values(result)
    for name, station in result["wheel_states"].items():
        assert rows[name + "_wet_bulb"] == station["wet_bulb"] == 0


def test_vapor_pressure_rejects_unrepresentable_humidity_before_clamping():
    def humidity(t, vapor):
        return values(calculate_equation({"calculator_id": "humidity-ratio-from-vapor-pressure",
            "inputs": {"dry_bulb": t, "vapor_pressure": vapor, "pressure": 101.325}}))["humidity_ratio"]

    for vapor in (0, .0000002):
        with pytest.raises(ValueError, match="minimum humidity ratio"):
            humidity(-80, vapor)
    assert humidity(25, 0) == 1e-7
    assert humidity(-80, .00002) == pytest.approx(.621945 * .00002 / (101.325 - .00002), rel=1e-8)


def test_all_published_inclusive_limits_can_be_resubmitted_in_their_display_units():
    # Recheck only individual input bounds. The extremes need not describe
    # a physically possible combination of air properties.
    for calculator in CALCULATORS:
        identifier = calculator["id"]
        inputs = {field["key"]: field["default"] for field in calculator["inputs"]}
        for field in calculator["inputs"]:
            key = field["key"]
            for unit in field["units"]:
                converted = convert_equation_inputs(identifier, inputs, target_units={key: unit})
                for end in ("min", "max"):
                    if field[end] is None or (end == "max" and field.get("exclusiveMax")):
                        continue
                    boundary = converted["constraints"][key][end]
                    replay = convert_equation_inputs(identifier, {**inputs, key: boundary}, input_units={key: unit})
                    assert replay["normalized_inputs"][key] == pytest.approx(
                        field[end], rel=1e-12, abs=1e-12), (identifier, key, unit, end)


@pytest.mark.parametrize("pressure", [50, 120])
def test_actual_cfm_at_pressure_limits_matches_ideal_air_mass_and_heat_balance(pressure):
    # Run the IP calculator with SI flow, pressure and temperature and
    # compare its converted results with the SI gas law and enthalpy balance.
    request = {
        "calculator_id": "actual-cfm-heat-loads",
        "inputs": {"cfm": 1, "pressure": pressure, "entering_temperature": 25,
                   "entering_humidity_ratio": .008, "leaving_temperature": 35, "leaving_humidity_ratio": .008},
        "input_units": {"cfm": "m³/s", "pressure": "kPa", "entering_temperature": "°C",
                        "leaving_temperature": "°C"},
        "output_units": {"dry_air_mass_flow": "kg/s", "total_load": "kW", "latent_load": "kW"},
    }
    rows = values(calculate_equation(request))
    mass = pressure * 1000 / (287.042 * (25 + 273.15) * (1 + 1.607858 * .008))
    assert rows["dry_air_mass_flow"] == pytest.approx(mass, rel=1e-10)
    assert rows["total_load"] == pytest.approx(mass * (1.006 + 1.86 * .008) * 10, rel=1e-10)
    assert rows["latent_load"] == pytest.approx(0, abs=1e-9)
    request["inputs"]["pressure"] = pressure + (.001 if pressure == 120 else -.001)
    with pytest.raises(ValueError, match="pressure"):
        calculate_equation(request)


def test_total_wheel_flags_inferred_moisture_and_matches_minimum_mass_balance():
    # Outside air has twice the dry-air mass flow of the return stream.
    def volume(t, w):
        return 287.042 * (t + 273.15) * (1 + 1.607858 * w) / 101325

    inputs = {"entering_temperature": 35, "entering_humidity_ratio": .012,
              "leaving_temperature": 24, "leaving_humidity_ratio": .008, "pressure": 101.325,
              "supply_airflow": 2 * volume(35, .012), "exhaust_airflow": volume(24, .008),
              "purge_fraction": .05}
    result = calculate_equation({"calculator_id": "enthalpy-wheel", "inputs": {**inputs, "total_effectiveness": .7}})
    assert result["approximate"] is True
    rows = values(result)
    outside_h = 1.006 * 35 + .012 * (2501 + 1.86 * 35)
    return_h = 1.006 * 24 + .008 * (2501 + 1.86 * 24)
    gross_kw = .7 * (return_h - outside_h)
    assert rows["total_load"] == pytest.approx(gross_kw)
    assert rows["delivered_total_load"] == pytest.approx(.95 * gross_kw)
    assert rows["supply_outlet_humidity_ratio"] == pytest.approx(.012 + .7 / 2 * (.008 - .012))
    separate = calculate_equation({"calculator_id": "enthalpy-wheel", "inputs": {
        **inputs, "sensible_effectiveness": .7, "latent_effectiveness": .6}})
    assert separate["approximate"] is False
