/* Keep frequently used equation tools one click away. */
(() => {
  'use strict';
  const STORAGE_KEY = 'psychro.calculator-shortcuts.v1';
  const LIMIT = 4;
  const defaults = ['actual-cfm-heat-loads', 'specific-volume-and-airflow', 'adiabatic-air-mixing', 'enthalpy-from-temperature-humidity'];
  const shortLabels = {'actual-cfm-heat-loads':'CFM heat loads','specific-volume-and-airflow':'Airflow & density','adiabatic-air-mixing':'Air mixing','enthalpy-from-temperature-humidity':'Enthalpy'};
  let initialized = false;

  function readSaved() {
    try {
      const text = localStorage.getItem(STORAGE_KEY);
      if (!text || text.length > 10000) return null;
      const saved = JSON.parse(text);
      if (!saved || saved.version !== 1 || !Array.isArray(saved.favorites) || !Array.isArray(saved.recent)) return null;
      const clean = values => [...new Set(values.filter(value => typeof value === 'string' && /^[a-z0-9-]{1,100}$/.test(value)))].slice(0, LIMIT);
      return {favorites: clean(saved.favorites), recent: clean(saved.recent)};
    } catch { return null; }
  }

  function setup() {
    if (initialized || !window.PsychroApp || !window.PsychroCalculators) return;
    const content = document.querySelector('#workspace-drawer .context-drawer-content');
    if (!content) return;
    initialized = true;
    const api = window.PsychroApp, calculators = window.PsychroCalculators;
    const saved = readSaved();
    let favorites = saved?.favorites || [], recent = saved?.recent || [], defaultsPending = !saved;
    let selectedId = calculators.getSelectedId(), opening = false;
    const host = document.createElement('section');
    host.className = 'calculator-shortcuts';
    host.setAttribute('aria-label', 'Favorite and recent calculators');
    const top = document.createElement('div');
    top.className = 'calculator-shortcuts-heading';
    const title = document.createElement('h4');
    title.textContent = 'Quick access';
    const pin = document.createElement('button');
    pin.type = 'button';pin.className = 'calculator-shortcut-pin';
    pin.textContent = 'Pin calculator';
    top.append(title, pin);
    const lists = document.createElement('div');
    lists.className = 'calculator-shortcut-lists';
    const favoriteRow = createRow('Favorites'), recentRow = createRow('Recent');
    lists.append(favoriteRow.row, recentRow.row);
    host.append(top, lists);content.prepend(host);

    function createRow(label) {
      const row = document.createElement('div');row.className = 'calculator-shortcut-row';
      const caption = document.createElement('span');caption.className = 'calculator-shortcut-label';caption.textContent = label;
      const buttons = document.createElement('div');buttons.className = 'calculator-shortcut-buttons';
      buttons.setAttribute('role', 'group');buttons.setAttribute('aria-label', `${label} calculators`);
      row.append(caption, buttons);
      return {row, buttons};
    }
    function metadata() { return new Map(calculators.getEntries().map(entry => [entry.id, entry])); }
    function name(entry) { return String(entry.title || entry.name || entry.id).trim(); }
    function save() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify({version: 1, favorites, recent})); }
      catch { /* Session shortcuts remain usable when browser storage is unavailable. */ }
    }
    function renderRow(row, ids, entries, emptyMessage) {
      row.buttons.replaceChildren();
      for (const id of ids) {
        const entry = entries.get(id);if (!entry) continue;
        const button = document.createElement('button');button.type = 'button';
        button.dataset.shortcutCalculator = id;button.textContent = shortLabels[id] || name(entry);
        button.title = name(entry);button.setAttribute('aria-label', `Open ${name(entry)}`);
        button.setAttribute('aria-current', String(id === selectedId));
        row.buttons.append(button);
      }
      row.row.hidden = !row.buttons.childElementCount && !emptyMessage;
      if (!row.buttons.childElementCount && emptyMessage) {
        const note = document.createElement('span');note.className = 'calculator-shortcut-empty';note.textContent = emptyMessage;
        row.buttons.append(note);
      }
    }
    function render() {
      const entries = metadata();host.hidden = !entries.size;
      if (!entries.size) return;
      if (defaultsPending) {
        favorites = defaults.filter(id => entries.has(id)).slice(0, LIMIT);
        // Populate only from the actual published catalog.
        if (!favorites.length) favorites = [...entries.keys()].slice(0, Math.min(3, LIMIT));
        defaultsPending = false;save();
      }
      favorites = favorites.filter(id => entries.has(id));recent = recent.filter(id => entries.has(id));
      selectedId = calculators.getSelectedId() || selectedId;
      const selected = entries.get(selectedId), pinned = favorites.includes(selectedId);
      pin.disabled = !selected;pin.textContent = pinned ? 'Unpin calculator' : 'Pin calculator';
      pin.setAttribute('aria-pressed', String(pinned));
      pin.setAttribute('aria-label', selected ? `${pinned ? 'Unpin' : 'Pin'} ${name(selected)}` : 'Select a calculator to pin');
      pin.title = selected ? name(selected) : 'Select a calculator first';
      renderRow(favoriteRow, favorites, entries, 'Pin a calculator for quick access.');
      renderRow(recentRow, recent.filter(id => !favorites.includes(id)), entries);
    }
    pin.addEventListener('click', () => {
      const entries = metadata(), selected = entries.get(selectedId);if (!selected) return;
      if (favorites.includes(selectedId)) {
        favorites = favorites.filter(id => id !== selectedId);
        api.notify(`${name(selected)} unpinned.`);
      } else {
        const replaced = favorites.length >= LIMIT ? entries.get(favorites[favorites.length - 1]) : null;
        favorites = [selectedId, ...favorites.filter(id => id !== selectedId)].slice(0, LIMIT);
        api.notify(replaced ? `${name(selected)} pinned. Replaced ${name(replaced)}.` : `${name(selected)} pinned.`);
      }
      save();render();
    });
    lists.addEventListener('click', async event => {
      const button = event.target.closest('[data-shortcut-calculator]');
      if (!button || opening) return;
      opening = true;button.disabled = true;
      try { await calculators.open(button.dataset.shortcutCalculator); }
      catch (error) { api.notify(error.message || 'Could not open this calculator.'); }
      finally { opening = false;button.disabled = false; }
    });
    document.addEventListener('psychro:calculator-selected', event => {
      const id = event.detail?.id;
      if (!metadata().has(id)) return;
      selectedId = id;recent = [id, ...recent.filter(item => item !== id)].slice(0, LIMIT);
      save();render();
    });
    document.addEventListener('psychro:calculators-ready', render);
    document.addEventListener('psychro:drawer', render);
    render();
  }
  document.addEventListener('psychro:ready', setup);
  document.addEventListener('psychro:calculators-ready', setup);
  document.addEventListener('psychro:layout', setup);
  if (window.PsychroApp) setup();
})();
