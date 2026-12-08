/* Process airflow uses the actual specific volume of its selected air state. */
(() => {
  'use strict';
  const KG_S_TO_LB_MIN = 132.27735731092654;
  const M3_S_TO_CFM = 2118.880003289315;
  const M3_KG_TO_FT3_LB = 16.01846337396014;
  const FLOW_UNITS = ['CFM', 'L/s', 'm³/s', 'kg/s', 'lb/min'];
  const volumeFactors = {'CFM': 1 / M3_S_TO_CFM, 'L/s': .001, 'm³/s': 1};
  const isVolume = unit => Object.hasOwn(volumeFactors, unit);
  function defaultConfig(system) {
    if (!['SI', 'IP'].includes(system)) throw new Error('Choose SI or IP units.');
    return {value: system === 'IP' ? '2000' : '1000', unit: system === 'IP' ? 'CFM' : 'L/s', referenceIndex: 0};
  }
  function configFor(snapshot) {
    const saved = snapshot.extras?.airflow;
    if (saved && typeof saved === 'object') return {value: saved.value ?? '', unit: saved.unit, referenceIndex: saved.referenceIndex ?? 0};
    // Existing snapshots and imported calculations retain their exact mass flow.
    return {value: snapshot.massFlow ?? '', unit: snapshot.units === 'IP' ? 'lb/min' : 'kg/s', referenceIndex: 0};
  }
  function positive(value, label = 'Airflow') {
    const number = !['number', 'string'].includes(typeof value) || (typeof value === 'string' && !value.trim()) ? NaN : Number(value);
    if (!Number.isFinite(number) || number <= 0) throw new Error(`${label} must be greater than zero.`);
    return number;
  }
  function validateUnit(unit) {
    if (!FLOW_UNITS.includes(unit)) throw new Error('Choose a supported airflow unit.');
  }
  function volumeSI(state, system) {
    if (!['SI', 'IP'].includes(system)) throw new Error('Choose SI or IP units.');
    return positive(state?.specific_volume, 'Reference-state specific volume') / (system === 'IP' ? M3_KG_TO_FT3_LB : 1);
  }
  function massKgS(value, unit, state, system) {
    validateUnit(unit);
    const flow = positive(value);
    if (unit === 'kg/s') return flow;
    if (unit === 'lb/min') return positive(flow / KG_S_TO_LB_MIN, 'Dry-air mass flow');
    return positive(flow * volumeFactors[unit] / volumeSI(state, system), 'Dry-air mass flow');
  }
  function flowFromMass(mass, unit, state, system) {
    validateUnit(unit);
    mass = positive(mass, 'Dry-air mass flow');
    if (unit === 'kg/s') return mass;
    if (unit === 'lb/min') return positive(mass * KG_S_TO_LB_MIN);
    return positive(mass * volumeSI(state, system) / volumeFactors[unit]);
  }
  function convertFlow(value, from, to, state, system) {
    validateUnit(from);validateUnit(to);
    const flow = positive(value);
    if (from === to) return flow;
    if (isVolume(from) && isVolume(to)) return positive(flow * volumeFactors[from] / volumeFactors[to]);
    return flowFromMass(massKgS(flow, from, state, system), to, state, system);
  }
  function referenceIndex(config, count) {
    const index = Number(config.referenceIndex);
    return Math.max(0, Math.min(Math.max(0, count - 1), Number.isInteger(index) ? index : 0));
  }
  function firstWheelIndex(steps, {absoluteOnly = false} = {}) {
    return (Array.isArray(steps) ? steps : []).findIndex(step => step.kind === 'wheel' && (!absoluteOnly || step.exhaust_volume_flow != null || step.purge_fraction > 0 || step.purge_volume_flow > 0));
  }
  async function requestJson(endpoint, payload, signal) {
    const response = await fetch(endpoint, {method: 'POST', headers: {'Content-Type': 'application/json'}, signal, body: JSON.stringify(payload)});
    let result;
    try { result = await response.json(); } catch { throw new Error('Unable to read the airflow reference state. Please try again.'); }
    if (!response.ok) {
      if(typeof window!=='undefined'&&window.PsychroValidation)throw window.PsychroValidation.fromResponse(result);
      const detail = result.detail || result.error || 'Unable to calculate the airflow reference state.';
      throw new Error(Array.isArray(detail) ? detail.map(item => item.msg || String(item)).join(' ') : typeof detail === 'string' ? detail : JSON.stringify(detail));
    }
    return result;
  }
  async function prepareFlowRequest(config, body, endpoint, signal, request = requestJson) {
    const payload = {...body};
    if (endpoint === '/api/mix') return payload;
    const flowError=(message,path=['dry_air_mass_flow'])=>Object.assign(new Error(message),{issues:[{path,message}]});
    try{validateUnit(config.unit);}catch(error){throw flowError(error.message);}
    if (!['SI', 'IP'].includes(payload.units)) throw new Error('Choose SI or IP units.');
    const absoluteWheel = endpoint === '/api/simulate' ? firstWheelIndex(payload.steps, {absoluteOnly: true}) : -1;
    delete payload.dry_air_mass_flow;
    if (String(config.value ?? '').trim() === '') {
      if (absoluteWheel >= 0) throw flowError('Enter supply airflow before calculating a wheel with actual exhaust airflow or purge.');
      return payload;
    }
    try{positive(config.value);}catch(error){throw flowError(error.message);}
    let state, system = payload.units;
    if (isVolume(config.unit)) {
      const conditions = {units: payload.units};
      if (payload.pressure != null) conditions.pressure = payload.pressure;
      else if (payload.elevation != null) conditions.elevation = payload.elevation;
      let solved;
      if (endpoint === '/api/simulate' && payload.initial) {
        const index = referenceIndex(config, (payload.steps?.length || 0) + 1);
        if (absoluteWheel >= 0 && index > absoluteWheel) throw flowError('Choose the entering air or a state before the wheel as the supply airflow reference. A state after a wheel with actual exhaust airflow depends on the supply flow.',['airflow_reference']);
        if (index === 0) {
          try {solved = await request('/api/calculate', {...conditions, states: [payload.initial]}, signal);}
          catch(error){if(error.issues)error.issues=error.issues.map(issue=>({...issue,path:issue.path?.[0]==='states'?['initial',...issue.path.slice(2)]:issue.path}));throw error;}
          state = solved.states?.[0];
        } else {
          solved = await request('/api/simulate', {...payload, steps: payload.steps.slice(0, index)}, signal);
          state = solved.states?.[index];
        }
      } else if (endpoint === '/api/calculate' && payload.states?.length) {
        const index = referenceIndex(config, payload.states.length);
        try {solved = await request('/api/calculate', {...conditions, states: [payload.states[index]]}, signal);}
        catch(error){if(error.issues)error.issues=error.issues.map(issue=>({...issue,path:issue.path?.[0]==='states'?['states',index,...issue.path.slice(2)]:issue.path}));throw error;}
        state = solved.states?.[0];
      } else throw flowError('Choose an air state for the airflow reference.',['airflow_reference']);
      system = solved.units?.system || payload.units;
    }
    const massSI = massKgS(config.value, config.unit, state, system);
    if (!Number.isFinite(massSI) || massSI > 1_000_000) throw flowError('Airflow exceeds the calculation limit. Enter a smaller flow.');
    payload.dry_air_mass_flow = massSI * (payload.units === 'IP' ? KG_S_TO_LB_MIN : 1);
    return payload;
  }
  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined') module.exports = {defaultConfig, configFor, isVolume, firstWheelIndex, massKgS, flowFromMass, convertFlow, prepareFlowRequest, KG_S_TO_LB_MIN, M3_S_TO_CFM, M3_KG_TO_FT3_LB};
    return;
  }
  const inputNumber = value => String(value);
  const format = (value, digits = 2) => Number(value).toLocaleString('en-US', {maximumFractionDigits: Math.min(digits, 2)});
  let api, host, valueInput, unitInput, referenceInput, status, loadSummary, timer;
  const active = snapshot => snapshot.mode === 'process' && snapshot.preset !== 'mixing';
  function setStatus(message, error = false) {
    if (!status) return;
    status.textContent = message;status.classList.toggle('is-error', error);
  }
  function save(config, label) {
    if (label) api.checkpoint(label);
    api.invalidate();
    api.setExtra('airflow', config);
    loadSummary.textContent = 'Updating loads…';
    setStatus('');
    clearTimeout(timer);
    // Immediately invalidate old loads, then let the app own request cancellation.
    api.refresh();
  }
  function setup() {
    if (api) return;
    const current = window.PsychroApp;
    const mount = document.getElementById('workspace-context-actions');
    if (!current || !mount) return;
    api = current;
    host = document.createElement('section');host.id = 'process-airflow';host.className = 'process-airflow';host.hidden = true;
    host.setAttribute('aria-label', 'Process airflow and heat load');
    host.innerHTML = `<div class="process-airflow-row"><label for="process-airflow-value">Airflow</label><div class="process-airflow-entry"><input id="process-airflow-value" type="number" inputmode="decimal" min="0" step="any" placeholder="Optional" aria-describedby="process-airflow-status"><select id="process-airflow-unit" aria-label="Airflow unit">${FLOW_UNITS.map(unit => `<option value="${unit}">${unit}</option>`).join('')}</select></div><label class="process-airflow-reference" for="process-airflow-reference"><span>at</span><select id="process-airflow-reference" aria-label="Airflow reference state"></select></label><output class="process-airflow-load" aria-live="polite"></output></div><p id="process-airflow-status" class="process-airflow-status" role="status"></p>`;
    mount.append(host);
    document.body.classList.add('has-direct-airflow');
    valueInput = host.querySelector('#process-airflow-value');unitInput = host.querySelector('#process-airflow-unit');
    referenceInput = host.querySelector('#process-airflow-reference');status = host.querySelector('#process-airflow-status');loadSummary = host.querySelector('.process-airflow-load');
    valueInput.addEventListener('focus', () => api.checkpoint('Edit process airflow'));
    valueInput.addEventListener('input', () => {
      valueInput.setCustomValidity('');
      const config = {...configFor(api.getSnapshot()), value: valueInput.value};
      if (valueInput.validity.badInput) {setStatus('Enter a number for airflow.', true);config.value = 'invalid';}
      save(config);
    });
    valueInput.addEventListener('blur', () => window.PsychroInputUnits.setDisplayValue(valueInput, configFor(api.getSnapshot()).value));
    unitInput.addEventListener('change', () => {
      const snapshot = api.getSnapshot(), config = configFor(snapshot), next = unitInput.value;
      try {
        let value = config.value;
        if (String(value).trim()) {
          const result = api.isFresh() ? api.getResult() : null;
          const state = result?.states?.[referenceIndex(config, result.states.length)];
          if (!state && isVolume(config.unit) !== isVolume(next)) throw new Error('Complete the air conditions before switching between volume and mass flow.');
          value = inputNumber(convertFlow(value, config.unit, next, state, result?.units?.system || snapshot.units));
        }
        save({...config, unit: next, value}, 'Change airflow unit');
      } catch (error) {unitInput.value = config.unit;setStatus(error.message, true);}
    });
    referenceInput.addEventListener('change', () => save({...configFor(api.getSnapshot()), referenceIndex: Number(referenceInput.value)}, 'Change airflow reference'));
    api.on('change', ({snapshot}) => render(snapshot));
    api.on('inputs', ({snapshot}) => render(snapshot));
    api.on('result', ({result, snapshot}) => {
      if (active(snapshot) && !snapshot.extras?.airflow && result.dry_air_mass_flow > 0 && result.states?.[0]) {
        const unit = snapshot.units === 'IP' ? 'CFM' : 'L/s';
        const mass = result.dry_air_mass_flow / (result.units.system === 'IP' ? KG_S_TO_LB_MIN : 1);
        // Initialize once using the calculated state, never replace saved flow settings.
        api.setExtra('airflow', {value: inputNumber(flowFromMass(mass, unit, result.states[0], result.units.system)), unit, referenceIndex: 0});
        snapshot = api.getSnapshot();
      }
      render(snapshot);renderSummary(result, snapshot);
    });
    render(api.getSnapshot());
    if (api.isFresh()) renderSummary(api.getResult(), api.getSnapshot());
  }
  function render(snapshot) {
    if (!host) return;
    const visible = active(snapshot);host.hidden = !visible;
    host.querySelectorAll('input,select').forEach(control => {control.disabled = !visible;});
    if (!visible) {clearTimeout(timer);return;}
    const config = configFor(snapshot);
    const steps = snapshot.activeRecipe?.endpoint === '/api/simulate' ? snapshot.activeRecipe.inputs?.steps : [];
    const wheelIndex = firstWheelIndex(steps), absoluteWheel = firstWheelIndex(steps, {absoluteOnly: true});
    const flowLabel = wheelIndex >= 0 ? 'Supply airflow' : 'Airflow';
    host.querySelector('label[for="process-airflow-value"]').textContent = flowLabel;
    host.setAttribute('aria-label', `${flowLabel} and heat load`);
    unitInput.setAttribute('aria-label', `${flowLabel} unit`);
    referenceInput.setAttribute('aria-label', `${flowLabel} reference state`);
    valueInput.required = absoluteWheel >= 0;
    valueInput.placeholder = absoluteWheel >= 0 ? 'Required' : 'Optional';
    if (document.activeElement !== valueInput) window.PsychroInputUnits.setDisplayValue(valueInput, config.value);
    unitInput.value = config.unit;
    const labels = snapshot.states.map((state, index) => state.label || `State ${index + 1}`);
    if (referenceInput.dataset.labels !== JSON.stringify(labels)) {
      referenceInput.replaceChildren(...labels.map((label, index) => {const option = document.createElement('option');option.value = index;option.textContent = label;return option;}));
      referenceInput.dataset.labels = JSON.stringify(labels);
    }
    for (const option of referenceInput.options) {
      option.disabled = wheelIndex >= 0 && Number(option.value) > wheelIndex;
      option.title = option.disabled ? 'Use a state at or before the first wheel inlet for supply airflow.' : '';
    }
    referenceInput.value = referenceIndex(config, labels.length);
    referenceInput.closest('label').hidden = !isVolume(config.unit);
    valueInput.setAttribute('aria-label', isVolume(config.unit) ? `${flowLabel} in ${config.unit} at ${labels[Number(referenceInput.value)] || 'reference state'}` : `${wheelIndex >= 0 ? 'Supply dry-air' : 'Dry-air'} mass flow in ${config.unit}`);
    if (api.isFresh()) renderSummary(api.getResult(), snapshot);
    else if (!status.classList.contains('is-error')) loadSummary.textContent = 'Loads pending';
  }
  function getSummary() {
    if (!api || !api.isFresh()) return null;
    const snapshot = api.getSnapshot(), result = api.getResult();
    if (!active(snapshot) || !result || !(result.dry_air_mass_flow > 0)) return null;
    const config = configFor(snapshot), index = referenceIndex(config, result.states.length), state = result.states[index];
    return {value: config.value, unit: config.unit, referenceIndex: index, referenceLabel: state?.label,
      dryAirMassFlow: result.dry_air_mass_flow, massUnit: result.units.system === 'IP' ? 'lb/min' : 'kg/s'};
  }
  function renderSummary(result, snapshot) {
    if (!active(snapshot) || !result) return;
    const config = configFor(snapshot), index = referenceIndex(config, result.states?.length || 0), label = result.states?.[index]?.label || `State ${index + 1}`;
    const mass = result.dry_air_mass_flow;
    if (!(mass > 0)) {loadSummary.textContent = 'Add airflow for loads';setStatus('Optional. Enter airflow to calculate heating and cooling loads.');return;}
    const segments = result.segments || [];
    const total = segments.reduce((sum, segment) => sum + (Number(segment.total_load) || 0), 0);
    loadSummary.textContent = segments.length ? `${format(Math.abs(total))} ${result.units.load} ${segments.some(segment=>segment.wheel?.purge_fraction>0)?'equipment ':''}${total < 0 ? 'cooling' : 'heating'}` : '';
    const massText = `${format(mass, 3)} ${result.units.system === 'IP' ? 'lb/min' : 'kg/s'} dry air`;
    setStatus(isVolume(config.unit) ? `${massText} · Actual ${config.unit} at ${label}` : massText);
  }
  async function prepareRequest(body, endpoint, signal) {
    setup();
    if (!api) return body;
    return prepareFlowRequest(configFor(api.getSnapshot()), body, endpoint, signal);
  }
  window.PsychroFlow = {defaultConfig, configFor, isVolume, firstWheelIndex, massKgS, flowFromMass, convertFlow, prepareRequest, getSummary, KG_S_TO_LB_MIN, M3_S_TO_CFM, M3_KG_TO_FT3_LB};
  document.addEventListener('psychro:ready', setup);
  document.addEventListener('psychro:layout', setup);
  if (window.PsychroApp) setup();
})();
