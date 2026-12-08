const test = require('node:test');
const assert = require('node:assert/strict');
const {massKgS, flowFromMass, balanceFlows, convertFlow, flowConfig, FLOW_UNITS, KG_S_TO_LB_MIN} = require('../public/mixing-airflow.js');
const close = (actual,expected,tolerance=1e-9) => assert.ok(Math.abs(actual-expected)<=tolerance,`${actual} != ${expected}`);

test('actual CFM converts by stream-specific dry-air specific volume',()=>{
  close(massKgS(1000,'CFM',{specific_volume:13},'IP'),(1000/13)/KG_S_TO_LB_MIN,1e-8);
  const warmer={specific_volume:15,enthalpy:40,humidity_ratio:.018};
  const cooler={specific_volume:13,enthalpy:20,humidity_ratio:.009};
  const mixed=balanceFlows(warmer,cooler,{valueA:1000,unitA:'CFM',valueB:1000,unitB:'CFM'},'IP');
  close(mixed.fractionA,13/28,1e-12);
  assert.ok(mixed.fractionA<.5,'equal CFM must not be treated as equal dry-air mass');
  close(mixed.enthalpy,40*(13/28)+20*(15/28));
  close(mixed.humidityRatio,.018*(13/28)+.009*(15/28));
});

test('equivalent stream properties produce the same physical mass flow in SI and IP',()=>{
  const stateSI={specific_volume:.85};
  const stateIP={specific_volume:.85*16.01846337396014};
  close(massKgS(500,'L/s',stateSI,'SI'),.5/.85);
  close(massKgS(.5,'m³/s',stateSI,'SI'),massKgS(1059.4400016446575,'CFM',stateIP,'IP'));
});

test('flow unit changes preserve physical quantity across volume and mass units',()=>{
  const state={specific_volume:.92};
  const mass=massKgS(1440,'CFM',state,'SI');
  for(const unit of FLOW_UNITS) {
    const displayed=flowFromMass(mass,unit,state,'SI');
    close(massKgS(displayed,unit,state,'SI'),mass);
  }
});

test('explicit dry-air mass input does not use moist-air density',()=>{
  close(massKgS(1,'kg/s',null,'SI'),1);
  close(massKgS(KG_S_TO_LB_MIN,'lb/min',null,'IP'),1);
  const a={specific_volume:1,enthalpy:80,humidity_ratio:.02};
  const b={specific_volume:.8,enthalpy:25,humidity_ratio:.006};
  const mixture=balanceFlows(a,b,{valueA:1,unitA:'kg/s',valueB:3,unitB:'kg/s'},'SI');
  close(mixture.fractionA,.25);close(mixture.enthalpy,38.75);close(mixture.humidityRatio,.0095);
});

test('blank, invalid and unsupported flows fail before calculation',()=>{
  for(const value of ['', ' ', null, undefined, [], true, -1, Infinity, NaN, 'abc']) assert.throws(()=>massKgS(value,'CFM',{specific_volume:.8},'SI'));
  assert.throws(()=>massKgS(10,'gallons/s',{specific_volume:.8},'SI'));
  assert.throws(()=>massKgS(10,'CFM',{specific_volume:0},'SI'));
  assert.throws(()=>balanceFlows({specific_volume:1},{specific_volume:1},{valueA:Number.MAX_VALUE,unitA:'kg/s',valueB:Number.MAX_VALUE,unitB:'kg/s'},'SI'));
});

test('a closed stream is allowed and the remaining stream determines the mixture',()=>{
  const a={specific_volume:.9,enthalpy:60,humidity_ratio:.015};
  const b={specific_volume:.8,enthalpy:30,humidity_ratio:.008};
  for(const [valueA,valueB,expected,fraction] of [[0,1,b,0],[1,0,a,1]]) {
    const result=balanceFlows(a,b,{valueA,unitA:'kg/s',valueB,unitB:'kg/s'},'SI');
    assert.equal(result.fractionA,fraction);
    assert.equal(result.enthalpy,expected.enthalpy);
    assert.equal(result.humidityRatio,expected.humidity_ratio);
  }
  assert.throws(()=>balanceFlows(a,b,{valueA:0,unitA:'CFM',valueB:0,unitB:'L/s'},'SI'),/At least one stream/);
  for(const unit of FLOW_UNITS) {assert.equal(massKgS(0,unit,null,'SI'),0);assert.equal(flowFromMass(0,unit,null,'SI'),0);}
});

