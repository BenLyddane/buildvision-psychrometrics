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
    cooling: {name: 'Cooling coil', label: 'Cooling coil outlet', note: 'Set leaving temperature and RH. The coil can remove moisture.', fields: ['temperature', 'rh']},
    heating: {name: 'Sensible heating', label: 'Heated air', note: 'Raise temperature while keeping humidity ratio constant.', fields: ['temperature']},
    sensible: {name: 'Sensible temperature change', label: 'Leaving air', note: 'Change temperature while keeping humidity ratio constant.', fields: ['temperature']},
    evaporative: {name: 'Evaporative cooling', label: 'Evaporatively cooled air', note: 'Cool and add moisture at constant enthalpy.', fields: ['efficiency']},
    dry_wheel: {name: 'Dry sensible wheel', label: 'Dry wheel supply outlet', note: 'Recover sensible heat without transferring moisture. Return/outside inlet ratio uses dry-air mass, not CFM. Both outlets must remain at or below saturation.', fields: ['sensible_effectiveness', 'exhaust_flow_ratio']},
    enthalpy_wheel: {name: 'Enthalpy wheel', label: 'Enthalpy wheel supply outlet', note: 'Recover sensible heat and transfer water vapor between separate air streams. Return/outside inlet ratio uses dry-air mass, not CFM.', fields: ['sensible_effectiveness', 'latent_effectiveness', 'exhaust_flow_ratio']},
    humidification: {name: 'Isothermal humidification', label: 'Humidified air', note: 'Add moisture while keeping dry-bulb temperature constant.', fields: ['moisture']}
  };
  let api, host, panel, quickActions, kindSelect, fields, contextText, note, errorText, submit, closeButton, mixSelect;
  const airProperties = [['dry_bulb','Dry bulb'],['wet_bulb','Wet bulb'],['dew_point','Dew point'],['relative_humidity','Relative humidity'],['humidity_ratio','Humidity ratio'],['enthalpy','Enthalpy'],['specific_volume','Specific volume'],['density','Moist-air density']];
  const isWheel = kind => ['dry_wheel', 'enthalpy_wheel'].includes(kind);
  let exhaustState = null;
  let busy = false, openKind = null, contextKey = '', returnFocus = null;

  function sourceContext(snapshot, result, index) {
    if (!result?.states?.[index] || result.units?.system !== snapshot.units) throw new Error('Calculate the current air conditions first.');
    const append = result.kind === 'simulated_process' && index === result.states.length - 1 && Array.isArray(result.inputs?.steps);
    return {state: result.states[index], append, steps: append ? result.inputs.steps : []};
  }

  function inputError(message, ...paths) {
    return Object.assign(new Error(message), {issues: paths.map(path => ({path, message}))});
  }

  function numeric(value, label, path = []) {
    if (!['number', 'string'].includes(typeof value) || String(value).trim() === '' || !Number.isFinite(Number(value))) throw inputError(`Enter a valid ${label}.`, path);
    return Number(value);
  }

  function sourceMassFlow(result, index) {
    const stateMass = result.state_dry_air_mass_flows?.[index] ?? result.dry_air_mass_flow;
    if (stateMass == null) return undefined;
    let mass = numeric(stateMass, 'dry-air mass flow');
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
    if (name.startsWith('exhaust_') && airProperties.some(([key]) => key === name.slice(8))) return name.slice(8);
    const properties = {sensible_effectiveness: 'sensible_effectiveness', latent_effectiveness: 'latent_effectiveness', total_effectiveness: 'total_effectiveness', exhaust_volume_flow: 'exhaust_volume_flow', exhaust_flow_ratio: 'exhaust_flow_ratio', temperature: 'dry_bulb', rh: 'relative_humidity', efficiency: 'relative_humidity', moisture: 'humidity_ratio'};
    if (!Object.hasOwn(properties, name)) throw new Error('Choose a supported process input.');
    return properties[name];
  }

  function fieldBasis(name, system) {
    return name === 'moisture' ? system === 'IP' ? 'grains/lb' : 'g/kg' : unitTools.nativeUnit(fieldProperty(name), system);
  }

  function convertField(value, name, fromUnit, toUnit) {
    try { return unitTools.convert(value, fieldProperty(name), fromUnit, toUnit); }
    catch (error) { throw inputError(error.message, ['action', name]); }
  }

  function normalizeValues(kind, values, selectedUnits, system) {
    if (!Object.hasOwn(definitions, kind)) throw new Error('Choose a treatment step.');
    let names = definitions[kind].fields;
    if (isWheel(kind)) {
      if (values.total_effectiveness != null) {
        if (kind !== 'enthalpy_wheel') throw inputError('Total effectiveness requires an enthalpy wheel.', ['action', 'total_effectiveness']);
        if (values.sensible_effectiveness != null || values.latent_effectiveness != null) throw inputError('Choose total effectiveness or separate sensible and latent effectiveness, not both.', ['action', 'total_effectiveness']);
        names = ['total_effectiveness', 'exhaust_flow_ratio'];
      }
      if (values.exhaust_volume_flow != null) {
        if (values.exhaust_flow_ratio != null) throw inputError('Choose return inlet airflow or a mass flow ratio, not both.', ['action', 'exhaust_volume_flow']);
        names = names.map(name => name === 'exhaust_flow_ratio' ? 'exhaust_volume_flow' : name);
      }
    }
    const normalized = Object.fromEntries(names.map(name => {
      const target = fieldBasis(name, system);
      return [name, convertField(values[name], name, selectedUnits[name] || target, target)];
    }));
    if (isWheel(kind)) {
      normalized.exhaust = {};
      for (const [key] of airProperties) {
        const name = `exhaust_${key}`;
        if (Object.hasOwn(values, name)) normalized.exhaust[key] = convertField(values[name], name, selectedUnits[name] || fieldBasis(name, system), fieldBasis(name, system));
      }
    }
    return normalized;
  }

  function defaultValues(kind, state, system) {
    const controls = typeof window === 'undefined' ? require('./process-controls.js') : window.PsychroProcessControls;
    const stepKind = kind === 'cooling' ? 'cooling_coil' : ['heating', 'sensible'].includes(kind) ? 'sensible' : isWheel(kind) ? 'wheel' : kind;
    const step = controls.defaultStep(stepKind, state.dry_bulb, system, state);
    return {temperature: step.target_dry_bulb, rh: step.relative_humidity, efficiency: step.efficiency * 100,
      moisture: step.delta_humidity_ratio === '' ? '' : step.delta_humidity_ratio * (system === 'IP' ? 7000 : 1000),
      sensible_effectiveness: step.sensible_effectiveness * 100, latent_effectiveness: step.latent_effectiveness * 100,
      exhaust_flow_ratio: step.exhaust_flow_ratio, exhaust: step.exhaust};
  }

  function actionFields(issues = []) {
    const names = {target_dry_bulb: 'temperature', relative_humidity: 'rh', delta_humidity_ratio: 'moisture'};
    return [...new Set(issues.flatMap(issue => {
      const [group, index, field, property] = issue.path || [];
      if (group === 'action') return [index];
      if (group !== 'steps') return [];
      if (field === 'exhaust') return [property ? `exhaust_${property}` : 'exhaust'];
      return [names[field] || field];
    }).filter(Boolean))];
  }

  function buildRequest(kind, values, {snapshot, result, index}) {
    const definition = definitions[kind];
    if (!definition) throw inputError('Choose a treatment step.', ['action', 'kind']);
    const {state, append, steps} = sourceContext(snapshot, result, index);
    if (steps.length >= 11) throw new Error('This process already has 11 steps. Select an earlier state to start a new chain.');
    const path = (...keys) => ['steps', steps.length, ...keys];
    const step = {kind: kind === 'cooling' ? 'cooling_coil' : ['heating', 'sensible'].includes(kind) ? 'sensible' : kind, label: definition.label};
    if (definition.fields.includes('temperature')) {
      step.target_dry_bulb = numeric(values.temperature, 'leaving temperature', path('target_dry_bulb'));
      if (kind === 'cooling' && step.target_dry_bulb > state.dry_bulb) throw inputError('Cooling temperature must be at or below the entering temperature.', path('target_dry_bulb'));
      if (kind === 'heating' && step.target_dry_bulb < state.dry_bulb) throw inputError('Heating temperature must be at or above the entering temperature.', path('target_dry_bulb'));
    }
    if (kind === 'cooling') {
      step.relative_humidity = numeric(values.rh, 'leaving relative humidity', path('relative_humidity'));
      if (step.relative_humidity < 0 || step.relative_humidity > 100) throw inputError('Leaving RH must be between 0 and 100%.', path('relative_humidity'));
    }
    if (kind === 'evaporative') {
      step.efficiency = numeric(values.efficiency, 'evaporative efficiency', path('efficiency')) / 100;
      if (step.efficiency < 0 || step.efficiency > 1) throw inputError('Efficiency must be between 0 and 100%.', path('efficiency'));
    }
    if (kind === 'humidification') {
      step.delta_humidity_ratio = numeric(values.moisture, 'moisture increase', path('delta_humidity_ratio')) / (snapshot.units === 'IP' ? 7000 : 1000);
      if (step.delta_humidity_ratio <= 0) throw inputError('Moisture increase must be greater than zero.', path('delta_humidity_ratio'));
    }
    if (isWheel(kind)) {
      step.kind = 'wheel'; step.wheel_type = kind === 'dry_wheel' ? 'dry' : 'enthalpy';
      if (values.total_effectiveness != null) {
        if (step.wheel_type !== 'enthalpy') throw inputError('Total effectiveness requires an enthalpy wheel.', path('wheel_type'), path('total_effectiveness'));
        if (values.sensible_effectiveness != null || values.latent_effectiveness != null) throw inputError('Choose total effectiveness or separate sensible and latent effectiveness, not both.', path('total_effectiveness'), path('sensible_effectiveness'), path('latent_effectiveness'));
        step.total_effectiveness = numeric(values.total_effectiveness, 'total effectiveness', path('total_effectiveness'));
      } else {
        step.sensible_effectiveness = numeric(values.sensible_effectiveness, 'sensible effectiveness', path('sensible_effectiveness'));
        if (step.wheel_type === 'enthalpy') step.latent_effectiveness = numeric(values.latent_effectiveness, 'latent effectiveness', path('latent_effectiveness'));
      }
      if (values.exhaust_volume_flow != null) {
        if (values.exhaust_flow_ratio != null) throw inputError('Choose return inlet airflow or a mass flow ratio, not both.', path('exhaust_volume_flow'), path('exhaust_flow_ratio'));
        step.exhaust_volume_flow = numeric(values.exhaust_volume_flow, 'return inlet airflow', path('exhaust_volume_flow'));
        if (step.exhaust_volume_flow <= 0) throw inputError('Return inlet airflow must be greater than zero.', path('exhaust_volume_flow'));
      } else {
        step.exhaust_flow_ratio = numeric(values.exhaust_flow_ratio, 'return/supply inlet dry-air mass ratio', path('exhaust_flow_ratio'));
        if (step.exhaust_flow_ratio < .000001 || step.exhaust_flow_ratio > 1000000) throw inputError('Return/supply inlet dry-air mass ratio must be between 0.000001 and 1,000,000.', path('exhaust_flow_ratio'));
      }
      for (const name of ['sensible_effectiveness', 'latent_effectiveness', 'total_effectiveness']) if (step[name] != null && (step[name] < 0 || step[name] > 1)) throw inputError('Wheel effectiveness must be between 0 and 100%.', path(name));
      const keys = Object.keys(values.exhaust || {});
      if (keys.length !== 2 || keys.some(key => !airProperties.some(([property]) => property === key)) || (keys.includes('dew_point') && keys.includes('humidity_ratio'))) throw inputError('Choose two independent return air properties.', path('exhaust'));
      step.exhaust = {label: 'Return air inlet', ...Object.fromEntries(keys.map(key => [key, numeric(values.exhaust[key], `return air ${key.replaceAll('_', ' ')}`, path('exhaust', key))]))};
    }
    const initial = append ? copy(result.inputs.initial) : {label: state.label || 'Entering air', dry_bulb: state.dry_bulb, humidity_ratio: state.humidity_ratio};
    const payload = {units: snapshot.units, title: 'Air treatment process', initial, steps: [...copy(steps), step]};
    const atmosphere = snapshot.atmosphereMode === 'elevation' ? 'elevation' : 'pressure';
    payload[atmosphere] = numeric(snapshot.atmosphereValue, atmosphere, [atmosphere]);
    if (atmosphere === 'pressure' && payload.pressure <= 0) throw inputError('Pressure must be greater than zero.', ['pressure']);
    const massFlow = append ? snapshot.massFlow : sourceMassFlow(result, index);
    if (massFlow !== '' && massFlow != null) {
      payload.dry_air_mass_flow = numeric(massFlow, 'dry-air mass flow', ['dry_air_mass_flow']);
      if (payload.dry_air_mass_flow <= 0) throw inputError('Dry-air mass flow must be greater than zero.', ['dry_air_mass_flow']);
    }
    if (snapshot.chartOptions) payload.chart_options = copy(snapshot.chartOptions);
    return payload;
  }

  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined') module.exports = {buildRequest, continuationAirflow, convertField, normalizeValues, fieldBasis, defaultValues, actionFields};
    return;
  }

  function setError(message = '', error = null) {
    if (message && window.PsychroValidation) {
      const names = actionFields(error?.issues);
      const controls = [...fields.querySelectorAll('[data-process-value]')].filter(input => names.includes(input.dataset.processValue) || names.includes('exhaust') && input.dataset.processValue.startsWith('exhaust_'));
      if (names.includes('kind') || names.includes('wheel_type')) controls.push(kindSelect);
      window.PsychroValidation.report(error || new Error(message), {container: errorText, controls, resolvePaths: !controls.length});
      return;
    }
    if (!message && !errorText.hidden) window.PsychroValidation?.clear();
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
    unitTools.setDisplayValue(input, value);
    input.addEventListener('input', () => { unitTools.clearDisplayValue(input); setError(); });
    input.addEventListener('blur', () => unitTools.setDisplayValue(input, unitTools.readDisplayValue(input)));
    input.setAttribute('aria-label', title);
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
        unitTools.setDisplayValue(input, convertField(unitTools.readDisplayValue(input), name, previousUnit, suffix.value));
        previousUnit = suffix.value;setError();
      } catch (error) {suffix.value = previousUnit;setError(error.message, error);}
    });
    wrapper.append(input, suffix);
    label.append(caption, wrapper);
    if (name.endsWith('_effectiveness')) {
      const row = document.createElement('span'); row.className = 'efficiency-slider-row';
      const slider = document.createElement('input');
      slider.type = 'range'; slider.min = '0'; slider.max = '100'; slider.step = '.1';
      slider.setAttribute('aria-label', `${title} percent`);
      const output = document.createElement('output');
      const sync = () => {
        const raw = unitTools.readDisplayValue(input);
        const percent = raw === '' ? NaN : convertField(raw, name, suffix.value, '%');
        const valid = Number.isFinite(percent) && percent >= 0 && percent <= 100;
        if (valid) { slider.value = String(percent); slider.setAttribute('aria-valuetext', `${unitTools.format(percent)}%`); }
        output.textContent = valid ? `${unitTools.format(percent)}%` : 'Check value';
      };
      input.addEventListener('input', () => { try { sync(); } catch { output.textContent = 'Check value'; } });
      suffix.addEventListener('change', sync);
      slider.addEventListener('input', () => {
        unitTools.setDisplayValue(input, convertField(slider.value, name, '%', suffix.value)); sync(); setError();
      });
      row.append(slider, output); label.append(row); sync();
    }
    fields.append(label);
    return label;
  }

  function renderExhaust(context, state) {
    exhaustState = state || {dry_bulb: context.snapshot.units === 'IP' ? 75.2 : 24, relative_humidity: 50};
    const label = document.createElement('label'); label.className = 'process-step-field process-step-field-wide';
    const caption = document.createElement('span'); caption.textContent = 'Return air inlet conditions';
    const source = document.createElement('select'); source.setAttribute('aria-label', 'Wheel return air source');
    source.add(new Option('Enter return air conditions', 'new'));
    context.result.states.forEach((point, index) => { if (index !== context.index) source.add(new Option(point.label || `Air state ${index + 1}`, String(index))); });
    label.append(caption, source); fields.append(label);
    const group = document.createElement('div'); group.className = 'wheel-exhaust-fields'; fields.append(group);
    function drawPair() {
      group.replaceChildren();
      const keys = Object.keys(exhaustState);
      keys.forEach((property, index) => {
        const native = unitTools.nativeUnit(property, context.snapshot.units);
        const unit = property === 'humidity_ratio' ? context.snapshot.units === 'IP' ? 'grains/lb' : 'g/kg' : native;
        const row = addField(`exhaust_${property}`, `Return air property ${index + 1}`, unitTools.convert(exhaustState[property], property, native, unit), unit);
        row.querySelector('input').setAttribute('aria-label', `Return air ${airProperties.find(([key]) => key === property)[1].toLowerCase()}`);
        const select = document.createElement('select'); select.setAttribute('aria-label', `Return air known property ${index + 1}`);
        airProperties.forEach(([key, text]) => { const option = new Option(text, key); option.disabled = key === keys[1-index] || ([key, keys[1-index]].includes('dew_point') && [key, keys[1-index]].includes('humidity_ratio')); select.add(option); });
        select.value = property; row.insertBefore(select, row.querySelector('.process-step-value')); group.append(row);
        select.addEventListener('change', () => {
          try {
            const nextState = {};
            for (const input of group.querySelectorAll('[data-process-value]')) { const key = input.dataset.processValue.slice(8), unit = input.parentElement.querySelector('select').value; nextState[key] = convertField(unitTools.readDisplayValue(input), input.dataset.processValue, unit, unitTools.nativeUnit(key, context.snapshot.units)); }
            delete nextState[property];
            const selected = source.value === 'new' ? null : context.result.states[Number(source.value)];
            const defaults = {dry_bulb:24, wet_bulb:17, dew_point:13, relative_humidity:50, humidity_ratio:.009, enthalpy:47, specific_volume:.85, density:1.18};
            nextState[select.value] = selected?.[select.value] ?? unitTools.convert(defaults[select.value], select.value, unitTools.nativeUnit(select.value, 'SI'), unitTools.nativeUnit(select.value, context.snapshot.units));
            exhaustState = nextState; setError(); drawPair();
          } catch (error) { select.value = property; setError(error.message, error); }
        });
      });
    }
    source.addEventListener('change', () => { const selected = context.result.states[Number(source.value)]; if (source.value !== 'new' && selected) { exhaustState = Object.fromEntries(Object.keys(exhaustState).map(key => [key, selected[key]])); drawPair(); } });
    drawPair();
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
      const defaults = defaultValues(openKind, state, snapshot.units);
      if (definition.fields.includes('temperature')) {
        addField('temperature', 'Leaving temperature', defaults.temperature, ip ? '°F' : '°C');
      }
      if (definition.fields.includes('rh')) addField('rh', 'Leaving RH', defaults.rh, '%');
      if (definition.fields.includes('efficiency')) addField('efficiency', 'Saturation efficiency', defaults.efficiency, '%');
      if (definition.fields.includes('moisture')) addField('moisture', 'Moisture increase', defaults.moisture, ip ? 'grains/lb' : 'g/kg');
      if (isWheel(openKind)) {
        renderExhaust(context);
        const efficiencyGroup = document.createElement('div'); efficiencyGroup.className = 'wheel-exhaust-fields';
        const efficiencyValues = {sensible_effectiveness: defaults.sensible_effectiveness, latent_effectiveness: defaults.latent_effectiveness, total_effectiveness: defaults.sensible_effectiveness};
        let effectivenessMode = 'separate';
        const drawEffectiveness = () => {
          efficiencyGroup.replaceChildren();
          const names = effectivenessMode === 'total' ? ['total_effectiveness'] : ['sensible_effectiveness', ...(openKind === 'enthalpy_wheel' ? ['latent_effectiveness'] : [])];
          for (const name of names) {
            const title = {sensible_effectiveness: 'Sensible effectiveness', latent_effectiveness: 'Latent effectiveness', total_effectiveness: 'Total effectiveness'}[name];
            efficiencyGroup.append(addField(name, title, efficiencyValues[name], '%'));
          }
          if (effectivenessMode === 'total') {
            const explanation = document.createElement('p'); explanation.className = 'process-step-note';
            explanation.textContent = 'Uses the same effectiveness for moisture transfer to estimate both outlet states.';
            efficiencyGroup.append(explanation);
          }
        };
        if (openKind === 'enthalpy_wheel') {
          const label = document.createElement('label'); label.className = 'process-step-field process-step-field-wide';
          const caption = document.createElement('span'); caption.textContent = 'Effectiveness input';
          const select = document.createElement('select'); select.setAttribute('aria-label', 'Effectiveness input');
          select.add(new Option('Sensible and latent', 'separate')); select.add(new Option('Total effectiveness', 'total'));
          select.addEventListener('change', () => {
            for (const input of efficiencyGroup.querySelectorAll('[data-process-value]')) {
              const unit = input.parentElement.querySelector('select').value;
              try { efficiencyValues[input.dataset.processValue] = convertField(unitTools.readDisplayValue(input), input.dataset.processValue, unit, '%'); } catch { efficiencyValues[input.dataset.processValue] = ''; }
            }
            effectivenessMode = select.value; drawEffectiveness(); setError();
          });
          label.append(caption, select); fields.append(label);
        }
        fields.append(efficiencyGroup); drawEffectiveness();
        const flowLabel = document.createElement('label'); flowLabel.className = 'process-step-field process-step-field-wide';
        const flowCaption = document.createElement('span'); flowCaption.textContent = 'Return inlet flow';
        const flowSelect = document.createElement('select'); flowSelect.setAttribute('aria-label', 'Return inlet flow input');
        flowSelect.add(new Option('Actual airflow', 'volume')); flowSelect.add(new Option('Dry-air mass ratio', 'ratio'));
        const mass = sourceMassFlow(context.result, context.index);
        let flowBasis = mass == null ? 'ratio' : 'volume'; flowSelect.value = flowBasis;
        const flowValues = {exhaust_flow_ratio: defaults.exhaust_flow_ratio, exhaust_volume_flow: mass == null ? '' : mass * state.specific_volume};
        const flowGroup = document.createElement('div'); flowGroup.className = 'wheel-exhaust-fields';
        const drawFlow = () => {
          flowGroup.replaceChildren();
          const name = flowBasis === 'volume' ? 'exhaust_volume_flow' : 'exhaust_flow_ratio';
          flowGroup.append(addField(name, flowBasis === 'volume' ? 'Return inlet airflow' : 'Return / outside inlet dry-air mass', flowValues[name], flowBasis === 'volume' ? unitTools.nativeUnit(name, snapshot.units) : 'ratio'));
        };
        flowSelect.addEventListener('change', () => {
          const input = flowGroup.querySelector('[data-process-value]'), name = input.dataset.processValue;
          try { flowValues[name] = convertField(unitTools.readDisplayValue(input), name, input.parentElement.querySelector('select').value, fieldBasis(name, snapshot.units)); } catch { flowValues[name] = ''; }
          flowBasis = flowSelect.value; drawFlow(); setError();
        });
        flowLabel.append(flowCaption, flowSelect); fields.append(flowLabel, flowGroup); drawFlow();
      }
      note.textContent = definition.note;
    }
    update();
  }

  function update() {
    if (!host) return;
    const fresh = api.isFresh();
    quickActions.querySelectorAll('[data-process-action]').forEach(button => { button.disabled = busy || !fresh; });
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
    quickActions.querySelectorAll('[data-process-action]').forEach(button => {
      button.setAttribute('aria-expanded', String(!panel.hidden && button.dataset.processAction === openKind));
      button.title = `Continue ${snapshot.states[index]?.label || 'the selected air state'}`;
    });
  }

  function close({restoreFocus = true, force = false} = {}) {
    if (!panel || (busy && !force)) return;
    setError();
    panel.hidden = true;
    if (!busy) openKind = null;
    quickActions.querySelectorAll('[data-process-action]').forEach(button => button.setAttribute('aria-expanded', 'false'));
    if (restoreFocus) returnFocus?.focus({preventScroll: true});
    else returnFocus = null;
  }

  function open(kind = 'cooling') {
    if (!host) mount();
    if (!api || !host || busy) return false;
    if (!api.isFresh()) { api.notify('Complete the current air conditions before adding a step.'); return false; }
    openKind = kind === 'mixing' || definitions[kind] ? kind : 'cooling';
    returnFocus = document.activeElement;
    const options = returnFocus?.closest('.state-options-menu');
    if (options) { returnFocus = options.querySelector('summary'); options.open = false; }
    panel.hidden = false;
    renderFields();
    window.PsychroWorkspace?.showEditor({focus: false});
    fields.querySelector('input,select')?.focus({preventScroll: true});
    panel.scrollIntoView({block: 'nearest', behavior: 'instant'});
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
      const values = Object.fromEntries(Array.from(fields.querySelectorAll('[data-process-value]'), input => [input.dataset.processValue, String(unitTools.readDisplayValue(input)).trim()]));
      const selectedUnits = Object.fromEntries(Array.from(fields.querySelectorAll('[data-step-input-unit]'), select => [select.dataset.stepInputUnit, select.value]));
      const payload = buildRequest(openKind, normalizeValues(openKind, values, selectedUnits, context.snapshot.units), context);
      const airflow = continuationAirflow(context);
      busy = true;
      update();
      const result = await api.execute('/api/simulate', payload, {label: `Add ${definitions[openKind].name.toLowerCase()}`, reportErrors: false, ...(airflow ? {airflow} : {})});
      busy = false;
      if (result) {
        close();
        api.notify(`${result.states[result.states.length - 1].label} added.`);
      }
    } catch (error) {
      busy = false;
      if (error.name !== 'AbortError') setError(error.message || 'Could not calculate this step.', error);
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
    host.innerHTML = '<div class="process-quick-actions"><button type="button" data-process-action="cooling" aria-controls="process-step-panel" aria-expanded="false">Cool This Air</button><button type="button" data-process-action="heating" aria-controls="process-step-panel" aria-expanded="false">Heat This Air</button><button type="button" data-process-action="enthalpy_wheel" aria-controls="process-step-panel" aria-expanded="false">Wheel</button><button type="button" data-process-action="mixing" aria-controls="process-step-panel" aria-expanded="false">Mix With…</button></div><div id="process-step-panel" class="process-step-panel" role="group" aria-label="Add a process step" hidden><div class="process-step-heading"><p class="process-step-context"></p><button type="button" class="process-step-close" aria-label="Close process step">Close</button></div><label class="process-step-type">Treatment<select aria-label="Treatment step"></select></label><div class="process-step-fields"></div><p id="process-step-note" class="process-step-note"></p><p class="process-step-error" role="alert" hidden></p><button type="button" class="process-step-apply">Add Step</button></div>';
    container.append(host);
    quickActions = host.querySelector('.process-quick-actions');
    quickActions.setAttribute('role', 'group');
    quickActions.setAttribute('aria-label', 'Continue this air state');
    const actionsTitle = document.createElement('span');
    actionsTitle.className = 'state-options-label';
    actionsTitle.textContent = 'Continue this air';
    quickActions.prepend(actionsTitle);
    const optionsContent = document.getElementById('workspace-state-options-content');
    if (optionsContent) optionsContent.append(quickActions);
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
    quickActions.querySelectorAll('[data-process-action]').forEach(button => button.addEventListener('click', () => open(button.dataset.processAction)));
    kindSelect.addEventListener('change', () => { openKind = kindSelect.value; renderFields(); });
    closeButton.addEventListener('click', close);
    submit.addEventListener('click', apply);
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key === 'Enter' && event.target.matches('input')) { event.preventDefault(); event.stopPropagation(); apply(); }
    });
    fields.addEventListener('input', () => setError());
    let activeTab = api.getActiveTab?.() || api.getSnapshot().mode;
    api.on('tab-change', ({tab}) => {
      if (tab !== activeTab) close({restoreFocus: false, force: true});
      activeTab = tab;
    });
    ['inputs', 'result', 'selection', 'change'].forEach(name => api.on(name, update));
    update();
  }

  window.PsychroProcessActions = {open, close, buildRequest};
  document.addEventListener('psychro:add-step', event => open(event.detail?.kind));
  document.addEventListener('psychro:ready', mount, {once: true});
  document.addEventListener('psychro:layout', mount, {once: true});
  if (window.PsychroApp) mount();
})();
