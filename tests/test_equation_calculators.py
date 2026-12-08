"""Reference values, conservation, approximation basis, and strict validation."""
import json
import math

import pytest
from pydantic import ValidationError

from psychro.engine import calculate_state
from psychro.equation_calculators import CALCULATORS, EquationCalculationRequest, calculate_equation


CATALOG = {item['id']: item for item in CALCULATORS}


def evaluate(calculator_id, **overrides):
    inputs = {field['key']: field['default'] for field in CATALOG[calculator_id]['inputs']}
    inputs.update(overrides)
    return calculate_equation({'calculator_id': calculator_id, 'inputs': inputs})


def values(response):
    return {row['key']: row['value'] for row in response['results']}


@pytest.mark.parametrize('calculator_id', list(CATALOG))
def test_every_catalog_default_is_complete_finite_and_deterministic(calculator_id):
    result = evaluate(calculator_id)
    assert result == evaluate(calculator_id)
    assert result['results'] and result['formula'] and result['substitution']
    assert all(math.isfinite(row['value']) and row['label'] and row['unit'] for row in result['results'])
    assert len({row['key'] for row in result['results']}) == len(result['results'])
    json.dumps(result, allow_nan=False)
    fields = CATALOG[calculator_id]['inputs']
    assert all(field['description'] and field['symbol'] and field['unit'] for field in fields)
    assert len(fields) == len({field['key'] for field in fields})


def test_all_original_equation_families_have_calculators():
    expected = {'relative-humidity', 'humidity-ratio', 'enthalpy', 'specific-volume', 'dew-point', 'wet-bulb',
                'saturation-pressure', 'pressure', 'loads', 'moisture-balance', 'mixing', 'processes', 'evaporative', 'conversions'}
    assert expected <= {item['equation_id'] for item in CALCULATORS}


def test_hvac_shortcuts_have_expected_numbers_signs_and_honest_basis():
    for calculator, output, expected in [('hvac-sensible-cfm', 'heat_btuh', 21700),
                                         ('hvac-total-cfm', 'heat_btuh', 45000),
                                         ('hvac-latent-cfm', 'heat_btuh', 13600),
                                         ('hvac-moisture-cfm', 'net_moisture_lbh', -4.5 * 1000 * 20 / 7000)]:
        result = evaluate(calculator)
        assert values(result)[output] == pytest.approx(expected)
        assert result['approximate'] is True
        assert result['engine']['name'] == 'Fixed-coefficient HVAC approximation'
        assert any('0.075' in item for item in result['assumptions'])
    assert values(evaluate('hvac-sensible-cfm', delta_temperature=-20))['heat_btuh'] == -21700
    assert values(evaluate('hvac-sensible-cfm', cfm=0))['heat_btuh'] == 0
    assert values(evaluate('hvac-moisture-cfm', delta_grains=20))['moisture_removed'] == 0
    assert values(evaluate('hvac-moisture-cfm', delta_grains=20))['moisture_added'] == pytest.approx(12.8571428571)
    assert '0.6814286' in ' '.join(evaluate('hvac-latent-cfm')['assumptions'])
    assert 'SI-reference' in ' '.join(evaluate('hvac-total-cfm')['assumptions'])
    assert evaluate('hvac-latent-cfm')['sources'] == []
    assert evaluate('hvac-moisture-cfm')['sources'] == []
    assert 'tranetechnologies' in evaluate('hvac-total-cfm')['sources'][0]['url']


def test_relative_humidity_and_humidity_ratio_reference_values():
    vapor = values(evaluate('vapor-pressure-from-rh'))
    assert vapor['saturation_pressure'] == pytest.approx(3.16921647, abs=1e-8)
    assert vapor['vapor_pressure'] == pytest.approx(1.584608235, abs=1e-9)
    rh = values(evaluate('rh-from-vapor-pressure', vapor_pressure=vapor['vapor_pressure']))
    assert rh['relative_humidity'] == pytest.approx(50, abs=1e-7)
    w = values(evaluate('humidity-ratio-from-vapor-pressure', vapor_pressure=vapor['vapor_pressure']))
    assert w['humidity_ratio'] == pytest.approx(.009881044, abs=1e-9)
    assert w['humidity_grains'] == pytest.approx(w['humidity_ratio'] * 7000, abs=1e-7)
    reconstructed = values(evaluate('vapor-pressure-from-humidity-ratio', humidity_ratio=w['humidity_ratio']))
    assert reconstructed['vapor_pressure'] == pytest.approx(vapor['vapor_pressure'], abs=1e-7)


def test_enthalpy_and_both_inverses_preserve_the_common_reference():
    h = values(evaluate('enthalpy-from-temperature-humidity'))
    assert h['enthalpy'] == pytest.approx(50.625)
    assert h['enthalpy_ip'] == pytest.approx(50.625 / 2.326)
    recovered_w = values(evaluate('humidity-ratio-from-enthalpy', enthalpy=h['enthalpy']))
    assert recovered_w['humidity_ratio'] == pytest.approx(.01, abs=1e-9)
    recovered_t = values(evaluate('temperature-from-enthalpy-humidity', enthalpy=h['enthalpy'], humidity_ratio=.01))
    assert recovered_t['dry_bulb'] == pytest.approx(25, abs=1e-8)


