const test = require('node:test');
const assert = require('node:assert/strict');
const {buildRequest, normalizeValues, convertField, continuationAirflow} = require('../public/process-actions.js');
const units = require('../public/input-units.js');
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-10 * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);
const massFactor = 132.27735731092654;
const reference = {dry_bulb: 24, wet_bulb: 17.067825933663492, dew_point: 12.946369520162639,
  relative_humidity: 50, humidity_ratio: .00929850517522, enthalpy: 47.814646714247075,
  specific_volume: .854376917655659, density: 1.181326981474};
const properties = Object.keys(reference);
const state = (system, label = 'Entering air') => ({label, ...Object.fromEntries(properties.map(property =>
  [property, units.convert(reference[property], property, units.nativeUnit(property, 'SI'), units.nativeUnit(property, system))]))});
const context = system => ({snapshot: {units: system, atmosphereMode: 'pressure', atmosphereValue: system === 'SI' ? 101.325 : 14.6959487755,
  massFlow: system === 'SI' ? 2 : 2 * massFactor, chartOptions: {layers: ['rh', 'enthalpy'], show_logo: false}},
  result: {kind: 'state_sequence', units: {system}, dry_air_mass_flow: system === 'SI' ? 2 : 2 * massFactor, states: [state(system)]}, index: 0});
const values = {sensible_effectiveness: .75, latent_effectiveness: .65, exhaust_flow_ratio: .6,
  exhaust: {dry_bulb: 24, relative_humidity: 50}};

test('wheel actions normalize mixed units and preserve dry versus enthalpy contracts in SI and IP', () => {
  for (const system of ['SI', 'IP']) for (const kind of ['dry_wheel', 'enthalpy_wheel']) {
    const raw = {sensible_effectiveness: 75, latent_effectiveness: 65, exhaust_flow_ratio: .6, exhaust_dry_bulb: 297.15, exhaust_relative_humidity: .5};
    const before = JSON.stringify(raw);
    const normalized = normalizeValues(kind, raw, {sensible_effectiveness: '%', latent_effectiveness: '%', exhaust_dry_bulb: 'K', exhaust_relative_humidity: 'fraction'}, system);
    const request = buildRequest(kind, normalized, context(system)), step = request.steps[0];
    assert.equal(step.kind, 'wheel');
    assert.equal(step.wheel_type, kind === 'dry_wheel' ? 'dry' : 'enthalpy');
    near(step.sensible_effectiveness, .75);
    near(step.exhaust_flow_ratio, .6);
    near(step.exhaust.dry_bulb, system === 'SI' ? 24 : 75.2);
    near(step.exhaust.relative_humidity, 50);
    if (kind === 'enthalpy_wheel') near(step.latent_effectiveness, .65);
    else assert.ok(!Object.hasOwn(step, 'latent_effectiveness'));
    assert.equal(JSON.stringify(raw), before);
    assert.deepEqual(request.chart_options, context(system).snapshot.chartOptions);
  }
});

test('every independent exhaust property pair and every field unit normalizes into the active system', () => {
  for (const system of ['SI', 'IP']) for (let first = 0; first < properties.length; first++) for (let second = first + 1; second < properties.length; second++) {
    const pair = [properties[first], properties[second]];
    if (pair.includes('dew_point') && pair.includes('humidity_ratio')) continue;
    for (const firstUnit of units.options(pair[0])) for (const secondUnit of units.options(pair[1])) {
      const raw = {sensible_effectiveness: .75, latent_effectiveness: .65, exhaust_flow_ratio: 1};
      const selected = {};
      pair.forEach((property, index) => {
        const unit = index ? secondUnit : firstUnit, name = `exhaust_${property}`;
        raw[name] = units.convert(reference[property], property, units.nativeUnit(property, 'SI'), unit);
        selected[name] = unit;
      });
      const normalized = normalizeValues('enthalpy_wheel', raw, selected, system);
      const step = buildRequest('enthalpy_wheel', normalized, context(system)).steps[0];
      pair.forEach(property => near(step.exhaust[property], units.convert(reference[property], property, units.nativeUnit(property, 'SI'), units.nativeUnit(property, system))));
      assert.deepEqual(Object.keys(step.exhaust).filter(key => key !== 'label').sort(), pair.slice().sort());
    }
  }
});

