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
  assert.throws(() => validateWheelStep({...step, exhaust: null}), /enter the return air inlet/);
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
  assert.throws(() => replaceExhaustProperty(original, 'dry_bulb', '__proto__'), /supported return air property/);
});

function actualFlowStep(value = .75, system = 'SI') {
  const step = defaultStep('wheel', units.convert(35, 'dry_bulb', '°C', units.nativeUnit('dry_bulb', system)), system);
  delete step.exhaust_flow_ratio;
  step.exhaust_volume_flow = value;
  return step;
}

test('actual exhaust volume is accepted and emitted as the sole wheel flow input', () => {
  for (const system of ['SI', 'IP']) for (const wheelType of ['dry', 'enthalpy']) {
    const value = system === 'IP' ? 1500.123456789 : .708123456789;
    const step = {...actualFlowStep(value, system), wheel_type: wheelType};
    if (wheelType === 'dry') delete step.latent_effectiveness;
    const before = structuredClone(step);
    const validated = validateWheelStep(step, system);
    assert.equal(validated.exhaust_volume_flow, value);
    assert.ok(!Object.hasOwn(validated, 'exhaust_flow_ratio'));
    const payload = buildPayload({...snapshot, units: system}, {...recipe(step), units: system});
    assert.equal(payload.steps[0].exhaust_volume_flow, value);
    assert.ok(!Object.hasOwn(payload.steps[0], 'exhaust_flow_ratio'));
    assert.equal(payload.steps[0].sensible_effectiveness, .75);
    assert.deepEqual(step, before);
  }
});

test('actual exhaust volume converts between native SI and IP without changing the input basis', () => {
  const original = recipe(actualFlowStep(.75));
  const before = structuredClone(original);
  const ip = units.convertRecipe(original, 'SI', 'IP');
  near(ip.steps[0].exhaust_volume_flow, .75 * 2118.880003289315);
  assert.equal(units.nativeUnit('exhaust_volume_flow', 'SI'), 'm³/s');
  assert.equal(units.nativeUnit('exhaust_volume_flow', 'IP'), 'CFM');
  assert.ok(!Object.hasOwn(ip.steps[0], 'exhaust_flow_ratio'));
  const ipPayload = buildPayload({...snapshot, units: 'IP'}, original);
  near(ipPayload.steps[0].exhaust_volume_flow, ip.steps[0].exhaust_volume_flow);
  const siPayload = buildPayload(snapshot, ip);
  near(siPayload.steps[0].exhaust_volume_flow, .75);
  assert.ok(!Object.hasOwn(siPayload.steps[0], 'exhaust_flow_ratio'));
  const restored = units.convertRecipe(ip, 'IP', 'SI');
  near(restored.steps[0].exhaust_volume_flow, .75);
  assert.deepEqual(original, before);
});

test('all actual exhaust display units preserve a fixed physical airflow in payloads', () => {
  for (const system of ['SI', 'IP']) for (const unit of units.options('exhaust_volume_flow')) {
    const native = units.nativeUnit('exhaust_volume_flow', system);
    const display = units.convert(1500, 'exhaust_volume_flow', 'CFM', unit);
    const value = units.convert(display, 'exhaust_volume_flow', unit, native);
    const step = actualFlowStep(value, system);
    const payload = buildPayload({...snapshot, units: system}, {...recipe(step), units: system});
    near(units.convert(payload.steps[0].exhaust_volume_flow, 'exhaust_volume_flow', native, 'CFM'), 1500);
    assert.deepEqual(units.bounds('exhaust_volume_flow', unit), {unit, min: 0, exclusiveMin: true});
  }
  assert.throws(() => units.convert(1500, 'exhaust_volume_flow', 'CFM', 'lb/min'), /compatible units/);
});

test('blank, missing, nonfinite and nonpositive actual exhaust volumes fail validation', () => {
  for (const value of ['', ' ', null, undefined, true, NaN, Infinity, -Infinity, 0, -1]) {
    const step = {...actualFlowStep(), exhaust_volume_flow: value};
    assert.throws(() => validateWheelStep(step), /finite value|outside the supported range/);
    assert.throws(() => buildPayload(snapshot, recipe(step)), /finite|outside the supported range/);
  }
  // Native volume can be small; its mass and ratio limits depend on resolved air states.
  assert.equal(validateWheelStep(actualFlowStep(1e-8)).exhaust_volume_flow, 1e-8);
});

test('actual exhaust volume and mass ratio cannot be silently combined', () => {
  for (const ratio of [1, .7, 0, '', true]) {
    const step = {...actualFlowStep(), exhaust_flow_ratio: ratio};
    assert.throws(() => validateWheelStep(step), /not both/);
    assert.throws(() => buildPayload(snapshot, recipe(step)), /not both/);
  }
  for (const ratio of [null, undefined]) {
    const result = validateWheelStep({...actualFlowStep(), exhaust_flow_ratio: ratio});
    assert.equal(result.exhaust_volume_flow, .75);
    assert.ok(!Object.hasOwn(result, 'exhaust_flow_ratio'));
  }
  const legacy = validateWheelStep({...defaultStep('wheel', 35, 'SI'), exhaust_volume_flow: null});
  assert.equal(legacy.exhaust_flow_ratio, 1);
  assert.ok(!Object.hasOwn(legacy, 'exhaust_volume_flow'));
});

