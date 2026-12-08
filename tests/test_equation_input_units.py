"""Per-field unit conversion preserves physical values and rejects ambiguity."""
import math

import pytest

from psychro.equation_calculators import (
    CALCULATORS, EquationCalculationRequest, EquationInputConversionRequest,
    calculate_equation, convert_equation_inputs,
)

CATALOG = {item['id']: item for item in CALCULATORS}


def defaults(calculator):
    return {field['key']: field['default'] for field in CATALOG[calculator]['inputs']}


def values(result):
    return {row['key']: row['value'] for row in result['results']}


@pytest.mark.parametrize('calculator', list(CATALOG))
def test_all_calculators_accept_mixed_preferred_ip_units(calculator):
    native = defaults(calculator)
    units = {field['key']: field['preferred_units']['IP'] for field in CATALOG[calculator]['inputs']}
    converted = convert_equation_inputs(calculator, native, target_units=units)
    expected = calculate_equation({'calculator_id': calculator, 'inputs': native})
    actual = calculate_equation({'calculator_id': calculator, 'inputs': converted['inputs'], 'input_units': converted['input_units']})
    assert values(actual) == pytest.approx(values(expected), rel=1e-8, abs=1e-8)
    assert actual['normalized_inputs'] == pytest.approx(native, rel=1e-12, abs=1e-12)
    assert actual['inputs'] == converted['inputs']
    assert actual['input_units'] == units


@pytest.mark.parametrize('calculator', list(CATALOG))
def test_native_unit_calls_remain_numerically_identical(calculator):
    native = defaults(calculator)
    native_units = {field['key']: field['unit'] for field in CATALOG[calculator]['inputs']}
    old_call = calculate_equation({'calculator_id': calculator, 'inputs': native})
    explicit = calculate_equation({'calculator_id': calculator, 'inputs': native, 'input_units': native_units})
    assert old_call['results'] == explicit['results']
    assert old_call['substitution'] == explicit['substitution']
    assert old_call['normalized_inputs'] == explicit['normalized_inputs']
    assert old_call['effective_input_units'] == native_units


def test_every_field_has_affine_metadata_and_compatible_unit_choices():
    for calculator in CALCULATORS:
        for field in calculator['inputs']:
            assert len(field['units']) >= 2
            assert field['unit'] in field['units']
            assert set(field['units']) == set(field['unit_conversions'])
            assert field['preferred_unit_ip'] in field['units']
            assert field['preferred_units']['SI'] in field['units']
            assert field['unit_conversions'][field['unit']] == {'scale': 1, 'offset': 0}
            for unit, conversion in field['unit_conversions'].items():
                assert conversion['scale'] > 0
                shown = (field['default'] - conversion['offset']) / conversion['scale']
                assert shown * conversion['scale'] + conversion['offset'] == pytest.approx(field['default'], abs=1e-12)


def test_absolute_temperature_and_temperature_interval_have_distinct_offsets():
    absolute = convert_equation_inputs('temperature-unit-conversion', {'temperature_c': 0}, target_units={'temperature_c': '°F'})
    assert absolute['inputs']['temperature_c'] == 32
    absolute_kelvin = convert_equation_inputs('temperature-unit-conversion', {'temperature_c': 0}, target_units={'temperature_c': 'K'})
    assert absolute_kelvin['inputs']['temperature_c'] == 273.15
    interval = convert_equation_inputs('hvac-sensible-cfm', {'cfm': 1000, 'delta_temperature': 20}, target_units={'delta_temperature': '°C'})
    assert interval['inputs']['delta_temperature'] == pytest.approx(20 / 1.8)
    assert interval['constraints']['delta_temperature']['min'] == pytest.approx(-300 / 1.8)
    zero = calculate_equation({'calculator_id': 'hvac-sensible-cfm', 'inputs': {'cfm': 1000, 'delta_temperature': 0}, 'input_units': {'delta_temperature': 'K'}})
    assert values(zero)['heat_btuh'] == 0
    cooling = calculate_equation({'calculator_id': 'hvac-sensible-cfm', 'inputs': {'cfm': 1000, 'delta_temperature': -10}, 'input_units': {'delta_temperature': '°C'}})
    assert values(cooling)['heat_btuh'] == -19530