def test_high_humidity_states_and_enthalpy_inverses_use_physical_limits():
    # At high temperature and low pressure, physically valid W exceeds .5.
    state = calculate_state({'dry_bulb': 80, 'relative_humidity': 80}, pressure_pa=50000)
    assert state['humidity_ratio'] > .5
    assert state['enthalpy'] > 2000
    result = values(evaluate('enthalpy-from-temperature-humidity', dry_bulb=80,
                             humidity_ratio=state['humidity_ratio'], pressure=50))
    recovered = values(evaluate('humidity-ratio-from-enthalpy', dry_bulb=80, enthalpy=result['enthalpy'], pressure=50))
    assert recovered['humidity_ratio'] == pytest.approx(state['humidity_ratio'], abs=1e-8)
    inverse = values(evaluate('temperature-from-enthalpy-humidity', enthalpy=result['enthalpy'],
                              humidity_ratio=state['humidity_ratio'], pressure=50))
    assert inverse['dry_bulb'] == pytest.approx(80, abs=1e-7)


@pytest.mark.parametrize('fraction,temperature,rh', [(0, 24, 45), (1, 35, 55)])
def test_mixing_allows_either_stream_to_supply_all_air(fraction, temperature, rh):
    result = values(evaluate('adiabatic-air-mixing', fraction_a=fraction))
    assert result['mixed_dry_bulb'] == pytest.approx(temperature)
    assert result['mixed_relative_humidity'] == pytest.approx(rh)


def test_high_temperature_humidification_is_not_capped_at_point_one():
    result = values(evaluate('isothermal-humidification', dry_bulb=80, relative_humidity=10,
                             humidity_increase=.2, pressure=50))
    assert result['leaving_dry_bulb'] == 80
    assert result['water_added_rate'] == pytest.approx(720)


def test_specific_volume_density_and_mass_flow_have_distinct_mass_bases():
    state = values(evaluate('specific-volume-and-airflow'))
    assert state['specific_volume'] == pytest.approx(.858043264, abs=1e-9)
    assert state['dry_air_mass_flow'] == pytest.approx(1 / state['specific_volume'], abs=1e-9)
    assert state['density'] > state['dry_air_density']
    assert state['density'] / state['dry_air_density'] == pytest.approx(1.009881044, abs=1e-8)
    assert state['cfm'] == pytest.approx(2118.8800032893)


def test_dew_point_wet_bulb_saturation_and_pressure_references():
    assert values(evaluate('dew-point-from-state'))['dew_point'] == pytest.approx(13.863973266, abs=1e-8)
    # Local convergence refinement makes this value reusable as a state input.
    assert values(evaluate('wet-bulb-from-state'))['wet_bulb'] == pytest.approx(17.889342252, abs=1e-8)
    assert values(evaluate('saturation-vapor-pressure', dry_bulb=0))['saturation_pa'] == pytest.approx(611.153570891, abs=1e-6)
    assert values(evaluate('standard-atmosphere-pressure', elevation=0))['pressure_kpa'] == pytest.approx(101.325)
    assert values(evaluate('standard-atmosphere-pressure'))['pressure_kpa'] == pytest.approx(83.4275112912, abs=1e-7)


def test_cold_state_wet_bulb_can_be_reused_below_dry_bulb_service_minimum():
    state = calculate_state({'dry_bulb': -80, 'relative_humidity': 50})
    assert state['wet_bulb'] < -80
    result = values(evaluate('humidity-from-wet-bulb', dry_bulb=-80, wet_bulb=state['wet_bulb']))
    assert result['relative_humidity'] == pytest.approx(50, abs=1e-6)


def test_exact_cfm_loads_use_actual_density_and_conserve_energy():
    response = evaluate('actual-cfm-heat-loads', entering_temperature=75, entering_rh=50, leaving_temperature=55, leaving_rh=95)
    result = values(response)
    inlet = calculate_state({'dry_bulb': 75, 'relative_humidity': 50}, 'IP')
    outlet = calculate_state({'dry_bulb': 55, 'relative_humidity': 95}, 'IP')
    assert response['approximate'] is False
    assert result['dry_air_mass_flow'] == pytest.approx(1000 / inlet['specific_volume'], abs=1e-8)
    assert result['dry_air_mass_flow'] != pytest.approx(1000 * .075, rel=.001)
    assert result['total_load'] == pytest.approx(result['dry_air_mass_flow'] * 60 * (outlet['enthalpy'] - inlet['enthalpy']), abs=.00001)
    assert result['sensible_load'] + result['latent_load'] == pytest.approx(result['total_load'], abs=1e-8)
    assert result['condensate_rate'] == pytest.approx(max(0, inlet['humidity_ratio'] - outlet['humidity_ratio']) * result['dry_air_mass_flow'] * 60, abs=.00001)
    lower_pressure = values(evaluate('actual-cfm-heat-loads', pressure=12))
    standard = values(evaluate('actual-cfm-heat-loads'))
    assert lower_pressure['dry_air_mass_flow'] < standard['dry_air_mass_flow']


