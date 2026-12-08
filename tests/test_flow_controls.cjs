const test = require('node:test');
const assert = require('node:assert/strict');
const {defaultConfig, configFor, isVolume, firstWheelIndex, massKgS, flowFromMass, convertFlow, prepareFlowRequest, KG_S_TO_LB_MIN, M3_S_TO_CFM, M3_KG_TO_FT3_LB} = require('../public/flow-controls.js');
const close = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

test('new process defaults use round volume flow and solve the mass used for loads', async () => {
  for (const [units, value, unit] of [['IP', '2000', 'CFM'], ['SI', '1000', 'L/s']]) {
    const snapshot = {units, massFlow: units === 'IP' ? String(KG_S_TO_LB_MIN) : '1', extras: {airflow: defaultConfig(units)}};
    const config = configFor(snapshot);
    assert.deepEqual(config, {value, unit, referenceIndex: 0});
    const state = {specific_volume: units === 'IP' ? 14.381283343 : .897775924};
    const initial = {dry_bulb: units === 'IP' ? 95 : 35, relative_humidity: 50};
    const body = {units, initial, steps: [{kind: 'sensible', target_dry_bulb: units === 'IP' ? 100 : 40}], dry_air_mass_flow: Number(snapshot.massFlow)};
    const request = async (endpoint, payload) => {
      assert.equal(endpoint, '/api/calculate');
      assert.deepEqual(payload, {units, states: [initial]});
      return {units: {system: units}, states: [state]};
    };
    const prepared = await prepareFlowRequest(config, body, '/api/simulate', undefined, request);
    const expectedMass = units === 'IP' ? 2000 / state.specific_volume : 1 / state.specific_volume;
    close(prepared.dry_air_mass_flow, expectedMass);
    assert.notEqual(prepared.dry_air_mass_flow, body.dry_air_mass_flow);
    // The visible default is the physical flow supplied to the solver, not a rounded mass-flow conversion.
    close(flowFromMass(prepared.dry_air_mass_flow / (units === 'IP' ? KG_S_TO_LB_MIN : 1), unit, state, units), Number(value));
  }
});

test('saved and imported flow values override defaults without rounding or mutation', async () => {
  for (const units of ['IP', 'SI']) {
    const snapshot = {units, massFlow: '2.345678912345', extras: {airflow: {value: '1234.5678912345', unit: 'CFM', referenceIndex: 1}}};
    const original = JSON.stringify(snapshot);
    for (const preset of ['cooling', 'heating', 'custom']) assert.deepEqual(configFor({...snapshot, preset}), snapshot.extras.airflow);
    assert.equal(JSON.stringify(snapshot), original);
    for (const massFlow of ['2.345678912345', '']) {
      const imported = {units, massFlow, extras: {}};
      const config = configFor(imported);
      assert.deepEqual(config, {value: massFlow, unit: units === 'IP' ? 'lb/min' : 'kg/s', referenceIndex: 0});
      const prepared = await prepareFlowRequest(config, {units, states: []}, '/api/calculate', undefined, () => {throw new Error('Mass-flow imports need no preflight');});
      if (massFlow === '') assert.equal(prepared.dry_air_mass_flow, undefined);
      else close(prepared.dry_air_mass_flow, Number(massFlow));
    }
    assert.deepEqual(configFor({...snapshot, extras: {airflow: {value: '', unit: 'CFM', referenceIndex: 0}}}), {value: '', unit: 'CFM', referenceIndex: 0});
  }
});

test('reset defaults are fresh configurations and unit conversion retains exact physical flow', () => {
  const edited = defaultConfig('IP');edited.value = '2500';edited.referenceIndex = 2;
  assert.deepEqual(defaultConfig('IP'), {value: '2000', unit: 'CFM', referenceIndex: 0});
  const converted = convertFlow(defaultConfig('IP').value, 'CFM', 'L/s');
  assert.notEqual(converted, 1000);
  close(convertFlow(converted, 'L/s', 'CFM'), 2000);
  assert.throws(() => defaultConfig('unknown'), /SI or IP/);
});