def test_percent_fraction_and_efficiency_conversion():
    rh = calculate_equation({'calculator_id': 'vapor-pressure-from-rh', 'inputs': {'dry_bulb': 77, 'relative_humidity': .5}, 'input_units': {'dry_bulb': '°F', 'relative_humidity': 'fraction'}})
    assert rh['normalized_inputs'] == {'dry_bulb': 25, 'relative_humidity': 50}
    assert rh['inputs'] == {'dry_bulb': 77, 'relative_humidity': .5}
    assert values(rh)['vapor_pressure'] == pytest.approx(1.5846082351)
    evap_inputs = defaults('direct-evaporative-cooling') | {'efficiency': 85}
    evaporative = calculate_equation({'calculator_id': 'direct-evaporative-cooling', 'inputs': evap_inputs, 'input_units': {'efficiency': '%'}})
    assert evaporative['normalized_inputs']['efficiency'] == pytest.approx(.85)
    mix_inputs = defaults('adiabatic-air-mixing') | {'fraction_a': 25}
    mixing = calculate_equation({'calculator_id': 'adiabatic-air-mixing', 'inputs': mix_inputs, 'input_units': {'fraction_a': '%'}})
    assert mixing['normalized_inputs']['fraction_a'] == .25


@pytest.mark.parametrize('unit,value', [('kg/kg dry air', .01), ('lb/lb dry air', .01), ('g/kg dry air', 10), ('grains/lb dry air', 70)])
def test_humidity_ratio_all_units_have_same_mass_basis(unit, value):
    result = calculate_equation({'calculator_id': 'enthalpy-from-temperature-humidity', 'inputs': {'dry_bulb': 25, 'humidity_ratio': value, 'pressure': 101325}, 'input_units': {'humidity_ratio': unit, 'pressure': 'Pa'}})
    assert values(result)['enthalpy'] == pytest.approx(50.625)
    assert result['normalized_inputs']['humidity_ratio'] == pytest.approx(.01)


@pytest.mark.parametrize('unit,value', [('CFM', 1000), ('ft³/min', 1000), ('m³/s', .4719474432), ('L/s', 471.9474432), ('m³/h', 1699.01079552)])
def test_actual_state_airflow_loads_support_all_volume_flow_units(unit, value):
    native = defaults('actual-cfm-heat-loads')
    baseline = calculate_equation({'calculator_id': 'actual-cfm-heat-loads', 'inputs': native})
    result = calculate_equation({'calculator_id': 'actual-cfm-heat-loads', 'inputs': native | {'cfm': value}, 'input_units': {'cfm': unit}})
    assert values(result) == pytest.approx(values(baseline), rel=1e-10, abs=1e-8)


@pytest.mark.parametrize('unit,value', [('kg/s', 1), ('kg/h', 3600), ('lb/min', 132.27735731092654), ('lb/h', 7936.641438655592)])
def test_mass_flow_units_preserve_water_balance(unit, value):
    inputs = defaults('moisture-mass-balance') | {'dry_air_mass_flow': value}
    result = calculate_equation({'calculator_id': 'moisture-mass-balance', 'inputs': inputs, 'input_units': {'dry_air_mass_flow': unit}})
    assert values(result)['net_moisture'] == pytest.approx(-14.4)


def test_enthalpy_unit_changes_preserve_zero_reference():
    result = calculate_equation({'calculator_id': 'humidity-ratio-from-enthalpy', 'inputs': {'dry_bulb': 77, 'enthalpy': 50.625 / 2.326, 'pressure': 1.01325}, 'input_units': {'dry_bulb': '°F', 'enthalpy': 'Btu/lb dry air', 'pressure': 'bar'}})
    assert values(result)['humidity_ratio'] == pytest.approx(.01)
    assert result['normalized_inputs']['enthalpy'] == pytest.approx(50.625)
    field = next(f for f in CATALOG['humidity-ratio-from-enthalpy']['inputs'] if f['key'] == 'enthalpy')
    assert 'SI reference' in field['unit_note']


@pytest.mark.parametrize('unit,value', [('kW', 10), ('W', 10000), ('Btu/h', 34121.4163312794), ('refrigeration tons', 34121.4163312794 / 12000)])
def test_heat_rate_units(unit, value):
    inputs = defaults('energy-airflow-unit-conversion') | {'heat_kw': value}
    result = calculate_equation({'calculator_id': 'energy-airflow-unit-conversion', 'inputs': inputs, 'input_units': {'heat_kw': unit}})
    assert values(result)['heat_btuh'] == pytest.approx(34121.4163312794)


