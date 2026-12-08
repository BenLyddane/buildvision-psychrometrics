const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The calculator module is browser-only. These minimal elements let its actual
// asynchronous open/close handlers run without a browser or a new dependency.
function calculatorWorkspace({activeTab = 'process', fresh = true} = {}) {
  const elements = new Map(), events = [], listeners = new Map(), calculatorCalls = [];
  function element() {
    const classes = new Set(), attributes = new Map();
    return {
      hidden: false, dataset: {}, children: [], isConnected: true,
      classList: {
        add(...names) { names.forEach(name => classes.add(name)); },
        remove(...names) { names.forEach(name => classes.delete(name)); },
        contains(name) { return classes.has(name); },
        toggle(name, force = !classes.has(name)) { if (force) classes.add(name); else classes.delete(name); return force; },
      },
      setAttribute(name, value) { attributes.set(name, String(value)); },
      getAttribute(name) { return attributes.get(name) ?? null; },
      removeAttribute(name) { attributes.delete(name); },
      append(...nodes) { this.children.push(...nodes); },
      prepend(...nodes) { this.children.unshift(...nodes); },
      addEventListener() {},
      querySelector: lookup,
      querySelectorAll() { return []; },
      contains() { return false; },
      focus() {}, scrollIntoView() {},
    };
  }
  function lookup(selector) {
    if (!elements.has(selector)) elements.set(selector, element());
    return elements.get(selector);
  }
  const drawer = lookup('#workspace-drawer'), panel = lookup('.chart-workspace');
  drawer.hidden = true;
  let resolveReady, searchFocuses = 0;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const result = {calculation_id: 'process-result', units: {system: 'IP'}, states: [{label: 'Outdoor air', dry_bulb: 95}, {label: 'Supply air', dry_bulb: 55}]};
  const entries = [{id: 'temperature-check', inputs: [{key: 'dry_bulb', unit: '°C', units: ['°C', '°F']}]}];
  const document = {
    activeElement: element(),
    createElement: element, getElementById: id => lookup(`#${id}`), querySelector: lookup,
    addEventListener(name, listener) { const handlers = listeners.get(name) || []; handlers.push(listener); listeners.set(name, handlers); },
    dispatchEvent(event) { events.push(event); for (const listener of listeners.get(event.type) || []) listener(event); },
  };
  const window = {
    addEventListener() {},
    PsychroApp: {
      getResult: () => result, isFresh: () => fresh, getActiveTab: () => activeTab,
      getSnapshot: () => ({units: 'IP', mode: 'process'}), notify() {},
    },
    PsychroEducation: {ready, calculators: {
      getEntries: () => entries, focusSearch() { searchFocuses++; },
      open(id, options) { calculatorCalls.push({id, options: JSON.parse(JSON.stringify(options))}); },
    }},
  };
  const context = vm.createContext({window, document, location: {hash: '', href: 'https://example.test/'}, URL,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/context-calculators.js'), 'utf8'), context);
  return {api: window.PsychroCalculators, drawer, panel, events, calculatorCalls, resolveReady, searchFocuses: () => searchFocuses};
}

test('leaving a tab while calculators load prevents a late drawer from reopening', async () => {
  const workspace = calculatorWorkspace();
  const pending = workspace.api.openLibrary();
  workspace.api.close({restoreFocus: false});
  const opensBeforeReady = workspace.events.filter(event => event.type === 'psychro:drawer' && event.detail.open).length;
  const focusBeforeReady = workspace.searchFocuses();
  workspace.resolveReady();
  await pending;
  assert.equal(workspace.drawer.hidden, true);
  assert.equal(workspace.panel.classList.contains('has-calculator-drawer'), false);
  assert.equal(workspace.events.filter(event => event.type === 'psychro:drawer' && event.detail.open).length, opensBeforeReady);
  assert.equal(workspace.searchFocuses(), focusBeforeReady);
});

test('cancelling a pending calculator does not block a later deliberate open', async () => {
  const workspace = calculatorWorkspace();
  const pending = workspace.api.openLibrary();
  workspace.api.close({restoreFocus: false});
  workspace.resolveReady();
  await pending;
  await workspace.api.openLibrary();
  assert.equal(workspace.drawer.hidden, false);
  assert.equal(workspace.panel.classList.contains('has-calculator-drawer'), true);
  workspace.api.close();
  assert.equal(workspace.drawer.hidden, true);
  assert.equal(workspace.panel.classList.contains('has-calculator-drawer'), false);
});

test('standalone Equations opens independently of stale process inputs and retains browsing', async () => {
  const workspace = calculatorWorkspace({activeTab: 'equations', fresh: false});
  workspace.drawer.classList.add('context-calculator-focused');
  workspace.resolveReady();
  await workspace.api.open('temperature-check');
  assert.deepEqual(workspace.calculatorCalls, [{id: 'temperature-check', options: {system: 'IP'}}]);
  assert.equal(workspace.drawer.hidden, false);
  assert.equal(workspace.drawer.classList.contains('context-calculator-focused'), false);
});

test('a contextual calculator rejects stale process values instead of copying them', async () => {
  const workspace = calculatorWorkspace({fresh: false});
  workspace.resolveReady();
  await assert.rejects(workspace.api.open('temperature-check'), /Complete the air-state inputs/);
  assert.deepEqual(workspace.calculatorCalls, []);
  assert.equal(workspace.drawer.hidden, true);
});

test('a contextual calculator copies fresh process values with their display units', async () => {
  const workspace = calculatorWorkspace();
  workspace.resolveReady();
  await workspace.api.open('temperature-check');
  assert.deepEqual(workspace.calculatorCalls, [{id: 'temperature-check', options: {
    inputs: {dry_bulb: 95}, input_units: {dry_bulb: '°F'}, system: 'IP',
    context: 'Using Outdoor air. Values copied from the current calculation.',
  }}]);
  assert.equal(workspace.drawer.classList.contains('context-calculator-focused'), true);
});