def test_mixing_and_processes_follow_mass_and_energy_balances():
    mixed = values(evaluate('adiabatic-air-mixing'))
    a = calculate_state({'dry_bulb': 35, 'relative_humidity': 55})
    b = calculate_state({'dry_bulb': 24, 'relative_humidity': 45})
    assert mixed['mixed_humidity_ratio'] == pytest.approx(.25 * a['humidity_ratio'] + .75 * b['humidity_ratio'], abs=1e-9)
    assert mixed['mixed_enthalpy'] == pytest.approx(.25 * a['enthalpy'] + .75 * b['enthalpy'], abs=1e-9)
    sensible = values(evaluate('sensible-treatment'))
    assert sensible['latent_load'] == pytest.approx(0)
    assert sensible['leaving_dry_bulb'] == 35
    evaporation = values(evaluate('direct-evaporative-cooling'))
    assert evaporation['total_load'] == pytest.approx(0, abs=1e-8)
    assert evaporation['leaving_dry_bulb'] < 40
    humidification = values(evaluate('isothermal-humidification'))
    assert humidification['leaving_dry_bulb'] == 25
    assert humidification['water_added_rate'] == pytest.approx(7.2)
    moisture = values(evaluate('moisture-mass-balance'))
    assert moisture['net_moisture'] == -14.4
    assert moisture['condensate'] == 14.4
    assert moisture['water_added'] == 0


def test_conversion_values_and_units():
    assert values(evaluate('temperature-unit-conversion')) == {'fahrenheit': 77, 'kelvin': 298.15}
    assert values(evaluate('humidity-unit-conversion')) == {'g_per_kg': 10, 'grains_per_lb': 70, 'lb_per_lb': .01}
    assert values(evaluate('pressure-elevation-conversion'))['pressure_psi'] == pytest.approx(14.6959487755)
    converted = values(evaluate('energy-airflow-unit-conversion'))
    assert converted['mass_flow_lbmin'] == pytest.approx(132.2773573109)
    assert converted['heat_btuh'] == pytest.approx(34121.4163312794)


@pytest.mark.parametrize('value', [float('nan'), float('inf'), -float('inf'), '25', True, None])
def test_nonfinite_and_nonnumeric_inputs_are_rejected(value):
    with pytest.raises(ValidationError):
        calculate_equation({'calculator_id': 'saturation-vapor-pressure', 'inputs': {'dry_bulb': value}})


@pytest.mark.parametrize('payload', [
    {'calculator_id': 'not-a-calculator', 'inputs': {'x': 1}},
    {'calculator_id': 'saturation-vapor-pressure', 'inputs': {'x': 25}},
    {'calculator_id': 'saturation-vapor-pressure', 'inputs': {'dry_bulb': 25, 'extra': 1}},
    {'calculator_id': 'vapor-pressure-from-rh', 'inputs': {'dry_bulb': 25}},
    {'calculator_id': 'saturation-vapor-pressure', 'inputs': {'dry_bulb': 25}, 'unexpected': True},
])
def test_unknown_calculators_unknown_keys_and_missing_inputs_are_rejected(payload):
    with pytest.raises(ValueError):
        calculate_equation(payload)


@pytest.mark.parametrize('calculator, overrides', [
    ('rh-from-vapor-pressure', {'dry_bulb': 10, 'vapor_pressure': 10}),
    ('humidity-ratio-from-vapor-pressure', {'vapor_pressure': 20, 'dry_bulb': 25}),
    ('enthalpy-from-temperature-humidity', {'humidity_ratio': .1}),
    ('humidity-ratio-from-enthalpy', {'enthalpy': -50}),
    ('humidity-from-wet-bulb', {'wet_bulb': 30}),
    ('humidity-from-wet-bulb', {'dry_bulb': 40, 'wet_bulb': -10}),
    ('sensible-treatment', {'target_temperature': 0}),
    ('specified-cooling-coil', {'target_temperature': 40}),
    ('isothermal-humidification', {'humidity_increase': .1}),
    ('adiabatic-air-mixing', {'entering_temperature': 30, 'entering_rh': 100, 'leaving_temperature': 0, 'leaving_rh': 100, 'fraction_a': .5}),
    ('hvac-sensible-cfm', {'cfm': -1}),
    ('direct-evaporative-cooling', {'efficiency': 1.01}),
])
def test_impossible_states_and_out_of_range_inputs_are_rejected(calculator, overrides):
    with pytest.raises(ValueError):
        evaluate(calculator, **overrides)
