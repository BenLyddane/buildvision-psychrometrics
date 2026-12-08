/* Workspace-level undo leaves the browser's text editing history intact. */
(() => {
  'use strict';
  const LIMIT = 30;
  const copy = value => JSON.parse(JSON.stringify(value));
  let mounted = false;

  function signature(snapshot) {
    const value = copy(snapshot);
    delete value.selectedIndex;
    // The form can return numeric strings while the solver returns numbers.
    const numeric = item => item === '' || item == null ? item : Number.isFinite(Number(item)) ? Number(item) : item;
    for (const state of value.states || []) {
      state.firstValue = numeric(state.firstValue);
      state.value = numeric(state.value);
    }
    for (const key of ['atmosphereValue', 'massFlow', 'mixingFraction']) value[key] = numeric(value[key]);
    const stable = item => Array.isArray(item) ? item.map(stable) : item && typeof item === 'object'
      ? Object.fromEntries(Object.keys(item).sort().filter(key => item[key] !== undefined).map(key => [key, stable(item[key])]))
      : item;
    return JSON.stringify(stable(value));
  }

  function mount() {
    const api = window.PsychroApp, target = document.getElementById('workspace-actions');
    if (mounted || !api || !target) return;
    mounted = true;
    const undoStack = [], redoStack = [];
    let pending = null, replaying = false;
    const group = document.createElement('div');
    group.className = 'workspace-history';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Calculation history');
    const undo = document.createElement('button'), redo = document.createElement('button');
    for (const [button, text] of [[undo, 'Undo'], [redo, 'Redo']]) {
      button.type = 'button';
      button.className = 'workspace-history-button';
      button.textContent = text;
      group.append(button);
    }
    undo.id = 'workspace-undo';
    redo.id = 'workspace-redo';
    undo.setAttribute('aria-keyshortcuts', 'Control+Z Meta+Z');
    redo.setAttribute('aria-keyshortcuts', 'Control+Shift+Z Meta+Shift+Z Control+Y');
    target.prepend(group);

    function push(stack, entry) {
      if (stack.at(-1)?.key !== entry.key) stack.push(entry);
      if (stack.length > LIMIT) stack.splice(0, stack.length - LIMIT);
    }
    function commit(snapshot) {
      if (!pending || signature(snapshot) === pending.key) return;
      push(undoStack, pending);
      redoStack.length = 0;
      pending = null;
    }
    function refresh() {
      const currentKey = signature(api.getSnapshot());
      while (undoStack.at(-1)?.key === currentKey) undoStack.pop();
      while (redoStack.at(-1)?.key === currentKey) redoStack.pop();
      for (const [button, verb, entry, shortcut] of [
        [undo, 'Undo', undoStack.at(-1), 'Ctrl/Cmd+Z'],
        [redo, 'Redo', redoStack.at(-1), 'Ctrl/Cmd+Shift+Z'],
      ]) {
        button.disabled = replaying || !entry;
        const label = entry ? `${verb}: ${entry.label}` : `${verb}: no changes`;
        button.setAttribute('aria-label', label);
        button.title = `${label} (${shortcut})`;
      }
    }
    function restore(direction) {
      if (replaying) return false;
      const current = api.getSnapshot();
      commit(current);
      pending = null;
      refresh();
      const source = direction === 'undo' ? undoStack : redoStack;
      const destination = direction === 'undo' ? redoStack : undoStack;
      const entry = source.pop();
      if (!entry) return false;
      replaying = true;
      try {
        api.applySnapshot(copy(entry.snapshot), {record: false, label: entry.label});
        push(destination, {snapshot: copy(current), key: signature(current), label: entry.label});
        api.notify(`${direction === 'undo' ? 'Undid' : 'Redid'}: ${entry.label.toLowerCase()}.`);
      } catch (error) {
        source.push(entry);
        api.notify(error.message || 'This change could not be restored.');
      } finally {
        replaying = false;
        refresh();
      }
      return true;
    }
    api.on('beforechange', ({label, snapshot}) => {
      if (replaying) return;
      const current = snapshot || api.getSnapshot();
      commit(current);
      pending = {snapshot: copy(current), key: signature(current), label: String(label || 'Edit calculation')};
      refresh();
    });
    api.on('change', ({snapshot} = {}) => {
      if (replaying) return;
      commit(snapshot || api.getSnapshot());
      refresh();
    });
    api.on('result', () => { if (!replaying) refresh(); });
    undo.addEventListener('click', () => restore('undo'));
    redo.addEventListener('click', () => restore('redo'));
    document.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      const element = event.target instanceof Element ? event.target : document.activeElement;
      if (element?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="spinbutton"]')) return;
      const key = event.key.toLowerCase();
      const direction = key === 'z' ? event.shiftKey ? 'redo' : 'undo' : key === 'y' && event.ctrlKey && !event.metaKey ? 'redo' : null;
      if (direction && restore(direction)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }, true);
    refresh();
  }
  document.addEventListener('psychro:ready', mount, {once: true});
  document.addEventListener('psychro:layout', mount);
  if (window.PsychroApp) mount();
})();
