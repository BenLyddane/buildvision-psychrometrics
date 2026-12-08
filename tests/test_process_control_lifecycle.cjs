const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {buildPayload, defaultStep} = require('../public/process-controls.js');
const unitTools = require('../public/input-units.js');
const source = fs.readFileSync(require.resolve('../public/process-controls.js'), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const plain = value => JSON.parse(JSON.stringify(value));

// Run the production lifecycle against a minimal request/DOM boundary. This
// exercises asynchronous cancellation without a browser or another dependency.
function lifecycle() {
  const recipe = {units: 'SI', initial: {label: 'Supply', dry_bulb: 35, relative_humidity: 50}, steps: [defaultStep('wheel', 35, 'SI')]};
  let snapshot = {units: 'SI', mode: 'process', atmosphereMode: 'pressure', atmosphereValue: '101.325', massFlow: '1',
    chartOptions: {layers: ['rh'], show_logo: true}, activeRecipe: {endpoint: '/api/simulate', inputs: plain(recipe)}};
  const timers = new Map(), calls = [], requests = [], selections = [], errors = [];
  let nextTimer = 0, renders = 0, statuses = 0, invalid = false, invalidSource = false;
  const context = {
    window: {PsychroValidation:{report(error){errors.push(error);},reportInvalid(controls){errors.push({controls});}}},
    unitTools, buildPayload, copy: plain,
    draft: plain(recipe), source: null, dirty: true, busy: false, message: '', failed: false,
    lastContext: null, pendingRestore: null, unitChoices: [], operationRevision: 0, editRevision: 1, editingStep: 0, autoTimer: null,
    setTimeout(fn) {timers.set(++nextTimer, fn); return nextTimer;}, clearTimeout(id) {timers.delete(id);},
    render() {renders++;}, updateStatus() {statuses++;},
    allControls() {return [{checkValidity: () => !invalid}];},
    host: {querySelectorAll: () => []},
    document: {querySelectorAll: () => [{disabled:false,checkValidity:()=>!invalidSource}]},
    loadRecipe(value) {context.draft = plain(value); context.source = context.sourceKey(value); context.dirty = false;},
    api: {
      getSnapshot: () => plain(snapshot), getSelectedIndex: () => 1,
      selectState(index) {selections.push(index);},
      execute(endpoint, payload) {
        calls.push({endpoint, payload: plain(payload)});
        return new Promise((resolve, reject) => requests.push({
          resolve() {snapshot.activeRecipe.inputs = plain(payload); resolve({states: [{}, {}]});},
          fail(error) {reject(error);},
          cancel() {const error = new Error('Aborted'); error.name = 'AbortError'; reject(error);},
        }));
      },
    },
  };
  const functions = [
    section('  function active(snapshot)', '  function fieldUnit('),
    section('  function contextKey(snapshot)', '  function priorTemperature('),
    section('  function prepareRestore(', '  function reportError('),
    section('  function reportError(', '  function syncEfficiency('),
  ].join('\n');
  vm.createContext(context); vm.runInContext(functions, context);
  context.source = context.sourceKey(recipe); context.lastContext = context.contextKey(snapshot);
  return {context, calls, requests, selections, timers, errors,
    update(change) {change(snapshot); context.sync(plain(snapshot));},
    flush() {const queued = [...timers.values()]; timers.clear(); queued.forEach(fn => fn());},
    invalid(value = true) {invalid = value;}, invalidSource(value = true) {invalidSource = value;}, renderCount: () => renders, statusCount: () => statuses};
}

test('atmosphere and inlet edits during a request rerun the newest process draft', async () => {
  const h = lifecycle(), first = h.context.apply({automatic: true});
  assert.equal(h.context.busy, true);
  h.update(snapshot => {snapshot.atmosphereValue = '90'; snapshot.activeRecipe.inputs.initial.dry_bulb = 38;});
  assert.equal(h.context.draft.initial.dry_bulb, 38);
  assert.equal(h.context.busy, true);
  h.requests[0].cancel(); await first;
  assert.equal(h.context.busy, false);
  assert.equal(h.timers.size, 1);
  h.flush();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].payload.pressure, 90);
  assert.equal(h.calls[1].payload.initial.dry_bulb, 38);
  assert.equal(h.calls[1].payload.steps[0].sensible_effectiveness, .75);
  h.requests[1].resolve(); await new Promise(setImmediate);
  assert.equal(h.context.dirty, false);
  assert.equal(h.context.busy, false);
});