test('CFM, L/s and mass units describe the same physical flow in SI and IP', () => {
  const si = {specific_volume: .85}, ip = {specific_volume: .85 * M3_KG_TO_FT3_LB};
  close(massKgS(500, 'L/s', si, 'SI'), .5 / .85);
  close(massKgS(.5 * M3_S_TO_CFM, 'CFM', ip, 'IP'), .5 / .85);
  for (const unit of ['CFM', 'L/s', 'm³/s', 'kg/s', 'lb/min']) close(massKgS(flowFromMass(1.25, unit, ip, 'IP'), unit, ip, 'IP'), 1.25);
  close(convertFlow(1, 'kg/s', 'lb/min'), KG_S_TO_LB_MIN);
  close(convertFlow(500, 'L/s', 'CFM'), .5 * M3_S_TO_CFM);
});

test('equal CFM at different states produces different dry-air mass flow', () => {
  close(massKgS(1000, 'CFM', {specific_volume: 13}, 'IP'), 1000 / 13 / KG_S_TO_LB_MIN);
  assert.ok(massKgS(1000, 'CFM', {specific_volume: 15}, 'IP') < massKgS(1000, 'CFM', {specific_volume: 13}, 'IP'));
});

test('mass entry and optional blank flow need no preflight and do not mutate requests', async () => {
  const body = {units: 'IP', dry_air_mass_flow: 20, states: [{dry_bulb: 75, relative_humidity: 50}]};
  const never = () => {throw new Error('Unexpected preflight');};
  const mass = await prepareFlowRequest({value: 1, unit: 'kg/s'}, body, '/api/calculate', undefined, never);
  close(mass.dry_air_mass_flow, KG_S_TO_LB_MIN);assert.equal(body.dry_air_mass_flow, 20);
  const empty = await prepareFlowRequest({value: '', unit: 'CFM'}, body, '/api/calculate', undefined, never);
  assert.equal(empty.dry_air_mass_flow, undefined);
  const mixed = await prepareFlowRequest({}, body, '/api/mix', undefined, never);
  assert.deepEqual(mixed, body);
});

test('state preflight uses current input, atmospheric basis and AbortSignal', async () => {
  const body = {units: 'SI', elevation: 1600, dry_air_mass_flow: 999, states: [{dry_bulb: 10, relative_humidity: 50}, {dry_bulb: 35, humidity_ratio: .01}]};
  const signal = new AbortController().signal;
  const request = async (endpoint, payload, actualSignal) => {
    assert.equal(endpoint, '/api/calculate');assert.equal(actualSignal, signal);
    assert.deepEqual(payload, {units: 'SI', elevation: 1600, states: [body.states[1]]});
    return {units: {system: 'SI'}, states: [{specific_volume: 1.1}]};
  };
  const output = await prepareFlowRequest({value: 550, unit: 'L/s', referenceIndex: 1}, body, '/api/calculate', signal, request);
  close(output.dry_air_mass_flow, .5);
});

test('leaving-state reference is solved from the current simulation without flow', async () => {
  const body = {units: 'IP', pressure: 14.696, dry_air_mass_flow: 30, initial: {dry_bulb: 95, relative_humidity: 50}, steps: [{kind: 'sensible', dry_bulb: 75}]};
  let calls = 0;
  const request = async (endpoint, payload) => {
    calls++;assert.equal(endpoint, '/api/simulate');assert.equal(payload.dry_air_mass_flow, undefined);
    assert.deepEqual(payload.steps, body.steps);
    return {units: {system: 'IP'}, states: [{specific_volume: 15}, {specific_volume: 13}]};
  };
  const output = await prepareFlowRequest({value: 1300, unit: 'CFM', referenceIndex: 1}, body, '/api/simulate', undefined, request);
  close(output.dry_air_mass_flow, 100);assert.equal(calls, 1);
});

