/* Continue a calculated air state through a modeled treatment step. */
(() => {
  'use strict';
  const unitTools = typeof window === 'undefined' ? require('./input-units.js') : window.PsychroInputUnits;
  const copy = value => JSON.parse(JSON.stringify(value));
  const number = value => Number(value).toLocaleString('en-US', {maximumFractionDigits: 1});
  const kgSToLbMin = 132.27735731092654;
  const m3SToCFM = 2118.880003289315;
  const m3KgToFt3Lb = 16.01846337396014;
  const airflowUnits = ['CFM', 'L/s', 'm³/s', 'kg/s', 'lb/min'];
  const definitions = {
    cooling: {name: 'Cooling coil', label: 'Coil leaving', note: 'Set leaving temperature and RH. The coil can remove moisture.', fields: ['temperature', 'rh']},
    heating: {name: 'Sensible heating', label: 'Heated air', note: 'Raise temperature while keeping humidity ratio constant.', fields: ['temperature']},
    sensible: {name: 'Sensible temperature change', label: 'Sensible leaving', note: 'Change temperature while keeping humidity ratio constant.', fields: ['temperature']},
    evaporative: {name: 'Evaporative cooling', label: 'Evaporative leaving', note: 'Cool and add moisture at constant enthalpy.', fields: ['efficiency']},
    humidification: {name: 'Isothermal humidification', label: 'Humidified air', note: 'Add moisture while keeping dry-bulb temperature constant.', fields: ['moisture']}
  };
  let api, host, panel, kindSelect, fields, contextText, note, errorText, submit, closeButton, mixSelect;
  let busy = false, openKind = null, contextKey = '', returnFocus = null;

  function sourceContext(snapshot, result, index) {
    if (!result?.states?.[index] || result.units?.system !== snapshot.units) throw new Error('Calculate the current air conditions first.');
    const append = result.kind === 'simulated_process' && index === result.states.length - 1 && Array.isArray(result.inputs?.steps);
    return {state: result.states[index], append, steps: append ? result.inputs.steps : []};
  }

  function numeric(value, label) {
    if (!['number', 'string'].includes(typeof value) || String(value).trim() === '' || !Number.isFinite(Number(value))) throw new Error(`Enter a valid ${label}.`);
    return Number(value);
  }

  function sourceMassFlow(result, index) {
    if (result.dry_air_mass_flow == null) return undefined;
    let mass = numeric(result.dry_air_mass_flow, 'dry-air mass flow');
    if (mass < 0) throw new Error('Dry-air mass flow cannot be negative.');
    if (result.kind === 'mixing' && index < 2) {
      const fractionA = result.mixing?.fraction_a ?? result.inputs?.fraction_a;
      const fraction = numeric(index === 0 ? fractionA : result.mixing?.fraction_b ?? (fractionA == null ? undefined : 1 - fractionA), 'stream mass fraction');
      if (fraction < 0 || fraction > 1) throw new Error('Stream mass fraction must be between zero and one.');
      mass *= fraction;
    }
    return mass > 0 ? mass : undefined;
  }

  function continuationAirflow({snapshot, result, index}) {
    const {state, append} = sourceContext(snapshot, result, index);
    // An appended step keeps all existing state indices, including the flow reference.
    if (append) return undefined;
    const preferred = result.kind === 'mixing'
      ? index < 2 ? snapshot.extras?.mixingFlow?.[index === 0 ? 'unitA' : 'unitB'] : undefined
      : snapshot.extras?.airflow?.unit;
    const unit = airflowUnits.includes(preferred) ? preferred : snapshot.units === 'IP' ? 'CFM' : 'L/s';
    const mass = sourceMassFlow(result, index);
    if (mass == null) return {value: '', unit, referenceIndex: 0};
    const massSI = mass / (result.units.system === 'IP' ? kgSToLbMin : 1);
    let value;
    if (unit === 'kg/s') value = massSI;
    else if (unit === 'lb/min') value = massSI * kgSToLbMin;
    else {
      const volumeSI = numeric(state.specific_volume, 'source-state specific volume') / (result.units.system === 'IP' ? m3KgToFt3Lb : 1);
      if (volumeSI <= 0) throw new Error('Source-state specific volume must be greater than zero.');
      value = massSI * volumeSI * (unit === 'CFM' ? m3SToCFM : unit === 'L/s' ? 1000 : 1);
    }
    // The selected source becomes state 0. Re-express its actual flow there so
    // a former outlet reference cannot silently move to the new leaving state.
    return {value: String(value), unit, referenceIndex: 0};
  }

  function fieldProperty(name) {
    const properties = {temperature: 'dry_bulb', rh: 'relative_humidity', efficiency: 'relative_humidity', moisture: 'humidity_ratio'};
    if (!Object.hasOwn(properties, name)) throw new Error('Choose a supported process input.');
    return properties[name];
  }

  function fieldBasis(name, system) {
    return name === 'moisture' ? system === 'IP' ? 'grains/lb' : 'g/kg' : unitTools.nativeUnit(fieldProperty(name), system);
  }

  function convertField(value, name, fromUnit, toUnit) {
    return unitTools.convert(value, fieldProperty(name), fromUnit, toUnit);
  }

  function normalizeValues(kind, values, selectedUnits, system) {
    if (!Object.hasOwn(definitions, kind)) throw new Error('Choose a treatment step.');
    return Object.fromEntries(definitions[kind].fields.map(name => {
      const target = fieldBasis(name, system);
      return [name, convertField(values[name], name, selectedUnits[name] || target, target)];
    }));
  }

  function buildRequest(kind, values, {snapshot, result, index}) {
    const definition = definitions[kind];
    if (!definition) throw new Error('Choose a treatment step.');
    const {state, append, steps} = sourceContext(snapshot, result, index);
    if (steps.length >= 11) throw new Error('This process already has 11 steps. Select an earlier state to start a new chain.');
    const step = {kind: kind === 'cooling' ? 'cooling_coil' : ['heating', 'sensible'].includes(kind) ? 'sensible' : kind, label: definition.label};
    if (definition.fields.includes('temperature')) {
      step.target_dry_bulb = numeric(values.temperature, 'leaving temperature');
      if (kind === 'cooling' && step.target_dry_bulb > state.dry_bulb) throw new Error('Cooling temperature must be at or below the entering temperature.');
      if (kind === 'heating' && step.target_dry_bulb < state.dry_bulb) throw new Error('Heating temperature must be at or above the entering temperature.');
    }
    if (kind === 'cooling') {
      step.relative_humidity = numeric(values.rh, 'leaving relative humidity');
      if (step.relative_humidity < 0 || step.relative_humidity > 100) throw new Error('Leaving RH must be between 0 and 100%.');
    }
    if (kind === 'evaporative') {
      step.efficiency = numeric(values.efficiency, 'evaporative efficiency') / 100;
      if (step.efficiency < 0 || step.efficiency > 1) throw new Error('Efficiency must be between 0 and 100%.');
    }
    if (kind === 'humidification') {
      step.delta_humidity_ratio = numeric(values.moisture, 'moisture increase') / (snapshot.units === 'IP' ? 7000 : 1000);
      if (step.delta_humidity_ratio <= 0) throw new Error('Moisture increase must be greater than zero.');
    }
    const initial = append ? copy(result.inputs.initial) : {label: state.label || 'Entering air', dry_bulb: state.dry_bulb, humidity_ratio: state.humidity_ratio};
    const payload = {units: snapshot.units, title: 'Air treatment process', initial, steps: [...copy(steps), step]};
    const atmosphere = snapshot.atmosphereMode === 'elevation' ? 'elevation' : 'pressure';
    payload[atmosphere] = numeric(snapshot.atmosphereValue, atmosphere);
    if (atmosphere === 'pressure' && payload.pressure <= 0) throw new Error('Pressure must be greater than zero.');
    const massFlow = append ? snapshot.massFlow : sourceMassFlow(result, index);
    if (massFlow !== '' && massFlow != null) {
      payload.dry_air_mass_flow = numeric(massFlow, 'dry-air mass flow');
      if (payload.dry_air_mass_flow <= 0) throw new Error('Dry-air mass flow must be greater than zero.');
    }
    if (snapshot.chartOptions) payload.chart_options = copy(snapshot.chartOptions);
    return payload;
  }

  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined') module.exports = {buildRequest, continuationAirflow, convertField, normalizeValues, fieldBasis};
    return;
  }

  function setError(message = '') {
    errorText.textContent = message;
    errorText.hidden = !message;
  }

  function current() {
    const snapshot = api.getSnapshot(), result = api.getResult(), index = api.getSelectedIndex();
    return {snapshot, result, index, ...sourceContext(snapshot, result, index)};
  }

  function identity({snapshot, state, index}) {
    return JSON.stringify([snapshot.units, index, state.label, state.dry_bulb, state.humidity_ratio]);
  }

  function addField(name, title, value, unit) {
    const label = document.createElement('label');
    label.className = 'process-step-field';
    const caption = document.createElement('span');
    caption.textContent = title;
    const wrapper = document.createElement('span');
    wrapper.className = 'process-step-value input-with-unit';
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.autocomplete = 'off';
    input.dataset.processValue = name;
    input.value = String(value);
    input.setAttribute('aria-describedby', 'process-step-note');
    const suffix = document.createElement('select');
    suffix.className = 'field-unit-select';
    suffix.dataset.stepInputUnit = name;
    suffix.setAttribute('aria-label', `${title} unit`);
    unitTools.options(fieldProperty(name)).forEach(choice => {
      const option = document.createElement('option');option.value = choice;option.textContent = choice;suffix.append(option);
    });
    suffix.value = unit;
    let previousUnit = unit;
    suffix.addEventListener('change', () => {
      try {
        input.value = String(convertField(input.value, name, previousUnit, suffix.value));
        previousUnit = suffix.value;setError();
      } catch (error) {suffix.value = previousUnit;setError(error.message);}
    });
    wrapper.append(input, suffix);
    label.append(caption, wrapper);
    fields.append(label);
  }

  function renderFields() {
    if (!api.isFresh()) return;
    const context = current(), {state, snapshot} = context;
    fields.replaceChildren();
    mixSelect = null;
    contextKey = identity(context);
    setError();
    if (openKind === 'mixing') {
      kindSelect.parentElement.hidden = true;
      const label = document.createElement('label');
      label.className = 'process-step-field process-step-field-wide';
      const caption = document.createElement('span');
      caption.textContent = 'Mix with';
      mixSelect = document.createElement('select');
      mixSelect.setAttribute('aria-label', 'Air stream to mix with');
      context.result.states.forEach((point, index) => {
        if (index === context.index) return;
        const option = document.createElement('option');
        option.value = String(index);
        option.textContent = point.label || `Air state ${index + 1}`;
        mixSelect.append(option);
      });
      const newStream = document.createElement('option');
      newStream.value = 'new';
      newStream.textContent = 'New air stream';
      mixSelect.append(newStream);
      label.append(caption, mixSelect);
      fields.append(label);
      note.textContent = 'Set each stream’s airflow in CFM, L/s, or dry-air mass flow.';
    } else {
      kindSelect.parentElement.hidden = false;
      kindSelect.value = openKind;
      const definition = definitions[openKind], ip = snapshot.units === 'IP';
      if (definition.fields.includes('temperature')) {
        const target = openKind === 'cooling'
          ? Math.min(ip ? 55 : 13, state.dry_bulb - (ip ? 10 : 5), state.dew_point - (ip ? 1 : 0.5))
          : state.dry_bulb + (ip ? 10 : 5);
        addField('temperature', 'Leaving temperature', Number(target.toFixed(1)), ip ? '°F' : '°C');
      }
      if (definition.fields.includes('rh')) addField('rh', 'Leaving RH', 95, '%');
      if (definition.fields.includes('efficiency')) addField('efficiency', 'Saturation efficiency', 80, '%');
      if (definition.fields.includes('moisture')) addField('moisture', 'Moisture increase', ip ? 7 : 1, ip ? 'grains/lb' : 'g/kg');
      note.textContent = definition.note;
    }
    update();
  }

  function update() {
    if (!host) return;
    const fresh = api.isFresh();
    host.querySelectorAll('[data-process-action]').forEach(button => { button.disabled = busy || !fresh; });
    if (panel.hidden) return;
    submit.disabled = busy || !fresh;
    kindSelect.disabled = busy;
    fields.querySelectorAll('input,select').forEach(input => { input.disabled = busy; });
    if (!fresh) {
      contextText.textContent = busy ? 'Calculating the next air state…' : 'Complete the current air conditions to continue.';
      return;
    }
    const context = current(), {state, snapshot, append, steps, index, result} = context;
    if (!busy && contextKey !== identity(context)) {
      renderFields();
      return;
    }
    const stateText = `${state.label || 'Selected air'} · ${number(state.dry_bulb)} ${snapshot.units === 'IP' ? '°F' : '°C'} · ${number(state.relative_humidity)}% RH`;
    const newChain = !append && result.states.length > 1;
    contextText.textContent = openKind === 'mixing' ? `From ${stateText}` : append ? `Step ${steps.length + 1} from ${stateText}` : `${newChain ? 'New chain' : 'From'}: ${stateText}`;
    contextText.classList.toggle('process-new-chain', newChain && openKind !== 'mixing');
    submit.textContent = busy ? 'Calculating…' : openKind === 'mixing' ? 'Mix Air' : newChain ? 'Start New Chain' : 'Add Step';
    if (openKind !== 'mixing' && steps.length >= 11) {
      submit.disabled = true;
      setError('This process has 11 steps. Select an earlier state to start a new chain.');
    }
    host.querySelectorAll('[data-process-action]').forEach(button => {
      button.setAttribute('aria-expanded', String(!panel.hidden && button.dataset.processAction === openKind));
      button.title = `Continue ${snapshot.states[index]?.label || 'the selected air state'}`;
    });
  }

  function close() {
    if (!panel || busy) return;
    panel.hidden = true;
    openKind = null;
    host.querySelectorAll('[data-process-action]').forEach(button => button.setAttribute('aria-expanded', 'false'));
    returnFocus?.focus({preventScroll: true});
  }

  function open(kind = 'cooling') {
    if (!host) mount();
    if (!api || !host || busy) return false;
    if (!api.isFresh()) { api.notify('Complete the current air conditions before adding a step.'); return false; }
    openKind = kind === 'mixing' || definitions[kind] ? kind : 'cooling';
    returnFocus = document.activeElement;
    panel.hidden = false;
    renderFields();
    window.PsychroWorkspace?.showEditor({focus: false});
    fields.querySelector('input,select')?.focus({preventScroll: true});
    return true;
  }

  async function apply() {
    if (busy || !api.isFresh()) return;
    setError();
    try {
      const context = current();
      if (openKind === 'mixing') {
        const target = mixSelect.value;
        if (target !== 'new' && window.PsychroMixing?.open) {
          if (window.PsychroMixing.open({fromIndex: context.index, toIndex: Number(target)})) close();
          return;
        }
        const other = target === 'new' ? {...context.state, label: 'Stream B'} : context.result.states[Number(target)];
        const states = [context.state, other].map(state => ({label: state.label, firstProperty: 'dry_bulb', firstValue: state.dry_bulb, property: 'humidity_ratio', value: state.humidity_ratio}));
        api.applySnapshot({...context.snapshot, mode: 'process', preset: 'mixing', activeRecipe: null, states, selectedIndex: target === 'new' ? 1 : 0}, {label: 'Mix air streams'});
        close();
        if (target === 'new') api.notify('Edit Stream B conditions and airflow.');
        return;
      }
      const values = Object.fromEntries(Array.from(fields.querySelectorAll('[data-process-value]'), input => [input.dataset.processValue, input.value.trim()]));
      const selectedUnits = Object.fromEntries(Array.from(fields.querySelectorAll('[data-step-input-unit]'), select => [select.dataset.stepInputUnit, select.value]));
      const payload = buildRequest(openKind, normalizeValues(openKind, values, selectedUnits, context.snapshot.units), context);
      const airflow = continuationAirflow(context);
      busy = true;
      update();
      const result = await api.execute('/api/simulate', payload, {label: `Add ${definitions[openKind].name.toLowerCase()}`, ...(airflow ? {airflow} : {})});
      busy = false;
      if (result) {
        close();
        api.notify(`${result.states[result.states.length - 1].label} added.`);
      }
    } catch (error) {
      busy = false;
      if (error.name !== 'AbortError') setError(error.message || 'Could not calculate this step.');
    } finally {
      busy = false;
      update();
    }
  }

  function mount() {
    if (host) return;
    api = window.PsychroApp;
    const container = document.getElementById('workspace-state-tools');
    if (!api || !container) return;
    host = document.createElement('section');
    host.className = 'process-continuation';
    host.setAttribute('aria-label', 'Continue this air state');
    host.innerHTML = '<div class="process-quick-actions"><button type="button" data-process-action="cooling" aria-controls="process-step-panel" aria-expanded="false">Cool This Air</button><button type="button" data-process-action="heating" aria-controls="process-step-panel" aria-expanded="false">Heat This Air</button><button type="button" data-process-action="mixing" aria-controls="process-step-panel" aria-expanded="false">Mix With…</button></div><div id="process-step-panel" class="process-step-panel" role="group" aria-label="Add a process step" hidden><div class="process-step-heading"><p class="process-step-context"></p><button type="button" class="process-step-close" aria-label="Close process step">Close</button></div><label class="process-step-type">Treatment<select aria-label="Treatment step"></select></label><div class="process-step-fields"></div><p id="process-step-note" class="process-step-note"></p><p class="process-step-error" role="alert" hidden></p><button type="button" class="process-step-apply">Add Step</button></div>';
    container.append(host);
    panel = host.querySelector('#process-step-panel');
    kindSelect = host.querySelector('.process-step-type select');
    Object.entries(definitions).forEach(([value, definition]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = definition.name;
      kindSelect.append(option);
    });
    fields = host.querySelector('.process-step-fields');
    contextText = host.querySelector('.process-step-context');
    note = host.querySelector('.process-step-note');
    errorText = host.querySelector('.process-step-error');
    submit = host.querySelector('.process-step-apply');
    closeButton = host.querySelector('.process-step-close');
    host.querySelectorAll('[data-process-action]').forEach(button => button.addEventListener('click', () => open(button.dataset.processAction)));
    kindSelect.addEventListener('change', () => { openKind = kindSelect.value; renderFields(); });
    closeButton.addEventListener('click', close);
    submit.addEventListener('click', apply);
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key === 'Enter' && event.target.matches('input')) { event.preventDefault(); event.stopPropagation(); apply(); }
    });
    fields.addEventListener('input', () => setError());
    ['inputs', 'result', 'selection', 'change'].forEach(name => api.on(name, update));
    update();
  }

  window.PsychroProcessActions = {open, close, buildRequest};
  document.addEventListener('psychro:add-step', event => open(event.detail?.kind));
  document.addEventListener('psychro:ready', mount, {once: true});
  document.addEventListener('psychro:layout', mount, {once: true});
  if (window.PsychroApp) mount();
})();
