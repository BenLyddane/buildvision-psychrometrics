const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const inputUnits = require('../public/input-units.js');
const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const plain = value => JSON.parse(JSON.stringify(value));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
function classList() {
  const values = new Set();
  return {add: (...names) => names.forEach(name => values.add(name)), remove: (...names) => names.forEach(name => values.delete(name)), contains: name => values.has(name)};
}

// Run the production async handlers with controllable network responses. This
// makes older responses resolve after newer edits without relying on timing.
function lifecycle() {
  const elements = new Map(), calls = [], errors = [], statuses = [], checkpoints = [], events = [];
  const $ = selector => {
    if (!elements.has(selector)) elements.set(selector, {value: '', classList: classList(), options: [{value: 'custom'}, {value: 'mixing'}, {value: 'heating'}]});
    return elements.get(selector);
  };
  const exports = [{dataset: {}}, {dataset: {export: 'process-svg'}}, {dataset: {export: 'process-png'}}];
  const $$ = selector => selector.includes('[data-export=') ? exports.slice(1) : selector.includes('.export-action') ? exports : [];
  $('#preset').value = 'custom';
  const context = {
    $, $$, AbortController, clearTimeout, clone: plain, inputUnits,
    document: {body: {classList: classList()}}, window: {},
    requestId: 0, locationRequestId: 0, calculationTimer: null, calculationController: null,
    unit: 'IP', appMode: 'point', activeTab: 'point', activeRecipe: null, selectedIndex: 0,
    conditionUnits: {}, resultUnits: {}, extras: {airflow: {value: '1000', unit: 'CFM'}}, selectedLocation: null,
    states: [{label: 'Air state', firstProperty: 'dry_bulb', firstValue: 75, property: 'relative_humidity', value: 50}],
    properties: [['dry_bulb'], ['relative_humidity'], ['humidity_ratio']],
    independentPair: (a, b) => a !== b,
    options: {layers: ['grid', 'rh'], show_logo: true},
    chartOptions: () => plain(context.options),
    checkpoint: label => checkpoints.push(label), emit: (...args) => events.push(args),
    status: (...args) => statuses.push(args), showError: error => {if (error) errors.push(error);},
    getSnapshot: () => ({units: context.unit, states: plain(context.states)}),
    syncModeUI() {}, updateLayers() {}, calculate() {}, renderInputs() {},
    displayValue: value => value,
    setInput(selector, value) {$(selector).value = String(value);},
    renderSource() {}, applyLocation() {context.locationApplied = true;}, escape: String,
    request(endpoint, payload, signal) {const pending = deferred();calls.push({endpoint, payload, signal, ...pending});return pending.promise;},
    renderResult(result) {context.lastResult = result;context.enableExports(result);},
  };
  context.lastResult = {inputs: {states: [{dry_bulb: 75, relative_humidity: 50}]}, chart_options: {layers: ['grid'], show_logo: true}};
  context.appAPI = {isFresh: () => Boolean(context.lastResult) && !context.document.body.classList.contains('results-stale')};
  vm.createContext(context);
  for (const [start, end] of [
    ['  function invalidateResults(', '  function markStale('],
    ['  function enableExports(', '  function renderStateProperties('],
    ['  async function exportResult(', '  function commonRequest('],
    ['  async function execute(', '  const appAPI='],
    ['  async function chooseLocation(', '  function renderSource('],
    ['  function applySnapshot(', '  function updateState('],
  ]) vm.runInContext(section(start, end), context);
  return {context, $, exports, calls, errors, statuses, checkpoints, events};
}

test('superseded process preparation cannot send a request using a newer operation signal', async () => {
  const h = lifecycle(), preparations = [];
  h.context.window.PsychroFlow = {prepareRequest(payload, endpoint, signal) {
    const pending = deferred();preparations.push({signal, ...pending});return pending.promise;
  }};
  const first = h.context.execute('/api/calculate', {states: []});
  const second = h.context.execute('/api/calculate', {states: []});
  assert.equal(preparations[0].signal.aborted, true);
  assert.equal(preparations[1].signal.aborted, false);
  preparations[0].resolve({states: []});
  assert.equal(await first, null);
  assert.equal(h.calls.length, 0, 'Canceled work must stop before posting a calculation');
  h.context.invalidateResults();
  preparations[1].resolve({states: []});
  assert.equal(await second, null);
});

