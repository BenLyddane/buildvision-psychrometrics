const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function copyWorkspace({clipboard = true} = {}) {
  const handlers = new Map(), windowHandlers = new Map(), notices = [], copies = [];
  const result = {units: {system: 'IP'}, pressure: 14.6959487755, states: [{
    label: '=test\tstate', dry_bulb: 75, wet_bulb: 60, dew_point: 40,
    relative_humidity: 35, humidity_ratio: 1e-7, enthalpy: 30,
    specific_volume: 13.5678912345, density: .074123456789,
  }]};
  const make = () => ({
    children: [], dataset: {}, isConnected: true, attributes: new Map(),
    append(child) { this.children.push(child); },
    setAttribute(name, value) { this.attributes.set(name, value); },
    addEventListener(name, handler) { this.handlers ||= new Map(); this.handlers.set(name, handler); },
    focus() { document.activeElement = this; }, select() {},
    remove() { this.isConnected = false; },
    querySelector(selector) { return this.controls?.[selector] || null; },
    querySelectorAll() { return this.controls ? Object.values(this.controls) : []; },
  });
  const source = make();source.dataset.copyResult = 'state';source.closest = () => source;
  const workspace = make();
  workspace.addEventListener = (name, handler) => handlers.set(name, handler);
  const document = {
    activeElement: source,
    querySelector: () => workspace,
    getElementById: () => null,
    addEventListener() {},
    createElement() {
      const element = make();
      element.controls = {button: make(), textarea: make()};
      return element;
    },
  };
  const window = {
    PsychroApp: {getResult: () => result, getSelectedIndex: () => 0, isFresh: () => true,
      on() {}, notify: message => notices.push(message)},
    addEventListener(name, handler, capture) { windowHandlers.set(name, {handler, capture}); },
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/copy-results.js'), 'utf8'), {
    window, document, navigator: clipboard ? {clipboard: {writeText: async text => copies.push(text)}} : {},
  });
  return {result, copies, source, document, workspace, notices,
    async copy() {
      handlers.get('click')({target: source, preventDefault() {}, stopPropagation() {}});
      await new Promise(resolve => setImmediate(resolve));
    },
    key(key, shiftKey = false) {
      let stopped = false, prevented = false;
      const listener = windowHandlers.get('keydown');
      listener?.handler({key, shiftKey, target: document.activeElement,
        preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; }});
      return {stopped, prevented, capture: listener?.capture};
    },
  };
}

test('copying a whole state retains small nonzero quantities and numerical precision', async () => {
  const h = copyWorkspace();await h.copy();
  const rows = new Map(h.copies[0].split('\n').map(row => {
    const [name, value, unit] = row.split('\t');return [name, {value, unit}];
  }));
  assert.equal(Number(rows.get('Humidity ratio').value), .0007);
  assert.equal(rows.get('Humidity ratio').unit, 'grains/lb dry air');
  assert.equal(Number(rows.get('Moist-air density').value), h.result.states[0].density);
  assert.equal(Number(rows.get('Specific volume').value), h.result.states[0].specific_volume);
  assert.equal(rows.get('Air state').value, "'=test state");
});

test('manual copy handles Tab and Escape before fullscreen handlers and restores focus', async () => {
  const h = copyWorkspace({clipboard: false});await h.copy();
  const dialog = h.workspace.children[0], {button, textarea} = dialog.controls;
  assert.equal(h.document.activeElement, textarea);
  assert.deepEqual(h.key('Tab'), {stopped: true, prevented: true, capture: true});
  assert.equal(h.document.activeElement, button);
  h.key('Tab', true);
  assert.equal(h.document.activeElement, textarea);
  assert.deepEqual(h.key('Escape'), {stopped: true, prevented: true, capture: true});
  assert.equal(dialog.isConnected, false);
  assert.equal(h.document.activeElement, h.source);
  assert.equal(h.key('Escape').stopped, false);
});

test('copy state follows the selected wheel exhaust point in the chart inspector', async () => {
  const h = copyWorkspace();
  const exhaust = {...h.result.states[0], label: 'Exhaust outlet', dry_bulb: 92.123456789, humidity_ratio: .0145678912345};
  h.result.chart_states = [...h.result.states, {...exhaust, label: 'Return inlet'}, exhaust];
  h.workspace.querySelector = selector => selector === '.chart-state-inspector' ? {dataset: {chartStateIndex: '2'}} : null;
  await h.copy();
  assert.match(h.copies[0], /Air state\tExhaust outlet/);
  assert.match(h.copies[0], /Dry bulb\t92\.123456789\t°F/);
  assert.match(h.copies[0], /Humidity ratio\t101\.975238641\tgrains\/lb dry air/);
});