test('wheel continuation starts from any selected standalone, mixing, or prior process air state', () => {
  for (const system of ['SI', 'IP']) for (const kind of ['state_sequence', 'mixing', 'simulated_process']) {
    const ctx = context(system);
    ctx.result.kind = kind;
    ctx.result.states = [state(system, 'Outside'), state(system, 'Return'), state(system, 'Mixed')];
    ctx.result.states[1].dry_bulb += system === 'SI' ? 2 : 3.6;
    ctx.result.mixing = {fraction_a: .3, fraction_b: .7};
    ctx.result.inputs = {initial: {wet_bulb: 18, enthalpy: 48}, steps: [{kind: 'sensible', target_dry_bulb: 25}, {kind: 'sensible', target_dry_bulb: 26}]};
    for (let index = 0; index < 3; index++) {
      if (kind === 'simulated_process' && index === 2) continue;
      ctx.index = index;
      const request = buildRequest('enthalpy_wheel', values, ctx);
      assert.equal(request.steps.length, 1);
      assert.deepEqual(request.initial, {label: ctx.result.states[index].label, dry_bulb: ctx.result.states[index].dry_bulb, humidity_ratio: ctx.result.states[index].humidity_ratio});
      near(request.dry_air_mass_flow, ctx.result.dry_air_mass_flow * (kind === 'mixing' && index < 2 ? index === 0 ? .3 : .7 : 1));
      const airflow = continuationAirflow(ctx);
      assert.equal(airflow.referenceIndex, 0);
      near(Number(airflow.value), request.dry_air_mass_flow / (system === 'IP' ? massFactor : 1) * reference.specific_volume * (system === 'IP' ? 2118.880003289315 : 1000));
    }
  }
});

test('appended wheel retains the original independent initial pair and prior wheel parameters without aliasing', () => {
  for (const system of ['SI', 'IP']) {
    const ctx = context(system);
    ctx.result.kind = 'simulated_process';
    ctx.result.states = [state(system, 'Supply entering'), state(system, 'First wheel leaving')];
    ctx.result.inputs = {initial: {label: 'Original pair', wet_bulb: state(system).wet_bulb, enthalpy: state(system).enthalpy},
      steps: [{kind: 'wheel', wheel_type: 'dry', exhaust: {dry_bulb: state(system).dry_bulb, relative_humidity: 50}, sensible_effectiveness: .5, exhaust_flow_ratio: 1}]};
    ctx.index = 1;
    const before = JSON.stringify(ctx.result.inputs);
    const request = buildRequest('enthalpy_wheel', values, ctx);
    assert.equal(request.steps.length, 2);
    assert.deepEqual(request.initial, ctx.result.inputs.initial);
    assert.deepEqual(request.steps[0], ctx.result.inputs.steps[0]);
    assert.equal(request.steps[1].wheel_type, 'enthalpy');
    assert.equal(request.dry_air_mass_flow, ctx.snapshot.massFlow);
    assert.equal(continuationAirflow(ctx), undefined);
    request.initial.enthalpy = 0;
    request.steps[0].exhaust.dry_bulb = 0;
    assert.equal(JSON.stringify(ctx.result.inputs), before);
  }
});

