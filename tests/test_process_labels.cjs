const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {replaceStepKind} = require('../public/process-controls.js');
const plain = value => JSON.parse(JSON.stringify(value));

test('choosing mixing starts two independent inlets instead of copying a previous process chain', () => {
  const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  const handler = source.slice(source.indexOf('  function choosePreset('), source.indexOf('  function bindTabKeys('));
  for (const units of ['SI', 'IP']) {
    const elements = new Map(), calculations = [];
    const context = {
      window: {},
      activeRecipe: {endpoint: '/api/simulate'}, selectedIndex: 2,
      states: [{label: 'Outdoor air'}, {label: 'Coil leaving'}, {label: 'Supply air'}],
      extras: {mixingFlow: {valueA: '0', valueB: '0'}, airflow: {unit: 'CFM', value: '1000'}},
      checkpoint() {}, syncPresetTabs() {}, renderInputs() {},
      calculate(preset) {calculations.push(preset);},
      temp: value => units === 'IP' ? value * 9 / 5 + 32 : value,
      setInput(selector, value) {context.$(selector).value = value;},
      $(selector) {if (!elements.has(selector)) elements.set(selector, {}); return elements.get(selector);},
    };
    vm.createContext(context);vm.runInContext(handler, context);context.choosePreset('mixing');
    assert.deepEqual(plain(context.states).map(state => state.label), ['Stream A', 'Stream B']);
    assert.deepEqual(plain(context.states).map(state => state.firstValue), units === 'IP' ? [95, 75.2] : [35, 24]);
    assert.ok(context.states.every(state => state.property === 'relative_humidity' && state.value === 50));
    assert.equal(context.activeRecipe, null);
    assert.equal(context.selectedIndex, 0);
    assert.equal(elements.get('#mixing-fraction').value, 50);
    assert.ok(!Object.hasOwn(context.extras, 'mixingFlow'));
    assert.deepEqual(plain(context.extras.airflow), {unit: 'CFM', value: '1000', referenceIndex: 0});
    assert.deepEqual(calculations, ['mixing']);
  }
});

test('explicitly mixing selected air states preserves their names and air conditions', () => {
  const source = fs.readFileSync(require.resolve('../public/mixing-airflow.js'), 'utf8');
  const handler = source.slice(source.indexOf('  function open('), source.indexOf('  function setup('));
  const states = [{label: 'Lab return', dry_bulb: 24, humidity_ratio: .009}, {label: 'AHU-2 outdoor intake', dry_bulb: 35, humidity_ratio: .017}];
  const applied = [];
  const context = {
    flowConfig: () => ({unitA: 'L/s', valueA: '500', unitB: 'L/s', valueB: '500'}),
    api: {isFresh: () => true, getResult: () => ({states}), getSnapshot: () => ({units: 'SI', extras: {}}),
      getSelectedIndex: () => 0, applySnapshot: snapshot => applied.push(plain(snapshot))},
  };
  vm.createContext(context);vm.runInContext(handler, context);
  assert.equal(context.open({fromIndex: 1, toIndex: 0}), true);
  assert.deepEqual(applied[0].states.map(state => state.label), ['AHU-2 outdoor intake', 'Lab return']);
  assert.deepEqual(applied[0].states.map(state => [state.firstValue, state.value]), [[35, .017], [24, .009]]);
});

test('changing equipment clears its automatic outlet label and retains a project-specific name', () => {
  const cooling = {kind: 'cooling_coil', label: 'Cooling coil outlet', target_dry_bulb: 13, relative_humidity: 95};
  const replacement = replaceStepKind(cooling, 'humidification', 25, 'SI');
  assert.equal(replacement.kind, 'humidification');
  assert.equal(replacement.label, '');
  assert.ok(!Object.hasOwn(replacement, 'target_dry_bulb'));
  assert.equal(replaceStepKind({...cooling, label: 'AHU-2 supply'}, 'humidification', 25, 'SI').label, 'AHU-2 supply');
  assert.equal(cooling.label, 'Cooling coil outlet');
});
