const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function mobileWorkspace() {
  const listeners = new Map();
  function element() {
    const attributes = new Map(), queries = new Map(), classes = new Set(), handlers = new Map();
    return {children: [], dataset: {}, hidden: false, inert: false, style: {setProperty() {}},
      classList: {contains: name => classes.has(name), add: name => classes.add(name), remove: name => classes.delete(name),
        toggle(name, force) { if (force) classes.add(name);else classes.delete(name); }},
      append(...nodes) { for (const node of nodes) {node.parentNode = this;this.children.push(node);} },
      contains(node) { return node === this || this.children.some(child => child.contains?.(node)); },
      before() {}, after() {}, replaceChildren() {},
      setAttribute: (name, value) => attributes.set(name, String(value)),
      getAttribute: name => attributes.get(name) ?? null,
      removeAttribute: name => attributes.delete(name),
      querySelector(selector) {if (!queries.has(selector)) queries.set(selector, element());return queries.get(selector);},
      getBoundingClientRect: () => ({top: 0}),
      addEventListener(name, callback) {handlers.set(name, callback);},
      dispatchEvent(event) {handlers.get(event.type)?.(event);},
    };
  }
  const elements = Object.fromEntries(['panel', 'body', 'inputPane', 'chartPane', 'resultsPane', 'drawer'].map(name => [name, element()]));
  for (const [name, pane] of Object.entries(elements)) pane.id = name;
  elements.drawer.hidden = true;
  const media = {matches: true, addEventListener(name, callback) {this.change = callback;}};
  const document = {createElement: element, createComment: element, createTextNode: text => ({text}),
    addEventListener(name, callback) {listeners.set(name, callback);},
    dispatchEvent(event) {listeners.get(event.type)?.(event);},
  };
  const window = {matchMedia: () => media, addEventListener() {}, innerHeight: 800,
    PsychroApp: {getResult: () => null, getSelectedIndex: () => 0, isFresh: () => false,
      getSnapshot: () => ({states: [{label: 'Air'}]}), on() {}},
    PsychroWorkspace: {elements, showPane(pane) {document.dispatchEvent({type: 'psychro:workspace-pane', detail: {pane}});}},
    PsychroCalculators: {close() {elements.drawer.hidden = true;document.dispatchEvent({type: 'psychro:drawer'});}},
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/mobile-workspace.js'), 'utf8'), {
    window, document, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    Event: class {constructor(type) {this.type = type;}},
  });
  return {...elements, show: window.PsychroMobileWorkspace.show, refreshAccess: window.PsychroMobileWorkspace.refreshAccess,
    drawerOpen(open) {elements.drawer.hidden = !open;document.dispatchEvent({type: 'psychro:drawer'});},
    resize(mobile) {media.matches = mobile;media.change();},
  };
}

test('mobile calculator overlays remove covered controls from keyboard and screen-reader access', () => {
  const h = mobileWorkspace();
  assert.equal(h.inputPane.inert, false);
  h.drawerOpen(true);
  for (const pane of [h.inputPane, h.chartPane, h.resultsPane]) {
    assert.equal(pane.inert, true);
    assert.equal(pane.getAttribute('aria-hidden'), 'true');
  }
  h.drawerOpen(false);
  assert.equal(h.inputPane.inert, false);
  assert.equal(h.chartPane.inert, true);
  h.show('results');h.drawerOpen(true);h.drawerOpen(false);
  assert.equal(h.resultsPane.inert, false);
  assert.equal(h.inputPane.inert, true);
  h.drawerOpen(true);h.resize(false);
  assert.equal(h.inputPane.inert, false);
  assert.equal(h.inputPane.getAttribute('aria-hidden'), null);
});

test('mobile validation reveals the editable input even when a calculator covers it', () => {
  const h = mobileWorkspace();h.show('chart');h.drawerOpen(true);
  h.inputPane.dispatchEvent({type: 'invalid'});
  assert.equal(h.drawer.hidden, true);
  assert.equal(h.inputPane.inert, false);
  assert.equal(h.inputPane.getAttribute('aria-hidden'), 'false');
});

test('closing a mobile calculator restores charts nested inside the process input pane', () => {
  const h = mobileWorkspace();h.inputPane.append(h.chartPane, h.resultsPane);
  for (const view of ['chart', 'results']) {
    h.show(view);h.drawerOpen(true);h.drawerOpen(false);
    assert.equal(h.inputPane.inert, false);
    assert.equal(h.inputPane.getAttribute('aria-hidden'), 'false');
    assert.equal(h[`${view === 'chart' ? 'chart' : 'results'}Pane`].inert, false);
  }
  h.drawerOpen(true);
  // A process rerender rearranges its panes and then refreshes overlay access.
  h.inputPane.inert = false;h.refreshAccess();
  assert.equal(h.inputPane.inert, true);
});
