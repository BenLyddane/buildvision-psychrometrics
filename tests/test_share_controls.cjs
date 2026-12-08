const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function controls({clipboard = true, nativeShare} = {}) {
  const listeners = new Map(), windowListeners = new Map(), copied = [], shared = [];
  const state = {url: 'https://example.test/#share=current', error: null};
  let document;
  const make = () => ({
    children: [], attributes: new Map(), handlers: new Map(), isConnected: true, value: '', checked: false,
    append(child) {this.children.push(child);},
    setAttribute(key, value) {this.attributes.set(key, value);},
    removeAttribute(key) {this.attributes.delete(key);if (key === 'href') delete this.href;},
    addEventListener(name, handler) {this.handlers.set(name, handler);},
    focus() {document.activeElement = this;}, select() {this.selected = true;},
    contains(element) {return element === this || Object.values(this.controls || {}).includes(element);},
    querySelector(selector) {return this.controls?.[selector] || null;},
    showModal() {this.open = true;},
    close() {this.open = false;this.handlers.get('close')?.();},
    fire(name, event = {}) {return this.handlers.get(name)?.(event);},
  });
  const workspace = make(), target = make(), originalFocus = make();
  document = {
    activeElement: originalFocus,
    querySelector: () => workspace,
    getElementById: () => target,
    addEventListener(name, handler) {listeners.set(name, handler);},
    createElement(tag) {
      const element = make();
      if (tag === 'dialog') element.controls = Object.fromEntries([
        'textarea', '#workspace-share-description', '#workspace-share-status',
        '[data-share-copy]', '[data-share-native]', '[data-share-email]', '[data-share-close]', 'input[value="website"]',
      ].map(selector => [selector, make()]));
      return element;
    },
  };
  const navigator = {};
  if (clipboard) navigator.clipboard = {writeText: async text => copied.push(text)};
  if (nativeShare) navigator.share = async data => {shared.push(data);return nativeShare(data);};
  const window = {
    PsychroApp: {},
    PsychroSharing: {
      getCurrentLink() {if (state.error) throw state.error;return state.url;},
      getWebsiteLink: () => 'https://example.test/', getShareTitle: () => 'Heating calculation',
    },
    addEventListener(name, handler, capture) {windowListeners.set(name, {handler, capture});},
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/share-controls.js'), 'utf8'), {
    window, document, navigator, clearTimeout, setTimeout,
  });
  const trigger = target.children[0], dialog = workspace.children[0];
  const field = dialog.controls.textarea, status = dialog.controls['#workspace-share-status'];
  return {state, copied, shared, target, workspace, originalFocus, document, trigger, dialog, field, status,
    control: selector => dialog.controls[selector],
    open() {trigger.fire('click');},
    website() {dialog.controls['input[value="website"]'].checked = true;dialog.fire('change', {target:{name:'workspace-share-scope'}});},
    key(key) {
      let prevented = false, stopped = false;
      const listener = windowListeners.get('keydown');
      listener.handler({key, preventDefault(){prevented=true;},stopImmediatePropagation(){stopped=true;}});
      return {prevented, stopped, capture:listener.capture};
    },
  };
}

test('copy and email regenerate the current calculation before sharing', async () => {
  const h = controls();h.open();
  assert.equal(h.field.value, h.state.url);
  h.state.url = 'https://example.test/#share=edited';
  await h.control('[data-share-copy]').fire('click');
  assert.deepEqual(h.copied, [h.state.url]);
  assert.match(h.status.textContent, /Link copied/);
  h.state.url = 'https://example.test/#share=latest';
  h.control('[data-share-email]').fire('click', {preventDefault(){assert.fail('Valid link should open email');}});
  const mail = new URL(h.control('[data-share-email]').href);
  assert.equal(mail.searchParams.get('subject'), 'Heating calculation');
  assert.ok(mail.searchParams.get('body').endsWith(h.state.url));
});

test('website sharing works when a calculation cannot be shared', async () => {
  const h = controls();h.state.error = new Error('Finish the current inputs.');h.open();
  assert.equal(h.field.value, '');
  assert.equal(h.control('[data-share-copy]').disabled, true);
  assert.equal(h.control('[data-share-email]').attributes.get('aria-disabled'), 'true');
  assert.equal(h.status.textContent, 'Finish the current inputs.');
  h.website();await h.control('[data-share-copy]').fire('click');
  assert.deepEqual(h.copied, ['https://example.test/']);
  assert.equal(h.control('[data-share-email]').attributes.has('aria-disabled'), false);
  assert.equal(new URL(h.control('[data-share-email]').href).searchParams.get('subject'), 'BuildVision Psychrometrics');
});

test('blocked clipboard selects the link, Escape restores focus, and Tab stays native', async () => {
  const h = controls({clipboard:false});h.open();
  assert.equal(h.control('[data-share-native]').hidden, true);
  await h.control('[data-share-copy]').fire('click');
  assert.equal(h.document.activeElement, h.field);
  assert.equal(h.field.selected, true);
  assert.match(h.status.textContent, /Copy the selected link/);
  assert.deepEqual(h.key('Tab'), {prevented:false,stopped:true,capture:true});
  assert.deepEqual(h.key('Escape'), {prevented:true,stopped:true,capture:true});
  assert.equal(h.dialog.open, false);
  assert.equal(h.document.activeElement, h.originalFocus);
  assert.equal(h.key('Escape').stopped, false);
});

test('native sharing uses current link, ignores cancellation, and falls back after errors', async () => {
  const h = controls({nativeShare:async()=>{throw Object.assign(new Error('Canceled'),{name:'AbortError'});}});
  h.open();assert.equal(h.control('[data-share-native]').hidden, false);
  await h.control('[data-share-native]').fire('click');
  assert.equal(h.shared[0].url, h.state.url);
  assert.equal(h.status.textContent, '');
  assert.equal(h.control('[data-share-native]').disabled, false);
  const failure = controls({nativeShare:async()=>{throw new Error('Unsupported');}});failure.open();
  await failure.control('[data-share-native]').fire('click');
  assert.equal(failure.field.selected, true);
  assert.match(failure.status.textContent, /Device sharing is unavailable/);
});
