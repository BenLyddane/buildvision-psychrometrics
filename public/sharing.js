/* Portable, versioned input links. Fragments keep inputs out of page requests. */
(() => {
  'use strict';
  const PREFIX = '#share=';
  const MAX_LENGTH = 48000;
  const properties = ['dry_bulb','wet_bulb','dew_point','relative_humidity','humidity_ratio','enthalpy','specific_volume','density'];
  const layers = ['grid','rh','enthalpy','wetbulb','volume','density','dewpoint'];
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const inputUnits = typeof window === 'undefined' ? require('./input-units.js') : window.PsychroInputUnits;
  const numeric = value => value === '' || inputUnits.isDecimal(value);
  const check = (condition, message = 'This calculation link is incomplete or invalid.') => { if (!condition) throw new Error(message); };
  const pair = (a, b) => properties.includes(a) && properties.includes(b) && a !== b && !([a,b].includes('dew_point') && [a,b].includes('humidity_ratio'));
  const pick = (source, keys) => Object.fromEntries(keys.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
  function safeTree(value, depth = 0) {
    check(depth <= 12);
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'string') { check(value.length <= 2000); return; }
    if (typeof value === 'number') { check(Number.isFinite(value)); return; }
    check(typeof value === 'object');
    check(Object.keys(value).length <= 100);
    for (const [key, child] of Object.entries(value)) {
      check(!['__proto__','prototype','constructor'].includes(key));
      safeTree(child, depth + 1);
    }
  }
  function unitMap(value) {
    check(object(value));
    check(Object.entries(value).every(([key, unit]) => key.length <= 64 && typeof unit === 'string' && unit.length <= 40));
  }
  function requestState(state) {
    check(object(state));
    const keys = Object.keys(state).filter(key => properties.includes(key) && state[key] != null);
    check(keys.length === 2 && pair(...keys));
    for (const key of keys) check(numeric(state[key]));
    if (state.label != null) check(typeof state.label === 'string' && state.label.length <= 64);
  }
  function recipe(value, units) {
    check(object(value) && value.units === units);
    requestState(value.initial);
    check(Array.isArray(value.steps) && value.steps.length >= 1 && value.steps.length <= 11);
    const numbers = ['target_dry_bulb','relative_humidity','efficiency','delta_humidity_ratio','sensible_effectiveness','latent_effectiveness','total_effectiveness','exhaust_flow_ratio','exhaust_volume_flow','purge_fraction','purge_volume_flow'];
    for (const step of value.steps) {
      check(object(step) && ['sensible','cooling_coil','evaporative','humidification','wheel'].includes(step.kind));
      if (step.label != null) check(typeof step.label === 'string' && step.label.length <= 64);
      for (const key of numbers) if (step[key] != null) check(numeric(step[key]));
      if (step.heat_source != null) check(step.heat_source === 'hot_gas_reheat');
      if (step.kind === 'wheel') {
        check(['dry','enthalpy'].includes(step.wheel_type));
        requestState(step.exhaust);
      }
    }
  }
  function workspace(value) {
    check(object(value) && value.version === 1 && ['SI','IP'].includes(value.units) && ['point','process'].includes(value.mode));
    check(Array.isArray(value.states) && value.states.length >= 1 && value.states.length <= 12);
    check(value.mode !== 'point' || value.states.length === 1);
    check(typeof value.preset === 'string' && /^[a-z0-9_-]{1,64}$/.test(value.preset));
    check(value.preset !== 'mixing' || value.mode === 'process' && [2,3].includes(value.states.length));
    for (const state of value.states) {
      check(object(state) && pair(state.firstProperty, state.property) && numeric(state.firstValue) && numeric(state.value));
      check(typeof state.label === 'string' && state.label.length <= 64);
      for (const key of ['firstUnit','secondUnit']) if (state[key] != null) check(typeof state[key] === 'string' && state[key].length <= 40);
    }
    check(Number.isInteger(value.selectedIndex) && value.selectedIndex >= 0 && value.selectedIndex < value.states.length);
    check(['pressure','elevation'].includes(value.atmosphereMode));
    for (const key of ['atmosphereValue','massFlow','mixingFraction']) check(numeric(value[key]));
    for (const key of ['conditionUnits','resultUnits']) if (value[key] != null) unitMap(value[key]);
    check(object(value.chartOptions) && Array.isArray(value.chartOptions.layers) && value.chartOptions.layers.length <= layers.length);
    check(value.chartOptions.layers.every(layer => layers.includes(layer)) && typeof value.chartOptions.show_logo === 'boolean');
    if (value.activeRecipe != null) {
      check(value.mode === 'process' && object(value.activeRecipe) && value.activeRecipe.endpoint === '/api/simulate');
      recipe(value.activeRecipe.inputs, value.units);
    }
    if (value.processDraft != null) { check(value.mode === 'process'); recipe(value.processDraft, value.units); }
    if (value.extras != null) {
      check(object(value.extras));
      const {airflow, mixingFlow, processFieldUnits} = value.extras;
      if (airflow != null) {
        check(object(airflow) && numeric(airflow.value) && ['CFM','L/s','m³/s','kg/s','lb/min'].includes(airflow.unit));
        check(Number.isInteger(Number(airflow.referenceIndex)) && Number(airflow.referenceIndex) >= 0 && Number(airflow.referenceIndex) < 12);
      }
      if (mixingFlow != null) {
        check(object(mixingFlow));
        for (const letter of ['A','B']) check(numeric(mixingFlow[`value${letter}`]) && ['CFM','L/s','m³/s','m³/h','kg/s','kg/h','lb/s','lb/min','lb/h'].includes(mixingFlow[`unit${letter}`]));
      }
      if (processFieldUnits != null) {
        check(Array.isArray(processFieldUnits) && processFieldUnits.length <= 11);
        processFieldUnits.forEach(value => { if (value !== null) unitMap(value); });
      }
    }
    // Only calculation inputs travel in links. Session baselines and result caches stay local.
    const snapshot = pick(value, ['version','units','mode','preset','states','selectedIndex','atmosphereMode','atmosphereValue','massFlow','mixingFraction','chartOptions','activeRecipe','processDraft','conditionUnits','resultUnits']);
    snapshot.extras = pick(value.extras || {}, ['airflow','mixingFlow','processFieldUnits']);
    return snapshot;
  }
  function validate(data) {
    check(object(data) && data.v === 1, 'This calculation link uses an unsupported format.');
    safeTree(data);
    const snapshot = workspace(data.workspace);
    check(['point','process','equations'].includes(data.tab));
    check(data.tab === 'equations' || data.tab === snapshot.mode);
    let calculator;
    if (data.calculator != null) {
      calculator = data.calculator;
      check(object(calculator) && typeof calculator.id === 'string' && /^[a-z0-9-]{1,100}$/.test(calculator.id));
      check(object(calculator.inputs) && Object.values(calculator.inputs).every(numeric));
      unitMap(calculator.input_units);
      unitMap(calculator.output_units || {});
      check(['SI','IP'].includes(calculator.output_system));
      if (calculator.state_pairs != null) {
        check(object(calculator.state_pairs));
        Object.values(calculator.state_pairs).forEach(values => check(Array.isArray(values) && values.length === 2 && pair(...values)));
      }
      if (calculator.wheel_points != null) {
        check(['dry-wheel','enthalpy-wheel'].includes(calculator.id) && object(calculator.wheel_points));
        check(Object.keys(calculator.wheel_points).length === 2 && ['supply','exhaust'].every(key => ['inlet','outlet'].includes(calculator.wheel_points[key])));
      }
      if (calculator.solve_for != null) check(typeof calculator.solve_for === 'string' && /^[a-z0-9_]{1,100}$/.test(calculator.solve_for));
    }
    return {v:1, workspace:snapshot, tab:data.tab, ...(calculator ? {calculator} : {})};
  }
  function encode(data) {
    const json = JSON.stringify(validate(data));
    const bytes = new TextEncoder().encode(json);
    check(bytes.length <= MAX_LENGTH * .75, 'This calculation is too large for a share link. Export the calculation data instead.');
    return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
  }
  function decode(token) {
    check(typeof token === 'string' && token.length > 0 && token.length <= MAX_LENGTH && /^[A-Za-z0-9_-]+$/.test(token));
    try {
      const bytes = Uint8Array.from(atob(token.replaceAll('-','+').replaceAll('_','/')), char => char.charCodeAt(0));
      return validate(JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes)));
    } catch (error) {
      if (error.message === 'This calculation link uses an unsupported format.') throw error;
      throw new Error('This calculation link is incomplete or invalid.');
    }
  }
  function websiteLink(href) {
    const url = new URL(href);
    check(['http:','https:'].includes(url.protocol));
    url.pathname = '/'; url.search = ''; url.hash = ''; url.username = ''; url.password = '';
    return url.href;
  }
  function createLink(href, data) { return `${websiteLink(href)}${PREFIX}${encode(data)}`; }
  function readLink(href) {
    const hash = new URL(href).hash;
    return hash.startsWith(PREFIX) ? decode(hash.slice(PREFIX.length)) : null;
  }
  const codec = {encode, decode, createLink, readLink, websiteLink, validate};
  if (typeof document === 'undefined') { if (typeof module !== 'undefined') module.exports = codec; return; }

  // Capture before other modules can rewrite an equation navigation hash.
  const initialLink = location.href;
  let api, restored = false, restoreRevision = 0, pendingCalculator = false, applying = false;
  function currentData() {
    check(api, 'The calculator is still loading. Try again in a moment.');
    const tab = api.getActiveTab();
    const showingCalculator = tab === 'equations' || !document.getElementById('workspace-drawer')?.hidden;
    const calculator = showingCalculator ? window.PsychroEducation?.calculators?.getShareState?.() : null;
    check(tab !== 'equations' || calculator, 'Choose an equation calculator before sharing its inputs.');
    return {v:1, workspace:api.getSnapshot(), tab, ...(calculator ? {calculator} : {})};
  }
  async function restore(href) {
    const revision = ++restoreRevision;
    pendingCalculator = false;
    let data;
    try { data = readLink(href); }
    catch (error) { api.notify(`${error.message} Ask the sender to copy a new link.`); return; }
    if (!data) return;
    try {
      applying = true;
      try { api.applySnapshot(data.workspace, {label:'Open shared calculation', record:false}); }
      finally { applying = false; }
      if (data.calculator || data.tab === 'equations') {
        pendingCalculator = true;
        await window.PsychroEducation?.ready;
        if (revision !== restoreRevision) return;
        pendingCalculator = false;
        if (data.tab === 'equations') document.dispatchEvent(new CustomEvent('psychro-open-equations'));
        if (data.calculator) await window.PsychroCalculators.open(data.calculator.id, {...data.calculator, system:data.calculator.output_system, updateHash:false});
      }
      if (revision === restoreRevision) api.notify('Shared inputs loaded. You can edit this calculation.');
    } catch (error) { api.notify(`Unable to open the shared calculation. ${error.message}`); }
    finally { if (revision === restoreRevision) pendingCalculator = false; }
  }
  window.PsychroSharing = {...codec,
    getCurrentLink:() => createLink(location.href, currentData()),
    getWebsiteLink:() => websiteLink(location.href),
    getShareTitle:() => api?.getActiveTab() === 'equations' ? 'HVAC calculation | BuildVision Psychrometrics' : 'Psychrometric calculation | BuildVision',
  };
  function mount() {
    if (restored || !window.PsychroApp) return;
    restored = true; api = window.PsychroApp;
    // A delayed catalog must never take over after the recipient starts working.
    const cancelPending = () => {
      if (!pendingCalculator || applying) return;
      pendingCalculator = false; restoreRevision++;
    };
    for (const name of ['psychro:beforechange','psychro:tab-change','input','change']) document.addEventListener(name, cancelPending);
    void restore(initialLink);
    window.addEventListener('hashchange', () => { void restore(location.href); });
  }
  document.addEventListener('psychro:ready', mount);
  mount();
})();