test('a new chain after purge uses remaining mass while appending preserves original inlet flow', () => {
  for (const system of ['SI','IP']) {
    const ctx=context(system),factor=system==='IP'?massFactor:1;
    ctx.result.kind='simulated_process';
    ctx.result.states=[state(system,'Inlet'),state(system,'Purged wheel outlet'),state(system,'Heated air')];
    ctx.result.state_dry_air_mass_flows=[2*factor,1.8*factor,1.8*factor];
    ctx.result.inputs={initial:{dry_bulb:state(system).dry_bulb,relative_humidity:50},steps:[
      {kind:'wheel',wheel_type:'enthalpy',purge_fraction:.1},
      {kind:'sensible',target_dry_bulb:state(system).dry_bulb+5}]};
    ctx.index=1;
    const request=buildRequest('enthalpy_wheel',values,ctx);
    near(request.dry_air_mass_flow,1.8*factor);
    near(Number(continuationAirflow(ctx).value),1.8*reference.specific_volume*(system==='IP'?2118.880003289315:1000));
    ctx.index=2;
    const append=buildRequest('enthalpy_wheel',values,ctx);
    near(append.dry_air_mass_flow,2*factor);
    assert.equal(append.steps[0].purge_fraction,.1);
    assert.equal(continuationAirflow(ctx),undefined);
  }
});

test('wheel creation enforces the process limit while allowing a new chain from an earlier state', () => {
  const ctx = context('SI');
  ctx.result.kind = 'simulated_process';
  ctx.result.states = Array.from({length: 12}, (_, index) => state('SI', `State ${index + 1}`));
  ctx.result.inputs = {initial: {dry_bulb: 24, relative_humidity: 50}, steps: Array.from({length: 11}, () => ({kind: 'sensible', target_dry_bulb: 24}))};
  ctx.index = 11;
  assert.throws(() => buildRequest('enthalpy_wheel', values, ctx), /already has 11 steps/);
  ctx.index = 10;
  assert.equal(buildRequest('enthalpy_wheel', values, ctx).steps.length, 1);
});

test('wheel actions reject missing, nonnumeric and out-of-range control values', () => {
  const ctx = context('SI');
  for (const field of ['sensible_effectiveness', 'latent_effectiveness', 'exhaust_flow_ratio']) {
    for (const bad of ['', ' ', null, undefined, true, {}, [], 'NaN', NaN, Infinity]) {
      assert.throws(() => buildRequest('enthalpy_wheel', {...values, [field]: bad}, ctx), /Enter a valid/);
    }
  }
  for (const field of ['sensible_effectiveness', 'latent_effectiveness']) {
    for (const bad of [-.1, 1.1]) assert.throws(() => buildRequest('enthalpy_wheel', {...values, [field]: bad}, ctx), /between 0 and 100/);
    for (const bound of [0, 1]) assert.equal(buildRequest('enthalpy_wheel', {...values, [field]: bound}, ctx).steps[0][field], bound);
  }
  for (const bad of [0, -1, .000000999999, 1000001]) assert.throws(() => buildRequest('enthalpy_wheel', {...values, exhaust_flow_ratio: bad}, ctx), /between 0.000001 and 1,000,000/);
  for (const bound of [.000001, 1000000]) assert.equal(buildRequest('enthalpy_wheel', {...values, exhaust_flow_ratio: bound}, ctx).steps[0].exhaust_flow_ratio, bound);
  for (const exhaust of [undefined, {}, {dry_bulb: 24}, {dry_bulb: 24, relative_humidity: 50, enthalpy: 48}, {dew_point: 13, humidity_ratio: .009}, {bogus: 24, relative_humidity: 50}]) {
    assert.throws(() => buildRequest('enthalpy_wheel', {...values, exhaust}, ctx), /two independent/);
  }
  for (const bad of ['', ' ', null, true, NaN, Infinity]) assert.throws(() => buildRequest('enthalpy_wheel', {...values, exhaust: {dry_bulb: bad, relative_humidity: 50}}, ctx), /Enter a valid return air/);
  assert.throws(() => convertField(24, 'exhaust_dry_bulb', 'kg/kg', '°C'), /compatible units/);
  assert.throws(() => convertField('oops', 'exhaust_dry_bulb', '°F', '°C'), /finite numeric/);
  assert.throws(() => convertField(50, 'exhaust_bogus', '%', 'fraction'), /supported process input/);
});

