/* Editable process recipes use the same server solver as presets and exports. */
(() => {
  'use strict';
  const unitTools = typeof window === 'undefined' ? require('./input-units.js') : window.PsychroInputUnits;
  const kinds = {sensible: 'Sensible heating or cooling', cooling_coil: 'Cooling coil', evaporative: 'Evaporative cooling', humidification: 'Isothermal humidification', wheel: 'Recovery wheel'};
  const fields = {sensible: ['target_dry_bulb'], cooling_coil: ['target_dry_bulb', 'relative_humidity'], evaporative: ['efficiency'], humidification: ['delta_humidity_ratio']};
  const labels = {target_dry_bulb: 'Leaving dry bulb', relative_humidity: 'Leaving relative humidity', efficiency: 'Saturation effectiveness', delta_humidity_ratio: 'Moisture added', sensible_effectiveness: 'Sensible effectiveness', latent_effectiveness: 'Latent effectiveness', total_effectiveness: 'Total effectiveness', exhaust_flow_ratio: 'Return / outside inlet dry-air mass ratio', exhaust_volume_flow: 'Return inlet airflow', purge_fraction: 'Purge percentage', purge_volume_flow: 'Purge airflow'};
  const stateLabels = {dry_bulb: 'Dry-bulb temperature', wet_bulb: 'Wet-bulb temperature', dew_point: 'Dew-point temperature', relative_humidity: 'Relative humidity', humidity_ratio: 'Humidity ratio', enthalpy: 'Enthalpy', specific_volume: 'Specific volume', density: 'Moist-air density'};
  const propertyNames = Object.keys(stateLabels);
  const notes = {
    sensible: 'Humidity ratio stays constant. Cooling below the dew point requires a cooling-coil step.',
    cooling_coil: 'Specify leaving temperature and humidity. The coil can remove heat and moisture.',
    evaporative: 'Effectiveness sets the approach to saturation at constant enthalpy.',
    humidification: 'Temperature stays constant. External heat supplies the added vapor enthalpy.',
    wheel: 'Return air passes to the exhaust outlet and exchanges heat and, for an enthalpy wheel, moisture with the outside air. The flow ratio uses dry-air mass, not volume. Both leaving states must remain at or below saturation.',
  };
  const copy = value => JSON.parse(JSON.stringify(value));
  function inputError(message, ...paths) {
    const error = new Error(message);
    error.issues = paths.map(path => ({path, message}));
    return error;
  }
  function finite(value, label, path = []) {
    if (!['number', 'string'].includes(typeof value) || String(value).trim() === '' || !Number.isFinite(Number(value))) throw inputError(`Enter a finite value for ${label.toLowerCase()}.`, path);
    return Number(value);
  }
  function outsideBounds(value, bounds) {
    return (bounds.min != null && (bounds.exclusiveMin ? value <= bounds.min : value < bounds.min)) ||
      (bounds.max != null && (bounds.exclusiveMax ? value >= bounds.max : value > bounds.max));
  }
  function defaultStep(kind, temperature, system, enteringState = null) {
    if (!Object.hasOwn(kinds, kind)) throw new Error('Choose a supported process step.');
    const t = unitTools.convert(finite(temperature, 'Entering temperature'), 'dry_bulb', unitTools.nativeUnit('dry_bulb', system), '°C');
    const known = property => enteringState?.[property] != null && enteringState[property] !== '' && Number.isFinite(Number(enteringState[property]));
    const rh = known('relative_humidity') ? Number(enteringState.relative_humidity) : null;
    const dewPoint = known('dew_point') ? unitTools.convert(enteringState.dew_point, 'dew_point', unitTools.nativeUnit('dew_point', system), '°C') : null;
    let target = Math.min(80, t + 5), leavingRH = 95;
    if (kind === 'cooling_coil') {
      target = Math.max(-80, Math.min(t - 5, dewPoint == null ? t - 5 : dewPoint - .5));
      // Below the inlet dew point, 95% RH removes moisture. At the supported
      // temperature floor, or without a solved dew point, retain a safe RH.
      if ((dewPoint == null || target >= dewPoint) && rh != null) leavingRH = Math.max(0, Math.min(95, rh));
    }
    if (kind === 'evaporative') return {kind, efficiency: t <= -80 ? 0 : .8};
    if (kind === 'humidification') {
      let moisture = .001;
      if (rh != null && rh >= 100 - 1e-7) moisture = '';
      else if (rh > 0 && known('humidity_ratio')) {
        const w = Number(enteringState.humidity_ratio);
        const denominator = rh / 100 * (.621945 + w) - w;
        if (denominator > 0) {
          const headroom = .621945 * w / denominator - w;
          moisture = headroom > 1e-10 ? Math.min(.001, headroom / 2) : '';
        }
      }
      return {kind, delta_humidity_ratio: moisture};
    }
    if (kind === 'wheel') return {kind, wheel_type: 'enthalpy', exhaust: {label: 'Return air inlet', dry_bulb: unitTools.convert(24, 'dry_bulb', '°C', unitTools.nativeUnit('dry_bulb', system)), relative_humidity: 50}, sensible_effectiveness: .75, latent_effectiveness: .65, exhaust_flow_ratio: 1};
    return {kind, target_dry_bulb: unitTools.convert(target, 'dry_bulb', '°C', unitTools.nativeUnit('dry_bulb', system)), ...(kind === 'cooling_coil' ? {relative_humidity: leavingRH} : {})};
  }
  function replaceStepKind(step, kind, temperature, system, enteringState = null) {
    const automaticLabels = {
      sensible: ['Sensible treatment', 'Sensible leaving', 'Heated air', 'Reheated air'],
      cooling_coil: ['Coil leaving', 'Cooling coil outlet'],
      evaporative: ['Evaporative cooling', 'Evaporative leaving', 'Evaporatively cooled air'],
      humidification: ['Isothermal humidification', 'Humidified air'],
      wheel: ['Wheel supply leaving', 'Dry wheel supply outlet', 'Enthalpy wheel supply outlet', 'Supply outlet'],
    };
    const label = automaticLabels[step.kind]?.includes(step.label) ? '' : step.label || '';
    return {...defaultStep(kind, temperature, system, enteringState), label};
  }
  function stepFields(step) {
    return step.kind === 'wheel' ? [...(step.total_effectiveness != null ? ['total_effectiveness'] : ['sensible_effectiveness', ...(step.wheel_type === 'enthalpy' ? ['latent_effectiveness'] : [])]), step.exhaust_volume_flow != null ? 'exhaust_volume_flow' : 'exhaust_flow_ratio', step.purge_volume_flow != null ? 'purge_volume_flow' : 'purge_fraction'] : fields[step.kind];
  }
  function replaceWheelEffectiveness(step, mode) {
    if (!['total', 'separate'].includes(mode)) throw new Error('Choose total effectiveness or sensible and latent effectiveness.');
    if (mode === 'total' && step.wheel_type !== 'enthalpy') throw new Error('Total effectiveness requires an enthalpy wheel.');
    const result = {...step};
    if (mode === 'total') {
      result.total_effectiveness ??= result.sensible_effectiveness ?? .75;
      delete result.sensible_effectiveness; delete result.latent_effectiveness;
    } else {
      result.sensible_effectiveness ??= result.total_effectiveness ?? .75;
      if (result.wheel_type === 'enthalpy') result.latent_effectiveness ??= result.total_effectiveness ?? .65;
      else delete result.latent_effectiveness;
      delete result.total_effectiveness;
    }
    return result;
  }
  function validateWheelStep(step, system = 'SI', index = 0) {
    const path = (...keys) => ['steps', index, ...keys];
    if (!['dry', 'enthalpy'].includes(step.wheel_type)) throw inputError(`Step ${index + 1}: choose a dry or enthalpy wheel.`, path('wheel_type'));
    if (step.total_effectiveness != null) {
      if (step.wheel_type !== 'enthalpy') throw inputError('Total effectiveness requires an enthalpy wheel.', path('wheel_type'), path('total_effectiveness'));
      if (step.sensible_effectiveness != null || step.latent_effectiveness != null) throw inputError('Choose total effectiveness or separate sensible and latent effectiveness, not both.', path('total_effectiveness'), path('sensible_effectiveness'), path('latent_effectiveness'));
    }
    const exhaust = step.exhaust;
    if (!exhaust || typeof exhaust !== 'object') throw inputError(`Step ${index + 1}: enter the return air inlet state.`, path('exhaust'));
    const supplied = propertyNames.filter(property => exhaust[property] != null);
    if (supplied.length !== 2) throw inputError(`Step ${index + 1}: choose two known properties for the return air inlet.`, path('exhaust'));
    if (supplied.includes('dew_point') && supplied.includes('humidity_ratio')) throw inputError('Dew point and humidity ratio describe the same moisture content. Choose another return air property.', path('exhaust', 'dew_point'), path('exhaust', 'humidity_ratio'));
    const result = {wheel_type: step.wheel_type, exhaust: {label: String(exhaust.label || 'Return air inlet').slice(0, 64)}};
    for (const property of supplied) {
      const value = finite(exhaust[property], `return air ${stateLabels[property]}`, path('exhaust', property));
      const bounds = unitTools.bounds(property, unitTools.nativeUnit(property, system));
      if (outsideBounds(value, bounds)) throw inputError(`Return air ${stateLabels[property].toLowerCase()} is outside the supported range.`, path('exhaust', property));
      result.exhaust[property] = value;
    }
    if (step.wheel_type === 'dry' && step.latent_effectiveness != null && finite(step.latent_effectiveness, 'Latent effectiveness', path('latent_effectiveness')) !== 0) throw inputError('A dry wheel cannot transfer moisture. Choose an enthalpy wheel for latent effectiveness.', path('wheel_type'), path('latent_effectiveness'));
    if (step.exhaust_volume_flow != null && step.exhaust_flow_ratio != null) throw inputError('Choose return inlet airflow or a mass flow ratio, not both.', path('exhaust_volume_flow'), path('exhaust_flow_ratio'));
    if (step.purge_volume_flow != null && step.purge_fraction != null) throw inputError('Choose purge airflow or a purge percentage, not both.', path('purge_volume_flow'), path('purge_fraction'));
    for (const field of stepFields(step)) {
      if (field.startsWith('purge_')) {
        const value = finite(step[field] === undefined ? 0 : step[field], labels[field], path(field));
        if (value < 0 || field === 'purge_fraction' && value >= 1) throw inputError('Purge must be zero or greater and less than the gross supply outlet airflow.', path(field));
        if (step[field] !== undefined) result[field] = value;
        continue;
      }
      const value = finite(step[field], labels[field], path(field));
      if (field === 'exhaust_volume_flow' ? value <= 0 : field === 'exhaust_flow_ratio' ? value < .000001 || value > 1000000 : value < 0 || value > 1) throw inputError(`Step ${index + 1}: ${labels[field]} is outside the supported range${field === 'exhaust_flow_ratio' ? ' (0.000001 to 1,000,000)' : ''}.`, path(field));
      result[field] = value;
    }
    return result;
  }
  function replaceExhaustProperty(exhaust, oldProperty, newProperty, resolved = null) {
    if (!Object.hasOwn(stateLabels, newProperty)) throw new Error('Choose a supported return air property.');
    if (oldProperty !== newProperty && Object.hasOwn(exhaust, newProperty)) throw new Error('Choose two different return air properties.');
    const result = {...exhaust};
    delete result[oldProperty];
    result[newProperty] = oldProperty === newProperty ? exhaust[oldProperty] : resolved?.[newProperty] ?? '';
    return result;
  }
  function buildPayload(snapshot, draft) {
    if (!Array.isArray(draft?.steps) || draft.steps.length < 1 || draft.steps.length > 11) throw inputError('A process needs between 1 and 11 steps.', ['steps']);
    if (!draft.initial) throw inputError('Choose two known properties for the starting air state.', ['initial']);
    const initial = {label: String(draft.initial.label || 'Entering air').slice(0, 64)};
    const supplied = propertyNames.filter(property => draft.initial[property] != null);
    if (supplied.length !== 2) throw inputError('Choose two known properties for the starting air state.', ['initial']);
    if (supplied.includes('dew_point') && supplied.includes('humidity_ratio')) throw inputError('Dew point and humidity ratio describe the same moisture content. Choose another starting air property.', ['initial', 'dew_point'], ['initial', 'humidity_ratio']);
    for (const property of supplied) {
      const value = finite(draft.initial[property], `starting air ${property.replaceAll('_', ' ')}`, ['initial', property]);
      if (outsideBounds(value, unitTools.bounds(property, unitTools.nativeUnit(property, draft.units)))) throw inputError(`Starting air ${stateLabels[property].toLowerCase()} is outside the supported range.`, ['initial', property]);
      initial[property] = value;
    }
    const steps = draft.steps.map((step, index) => {
      if (!step || !Object.hasOwn(kinds, step.kind)) throw inputError(`Choose a process type for step ${index + 1}.`, ['steps', index, 'kind']);
      const result = {kind: step.kind, label: String(step.label || '').slice(0, 64)};
      if (step.kind === 'sensible' && step.heat_source === 'hot_gas_reheat') result.heat_source = step.heat_source;
      if (step.kind === 'wheel') return {...result, ...validateWheelStep(step, draft.units, index)};
      for (const field of fields[step.kind]) {
        const value = finite(step[field], `step ${index + 1}: ${labels[field]}`, ['steps', index, field]);
        const bounds = field === 'efficiency' ? {min: 0, max: 1} : unitTools.bounds(field, unitTools.nativeUnit(field, draft.units));
        if (outsideBounds(value, bounds)) throw inputError(`Step ${index + 1}: ${labels[field]} is outside the supported range.`, ['steps', index, field]);
        result[field] = value;
      }
      return result;
    });
    const converted = unitTools.convertRecipe({initial, steps}, draft.units, snapshot.units);
    const basis = snapshot.atmosphereMode === 'pressure' ? 'pressure' : 'elevation';
    const atmosphere = finite(snapshot.atmosphereValue, basis, [basis]);
    const payload = {units: snapshot.units, title: snapshot.activeRecipe?.inputs?.title || 'Air treatment process', initial: converted.initial, steps: converted.steps,
      [basis]: atmosphere, chart_options: copy(snapshot.chartOptions || {layers: ['grid', 'rh', 'wetbulb'], show_logo: true})};
    if (snapshot.massFlow != null && String(snapshot.massFlow).trim() !== '') {
      payload.dry_air_mass_flow = finite(snapshot.massFlow, 'Dry-air mass flow', ['dry_air_mass_flow']);
      if (payload.dry_air_mass_flow <= 0) throw inputError('Dry-air mass flow must be greater than zero.', ['dry_air_mass_flow']);
    }
    return payload;
  }
  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined') module.exports = {defaultStep, replaceStepKind, buildPayload, validateWheelStep, replaceExhaustProperty, replaceWheelEffectiveness};
    return;
  }
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const display = unitTools.format;
  let editingStep=0, exhaustMount=null, mountedExhaust=null, exhaustPlaceholder=null;
  let api, host, draft = null, source = null, dirty = false, busy = false, message = '', failed = false, unitChoices = [], operationRevision = 0, editRevision = 0, autoTimer = null, lastContext = null, pendingRestore = null;
  function controlsEvent(name) {
    const detail={host,stepIndex:editingStep,draft:copy(draft),dirty,busy};
    document.dispatchEvent(new CustomEvent(`psychro:process-controls-${name}`, {detail}));
    if(name==='after-render')document.dispatchEvent(new CustomEvent('psychro:process-controls-rendered', {detail}));
  }
  function restoreExhaust() {
    if(mountedExhaust){
      if(exhaustPlaceholder?.parentNode)exhaustPlaceholder.replaceWith(mountedExhaust);
      else if(host)host.append(mountedExhaust);
    }
    mountedExhaust=null;exhaustPlaceholder=null;
  }
  function placeExhaust() {
    if(!exhaustMount?.container?.isConnected||!draft)return false;
    const index=exhaustMount.stepIndex??editingStep;
    const fieldset=host.querySelector(`[data-process-exhaust-step="${index}"]`);
    if(!fieldset)return false;
    exhaustPlaceholder=document.createComment('Wheel exhaust controls');fieldset.before(exhaustPlaceholder);
    mountedExhaust=fieldset;exhaustMount.container.append(fieldset);return true;
  }
  function mountWheelExhaust(container, stepIndex=null) {
    if(container!=null&&container.nodeType!==1)throw new Error('Choose an element to contain the exhaust controls.');
    if(stepIndex!=null&&(!Number.isInteger(stepIndex)||stepIndex<0))throw new Error('Choose a valid process step index.');
    const wantedIndex=stepIndex??editingStep;
    if(container&&exhaustMount?.container===container&&mountedExhaust?.parentNode===container&&Number(mountedExhaust.dataset.processExhaustStep)===wantedIndex){
      exhaustMount.stepIndex=stepIndex;return true;
    }
    if(container==null&&!exhaustMount&&!mountedExhaust)return false;
    restoreExhaust();exhaustMount=container?{container,stepIndex}:null;
    return placeExhaust();
  }
  function selectStep(index) {
    if(!draft||!Number.isInteger(index)||index<0||index>=draft.steps.length)return false;
    if(editingStep!==index){editingStep=index;render();}
    return true;
  }
  function controlRoots(){return [host,mountedExhaust].filter(Boolean);}
  function findControl(selector){for(const root of controlRoots()){const found=root.querySelector(selector);if(found)return found;}return null;}
  function allControls(selector){return [...new Set(controlRoots().flatMap(root=>[...root.querySelectorAll(selector)]))];}
  function ownsEvent(event){return Boolean(draft&&event.target?.nodeType===1&&controlRoots().some(root=>root.contains(event.target)));}
  function active(snapshot) { return snapshot.mode === 'process' && snapshot.activeRecipe?.endpoint === '/api/simulate' ? snapshot.activeRecipe.inputs : null; }
  function sourceKey(recipe) { return recipe ? JSON.stringify({units: recipe.units, initial: recipe.initial, steps: recipe.steps}) : null; }
  function fieldUnit(field, index) {
    const options = field === 'efficiency' ? ['%', 'fraction'] : unitTools.options(field);
    const chosen = unitChoices[index]?.[field];
    return options.includes(chosen) ? chosen : ['efficiency', 'sensible_effectiveness', 'latent_effectiveness', 'total_effectiveness', 'purge_fraction'].includes(field) ? '%' : field === 'delta_humidity_ratio' ? draft.units === 'IP' ? 'grains/lb' : 'g/kg' : unitTools.nativeUnit(field, draft.units);
  }
  function toDisplay(value, field, unit) {
    if (value === '' || value == null) return '';
    return field === 'efficiency' ? value * (unit === '%' ? 100 : 1) : unitTools.convert(value, field, unitTools.nativeUnit(field, draft.units), unit);
  }
  function fromDisplay(value, field, unit) {
    if (value.trim() === '') return '';
    return field === 'efficiency' ? finite(value, labels[field]) / (unit === '%' ? 100 : 1) : unitTools.convert(value, field, unit, unitTools.nativeUnit(field, draft.units));
  }
  function markEdited({record = true} = {}) {
    if (!dirty && record) api.checkpoint('Edit process steps');
    dirty = true; editRevision++; message = 'Updating process…'; failed = false;
    api.invalidate?.(); updateStatus();
    clearTimeout(autoTimer);autoTimer=setTimeout(()=>void apply({automatic:true}),250);
  }
  function updateStatus() {
    if (!host) return;
    const status = host.querySelector('.process-editor-status');
    if (status) { status.textContent = failed ? '' : message; status.hidden = failed; status.classList.remove('is-error'); }
    const apply = host.querySelector('[data-process-apply]');
    if (apply) { apply.disabled = busy || !draft?.steps.length; apply.textContent = busy ? 'Calculating…' : 'Recalculate'; }
    host.classList.toggle('has-draft', dirty);
    host.setAttribute('aria-busy', String(busy));
    document.dispatchEvent(new CustomEvent('psychro:process-status',{detail:{message:failed?'Check highlighted inputs.':busy?'Calculating process…':dirty?'Updating process…':'',error:failed}}));
  }
  function fieldMarkup(step, index, field) {
    if (field.startsWith('purge_') && step[field] === undefined) step = {...step, [field]: 0};
    const selected = fieldUnit(field, index), options = field === 'efficiency' ? ['%', 'fraction'] : unitTools.options(field);
    const bounds = field === 'efficiency' ? {min: 0, max: selected === '%' ? 100 : 1} : unitTools.bounds(field, selected);
    if (bounds.min != null) bounds.min = Math.floor(bounds.min * 100) / 100;
    if (bounds.max != null) bounds.max = Math.ceil(bounds.max * 100) / 100;
    const efficiency=['efficiency','sensible_effectiveness','latent_effectiveness','total_effectiveness'].includes(field);
    const percent=Number.isFinite(step[field])?step[field]*100:0;
    return `<label class="process-parameter${efficiency?' process-efficiency':''}"><span>${escape(labels[field])}</span><span class="process-parameter-value"><input type="number" step="any" inputmode="decimal" required value="${escape(display(toDisplay(step[field], field, selected)))}" ${bounds.min != null ? `min="${bounds.min}"` : ''} ${bounds.max != null ? `max="${bounds.max}"` : ''} data-process-field="${field}" data-step="${index}" aria-label="Step ${index + 1} ${escape(labels[field].toLowerCase())}"><select data-process-unit="${field}" data-step="${index}" aria-label="Step ${index + 1} ${escape(labels[field].toLowerCase())} unit">${options.map(option => `<option${option === selected ? ' selected' : ''}>${escape(option)}</option>`).join('')}</select></span>${efficiency?`<span class="efficiency-slider-row"><input type="range" min="0" max="100" step="0.1" value="${escape(percent)}" data-process-efficiency="${field}" data-step="${index}" aria-label="Step ${index+1} ${escape(labels[field].toLowerCase())} percent" aria-valuetext="${escape(display(percent))}%"><output data-process-percent="${field}" data-step="${index}">${escape(display(percent))}%</output></span><span class="efficiency-scale"><span>0%</span><span>100%</span></span>`:''}</label>`;
  }
  function exhaustUnit(property, index) {
    const chosen = unitChoices[index]?.[`exhaust_${property}`];
    return unitTools.options(property).includes(chosen) ? chosen : property === 'humidity_ratio' ? draft.units === 'IP' ? 'grains/lb' : 'g/kg' : unitTools.nativeUnit(property, draft.units);
  }
  function changeWheelFlowBasis(index, basis, {record = true, resolvedResult = null} = {}) {
    const step = draft?.steps[index], result = resolvedResult || api.getResult(), wheel = result?.segments?.[index]?.wheel;
    if (!step || step.kind !== 'wheel') return;
    if ((step.exhaust_volume_flow != null ? 'volume' : 'ratio') === basis) return;
    if ((!resolvedResult && !api.isFresh()) || !wheel || result.units.system !== draft.units) throw new Error('Complete the air conditions and outside airflow before changing the return inlet flow input.');
    let value;
    const snapshot = api.getSnapshot(), flow = window.PsychroFlow;
    let supplyConfig = null;
    if (basis === 'volume') {
      if (!(wheel.exhaust_dry_air_mass_flow > 0)) throw new Error('Enter outside airflow before setting actual return inlet airflow.');
      value = wheel.exhaust_dry_air_mass_flow * wheel.exhaust_inlet.specific_volume;
      const config = flow.configFor(snapshot);
      const firstAbsolute = draft.steps.findIndex(item => item.kind === 'wheel');
      const limit = firstAbsolute < 0 ? index : Math.min(index, firstAbsolute);
      if (flow.isVolume(config.unit) && config.referenceIndex > limit) {
        const massSI = result.dry_air_mass_flow / (draft.units === 'IP' ? flow.KG_S_TO_LB_MIN : 1);
        supplyConfig = {...config, referenceIndex: limit, value: String(flow.flowFromMass(massSI, config.unit, result.states[limit], draft.units))};
      }
    } else value = wheel.exhaust_flow_ratio;
    markEdited({record});
    if (supplyConfig) api.setExtra('airflow', supplyConfig);
    if (basis === 'volume') { delete step.exhaust_flow_ratio; step.exhaust_volume_flow = value; }
    else { delete step.exhaust_volume_flow; step.exhaust_flow_ratio = value; }
  }
  function exhaustMarkup(step, index) {
    const properties = propertyNames.filter(property => Object.hasOwn(step.exhaust || {}, property));
    return `<fieldset class="process-wheel-exhaust" data-process-exhaust-step="${index}"><legend>Return air inlet</legend><p>Choose any two independent known properties.</p>${properties.map((property, slot) => {
      const unit = exhaustUnit(property, index), bounds = unitTools.bounds(property, unit);
      if (bounds.min != null) bounds.min = Math.floor(bounds.min * 100) / 100;
      if (bounds.max != null) bounds.max = Math.ceil(bounds.max * 100) / 100;
      const value = unitTools.convert(step.exhaust[property], property, unitTools.nativeUnit(property, draft.units), unit);
      return `<div class="process-wheel-property"><label class="process-wheel-property-name"><span>Known property ${slot + 1}</span><select data-exhaust-property="${property}" data-step="${index}" aria-label="Step ${index + 1} return air property ${slot + 1}">${propertyNames.map(choice => `<option value="${choice}"${choice === property ? ' selected' : ''}${choice !== property && properties.includes(choice) ? ' disabled' : ''}>${stateLabels[choice]}</option>`).join('')}</select></label><span class="process-parameter-value"><input type="number" step="any" inputmode="decimal" required value="${escape(display(value))}" ${bounds.min != null ? `min="${bounds.min}"` : ''} ${bounds.max != null ? `max="${bounds.max}"` : ''} data-exhaust-value="${property}" data-step="${index}" aria-label="Step ${index + 1} return air ${escape(stateLabels[property].toLowerCase())}"><select data-exhaust-unit="${property}" data-step="${index}" aria-label="Step ${index + 1} return air ${escape(stateLabels[property].toLowerCase())} unit">${unitTools.options(property).map(choice => `<option${choice === unit ? ' selected' : ''}>${escape(choice)}</option>`).join('')}</select></span></div>`;
    }).join('')}<div class="process-wheel-airflow"><label class="process-wheel-property-name"><span>Return inlet flow</span><select data-wheel-flow-basis data-step="${index}" aria-label="Step ${index + 1} return inlet flow"><option value="volume"${step.exhaust_volume_flow != null ? ' selected' : ''}>Actual airflow</option><option value="ratio"${step.exhaust_volume_flow == null ? ' selected' : ''}>Dry-air mass ratio</option></select></label>${fieldMarkup(step, index, step.exhaust_volume_flow != null ? 'exhaust_volume_flow' : 'exhaust_flow_ratio')}<p>Actual airflow is measured at this return air inlet. Each inlet uses its own air density.</p></div></fieldset>`;
  }
  function wheelMarkup(step, index) {
    return `<label class="process-parameter process-wheel-type"><span>Wheel type</span><select data-wheel-type data-step="${index}" aria-label="Step ${index + 1} wheel type"><option value="dry"${step.wheel_type === 'dry' ? ' selected' : ''}>Dry wheel (sensible only)</option><option value="enthalpy"${step.wheel_type === 'enthalpy' ? ' selected' : ''}>Enthalpy wheel (sensible + latent)</option></select></label>${exhaustMarkup(step, index)}${step.wheel_type === 'enthalpy' ? `<label class="process-parameter process-wheel-type"><span>Effectiveness input</span><select data-wheel-effectiveness-mode data-step="${index}" aria-label="Step ${index + 1} effectiveness input"><option value="separate"${step.total_effectiveness == null ? ' selected' : ''}>Sensible and latent</option><option value="total"${step.total_effectiveness != null ? ' selected' : ''}>Total effectiveness</option></select></label>${step.total_effectiveness != null ? '<p class="process-editor-note">Uses the same effectiveness for moisture transfer to estimate both outlet states.</p>' : ''}` : ''}`;
  }
  function purgeMarkup(step, index) {
    const volume = step.purge_volume_flow != null;
    return `<section class="process-wheel-purge"><label class="process-wheel-property-name"><span>Purge input</span><select data-wheel-purge-basis data-step="${index}" aria-label="Step ${index + 1} purge input"><option value="fraction"${volume ? '' : ' selected'}>Percentage of gross supply</option><option value="volume"${volume ? ' selected' : ''}>Actual airflow</option></select></label>${fieldMarkup(step, index, volume ? 'purge_volume_flow' : 'purge_fraction')}<p>${volume ? 'Actual airflow at the calculated supply outlet.' : 'Percentage of gross supply outlet airflow.'} Use 0 for no purge. Diverted air leaves through the exhaust.</p><output data-purge-result="${index}" class="process-purge-result" aria-live="polite"></output><p class="process-purge-assumption">Purge allowance holds wheel effectiveness fixed and neglects additional exchange in the purge sector.</p></section>`;
  }
  function changePurgeBasis(index, basis) {
    const step = draft?.steps[index];
    if (!step || step.kind !== 'wheel') return;
    const currentField = step.purge_volume_flow != null ? 'purge_volume_flow' : 'purge_fraction';
    const targetField = basis === 'volume' ? 'purge_volume_flow' : 'purge_fraction';
    if (currentField === targetField) return;
    let value = 0;
    if (finite(step[currentField] ?? 0, labels[currentField]) !== 0) {
      const result = api.getResult(), wheel = result?.segments?.[index]?.wheel;
      if (!api.isFresh() || result?.units?.system !== draft.units || wheel?.[targetField] == null) throw new Error('Wait for the current calculation before changing the purge input.');
      value = wheel[targetField];
    }
    markEdited(); delete step[currentField]; step[targetField] = value;
  }
  function render() {
    if (!host) return;
    restoreExhaust();controlsEvent('before-render');
    host.hidden = !draft;
    if (!draft) { host.replaceChildren();controlsEvent('after-render');return; }
    host.innerHTML = `<div class="process-editor-heading"><h4>Process Steps</h4><span>${draft.steps.length} / 11</span></div><p class="process-editor-start">Starting air: <strong>${escape(draft.initial.label || 'Air state')}</strong>.</p>
      <div class="process-editor-list">${draft.steps.map((step, index) => `<fieldset class="process-editor-step"><legend>Step ${index + 1}</legend><div class="process-step-heading"><select data-process-kind data-step="${index}" aria-label="Step ${index + 1} process type">${Object.entries(kinds).map(([kind, label]) => `<option value="${kind}"${kind === step.kind ? ' selected' : ''}>${label}</option>`).join('')}</select><button type="button" data-process-remove="${index}" aria-label="Remove step ${index + 1}" ${draft.steps.length === 1 ? 'disabled title="A process needs at least one step."' : ''}>Remove</button></div><label class="process-parameter process-step-name"><span>Leaving state name <small>(optional)</small></span><input type="text" maxlength="64" value="${escape(step.label || '')}" placeholder="${escape(kinds[step.kind])}" data-process-label data-step="${index}" aria-label="Step ${index + 1} leaving state name"></label>${step.kind === 'wheel' ? wheelMarkup(step, index) : ''}${stepFields(step).filter(field => !['exhaust_volume_flow', 'exhaust_flow_ratio', 'purge_fraction', 'purge_volume_flow'].includes(field)).map(field => fieldMarkup(step, index, field)).join('')}${step.kind === 'wheel' ? purgeMarkup(step, index) : ''}<p class="process-editor-note">${step.heat_source === 'hot_gas_reheat' ? 'Hot gas reheat warms the air using recovered refrigerant heat. Humidity ratio stays constant.' : notes[step.kind]}</p></fieldset>`).join('')}</div>
      <div class="process-editor-actions"><button type="button" class="secondary-button" data-process-add ${draft.steps.length >= 11 ? 'disabled' : ''}>Add Step</button><button type="button" class="secondary-button" data-process-reset>${source ? 'Discard Edits' : 'Cancel'}</button><button type="button" class="primary-button" data-process-apply>Apply Process</button></div><p class="process-editor-status" role="status" aria-live="polite"></p>`;
    editingStep=Math.min(Math.max(0,editingStep),draft.steps.length-1);
    host.querySelectorAll('.process-editor-step').forEach((step,index)=>{step.hidden=index!==editingStep;});
    placeExhaust();updateStatus();controlsEvent('after-render');
  }
  function loadRecipe(recipe) {
    editingStep=Math.max(0,api.getSelectedIndex()-1);
    draft = copy(recipe); source = sourceKey(recipe); dirty = false; message = ''; failed = false;
    unitChoices = copy(api.getSnapshot().extras?.processFieldUnits || []);
  }
  function contextKey(snapshot) {
    return JSON.stringify({units:snapshot.units,initial:active(snapshot)?.initial,
      atmosphereMode:snapshot.atmosphereMode,atmosphereValue:snapshot.atmosphereValue,
      airflow:snapshot.extras?.airflow,massFlow:snapshot.extras?.airflow?null:snapshot.massFlow});
  }
  function sync(snapshot = api.getSnapshot()) {
    const recipe = active(snapshot), key = sourceKey(recipe), context=contextKey(snapshot);
    const changedContext=lastContext!=null&&context!==lastContext;lastContext=context;
    if(!recipe){
      if(draft){operationRevision++;editRevision++;clearTimeout(autoTimer);busy=false;draft=null;source=null;dirty=false;message='';failed=false;render();}
      return;
    }
    if (pendingRestore) {
      const restored = pendingRestore; pendingRestore = null;
      loadRecipe(recipe);
      draft = unitTools.convertRecipe(restored, restored.units, snapshot.units);
      draft.initial = copy(recipe.initial);
      dirty = true; editRevision++; message = 'Updating process…';
      clearTimeout(autoTimer); autoTimer = setTimeout(() => void apply({automatic: true}), 250);
      render(); return;
    }
    // An atmosphere, inlet or airflow edit can cancel the request before its
    // result arrives. Keep that newest context with the pending process edits.
    if(draft&&dirty&&changedContext){
      const changedUnits=draft.units!==snapshot.units;
      if(changedUnits)draft=unitTools.convertRecipe(draft,draft.units,snapshot.units);
      draft.initial=copy(recipe.initial);source=key;editRevision++;failed=false;message='Updating process…';
      clearTimeout(autoTimer);autoTimer=setTimeout(()=>void apply({automatic:true}),250);updateStatus();
      if(changedUnits)render();
    }
    if (busy) return;
    if (!draft || key !== source) {
      if (draft && dirty && source) {
        if (draft.units !== snapshot.units) draft = unitTools.convertRecipe(draft, draft.units, snapshot.units);
        draft.initial = copy(recipe.initial); source = key;
      } else loadRecipe(recipe);
      render();
    }
  }
  function priorTemperature(index) {
    const resolved = priorState(index);
    if(resolved?.dry_bulb!=null)return resolved.dry_bulb;
    for (let i = index - 1; i >= 0; i--) if (Number.isFinite(Number(draft.steps[i].target_dry_bulb)) && draft.steps[i].target_dry_bulb !== '') return Number(draft.steps[i].target_dry_bulb);
    const result = api.getResult();
    const value = draft.initial.dry_bulb ?? (result?.states[0]?.dry_bulb == null ? null
      : unitTools.convert(result.states[0].dry_bulb, 'dry_bulb', unitTools.nativeUnit('dry_bulb', result.units.system), unitTools.nativeUnit('dry_bulb', draft.units)));
    return value == null ? unitTools.convert(25, 'dry_bulb', '°C', unitTools.nativeUnit('dry_bulb', draft.units)) : Number(value);
  }
  function priorState(index) {
    const result=api.getResult(), inputs=result?.inputs;
    if(!result?.states[index]||!inputs?.initial)return index===0?draft.initial:null;
    const converted=unitTools.convertRecipe(inputs,result.units.system,draft.units);
    const sameInitial=propertyNames.every(property=>converted.initial[property]===draft.initial[property]);
    const sameSteps=JSON.stringify(converted.steps?.slice(0,index))===JSON.stringify(draft.steps.slice(0,index));
    const snapshot=api.getSnapshot(),basis=snapshot.atmosphereMode==='pressure'?'pressure':'elevation';
    const sameAtmosphere=Number(snapshot.atmosphereValue)===Number(converted[basis]);
    if(!sameInitial||!sameSteps||!sameAtmosphere)return index===0?draft.initial:null;
    return unitTools.convertRecipe({states:[result.states[index]]},result.units.system,draft.units).states[0];
  }
  function appendStep() {
    if (!draft || draft.steps.length >= 11) return;
    const step=defaultStep('sensible',priorTemperature(draft.steps.length),draft.units,priorState(draft.steps.length));
    markEdited(); draft.steps.push(step); editingStep=draft.steps.length-1; render();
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
  function prepareRestore(snapshot) {
    // Undo and tab switches replace the whole workspace. Only ordinary
    // live input/unit updates should preserve a draft's unsubmitted steps.
    operationRevision++;editRevision++;clearTimeout(autoTimer);
    draft = null; source = null; dirty = false; busy = false;
    message = ''; failed = false; unitChoices = [];lastContext=null;
    pendingRestore = snapshot?.processDraft ? copy(snapshot.processDraft) : null;
    render();
  }
  function reportError(error, controls = []) {
    message = error.message || 'Check the process inputs.'; failed = true;
    window.PsychroValidation?.report(error, {controls});
    updateStatus();
  }
  async function apply({automatic = false} = {}) {
    clearTimeout(autoTimer);
    if (!draft || busy) return null;
    const sourceControls=document.querySelectorAll('#state-inputs input, #state-inputs select, #atmosphere-value, #mass-flow, #process-airflow-value');
    const invalid=[...allControls('input'),...sourceControls].filter(control=>!control.disabled&&!control.checkValidity());
    if(invalid.length){
      window.PsychroValidation?.reportInvalid(invalid);
      if(!automatic)invalid[0].focus?.({preventScroll:false});
      message='Check the process inputs.';failed=true;updateStatus();return null;
    }
    let payload;
    try { payload = buildPayload(api.getSnapshot(), draft); }
    catch (error) { reportError(error); return null; }
    const revision = ++operationRevision, submittedEdit = editRevision, selected = api.getSelectedIndex(), editor = editingStep;
    busy = true; message = 'Calculating process…'; failed = false; updateStatus();
    try {
      const result = await api.execute('/api/simulate', payload, {label: 'Edit process steps', record: !dirty, preservePreset: true, reportErrors: false});
      if (revision !== operationRevision) return null;
      if (result && submittedEdit === editRevision) {
        loadRecipe(api.getSnapshot().activeRecipe.inputs);editingStep=editor;message='Updates automatically as you edit.';
        api.selectState(Math.min(selected,result.states.length-1));
      }
      return result;
    } catch (error) {
      if (revision === operationRevision && submittedEdit === editRevision && error.name !== 'AbortError') reportError(error);
      return null;
    } finally {
      if (revision === operationRevision) {
        busy = false; updateStatus();
        if (dirty && submittedEdit !== editRevision) { clearTimeout(autoTimer);autoTimer=setTimeout(()=>void apply({automatic:true}),150); }
      }
    }
  }
  function syncEfficiency(index, field) {
    if(!['efficiency','sensible_effectiveness','latent_effectiveness','total_effectiveness'].includes(field))return;
    const value=draft.steps[index][field],valid=value!==''&&value!=null&&Number.isFinite(value)&&value>=0&&value<=1;
    const slider=host.querySelector(`[data-process-efficiency="${field}"][data-step="${index}"]`),output=host.querySelector(`[data-process-percent="${field}"][data-step="${index}"]`);
    if(slider&&valid){slider.value=String(value*100);slider.setAttribute('aria-valuetext',`${display(value*100)}%`);}
    if(output)output.textContent=valid?`${display(value*100)}%`:'Check value';
  }
  function setup() {
    if (host || !window.PsychroApp) return;
    api = window.PsychroApp;
    const inputs = document.getElementById('state-inputs'); if (!inputs) return;
    host = document.createElement('section'); host.id = 'process-parameter-editor'; host.className = 'process-parameter-editor'; host.hidden = true; host.setAttribute('aria-label', 'Process step settings'); inputs.after(host);
    document.addEventListener('input', event => {
      if(!ownsEvent(event))return;
      const sliderField=event.target.dataset.processEfficiency,field = sliderField||event.target.dataset.processField, index = Number(event.target.dataset.step);
      if (field) {
        markEdited();
        try {
          const value = sliderField?Number(event.target.value)/100:fromDisplay(event.target.value, field, fieldUnit(field, index));
          draft.steps[index][field] = value;event.target.setCustomValidity('');
          if(sliderField){const numeric=host.querySelector(`[data-process-field="${field}"][data-step="${index}"]`);numeric.value=display(toDisplay(value,field,fieldUnit(field,index)));numeric.setCustomValidity('');}
          syncEfficiency(index,field);
        } catch (error) { draft.steps[index][field]='';event.target.setCustomValidity(error.message);reportError(error,[event.target]); }
      } else if (event.target.dataset.exhaustValue) {
        const property = event.target.dataset.exhaustValue;
        markEdited();
        try {
          const raw=event.target.value,value=raw.trim()===''?'':unitTools.convert(raw, property, exhaustUnit(property, index), unitTools.nativeUnit(property, draft.units));
          draft.steps[index].exhaust[property] = value; event.target.setCustomValidity('');
        } catch (error) { draft.steps[index].exhaust[property]='';event.target.setCustomValidity(error.message);reportError(error,[event.target]); }
      } else if (event.target.hasAttribute('data-process-label')) { markEdited(); draft.steps[index].label = event.target.value; }
    });
    document.addEventListener('focusout', event => {
      if(!ownsEvent(event))return;
      const field = event.target.dataset.processField, property = event.target.dataset.exhaustValue, index = Number(event.target.dataset.step);
      if (!event.target.validity?.valid) return;
      if (field) event.target.value = display(toDisplay(draft.steps[index][field], field, fieldUnit(field, index)));
      else if (property) event.target.value = display(unitTools.convert(draft.steps[index].exhaust[property], property, unitTools.nativeUnit(property, draft.units), exhaustUnit(property, index)));
    });
    document.addEventListener('change', event => {
      if(!ownsEvent(event))return;
      const index = Number(event.target.dataset.step), field = event.target.dataset.processUnit;
      if (field) { unitChoices[index] = {...unitChoices[index], [field]: event.target.value}; api.setExtra('processFieldUnits', unitChoices); render(); findControl(`[data-process-unit="${field}"][data-step="${index}"]`)?.focus(); }
      else if (event.target.hasAttribute('data-wheel-purge-basis')) {
        try { changePurgeBasis(index, event.target.value); render(); findControl(`[data-wheel-purge-basis][data-step="${index}"]`)?.focus(); }
        catch (error) { event.target.value = draft.steps[index].purge_volume_flow != null ? 'volume' : 'fraction';reportError(error,[event.target]); }
      }
      else if (event.target.hasAttribute('data-wheel-flow-basis')) {
        try { changeWheelFlowBasis(index, event.target.value); render(); findControl(`[data-wheel-flow-basis][data-step="${index}"]`)?.focus(); }
        catch (error) { event.target.value = draft.steps[index].exhaust_volume_flow != null ? 'volume' : 'ratio';reportError(error,[event.target]); }
      }
      else if (event.target.hasAttribute('data-wheel-effectiveness-mode')) {
        try {
          const step = replaceWheelEffectiveness(draft.steps[index], event.target.value);
          markEdited(); draft.steps[index] = step; render();
          host.querySelector(`[data-wheel-effectiveness-mode][data-step="${index}"]`)?.focus();
        } catch (error) { reportError(error, [event.target]); }
      }
      else if (event.target.hasAttribute('data-process-kind')) { const step=replaceStepKind(draft.steps[index],event.target.value,priorTemperature(index),draft.units,priorState(index));markEdited();draft.steps[index]=step;unitChoices[index]={};api.setExtra('processFieldUnits',unitChoices);render(); }
      else if (event.target.hasAttribute('data-wheel-type')) {
        markEdited(); draft.steps[index].wheel_type = event.target.value;
        draft.steps[index] = replaceWheelEffectiveness(draft.steps[index], event.target.value === 'enthalpy' && draft.steps[index].total_effectiveness != null ? 'total' : 'separate');
        render(); host.querySelector(`[data-wheel-type][data-step="${index}"]`)?.focus();
      } else if (event.target.dataset.exhaustUnit) {
        const property = event.target.dataset.exhaustUnit;
        unitChoices[index] = {...unitChoices[index], [`exhaust_${property}`]: event.target.value};
        api.setExtra('processFieldUnits', unitChoices); render(); findControl(`[data-exhaust-unit="${property}"][data-step="${index}"]`)?.focus();
      } else if (event.target.dataset.exhaustProperty) {
        const property = event.target.dataset.exhaustProperty, next = event.target.value, step = draft.steps[index];
        try {
          const result = api.getResult(), previous = result?.inputs?.steps[index]?.exhaust;
          const resolved = result?.units?.system === draft.units && previous && propertyNames.every(name => previous[name] === step.exhaust[name]) ? result.segments[index]?.wheel?.exhaust_inlet : null;
          const replacement = replaceExhaustProperty(step.exhaust, property, next, resolved);
          markEdited(); step.exhaust = replacement; render(); findControl(`[data-exhaust-value="${next}"][data-step="${index}"]`)?.focus();
        } catch (error) { event.target.value = property;reportError(error,[event.target]); }
      }
    });
    document.addEventListener('click', event => {
      if(!ownsEvent(event))return;
      const button = event.target.closest('button'); if (!button) return;
      if (button.hasAttribute('data-process-add')) appendStep();
      else if (button.hasAttribute('data-process-remove')) { markEdited(); const index = Number(button.dataset.processRemove); draft.steps.splice(index, 1); unitChoices.splice(index, 1); render(); }
      else if (button.hasAttribute('data-process-apply')) void apply();
      else if (button.hasAttribute('data-process-reset')) { operationRevision++;editRevision++;busy=false;clearTimeout(autoTimer);const recipe = active(api.getSnapshot()); if (recipe) loadRecipe(recipe); else { draft = null; dirty = false; } render(); api.refresh(); }
    });
    document.getElementById('process-form')?.addEventListener('submit', event => {
      if (!dirty || !draft) return; event.preventDefault(); event.stopImmediatePropagation(); void apply();
    }, true);
    for (const name of ['inputs', 'result', 'change']) api.on(name, ({snapshot}) => sync(snapshot || api.getSnapshot()));
    api.on('preset-loaded', () => {
      if (!draft || !api.isFresh() || !(api.getResult()?.dry_air_mass_flow > 0)) return;
      const resolvedResult = api.getResult();
      const indices = draft.steps.flatMap((step, index) => step.kind === 'wheel' && step.exhaust_volume_flow == null ? [index] : []);
      // Presets start with independent stream flows while retaining their initial physical balance.
      for (const index of indices) {
        try { changeWheelFlowBasis(index, 'volume', {record: false, resolvedResult}); }
        catch (error) { reportError(error); break; }
      }
      if (indices.length) render();
    });
    api.on('selection',()=>{if(draft&&!busy){editingStep=Math.max(0,api.getSelectedIndex()-1);render();}});
    sync();
  }
  window.PsychroProcessControls = {open, apply, prepareRestore, isDirty: () => dirty, isBusy:()=>busy, getDraft:()=>copy(draft), getSelectedStep:()=>editingStep, selectStep, mountWheelExhaust, defaultStep, validateWheelStep};
  if (window.PsychroApp) setup(); else document.addEventListener('psychro:ready', setup, {once: true});
})();
