const test = require('node:test');
const assert = require('node:assert/strict');
const {options, nativeUnit, convert, bounds, convertRecipe} = require('../public/input-units.js');
const near = (actual, expected, tolerance = 1e-11) => assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);

test('absolute temperatures preserve physical values across all units', () => {
  const known = {'°C': 25, '°F': 77, K: 298.15, '°R': 536.67};
  for (const property of ['dry_bulb', 'wet_bulb', 'dew_point']) {
    for (const [from, value] of Object.entries(known)) for (const [to, expected] of Object.entries(known)) near(convert(value, property, from, to), expected);
  }
  assert.equal(convert(32, 'dry_bulb', '°F', '°C'), 0);
  assert.equal(convert(0, 'dry_bulb', '°C', '°F'), 32);
});

test('moisture and dry-air properties preserve their defined mass basis', () => {
  near(convert(70, 'humidity_ratio', 'grains/lb', 'g/kg'), 10);
  near(convert(.01, 'humidity_ratio', 'lb/lb', 'kg/kg'), .01);
  near(convert(.5, 'relative_humidity', 'fraction', '%'), 50);
  near(convert(50.625, 'enthalpy', 'kJ/kg', 'Btu/lb'), 50.625 / 2.326);
  near(convert(0, 'enthalpy', 'Btu/lb', 'kJ/kg'), 0);
  near(convert(1, 'specific_volume', 'm³/kg', 'ft³/lb'), 16.01846337396014);
  near(convert(1, 'density', 'lb/ft³', 'kg/m³'), 16.01846337396014);
});

test('atmosphere and flow inputs accept independently selected units', () => {
  near(convert(1, 'pressure', 'atm', 'Pa'), 101325);
  near(convert(1, 'pressure', 'inHg', 'Pa'), 3386.389);
  near(convert(14.69594877551345, 'pressure', 'psi', 'kPa'), 101.325);
  near(convert(5280, 'elevation', 'ft', 'm'), 1609.344);
  near(convert(132.27735731092654, 'mass_flow', 'lb/min', 'kg/s'), 1);
  near(convert(3600, 'mass_flow', 'kg/h', 'lb/h'), 7936.641438655592);
});

test('actual exhaust airflow has independent volume units and positive bounds', () => {
  for (const property of ['volume_flow', 'exhaust_volume_flow']) {
    assert.equal(nativeUnit(property, 'SI'), 'm³/s');
    assert.equal(nativeUnit(property, 'IP'), 'CFM');
    assert.deepEqual(options(property), ['m³/s', 'L/s', 'CFM']);
    near(convert(1, property, 'm³/s', 'CFM'), 2118.880003289315);
    near(convert(500, property, 'L/s', 'm³/s'), .5);
    near(convert(2118.880003289315, property, 'CFM', 'L/s'), 1000);
    assert.deepEqual(bounds(property, 'CFM'), {unit: 'CFM', min: 0, exclusiveMin: true});
    assert.throws(() => convert(1, property, 'CFM', 'kg/s'), /compatible/);
  }
});

test('manual purge permits zero, limits percentage, and converts actual volume across recipes', () => {
  assert.equal(nativeUnit('purge_fraction', 'SI'), 'fraction');
  assert.equal(nativeUnit('purge_fraction', 'IP'), 'fraction');
  near(convert(5, 'purge_fraction', '%', 'fraction'), .05);
  assert.deepEqual(bounds('purge_fraction', '%'), {unit: '%', min: 0, max: 100, exclusiveMax: true});
  assert.deepEqual(bounds('purge_volume_flow', 'CFM'), {unit: 'CFM', min: 0});
  const recipe = {units: 'SI', steps: [
    {kind: 'wheel', purge_volume_flow: .05, field_units: {purge_volume_flow: 'CFM'}},
    {kind: 'wheel', purge_fraction: .04, field_units: {purge_fraction: '%'}},
    {kind: 'wheel', purge_volume_flow: 0},
  ]};
  const converted = convertRecipe(recipe, 'SI', 'IP');
  near(converted.steps[0].purge_volume_flow, .05 * 2118.880003289315);
  assert.equal(converted.steps[0].field_units.purge_volume_flow, 'CFM');
  assert.equal(converted.steps[1].purge_fraction, .04);
  assert.equal(converted.steps[2].purge_volume_flow, 0);
  near(convertRecipe(converted, 'IP', 'SI').steps[0].purge_volume_flow, .05);
  assert.equal(recipe.steps[0].purge_volume_flow, .05);
});

test('conversion round trips avoid display-rounding drift', () => {
  const samples = {dry_bulb: 24.123456789123, wet_bulb: -12.23456789123, dew_point: 13.12345678912,
    relative_humidity: 12.3456789123, humidity_ratio: .000123456789123, enthalpy: 52.123456789,
    specific_volume: .8123456789123, density: 1.123456789123, pressure: 98.123456789,
    elevation: 987.123456789, mass_flow: .0000000001};
  for (const [property, original] of Object.entries(samples)) {
    const native = nativeUnit(property, 'SI');
    for (const unit of options(property)) {
      let current = original;
      for (let i = 0; i < 100; i++) current = convert(convert(current, property, native, unit), property, unit, native);
      near(current, original, 5e-13);
    }
  }
});

