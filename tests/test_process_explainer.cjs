const test = require('node:test');
const assert = require('node:assert/strict');
const {model, diagram, balance, card} = require('../public/process-explainer.js');

function state(label, dry_bulb, humidity_ratio, enthalpy, relative_humidity = 50) {
  return {label, dry_bulb, humidity_ratio, enthalpy, relative_humidity};
}
function mixing(fraction = .25, system = 'SI') {
  const a = state('Custom intake A', 35, .018, 81), b = state('Custom intake B', 20, .006, 35);
  const m = state('Mixed air', 24, fraction * a.humidity_ratio + (1 - fraction) * b.humidity_ratio,
    fraction * a.enthalpy + (1 - fraction) * b.enthalpy);
  const states = [a, b, m];
  if (system === 'IP') for (const item of states) {
    item.dry_bulb = item.dry_bulb * 9 / 5 + 32;
    item.enthalpy /= 2.326;
  }
  return {units: {system}, states, mixing: {fraction_a: fraction, fraction_b: 1 - fraction},
    dry_air_mass_flow: system === 'IP' ? 132.27735731092654 : 1};
}
function process(kind, inlet, outlet, options = {}) {
  return model({kind, step: options.step || {}, fresh: true, result: {
    units: {system: options.units || 'SI'}, states: [inlet, outlet],
    segments: [{total_load: options.load ?? -12, ...(options.wheel ? {wheel: options.wheel} : {})}],
  }});
}

