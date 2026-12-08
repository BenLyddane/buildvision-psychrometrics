const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes;reject = no;});
  return {promise, resolve, reject};
}
class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();this.children = [];this.dataset = {};this.handlers = {};this.attributes = {};
    this.className = '';
    this.classList = {
      contains: name => this.className.split(' ').includes(name),
      add: (...names) => {this.className = [...new Set([...this.className.split(' '), ...names])].filter(Boolean).join(' ');},
      remove: (...names) => {this.className = this.className.split(' ').filter(name => !names.includes(name)).join(' ');},
      toggle: (name, force) => {const enabled = force ?? !this.classList.contains(name);this.classList[enabled ? 'add' : 'remove'](name);},
    };
  }
  append(...children) {this.children.push(...children);}
  replaceChildren(...children) {this.children = children;}
  setAttribute(key, value) {this.attributes[key] = value;}
  getAttribute(key) {return this.attributes[key];}
  addEventListener(type, callback) {this.handlers[type] = callback;}
  querySelectorAll(selector) {
    const matches = node => selector.startsWith('.') ? node.classList.contains(selector.slice(1))
      : selector === '[data-process-download]' ? node.dataset.processDownload != null : false;
    return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) {return this.querySelectorAll(selector)[0] || null;}
  before() {}
  remove() {}
  closest() {return null;}
  click() {return this.handlers.click?.({preventDefault() {}, currentTarget: this});}
}

async function sharedChart() {
  const elements = new Map(), calls = [], windows = [], copies = [];
  const get = id => {if (!elements.has(id)) elements.set(id, new Element());return elements.get(id);};
  const layer = new Element('input');layer.dataset.layer = 'rh';
  const panel = new Element(), menu = new Element(), count = new Element();
  panel.querySelector = selector => selector === '.export-menu' ? menu : count;
  panel.querySelectorAll = selector => selector === 'input[data-layer]' ? [layer] : [];
  get('shared-chart').closest = () => panel;
  const initial = {title: 'Wheel', pressure: 101.325, units: {pressure: 'kPa', system: 'SI'},
    chart_options: {layers: ['grid', 'rh'], show_logo: true}, chart_url: '/charts/initial.svg', interactive_chart_url: '/charts/initial',
    inputs: {initial: {dry_bulb: 35, relative_humidity: 50}, steps: [{kind: 'wheel'}]},
    states: [{label: 'OA'}, {label: 'SA'}], chart_states: [{}, {}, {}, {}], engine: {name: 'engine', version: '1'}, calculation_id: '1234'};
  await vm.runInNewContext(fs.readFileSync(require.resolve('../public/shared-chart.js'), 'utf8'), {
    document: {getElementById: get, createElement: tag => new Element(tag)}, location: {pathname: '/charts/initial'},
    navigator: {clipboard: {writeText: async text => copies.push(text)}},
    window: {initChartWorkspace() {}, initChart: () => ({setLayer() {}, setLogo() {}}),
      open() {const target = {url: null, closed: false, location: {replace(url) {target.url = url;}}, close() {this.closed = true;}};windows.push(target);return target;}},
    fetch: async (url, options) => {
      if (!options) return {ok: true, json: async () => initial};
      const pending = deferred();calls.push({url, payload: JSON.parse(options.body), ...pending});return pending.promise;
    },
  });
  return {get, layer, calls, windows, copies, initial,
    logo(value) {get('shared-logo').checked = value;get('shared-logo').handlers.change();},
    layers(value) {layer.checked = value;layer.handlers.change();},
    respond(index) {const call = calls[index];call.resolve({ok: true, json: async () => ({...initial, chart_options: call.payload.chart_options, chart_url: `/charts/export-${index}.svg`, interactive_chart_url: `/charts/export-${index}`})});},
  };
}

