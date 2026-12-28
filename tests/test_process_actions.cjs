const test = require('node:test');
const assert = require('node:assert/strict');
const {buildRequest, convertField, normalizeValues, defaultValues, actionFields} = require('../public/process-actions.js');
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-10, `${actual} != ${expected}`);
const context = units => ({snapshot: {units, atmosphereMode: 'elevation', atmosphereValue: '0', massFlow: ''},
  result: {kind: 'states', units: {system: units}, states: [{label: 'Intake', dry_bulb: units === 'SI' ? 30 : 86, humidity_ratio: .01}]}, index: 0});

test('added cooling steps normalize mixed units into the active system', () => {
  for (const units of ['SI', 'IP']) {
    const values = normalizeValues('cooling', {temperature: 285.15, rh: .95}, {temperature: 'K', rh: 'fraction'}, units);
    const request = buildRequest('cooling', values, context(units));
    near(request.steps[0].target_dry_bulb, units === 'SI' ? 12 : 53.6);
    near(request.steps[0].relative_humidity, 95);
  }
});

test('efficiency and moisture unit choices retain their physical meaning', () => {
  const evap = buildRequest('evaporative', normalizeValues('evaporative', {efficiency: .8}, {efficiency: 'fraction'}, 'SI'), context('SI'));
  near(evap.steps[0].efficiency, .8);
  for (const units of ['SI', 'IP']) {
    for (const [unit, value] of [['kg/kg', .001], ['lb/lb', .001], ['g/kg', 1], ['grains/lb', 7]]) {
      const humid = buildRequest('humidification', normalizeValues('humidification', {moisture: value}, {moisture: unit}, units), context(units));
      near(humid.steps[0].delta_humidity_ratio, .001);
    }
  }
});

test('changing displayed units preserves values and blank edits', () => {
  near(convertField(77, 'temperature', '°F', '°C'), 25);
  near(convertField(95, 'rh', '%', 'fraction'), .95);
  near(convertField(7, 'moisture', 'grains/lb', 'g/kg'), 1);
  for (const blank of ['', ' ']) assert.equal(convertField(blank, 'temperature', '°C', '°F'), blank);
  assert.throws(() => buildRequest('cooling', {temperature: ' ', rh: 95}, context('SI')));
  assert.throws(() => convertField(1, 'temperature', 'kg/kg', '°C'));
  assert.throws(() => convertField(Infinity, 'temperature', '°C', '°F'));
});

test('step unit normalization retains directional and efficiency validation', () => {
  assert.throws(() => buildRequest('heating', normalizeValues('heating', {temperature: 68}, {temperature: '°F'}, 'SI'), context('SI')), /at or above/);
  assert.throws(() => buildRequest('evaporative', normalizeValues('evaporative', {efficiency: 1.1}, {efficiency: 'fraction'}, 'IP'), context('IP')), /between 0 and 100/);
});

test('quick actions share valid state-aware defaults with the process editor', () => {
  const {defaultStep} = require('../public/process-controls.js');
  for (const system of ['SI', 'IP']) {
    const state = {dry_bulb: system === 'SI' ? 24 : 75.2,
      dew_point: system === 'SI' ? 23.98334562647847 : 75.17002212766125,
      humidity_ratio: .018859816625412, relative_humidity: 99.9};
    const cooling = defaultValues('cooling', state, system);
    const coil = defaultStep('cooling_coil', state.dry_bulb, system, state);
    near(cooling.temperature, coil.target_dry_bulb);
    near(cooling.rh, coil.relative_humidity);
    const humid = normalizeValues('humidification', defaultValues('humidification', state, system), {}, system);
    const request = buildRequest('humidification', humid, context(system));
    assert.ok(request.steps[0].delta_humidity_ratio < .00002);
    assert.ok(request.steps[0].delta_humidity_ratio > 0);
    assert.equal(defaultValues('humidification', {...state, relative_humidity: 100}, system).moisture, '');
  }
});

test('quick-action errors identify local fields for both validation and unit conversion', () => {
  const cases = [
    [() => buildRequest('cooling', {temperature: 40, rh: 95}, context('SI')), ['temperature']],
    [() => buildRequest('cooling', {temperature: 20, rh: ''}, context('SI')), ['rh']],
    [() => buildRequest('humidification', {moisture: 0}, context('IP')), ['moisture']],
    [() => buildRequest('evaporative', {efficiency: 101}, context('SI')), ['efficiency']],
    [() => normalizeValues('cooling', {temperature: 'invalid', rh: 95}, {}, 'SI'), ['temperature']],
    [() => normalizeValues('cooling', {temperature: '0x10', rh: 95}, {}, 'SI'), ['temperature']],
    [() => normalizeValues('cooling', {temperature: 12, rh: '1e-999'}, {}, 'SI'), ['rh']],
  ];
  for (const [run, expected] of cases) assert.throws(run, error => {
    assert.deepEqual(actionFields(error.issues), expected);
    return true;
  });
  assert.deepEqual(actionFields([{path: ['steps', 3, 'exhaust', 'dry_bulb']}, {path: ['steps', 3, 'latent_effectiveness']}]), ['exhaust_dry_bulb', 'latent_effectiveness']);
  assert.deepEqual(actionFields([{path: ['steps', 0, 'exhaust']}]), ['exhaust']);
});