test('a late failed operation cannot surface an error over newer workspace input', async () => {
  const h = lifecycle();
  const pending = h.context.execute('/api/calculate', {states: []});
  h.context.invalidateResults();
  h.calls[0].reject(new Error('Old network failure'));
  assert.equal(await pending, null);
  assert.deepEqual(h.errors, []);
  assert.equal(h.context.appAPI.isFresh(), false);
});

test('failed process creation restores the prior calculation and usable exports', async () => {
  for (const process_diagrams of [[], [{title: 'Coil'}]]) {
    const h = lifecycle();h.context.lastResult.process_diagrams = process_diagrams;
    const previous = plain(h.context.extras.airflow);
    const pending = h.context.execute('/api/calculate', {states: []}, {airflow: {value: '2000', unit: 'CFM'}});
    assert.ok(h.exports.every(button => button.disabled));
    h.calls[0].reject(new Error('Unable to calculate'));
    await assert.rejects(pending, /Unable to calculate/);
    assert.equal(h.context.appAPI.isFresh(), true);
    assert.equal(h.exports[0].disabled, false);
    assert.ok(h.exports.slice(1).every(button => button.disabled === !process_diagrams.length));
    assert.deepEqual(plain(h.context.extras.airflow), previous);
  }
});

test('export preparation rejects changes to inputs or chart options and keeps the current result', async () => {
  for (const edit of ['inputs', 'layers']) {
    const h = lifecycle(), original = h.context.lastResult;
    const pending = h.context.exportResult();
    if (edit === 'inputs') h.context.invalidateResults();
    else h.context.options.layers.push('wetbulb');
    h.calls[0].resolve({inputs: original.inputs, chart_options: {layers: ['grid', 'rh'], show_logo: true}});
    await assert.rejects(pending, /changed while preparing the export/);
    assert.equal(h.context.lastResult, original);
  }
});

test('an export with unchanged inputs updates its chart options normally', async () => {
  const h = lifecycle(), pending = h.context.exportResult();
  const result = {inputs: h.context.lastResult.inputs, chart_options: plain(h.context.options)};
  h.calls[0].resolve(result);
  assert.equal(await pending, result);
  assert.equal(h.context.lastResult, result);
});

test('a late location response cannot replace more recent air-state edits', async () => {
  const h = lifecycle(), response = deferred();
  h.context.fetch = () => response.promise;
  const pending = h.context.chooseLocation('station');
  h.context.states[0].firstValue = 88;
  h.context.invalidateResults();
  response.resolve({ok: true, json: async () => ({id: 'station', conditions: [{id: 'cooling-0.4', name: 'Cooling'}]})});
  await pending;
  assert.equal(h.context.selectedLocation, null);
  assert.equal(h.context.locationApplied, undefined);
  assert.equal(h.context.states[0].firstValue, 88);
});

test('a late location error cannot replace the newer calculation status', async () => {
  const h = lifecycle(), response = deferred();h.context.fetch = () => response.promise;
  const pending = h.context.chooseLocation('station');
  h.context.invalidateResults();
  response.reject(new Error('Old location failure'));
  await pending;
  assert.deepEqual(h.errors, []);
  assert.equal(h.statuses.some(([text]) => text === 'Check location'), false);
});

const snapshot = () => ({version: 1, units: 'SI', mode: 'point', preset: 'custom',
  states: [{label: 'Saved', firstProperty: 'dry_bulb', firstValue: 24, property: 'relative_humidity', value: 50}],
  atmosphereMode: 'elevation', atmosphereValue: '0', massFlow: '', mixingFraction: '50', chartOptions: {layers: ['grid'], show_logo: true}});

test('malformed snapshots fail before canceling or partially replacing the current calculation', () => {
  for (const corrupt of [
    value => {value.chartOptions.layers = {};},
    value => {value.states[0].firstValue = null;},
    value => {value.states[0] = null;},
    value => {value.extras = [];},
    value => {value.atmosphereValue = 'invalid';},
    value => {value.selectedIndex = .5;},
    value => {value.activeRecipe = {endpoint: '/api/simulate', inputs: {steps: [null]}};},
    value => {value.processDraft = {units: 'SI', initial: {}, steps: [null]};},
  ]) {
    const h = lifecycle(), saved = snapshot(), original = plain(h.context.states);corrupt(saved);
    assert.throws(() => h.context.applySnapshot(saved), /Cannot restore calculation/);
    assert.equal(h.context.unit, 'IP');
    assert.deepEqual(plain(h.context.states), original);
    assert.deepEqual(h.checkpoints, []);
    assert.equal(h.context.requestId, 0);
  }
});