test('converted limits track units and distinguish strict positive bounds', () => {
  assert.deepEqual(bounds('dry_bulb', '°F'), {unit: '°F', min: -112, max: 176});
  assert.deepEqual(bounds('relative_humidity', 'fraction'), {unit: 'fraction', min: 0, max: 1});
  assert.deepEqual(bounds('humidity_ratio', 'g/kg'), {unit: 'g/kg', min: 0});
  assert.deepEqual(bounds('wet_bulb', '°F'), {unit: '°F', min: -148, max: 176});
  assert.deepEqual(bounds('dew_point', '°C'), {unit: '°C', min: -100, max: 80});
  assert.deepEqual(bounds('density', 'lb/ft³'), {unit: 'lb/ft³', min: 0, exclusiveMin: true});
  assert.deepEqual(bounds('enthalpy', 'Btu/lb'), {unit: 'Btu/lb'});
  near(bounds('pressure', 'Pa').max, 120000);
  assert.deepEqual(bounds('delta_humidity_ratio', 'grains/lb'), {unit: 'grains/lb', min: 0, exclusiveMin: true});
});

test('blank edits stay blank and invalid numeric values or units are rejected', () => {
  for (const blank of ['', ' ', null, undefined]) assert.equal(convert(blank, 'pressure', 'kPa', 'psi'), blank);
  for (const bad of [NaN, Infinity, -Infinity, 'no', {}, [], true]) assert.throws(() => convert(bad, 'dry_bulb', '°C', '°F'));
  assert.throws(() => convert(1, 'dry_bulb', 'psi', '°C'));
  assert.throws(() => convert('', 'dry_bulb', '°C', 'psi'));
  assert.throws(() => bounds('density', 'kPa'));
  assert.throws(() => options('__proto__'));
  assert.throws(() => nativeUnit('density', 'US'));
  assert.throws(() => convert(Number.MAX_VALUE, 'density', 'lb/ft³', 'kg/m³'));
});

test('whole process conversion preserves editable recipes and does not mutate input', () => {
  const original = {units: 'SI', pressure: 101.325, dry_air_mass_flow: 1, title: 'My process',
    initial: {label: 'Intake', dry_bulb: 30, enthalpy: 55},
    steps: [{kind: 'cooling_coil', target_dry_bulb: 12, relative_humidity: 95}, {kind: 'sensible', target_dry_bulb: 22}, {kind: 'humidification', delta_humidity_ratio: .001}],
    chart_options: {layers: ['rh', 'wetbulb'], show_logo: false}};
  const before = JSON.stringify(original);
  const ip = convertRecipe(original, 'SI', 'IP');
  assert.equal(JSON.stringify(original), before);
  assert.equal(ip.units, 'IP');
  near(ip.initial.dry_bulb, 86); near(ip.initial.enthalpy, 55 / 2.326);
  near(ip.dry_air_mass_flow, 132.27735731092654); near(ip.steps[0].target_dry_bulb, 53.6);
  assert.equal(ip.steps[0].relative_humidity, 95); assert.equal(ip.steps[2].delta_humidity_ratio, .001);
  assert.deepEqual(ip.chart_options, original.chart_options);
  const restored = convertRecipe(ip, 'IP', 'SI');
  near(restored.pressure, original.pressure); near(restored.initial.dry_bulb, 30); near(restored.steps[1].target_dry_bulb, 22);
  const mixing = convertRecipe({units: 'IP', stream_a: {wet_bulb: 68, density: .075}, stream_b: {dew_point: 50, specific_volume: 13}, fraction_a: .3}, 'IP', 'SI');
  near(mixing.stream_a.wet_bulb, 20); near(mixing.stream_b.dew_point, 10); near(mixing.stream_b.specific_volume, 13 / 16.01846337396014);
  assert.equal(mixing.fraction_a, .3);
});

test('wheel recipe conversion retains actual volume flow, ratio mode and field unit preferences', () => {
  const original = {units: 'SI', dry_air_mass_flow: 1.2,
    initial: {dry_bulb: 35, relative_humidity: 50},
    steps: [
      {kind: 'wheel', exhaust: {dry_bulb: 24, relative_humidity: 45}, sensible_effectiveness: .75, exhaust_volume_flow: .654321987654},
      {kind: 'wheel', exhaust: {enthalpy: 50, humidity_ratio: .01}, sensible_effectiveness: .65, exhaust_flow_ratio: .8},
    ],
    field_units: [{exhaust_volume_flow: 'L/s', exhaust_dry_bulb: '°F'}]};
  const before = JSON.stringify(original), ip = convertRecipe(original, 'SI', 'IP');
  assert.equal(JSON.stringify(original), before);
  near(ip.steps[0].exhaust_volume_flow, original.steps[0].exhaust_volume_flow * 2118.880003289315);
  near(ip.steps[0].exhaust.dry_bulb, 75.2);
  assert.equal(ip.steps[0].exhaust_flow_ratio, undefined);
  assert.equal(ip.steps[1].exhaust_flow_ratio, .8);
  assert.equal(ip.steps[1].exhaust_volume_flow, undefined);
  assert.deepEqual(ip.field_units, original.field_units);
  const restored = convertRecipe(ip, 'IP', 'SI');
  near(restored.steps[0].exhaust_volume_flow, original.steps[0].exhaust_volume_flow);
  near(restored.steps[1].exhaust.enthalpy, 50);
});