function extractors() {
  const source = fs.readFileSync(require.resolve('../public/copy-results.js'), 'utf8');
  const context = {};
  vm.runInNewContext(source.slice(source.indexOf('  const clean ='), source.indexOf('  function stateText()'))
    + '\nglobalThis.cellText = cellText;globalThis.tableText = tableText;', context);
  return context;
}
function cell(text, {raw, nestedRaw, unit, selectedUnit} = {}) {
  return {dataset: {...(raw == null ? {} : {copyValue: String(raw)}), ...(unit ? {copyUnit: unit} : {})},
    querySelector: () => nestedRaw == null ? null : {dataset: {copyValue: String(nestedRaw)}},
    querySelectorAll: () => selectedUnit ? [{selectedOptions: [{textContent: selectedUnit}]}] : [],
    cloneNode: () => ({textContent: text, querySelectorAll: () => []}),
  };
}

test('property and inspector copies keep raw precision in the displayed unit', () => {
  const {cellText} = extractors();
  assert.equal(cellText(cell('0.01 kg/kglb/lbg/kggrains/lb', {nestedRaw: .009880991523996, selectedUnit: 'kg/kg'})), '0.009880991524 kg/kg');
  assert.equal(cellText(cell('0 gr/lb', {raw: .0007, unit: 'gr/lb'})), '0.0007 gr/lb');
  assert.equal(cellText(cell('75.12 °F', {raw: 75.123456789, unit: '°F'})), '75.123456789 °F');
});

test('copied tables preserve numeric precision, selected units, and safe state labels', () => {
  const {tableText} = extractors();
  const table = {rows: [
    {cells: [cell('Air state'), cell('Humidity ratio', {selectedUnit: 'kg/kg'}), cell('Enthalpy', {selectedUnit: 'J/kg'})]},
    {cells: [cell('=Project supply'), cell('0.01', {raw: .009880991523996}), cell('-1,234.57', {raw: -1234.567891234})]},
  ]};
  assert.equal(tableText(table), "Air state\tHumidity ratio kg/kg\tEnthalpy J/kg\n'=Project supply\t0.009880991524\t-1234.56789123");
});

test('chart inspector publishes selection and raw values for wheel-point copies', () => {
  const source = fs.readFileSync(require.resolve('../public/chart-interactions.js'), 'utf8');
  const update = source.slice(source.indexOf('    function updateInspector('), source.indexOf('    const format =', source.indexOf('    function updateInspector(')));
  const inspector = {dataset: {}}, stateValues = {}, stateTabs = {querySelectorAll: () => []};
  const state = {dry_bulb: 75.123456789, wet_bulb: 60, relative_humidity: 35, dew_point: 40, humidity_ratio: 1e-7, enthalpy: 30};
  const context = {inspector, stateValues, stateTabs, displayStates: [{}, {}, state], result: {units: {system: 'IP', temperature: '°F'}}, escape: String, number: value => String(Math.round(value * 100) / 100)};
  vm.runInNewContext(update + '\nupdateInspector(2);', context);
  assert.equal(inspector.dataset.chartStateIndex, '2');
  assert.match(stateValues.innerHTML, /data-copy-value="75\.123456789" data-copy-unit="°F"/);
  assert.match(stateValues.innerHTML, /data-copy-value="0\.0007" data-copy-unit="gr\/lb"/);
  const select = source.slice(source.indexOf('    function selectState('), source.indexOf("    stage3d.addEventListener", source.indexOf('    function selectState(')));
  const events = [];
  vm.runInNewContext(select + '\nselectState(2,true);', {...context, updateInspector() {}, selected: 0, view: '2d', stage2d: {querySelectorAll: () => []},
    container: {dispatchEvent: event => events.push(event)}, result: {states: [{}, {}]}, CustomEvent: class {constructor(type, options) {this.type = type;Object.assign(this, options);}}});
  assert.equal(events.length, 1);assert.equal(events[0].type, 'chart-inspector-change');assert.equal(events[0].detail.index, 2);
});