test('mixing shows two independent inlets and one calculated outlet with three flow paths', () => {
  const result = mixing(), view = model({kind: 'mixing', result, fresh: true});
  assert.deepEqual(view.left.map(item => [item.role, item.stateIndex, item.direction]), [['Stream A', 0, 'Inlet'], ['Stream B', 1, 'Inlet']]);
  assert.deepEqual(view.right.map(item => [item.role, item.stateIndex, item.direction]), [['Mixed air', 2, 'Outlet']]);
  assert.equal(view.left[0].state, result.states[0]);
  assert.equal(view.left[1].state, result.states[1]);
  assert.equal(view.right[0].state, result.states[2]);
  assert.equal((diagram(view).match(/marker-end="url\(/g) || []).length, 3);
  const markup = balance(view);
  for (const text of ['25%', '75%', '20.25', '26.25', '46.5', '4.5', '9', 'kJ/kg', 'g/kg']) assert.ok(markup.includes(text), text);
});

test('zero-flow mixing endpoints keep exact zero and full contributions without NaN', () => {
  for (const fraction of [0, 1]) {
    const result = mixing(fraction), view = model({kind: 'mixing', result, fresh: true});
    assert.equal(view.fraction, fraction);
    assert.match(card(view.left[fraction === 0 ? 0 : 1], view), /0% of dry-air mass/);
    assert.match(card(view.left[fraction === 0 ? 1 : 0], view), /100% of dry-air mass/);
    const markup = balance(view);
    assert.match(markup, /width:0%/);assert.match(markup, /width:100%/);
    assert.ok(!/NaN|Infinity|undefined/.test(markup));
    assert.equal(view.outlet.enthalpy, view.left[fraction === 0 ? 1 : 0].state.enthalpy);
    assert.equal(view.outlet.humidity_ratio, view.left[fraction === 0 ? 1 : 0].state.humidity_ratio);
  }
});

test('stale calculations hide old states, user labels, mass shares and balance numbers', () => {
  const result = mixing(.137), view = model({kind: 'mixing', result, fresh: false, units: 'IP'});
  assert.equal(view.fresh, false);assert.equal(view.units, 'IP');
  assert.equal(view.states.length, 0);assert.equal(view.mass, undefined);
  assert.ok([...view.left, ...view.right].every(item => item.state == null));
  const markup = view.left.map(item => card(item, view)).join('') + balance(view);
  assert.ok(!markup.includes('Custom intake'));assert.ok(!markup.includes('13.7%'));
  assert.match(markup, /pending/);assert.match(markup, /lb\/min/);
  assert.ok(!/NaN|Infinity|undefined/.test(markup));
});

test('SI and IP station cards use native temperatures and enthalpy with converted humidity display', () => {
  for (const system of ['SI', 'IP']) {
    const view = model({kind: 'mixing', result: mixing(.25, system), fresh: true, units: system});
    const markup = card(view.left[0], view), equation = balance(view);
    if (system === 'SI') {
      assert.match(markup, /35<small>°C/);assert.match(markup, /18 <small>g\/kg/);assert.match(markup, /81 <small>kJ\/kg/);
      assert.match(equation, /1 kg\/s total dry air/);
    } else {
      assert.match(markup, /95<small>°F/);assert.match(markup, /126 <small>gr\/lb/);assert.match(markup, /34\.82 <small>Btu\/lb/);
      assert.match(equation, /132\.28 lb\/min total dry air/);
    }
  }
});

test('wheel topology keeps supply and return-to-exhaust separate and counterflowing', () => {
  const inlet = state('Outside', 35, .018, 81), outlet = state('Delivered supply', 28, .014, 64);
  const wheel = {exhaust_inlet: state('Office return', 24, .009, 47), exhaust_outlet: state('Discharge', 31, .013, 64)};
  const view = process('wheel', inlet, outlet, {step: {wheel_type: 'enthalpy'}, wheel});
  assert.deepEqual(view.left.map(item => [item.role, item.direction]), [['Supply inlet', 'Inlet'], ['Exhaust outlet', 'Outlet']]);
  assert.deepEqual(view.right.map(item => [item.role, item.direction]), [['Supply outlet', 'Outlet'], ['Return air inlet', 'Inlet']]);
  assert.equal(view.left[1].state, wheel.exhaust_outlet);assert.equal(view.right[1].state, wheel.exhaust_inlet);
  assert.equal(view.left[0].tone, view.right[0].tone);assert.equal(view.left[1].tone, view.right[1].tone);
  assert.notEqual(view.left[0].tone, view.left[1].tone);
  const horizontalArrows = [...diagram(view).matchAll(/<path d="M([\d.]+) ([\d.]+)H([\d.]+)"[^>]*marker-end=/g)]
    .map(([, start, y, end]) => ({start: Number(start), y: Number(y), end: Number(end)}));
  assert.equal(horizontalArrows.length, 4);
  const lanes = [...new Set(horizontalArrows.map(path => path.y))].sort((a, b) => a - b);
  assert.equal(lanes.length, 2);
  assert.ok(horizontalArrows.filter(path => path.y === lanes[0]).every(path => path.end > path.start));
  assert.ok(horizontalArrows.filter(path => path.y === lanes[1]).every(path => path.end < path.start));
});

test('custom stream names are escaped in rendered station HTML', () => {
  const result = mixing();result.states[0].label = '<img src=x onerror="alert(1)"> & Lab';
  const view = model({kind: 'mixing', result, fresh: true});
  const markup = card(view.left[0], view);
  assert.ok(markup.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; Lab'));
  assert.ok(!markup.includes('<img'));
});

test('sensible cooling removes heat without depicting moisture removal', () => {
  const view = process('sensible', state('Inlet', 28, .008, 49), state('Outlet', 22, .008, 43), {load: -6});
  assert.equal(view.heating, false);assert.equal(view.condensing, false);
  assert.match(view.title, /Remove heat/);
  const markup = balance(view);
  assert.match(markup, /-6/);assert.match(markup, /0 <small>g\/kg/);
  assert.ok(!diagram(view).includes('Condensate drain'));
});

test('condensate is identified only for a fresh cooling-coil result that removes water', () => {
  const inlet = state('Inlet', 30, .012, 61);
  const dry = process('cooling_coil', inlet, state('Outlet', 25, .012, 56));
  const wet = process('cooling_coil', inlet, state('Outlet', 15, .009, 38));
  assert.equal(dry.condensing, false);assert.equal(wet.condensing, true);
  assert.ok(!/Collect the condensate/.test(dry.title));
  const stale = model({kind: 'cooling_coil', fresh: false, result: {states: [inlet, wet.outlet], units: {system: 'SI'}}});
  assert.equal(stale.condensing, false);
});

test('hot gas reheat has recovered-heat context while preserving the sensible moisture balance', () => {
  const view = process('sensible', state('Cooling coil outlet', 13, .008, 33), state('Supply air', 22, .008, 42), {step: {heat_source: 'hot_gas_reheat'}, load: 9});
  assert.equal(view.sceneKind, 'hot_gas_reheat');assert.equal(view.heating, true);assert.equal(view.condensing, false);
  assert.match(view.title, /Recovered refrigerant heat/);assert.match(diagram(view), /Recovered heat/);
});

test('custom processes visualize the requested pair rather than always the first two states', () => {
  const states = [state('Point 1', 30, .01, 55), state('Point 2', 20, .01, 45), state('Point 3', 25, .01, 50)];
  const view = model({kind: 'custom', index: 1, fresh: true, result: {units: {system: 'SI'}, states, segments: [{total_load: -10}, {total_load: 5}]}});
  assert.equal(view.inlet, states[1]);assert.equal(view.outlet, states[2]);assert.equal(view.segment.total_load, 5);
  assert.deepEqual([view.left[0].stateIndex, view.right[0].stateIndex], [1, 2]);
  assert.match(diagram(view), />2<\/text>/);assert.match(diagram(view), />3<\/text>/);
});

test('zero-change processes do not claim heat removal, heat addition or evaporation', () => {
  const inlet = state('Entering air', 24, .008, 44);
  for (const kind of ['sensible','cooling_coil','evaporative','humidification']) {
    const view = process(kind, inlet, {...inlet,label:'Leaving air'}, {load:0});
    assert.equal(view.noChange,true);assert.equal(view.moistureAdding,false);assert.equal(view.condensing,false);
    assert.match(view.title,/remain unchanged/);
    assert.match(balance(view),/no temperature or moisture change/);
    const markup=diagram(view);
    assert.ok(!markup.includes('M280 26V70'));assert.ok(!markup.includes('M280 72V28'));assert.ok(!markup.includes('M280 27V70'));
  }
});

test('closed mixing branches have a no-flow label and no directional arrow', () => {
  const result=mixing();result.mixing.fraction_a=0;result.mixing.fraction_b=1;
  const view=model({kind:'mixing',result,fresh:true});
  assert.match(diagram(view),/STREAM A · NO FLOW/);
  assert.ok(!diagram(view).includes('marker-end="url(#air-head-a)"'));
});
