const test = require('node:test');
const assert = require('node:assert/strict');
const {defaultStep, buildPayload, validateWheelStep, replaceExhaustProperty} = require('../public/process-controls.js');
const units = require('../public/input-units.js');
const snapshot = {units: 'SI', atmosphereMode: 'pressure', atmosphereValue: 101.325, massFlow: 1,
  chartOptions: {layers: ['rh'], show_logo: true}};
const recipe = step => ({units: 'SI', initial: {label: 'Supply entering', dry_bulb: 35, relative_humidity: 50}, steps: [step]});
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-10 * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);

test('wheel defaults carry an independent exhaust state and explicit effectiveness and mass ratio', () => {
  for (const system of ['SI', 'IP']) {
    const temperature = units.convert(35, 'dry_bulb', '°C', units.nativeUnit('dry_bulb', system));
    const step = defaultStep('wheel', temperature, system);
    assert.equal(step.kind, 'wheel');
    assert.equal(step.wheel_type, 'enthalpy');
    assert.equal(step.sensible_effectiveness, .75);
    assert.equal(step.latent_effectiveness, .65);
    assert.equal(step.exhaust_flow_ratio, 1);
    near(units.convert(step.exhaust.dry_bulb, 'dry_bulb', units.nativeUnit('dry_bulb', system), '°C'), 24);
    assert.equal(step.exhaust.relative_humidity, 50);
    const result = buildPayload({...snapshot, units: system}, {...recipe(step), units: system});
    assert.deepEqual(result.steps[0].exhaust, step.exhaust);
  }
});

test('wheel exhaust state pair survives SI/IP changes with no mutation or effectiveness conversion', () => {
  const original = recipe({...defaultStep('wheel', 35, 'SI'), exhaust: {label: 'Return', wet_bulb: 18, enthalpy: 46}, exhaust_flow_ratio: .6});
  const before = JSON.stringify(original);
  const result = units.convertRecipe(original, 'SI', 'IP');
  near(result.steps[0].exhaust.wet_bulb, 64.4);
  near(result.steps[0].exhaust.enthalpy, 46 / 2.326);
  assert.equal(result.steps[0].sensible_effectiveness, .75);
  assert.equal(result.steps[0].latent_effectiveness, .65);
  assert.equal(result.steps[0].exhaust_flow_ratio, .6);
  const restored = units.convertRecipe(result, 'IP', 'SI');
  near(restored.steps[0].exhaust.wet_bulb, 18);
  near(restored.steps[0].exhaust.enthalpy, 46);
  assert.equal(JSON.stringify(original), before);
});

test('all exhaust property units round trip through wheel payload construction', () => {
  const state = {dry_bulb: 24, wet_bulb: 17, dew_point: 13, relative_humidity: 50, humidity_ratio: .0093, enthalpy: 47.8, specific_volume: .85, density: 1.19};
  for (const [property, original] of Object.entries(state)) {
    const other = property === 'dry_bulb' ? 'relative_humidity' : 'dry_bulb';
    for (const unit of units.options(property)) {
      const native = units.nativeUnit(property, 'SI');
      const display = units.convert(original, property, native, unit);
      const canonical = units.convert(display, property, unit, native);
      const step = {...defaultStep('wheel', 35, 'SI'), exhaust: {[property]: canonical, [other]: state[other]}};
      const payload = buildPayload(snapshot, recipe(step));
      near(payload.steps[0].exhaust[property], original);
    }
    const ipRecipe = units.convertRecipe(recipe({...defaultStep('wheel', 35, 'SI'), exhaust: {[property]: original, [other]: state[other]}}), 'SI', 'IP');
    const payload = buildPayload(snapshot, ipRecipe);
    near(payload.steps[0].exhaust[property], original);
  }
});

