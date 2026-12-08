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