def test_elevation_units_and_partial_conversion_maps():
    result = calculate_equation({'calculator_id': 'standard-atmosphere-pressure', 'inputs': {'elevation': 5280}, 'input_units': {'elevation': 'ft'}})
    assert values(result)['pressure_kpa'] == pytest.approx(83.4275112912)
    converted = convert_equation_inputs('vapor-pressure-from-rh', {'dry_bulb': 77, 'relative_humidity': .5}, {'dry_bulb': '°F', 'relative_humidity': 'fraction'}, {'dry_bulb': 'K'})
    assert converted['inputs'] == pytest.approx({'dry_bulb': 298.15, 'relative_humidity': .5})
    assert converted['input_units'] == {'dry_bulb': 'K', 'relative_humidity': 'fraction'}
    assert converted['normalized_inputs'] == {'dry_bulb': 25, 'relative_humidity': 50}
    assert converted['constraints']['relative_humidity'] == {'min': 0, 'max': 1, 'unit': 'fraction'}


def test_bounds_are_checked_after_conversion_with_boundary_roundoff_tolerance():
    result = calculate_equation({'calculator_id': 'saturation-vapor-pressure', 'inputs': {'dry_bulb': 176}, 'input_units': {'dry_bulb': '°F'}})
    assert result['normalized_inputs']['dry_bulb'] == 80
    converted = convert_equation_inputs('saturation-vapor-pressure', {'dry_bulb': 80}, target_units={'dry_bulb': '°F'})
    assert converted['constraints']['dry_bulb'] == {'min': -112, 'max': 176, 'unit': '°F'}
    with pytest.raises(ValueError, match='°F'):
        calculate_equation({'calculator_id': 'saturation-vapor-pressure', 'inputs': {'dry_bulb': 177}, 'input_units': {'dry_bulb': '°F'}})
    with pytest.raises(ValueError):
        calculate_equation({'calculator_id': 'vapor-pressure-from-rh', 'inputs': {'dry_bulb': 25, 'relative_humidity': 50}, 'input_units': {'relative_humidity': 'fraction'}})


@pytest.mark.parametrize('unit_map', [{'dry_bulb': 'psi'}, {'unknown': '°F'}, {'dry_bulb': 'fahrenheit'}, {'dry_bulb': None}, {'dry_bulb': 123}])
def test_incompatible_unknown_and_untyped_units_are_rejected(unit_map):
    with pytest.raises(ValueError):
        calculate_equation({'calculator_id': 'saturation-vapor-pressure', 'inputs': {'dry_bulb': 25}, 'input_units': unit_map})


@pytest.mark.parametrize('target_map', [{'dry_bulb': 'kW'}, {'missing': '°F'}, {'dry_bulb': None}, []])
def test_invalid_conversion_target_maps_are_rejected(target_map):
    with pytest.raises(ValueError):
        convert_equation_inputs('saturation-vapor-pressure', {'dry_bulb': 25}, target_units=target_map)


@pytest.mark.parametrize('value', [float('nan'), float('inf'), -float('inf')])
def test_nonfinite_values_rejected_even_with_units(value):
    with pytest.raises(ValueError):
        calculate_equation({'calculator_id': 'saturation-vapor-pressure', 'inputs': {'dry_bulb': value}, 'input_units': {'dry_bulb': '°F'}})


def test_unitful_request_and_conversion_schemas_are_exposed():
    assert 'input_units' in EquationCalculationRequest.model_json_schema()['properties']
    assert 'output_units' in EquationCalculationRequest.model_json_schema()['properties']
    assert 'target_units' in EquationInputConversionRequest.model_json_schema()['properties']
    assert 'output_units' not in EquationInputConversionRequest.model_json_schema()['properties']


@pytest.mark.parametrize('calculator,key,unit', [
    (calculator['id'], field['key'], unit)
    for calculator in CALCULATORS for field in calculator['inputs'] for unit in field['units']
])
def test_every_supported_input_unit_preserves_calculation(calculator, key, unit):
    native = defaults(calculator)
    converted = convert_equation_inputs(calculator, native, target_units={key: unit})
    actual = calculate_equation({'calculator_id': calculator, 'inputs': converted['inputs'], 'input_units': converted['input_units']})
    expected = calculate_equation({'calculator_id': calculator, 'inputs': native})
    assert values(actual) == pytest.approx(values(expected), rel=1e-8, abs=1e-8)


@pytest.mark.parametrize('unit,pressure', [('hPa', 1013.25), ('mbar', 1013.25), ('atm', 1),
                                         ('inHg', 101325 / 3386.389), ('mmHg', 101325 / 133.3224)])