test('pressure, supply and exhaust air edits retain actual exhaust volume in rebuilt payloads', () => {
  const original = recipe(actualFlowStep(.75));
  for (const atmosphereValue of [80, 101.325, 110]) for (const massFlow of [.5, 2]) {
    const changed = structuredClone(original);
    changed.initial.dry_bulb = 38;
    changed.steps[0].exhaust = {dry_bulb: 28, relative_humidity: 40};
    const payload = buildPayload({...snapshot, atmosphereValue, massFlow}, changed);
    assert.equal(payload.steps[0].exhaust_volume_flow, .75);
    assert.ok(!Object.hasOwn(payload.steps[0], 'exhaust_flow_ratio'));
    assert.equal(payload.pressure, atmosphereValue);
    assert.equal(payload.dry_air_mass_flow, massFlow);
    assert.equal(payload.initial.dry_bulb, 38);
    assert.deepEqual(payload.steps[0].exhaust, {label: 'Return air inlet', dry_bulb: 28, relative_humidity: 40});
  }
});

test('purge accepts exactly one nonnegative basis and preserves legacy zero defaults', () => {
  const step = defaultStep('wheel', 35, 'SI');
  assert.ok(!Object.hasOwn(validateWheelStep(step), 'purge_fraction'));
  assert.equal(validateWheelStep({...step,purge_fraction:.05}).purge_fraction,.05);
  assert.equal(validateWheelStep({...step,purge_volume_flow:0}).purge_volume_flow,0);
  assert.throws(()=>validateWheelStep({...step,purge_fraction:0,purge_volume_flow:0}),/not both/);
  for(const key of ['purge_fraction','purge_volume_flow']) {
    for(const bad of ['',NaN,Infinity,-.01])assert.throws(()=>validateWheelStep({...step,[key]:bad}));
  }
  assert.throws(()=>validateWheelStep({...step,purge_fraction:1}),/less than/);
});

test('actual purge converts across system changes without changing physical flow', () => {
  const original=recipe({...defaultStep('wheel',35,'SI'),purge_volume_flow:.1});
  const converted=units.convertRecipe(original,'SI','IP');
  near(converted.steps[0].purge_volume_flow,211.8880003289315);
  near(buildPayload(snapshot,converted).steps[0].purge_volume_flow,.1);
  for(const displayUnit of ['m³/s','L/s','CFM']) {
    const value=units.convert(.1,'purge_volume_flow','m³/s',displayUnit);
    near(units.convert(value,'purge_volume_flow',displayUnit,'m³/s'),.1);
  }
  assert.deepEqual(units.bounds('purge_fraction','%'),{unit:'%',min:0,max:100,exclusiveMax:true});
  assert.equal(units.bounds('purge_volume_flow','CFM').exclusiveMin,undefined);
});

test('total effectiveness switches modes without submitting stale separate inputs', () => {
  const {replaceWheelEffectiveness} = require('../public/process-controls.js');
  const original = defaultStep('wheel', 35, 'SI'), before = structuredClone(original);
  const total = replaceWheelEffectiveness(original, 'total');
  assert.equal(total.total_effectiveness, .75);
  assert.ok(!Object.hasOwn(total, 'sensible_effectiveness'));
  assert.ok(!Object.hasOwn(total, 'latent_effectiveness'));
  assert.deepEqual(original, before);
  const payload = buildPayload(snapshot, recipe({...total, total_effectiveness: .7123456789}));
  assert.equal(payload.steps[0].total_effectiveness, .7123456789);
  assert.ok(!Object.hasOwn(payload.steps[0], 'sensible_effectiveness'));
  assert.ok(!Object.hasOwn(payload.steps[0], 'latent_effectiveness'));
  const separate = replaceWheelEffectiveness(total, 'separate');
  assert.equal(separate.sensible_effectiveness, .75);
  assert.equal(separate.latent_effectiveness, .75);
  assert.ok(!Object.hasOwn(separate, 'total_effectiveness'));
  const dry = replaceWheelEffectiveness({...total, wheel_type: 'dry'}, 'separate');
  assert.equal(dry.sensible_effectiveness, .75);
  assert.ok(!Object.hasOwn(dry, 'total_effectiveness'));
  assert.ok(!Object.hasOwn(dry, 'latent_effectiveness'));
  assert.throws(() => replaceWheelEffectiveness(dry, 'total'), /enthalpy wheel/);
});

test('total effectiveness validates its range and exclusive input contract', () => {
  const {replaceWheelEffectiveness} = require('../public/process-controls.js');
  const total = replaceWheelEffectiveness(defaultStep('wheel', 35, 'SI'), 'total');
  for (const bad of ['', ' ', null, undefined, true, NaN, Infinity, -.01, 1.01]) {
    assert.throws(() => validateWheelStep({...total, total_effectiveness: bad}));
  }
  for (const bound of [0, 1]) assert.equal(validateWheelStep({...total, total_effectiveness: bound}).total_effectiveness, bound);
  for (const field of ['sensible_effectiveness', 'latent_effectiveness']) {
    assert.throws(() => validateWheelStep({...total, [field]: 0}), /not both/);
  }
  assert.throws(() => validateWheelStep({...total, wheel_type: 'dry'}), /enthalpy wheel/);
});

test('total effectiveness keeps its fraction and precision across display and SI/IP changes', () => {
  const {replaceWheelEffectiveness} = require('../public/process-controls.js');
  const original = recipe({...replaceWheelEffectiveness(defaultStep('wheel', 35, 'SI'), 'total'), total_effectiveness: .7123456789});
  near(units.convert(71.23456789, 'total_effectiveness', '%', 'fraction'), .7123456789);
  assert.deepEqual(units.bounds('total_effectiveness', '%'), {unit: '%', min: 0, max: 100});
  const ip = units.convertRecipe(original, 'SI', 'IP');
  assert.equal(ip.steps[0].total_effectiveness, original.steps[0].total_effectiveness);
  assert.equal(buildPayload(snapshot, ip).steps[0].total_effectiveness, original.steps[0].total_effectiveness);
});
