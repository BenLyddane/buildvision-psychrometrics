const test = require('node:test');
const assert = require('node:assert/strict');
const {defaultStep, buildPayload} = require('../public/process-controls.js');
const units = require('../public/input-units.js');
const snapshot = {units: 'SI', atmosphereMode: 'pressure', atmosphereValue: '80', massFlow: '1.4',
  chartOptions: {layers: ['grid', 'rh'], show_logo: false}};
const recipe = {units: 'SI', initial: {label: 'Entering air', dry_bulb: 25, relative_humidity: 50},
  steps: [{kind: 'sensible', target_dry_bulb: 30}]};
const close = (a, b, tolerance = 1e-10) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);

test('process edits retain current pressure, flow, chart settings, and initial pair', () => {
  const result = buildPayload(snapshot, recipe);
  assert.deepEqual(result.initial, recipe.initial);
  assert.deepEqual(result.steps, [{kind: 'sensible', label: '', target_dry_bulb: 30}]);
  assert.equal(result.pressure, 80);
  assert.equal(result.dry_air_mass_flow, 1.4);
  assert.deepEqual(result.chart_options, snapshot.chartOptions);
  result.initial.dry_bulb = 99;
  assert.equal(recipe.initial.dry_bulb, 25, 'payload construction must not mutate the saved recipe');
});

test('system change converts all process temperatures and the independent initial pair', () => {
  const draft = {...recipe, initial: {label: 'Outside air', wet_bulb: 18, enthalpy: 45}, steps: [
    {kind: 'cooling_coil', target_dry_bulb: 13, relative_humidity: 95},
    {kind: 'sensible', target_dry_bulb: 22},
    {kind: 'humidification', delta_humidity_ratio: .001},
    {kind: 'evaporative', efficiency: .7},
  ]};
  const result = buildPayload({...snapshot, units: 'IP', atmosphereValue: '14.7', massFlow: '200'}, draft);
  close(result.initial.wet_bulb, 64.4);
  close(result.initial.enthalpy, 45 / 2.326);
  close(result.steps[0].target_dry_bulb, 55.4);
  close(result.steps[1].target_dry_bulb, 71.6);
  assert.equal(result.steps[2].delta_humidity_ratio, .001);
  assert.equal(result.steps[3].efficiency, .7);
  assert.equal(result.pressure, 14.7);
  assert.equal(result.dry_air_mass_flow, 200);
});

test('independent target units preserve the same process request', () => {
  for (const unit of units.options('target_dry_bulb')) {
    const display = units.convert(30, 'target_dry_bulb', '°C', unit);
    const native = units.convert(display, 'target_dry_bulb', unit, '°C');
    close(buildPayload(snapshot, {...recipe, steps: [{kind: 'sensible', target_dry_bulb: native}]}).steps[0].target_dry_bulb, 30);
  }
  for (const unit of units.options('delta_humidity_ratio')) {
    const display = units.convert(.001, 'delta_humidity_ratio', 'kg/kg', unit);
    const native = units.convert(display, 'delta_humidity_ratio', unit, 'kg/kg');
    close(buildPayload(snapshot, {...recipe, steps: [{kind: 'humidification', delta_humidity_ratio: native}]}).steps[0].delta_humidity_ratio, .001);
  }
});

test('elevation replaces pressure and blank flow remains optional', () => {
  const result = buildPayload({...snapshot, atmosphereMode: 'elevation', atmosphereValue: '1500', massFlow: ''}, recipe);
  assert.equal(result.elevation, 1500);
  assert.ok(!Object.hasOwn(result, 'pressure'));
  assert.ok(!Object.hasOwn(result, 'dry_air_mass_flow'));
});

test('incomplete draft cannot become a plausible zero-valued process', () => {
  for (const missing of ['', ' ', null, undefined, Infinity, NaN, true]) {
    assert.throws(() => buildPayload(snapshot, {...recipe, steps: [{kind: 'sensible', target_dry_bulb: missing}]}), /finite.*value/);
    assert.throws(() => buildPayload(snapshot, {...recipe, initial: {dry_bulb: missing, relative_humidity: 50}}));
  }
  assert.throws(() => buildPayload({...snapshot, atmosphereValue: ''}, recipe), /finite value/);
  assert.throws(() => buildPayload({...snapshot, massFlow: 0}, recipe), /greater than zero/);
});

test('mode-specific validation and step count match server constraints', () => {
  for (const steps of [[], Array.from({length: 12}, () => ({kind: 'sensible', target_dry_bulb: 30}))]) {
    assert.throws(() => buildPayload(snapshot, {...recipe, steps}), /between 1 and 11/);
  }
  for (const step of [{kind: 'evaporative', efficiency: 1.01}, {kind: 'humidification', delta_humidity_ratio: 0},
    {kind: 'cooling_coil', target_dry_bulb: 13, relative_humidity: 101}, {kind: 'sensible', target_dry_bulb: 81}]) {
    assert.throws(() => buildPayload(snapshot, {...recipe, steps: [step]}), /outside the supported range/);
  }
  for (const efficiency of [0, 1]) {
    assert.equal(buildPayload(snapshot, {...recipe, steps: [{kind: 'evaporative', efficiency}]}).steps[0].efficiency, efficiency);
  }
  assert.equal(buildPayload(snapshot, {...recipe, steps: [{kind: 'humidification', delta_humidity_ratio: .2}]}).steps[0].delta_humidity_ratio, .2);
});

test('switching step type removes incompatible parameters', () => {
  const result = buildPayload(snapshot, {...recipe, steps: [{kind: 'evaporative', efficiency: .8, target_dry_bulb: 15, relative_humidity: 95}]});
  assert.deepEqual(result.steps, [{kind: 'evaporative', label: '', efficiency: .8}]);
});

test('new step defaults stay within temperature boundaries in either system', () => {
  for (const system of ['SI', 'IP']) {
    for (const t of [-80, 0, 25, 80]) {
      const entering = units.convert(t, 'dry_bulb', '°C', units.nativeUnit('dry_bulb', system));
      for (const kind of ['sensible', 'cooling_coil']) {
        const step = defaultStep(kind, entering, system);
        const target = units.convert(step.target_dry_bulb, 'dry_bulb', units.nativeUnit('dry_bulb', system), '°C');
        assert.ok(target >= -80 && target <= 80);
        if (kind === 'cooling_coil') assert.ok(target <= t);
      }
    }
  }
});