test('shared export uses selected layers and logo, and counts wheel exhaust points', async () => {
  const h = await sharedChart();
  assert.equal(h.get('shared-meta').children[0].textContent, '4 air states');
  h.logo(false);h.layers(false);
  const pending = h.get('export-png').click();
  assert.deepEqual(h.calls[0].payload.chart_options, {layers: ['grid'], show_logo: false});
  assert.equal(h.calls[0].url, '/api/simulate');
  h.respond(0);await pending;
  assert.equal(h.windows[0].url, '/charts/export-0.png?scale=3');
});

test('shared exports reject options changed during preparation, including changes back', async () => {
  for (const returnToOriginal of [false, true]) {
    const h = await sharedChart();h.logo(false);
    const pending = h.get('export-pdf').click();h.layers(false);
    if (returnToOriginal) h.layers(true);
    h.respond(0);await pending;
    assert.equal(h.windows[0].url, null);assert.equal(h.windows[0].closed, true);
    assert.match(h.get('shared-export-status').textContent, /options changed/);
  }
});

test('a late shared export cannot replace the latest export or copied link', async () => {
  const h = await sharedChart();h.logo(false);
  const first = h.get('export-svg').click();h.layers(false);
  const second = h.get('export-json').click();h.respond(1);await second;
  h.respond(0);await first;
  assert.equal(h.windows[1].url, '/charts/export-1.json');assert.equal(h.windows[0].closed, true);
  await h.get('copy-chart').click();
  assert.deepEqual(h.copies, ['/charts/export-1']);
  assert.equal(h.calls.length, 2);
});

function equationDiagram() {
  const calls = [], urls = [], downloads = [], container = new Element();
  const document = {body: new Element(), createElement(tag) {const node = new Element(tag);if (tag === 'a') node.click = () => downloads.push(node.download);return node;}, addEventListener() {}, getElementById() {return null;}};
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/process-visuals.js'), 'utf8'), {
    window, document, location: {href: 'https://example.com', origin: 'https://example.com'},
    URL: {createObjectURL(blob) {urls.push(blob);return 'blob:test';}, revokeObjectURL() {}}, Blob, setTimeout() {},
    fetch(url, options) {const pending = deferred();calls.push({url, payload: JSON.parse(options.body), ...pending});return pending.promise;},
  });
  const render = (temperature = 35) => window.PsychroProcessVisuals.render(container, [{svg: '<svg/>', title: 'Wheel', streams: [], metrics: [], equations: []}], {
    exportRequest: {calculator_id: 'enthalpy-wheel', inputs: {supply_dry_bulb: temperature}, diagram_units: 'IP'},
  });
  render();
  return {container, calls, urls, downloads, render, api: window.PsychroProcessVisuals,
    button: () => container.querySelectorAll('[data-process-download]').find(node => node.dataset.processDownload === 'png'),
    respond(index) {calls[index].resolve({ok: true, blob: async () => ({index})});},
  };
}

test('equation PNG keeps the selected request and does not download after inputs change', async () => {
  const h = equationDiagram(), pending = h.button().click();
  assert.deepEqual(h.calls[0].payload, {calculator_id: 'enthalpy-wheel', inputs: {supply_dry_bulb: 35}, diagram_units: 'IP'});
  h.api.setStatus(h.container, 'Updating process…');h.respond(0);await pending;
  assert.deepEqual(h.downloads, []);assert.deepEqual(h.urls, []);
  assert.equal(h.button().disabled, true);
});

test('replaced equation diagrams cancel earlier PNG downloads and preserve the new export', async () => {
  const h = equationDiagram(), first = h.button().click();h.render(40);
  const second = h.button().click();h.respond(0);await first;
  assert.deepEqual(h.downloads, []);h.respond(1);await second;
  assert.deepEqual(h.downloads, ['enthalpy-wheel.png']);assert.equal(h.urls.length, 1);
  assert.equal(h.calls[1].payload.inputs.supply_dry_bulb, 40);
});


test('leaving the equation calculator cancels its pending PNG download', async () => {
  const h = equationDiagram(), pending = h.button().click();
  h.container.isConnected = false;h.respond(0);await pending;
  assert.deepEqual(h.downloads, []);assert.deepEqual(h.urls, []);
});
