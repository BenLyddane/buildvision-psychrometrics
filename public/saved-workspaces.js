/* Local calculation drafts and reusable setups. */
(() => {
  'use strict';
  const STORAGE_KEY = 'psychro.saved-workspaces.v1';
  const MAX_SETUPS = 8;
  let initialized = false;
  const clone = value => JSON.parse(JSON.stringify(value));
  const validSnapshot = value => value && value.version === 1 && ['SI', 'IP'].includes(value.units) &&
    ['point', 'process'].includes(value.mode) && Array.isArray(value.states) && value.states.length > 0 && value.states.length <= 12;
  // Ignore selection and equivalent numeric representations when detecting edits.
  function snapshotKey(snapshot) {
    const numericKeys = new Set(['firstValue', 'value', 'atmosphereValue', 'massFlow', 'mixingFraction', 'valueA', 'valueB', 'referenceIndex']);
    function normalize(value, key) {
      if (key === 'selectedIndex' || key === 'version') return undefined;
      if (Array.isArray(value)) { const items = value.map(item => normalize(item)); return key === 'layers' ? items.sort() : items; }
      if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
        .map(name => [name, normalize(value[name], name)]).filter(([, item]) => item !== undefined));
      if ((typeof value === 'number' || numericKeys.has(key) && typeof value === 'string' && value.trim() !== '') && Number.isFinite(Number(value))) return Number(Number(value).toPrecision(11));
      return value;
    }
    return JSON.stringify(normalize(snapshot));
  }
  const focusCheckpoint = label => label === 'Edit inputs' || label === 'Edit process airflow';
  const readableDate = value => {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'}) : '';
  };
  function readStore() {
    try {
      const text = localStorage.getItem(STORAGE_KEY);
      if (!text || text.length > 1500000) return {};
      const value = JSON.parse(text);
      return value?.version === 1 ? value : {};
    } catch { return {}; }
  }
  function mount() {
    if (initialized || !window.PsychroApp || !document.getElementById('workspace-actions')) return;
    initialized = true;
    const api = window.PsychroApp;
    const persisted = readStore();
    const store = {
      version:1,
      draft:validSnapshot(persisted.draft?.snapshot) ? persisted.draft : null,
      setups:Array.isArray(persisted.setups) ? persisted.setups.filter(item => typeof item?.id === 'string' && typeof item.name === 'string' && validSnapshot(item.snapshot)).slice(0, MAX_SETUPS) : [],
      locations:Array.isArray(persisted.locations) ? persisted.locations.filter(item => typeof item?.id === 'string' && typeof item.name === 'string').slice(0, 5) : [],
      preferences:persisted.preferences && typeof persisted.preferences === 'object' ? persisted.preferences : null,
      remember:persisted.remember !== false
    };
    let pendingDraft = store.draft;
    let sessionStarted = false;
    let storageAvailable = true;
    let saveTimer;
    let pendingCheckpoint = null;
    let restoringPreferences = false;
    let preferencePair = store.remember ? store.preferences?.pair : null;
    const el = (tag, className, text) => {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text != null) element.textContent = text;
      return element;
    };
    const button = (text, title) => {
      const element = el('button', 'saved-workspace-button', text);
      element.type = 'button';
      if (title) element.title = title;
      return element;
    };
    const group = el('div', 'saved-workspace-actions');
    const resume = button('Resume', 'Resume your last calculation');
    resume.classList.add('saved-workspace-resume');
    const menu = el('details', 'saved-workspace-menu');
    const summary = el('summary', 'saved-workspace-button', 'Saved');
    const panel = el('div', 'saved-workspace-panel');
    panel.setAttribute('aria-label', 'Saved calculations');
    const heading = el('div', 'saved-workspace-heading');
    heading.append(el('strong', '', 'Your calculations'));
    const fresh = button('New', 'Start a new calculation');
    heading.append(fresh);
    const draftNote = el('p', 'saved-workspace-note');
    const saveForm = el('form', 'saved-workspace-save');
    const name = el('input');
    name.type = 'text'; name.maxLength = 60; name.placeholder = 'Name this setup';
    name.setAttribute('aria-label', 'Setup name');
    const save = button('Save'); save.type = 'submit';
    saveForm.append(name, save);
    const savedList = el('div', 'saved-workspace-list');
    savedList.setAttribute('aria-label', 'Saved setups');
    const locationSection = el('section', 'saved-workspace-locations');
    locationSection.append(el('h3', '', 'Recent locations'));
    const locationList = el('div', 'saved-workspace-list');
    locationSection.append(locationList);
    const preferenceLabel = el('label', 'saved-workspace-preference');
    const preferenceInput = el('input'); preferenceInput.type = 'checkbox'; preferenceInput.checked = store.remember;
    preferenceLabel.append(preferenceInput, el('span', '', 'Remember units, input pair, and chart layers'));
    const feedback = el('p', 'saved-workspace-feedback'); feedback.setAttribute('role', 'status');
    panel.append(heading, draftNote, saveForm, savedList, locationSection, preferenceLabel, feedback);
    menu.append(summary, panel); group.append(resume, menu);
    document.getElementById('workspace-actions').append(group);

    function persist() {
      try {
        const serialized = JSON.stringify(store);
        if (serialized.length > 1500000) throw new Error('Storage limit');
        localStorage.setItem(STORAGE_KEY, serialized);
        storageAvailable = true;
        return true;
      } catch {
        storageAvailable = false;
        feedback.textContent = 'Browser storage is unavailable. Setups stay available for this visit.';
        return false;
      }
    }
    function remember(snapshot) {
      if (!store.remember) return;
      const selected = snapshot.states[snapshot.selectedIndex] || snapshot.states[0];
      store.preferences = {units:snapshot.units, chartOptions:clone(snapshot.chartOptions), pair:[selected.firstProperty, selected.property]};
    }
    function startSession() {
      sessionStarted = true; preferencePair = null; pendingDraft = null; pendingCheckpoint = null; resume.hidden = true;
    }
    function writeDraft() {
      clearTimeout(saveTimer);
      if (!sessionStarted) return;
      const snapshot = api.getSnapshot();
      if (!validSnapshot(snapshot)) return;
      store.draft = {snapshot, updatedAt:Date.now()};
      remember(snapshot); persist();
      draftNote.textContent = storageAvailable ? 'Current calculation is saved in this browser.' : 'Current calculation is kept for this visit.';
    }
    function scheduleDraft() {
      if (!sessionStarted) return;
      clearTimeout(saveTimer); saveTimer = setTimeout(writeDraft, 400);
    }
    function detectMutation(snapshot) {
      if (!restoringPreferences && !sessionStarted && pendingCheckpoint && !pendingCheckpoint.focusOnly && pendingCheckpoint.key !== snapshotKey(snapshot || api.getSnapshot())) startSession();
    }
    function restore(snapshot, label) {
      try {
        api.applySnapshot(clone(snapshot), {label});
        startSession(); writeDraft(); menu.open = false;
        window.PsychroWorkspace?.showEditor();
        api.notify(label);
      } catch (error) {
        feedback.textContent = error.message || 'This saved setup could not be restored.';
      }
    }
    function render() {
      resume.hidden = !pendingDraft;
      if (pendingDraft) resume.title = `Resume calculation from ${readableDate(pendingDraft.updatedAt)}`;
      draftNote.textContent = pendingDraft ? `Last calculation: ${readableDate(pendingDraft.updatedAt)}. Resume to continue.` : 'Edits are saved automatically in this browser.';
      savedList.replaceChildren();
      if (!store.setups.length) savedList.append(el('p', 'saved-workspace-empty', 'Save frequently used conditions for one-click access.'));
      for (const item of store.setups) {
        const row = el('div', 'saved-workspace-row');
        const load = button(item.name);
        load.classList.add('saved-workspace-load');
        load.title = `${item.snapshot.mode === 'process' ? 'Process' : 'Air state'} · ${item.snapshot.units} · ${readableDate(item.updatedAt)}`;
        load.addEventListener('click', () => restore(item.snapshot, `Loaded ${item.name}`));
        const remove = button('Remove', `Remove saved setup ${item.name}`);
        remove.classList.add('saved-workspace-remove');
        remove.setAttribute('aria-label', `Remove saved setup ${item.name}`);
        remove.addEventListener('click', () => {
          store.setups = store.setups.filter(saved => saved.id !== item.id); persist(); render();
          feedback.textContent = `Removed ${item.name}.`;
          summary.focus();
        });
        row.append(load, remove); savedList.append(row);
      }
      locationSection.hidden = store.locations.length === 0;
      locationList.replaceChildren();
      for (const location of store.locations) {
        const load = button(location.name); load.classList.add('saved-workspace-location');
        load.title = location.region || location.name;
        load.addEventListener('click', async () => {
          api.checkpoint('Apply recent location'); menu.open = false;
          await api.selectLocation(location.id); scheduleDraft();
          window.PsychroWorkspace?.showEditor();
        });
        locationList.append(load);
      }
    }
    resume.addEventListener('click', () => { if (pendingDraft) restore(pendingDraft.snapshot, 'Resumed last calculation'); });
    fresh.addEventListener('click', () => {
      api.startNew(); startSession(); writeDraft(); menu.open = false;
      window.PsychroWorkspace?.showEditor(); api.notify('New calculation');
    });
    saveForm.addEventListener('submit', event => {
      event.preventDefault();
      const title = name.value.trim();
      if (!title) { name.setCustomValidity('Enter a name for this setup.'); name.reportValidity(); return; }
      const snapshot = api.getSnapshot();
      const existing = store.setups.find(item => item.name.toLowerCase() === title.toLowerCase());
      const item = {id:existing?.id || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`, name:title, snapshot, updatedAt:Date.now()};
      store.setups = [item, ...store.setups.filter(saved => saved.id !== item.id)].slice(0, MAX_SETUPS);
      startSession(); writeDraft(); render(); name.value = '';
      feedback.textContent = `${title} saved${storageAvailable ? (existing ? ' with current conditions' : '') : ' for this visit'}.`;
    });
    name.addEventListener('input', () => name.setCustomValidity(''));
    preferenceInput.addEventListener('change', () => {
      store.remember = preferenceInput.checked;
      if (store.remember) remember(api.getSnapshot()); else store.preferences = null;
      persist();
    });
    document.addEventListener('pointerdown', event => { if (menu.open && !menu.contains(event.target)) menu.open = false; });
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); menu.open = false; summary.focus(); }
    });
    document.addEventListener('input', event => {
      if (event.target.matches('#state-inputs input[data-field], #atmosphere-value, #mass-flow, #mixing-fraction, [data-mixing-value], #process-airflow-value')) startSession();
    }, true);
    document.addEventListener('change', event => {
      if (event.target.matches('[data-chart-layer], #chart-logo, #pressure-mode')) startSession();
    }, true);
    document.addEventListener('click', event => {
      if (!sessionStarted && event.target.closest('[data-layer-preset]')) pendingCheckpoint = {key:snapshotKey(api.getSnapshot()), focusOnly:false};
    }, true);
    api.on('beforechange', ({snapshot, label}) => {
      if (!sessionStarted && !restoringPreferences) pendingCheckpoint = {key:snapshotKey(snapshot || api.getSnapshot()), focusOnly:focusCheckpoint(label)};
    });
    api.on('change', ({snapshot} = {}) => {
      if (restoringPreferences) return;
      detectMutation(snapshot);
      scheduleDraft();
    });
    api.on('selection', scheduleDraft);
    api.on('location', ({location}) => {
      if (!location?.id || !location.name) return;
      store.locations = [{id:String(location.id), name:String(location.name).slice(0,100), region:[location.region,location.country].filter(Boolean).join(', ')}, ...store.locations.filter(item => item.id !== location.id)].slice(0,5);
      persist(); render();
    });
    api.on('result', ({result, snapshot}) => {
      detectMutation(snapshot);
      if (preferencePair && !sessionStarted) {
        const pair = preferencePair; preferencePair = null;
        const selected = snapshot.states[snapshot.selectedIndex] || snapshot.states[0];
        const solved = result.states[snapshot.selectedIndex] || result.states[0];
        if (pair.length === 2 && pair[0] !== pair[1] && (pair[0] !== selected.firstProperty || pair[1] !== selected.property) &&
            Number.isFinite(solved?.[pair[0]]) && Number.isFinite(solved?.[pair[1]])) {
          const next = clone(snapshot);
          next.states[next.selectedIndex] = {...selected, firstProperty:pair[0], firstValue:solved[pair[0]], property:pair[1], value:solved[pair[1]]};
          restoringPreferences = true;
          try { api.applySnapshot(next, {record:false}); } catch { /* Ignore old or incompatible preferences. */ }
          finally { restoringPreferences = false; pendingCheckpoint = null; }
        }
      }
      scheduleDraft();
    });
    window.addEventListener('pagehide', writeDraft);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') writeDraft(); });
    render();

    // Preserve physical values while restoring display preferences on a new visit.
    if (store.remember && store.preferences) {
      const preferences = store.preferences;
      const snapshot = api.getSnapshot();
      const next = clone(snapshot);
      if (['IP','SI'].includes(preferences.units) && preferences.units !== snapshot.units) {
        next.units = preferences.units;
        next.extras.airflow = window.PsychroFlow.defaultConfig(next.units);
        next.states = snapshot.states.map(state => ({...state,
          firstValue:api.convertProperty(state.firstValue, state.firstProperty, snapshot.units, next.units),
          value:api.convertProperty(state.value, state.property, snapshot.units, next.units)}));
        const units = window.PsychroInputUnits;
        if (units) {
          next.atmosphereValue = String(units.convert(snapshot.atmosphereValue, snapshot.atmosphereMode, units.nativeUnit(snapshot.atmosphereMode, snapshot.units), units.nativeUnit(snapshot.atmosphereMode, next.units)));
          if (snapshot.massFlow !== '') next.massFlow = String(units.convert(snapshot.massFlow, 'mass_flow', units.nativeUnit('mass_flow', snapshot.units), units.nativeUnit('mass_flow', next.units)));
        } else {
          next.atmosphereValue = String(Number(snapshot.atmosphereValue) * (snapshot.atmosphereMode === 'pressure' ? (next.units === 'SI' ? 6.894757293168 : 1/6.894757293168) : (next.units === 'SI' ? .3048 : 1/.3048)));
          if (snapshot.massFlow !== '') next.massFlow = String(Number(snapshot.massFlow) * (next.units === 'SI' ? 1/132.277357 : 132.277357));
        }
      }
      if (Array.isArray(preferences.chartOptions?.layers)) next.chartOptions = clone(preferences.chartOptions);
      if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
        restoringPreferences = true;
        try { api.applySnapshot(next, {record:false}); } catch { /* Keep current inputs if preferences are obsolete. */ }
        finally { restoringPreferences = false; pendingCheckpoint = null; }
      }
    }
  }
  document.addEventListener('psychro:ready', mount);
  document.addEventListener('psychro:layout', mount);
  if (window.PsychroApp) mount();
})();
