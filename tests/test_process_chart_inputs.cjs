const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Run the production workspace handlers against a small DOM boundary. Controls
// are real shared nodes in this harness, so visibility, movement and restoration
// can be checked without adding a browser dependency.
function workspace({steps = [{kind: 'sensible'}], preset = 'heating', stateCount = steps.length + 1} = {}) {
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase(); this.childNodes = []; this.dataset = {};
      this.attributes = {}; this.handlers = new Map(); this.hidden = false; this.inert = false;
      this.className = ''; this.markup = ''; this.parentNode = null;
      this.classList = {
        contains: name => this.className.split(/\s+/).includes(name),
        toggle: (name, force = !this.classList.contains(name)) => {
          const classes = new Set(this.className.split(/\s+/).filter(Boolean));
          if (force) classes.add(name); else classes.delete(name);
          this.className = [...classes].join(' '); return force;
        },
      };
    }
    get children() { return this.childNodes.filter(node => node.tagName !== '#COMMENT'); }
    get parentElement() { return this.parentNode; }
    get isConnected() { return this === document || Boolean(this.parentNode?.isConnected); }
    get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] || null; }
    get innerHTML() { return this.markup; }
    set innerHTML(value) {
      this.markup = value;
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      // Only equipment tabs need to be interactive in generated markup.
      for (const match of value.matchAll(/<button\b([^>]*data-process-stage="\d+"[^>]*)>/g)) {
        const button = new Element('button');
        for (const [, name, value] of match[1].matchAll(/([\w-]+)="([^"]*)"/g)) button.setAttribute(name, value);
        this.append(button);
      }
    }
    remove() {
      if (this.parentNode) this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
      this.parentNode = null;
    }
    insert(index, nodes) {
      for (const node of nodes) {
        const oldIndex = node.parentNode === this ? this.childNodes.indexOf(node) : -1;
        node.remove(); if (oldIndex >= 0 && oldIndex < index) index--;
        node.parentNode = this; this.childNodes.splice(index++, 0, node);
      }
    }
    append(...nodes) { this.insert(this.childNodes.length, nodes); }
    prepend(...nodes) { this.insert(0, nodes); }
    before(...nodes) { this.parentNode.insert(this.parentNode.childNodes.indexOf(this), nodes); }
    after(...nodes) { this.parentNode.insert(this.parentNode.childNodes.indexOf(this) + 1, nodes); }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
    }
    getAttribute(name) {
      if (name.startsWith('data-')) return this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] ?? null;
      return this.attributes[name] ?? null;
    }
    removeAttribute(name) { delete this.attributes[name]; }
    matches(selector) {
      return selector.split(',').some(part => {
        part = part.trim();
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        if (part.startsWith('#')) return this.id === part.slice(1);
        const attribute = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (attribute) return attribute[2] == null ? this.getAttribute(attribute[1]) != null : this.getAttribute(attribute[1]) === attribute[2];
        return this.tagName === part.toUpperCase();
      });
    }
    querySelectorAll(selector) { return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) || null; }
    addEventListener(type, callback) {
      if (!this.handlers.has(type)) this.handlers.set(type, []);
      this.handlers.get(type).push(callback);
    }
    dispatchEvent(event) {
      if (!event.target) event.target = this;
      for (const callback of this.handlers.get(event.type) || []) callback(event);
      if (event.bubbles) this.parentNode?.dispatchEvent(event);
    }
    click() { this.dispatchEvent({type: 'click', bubbles: true}); }
    focus() { document.activeElement = this; }
  }
  const document = new Element('document');
  document.createElement = tag => new Element(tag);
  document.createComment = () => new Element('#comment');
  document.getElementById = id => document.querySelector(`#${id}`);
  const create = (parent, tag, id, className = '') => {
    const element = new Element(tag); element.id = id; element.className = className; parent.append(element); return element;
  };
  const panel = create(document, 'main', 'workspace');
  const inputPane = create(panel, 'section', 'inputs');
  const form = create(inputPane, 'form', 'process-form');
  const chartPane = create(panel, 'section', 'chart-pane');
  const resultsPane = create(panel, 'section', 'results-pane');
  create(panel, 'div', '', 'chart-heading'); create(panel, 'div', '', 'chart-actions');
  for (const id of ['workspace-preset-control', 'workspace-atmosphere', 'form-error', 'process-airflow', 'location-details', 'reset-button']) create(form, 'div', id);
  const states = create(form, 'section', 'state-inputs');
  const stateInputs = Array.from({length: stateCount}, (_, index) => {
    const card = create(states, 'section', '', 'state-card'); card.dataset.cardIndex = String(index);
    return create(card, 'input', `state-${index}`);
  });
  const editor = create(form, 'section', 'process-parameter-editor'); editor.hidden = !steps.length;
  const list = create(editor, 'div', '', 'process-editor-list');
  const fields = steps.map((step, index) => {
    const group = create(list, 'fieldset', '', 'process-editor-step');
    create(group, 'legend');
    const input = create(group, 'input', `process-${index}`); input.value = '42';
    return input;
  });
  const mixing = create(form, 'section', 'mixing-controls'); mixing.hidden = preset !== 'mixing';
  const mixingInput = create(mixing, 'input', 'mixing-share');
  const exhaust = steps.map((step, index) => step.kind === 'wheel' ? create(fields[index].parentNode, 'fieldset', '', 'process-wheel-exhaust') : null);
  exhaust.forEach((node, index) => { if (node) create(node, 'input', `exhaust-${index}`); });
  let activeTab = 'process', selected = 1, selectedStep = 0, frameId = 0;
  const listeners = new Map(), frames = new Map();
  const snapshot = {preset, units: 'SI', states: stateInputs.map((_, index) => ({label: `Air ${index}`, firstProperty: 'dry_bulb', property: 'relative_humidity'})), activeRecipe: steps.length ? {inputs: {steps}} : null};
  const api = {
    getSnapshot: () => snapshot, getActiveTab: () => activeTab, getSelectedIndex: () => selected,
    getResult: () => null, isFresh: () => true,
    on(name, callback) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(callback); },
    selectState(index) { selected = index; emit('selection'); },
  };
  function emit(type) { for (const callback of listeners.get(type) || []) callback({snapshot}); }
  const layout = {elements: {panel, inputPane, chartPane, resultsPane}, visiblePane: 'chart', showPane(pane) { this.visiblePane = pane; }};
  const controls = {
    getDraft: () => snapshot.activeRecipe?.inputs,
    getSelectedStep: () => selectedStep,
    selectStep(index) { selectedStep = index; },
    mountWheelExhaust(target, index) {
      exhaust.forEach((node, step) => { if (node) (target && step === index ? target : fields[step].closest('.process-editor-step')).append(node); });
    },
  };
  const context = vm.createContext({document, window: {PsychroApp: api, PsychroWorkspace: layout, PsychroProcessControls: controls, matchMedia: () => ({addEventListener() {}})},
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; }, cancelAnimationFrame(id) { frames.delete(id); },
    Event: class { constructor(type) { this.type = type; } }, queueMicrotask,
  });
  vm.runInContext(fs.readFileSync(require.resolve('../public/process-workspace.js'), 'utf8'), context);
  const flush = () => { while (frames.size) { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()); } };
  const visible = node => Boolean(node?.isConnected) && !node.hidden && !node.inert && (!node.parentNode || visible(node.parentNode));
  const before = (first, second) => {
    const nodes = [];
    function visit(node) { nodes.push(node); node.childNodes.forEach(visit); }
    visit(document); return nodes.indexOf(first) < nodes.indexOf(second);
  };
  return {document, form, panel, states, stateInputs, editor, fields, mixing, mixingInput, exhaust, chartPane, resultsPane, visible, before, flush,
    query: selector => document.querySelector(selector),
    view(name) { document.querySelectorAll('[data-process-view]').find(button => button.dataset.processView === name).click(); flush(); },
    stage(index) { document.querySelector(`[data-process-stage="${index}"]`).click(); flush(); },
    validation(error) { document.dispatchEvent({type: 'psychro:validation', detail: {error}}); flush(); },
    setTab(tab) { activeTab = tab; emit('tab-change'); flush(); },
  };
}