test('correcting airflow or pressure retries a failed dirty draft', () => {
  const h = lifecycle(); h.context.failed = true;
  h.update(snapshot => {snapshot.massFlow = '2'; snapshot.atmosphereMode = 'elevation'; snapshot.atmosphereValue = '1200';});
  assert.equal(h.context.failed, false);
  assert.equal(h.timers.size, 1);
  h.flush();
  assert.equal(h.calls[0].payload.dry_air_mass_flow, 2);
  assert.equal(h.calls[0].payload.elevation, 1200);
  assert.ok(!Object.hasOwn(h.calls[0].payload, 'pressure'));
  h.requests[0].resolve();
});

test('unit changes preserve wheel efficiency while updating a pending inlet state', async () => {
  const h = lifecycle(), first = h.context.apply({automatic: true});
  h.update(snapshot => {snapshot.units = 'IP'; snapshot.atmosphereValue = '14'; snapshot.massFlow = '200'; snapshot.activeRecipe.inputs = unitTools.convertRecipe(snapshot.activeRecipe.inputs, 'SI', 'IP');});
  assert.equal(h.context.draft.units, 'IP');
  assert.equal(h.context.draft.initial.dry_bulb, 95);
  assert.equal(h.context.draft.steps[0].sensible_effectiveness, .75);
  assert.equal(h.renderCount(), 1, 'Visible field units must follow the converted draft.');
  h.requests[0].cancel(); await first; h.flush();
  assert.equal(h.calls[1].payload.initial.dry_bulb, 95);
  assert.equal(h.calls[1].payload.units, 'IP'); h.requests[1].resolve();
});

test('switching presets cancels an old dirty draft instead of blocking the new preset', async () => {
  const h = lifecycle(), first = h.context.apply({automatic: true});
  h.update(snapshot => {snapshot.activeRecipe = null;});
  assert.equal(h.context.draft, null);
  assert.equal(h.context.busy, false);
  assert.equal(h.context.dirty, false);
  h.requests[0].cancel(); await first; h.flush();
  assert.equal(h.calls.length, 1);
  assert.equal(h.context.draft, null);
});

test('invalid externally mounted controls stop automatic requests', async () => {
  const h = lifecycle(); h.invalid();
  assert.equal(await h.context.apply({automatic: true}), null);
  assert.equal(h.calls.length, 0);
  assert.equal(h.context.failed, true);
});

test('blank or invalid main inlet fields cannot become a zero-valued auto calculation', async () => {
  const h = lifecycle(); h.invalidSource();
  assert.equal(await h.context.apply({automatic: true}), null);
  assert.equal(h.calls.length, 0);
  assert.equal(h.context.failed, true);
});

test('a failed process request reports structured fields once and stays editable',async()=>{
  const h=lifecycle(), pending=h.context.apply({automatic:true});
  const error=Object.assign(new Error('Check return air.'),{issues:[{path:['steps',0,'exhaust','dry_bulb'],message:'Check return air.'}]});
  h.requests[0].fail(error);await pending;
  assert.equal(h.errors.length,1);assert.equal(h.errors[0],error);
  assert.equal(h.context.busy,false);assert.equal(h.context.dirty,true);assert.equal(h.context.failed,true);
});

test('a superseded failure cannot mark fields after the inlet was corrected',async()=>{
  const h=lifecycle(), pending=h.context.apply({automatic:true});
  h.update(snapshot=>{snapshot.activeRecipe.inputs.initial.dry_bulb=36;});
  h.requests[0].fail(new Error('Old inlet error.'));await pending;
  assert.equal(h.errors.length,0);assert.equal(h.context.failed,false);assert.equal(h.timers.size,1);
  h.flush();h.requests[1].resolve();await new Promise(setImmediate);
  assert.equal(h.context.dirty,false);
});

