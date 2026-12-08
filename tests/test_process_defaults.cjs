const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const inputUnits = require('../public/input-units.js');
const flow = require('../public/flow-controls.js');
const {defaults} = require('../public/process-workspace.js');
const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
const workspaceSource = fs.readFileSync(require.resolve('../public/process-workspace.js'), 'utf8');
const section = (text, start, end) => text.slice(text.indexOf(start), text.indexOf(end));
const plain = value => JSON.parse(JSON.stringify(value));
const presets = ['cooling', 'heating', 'dehumidification', 'evaporative', 'humidification', 'dry_wheel', 'enthalpy_wheel', 'mixing', 'custom'];

// Exercise the production selection and reset handlers against their DOM boundary.
function lifecycle(unit = 'SI', preset = 'heating') {
  const elements = new Map(), requests = [], checkpoints = [];
  const $ = selector => {
    if (!elements.has(selector)) elements.set(selector, {value: '', hidden: false, open: true});
    return elements.get(selector);
  };
  $('#preset').value = preset;
  $('#pressure-mode').value = 'pressure';
  $('#atmosphere-value').value = '90';
  const context = {
    $, unit, inputUnits, clone: plain, selectedIndex: 3, appMode: 'process', activeTab: 'process',
    extras: {airflow: {value: '4100', unit: 'CFM', referenceIndex: 3}, processFieldUnits: [{target_dry_bulb: 'K'}], mixingFlow: {valueA: 'invalid'}},
    activeRecipe: {endpoint: '/api/simulate', inputs: {steps: [{}]}},
    states: [{label: 'Edited', firstProperty: 'dry_bulb', firstValue: '', property: 'relative_humidity', value: 120, firstUnit: 'K', secondUnit: 'fraction'}],
    conditionUnits: {pressure: 'Pa'}, resultUnits: {enthalpy: 'J/kg'}, selectedLocation: {id: 'location'}, locationRequestId: 0,
    requestId: 0, calculationController: null, AbortController,
    window: {PsychroFlow: {defaultConfig: flow.defaultConfig}, PsychroProcessControls: {prepareRestore() {context.restores++;}}}, restores: 0,
    document: {body: {classList: {remove() {}}}},
    temp: value => unit === 'IP' ? value * 9 / 5 + 32 : value,
    setInput(selector, value) {$(selector).value = String(value);},
    displayValue: value => value,
    checkpoint(label) {checkpoints.push(label);},
    renderInputs() {}, syncPresetTabs() {}, atmosphereUnits() {}, syncModeUI() {}, renderResult() {}, status() {}, showError() {}, emit() {},
    invalidateResults() {context.requestId++;},
    appAPI: {isFresh: () => true}, getSnapshot: () => ({}),
    calculate(preset) {requests.push(preset ?? null);},
    properties: [['dry_bulb'], ['relative_humidity'], ['humidity_ratio']],
    async request(endpoint, inputs) {
      return {kind: 'process', units: {system: unit}, inputs, dry_air_mass_flow: 1,
        states: [{label: 'Entering', dry_bulb: 24, humidity_ratio: .009}, {label: 'Leaving', dry_bulb: 29, humidity_ratio: .009}]};
    },
  };
  vm.createContext(context);
  vm.runInContext(section(source, '  function choosePreset(', '  function bindTabKeys('), context);
  vm.runInContext(section(source, '  async function execute(', '  const appAPI='), context);
  return {context, $, requests, checkpoints};
}

test('Reset restores each selected process and clears unrelated input and location settings', () => {
  for (const unit of ['SI', 'IP']) for (const preset of presets) {
    const h = lifecycle(unit, preset);
    h.context.resetCalculation();
    assert.equal(h.$('#preset').value, preset);
    assert.deepEqual(h.requests, [preset === 'custom' ? null : preset]);
    assert.deepEqual(plain(h.context.extras.airflow), flow.defaultConfig(unit));
    assert.equal(h.context.extras.processFieldUnits, undefined);
    assert.equal(h.context.extras.mixingFlow, undefined);
    assert.deepEqual(plain(h.context.conditionUnits), {});
    assert.deepEqual(plain(h.context.resultUnits), {});
    assert.equal(h.context.selectedLocation, null);
    assert.equal(h.$('#location-selection').hidden, true);
    assert.equal(h.$('#location-source').textContent, '');
    assert.equal(h.$('#pressure-mode').value, 'elevation');
    assert.equal(h.$('#atmosphere-value').value, '0');
    assert.equal(h.context.selectedIndex, 0);
    assert.equal(h.context.activeRecipe, null);
    assert.deepEqual(h.checkpoints, ['Reset calculation']);
  }
});