test('entering-state simulation reference only preflights the initial state', async () => {
  const body = {units: 'SI', initial: {dry_bulb: 25, relative_humidity: 50}, steps: [{kind: 'sensible', dry_bulb: 15}]};
  const request = async (endpoint, payload) => {
    assert.equal(endpoint, '/api/calculate');assert.deepEqual(payload.states, [body.initial]);assert.equal(payload.steps, undefined);
    return {states: [{specific_volume: .8}]};
  };
  const output = await prepareFlowRequest({value: 400, unit: 'L/s', referenceIndex: 0}, body, '/api/simulate', undefined, request);
  close(output.dry_air_mass_flow, .5);
});

test('actual wheel exhaust requires supply flow and never preflights without it', async () => {
  const body = {units: 'SI', initial: {dry_bulb: 35, relative_humidity: 50},
    steps: [{kind: 'wheel', exhaust_volume_flow: .9}]};
  let calls = 0;
  const request = () => { calls++; throw new Error('Unexpected preflight'); };
  for (const value of ['', ' ', null, undefined]) {
    for (const unit of ['CFM', 'kg/s']) {
      await assert.rejects(prepareFlowRequest({value, unit}, body, '/api/simulate', undefined, request), /Enter supply airflow/);
    }
  }
  assert.equal(calls, 0);
  const mass = await prepareFlowRequest({value: 1.2, unit: 'kg/s', referenceIndex: 1}, body, '/api/simulate', undefined, request);
  close(mass.dry_air_mass_flow, 1.2);
  assert.deepEqual(mass.steps, body.steps);
  const ratioOnly = {...body, steps: [{kind: 'wheel', exhaust_flow_ratio: .8}]};
  assert.equal((await prepareFlowRequest({value: '', unit: 'CFM'}, ratioOnly, '/api/simulate', undefined, request)).dry_air_mass_flow, undefined);
});

test('a volume reference after an absolute-flow wheel is rejected before preflight', async () => {
  const body = {units: 'IP', initial: {dry_bulb: 95, relative_humidity: 50},
    steps: [{kind: 'sensible', target_dry_bulb: 90}, {kind: 'wheel', exhaust_volume_flow: 1800}, {kind: 'sensible', target_dry_bulb: 80}]};
  const request = () => { throw new Error('Unexpected preflight'); };
  for (const referenceIndex of [2, 3, 99]) {
    await assert.rejects(prepareFlowRequest({value: 2000, unit: 'CFM', referenceIndex}, body, '/api/simulate', undefined, request), /supply airflow reference/);
  }
});

test('upstream reference solves only the prefix before the first absolute-flow wheel', async () => {
  const body = {units: 'SI', elevation: 1500, dry_air_mass_flow: 99,
    initial: {dry_bulb: 30, relative_humidity: 45},
    steps: [{kind: 'sensible', target_dry_bulb: 25}, {kind: 'wheel', exhaust_volume_flow: .9}, {kind: 'sensible', target_dry_bulb: 20}]};
  const before = JSON.stringify(body), signal = new AbortController().signal;
  const request = async (endpoint, payload, actualSignal) => {
    assert.equal(endpoint, '/api/simulate');
    assert.equal(actualSignal, signal);
    assert.equal(payload.dry_air_mass_flow, undefined);
    assert.deepEqual(payload.steps, [body.steps[0]]);
    assert.deepEqual(payload.initial, body.initial);
    assert.equal(payload.elevation, 1500);
    return {units: {system: 'SI'}, states: [{specific_volume: 1.05}, {specific_volume: 1}]};
  };
  const prepared = await prepareFlowRequest({value: 1000, unit: 'L/s', referenceIndex: 1}, body, '/api/simulate', signal, request);
  close(prepared.dry_air_mass_flow, 1);
  assert.deepEqual(prepared.steps, body.steps);
  assert.equal(JSON.stringify(body), before);
});

