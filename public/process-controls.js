/* Editable process recipes use the same server solver as presets and exports. */
(() => {
  'use strict';
  const unitTools = typeof window === 'undefined' ? require('./input-units.js') : window.PsychroInputUnits;
  const kinds = {sensible: 'Sensible heating or cooling', cooling_coil: 'Cooling coil', evaporative: 'Evaporative cooling', humidification: 'Isothermal humidification', wheel: 'Recovery wheel'};
  const fields = {sensible: ['target_dry_bulb'], cooling_coil: ['target_dry_bulb', 'relative_humidity'], evaporative: ['efficiency'], humidification: ['delta_humidity_ratio']};
  const labels = {target_dry_bulb: 'Leaving dry bulb', relative_humidity: 'Leaving relative humidity', efficiency: 'Saturation effectiveness', delta_humidity_ratio: 'Moisture added', sensible_effectiveness: 'Sensible effectiveness', latent_effectiveness: 'Latent effectiveness', exhaust_flow_ratio: 'Exhaust / supply dry-air mass ratio'};
  const stateLabels = {dry_bulb: 'Dry-bulb temperature', wet_bulb: 'Wet-bulb temperature', dew_point: 'Dew-point temperature', relative_humidity: 'Relative humidity', humidity_ratio: 'Humidity ratio', enthalpy: 'Enthalpy', specific_volume: 'Specific volume', density: 'Moist-air density'};
  const propertyNames = Object.keys(stateLabels);
  const notes = {
    sensible: 'Humidity ratio stays constant. Cooling below the dew point requires a cooling-coil step.',
    cooling_coil: 'Specify leaving temperature and humidity. The coil can remove heat and moisture.',
    evaporative: 'Effectiveness sets the approach to saturation at constant enthalpy.',
    humidification: 'Temperature stays constant. External heat supplies the added vapor enthalpy.',
    wheel: 'The exhaust stream exchanges heat and, for an enthalpy wheel, moisture with the supply air. The flow ratio uses dry-air mass, not volume. Both leaving states must remain at or below saturation.',
  };
  const copy = value => JSON.parse(JSON.stringify(value));
  function finite(value, label) {
    if (value == null || typeof value === 'boolean' || String(value).trim() === '' || !Number.isFinite(Number(value))) throw new Error(`Enter a finite value for ${label.toLowerCase()}.`);
    return Number(value);
  }
  function defaultStep(kind, temperature, system) {
    if (!Object.hasOwn(kinds, kind)) throw new Error('Choose a supported process step.');
    const t = unitTools.convert(finite(temperature, 'Entering temperature'), 'dry_bulb', unitTools.nativeUnit('dry_bulb', system), '°C');
    const target = kind === 'cooling_coil' ? Math.max(-80, t - 5) : t > 75 ? t - 5 : t + 5;
    if (kind === 'evaporative') return {kind, efficiency: .8};
    if (kind === 'humidification') return {kind, delta_humidity_ratio: .001};
    if (kind === 'wheel') return {kind, wheel_type: 'enthalpy', exhaust: {label: 'Exhaust entering', dry_bulb: unitTools.convert(24, 'dry_bulb', '°C', unitTools.nativeUnit('dry_bulb', system)), relative_humidity: 50}, sensible_effectiveness: .75, latent_effectiveness: .65, exhaust_flow_ratio: 1};
    return {kind, target_dry_bulb: unitTools.convert(target, 'dry_bulb', '°C', unitTools.nativeUnit('dry_bulb', system)), ...(kind === 'cooling_coil' ? {relative_humidity: 95} : {})};
  }
  function stepFields(step) {
    return step.kind === 'wheel' ? ['sensible_effectiveness', ...(step.wheel_type === 'enthalpy' ? ['latent_effectiveness'] : []), 'exhaust_flow_ratio'] : fields[step.kind];
  }
  function validateWheelStep(step, system = 'SI', index = 0) {
    if (!['dry', 'enthalpy'].includes(step.wheel_type)) throw new Error(`Step ${index + 1}: choose a dry or enthalpy wheel.`);
    const exhaust = step.exhaust;
    if (!exhaust || typeof exhaust !== 'object') throw new Error(`Step ${index + 1}: enter the exhaust air state.`);
    const supplied = propertyNames.filter(property => exhaust[property] != null);
    if (supplied.length !== 2) throw new Error(`Step ${index + 1}: choose two known properties for the exhaust air.`);
    if (supplied.includes('dew_point') && supplied.includes('humidity_ratio')) throw new Error('Dew point and humidity ratio describe the same moisture content. Choose another exhaust property.');
    const result = {wheel_type: step.wheel_type, exhaust: {label: String(exhaust.label || 'Exhaust entering').slice(0, 64)}};
    for (const property of supplied) {
      const value = finite(exhaust[property], `exhaust ${stateLabels[property]}`);
      const bounds = unitTools.bounds(property, unitTools.nativeUnit(property, system));
      if ((bounds.min != null && (bounds.exclusiveMin ? value <= bounds.min : value < bounds.min)) || (bounds.max != null && value > bounds.max)) throw new Error(`Exhaust ${stateLabels[property].toLowerCase()} is outside the supported range.`);
      result.exhaust[property] = value;
    }
    if (step.wheel_type === 'dry' && step.latent_effectiveness != null && finite(step.latent_effectiveness, 'Latent effectiveness') !== 0) throw new Error('A dry wheel cannot transfer moisture. Choose an enthalpy wheel for latent effectiveness.');
    for (const field of stepFields(step)) {
      const value = finite(step[field], labels[field]);
      if (field === 'exhaust_flow_ratio' ? value < .000001 || value > 1000000 : value < 0 || value > 1) throw new Error(`Step ${index + 1}: ${labels[field]} is outside the supported range${field === 'exhaust_flow_ratio' ? ' (0.000001 to 1,000,000)' : ''}.`);
      result[field] = value;
    }
    return result;
  }
  function replaceExhaustProperty(exhaust, oldProperty, newProperty, resolved = null) {
    if (!Object.hasOwn(stateLabels, newProperty)) throw new Error('Choose a supported exhaust property.');
    if (oldProperty !== newProperty && Object.hasOwn(exhaust, newProperty)) throw new Error('Choose two different exhaust properties.');
    const result = {...exhaust};
    delete result[oldProperty];
    result[newProperty] = oldProperty === newProperty ? exhaust[oldProperty] : resolved?.[newProperty] ?? '';
    return result;
  }
  function buildPayload(snapshot, draft) {
    if (!draft?.initial || !Array.isArray(draft.steps) || draft.steps.length < 1 || draft.steps.length > 11) throw new Error('A process needs between 1 and 11 steps.');
    const converted = unitTools.convertRecipe(draft, draft.units, snapshot.units);
    const initial = {label: String(converted.initial.label || 'Entering air').slice(0, 64)};
    const supplied = propertyNames.filter(property => converted.initial[property] != null);
    if (supplied.length !== 2) throw new Error('Choose two known properties for the starting air state.');
    for (const property of supplied) initial[property] = finite(converted.initial[property], `starting air ${property.replaceAll('_', ' ')}`);
    const steps = converted.steps.map((step, index) => {
      if (!Object.hasOwn(kinds, step.kind)) throw new Error(`Choose a process type for step ${index + 1}.`);
      const result = {kind: step.kind, label: String(step.label || '').slice(0, 64)};
      if (step.kind === 'wheel') return {...result, ...validateWheelStep(step, snapshot.units, index)};
      for (const field of fields[step.kind]) {
        const value = finite(step[field], `step ${index + 1}: ${labels[field]}`);
        const bounds = field === 'efficiency' ? {min: 0, max: 1} : unitTools.bounds(field, unitTools.nativeUnit(field, snapshot.units));
        if ((bounds.min != null && (bounds.exclusiveMin ? value <= bounds.min : value < bounds.min)) || (bounds.max != null && value > bounds.max)) throw new Error(`Step ${index + 1}: ${labels[field]} is outside the supported range.`);
        result[field] = value;
      }
      return result;
    });
    const basis = snapshot.atmosphereMode === 'pressure' ? 'pressure' : 'elevation';
    const payload = {units: snapshot.units, title: snapshot.activeRecipe?.inputs?.title || 'Air treatment process', initial, steps,
      [basis]: finite(snapshot.atmosphereValue, basis), chart_options: copy(snapshot.chartOptions || {layers: ['grid', 'rh', 'wetbulb'], show_logo: true})};
    if (snapshot.massFlow != null && String(snapshot.massFlow).trim() !== '') {
      payload.dry_air_mass_flow = finite(snapshot.massFlow, 'Dry-air mass flow');
      if (payload.dry_air_mass_flow <= 0) throw new Error('Dry-air mass flow must be greater than zero.');
    }
    return payload;
  }
  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined') module.exports = {defaultStep, buildPayload, validateWheelStep, replaceExhaustProperty};
    return;
  }
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const display = unitTools.format;
  let editingStep=0;
  let api, host, draft = null, source = null, dirty = false, busy = false, message = '', failed = false, unitChoices = [], operationRevision = 0;
  function active(snapshot) { return snapshot.mode === 'process' && snapshot.activeRecipe?.endpoint === '/api/simulate' ? snapshot.activeRecipe.inputs : null; }
  function sourceKey(recipe) { return recipe ? JSON.stringify({units: recipe.units, initial: recipe.initial, steps: recipe.steps}) : null; }
  function fieldUnit(field, index) {
    const options = field === 'efficiency' ? ['%', 'fraction'] : unitTools.options(field);
    const chosen = unitChoices[index]?.[field];
    return options.includes(chosen) ? chosen : ['efficiency', 'sensible_effectiveness', 'latent_effectiveness'].includes(field) ? '%' : field === 'delta_humidity_ratio' ? draft.units === 'IP' ? 'grains/lb' : 'g/kg' : unitTools.nativeUnit(field, draft.units);
  }
  function toDisplay(value, field, unit) {
    if (value === '' || value == null) return '';
    return field === 'efficiency' ? value * (unit === '%' ? 100 : 1) : unitTools.convert(value, field, unitTools.nativeUnit(field, draft.units), unit);
  }
  function fromDisplay(value, field, unit) {
    if (value.trim() === '') return '';
    return field === 'efficiency' ? finite(value, labels[field]) / (unit === '%' ? 100 : 1) : unitTools.convert(value, field, unit, unitTools.nativeUnit(field, draft.units));
  }
  function markEdited() {
    if (!dirty) api.checkpoint('Edit process steps');
    dirty = true; message = 'Apply the process to update the air states and loads.'; failed = false;
    api.invalidate?.(); updateStatus();
  }
  function updateStatus() {
    if (!host) return;
    const status = host.querySelector('.process-editor-status');
    if (status) { status.textContent = message; status.classList.toggle('is-error', failed); }
    const apply = host.querySelector('[data-process-apply]');
    if (apply) { apply.disabled = busy || !draft?.steps.length; apply.textContent = busy ? 'Calculating…' : 'Apply Process'; }
    host.classList.toggle('has-draft', dirty);
    host.setAttribute('aria-busy', String(busy));
  }
  function fieldMarkup(step, index, field) {
    const selected = fieldUnit(field, index), options = field === 'efficiency' ? ['%', 'fraction'] : unitTools.options(field);
    const bounds = field === 'efficiency' ? {min: 0, max: selected === '%' ? 100 : 1} : unitTools.bounds(field, selected);
    if (bounds.min != null) bounds.min = Math.floor(bounds.min * 100) / 100;
    if (bounds.max != null) bounds.max = Math.ceil(bounds.max * 100) / 100;
    return `<label class="process-parameter"><span>${escape(labels[field])}</span><span class="process-parameter-value"><input type="number" step="any" inputmode="decimal" required value="${escape(display(toDisplay(step[field], field, selected)))}" ${bounds.min != null ? `min="${bounds.min}"` : ''} ${bounds.max != null ? `max="${bounds.max}"` : ''} data-process-field="${field}" data-step="${index}" aria-label="Step ${index + 1} ${escape(labels[field].toLowerCase())}"><select data-process-unit="${field}" data-step="${index}" aria-label="Step ${index + 1} ${escape(labels[field].toLowerCase())} unit">${options.map(option => `<option${option === selected ? ' selected' : ''}>${escape(option)}</option>`).join('')}</select></span></label>`;
  }
  function exhaustUnit(property, index) {
    const chosen = unitChoices[index]?.[`exhaust_${property}`];
    return unitTools.options(property).includes(chosen) ? chosen : property === 'humidity_ratio' ? draft.units === 'IP' ? 'grains/lb' : 'g/kg' : unitTools.nativeUnit(property, draft.units);
  }
  function exhaustMarkup(step, index) {
    const properties = propertyNames.filter(property => Object.hasOwn(step.exhaust || {}, property));
    return `<fieldset class="process-wheel-exhaust"><legend>Exhaust entering air</legend><p>Choose any two independent known properties.</p>${properties.map((property, slot) => {
      const unit = exhaustUnit(property, index), bounds = unitTools.bounds(property, unit);
      if (bounds.min != null) bounds.min = Math.floor(bounds.min * 100) / 100;
      if (bounds.max != null) bounds.max = Math.ceil(bounds.max * 100) / 100;
      const value = unitTools.convert(step.exhaust[property], property, unitTools.nativeUnit(property, draft.units), unit);
      return `<div class="process-wheel-property"><label class="process-wheel-property-name"><span>Known property ${slot + 1}</span><select data-exhaust-property="${property}" data-step="${index}" aria-label="Step ${index + 1} exhaust property ${slot + 1}">${propertyNames.map(choice => `<option value="${choice}"${choice === property ? ' selected' : ''}${choice !== property && properties.includes(choice) ? ' disabled' : ''}>${stateLabels[choice]}</option>`).join('')}</select></label><span class="process-parameter-value"><input type="number" step="any" inputmode="decimal" required value="${escape(display(value))}" ${bounds.min != null ? `min="${bounds.min}"` : ''} ${bounds.max != null ? `max="${bounds.max}"` : ''} data-exhaust-value="${property}" data-step="${index}" aria-label="Step ${index + 1} exhaust ${escape(stateLabels[property].toLowerCase())}"><select data-exhaust-unit="${property}" data-step="${index}" aria-label="Step ${index + 1} exhaust ${escape(stateLabels[property].toLowerCase())} unit">${unitTools.options(property).map(choice => `<option${choice === unit ? ' selected' : ''}>${escape(choice)}</option>`).join('')}</select></span></div>`;
    }).join('')}</fieldset>`;
  }
  function wheelMarkup(step, index) {
    return `<label class="process-parameter process-wheel-type"><span>Wheel type</span><select data-wheel-type data-step="${index}" aria-label="Step ${index + 1} wheel type"><option value="dry"${step.wheel_type === 'dry' ? ' selected' : ''}>Dry wheel (sensible only)</option><option value="enthalpy"${step.wheel_type === 'enthalpy' ? ' selected' : ''}>Enthalpy wheel (sensible + latent)</option></select></label>${exhaustMarkup(step, index)}`;
  }
  function render() {
    if (!host) return;
    host.hidden = !draft;
    if (!draft) { host.replaceChildren(); return; }
    host.innerHTML = `<div class="process-editor-heading"><h4>Process Steps</h4><span>${draft.steps.length} / 11</span></div><p class="process-editor-start">Starting air: <strong>${escape(draft.initial.label || 'Air state')}</strong>.</p>
      <div class="process-editor-list">${draft.steps.map((step, index) => `<fieldset class="process-editor-step"><legend>Step ${index + 1}</legend><div class="process-step-heading"><select data-process-kind data-step="${index}" aria-label="Step ${index + 1} process type">${Object.entries(kinds).map(([kind, label]) => `<option value="${kind}"${kind === step.kind ? ' selected' : ''}>${label}</option>`).join('')}</select><button type="button" data-process-remove="${index}" aria-label="Remove step ${index + 1}" ${draft.steps.length === 1 ? 'disabled title="A process needs at least one step."' : ''}>Remove</button></div><label class="process-parameter process-step-name"><span>Leaving state name <small>(optional)</small></span><input type="text" maxlength="64" value="${escape(step.label || '')}" placeholder="${escape(kinds[step.kind])}" data-process-label data-step="${index}" aria-label="Step ${index + 1} leaving state name"></label>${step.kind === 'wheel' ? wheelMarkup(step, index) : ''}${stepFields(step).map(field => fieldMarkup(step, index, field)).join('')}<p class="process-editor-note">${notes[step.kind]}</p></fieldset>`).join('')}</div>
      <div class="process-editor-actions"><button type="button" class="secondary-button" data-process-add ${draft.steps.length >= 11 ? 'disabled' : ''}>Add Step</button><button type="button" class="secondary-button" data-process-reset>${source ? 'Discard Edits' : 'Cancel'}</button><button type="button" class="primary-button" data-process-apply>Apply Process</button></div><p class="process-editor-status" role="status" aria-live="polite"></p>`;
    editingStep=Math.min(Math.max(0,editingStep),draft.steps.length-1);
    host.querySelectorAll('.process-editor-step').forEach((step,index)=>{step.hidden=index!==editingStep;});
    host.querySelectorAll('input,select,button').forEach(control => { if (busy) control.disabled = true; });
    updateStatus();
  }
  function loadRecipe(recipe) {
    editingStep=Math.max(0,api.getSelectedIndex()-1);
    draft = copy(recipe); source = sourceKey(recipe); dirty = false; message = ''; failed = false;
    unitChoices = copy(api.getSnapshot().extras?.processFieldUnits || []);
  }
  function sync(snapshot = api.getSnapshot()) {
    if (busy) return;
    const recipe = active(snapshot), key = sourceKey(recipe);
    if (recipe) {
      if (!draft || key !== source) {
        if (draft && dirty && source) {
          if (draft.units !== snapshot.units) draft = unitTools.convertRecipe(draft, draft.units, snapshot.units);
          draft.initial = copy(recipe.initial); source = key;
        } else loadRecipe(recipe);
        render();
      }
    } else if (draft) {
      draft = null; source = null; dirty = false; render();
    }
  }
  function priorTemperature(index) {
    for (let i = index - 1; i >= 0; i--) if (Number.isFinite(Number(draft.steps[i].target_dry_bulb)) && draft.steps[i].target_dry_bulb !== '') return Number(draft.steps[i].target_dry_bulb);
    const result = api.getResult();
    const value = draft.initial.dry_bulb ?? (result?.states[0]?.dry_bulb == null ? null
      : unitTools.convert(result.states[0].dry_bulb, 'dry_bulb', unitTools.nativeUnit('dry_bulb', result.units.system), unitTools.nativeUnit('dry_bulb', draft.units)));
    return value == null ? unitTools.convert(25, 'dry_bulb', '°C', unitTools.nativeUnit('dry_bulb', draft.units)) : Number(value);
  }
  function appendStep() {
    if (!draft || draft.steps.length >= 11) return;
    markEdited(); draft.steps.push(defaultStep('sensible', priorTemperature(draft.steps.length), draft.units)); editingStep=draft.steps.length-1; render();
    host.querySelector(`[data-process-kind][data-step="${draft.steps.length - 1}"]`)?.focus();
  }
  function open({append = false} = {}) {
    if (!api) return false;
    sync();
    if (!draft) { api.notify('Add a modeled step or choose a process preset to edit its settings.'); return false; }
    if (append) appendStep();
    render(); document.dispatchEvent(new CustomEvent('psychro:mobile-view', {detail: {view: 'inputs'}}));
    host.scrollIntoView({block: 'nearest', behavior: 'smooth'}); host.querySelector('select')?.focus({preventScroll: true});
    return true;
  }
  function prepareRestore() {
    // Undo, saved setups and New replace the whole workspace. Only ordinary
    // live input/unit updates should preserve a draft's unsubmitted steps.
    operationRevision++;
    draft = null; source = null; dirty = false; busy = false;
    message = ''; failed = false; unitChoices = [];
    render();
  }
  async function apply() {
    if (!draft || busy) return null;
    for (const control of host.querySelectorAll('input')) if (!control.checkValidity()) {
      const steps=[...host.querySelectorAll('.process-editor-step')];
      const invalidStep=control.closest('.process-editor-step');
      if(invalidStep){editingStep=steps.indexOf(invalidStep);steps.forEach(step=>{step.hidden=step!==invalidStep;});}
      control.reportValidity();return null;
    }
    let payload;
    try { payload = buildPayload(api.getSnapshot(), draft); }
    catch (error) { message = error.message; failed = true; updateStatus(); return null; }
    const revision = ++operationRevision;
    busy = true; message = 'Calculating process…'; failed = false; render();
    try {
      const result = await api.execute('/api/simulate', payload, {label: 'Apply process steps', record: !dirty});
      if (revision !== operationRevision) return null;
      if (result) { loadRecipe(api.getSnapshot().activeRecipe.inputs); message = 'Process calculated.'; }
      return result;
    } catch (error) { if (revision === operationRevision) { message = error.message || 'Check the process inputs.'; failed = true; } return null; }
    finally { if (revision === operationRevision) { busy = false; render(); } }
  }
  function setup() {
    if (host || !window.PsychroApp) return;
    api = window.PsychroApp;
    const inputs = document.getElementById('state-inputs'); if (!inputs) return;
    host = document.createElement('section'); host.id = 'process-parameter-editor'; host.className = 'process-parameter-editor'; host.hidden = true; host.setAttribute('aria-label', 'Process step settings'); inputs.after(host);
    host.addEventListener('input', event => {
      const field = event.target.dataset.processField, index = Number(event.target.dataset.step);
      if (field) {
        try { const value = fromDisplay(event.target.value, field, fieldUnit(field, index)); markEdited(); draft.steps[index][field] = value; event.target.setCustomValidity(''); }
        catch (error) { event.target.setCustomValidity(error.message); message = error.message; failed = true; updateStatus(); }
      } else if (event.target.dataset.exhaustValue) {
        const property = event.target.dataset.exhaustValue;
        try {
          const value = unitTools.convert(event.target.value, property, exhaustUnit(property, index), unitTools.nativeUnit(property, draft.units));
          markEdited(); draft.steps[index].exhaust[property] = value; event.target.setCustomValidity('');
        } catch (error) { event.target.setCustomValidity(error.message); message = error.message; failed = true; updateStatus(); }
      } else if (event.target.hasAttribute('data-process-label')) { markEdited(); draft.steps[index].label = event.target.value; }
    });
    host.addEventListener('focusout', event => {
      const field = event.target.dataset.processField, property = event.target.dataset.exhaustValue, index = Number(event.target.dataset.step);
      if (!event.target.validity?.valid) return;
      if (field) event.target.value = display(toDisplay(draft.steps[index][field], field, fieldUnit(field, index)));
      else if (property) event.target.value = display(unitTools.convert(draft.steps[index].exhaust[property], property, unitTools.nativeUnit(property, draft.units), exhaustUnit(property, index)));
    });
    host.addEventListener('change', event => {
      const index = Number(event.target.dataset.step), field = event.target.dataset.processUnit;
      if (field) { unitChoices[index] = {...unitChoices[index], [field]: event.target.value}; api.setExtra('processFieldUnits', unitChoices); render(); host.querySelector(`[data-process-unit="${field}"][data-step="${index}"]`)?.focus(); }
      else if (event.target.hasAttribute('data-process-kind')) { markEdited(); draft.steps[index] = {...defaultStep(event.target.value, priorTemperature(index), draft.units), label: draft.steps[index].label || ''}; unitChoices[index] = {}; render(); }
      else if (event.target.hasAttribute('data-wheel-type')) {
        markEdited(); draft.steps[index].wheel_type = event.target.value;
        if (event.target.value === 'dry') delete draft.steps[index].latent_effectiveness;
        else draft.steps[index].latent_effectiveness ??= .65;
        render(); host.querySelector(`[data-wheel-type][data-step="${index}"]`)?.focus();
      } else if (event.target.dataset.exhaustUnit) {
        const property = event.target.dataset.exhaustUnit;
        unitChoices[index] = {...unitChoices[index], [`exhaust_${property}`]: event.target.value};
        api.setExtra('processFieldUnits', unitChoices); render(); host.querySelector(`[data-exhaust-unit="${property}"][data-step="${index}"]`)?.focus();
      } else if (event.target.dataset.exhaustProperty) {
        const property = event.target.dataset.exhaustProperty, next = event.target.value, step = draft.steps[index];
        try {
          const result = api.getResult(), previous = result?.inputs?.steps[index]?.exhaust;
          const resolved = result?.units?.system === draft.units && previous && propertyNames.every(name => previous[name] === step.exhaust[name]) ? result.segments[index]?.wheel?.exhaust_inlet : null;
          const replacement = replaceExhaustProperty(step.exhaust, property, next, resolved);
          markEdited(); step.exhaust = replacement; render(); host.querySelector(`[data-exhaust-value="${next}"][data-step="${index}"]`)?.focus();
        } catch (error) { event.target.value = property; message = error.message; failed = true; updateStatus(); }
      }
    });
    host.addEventListener('click', event => {
      const button = event.target.closest('button'); if (!button || busy) return;
      if (button.hasAttribute('data-process-add')) appendStep();
      else if (button.hasAttribute('data-process-remove')) { markEdited(); const index = Number(button.dataset.processRemove); draft.steps.splice(index, 1); unitChoices.splice(index, 1); render(); }
      else if (button.hasAttribute('data-process-apply')) void apply();
      else if (button.hasAttribute('data-process-reset')) { const recipe = active(api.getSnapshot()); if (recipe) loadRecipe(recipe); else { draft = null; dirty = false; } render(); api.refresh(); }
    });
    document.getElementById('process-form')?.addEventListener('submit', event => {
      if (!dirty || !draft) return; event.preventDefault(); event.stopImmediatePropagation(); void apply();
    }, true);
    for (const name of ['inputs', 'result', 'change']) api.on(name, ({snapshot}) => sync(snapshot || api.getSnapshot()));
    api.on('selection',()=>{if(draft&&!busy){editingStep=Math.max(0,api.getSelectedIndex()-1);render();}});
    sync();
  }
  window.PsychroProcessControls = {open, apply, prepareRestore, isDirty: () => dirty, defaultStep, validateWheelStep};
  if (window.PsychroApp) setup(); else document.addEventListener('psychro:ready', setup, {once: true});
})();