test('percent/fraction and flow-ratio input units retain their dimensionless basis', () => {
  for (const property of ['sensible_effectiveness', 'latent_effectiveness']) {
    near(units.convert(75, property, '%', 'fraction'), .75);
    near(units.convert(.75, property, 'fraction', '%'), 75);
    assert.equal(units.nativeUnit(property, 'IP'), 'fraction');
    assert.deepEqual(units.bounds(property, '%'), {unit: '%', min: 0, max: 100});
  }
  assert.deepEqual(units.bounds('exhaust_flow_ratio', 'ratio'), {unit: 'ratio', min: .000001, max: 1000000});
  assert.throws(() => units.convert(1, 'exhaust_flow_ratio', '%', 'ratio'));
});

test('dry wheels omit latent transfer, and invalid latent transfer cannot silently become sensible-only', () => {
  const step = {...defaultStep('wheel', 35, 'SI'), wheel_type: 'dry'};
  assert.throws(() => validateWheelStep(step), /cannot transfer moisture/);
  for (const latent of [undefined, 0]) {
    const result = buildPayload(snapshot, recipe({...step, latent_effectiveness: latent}));
    assert.equal(result.steps[0].wheel_type, 'dry');
    assert.ok(!Object.hasOwn(result.steps[0], 'latent_effectiveness'));
  }
});

test('invalid and missing wheel values fail before an API call', () => {
  const step = defaultStep('wheel', 35, 'SI');
  for (const field of ['sensible_effectiveness', 'latent_effectiveness', 'exhaust_flow_ratio']) {
    for (const bad of ['', ' ', null, undefined, true, NaN, Infinity]) {
      assert.throws(() => validateWheelStep({...step, [field]: bad}), /finite value/);
    }
  }
  for (const field of ['sensible_effectiveness', 'latent_effectiveness']) {
    for (const bad of [-.01, 1.01]) assert.throws(() => validateWheelStep({...step, [field]: bad}), /outside the supported range/);
    for (const bound of [0, 1]) assert.equal(validateWheelStep({...step, [field]: bound})[field], bound);
  }
  for (const bad of [0, -1, .000000999999, 1000001]) assert.throws(() => validateWheelStep({...step, exhaust_flow_ratio: bad}), /outside the supported range/);
  for (const bound of [.000001, 1000000]) assert.equal(validateWheelStep({...step, exhaust_flow_ratio: bound}).exhaust_flow_ratio, bound);
  assert.throws(() => validateWheelStep({...step, wheel_type: 'unknown'}), /choose a dry or enthalpy/);
  assert.throws(() => validateWheelStep({...step, exhaust: null}), /enter the exhaust air/);
  assert.throws(() => validateWheelStep({...step, exhaust: {dry_bulb: 24}}), /two known properties/);
  assert.throws(() => validateWheelStep({...step, exhaust: {dew_point: 12, humidity_ratio: .01}}), /same moisture content/);
  for (const exhaust of [{dry_bulb: 81, relative_humidity: 50}, {dry_bulb: 24, relative_humidity: 101}, {dry_bulb: 24, density: 0}, {dry_bulb: 24, humidity_ratio: -1}]) {
    assert.throws(() => validateWheelStep({...step, exhaust}), /outside the supported range/);
  }
});

test('exhaust property changes reuse the computed state only when supplied, and otherwise demand a new value', () => {
  const original = {label: 'Exhaust', dry_bulb: 24, relative_humidity: 50};
  const resolved = {enthalpy: 47.8, wet_bulb: 17};
  const replacement = replaceExhaustProperty(original, 'dry_bulb', 'enthalpy', resolved);
  assert.deepEqual(replacement, {label: 'Exhaust', relative_humidity: 50, enthalpy: 47.8});
  assert.equal(original.dry_bulb, 24);
  assert.deepEqual(replaceExhaustProperty(original, 'dry_bulb', 'wet_bulb'), {label: 'Exhaust', relative_humidity: 50, wet_bulb: ''});
  assert.throws(() => replaceExhaustProperty(original, 'dry_bulb', 'relative_humidity'), /two different/);
  assert.throws(() => replaceExhaustProperty(original, 'dry_bulb', '__proto__'), /supported exhaust property/);
});