test('same-dimension unit changes work without using a stale air state',()=>{
  close(convertFlow(1000,'CFM','L/s',null,'SI'),471.9474432);
  close(convertFlow(1699.01079552,'m³/h','CFM',null,'SI'),1000);
  close(convertFlow(3600,'kg/h','lb/min',null,'IP'),KG_S_TO_LB_MIN);
  assert.throws(()=>convertFlow(1000,'CFM','kg/s',null,'SI'),/Complete the stream conditions/);
  assert.throws(()=>convertFlow(1,'kg/s','CFM',null,'SI'),/Complete the stream conditions/);
  assert.equal(convertFlow('', 'kg/s','CFM',null,'SI'),'');
  assert.equal(convertFlow(0, 'kg/s','CFM',null,'SI'),0);
  const state={specific_volume:.85};
  close(convertFlow(500,'L/s','kg/s',state,'SI'),.5/.85);
});

test('saved airflow inputs stay identical when the global unit system changes',()=>{
  const config=flowConfig({units:'IP',extras:{}});
  assert.deepEqual(config,{unitA:'CFM',valueA:'1000',unitB:'CFM',valueB:'1000'});
  for(const system of ['SI','IP']) assert.deepEqual(flowConfig({units:system,extras:{mixingFlow:config}}),config);
  const edited={unitA:'kg/h',valueA:'0',unitB:'m³/h',valueB:'2400.123456789123'};
  assert.deepEqual(flowConfig({units:'IP',extras:{mixingFlow:edited}}),edited);
  assert.deepEqual(flowConfig({units:'SI',extras:{mixingFlow:edited}}),edited);
  const partial=flowConfig({units:'IP',extras:{mixingFlow:{unitA:'L/s'}}});
  close(Number(partial.valueA),471.9474432);
});

test('conversions reject overflow and keep precision through repeated unit changes',()=>{
  assert.throws(()=>flowFromMass(Number.MAX_VALUE,'lb/min',null,'SI'));
  assert.throws(()=>massKgS(1,'CFM',{specific_volume:Number.MIN_VALUE},'SI'));
  assert.throws(()=>flowFromMass(-1,'kg/s',null,'SI'));
  const start=1234.567891234567;
  let current=start;
  for(let i=0;i<100;i++) current=convertFlow(convertFlow(current,'CFM','m³/h',null,'SI'),'m³/h','CFM',null,'SI');
  close(current,start,1e-10);
});

test('inlet and atmosphere edits mark mixing contributions pending until a new result arrives', () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const source = fs.readFileSync(require.resolve('../public/mixing-airflow.js'), 'utf8');
  const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  const nodes = new Map();
  function node(selector) {
    if (!nodes.has(selector)) {
      const classes = new Set();
      nodes.set(selector, {textContent: '', hidden: false, value: '', dataset: {}, setCustomValidity() {},
        classList: {toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); }, contains: name => classes.has(name)}});
    }
    return nodes.get(selector);
  }
  const summary = node('summary'); summary.querySelector = node;
  const host = {querySelector: node, querySelectorAll: () => []};
  const snapshot = {mode: 'process', preset: 'mixing', units: 'SI', states: [{label: 'Outside'}, {label: 'Return'}], extras: {mixingFlow: {valueA: '500', valueB: '500', unitA: 'L/s', unitB: 'L/s'}}};
  const context = {host, summary, api: {isFresh: () => false}, flowConfig, createUI() {},
    isActive: value => value.mode === 'process' && value.preset === 'mixing',
    nonnegative(value) { if (Number(value) < 0) throw new Error('Invalid flow'); },
    window: {PsychroInputUnits: {setDisplayValue(input, value) { input.value = value; }}},
    document: {getElementById: node, querySelector: node, querySelectorAll: () => []}};
  vm.createContext(context);
  vm.runInContext(section('  function setStatus(', '  function scheduleRefresh(') + section('  function renderInputs(', '  function renderResult('), context);
  node('.mixing-flow-status').textContent = 'Mixed air calculated.';
  node('[data-mixing-mass="A"]').textContent = '0.5 kg/s dry air';
  context.renderInputs(snapshot);
  assert.equal(summary.classList.contains('is-pending'), true);
  assert.equal(node('.mixing-balance-status').hidden, false);
  assert.match(node('.mixing-balance-status').textContent, /Complete valid inputs/);
  assert.equal(node('[data-mixing-mass="A"]').textContent, 'Awaiting calculation');
  assert.equal(node('[data-mixing-mass="B"]').textContent, 'Awaiting calculation');
  assert.doesNotMatch(node('.mixing-flow-status').textContent, /calculated/);
  context.setPending(false);
  assert.equal(summary.classList.contains('is-pending'), false);
  assert.equal(node('.mixing-balance-status').hidden, true);
});