test('every modeled process keeps its editable inputs below the psychrometric chart', () => {
  for (const step of [{kind: 'cooling_coil'}, {kind: 'sensible'}, {kind: 'sensible', heat_source: 'hot_gas_reheat'}, {kind: 'evaporative'}, {kind: 'humidification'}, {kind: 'wheel'}]) {
    const h = workspace({steps: [step]}); h.view('chart');
    assert.ok(h.visible(h.chartPane), `${step.kind}: chart remains visible`);
    assert.ok(h.visible(h.stateInputs[0]), `${step.kind}: entering air stays editable`);
    assert.ok(h.visible(h.fields[0]), `${step.kind}: process settings stay editable`);
    assert.ok(h.visible(h.query('.process-stage-bar')), `${step.kind}: equipment selector stays visible`);
    assert.ok(h.before(h.chartPane, h.stateInputs[0]), `${step.kind}: air inputs follow the chart`);
    assert.ok(h.before(h.chartPane, h.fields[0]), `${step.kind}: equipment inputs follow the chart`);
    assert.ok(h.before(h.chartPane, h.query('#process-airflow')), `${step.kind}: airflow follows the chart`);
    assert.equal(h.visible(h.query('.process-air-visual')), false);
    if (step.kind === 'wheel') assert.ok(h.visible(h.exhaust[0]), 'Wheel exhaust inputs stay editable');
  }
});