test('wheel requests preserve elevation and optional mass flow and reject stale or unavailable states', () => {
  const ctx = context('SI');
  ctx.snapshot.atmosphereMode = 'elevation'; ctx.snapshot.atmosphereValue = 1200;
  delete ctx.result.dry_air_mass_flow;
  const request = buildRequest('dry_wheel', values, ctx);
  assert.equal(request.elevation, 1200);
  assert.ok(!Object.hasOwn(request, 'pressure'));
  assert.ok(!Object.hasOwn(request, 'dry_air_mass_flow'));
  assert.equal(continuationAirflow(ctx).value, '');
  assert.throws(() => buildRequest('dry_wheel', values, {...ctx, index: 10}), /Calculate the current/);
  assert.throws(() => buildRequest('dry_wheel', values, {...ctx, result: {...ctx.result, units: {system: 'IP'}}}), /Calculate the current/);
});

test('total wheel actions accept one effectiveness and independent return airflow in every unit', () => {
  for (const system of ['SI', 'IP']) for (const flowUnit of units.options('exhaust_volume_flow')) {
    const raw = {total_effectiveness: 71.23456789, exhaust_volume_flow: units.convert(.8, 'exhaust_volume_flow', 'm³/s', flowUnit), exhaust_dry_bulb: 24, exhaust_relative_humidity: 50};
    const normalized = normalizeValues('enthalpy_wheel', raw, {total_effectiveness: '%', exhaust_volume_flow: flowUnit, exhaust_dry_bulb: '°C'}, system);
    const ctx = context(system), request = buildRequest('enthalpy_wheel', normalized, ctx), wheel = request.steps[0];
    near(wheel.total_effectiveness, .7123456789);
    near(wheel.exhaust_volume_flow, units.convert(.8, 'exhaust_volume_flow', 'm³/s', units.nativeUnit('exhaust_volume_flow', system)));
    assert.ok(!Object.hasOwn(wheel, 'sensible_effectiveness'));
    assert.ok(!Object.hasOwn(wheel, 'latent_effectiveness'));
    assert.ok(!Object.hasOwn(wheel, 'exhaust_flow_ratio'));
    assert.equal(request.dry_air_mass_flow, ctx.result.dry_air_mass_flow);
  }
});

test('wheel actions reject total/separate and flow-basis conflicts instead of ignoring fields', () => {
  const total = {total_effectiveness: .7, exhaust_volume_flow: .8, exhaust: values.exhaust};
  for (const field of ['sensible_effectiveness', 'latent_effectiveness']) {
    assert.throws(() => buildRequest('enthalpy_wheel', {...total, [field]: 0}, context('SI')), /not both/);
    assert.throws(() => normalizeValues('enthalpy_wheel', {...total, [field]: 0}, {}, 'SI'), /not both/);
  }
  assert.throws(() => buildRequest('dry_wheel', total, context('SI')), /enthalpy wheel/);
  assert.throws(() => normalizeValues('dry_wheel', total, {}, 'SI'), /enthalpy wheel/);
  assert.throws(() => buildRequest('enthalpy_wheel', {...total, exhaust_flow_ratio: 1}, context('SI')), /not both/);
  assert.throws(() => normalizeValues('enthalpy_wheel', {...total, exhaust_flow_ratio: 1}, {}, 'SI'), /not both/);
  for (const bad of ['', ' ', null, undefined, true, NaN, Infinity, -.1, 1.1]) {
    assert.throws(() => buildRequest('enthalpy_wheel', {...total, total_effectiveness: bad}, context('SI')));
  }
  for (const bad of ['', ' ', null, undefined, true, NaN, Infinity, 0, -.1]) {
    assert.throws(() => buildRequest('enthalpy_wheel', {...total, exhaust_volume_flow: bad}, context('SI')));
  }
});