test('wheel exhaust mounting is idempotent so refresh cannot detach focused controls', () => {
  let mutations = 0;
  const host = {querySelector: () => fieldset.parentNode === host ? fieldset : null, append(node) {node.parentNode = this; mutations++;}};
  const target = {nodeType: 1, isConnected: true, append(node) {node.parentNode = this; mutations++;}};
  const fieldset = {parentNode: host, dataset: {processExhaustStep: '0'}, before(node) {node.parentNode = this.parentNode; mutations++;}};
  const context = {host, draft: {steps: [{}]}, editingStep: 0, exhaustMount: null, mountedExhaust: null, exhaustPlaceholder: null,
    document: {createComment() {return {parentNode: null, replaceWith(node) {node.parentNode = this.parentNode; this.parentNode = null; mutations++;}};}}};
  vm.createContext(context); vm.runInContext(section('  function restoreExhaust()', '  function selectStep('), context);
  assert.equal(context.mountWheelExhaust(target, 0), true);
  const initial = mutations;
  for (let index = 0; index < 20; index++) assert.equal(context.mountWheelExhaust(target, index % 2 ? 0 : null), true);
  assert.equal(mutations, initial, 'Repeated layout refreshes must leave the active fieldset attached.');
  context.mountWheelExhaust(null); assert.equal(fieldset.parentNode, host);
});

test('restoring a pending process draft preserves unsubmitted fields and recalculates them', async () => {
  const h = lifecycle(), saved = plain(h.context.draft);
  saved.steps[0].sensible_effectiveness = .42;
  h.context.prepareRestore({processDraft: saved});
  saved.steps[0].sensible_effectiveness = .99;
  assert.equal(h.context.dirty, false);
  h.update(() => {});
  assert.equal(h.context.dirty, true);
  assert.equal(h.context.draft.steps[0].sensible_effectiveness, .42);
  h.flush();
  assert.equal(h.calls[0].payload.steps[0].sensible_effectiveness, .42);
  h.requests[0].resolve(); await new Promise(setImmediate);
  assert.equal(h.context.dirty, false);
});

test('blank pending fields survive restoration instead of reverting to the last solved process', async () => {
  const h = lifecycle(), saved = plain(h.context.draft);
  saved.steps[0].exhaust.dry_bulb = '';
  h.context.prepareRestore({processDraft: saved}); h.update(() => {}); h.flush();
  assert.equal(h.context.draft.steps[0].exhaust.dry_bulb, '');
  assert.equal(h.context.dirty, true);
  assert.equal(h.context.failed, true);
  assert.equal(h.calls.length, 0);
});

test('a restored draft supersedes an in-flight request and follows the restored units', async () => {
  const h = lifecycle(), first = h.context.apply({automatic: true});
  const saved = plain(h.context.draft); saved.steps[0].exhaust.dry_bulb = 22;
  h.context.prepareRestore({processDraft: saved});
  h.update(snapshot => {
    snapshot.units = 'IP'; snapshot.atmosphereValue = '14.7';
    snapshot.activeRecipe.inputs = unitTools.convertRecipe(snapshot.activeRecipe.inputs, 'SI', 'IP');
  });
  h.requests[0].cancel(); await first;
  assert.equal(h.context.draft.units, 'IP');
  assert.ok(Math.abs(h.context.draft.steps[0].exhaust.dry_bulb - 71.6) < 1e-9);
  h.flush(); assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].payload.units, 'IP');
  h.requests[1].resolve(); await new Promise(setImmediate);
  assert.equal(h.context.dirty, false);
});

test('reset clears a queued restoration so a new preset cannot inherit the previous draft', () => {
  const h = lifecycle(), saved = plain(h.context.draft);
  saved.steps[0].sensible_effectiveness = .42;
  h.context.prepareRestore({processDraft: saved}); h.context.prepareRestore(); h.update(() => {});
  assert.equal(h.context.dirty, false);
  assert.equal(h.context.draft.steps[0].sensible_effectiveness, .75);
  assert.equal(h.timers.size, 0);
});