test('chart stage selection exposes each step and preserves live input nodes through view switches', () => {
  const h = workspace({steps: [{kind: 'cooling_coil'}, {kind: 'wheel'}, {kind: 'sensible', heat_source: 'hot_gas_reheat'}]});
  const firstInput = h.fields[0], wheelInput = h.fields[1], exhaustInput = h.query('#exhaust-1');
  let edits = 0; wheelInput.addEventListener('input', () => edits++);
  h.view('chart'); h.stage(1);
  assert.equal(h.visible(firstInput), false);
  assert.ok(h.visible(wheelInput)); assert.ok(h.visible(exhaustInput));
  wheelInput.value = '57'; wheelInput.dispatchEvent({type: 'input'});
  h.view(''); h.view('chart');
  assert.equal(h.query('#process-1'), wheelInput);
  assert.equal(h.query('#exhaust-1'), exhaustInput);
  assert.equal(wheelInput.value, '57'); assert.equal(edits, 1);
  assert.ok(h.visible(wheelInput)); assert.ok(h.visible(exhaustInput));
  h.stage(2);
  assert.equal(h.visible(wheelInput), false); assert.equal(h.visible(exhaustInput), false);
  assert.ok(h.visible(h.fields[2]));
});

test('mixing and custom processes keep all user-defined air inputs available below the chart', () => {
  for (const preset of ['mixing', 'custom']) {
    const h = workspace({preset, steps: [], stateCount: 3}); h.view('chart');
    const count = preset === 'mixing' ? 2 : 3;
    for (const input of h.stateInputs.slice(0, count)) {
      assert.ok(h.visible(input), `${preset}: entering state is editable`);
      assert.ok(h.before(h.chartPane, input), `${preset}: state inputs follow the chart`);
    }
    if (preset === 'mixing') {
      assert.equal(h.visible(h.stateInputs[2]), false, 'The calculated mixed state is not an editable inlet');
      assert.ok(h.visible(h.mixingInput)); assert.ok(h.before(h.chartPane, h.mixingInput));
    }
  }
});

test('invalid chart edits keep the chart and correction controls visible', () => {
  const h = workspace(); h.view('chart'); h.validation(true);
  assert.ok(h.visible(h.chartPane)); assert.ok(h.visible(h.fields[0]));
  assert.equal(h.query('[data-process-view="chart"]').getAttribute('aria-pressed'), 'true');
  h.view('results');
  assert.ok(h.visible(h.resultsPane)); assert.equal(h.visible(h.fields[0]), false);
  h.validation(true);
  assert.ok(h.visible(h.fields[0]), 'Validation opens the controls when viewing results');
});

test('leaving Process restores the shared panes and input nodes to their original owners', () => {
  const h = workspace({steps: [{kind: 'wheel'}]}); h.view('chart'); h.setTab('point');
  assert.equal(h.states.parentNode, h.form);
  assert.equal(h.editor.parentNode, h.form);
  assert.equal(h.chartPane.parentNode, h.panel);
  assert.equal(h.resultsPane.parentNode, h.panel);
  assert.equal(h.chartPane.inert, false); assert.equal(h.resultsPane.inert, false);
  assert.ok(h.exhaust[0].closest('.process-editor-step'));
  h.setTab('process');
  assert.ok(h.visible(h.chartPane)); assert.ok(h.visible(h.fields[0])); assert.ok(h.visible(h.exhaust[0]));
});