def test_barometric_units_use_absolute_pressure(unit, pressure):
    result = calculate_equation({'calculator_id': 'enthalpy-from-temperature-humidity',
                                'inputs': {'dry_bulb': 25, 'humidity_ratio': .01, 'pressure': pressure},
                                'input_units': {'pressure': unit}})
    assert result['normalized_inputs']['pressure'] == pytest.approx(101.325)
    assert values(result)['enthalpy'] == pytest.approx(50.625)


def test_rankine_absolute_temperature_and_intervals():
    absolute = calculate_equation({'calculator_id': 'temperature-unit-conversion',
                                   'inputs': {'temperature_c': 491.67}, 'input_units': {'temperature_c': '°R'}})
    assert values(absolute)['kelvin'] == pytest.approx(273.15)
    assert values(absolute)['fahrenheit'] == pytest.approx(32)
    interval = calculate_equation({'calculator_id': 'hvac-sensible-cfm',
                                   'inputs': {'cfm': 1000, 'delta_temperature': 18}, 'input_units': {'delta_temperature': '°R'}})
    assert values(interval)['heat_btuh'] == pytest.approx(19530)


@pytest.mark.parametrize('calculator', list(CATALOG))
@pytest.mark.parametrize('system', ['SI', 'IP'])
def test_each_result_can_select_compatible_units_independently(calculator, system):
    inputs = defaults(calculator)
    baseline = calculate_equation({'calculator_id': calculator, 'inputs': inputs})
    selected = {row['key']: row['preferred_units'][system] for row in baseline['results']}
    result = calculate_equation({'calculator_id': calculator, 'inputs': inputs, 'output_units': selected})
    assert result['output_units'] == selected
    assert result['effective_output_units'] == selected
    assert result['substitution'] == baseline['substitution']
    for actual, native in zip(result['results'], baseline['results']):
        assert actual['native_value'] == native['native_value']
        assert actual['native_unit'] == native['unit']
        affine = actual['unit_conversions'][actual['unit']]
        assert actual['value'] * affine['scale'] + affine['offset'] == pytest.approx(native['native_value'], abs=1e-8)


def test_output_conversion_preserves_tiny_values_and_mass_basis():
    tiny_ratio = calculate_equation({'calculator_id': 'humidity-unit-conversion', 'inputs': {'humidity_ratio': 1e-12}})
    assert tiny_ratio['normalized_inputs']['humidity_ratio'] == 1e-12
    assert values(tiny_ratio)['lb_per_lb'] == 1e-12
    saturated = calculate_equation({'calculator_id': 'saturation-vapor-pressure', 'inputs': {'dry_bulb': -80},
                                    'output_units': {'saturation_pa': 'bar'}})
    row = saturated['results'][0]
    assert row['value'] > 0
    assert row['value'] * 100000 == pytest.approx(row['native_value'], rel=1e-14)
    airflow = calculate_equation({'calculator_id': 'specific-volume-and-airflow', 'inputs': defaults('specific-volume-and-airflow'),
                                 'output_units': {'dry_air_density': 'lb dry air/ft³', 'dry_air_mass_flow': 'lb/s'}})
    density = next(row for row in airflow['results'] if row['key'] == 'dry_air_density')
    assert 'kg/m³' not in density['units']
    assert density['value'] == pytest.approx(density['native_value'] / 16.01846337396014)


def test_negative_ratios_are_not_rounded_into_valid_zero_inputs():
    with pytest.raises(ValueError, match='at least 0'):
        calculate_equation({'calculator_id': 'humidity-unit-conversion', 'inputs': {'humidity_ratio': -1e-13}})


@pytest.mark.parametrize('output_units', [{'unknown': '°F'}, {'saturation_pa': 'kW'}, {'saturation_pa': None}, []])
def test_output_conversion_rejects_unknown_or_incompatible_units(output_units):
    with pytest.raises(ValueError):
        calculate_equation({'calculator_id': 'saturation-vapor-pressure', 'inputs': {'dry_bulb': 25}, 'output_units': output_units})


def test_unbounded_humidity_ratio_limits_survive_unit_conversion():
    converted = convert_equation_inputs('humidity-unit-conversion', {'humidity_ratio': 2}, target_units={'humidity_ratio': 'g/kg dry air'})
    assert converted['inputs']['humidity_ratio'] == 2000
    assert converted['constraints']['humidity_ratio'] == {'min': 0, 'max': None, 'unit': 'g/kg dry air'}
    result = calculate_equation({'calculator_id': 'humidity-unit-conversion', 'inputs': converted['inputs'], 'input_units': converted['input_units']})
    assert values(result)['grains_per_lb'] == 14000