test('a wheel at the inlet uses only its entering state for the supply volume reference', async () => {
  const body = {units: 'IP', pressure: 14.696, initial: {dry_bulb: 95, relative_humidity: 50},
    steps: [{kind: 'wheel', exhaust_volume_flow: 1800}]};
  const request = async (endpoint, payload) => {
    assert.equal(endpoint, '/api/calculate');
    assert.deepEqual(payload, {units: 'IP', pressure: 14.696, states: [body.initial]});
    return {units: {system: 'IP'}, states: [{specific_volume: 15}]};
  };
  const prepared = await prepareFlowRequest({value: 2000, unit: 'CFM', referenceIndex: 0}, body, '/api/simulate', undefined, request);
  close(prepared.dry_air_mass_flow, 2000 / 15);
  assert.equal(prepared.steps[0].exhaust_volume_flow, 1800);
});

test('reference limits distinguish first wheel inlet from first absolute-flow wheel', () => {
  const steps = [{kind: 'sensible'}, {kind: 'wheel', exhaust_flow_ratio: .8}, {kind: 'wheel', exhaust_volume_flow: .9}];
  assert.equal(firstWheelIndex(steps), 1);
  assert.equal(firstWheelIndex(steps, {absoluteOnly: true}), 2);
  assert.equal(firstWheelIndex([{kind: 'sensible'}]), -1);
  assert.equal(firstWheelIndex(undefined), -1);
  const units = require('../public/input-units.js');
  for (const unit of units.options('exhaust_volume_flow')) {
    assert.equal(isVolume(unit), true);
    close(convertFlow(1234.567891, 'CFM', unit), units.convert(1234.567891, 'exhaust_volume_flow', 'CFM', unit));
  }
});

test('invalid numbers, units, physical properties and excess flow are rejected', async () => {
  for (const value of [0, -1, NaN, Infinity, 'invalid']) await assert.rejects(prepareFlowRequest({value, unit: 'CFM'}, {units: 'SI'}, '/api/calculate'));
  assert.throws(() => massKgS(10, 'unsupported', {specific_volume: .8}, 'SI'));
  assert.throws(() => massKgS(10, 'CFM', {specific_volume: 0}, 'SI'));
  await assert.rejects(prepareFlowRequest({value: 1e7, unit: 'kg/s'}, {units: 'SI'}, '/api/calculate'), /limit/);
});

test('the same physical mass-flow limit applies to SI and IP requests', async () => {
  const never = () => {throw new Error('Unexpected preflight');};
  for (const units of ['SI', 'IP']) {
    for (const [unit, factor] of [['kg/s', 1], ['lb/min', KG_S_TO_LB_MIN]]) {
      const output = await prepareFlowRequest({value: 1_000_000 * factor, unit}, {units}, '/api/calculate', undefined, never);
      close(output.dry_air_mass_flow / (units === 'IP' ? KG_S_TO_LB_MIN : 1), 1_000_000, 1e-8);
      await assert.rejects(prepareFlowRequest({value: 1_000_001 * factor, unit}, {units}, '/api/calculate', undefined, never), /limit/);
    }
  }
});

test('flow conversions keep precision and same-dimension changes need no state', () => {
  const original = 1234.567891234567;
  let value = original;
  for (let i = 0; i < 100; i++) value = convertFlow(convertFlow(value, 'CFM', 'L/s'), 'L/s', 'CFM');
  close(value, original, 1e-10);
  close(convertFlow(KG_S_TO_LB_MIN, 'lb/min', 'kg/s'), 1);
  assert.throws(() => convertFlow(1, 'kg/s', 'CFM'));
  assert.throws(() => convertFlow(1000, 'CFM', 'kg/s'));
  close(massKgS(1e-10, 'kg/s'), 1e-10, 1e-20);
});

test('invalid numeric types and overflowing conversions cannot become physical flow', () => {
  for (const value of [null, undefined, true, [], {}]) assert.throws(() => massKgS(value, 'kg/s'));
  assert.equal(typeof flowFromMass('1', 'kg/s'), 'number');
  assert.throws(() => flowFromMass(Number.MAX_VALUE, 'lb/min'));
  assert.throws(() => massKgS(1, 'CFM', {specific_volume: Number.MIN_VALUE}, 'SI'));
  assert.throws(() => massKgS(Number.MIN_VALUE, 'lb/min'));
  assert.throws(() => convertFlow(Number.MAX_VALUE, 'm³/s', 'CFM'));
});

