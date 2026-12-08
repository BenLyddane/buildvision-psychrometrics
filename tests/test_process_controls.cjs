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

test('hot gas reheat equipment survives process edits and unit changes without being inferred for generic heat', () => {
  const {equipmentForStep} = require('../public/process-workspace.js');
  const draft = {...recipe, steps: [
    {kind: 'cooling_coil', target_dry_bulb: 13, relative_humidity: 95, label: 'Coil leaving'},
    {kind: 'sensible', target_dry_bulb: 23, heat_source: 'hot_gas_reheat', label: 'Renamed supply'},
  ]};
  const edited = buildPayload({...snapshot, preset: 'custom'}, draft);
  assert.equal(edited.steps[1].heat_source, 'hot_gas_reheat');
  assert.equal(edited.steps[1].label, 'Renamed supply');
  assert.equal(equipmentForStep(edited.steps[1]).image, 'hot-gas-reheat-coil');
  const converted = buildPayload({...snapshot, units: 'IP', atmosphereValue: '14.7'}, edited);
  close(converted.steps[1].target_dry_bulb, 73.4);
  assert.equal(converted.steps[1].heat_source, 'hot_gas_reheat');
  assert.equal(equipmentForStep(converted.steps[1]).image, 'hot-gas-reheat-coil');
  const generic = buildPayload(snapshot, recipe).steps[0];
  assert.ok(!Object.hasOwn(generic, 'heat_source'));
  assert.equal(equipmentForStep(generic).image, 'heating-coil');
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

test('cooling defaults remove moisture from the solved entering state in SI and IP', () => {
  for (const system of ['SI', 'IP']) {
    const state = {dry_bulb: units.convert(24, 'dry_bulb', '°C', units.nativeUnit('dry_bulb', system)),
      dew_point: units.convert(12.946369520162639, 'dew_point', '°C', units.nativeUnit('dew_point', system)), relative_humidity: 50};
    const step = defaultStep('cooling_coil', state.dry_bulb, system, state);
    assert.ok(step.target_dry_bulb < state.dew_point);
    assert.equal(step.relative_humidity, 95);
    const unresolved = defaultStep('cooling_coil', state.dry_bulb, system, {relative_humidity: 30});
    assert.equal(unresolved.relative_humidity, 30);
    const cold = {dry_bulb: units.convert(-80, 'dry_bulb', '°C', units.nativeUnit('dry_bulb', system)),
      dew_point: units.convert(-84.12649612996296, 'dew_point', '°C', units.nativeUnit('dew_point', system)), relative_humidity: 50};
    const boundary = defaultStep('cooling_coil', cold.dry_bulb, system, cold);
    close(boundary.target_dry_bulb, cold.dry_bulb);
    assert.equal(boundary.relative_humidity, 50);
  }
});

test('humidification defaults use available moisture capacity and require input at saturation', () => {
  for (const system of ['SI', 'IP']) {
    const t = units.convert(24, 'dry_bulb', '°C', units.nativeUnit('dry_bulb', system));
    const nearlySaturated = {relative_humidity: 99.9, humidity_ratio: .018859816625412};
    const step = defaultStep('humidification', t, system, nearlySaturated);
    assert.ok(step.delta_humidity_ratio > 0);
    assert.ok(nearlySaturated.humidity_ratio + step.delta_humidity_ratio < .018879268387412);
    assert.equal(defaultStep('humidification', t, system, {relative_humidity: 50, humidity_ratio: .00929850517522}).delta_humidity_ratio, .001);
    assert.equal(defaultStep('humidification', t, system, {relative_humidity: 100, humidity_ratio: .018879268387412}).delta_humidity_ratio, '');
  }
});

test('sensible defaults never cool saturated entering air near the upper temperature limit', () => {
  for (const system of ['SI', 'IP']) for (const t of [76, 80]) {
    const temperature = units.convert(t, 'dry_bulb', '°C', units.nativeUnit('dry_bulb', system));
    const step = defaultStep('sensible', temperature, system, {relative_humidity: 100, dew_point: temperature});
    assert.ok(step.target_dry_bulb >= temperature);
    close(units.convert(step.target_dry_bulb, 'dry_bulb', units.nativeUnit('dry_bulb', system), '°C'), 80);
  }
});

test('evaporative defaults cannot cool below the supported temperature floor', () => {
  assert.equal(defaultStep('evaporative', -80, 'SI').efficiency, 0);
  assert.equal(defaultStep('evaporative', -112, 'IP').efficiency, 0);
  assert.equal(defaultStep('evaporative', 24, 'SI').efficiency, .8);
});

test('local process validation identifies the exact invalid field before unit conversion', () => {
  const cases = [
    [{...recipe, initial: {dry_bulb: NaN, relative_humidity: 50}}, ['initial', 'dry_bulb']],
    [{...recipe, initial: {dry_bulb: 25, relative_humidity: 101}}, ['initial', 'relative_humidity']],
    [{...recipe, steps: [...recipe.steps, {kind: 'humidification', delta_humidity_ratio: 0}]}, ['steps', 1, 'delta_humidity_ratio']],
    [{...recipe, steps: [{kind: 'cooling_coil', target_dry_bulb: '', relative_humidity: 95}]}, ['steps', 0, 'target_dry_bulb']],
    [{...recipe, steps: [{kind: 'evaporative', efficiency: 1.1}]}, ['steps', 0, 'efficiency']],
  ];
  for (const [draft, path] of cases) assert.throws(() => buildPayload({...snapshot, units: 'IP'}, draft), error => {
    assert.deepEqual(error.issues.map(issue => issue.path), [path]);
    assert.equal(error.issues[0].message, error.message);
    return true;
  });
});

test('wheel validation points to exclusive bounds, stream properties, and conflicting controls', () => {
  const {validateWheelStep} = require('../public/process-controls.js');
  const wheel = defaultStep('wheel', 35, 'SI');
  const cases = [
    [{...wheel, purge_fraction: 1}, [['steps', 2, 'purge_fraction']]],
    [{...wheel, exhaust: {dry_bulb: 24, relative_humidity: ''}}, [['steps', 2, 'exhaust', 'relative_humidity']]],
    [{...wheel, exhaust: {dew_point: 10, humidity_ratio: .008}}, [['steps', 2, 'exhaust', 'dew_point'], ['steps', 2, 'exhaust', 'humidity_ratio']]],
    [{...wheel, exhaust_volume_flow: 1}, [['steps', 2, 'exhaust_volume_flow'], ['steps', 2, 'exhaust_flow_ratio']]],
  ];
  for (const [step, paths] of cases) assert.throws(() => validateWheelStep(step, 'SI', 2), error => {
    assert.deepEqual(error.issues.map(issue => issue.path), paths);
    return true;
  });
});
