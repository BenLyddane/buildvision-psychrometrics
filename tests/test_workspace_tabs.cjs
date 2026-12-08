const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The calculator module is browser-only. These minimal elements let its actual
// asynchronous open/close handlers run without a browser or a new dependency.
function calculatorWorkspace({activeTab = 'process', fresh = true} = {}) {
  const elements = new Map(), events = [], listeners = new Map(), calculatorCalls = [], created = [];
  function element() {
    const classes = new Set(), attributes = new Map(), handlers = new Map();
    let markup = '', actionButtons = [];
    const node = {
      hidden: false, dataset: {}, children: [], isConnected: true,
      get innerHTML() { return markup; },
      set innerHTML(value) {
        markup = value;
        actionButtons = [...value.matchAll(/<button\b[^>]*data-context-action="([^"]+)"[^>]*>([^<]+)<\/button>/g)].map(([, action, label]) => {
          const button = element();button.dataset.contextAction = action;button.textContent = label;return button;
        });
      },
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
      addEventListener(name, listener) { const callbacks = handlers.get(name) || []; callbacks.push(listener); handlers.set(name, callbacks); },
      dispatchEvent(event) { return Promise.all((handlers.get(event.type) || []).map(listener => listener(event))); },
      querySelector: lookup,
      querySelectorAll(selector) { return selector === '[data-context-action]' ? actionButtons : []; },
      contains() { return false; },
      focus() { document.activeElement = this; }, scrollIntoView() {},
    };
    created.push(node);return node;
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
  return {api: window.PsychroCalculators, drawer, panel, events, calculatorCalls, result, entries, resolveReady, searchFocuses: () => searchFocuses,
    byClass: name => created.find(node => node.className === name), lookup,
    setTab(tab) { activeTab = tab;document.dispatchEvent({type: 'psychro:tab-change', detail: {tab}}); },
    activeElement: () => document.activeElement,
  };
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

test('comparing states supersedes a calculator that is still opening', async () => {
  const workspace = calculatorWorkspace();
  const pending = workspace.api.open('temperature-check');
  workspace.api.compare();
  assert.equal(workspace.byClass('context-comparison').hidden, false);
  workspace.resolveReady();
  await pending;
  assert.deepEqual(workspace.calculatorCalls, []);
  assert.equal(workspace.byClass('context-comparison').hidden, false);
  assert.equal(workspace.lookup('#context-drawer-title').textContent, 'Compare States');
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

test('contextual downstream loads use the dry-air mass remaining after purge', async () => {
  const workspace=calculatorWorkspace();
  workspace.result.dry_air_mass_flow=100;
  workspace.result.state_dry_air_mass_flows=[100,90];
  workspace.result.states[1].specific_volume=14;
  workspace.entries.push({id:'downstream-load',inputs:[{key:'mass_flow',unit:'lb/min'},{key:'cfm',unit:'CFM'}]});
  workspace.lookup('#context-state-from').value='1';
  await workspace.lookup('#context-state-from').dispatchEvent({type:'change'});
  workspace.resolveReady();await workspace.api.open('downstream-load');
  assert.deepEqual(workspace.calculatorCalls[0].options.inputs,{mass_flow:90,cfm:1260});
});

test('contextual wheel copies its manual purge basis and exact resolved value', async () => {
  for(const basis of ['fraction','volume','unspecified']) {
    const workspace=calculatorWorkspace();
    workspace.result.dry_air_mass_flow=100;
    workspace.result.states[0].specific_volume=14;
    workspace.result.inputs={steps:[basis==='volume'?{purge_volume_flow:123.456789}:basis==='fraction'?{purge_fraction:.0754321}:{}]};
    workspace.result.segments=[{from:0,to:1,wheel:{exhaust_inlet:{dry_bulb:75,relative_humidity:50,specific_volume:13},exhaust_dry_air_mass_flow:90,
      sensible_effectiveness:.75,latent_effectiveness:.65,purge_fraction:basis==='unspecified'?0:.0754321,purge_volume_flow:basis==='unspecified'?0:123.456789}}];
    workspace.entries.push({id:'enthalpy-wheel',inputs:[{key:'supply_airflow',unit:'m³/s',units:['m³/s','CFM']},{key:'purge_fraction',unit:'fraction',units:['fraction','%']}],
      optional_inputs:[{key:'purge_volume_flow',unit:'m³/s',units:['m³/s','CFM']}]});
    workspace.resolveReady();await workspace.api.open('enthalpy-wheel');
    const {inputs,input_units}=workspace.calculatorCalls[0].options;
    assert.equal(inputs.supply_airflow,1400);
    assert.equal(inputs[basis==='volume'?'purge_volume_flow':'purge_fraction'],basis==='volume'?123.456789:basis==='fraction'?.0754321:0);
    assert.equal(input_units[basis==='volume'?'purge_volume_flow':'purge_fraction'],basis==='volume'?'CFM':'fraction');
    assert.ok(!Object.hasOwn(inputs,basis==='volume'?'purge_fraction':'purge_volume_flow'));
  }
});

test('State Tools belongs only to Process, even while results from another tab remain', () => {
  const workspace = calculatorWorkspace({activeTab: 'point'});
  const menu = workspace.byClass('context-tools-menu');
  assert.equal(menu.hidden, true);
  workspace.setTab('process');
  assert.equal(menu.hidden, false);
  menu.open = true;
  workspace.setTab('point');
  assert.equal(menu.hidden, true);
  assert.equal(menu.open, false);
  workspace.setTab('equations');
  assert.equal(menu.hidden, true);
  workspace.setTab('process');
  assert.equal(menu.hidden, false);
  assert.equal(menu.open, false);
});

test('Process State Tools offers only chart-connected actions with freshness gating', () => {
  for (const fresh of [true, false]) {
    const workspace = calculatorWorkspace({fresh});
    const actions = workspace.byClass('context-action-bar').querySelectorAll('[data-context-action]');
    assert.deepEqual(actions.map(button => button.dataset.contextAction), ['load', 'mix', 'compare']);
    assert.deepEqual(actions.map(button => button.textContent), ['Heat Load', 'Mix Air', 'Compare']);
    assert.ok(actions.every(button => button.disabled === !fresh));
  }
});

test('All Equations navigates through the main tab event and places focus on its tab', async () => {
  const workspace = calculatorWorkspace();
  workspace.resolveReady();
  await workspace.api.open('temperature-check');
  const previousFocuses = workspace.searchFocuses();
  await workspace.lookup('[data-context-library]').dispatchEvent({type: 'click'});
  assert.ok(workspace.events.some(event => event.type === 'psychro-open-equations'));
  assert.equal(workspace.activeElement(), workspace.lookup('#equations-tab'));
  assert.equal(workspace.searchFocuses(), previousFocuses, 'navigation must not open a second contextual library');
});