test('purge requires upstream supply airflow even when exhaust uses a ratio', async () => {
  const {prepareFlowRequest,firstWheelIndex}=require('../public/flow-controls.js');
  for(const purge of [{purge_fraction:.05},{purge_volume_flow:.1}]) {
    const body={units:'SI',initial:{dry_bulb:35,relative_humidity:40},steps:[{kind:'wheel',exhaust_flow_ratio:1,...purge}]};
    assert.equal(firstWheelIndex(body.steps,{absoluteOnly:true}),0);
    let calls=0;const request=async()=>{calls++;};
    await assert.rejects(prepareFlowRequest({value:'',unit:'CFM',referenceIndex:0},body,'/api/simulate',null,request),/Enter supply airflow/);
    await assert.rejects(prepareFlowRequest({value:'1000',unit:'CFM',referenceIndex:1},body,'/api/simulate',null,request),/before the wheel/);
    assert.equal(calls,0);
  }
});

test('airflow preflight maps a selected custom state error back to its original index', async () => {
  const body = {units: 'SI', states: [{dry_bulb: 24, relative_humidity: 50}, {dry_bulb: 29, humidity_ratio: .009}, {dry_bulb: 10, wet_bulb: 20}]};
  const error = Object.assign(new Error('Wet bulb cannot exceed dry bulb.'), {issues: [
    {path: ['states', 0, 'dry_bulb'], message: 'Wet bulb cannot exceed dry bulb.'},
    {path: ['states', 0, 'wet_bulb'], message: 'Wet bulb cannot exceed dry bulb.'},
    {path: ['pressure'], message: 'Check pressure.'},
  ]});
  const request = async () => {throw error;};
  await assert.rejects(prepareFlowRequest({value: 1000, unit: 'L/s', referenceIndex: 2}, body, '/api/calculate', undefined, request), caught => {
    assert.equal(caught, error);
    assert.deepEqual(caught.issues.map(issue => issue.path), [['states', 2, 'dry_bulb'], ['states', 2, 'wet_bulb'], ['pressure']]);
    return true;
  });
});

test('initial-state flow preflight maps errors to entering air rather than a custom state', async () => {
  const body = {units: 'SI', initial: {dry_bulb: 10, wet_bulb: 20}, steps: [{kind: 'sensible', target_dry_bulb: 29}]};
  const error = Object.assign(new Error('Check entering air.'), {issues: [
    {path: ['states', 0, 'wet_bulb'], message: 'Check entering air.'},
    {path: ['elevation'], message: 'Check elevation.'},
  ]});
  const request = async () => {throw error;};
  await assert.rejects(prepareFlowRequest({value: 1000, unit: 'L/s', referenceIndex: 0}, body, '/api/simulate', undefined, request), caught => {
    assert.equal(caught, error);
    assert.deepEqual(caught.issues.map(issue => issue.path), [['initial', 'wet_bulb'], ['elevation']]);
    return true;
  });
});

test('a downstream airflow reference preserves process step paths and cancellation', async () => {
  const body = {units: 'SI', initial: {dry_bulb: 24, relative_humidity: 50}, steps: [{kind: 'cooling_coil', target_dry_bulb: 20, relative_humidity: 95}]};
  const error = Object.assign(new Error('The coil cannot add moisture.'), {issues: [{path: ['steps', 0, 'relative_humidity'], message: 'The coil cannot add moisture.'}]});
  await assert.rejects(prepareFlowRequest({value: 1000, unit: 'L/s', referenceIndex: 1}, body, '/api/simulate', undefined, async () => {throw error;}), caught => {
    assert.deepEqual(caught.issues, [{path: ['steps', 0, 'relative_humidity'], message: 'The coil cannot add moisture.'}]);
    return true;
  });
  const abort = Object.assign(new Error('Aborted'), {name: 'AbortError'});
  await assert.rejects(prepareFlowRequest({value: 1000, unit: 'L/s', referenceIndex: 0}, body, '/api/simulate', undefined, async () => {throw abort;}), caught => caught === abort);
});
