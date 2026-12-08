/* Actual-flow mixing: server-solved stream properties and a dry-air mass balance. */
(() => {
  'use strict';
  const KG_S_TO_LB_MIN = 132.27735731092654;
  const M3_S_TO_CFM = 2118.880003289315;
  const M3_KG_TO_FT3_LB = 16.01846337396014;
  const VOLUME_UNITS = {CFM: 1 / M3_S_TO_CFM, 'L/s': .001, 'm³/s': 1, 'm³/h': 1 / 3600};
  const MASS_UNITS = {'kg/s': 1, 'kg/h': 1 / 3600, 'lb/s': 60 / KG_S_TO_LB_MIN, 'lb/min': 1 / KG_S_TO_LB_MIN, 'lb/h': 1 / (KG_S_TO_LB_MIN * 60)};
  const FLOW_UNITS = [...Object.keys(VOLUME_UNITS), ...Object.keys(MASS_UNITS)];
  function nonnegative(value, label) {
    const number = !['number','string'].includes(typeof value) || (typeof value === 'string' && !value.trim()) ? NaN : Number(value);
    if (!Number.isFinite(number) || number < 0) throw new Error(`${label} must be a finite number greater than or equal to zero.`);
    return number;
  }
  function positive(value, label) {
    const number = nonnegative(value, label);
    if (number === 0) throw new Error(`${label} must be greater than zero.`);
    return number;
  }
  function volumeSI(state, system) {
    if (!['SI','IP'].includes(system)) throw new Error('Choose SI or IP stream units.');
    return positive(state?.specific_volume, 'Stream specific volume') / (system === 'IP' ? M3_KG_TO_FT3_LB : 1);
  }
  function checkUnit(unit) {
    if (!FLOW_UNITS.includes(unit)) throw new Error('Choose a supported airflow unit.');
  }
  function massKgS(value, unit, state, system) {
    checkUnit(unit);
    const flow = nonnegative(value, 'Airflow');
    if (flow === 0) return 0;
    const mass = Object.hasOwn(MASS_UNITS, unit) ? flow * MASS_UNITS[unit] : flow * VOLUME_UNITS[unit] / volumeSI(state, system);
    return nonnegative(mass, 'Dry-air mass flow');
  }
  function flowFromMass(mass, unit, state, system) {
    checkUnit(unit);
    const number = nonnegative(mass, 'Dry-air mass flow');
    if (number === 0) return 0;
    const flow = Object.hasOwn(MASS_UNITS, unit) ? number / MASS_UNITS[unit] : number * volumeSI(state, system) / VOLUME_UNITS[unit];
    return nonnegative(flow, 'Airflow');
  }
  function convertFlow(value, fromUnit, toUnit, state, system) {
    checkUnit(fromUnit); checkUnit(toUnit);
    if (typeof value === 'string' && !value.trim()) return value;
    const number = nonnegative(value, 'Airflow');
    if (number === 0 || fromUnit === toUnit) return number;
    for (const units of [MASS_UNITS, VOLUME_UNITS]) {
      if (Object.hasOwn(units, fromUnit) && Object.hasOwn(units, toUnit)) return nonnegative(number * units[fromUnit] / units[toUnit], 'Airflow');
    }
    if (!state) throw new Error('Complete the stream conditions before switching between volume and mass flow.');
    return flowFromMass(massKgS(number, fromUnit, state, system), toUnit, state, system);
  }
  function flowConfig(snapshot) {
    const saved = snapshot.extras?.mixingFlow || {};
    const defaultUnit = snapshot.units === 'IP' ? 'CFM' : 'L/s';
    return Object.fromEntries(['A', 'B'].flatMap(letter => {
      const unit = FLOW_UNITS.includes(saved[`unit${letter}`]) ? saved[`unit${letter}`] : defaultUnit;
      const defaultValue = Object.hasOwn(MASS_UNITS, unit) ? 1 / MASS_UNITS[unit] : convertFlow(defaultUnit === 'CFM' ? 1000 : 500, defaultUnit, unit);
      return [[`unit${letter}`, unit], [`value${letter}`, saved[`value${letter}`] ?? String(defaultValue)]];
    }));
  }
  function balanceFlows(a, b, config, system) {
    const massA = massKgS(config.valueA, config.unitA, a, system);
    const massB = massKgS(config.valueB, config.unitB, b, system);
    const totalMass = massA + massB;
    if (!Number.isFinite(totalMass) || totalMass <= 0) throw new Error('The total dry-air mass flow must be positive and finite. At least one stream needs airflow.');
    const fractionA = massA / totalMass;
    return {massA, massB, totalMass, fractionA, fractionB: 1 - fractionA,
      enthalpy: fractionA * a.enthalpy + (1 - fractionA) * b.enthalpy,
      humidityRatio: fractionA * a.humidity_ratio + (1 - fractionA) * b.humidity_ratio};
  }
  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined') module.exports = {massKgS, flowFromMass, balanceFlows, convertFlow, flowConfig, FLOW_UNITS, KG_S_TO_LB_MIN, M3_S_TO_CFM};
    return;
  }
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[character]));
  const format = (value, digits = 2) => Number(value).toLocaleString('en-US', {maximumFractionDigits: Math.min(digits, 2)});
  const inputNumber = value => String(value);
  let api = null, host = null, summary = null, refreshTimer = null;
  function isActive(snapshot) { return snapshot?.mode === 'process' && snapshot?.preset === 'mixing'; }
  function stateInput(state, index) {
    if (!state || !state.firstProperty || !state.property || state.firstProperty === state.property) throw new Error(`Choose two known properties for stream ${index === 0 ? 'A' : 'B'}.`);
    const first = state.firstValue, second = state.value;
    if ([first,second].some(value=>!['number','string'].includes(typeof value)||String(value).trim()===''||!Number.isFinite(Number(value)))) throw new Error(`Complete the air conditions for stream ${index === 0 ? 'A' : 'B'}.`);
    return {label: state.label || `Stream ${index === 0 ? 'A' : 'B'}`, [state.firstProperty]: Number(first), [state.property]: Number(second)};
  }
  async function responseJson(response) {
    let result;
    try { result = await response.json(); } catch { throw new Error('Unable to read the mixing calculation. Please try again.'); }
    if (!response.ok) {
      if(window.PsychroValidation)throw window.PsychroValidation.fromResponse(result);
      const detail = result.detail || result.error || 'Unable to calculate these air streams.';
      throw new Error(Array.isArray(detail) ? detail.map(item => item.msg || String(item)).join(' ') : typeof detail === 'string' ? detail : JSON.stringify(detail));
    }
    return result;
  }
  async function prepareRequest(snapshot, signal) {
    if (!snapshot || snapshot.states.length < 2) throw new Error('Mixing needs two entering air states.');
    const config = flowConfig(snapshot);
    for(const letter of ['A','B']){
      try{nonnegative(config[`value${letter}`],`Stream ${letter} airflow`);}
      catch(error){error.issues=[{path:['mixing_flow',letter],message:error.message}];throw error;}
    }
    const streamA = stateInput(snapshot.states[0], 0), streamB = stateInput(snapshot.states[1], 1);
    const conditions = {units: snapshot.units, chart_options: snapshot.chartOptions};
    if (!['number','string'].includes(typeof snapshot.atmosphereValue) || String(snapshot.atmosphereValue).trim() === '' || !Number.isFinite(Number(snapshot.atmosphereValue))) throw new Error('Enter the pressure or elevation for mixing.');
    conditions[snapshot.atmosphereMode === 'pressure' ? 'pressure' : 'elevation'] = Number(snapshot.atmosphereValue);
    const response = await fetch('/api/calculate', {method: 'POST', headers: {'Content-Type': 'application/json'}, signal,
      body: JSON.stringify({...conditions, title: 'Mixing air streams', states: [streamA, streamB]})});
    const streams = await responseJson(response);
    let balance;
    try{balance=balanceFlows(streams.states[0],streams.states[1],config,snapshot.units);}
    catch(error){error.issues=['A','B'].map(letter=>({path:['mixing_flow',letter],message:error.message}));throw error;}
    const mass = balance.totalMass * (snapshot.units === 'IP' ? KG_S_TO_LB_MIN : 1);
    if (balance.totalMass > 1_000_000){const error=new Error('The total dry-air mass flow exceeds the calculation limit. Reduce the stream airflows.');error.issues=['A','B'].map(letter=>({path:['mixing_flow',letter],message:error.message}));throw error;}
    return {...conditions, title: 'Air mixing', stream_a: streamA, stream_b: streamB,
      fraction_a: balance.fractionA, dry_air_mass_flow: mass};
  }
  function setStatus(text, error = false) {
    const status = host?.querySelector('.mixing-flow-status');
    if (status) { status.textContent = text; status.classList.toggle('is-error', error); }
  }
  function setPending(pending) {
    if (!summary) return;
    summary.classList.toggle('is-pending', pending);
    const status = summary.querySelector('.mixing-balance-status');
    status.hidden = !pending;
    status.textContent = pending ? 'Complete valid inputs to update the mixing balance.' : '';
    if (pending) {
      for (const letter of ['A', 'B']) host.querySelector(`[data-mixing-mass="${letter}"]`).textContent = 'Awaiting calculation';
    }
  }
  function scheduleRefresh() {
    setPending(true);
    setStatus('Updating mixed air…');
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { if (isActive(api.getSnapshot())) api.refresh(); }, 250);
  }
  function saveFlow(key, value, undo = true) {
    const snapshot = api.getSnapshot();
    if (!isActive(snapshot)) return;
    if (undo) api.checkpoint('Change mixing airflow');
    api.invalidate();
    api.setExtra('mixingFlow', {...flowConfig(snapshot), [key]: value});
    scheduleRefresh();
  }
  function createUI() {
    if (host) return;
    const legacy = document.getElementById('mixing-controls');
    if (!legacy) return;
    const original = document.createElement('div');
    original.className = 'mixing-legacy-controls';original.hidden = true;
    original.append(...legacy.childNodes);legacy.append(original);
    const fraction = document.getElementById('mixing-fraction');
    if (fraction) { fraction.disabled = true; fraction.removeAttribute('required'); }
    host = document.createElement('section');host.className = 'mixing-flow-editor';host.setAttribute('aria-label', 'Mixing stream airflow');
    host.innerHTML = `<div class="mixing-flow-heading"><h4>Stream Airflow</h4><span>Actual conditions</span></div>
      ${['A','B'].map(letter => `<div class="mixing-stream-flow" data-mixing-stream="${letter}"><div class="mixing-stream-heading"><label for="mixing-flow-${letter}"><b>Stream ${letter}</b><span data-mixing-label="${letter}"></span></label><button type="button" data-mixing-edit="${letter}" aria-label="Edit stream ${letter} air conditions">Edit Air</button></div><div class="mixing-flow-field"><input id="mixing-flow-${letter}" type="number" inputmode="decimal" min="0" step="any" required data-mixing-value="${letter}" aria-label="Stream ${letter} airflow"><select data-mixing-unit="${letter}" aria-label="Stream ${letter} airflow unit">${FLOW_UNITS.map(unit=>`<option value="${unit}">${unit}</option>`).join('')}</select></div><p class="mixing-stream-mass" data-mixing-mass="${letter}"></p></div>`).join('')}
      <p class="mixing-flow-note">Each volume flow uses its stream’s temperature, moisture and pressure.</p><p class="mixing-flow-status" role="status" aria-live="polite"></p>`;
    legacy.append(host);
    const balanceButton=document.createElement('button');balanceButton.type='button';balanceButton.className='mixing-balance-shortcut';balanceButton.textContent='Mixing Balance';balanceButton.addEventListener('click',()=>window.PsychroWorkspace?.showPane('results'));host.append(balanceButton);
    summary = document.createElement('section');summary.className = 'mixing-balance-panel';summary.hidden = true;
    summary.setAttribute('aria-label', 'Mixed air and mixing balance');
    summary.innerHTML = '<div class="mixing-balance-heading"><h3>Mixed Air</h3><span class="mixing-balance-total"></span></div><p class="mixing-balance-status" role="status" hidden></p><dl class="mixing-result-values"></dl><p class="mixing-leaving-flow"></p><details class="mixing-balance-details"><summary>Enthalpy & Moisture Balance</summary><div class="mixing-balance-content"></div></details>';
    (document.getElementById('workspace-results-pane') || legacy).prepend(summary);
    host.addEventListener('input', event => {
      const letter = event.target.dataset.mixingValue;
      if (!letter) return;
      const value = event.target.value;
      try { nonnegative(value, `Stream ${letter} airflow`);event.target.setCustomValidity(''); }
      catch(error) {event.target.setCustomValidity(error.message);}
      saveFlow(`value${letter}`,value);
    });
    host.addEventListener('focusout', event => {
      const letter = event.target.dataset.mixingValue;
      if (letter) window.PsychroInputUnits.setDisplayValue(event.target, flowConfig(api.getSnapshot())[`value${letter}`]);
    });
    host.addEventListener('change', event => {
      const letter = event.target.dataset.mixingUnit;
      if (!letter) return;
      const snapshot = api.getSnapshot(),config = flowConfig(snapshot),next = event.target.value;
      const result = api.getResult(),index=letter==='A'?0:1;
      let value = config[`value${letter}`];
      try {
        value = inputNumber(convertFlow(value, config[`unit${letter}`], next, api.isFresh() ? result?.states[index] : null, result?.units.system));
      } catch(error) { event.target.value=config[`unit${letter}`];setStatus(error.message,true);return; }
      api.checkpoint('Change mixing airflow unit');
      api.invalidate();
      api.setExtra('mixingFlow',{...config,[`unit${letter}`]:next,[`value${letter}`]:value});
      renderInputs(api.getSnapshot());scheduleRefresh();
    });
    host.addEventListener('click', event => {
      const edit = event.target.closest('[data-mixing-edit]');if(!edit)return;
      const index=edit.dataset.mixingEdit==='A'?0:1;api.selectState(index);
      document.dispatchEvent(new CustomEvent('psychro:mobile-view',{detail:{view:'inputs'}}));
      document.querySelector(`#state-inputs [data-state="${index}"][data-field="firstValue"]`)?.focus({preventScroll:true});
    });
  }
  function renderInputs(snapshot) {
    createUI();if(!host)return;
    const active=isActive(snapshot),legacy=document.getElementById('mixing-controls');
    legacy.hidden=!active;summary.hidden=!active;
    const fraction=document.getElementById('mixing-fraction');if(fraction)fraction.disabled=true;
    host.querySelectorAll('input,select,button').forEach(control=>{control.disabled=!active;});
    const generalFlow=document.querySelector('.flow-field');
    if(generalFlow)generalFlow.hidden=active||snapshot.mode!=='process';
    const massInput=document.getElementById('mass-flow');if(massInput)massInput.disabled=active||snapshot.mode!=='process';
    const addState=document.getElementById('add-state');if(addState)addState.hidden=active||snapshot.mode!=='process';
    if (!active) {
      clearTimeout(refreshTimer);
      document.querySelectorAll('[data-mixing-readonly]').forEach(control=>{control.disabled=false;delete control.dataset.mixingReadonly;});
      return;
    }
    if (!api.isFresh()) {
      setPending(true);
      if (!host.querySelector('.mixing-flow-status').classList.contains('is-error')) setStatus('Complete valid inputs to update mixed air.');
    }
    const config=flowConfig(snapshot);
    if(Object.entries(config).some(([key,value])=>snapshot.extras?.mixingFlow?.[key]!==value))api.setExtra('mixingFlow',config);
    ['A','B'].forEach((letter,index)=>{
      const value=host.querySelector(`[data-mixing-value="${letter}"]`),unit=host.querySelector(`[data-mixing-unit="${letter}"]`);
      if(document.activeElement!==value)window.PsychroInputUnits.setDisplayValue(value,config[`value${letter}`]);
      try {nonnegative(config[`value${letter}`], `Stream ${letter} airflow`);value.setCustomValidity('');}
      catch(error) {value.setCustomValidity(error.message);}
      unit.value=config[`unit${letter}`];
      const name=host.querySelector(`[data-mixing-label="${letter}"]`),label=snapshot.states[index]?.label||`Stream ${letter}`;
      name.textContent=label;name.hidden=label===`Stream ${letter}`;
    });
    // The third state is the calculated mixture. Its values come from the balance.
    document.querySelectorAll('#state-inputs [data-card-index="2"] input,#state-inputs [data-card-index="2"] select,#state-inputs [data-card-index="2"] button').forEach(control=>{control.disabled=true;control.dataset.mixingReadonly='true';});
    const add=document.getElementById('add-state');if(add)add.hidden=true;
  }
  function renderResult(result, snapshot) {
    renderInputs(snapshot);
    if(!isActive(snapshot)||result?.kind!=='mixing'||result.states.length<3)return;
    setPending(false);
    const [a,b,mixed]=result.states,system=result.units.system,ip=system==='IP',config=flowConfig(snapshot);
    const massTotalSI=result.dry_air_mass_flow/(ip?KG_S_TO_LB_MIN:1);
    if(!Number.isFinite(massTotalSI)||massTotalSI<=0){setStatus('Enter both stream airflows to see their contributions.');return;}
    const fractionA=result.mixing.fraction_a,fractionB=result.mixing.fraction_b;
    const masses=[massTotalSI*fractionA,massTotalSI*fractionB];
    const massUnit=ip?'lb/min':'kg/s',massFactor=ip?KG_S_TO_LB_MIN:1;
    const hUnit=ip?'Btu/lb':'kJ/kg',wUnit=ip?'gr/lb':'g/kg',wFactor=ip?7000:1000;
    ['A','B'].forEach((letter,index)=>{
      const fraction=index===0?fractionA:fractionB;
      host.querySelector(`[data-mixing-mass="${letter}"]`).textContent=`${format(masses[index]*massFactor,3)} ${massUnit} dry air · ${format(fraction*100,2)}% of mixture`;
    });
    summary.querySelector('.mixing-balance-total').textContent=`${format(result.dry_air_mass_flow,3)} ${massUnit} dry air`;
    const values=[['Dry bulb',mixed.dry_bulb,result.units.temperature,1],['Relative humidity',mixed.relative_humidity,'%',1],['Enthalpy',mixed.enthalpy,hUnit,2],['Humidity ratio',mixed.humidity_ratio*wFactor,wUnit,2]];
    summary.querySelector('.mixing-result-values').innerHTML=values.map(([label,value,unit,digits])=>`<div><dt>${escape(label)}</dt><dd>${format(value,digits)} <span>${escape(unit)}</span></dd></div>`).join('');
    const leavingUnit=ip?'CFM':'L/s';
    summary.querySelector('.mixing-leaving-flow').textContent=`Leaving airflow: ${format(flowFromMass(massTotalSI,leavingUnit,mixed,system),1)} ${leavingUnit} at the mixed-air condition.`;
    summary.querySelector('.mixing-balance-content').innerHTML=`<p>The mixture conserves dry air, water vapor and enthalpy. Temperature is solved from mixed enthalpy and humidity ratio.</p><div class="mixing-balance-table-scroll" tabindex="0" aria-label="Stream contributions"><table><thead><tr><th>Stream</th><th>Mass share</th><th>Enthalpy</th><th>Weighted enthalpy</th></tr></thead><tbody>${[[a,fractionA],[b,fractionB]].map(([state,fraction])=>`<tr><th>${escape(state.label)}</th><td>${format(fraction*100,2)}%</td><td>${format(state.enthalpy,3)} ${hUnit}</td><td>${format(fraction*state.enthalpy,3)} ${hUnit}</td></tr>`).join('')}</tbody></table></div><p class="mixing-balance-equation">h<sub>mixed</sub> = ${format(fractionA*a.enthalpy,3)} + ${format(fractionB*b.enthalpy,3)} = <strong>${format(mixed.enthalpy,3)} ${hUnit}</strong></p><p class="mixing-balance-equation">W<sub>mixed</sub> = ${format(fractionA*a.humidity_ratio*wFactor,3)} + ${format(fractionB*b.humidity_ratio*wFactor,3)} = <strong>${format(mixed.humidity_ratio*wFactor,3)} ${wUnit}</strong></p><p>Mass share = stream dry-air mass flow ÷ total dry-air mass flow. Volume flow is converted with each stream’s specific volume, so equal CFM can give unequal mass shares.</p><p class="mixing-reference-note">Adiabatic mixing at one pressure. Enthalpy uses the common SI reference in both unit systems. A supersaturated mixture requires a condensation model and is rejected by this calculation.</p>`;
    setStatus('Mixed air calculated.');
  }
  function open({fromIndex, toIndex} = {}) {
    if(!api || !api.isFresh()) {api?.notify('Complete the current air conditions before mixing.');return false;}
    const result=api.getResult(),snapshot=api.getSnapshot();
    const from=Number.isInteger(fromIndex)?fromIndex:api.getSelectedIndex();
    const to=Number.isInteger(toIndex)?toIndex:result.states.findIndex((_,index)=>index!==from);
    if(from===to || !result.states[from] || !result.states[to]) {api.notify('Select two different air states to mix.');return false;}
    const inputs=[result.states[from],result.states[to]].map(state=>({label:state.label,firstProperty:'dry_bulb',firstValue:state.dry_bulb,property:'humidity_ratio',value:state.humidity_ratio}));
    api.applySnapshot({...snapshot,mode:'process',preset:'mixing',activeRecipe:null,states:inputs,selectedIndex:0,extras:{...snapshot.extras,mixingFlow:flowConfig(snapshot)}},{label:'Mix selected air states'});
    return true;
  }
  function setup() {
    api=window.PsychroApp;if(!api)return;
    createUI();renderInputs(api.getSnapshot());
    const initial=api.getSnapshot();if(isActive(initial)&&!initial.extras?.mixingFlow)api.setExtra('mixingFlow',flowConfig(initial));
    document.addEventListener('psychro:inputs',event=>renderInputs(event.detail.snapshot||api.getSnapshot()));
    document.addEventListener('psychro:change',event=>renderInputs(event.detail.snapshot||api.getSnapshot()));
    document.addEventListener('psychro:result',event=>renderResult(event.detail.result,event.detail.snapshot||api.getSnapshot()));
    document.addEventListener('psychro:layout',()=>{createUI();const pane=document.getElementById('workspace-results-pane');if(summary&&pane&&summary.parentNode!==pane)pane.prepend(summary);});
  }
  window.PsychroMixing={prepareRequest,open,isActive,reportError(error){if(error?.name!=='AbortError')setStatus('Check highlighted inputs.',true);}};
  if(window.PsychroApp)setup();else document.addEventListener('psychro:ready',setup,{once:true});
})();