test('unfinished numeric edits remain restorable as blank inputs', () => {
  const h = lifecycle(), saved = snapshot();saved.states[0].firstValue = '';
  h.context.applySnapshot(saved);
  assert.equal(h.context.states[0].firstValue, '');
  assert.equal(h.context.unit, 'SI');
});

test('a stored recipe or draft cannot be reinterpreted under different workspace units', () => {
  for (const key of ['activeRecipe', 'processDraft']) {
    const h = lifecycle(), saved = snapshot();
    saved.mode = 'process';
    const recipe = {units: 'IP', initial: {dry_bulb: 75, relative_humidity: 50}, steps: [{kind: 'sensible', target_dry_bulb: 78}]};
    saved[key] = key === 'processDraft' ? recipe : {endpoint: '/api/simulate', inputs: recipe};
    assert.throws(() => h.context.applySnapshot(saved), /mismatched units/);
    assert.equal(h.context.unit, 'IP');
    assert.equal(h.context.requestId, 0);
    assert.deepEqual(h.checkpoints, []);
  }
});

test('property switches use a fresh calculation and never substitute sample data or zero during edits', () => {
  for (const fresh of [false, true]) {
    const {context, $} = lifecycle();
    context.appMode = 'process';
    context.activeRecipe = {endpoint: '/api/simulate', inputs: {}};
    context.lastResult.units = {system: 'IP'};
    context.lastResult.states = [{dew_point: 52.721}];
    context.temperatureProperties = ['dry_bulb', 'wet_bulb', 'dew_point'];
    context.markStale = () => context.invalidateResults();
    context.document.querySelector = () => ({focus() {}});
    let change;
    $('#state-inputs').addEventListener = (name, listener) => { if (name === 'change') change = listener; };
    vm.runInContext(section('  function convertProperty(', '  function notify('), context);
    vm.runInContext(section('  function previousProperty(', '  async function request('), context);
    vm.runInContext(section("  $('#state-inputs').addEventListener('change'", "  $('#state-inputs').addEventListener('click'"), context);
    if (!fresh) context.invalidateResults();
    change({target: {dataset: {state: '0', field: 'property'}, value: 'dew_point'}});
    assert.equal(context.states[0].value, fresh ? 52.721 : '');
    assert.equal(context.activeRecipe.inputs.initial.dew_point, fresh ? 52.721 : '');
    context.states[0].value = '0';
    context.editedState(0);
    assert.equal(context.activeRecipe.inputs.initial.dew_point, 0);
  }
});

test('switching workspaces retains unfinished process edits across a unit change', () => {
  const h = lifecycle(), restores = [];
  const draft = {units: 'IP', initial: {dry_bulb: 75, relative_humidity: 50}, steps: [{kind: 'sensible', target_dry_bulb: ''}]};
  let dirty = true;
  h.context.window.PsychroProcessControls = {
    isDirty: () => dirty, getDraft: () => plain(draft),
    prepareRestore(snapshot) {restores.push(plain(snapshot));dirty = false;},
  };
  h.context.appMode = 'process';
  h.context.modeSnapshots = {point: null, process: null};
  h.context.temperatureProperties = ['dry_bulb', 'wet_bulb', 'dew_point'];
  h.context.syncPresetTabs = () => {};
  h.context.activeRecipe = {endpoint: '/api/simulate', inputs: {...plain(draft), steps: [{kind: 'sensible', target_dry_bulb: 90}]}};
  vm.runInContext(section('  function convertProperty(', '  function notify('), h.context);
  vm.runInContext(section('  function convertSnapshot(', '  function switchTab('), h.context);
  h.context.switchMode('point');
  h.context.unit = 'SI';
  h.context.switchMode('process');
  const restored = restores.at(-1).processDraft;
  assert.equal(restored.units, 'SI');
  assert.equal(restored.steps[0].target_dry_bulb, '');
  assert.ok(Math.abs(restored.initial.dry_bulb - (75 - 32) * 5 / 9) < 1e-12);
  assert.equal(h.context.activeRecipe.inputs.steps[0].target_dry_bulb, (90 - 32) * 5 / 9);
});