test('selecting a process resets its reference and units while retaining shared flow and atmosphere', () => {
  const h = lifecycle();
  h.context.choosePreset('enthalpy_wheel');
  assert.deepEqual(plain(h.context.extras.airflow), {value: '4100', unit: 'CFM', referenceIndex: 0});
  assert.equal(h.context.extras.processFieldUnits, undefined);
  assert.equal(h.context.extras.mixingFlow, undefined);
  assert.equal(h.context.states[0].firstUnit, undefined);
  assert.equal(h.context.states[0].secondUnit, undefined);
  assert.equal(h.$('#pressure-mode').value, 'pressure');
  assert.equal(h.$('#atmosphere-value').value, '90');
  assert.ok(h.context.restores > 0, 'Preset selection must cancel pending process edits.');
});

test('Custom starts with two valid air states independent of the previous process', () => {
  for (const unit of ['SI', 'IP']) {
    const h = lifecycle(unit);
    h.context.choosePreset('custom');
    assert.equal(h.context.states.length, 2);
    assert.deepEqual(plain(h.context.states.map(state => state.firstValue)), unit === 'IP' ? [75.2, 84.2] : [24, 29]);
    assert.ok(h.context.states.every(state => state.property === 'humidity_ratio' && state.value === .009));
    assert.equal(h.context.activeRecipe, null);
    assert.deepEqual(h.requests, [null]);
  }
});

test('Mixing starts with two independent default inlet streams and balanced flow settings', () => {
  const h = lifecycle('IP');
  h.context.choosePreset('mixing');
  assert.deepEqual(plain(h.context.states.map(state => [state.firstValue, state.value])), [[95, 50], [75.2, 50]]);
  assert.equal(h.$('#mixing-fraction').value, '50');
  assert.equal(h.$('#mixing-controls').hidden, false);
  assert.equal(h.$('#mixing-fraction').disabled, false);
});

test('Reset in Point preserves Point mode and its own default state', () => {
  const h = lifecycle('IP');
  h.context.appMode = 'point';h.context.resetCalculation();
  assert.equal(h.context.appMode, 'point');
  assert.equal(h.context.states.length, 1);
  assert.equal(h.context.states[0].firstValue, 75);
  assert.equal(h.context.states[0].property, 'relative_humidity');
  assert.equal(h.context.states[0].value, 50);
  assert.deepEqual(h.requests, [null]);
});

test('editing a preset retains its Reset target while newly created processes become Custom', async () => {
  for (const preservePreset of [true, false]) {
    const h = lifecycle('SI', 'heating');
    await h.context.execute('/api/simulate', {initial: {dry_bulb: 24, humidity_ratio: .009}, steps: [{kind: 'sensible', target_dry_bulb: 29}], elevation: 0}, {preservePreset});
    assert.equal(h.$('#preset').value, preservePreset ? 'heating' : 'custom');
    h.context.resetCalculation();
    assert.deepEqual(h.requests, [preservePreset ? 'heating' : null]);
  }
});

test('queued preset property defaults cannot change another selected process', () => {
  const tasks = [], changes = [], result = {states: [{wet_bulb: 26}]};
  let snapshot = {preset: 'cooling', states: [{firstProperty: 'dry_bulb', property: 'relative_humidity'}]};
  const context = {defaults, pendingDefault: 'cooling', queueMicrotask: fn => tasks.push(fn),
    api: {isFresh: () => true, getActiveTab: () => 'process', getResult: () => result, getSnapshot: () => snapshot, updateState(...args) {changes.push(args);}}};
  vm.createContext(context);
  vm.runInContext(section(workspaceSource, '    function applyDefault(', '    function refresh()'), context);
  context.applyDefault(snapshot, result);
  assert.equal(tasks.length, 1);
  snapshot = {...snapshot, preset: 'custom'};
  tasks[0]();
  assert.deepEqual(changes, []);
  context.pendingDefault = 'cooling';context.applyDefault(snapshot, result);
  assert.equal(context.pendingDefault, null);
  assert.equal(tasks.length, 1);
});
