const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {fromResponse, selectorsFor} = require('../public/validation.js');
const source = fs.readFileSync(require.resolve('../public/validation.js'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

test('response errors show a shared message once while keeping every affected field', () => {
  const message = 'A cooling coil cannot add moisture.';
  const issues = ['target_dry_bulb', 'relative_humidity'].map(field => ({path: ['steps', 1, field], message}));
  const error = fromResponse({detail: message, issues});
  assert.equal(error.message, message);
  assert.deepEqual(error.issues, issues);
  assert.equal(error.issues.length, 2);
});

test('request validation locations become field paths and duplicate messages are removed', () => {
  const error = fromResponse({detail: [
    {loc: ['body', 'states', 2, 'relative_humidity'], msg: 'Out of range.'},
    {loc: ['body', 'steps', 1, 'exhaust', 'relative_humidity'], msg: 'Out of range.'},
    {loc: ['body', 'pressure'], msg: 'Enter pressure.'},
  ]});
  assert.equal(error.message, 'Out of range. Enter pressure.');
  assert.deepEqual(error.issues.map(issue => issue.path), [['states', 2, 'relative_humidity'], ['steps', 1, 'exhaust', 'relative_humidity'], ['pressure']]);
  assert.equal(fromResponse({error: 'Service unavailable.'}).message, 'Service unavailable.');
  assert.equal(fromResponse({}).message, 'Calculation could not be completed.');
});

test('selectors locate air states, process controls, wheel return air, and shared conditions', () => {
  const cases = [
    [['initial', 'dry_bulb'], ['[data-state="0"][data-property="dry_bulb"]']],
    [['initial'], ['[data-state="0"][data-property]']],
    [['states', 2, 'humidity_ratio'], ['[data-state="2"][data-property="humidity_ratio"]']],
    [['states', 1, 'label'], ['[data-state="1"][data-field="label"]']],
    [['stream_a', 'wet_bulb'], ['[data-state="0"][data-property="wet_bulb"]']],
    [['stream_b', 'dew_point'], ['[data-state="1"][data-property="dew_point"]']],
    [['steps', 1, 'target_dry_bulb'], ['[data-step="1"][data-process-field="target_dry_bulb"]']],
    [['steps', 2, 'exhaust', 'relative_humidity'], ['[data-step="2"][data-exhaust-value="relative_humidity"]']],
    [['steps', 2, 'exhaust'], ['[data-step="2"][data-exhaust-value]']],
    [['steps', 1, 'wheel_type'], ['[data-step="1"][data-wheel-type]']],
    [['steps', 1, 'kind'], ['[data-step="1"][data-process-kind]']],
    [['steps', 1, 'label'], ['[data-step="1"][data-process-label]']],
    [['pressure'], ['#atmosphere-value']],
    [['elevation'], ['#atmosphere-value']],
    [['airflow_reference'], ['#process-airflow-reference']],
    [['mixing_flow', 'B'], ['#mixing-flow-B']],
  ];
  for (const [path, expected] of cases) assert.deepEqual(selectorsFor(path), expected);
  assert.deepEqual(selectorsFor(['states', '0', 'dry_bulb']), []);
  assert.deepEqual(selectorsFor(['steps', '0', 'target_dry_bulb']), []);
  assert.deepEqual(selectorsFor(['unknown']), []);
  assert.deepEqual(selectorsFor(null), []);
  assert.deepEqual(selectorsFor(['states', 0, '"] input']), ['[data-state="0"][data-property]']);
});

function validationUI({modeled = false} = {}) {
  const registry = new Map(), listeners = new Map(), events = [], selections = [];
  function element({id = '', dataset = {}, describedBy = '', disabled = false, group = null} = {}) {
    const attributes = new Map(), classes = new Set();
    if (describedBy) attributes.set('aria-describedby', describedBy);
    return {id, dataset, disabled, isConnected: true, textContent: '', hidden: true,
      setAttribute(name, value) {attributes.set(name, String(value));},
      getAttribute(name) {return attributes.get(name) ?? null;},
      removeAttribute(name) {attributes.delete(name);},
      closest() {return group;},
      classList: {add(name) {classes.add(name);}, remove(name) {classes.delete(name);}, contains(name) {return classes.has(name);}},
    };
  }
  const container = element({id: 'form-error'});
  registry.set('#form-error', [container]);
  const document = {
    querySelectorAll: selector => registry.get(selector) || [],
    querySelector: selector => registry.get(selector)?.[0] || null,
    getElementById: id => registry.get(`#${id}`)?.[0] || null,
    addEventListener(name, fn) {listeners.set(name, [...(listeners.get(name) || []), fn]);},
    dispatchEvent(event) {events.push(event);for (const fn of listeners.get(event.type) || []) fn(event);},
  };
  const window = {PsychroProcessControls: {selectStep(index) {selections.push(index);}},
    PsychroApp: {getSnapshot: () => ({activeRecipe: modeled ? {endpoint: '/api/simulate'} : null})}};
  vm.runInNewContext(source, {window, document, CustomEvent: class {constructor(type, options) {this.type = type;this.detail = options.detail;}}});
  return {api: window.PsychroValidation, container, element, selections, events,
    register(path, ...controls) {for (const selector of selectorsFor(path)) registry.set(selector, controls);},
    registerSelector(selector, ...controls) {registry.set(selector, controls);},
    dispatch(type) {document.dispatchEvent({type});},
  };
}

test('one alert highlights all relevant inputs and the failing process stage', () => {
  const h = validationUI(), group = h.element(), tab = h.element();
  const temperature = h.element({group, describedBy: 'temperature-help'}), humidity = h.element({group});
  h.register(['steps', 1, 'target_dry_bulb'], temperature);
  h.register(['steps', 1, 'relative_humidity'], humidity);
  h.registerSelector('[data-process-stage="1"]', tab);
  const message = 'A cooling coil cannot add moisture.';
  h.api.report({issues: ['target_dry_bulb', 'relative_humidity'].map(field => ({path: ['steps', 1, field], message}))});
  assert.equal(h.container.textContent, message);
  assert.equal(h.container.hidden, false);
  assert.equal(h.container.getAttribute('role'), 'alert');
  assert.equal(temperature.getAttribute('aria-invalid'), 'true');
  assert.equal(humidity.getAttribute('aria-invalid'), 'true');
  assert.equal(temperature.getAttribute('aria-describedby'), 'temperature-help form-error');
  assert.equal(group.classList.contains('has-input-error'), true);
  assert.equal(tab.classList.contains('has-input-error'), true);
  assert.deepEqual(h.selections, [1]);
  h.api.clear();
  assert.equal(h.api.hasError(), false);
  assert.equal(h.container.hidden, true);
  assert.equal(h.container.textContent, '');
  assert.equal(temperature.getAttribute('aria-invalid'), null);
  assert.equal(temperature.getAttribute('aria-describedby'), 'temperature-help');
  assert.equal(humidity.getAttribute('aria-describedby'), null);
  assert.equal(group.classList.contains('has-input-error'), false);
  assert.equal(tab.classList.contains('has-input-error'), false);
});

test('rerendered inputs inherit markers and repeated refresh never duplicates descriptions', () => {
  const h = validationUI(), oldGroup = h.element(), newGroup = h.element();
  const previous = h.element({group: oldGroup, describedBy: 'help'}), replacement = h.element({group: newGroup, describedBy: 'help'});
  h.register(['states', 0, 'dry_bulb'], previous);
  h.api.report({issues: [{path: ['states', 0, 'dry_bulb'], message: 'Check temperature.'}]});
  previous.isConnected = false;
  h.register(['states', 0, 'dry_bulb'], replacement);
  h.dispatch('psychro:inputs');h.dispatch('psychro:process-controls-rendered');h.api.refresh();
  assert.equal(previous.getAttribute('aria-invalid'), null);
  assert.equal(oldGroup.classList.contains('has-input-error'), false);
  assert.equal(replacement.getAttribute('aria-invalid'), 'true');
  assert.equal(replacement.getAttribute('aria-describedby'), 'help form-error');
  assert.equal(newGroup.classList.contains('has-input-error'), true);
});

test('a replacement error clears old fields and does not mark disabled controls', () => {
  const h = validationUI(), prior = h.element(), disabled = h.element({disabled: true}), current = h.element();
  h.register(['initial', 'dry_bulb'], prior);
  h.api.report({issues: [{path: ['initial', 'dry_bulb'], message: 'Temperature.'}]});
  h.register(['steps', 0, 'efficiency'], disabled, current);
  const anotherContainer = h.element({id: 'another-error'});
  h.api.report({issues: [{path: ['steps', 0, 'efficiency'], message: 'Efficiency.'}]}, {container: anotherContainer});
  assert.equal(h.container.hidden, true);
  assert.equal(prior.getAttribute('aria-invalid'), null);
  assert.equal(disabled.getAttribute('aria-invalid'), null);
  assert.equal(current.getAttribute('aria-describedby'), 'another-error');
  assert.equal(anotherContainer.textContent, 'Efficiency.');
});

test('native invalid controls retain useful paths for later rerenders', () => {
  const h = validationUI();
  const controls = [
    h.element({dataset: {processField: 'efficiency', step: '2'}}),
    h.element({dataset: {exhaustValue: 'wet_bulb', step: '1'}}),
    h.element({dataset: {state: '0', property: 'dry_bulb'}}),
    h.element({dataset: {state: '1', field: 'label'}}),
    h.element({dataset: {step: '3', processLabel: ''}}),
    h.element({id: 'process-airflow-value'}),
    h.element({id: 'atmosphere-value'}),
    h.element({dataset: {mixingValue: 'B'}}),
  ];
  controls.forEach((control, index) => {control.setAttribute('aria-label', `Field ${index + 1}`);control.validationMessage = 'Enter a value.';});
  h.api.reportInvalid(controls);
  const event = h.events.findLast(event => event.type === 'psychro:validation' && event.detail.error);
  assert.deepEqual(plain(event.detail.issues.map(issue => issue.path)), [
    ['steps', 2, 'efficiency'], ['steps', 1, 'exhaust', 'wet_bulb'], ['states', 0, 'dry_bulb'], ['states', 1, 'label'],
    ['steps', 3, 'label'], ['dry_air_mass_flow'], ['pressure'], ['mixing_flow', 'B'],
  ]);
  assert.ok(controls.every(control => control.getAttribute('aria-invalid') === 'true'));
  const replacement = h.element();
  controls[5].isConnected = false;h.register(['dry_air_mass_flow'], replacement);h.dispatch('psychro:inputs');
  assert.equal(replacement.getAttribute('aria-invalid'), 'true');
  assert.equal(controls[5].getAttribute('aria-invalid'), null);
});

test('errors in entering air reveal the inlet even when a later process step was selected', () => {
  for (const path of [['initial', 'dry_bulb'], ['states', 0, 'wet_bulb'], ['states', 0, 'label']]) {
    const h = validationUI({modeled: true});
    h.api.report({issues: [{path, message: 'Check entering air.'}]});
    assert.deepEqual(h.selections, [0]);
  }
  const h = validationUI();
  h.api.report({issues: [{path: ['states', 0, 'dry_bulb'], message: 'Check this state.'}]});
  assert.deepEqual(h.selections, [], 'Custom air states should not select a modeled process step.');
});

test('clearing markers retains native validation constraints and existing input help', () => {
  const h = validationUI(), control = h.element({describedBy: 'input-help temperature-help'});
  control.validationMessage = 'Enter no more than 100%.';
  control.min = '0';control.max = '100';control.required = true;
  h.api.report(new Error('Check humidity.'), {controls: [control]});
  h.api.clear();
  assert.equal(control.validationMessage, 'Enter no more than 100%.');
  assert.equal(control.min, '0');assert.equal(control.max, '100');assert.equal(control.required, true);
  assert.equal(control.getAttribute('aria-describedby'), 'input-help temperature-help');
});

test('a proposed step highlights its own panel without marking existing steps', () => {
  const h=validationUI({modeled:true}), existing=h.element(), proposed=h.element(), tab=h.element();
  h.register(['steps',0,'target_dry_bulb'],existing);
  h.registerSelector('[data-process-stage="0"]',tab);
  const container=h.element({id:'new-step-error'});
  h.api.report({issues:[{path:['steps',0,'target_dry_bulb'],message:'Check leaving temperature.'}]},{container,controls:[proposed],resolvePaths:false});
  assert.equal(proposed.getAttribute('aria-invalid'),'true');
  assert.equal(existing.getAttribute('aria-invalid'),null);
  assert.equal(tab.classList.contains('has-input-error'),false);
  assert.deepEqual(h.selections,[]);
  h.api.clear();
  assert.equal(proposed.getAttribute('aria-invalid'),null);
});
