(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const colors = ['#4a3aff','#0891b2','#8b5cf6','#d97706','#059669','#db2777','#2563eb','#dc2626','#7c3aed','#0d9488','#64748b','#c026d3'];
  const properties = [['dry_bulb','Dry bulb'],['wet_bulb','Wet bulb'],['dew_point','Dew point'],['relative_humidity','Relative humidity'],['humidity_ratio','Humidity ratio'],['enthalpy','Enthalpy'],['specific_volume','Specific volume'],['density','Moist-air density']];
  const temperatureProperties = ['dry_bulb','wet_bulb','dew_point'];
  const inputUnits = window.PsychroInputUnits;
  let conditionUnits = {}, resultUnits = {};
  const defaultDisplayUnit = (property,system=unit) => property==='humidity_ratio' ? (system==='IP'?'grains/lb':'g/kg') : inputUnits.nativeUnit(property,system);
  const selectedUnit = (property, override) => inputUnits.options(property).includes(override) ? override : defaultDisplayUnit(property);
  const displayValue = (value,property,override) => inputUnits.convert(value,property,inputUnits.nativeUnit(property,unit),selectedUnit(property,override));
  const setInput = (selector,value) => inputUnits.setDisplayValue($(selector),value);
  const readInput = selector => inputUnits.readDisplayValue($(selector));
  function unitSelect(property,selected,attributes,label) {
    return `<select class="field-unit-select" ${attributes} aria-label="${escape(label)} unit">${inputUnits.options(property).map(value=>`<option value="${escape(value)}" ${value===selected?'selected':''}>${escape(value)}</option>`).join('')}</select>`;
  }
  const independentPair = (a,b) => a!==b && !([a,b].includes('dew_point') && [a,b].includes('humidity_ratio'));
  let unit = 'IP';
  let selectedIndex = 0, extras = {airflow: window.PsychroFlow.defaultConfig(unit)}, activeRecipe = null, suppressHistory = false;
  const clone = value => JSON.parse(JSON.stringify(value));
  function emit(name, detail = {}) { document.dispatchEvent(new CustomEvent(`psychro:${name}`, {detail})); }
  function checkpoint(label) { if (!suppressHistory) emit('beforechange',{label,snapshot:getSnapshot()}); }
  let appMode = 'point';
  let activeTab = 'point';
  let states = [{label:'Air state',firstProperty:'dry_bulb',firstValue:75,property:'relative_humidity',value:50}];
  const modeSnapshots = {
    point: null,
    process: {units:'SI',preset:'cooling',states:[{label:'Outdoor air',firstProperty:'dry_bulb',firstValue:35,property:'relative_humidity',value:50},{label:'Cooling coil outlet',firstProperty:'dry_bulb',firstValue:13,property:'relative_humidity',value:95},{label:'Supply air',firstProperty:'dry_bulb',firstValue:22,property:'humidity_ratio',value:0.0088}]}
  };
  let lastResult = null, chart = null, requestId = 0, searchId = 0, locationRequestId = 0, selectedLocation = null, searchTimer = null, toastTimer = null, calculationTimer = null, calculationController = null;
  const format = (value, digits = 2) => Number(value).toLocaleString('en-US',{maximumFractionDigits:Math.min(digits,2)});
  const compact = value => Number(value).toLocaleString('en-US',{maximumFractionDigits:Math.abs(value)>=1000 ? 0 : Math.abs(value)>=100 ? 1 : 2});
  const temp = value => unit === 'IP' ? value * 9 / 5 + 32 : value;
  const propertyUnit = (prop,system=unit) => ({dry_bulb:system==='SI'?'°C':'°F',relative_humidity:'%',wet_bulb:system==='SI'?'°C':'°F',dew_point:system==='SI'?'°C':'°F',humidity_ratio:system==='SI'?'kg/kg':'lb/lb',enthalpy:system==='SI'?'kJ/kg':'Btu/lb',specific_volume:system==='SI'?'m³/kg':'ft³/lb',density:system==='SI'?'kg/m³':'lb/ft³'})[prop];
  function convertProperty(value,property,from,to) {
    if(value==='' || value==null || from===to)return value;
    const toIP=to==='IP',number=Number(value);
    if(temperatureProperties.includes(property))return toIP?number*9/5+32:(number-32)*5/9;
    if(property==='enthalpy')return number*(toIP?1000/2326:2326/1000);
    if(property==='specific_volume')return number*(toIP?16.01846337396014:1/16.01846337396014);
    if(property==='density')return number*(toIP?1/16.01846337396014:16.01846337396014);
    return number;
  }
  function convertState(state,from,to) {
    return {...state,firstValue:convertProperty(state.firstValue,state.firstProperty,from,to),value:convertProperty(state.value,state.property,from,to)};
  }
  const defaultProperty = property => convertProperty(({dry_bulb:24,relative_humidity:50,wet_bulb:17,dew_point:13,humidity_ratio:0.009,enthalpy:47,specific_volume:0.85,density:1.18})[property],property,'SI',unit);
  function notify(message) { clearTimeout(toastTimer); const toast=$('#toast'); ($('.chart-workspace.is-fullscreen') || document.body).append(toast); toast.textContent = message; toast.hidden = false; toastTimer = setTimeout(()=>toast.hidden=true,4000); }
  function status(text, state = 'ready') {
    $('#calculation-status').dataset.state=state; $('#calculation-status').innerHTML=`<span class="status-dot"></span>${escape(text)}`;
    $('#point-result-status').textContent=state==='ready'?'All eight properties':state==='error'?(lastResult?'Previous result. Check inputs.':'Check inputs to calculate.'):`${text}. Results pending.`;
    $('#point-results-panel').setAttribute('aria-busy',String(state==='loading' || text==='Updating'));
  }
  function showError(message) {
    if(window.PsychroValidation){
      if(message)window.PsychroValidation.report(typeof message==='string'?new Error(message):message);
      else window.PsychroValidation.clear();
    }else{$('#form-error').textContent=message?.message||message;$('#form-error').hidden=!message;}
  }
  function invalidateResults() {
    requestId++;clearTimeout(calculationTimer);calculationController?.abort();
    document.body.classList.remove('loading');document.body.classList.add('results-stale');$('#chart-view').classList.remove('loading');
    $$('.export-action, #download-svg, #download-json, #download-point-json').forEach(button=>button.disabled=true);
  }
  function markStale(preservePreset=false) {
    invalidateResults();status('Updating','stale');showError('');
    const keepMixing=appMode==='process'&&$('#preset').value==='mixing';
    if(!preservePreset && !keepMixing){activeRecipe=null;$('#preset').value='custom';syncPresetTabs();$('#mixing-controls').hidden=true;$('#mixing-fraction').disabled=true;}
    emit('change',{snapshot:getSnapshot()});
    const preset=appMode==='process'&&$('#preset').value!=='custom'?$('#preset').value:null;
    calculationTimer=setTimeout(()=>calculate(preset),300);
  }
  function renderPropertyInput(state,index,first) {
    const propertyField=first?'firstProperty':'property',valueField=first?'firstValue':'value';
    const property=state[propertyField],other=first?state.property:state.firstProperty;
    const label=properties.find(([key])=>key===property)[1],id=`${first?'first':'second'}-${index}`;
    const unitField=first?'firstUnit':'secondUnit',fieldUnit=selectedUnit(property,state[unitField]),limits=inputUnits.bounds(property,fieldUnit);
    const bounds=['min','max'].filter(key=>limits[key]!=null).map(key=>`${key}="${limits[key]}"`).join(' ');
    return `<div class="field"><label for="${id}-property" class="known-property-label">Known Property ${first?'1':'2'}</label><select id="${id}-property" aria-label="${first?'First':'Second'} known property for ${escape(state.label)}" class="state-property-select" data-state="${index}" data-field="${propertyField}">${properties.map(([key,name])=>`<option value="${key}" ${property===key?'selected':''} ${!independentPair(key,other)?'disabled':''}>${name}</option>`).join('')}</select><div class="input-with-unit"><input id="${id}-value" data-input-help="${property}" type="number" aria-label="${escape(label)} for ${escape(state.label)}" value="${escape(inputUnits.format(displayValue(state[valueField],property,fieldUnit)))}" step="any" ${bounds} required data-property="${property}" data-state="${index}" data-field="${valueField}">${unitSelect(property,fieldUnit,`data-state="${index}" data-state-unit="${unitField}"`,label)}</div></div>`;
  }
  function renderInputs() {
    $('#state-inputs').innerHTML = states.map((state,index)=>`<div class="state-card" data-card-index="${index}"><div class="state-card-head"><span class="state-number" style="color:${colors[index]}">${String(index+1).padStart(2,'0')}</span><input class="state-name" value="${escape(state.label)}" aria-label="State ${index+1} name" data-state="${index}" data-field="label" maxlength="64" required>${appMode==='process'&&states.length>1&&$('#preset').value!=='mixing'?`<button type="button" class="remove-state" data-remove="${index}" aria-label="Remove ${escape(state.label)}"><svg class="icon"><use href="#i-close"/></svg></button>`:''}</div><p class="state-input-note">Choose any two independent properties.</p><div class="state-fields">${renderPropertyInput(state,index,true)}${renderPropertyInput(state,index,false)}</div>${[state.firstProperty,state.property].some(property=>['dew_point','humidity_ratio'].includes(property))?'<p class="state-pair-note">Dew point and humidity ratio describe the same moisture content. Pair either with another property.</p>':''}</div>`).join('');
    if(activeRecipe && appMode==='process'){
      $$('[data-card-index]').filter(card=>Number(card.dataset.cardIndex)>0).forEach(card=>{
        card.dataset.processCalculated='true';
        card.querySelectorAll('input,select,button').forEach(input=>input.disabled=true);
        card.querySelector('.state-input-note').textContent='Calculated state. Edit the process step below.';
      });
    }
    if($('#preset').value==='mixing'&&appMode==='process'){
      states.slice(0,2).forEach((state,index)=>{
        const card=$(`[data-card-index="${index}"]`),letter=index===0?'A':'B';
        if(!card)return;
        card.dataset.stream=letter;
        card.querySelector('.state-number').textContent=letter;
        card.querySelector('.state-name').setAttribute('aria-label',`Stream ${letter} name`);
        card.querySelector('.state-input-note').textContent=`Stream ${letter} inlet. Choose any two independent properties.`;
      });
      const mixed=$('[data-card-index="2"]');
      if(mixed){mixed.dataset.calculated='true';mixed.querySelectorAll('input,select,button').forEach(input=>input.disabled=true);mixed.querySelector('.state-input-note').textContent='Calculated mixture. Edit the two entering streams to change this state.';}
    }
    $('#add-state').hidden=appMode!=='process'||$('#preset').value==='mixing';
    $('#state-count').textContent=`${states.length} / 12`; $('#add-state').disabled=states.length>=12;
    $('#point-results-panel').hidden=appMode!=='point';$('#state-table-panel').hidden=appMode==='point';$('#metrics').hidden=appMode==='point';
    states.forEach((state,index)=>{
      for(const first of [true,false]){
        const property=state[first?'firstProperty':'property'];
        setInput(`#${first?'first':'second'}-${index}-value`,displayValue(state[first?'firstValue':'value'],property,state[first?'firstUnit':'secondUnit']));
      }
    });
    emit('inputs',{snapshot:getSnapshot()});
  }
  function atmosphereUnits() {
    const mode=$('#pressure-mode').value;
    $('#atmosphere-label').textContent=mode==='pressure'?'Pressure':'Elevation';
    $('#mass-flow').min='0';
    for(const [property,id] of [[mode,'atmosphere-unit'],['mass_flow','flow-unit']]) {
      const selected=selectedUnit(property,conditionUnits[property]);
      const old=document.getElementById(id);
      old.outerHTML=unitSelect(property,selected,`id="${id}" data-condition-unit="${property}"`,property==='mass_flow'?'Dry-air mass flow':property==='pressure'?'Pressure':'Elevation');
    }
  }
  function conditionValue(property,id) {
    return inputUnits.convert(readInput(id),property,selectedUnit(property,conditionUnits[property]),inputUnits.nativeUnit(property,unit));
  }
  function chartOptions() {
    return {layers:['grid',...$$('[data-chart-layer]').filter(input=>input.checked).map(input=>input.dataset.chartLayer)],show_logo:$('#chart-logo').checked};
  }
  async function exportResult() {
    if(!appAPI.isFresh() || window.PsychroProcessControls?.isDirty())throw new Error('Complete and apply the current inputs before exporting.');
    const source=lastResult,revision=requestId;
    if (!source) return null;
    const options=chartOptions();
    if (JSON.stringify(source.chart_options)===JSON.stringify(options)) return source;
    const endpoint=source.inputs.initial?'/api/simulate':source.inputs.stream_a?'/api/mix':'/api/calculate';
    const result=await request(endpoint,{...source.inputs,chart_options:options});
    if(revision!==requestId || !appAPI.isFresh() || window.PsychroProcessControls?.isDirty() || JSON.stringify(chartOptions())!==JSON.stringify(options))throw new Error('Inputs or chart options changed while preparing the export. Export again when the current calculation is ready.');
    if(lastResult===source)lastResult=result;
    return result;
  }
  function commonRequest() {
    const body={units:unit,chart_options:chartOptions(),title:appMode==='point'?'Air state':$('#preset').value==='custom'?'Air treatment process':$('#preset').selectedOptions[0].textContent};
    const basis=$('#pressure-mode').value;
    body[basis]=Number(conditionValue(basis,'#atmosphere-value'));
    if (appMode==='process' && $('#mass-flow').value.trim()) body.dry_air_mass_flow=Number(conditionValue('mass_flow','#mass-flow'));
    return body;
  }
  function previousProperty(index,property) {
    if(!appAPI.isFresh())return undefined;
    const value=lastResult?.states[index]?.[property];
    return value==null?undefined:convertProperty(value,property,lastResult.units.system,unit);
  }
  function stateRequest(state) { return {label:state.label,[state.firstProperty]:Number(state.firstValue),[state.property]:Number(state.value)}; }
  function editedState(index) {
    if(activeRecipe && index===0){activeRecipe.inputs.initial=stateRequest(states[0]);markStale(true);}
    else markStale();
  }
  async function request(endpoint, body, signal) {
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
    let data;
    try { data=await response.json(); } catch { throw new Error('The calculation service returned an unexpected response. Please try again.'); }
    if (!response.ok) {
      if(window.PsychroValidation)throw window.PsychroValidation.fromResponse(data);
      const detail=data.detail || data.error || 'Calculation could not be completed.';
      throw new Error(Array.isArray(detail)?detail.map(e=>e.msg || String(e)).join(' '):typeof detail==='object'?JSON.stringify(detail):detail);
    }
    return data;
  }
  async function calculate(preset = null) {
    clearTimeout(calculationTimer);invalidateResults();
    if(window.PsychroProcessControls?.isDirty()){
      status('Apply process edits','stale');return;
    }
    const valid=preset&&!activeRecipe&&preset!=='mixing'?[$('#atmosphere-value'),$('#mass-flow')].every(input=>input.disabled||input.checkValidity()):$('#process-form').checkValidity();
    if(!valid){
      const invalid=[...$('#process-form').querySelectorAll('input:invalid,select:invalid')].filter(input=>!input.disabled);
      window.PsychroValidation?.reportInvalid(invalid);
      status('Complete inputs','stale');return;
    }
    const id=++requestId;calculationController=new AbortController();const signal=calculationController.signal;
    document.body.classList.add('loading');$('#chart-view').classList.add('loading');status('Calculating','loading');showError('');
    try {
      let endpoint='/api/calculate',body={...commonRequest(),states:states.map(stateRequest)},loadedPreset=null;
      if(preset==='mixing' && window.PsychroMixing?.prepareRequest){
        endpoint='/api/mix';body=await window.PsychroMixing.prepareRequest(getSnapshot(),signal);
      } else if (preset==='mixing') {
        endpoint='/api/mix';body={...commonRequest(),stream_a:stateRequest(states[0]),stream_b:stateRequest(states[1]),fraction_a:Number(readInput('#mixing-fraction'))/100};
      } else if (preset && !activeRecipe) {
        const presetResponse=await fetch(`/api/presets/${encodeURIComponent(preset)}?units=${unit}`,{signal});
        if(!presetResponse.ok) throw new Error('This preset could not be loaded. Please try again.');
        const definition=await presetResponse.json();
        endpoint=definition.mode==='mixing'?'/api/mix':'/api/simulate';
        body={...definition.request,...commonRequest()};
        // Pressure and elevation are alternative atmospheric bases.
        if($('#pressure-mode').value==='elevation')delete body.pressure;else delete body.elevation;
        if(!$('#mass-flow').value.trim())delete body.dry_air_mass_flow;
        if(definition.mode==='mixing')body.fraction_a=Number(readInput('#mixing-fraction'))/100;
        if(id!==requestId)return;
        loadedPreset=preset;
      }
      if(activeRecipe){endpoint=activeRecipe.endpoint;body={...clone(activeRecipe.inputs),...commonRequest()};if($('#pressure-mode').value==='elevation')delete body.pressure;else delete body.elevation;if(!$('#mass-flow').value.trim())delete body.dry_air_mass_flow;}
      if(appMode==='process'&&endpoint!=='/api/mix'&&window.PsychroFlow?.prepareRequest)body=await window.PsychroFlow.prepareRequest(body,endpoint,signal);
      if(id!==requestId)return;
      const result=await request(endpoint,body,signal);
      if (id!==requestId) return;
      if(endpoint==='/api/simulate')activeRecipe={endpoint,inputs:clone(result.inputs)};
      if(preset==='mixing'){
        states=[...states.slice(0,2),{label:result.states[2].label,firstProperty:'dry_bulb',firstValue:result.states[2].dry_bulb,property:'humidity_ratio',value:result.states[2].humidity_ratio}];
        renderInputs();
      } else if (preset || activeRecipe) {
        const initial=body.initial || {};
        const pair=properties.map(([name])=>name).filter(name=>initial[name]!=null);
        states=result.states.map((state,index)=>{
          if(index===0&&pair.length===2){
            const first=pair.includes(states[0]?.firstProperty)?states[0].firstProperty:pair[0],second=pair.find(name=>name!==first);
            return {label:state.label,firstProperty:first,firstValue:initial[first],property:second,value:initial[second],firstUnit:states[0]?.firstProperty===first?states[0].firstUnit:undefined,secondUnit:states[0]?.property===second?states[0].secondUnit:undefined};
          }
          return {label:state.label,firstProperty:'dry_bulb',firstValue:state.dry_bulb,property:'humidity_ratio',value:state.humidity_ratio};
        });
        renderInputs();
      }
      renderResult(result);document.body.classList.remove('results-stale');status('Calculated','ready');
      emit('result',{result,snapshot:getSnapshot()});emit('change',{snapshot:getSnapshot()});
      if(loadedPreset&&id===requestId)emit('preset-loaded',{preset:loadedPreset,result,snapshot:getSnapshot()});
    } catch(error) {
      if(id!==requestId)return;
      if(preset==='mixing')window.PsychroMixing?.reportError?.(error);
      showError(error);status('Check inputs','error');
      if(!lastResult)$('#chart-view').innerHTML='<div class="chart-empty"><span>Enter valid air-state inputs.</span></div>';
    } finally {
      if(id===requestId){document.body.classList.remove('loading');$('#chart-view').classList.remove('loading');}
    }
  }
  function setMetric(selector,value,unitLabel) { $(selector).innerHTML=value==null?'<span class="no-flow">Set flow</span>':`${compact(value)}<small>${escape(unitLabel)}</small>`; }
  function renderResult(result) {
    lastResult=result;
    $('#mixing-controls').hidden=appMode!=='process'||result.kind!=='mixing'; $('#mixing-fraction').disabled=appMode!=='process'||result.kind!=='mixing';
    ['Total heat transfer','Sensible heat','Latent heat','Moisture removed'].forEach((label,index)=>$$('.metric-label')[index].textContent=label);
    $$('.metric-note')[1].textContent='Temperature change';$$('.metric-note')[2].textContent='Moisture change';
    const chartView=chart?.getViewState();
    chart?.destroy();chart=window.initChart($('#chart-view'),result,chartView);chart.setView('2d');chart.setLogo($('#chart-logo').checked);
    $$('[data-chart-layer]').forEach(input=>chart.setLayer(input.dataset.chartLayer,input.checked));
    const units=result.units || {}, segments=result.segments || [];
    const hasFlow=result.dry_air_mass_flow!=null;
    const sum=field=>segments.reduce((total,segment)=>total+(segment[field]||0),0);
    setMetric('#metric-total',hasFlow?sum('total_load'):null,units.load);
    setMetric('#metric-sensible',hasFlow?sum('sensible_load'):null,units.load);
    setMetric('#metric-latent',hasFlow?sum('latent_load'):null,units.load);
    const netWaterRemoved=segments.reduce((total,segment)=>total+(segment.wheel?-(segment.wheel.moisture_transfer_rate || 0):(segment.condensate_rate || 0)-(segment.water_added_rate || 0)),0);
    setMetric('#metric-water',hasFlow?netWaterRemoved:null,units.water_rate);
    $('#metric-total-note').textContent=hasFlow?(sum('total_load')<0?'Net cooling across process':'Net heating across process'):'Add a mass flow for loads';
    $('#metric-water-note').textContent=hasFlow&&netWaterRemoved<0?'Negative means moisture added':'Net across the process';
    $('#pressure-caption').textContent=`${format(result.pressure,3)} ${units.pressure}`;
    $$('[data-unit-label]').forEach(el=>{const key=el.dataset.unitLabel;el.textContent=key==='display_humidity'?(unit==='SI'?'g/kg dry air':'gr/lb dry air'):key==='enthalpy'?(unit==='SI'?'kJ/kg':'Btu/lb'):units[key] || '';});
    renderStateProperties(result);
    $('#process-steps').hidden=segments.length<1 || !hasFlow;
    $('#process-steps').innerHTML=segments.map((segment,index)=>`<div class="process-step"><span><strong>${escape(result.states[index]?.label || segment.from)}</strong> → <strong>${escape(result.states[index+1]?.label || segment.to)}</strong></span><span>${compact(segment.total_load || 0)} ${escape(units.load)}</span></div>`).join('');
    enableExports(result);
    $('#table-note').textContent='Properties per unit of dry air. Heat added is positive; heat removed is negative.';
    if(appMode==='point') {
      const state=result.states[0],isIP=units.system==='IP';
      ['Dew point','Humidity ratio','Enthalpy','Specific volume'].forEach((label,index)=>$$('.metric-label')[index].textContent=label);
      setMetric('#metric-total',state.dew_point,units.temperature);setMetric('#metric-sensible',state.humidity_ratio*(isIP?7000:1000),isIP?'gr/lb':'g/kg');setMetric('#metric-latent',state.enthalpy,isIP?'Btu/lb':'kJ/kg');setMetric('#metric-water',state.specific_volume,isIP?'ft³/lb':'m³/kg');
      ['Saturation temperature','Per unit of dry air','Common SI reference','Per unit of dry air'].forEach((note,index)=>$$('.metric-note')[index].textContent=note);
      $('#process-steps').hidden=true;
      $('#table-note').textContent='Properties per unit of dry air. Enthalpy uses the PsychroLib SI reference in both unit systems.';
    } else if(result.kind==='mixing') {
      const mixed=result.states[2], fractions=result.mixing;
      ['Stream A fraction','Stream B fraction','Mixed dry bulb','Mixed relative humidity'].forEach((label,index)=>$$('.metric-label')[index].textContent=label);
      setMetric('#metric-total',fractions.fraction_a*100,'%');setMetric('#metric-sensible',fractions.fraction_b*100,'%');setMetric('#metric-latent',mixed.dry_bulb,units.temperature);setMetric('#metric-water',mixed.relative_humidity,'%');
      ['Of dry-air mass','Of dry-air mass','Adiabatic mixing','Calculated mixed state'].forEach((note,index)=>$$('.metric-note')[index].textContent=note);
      setInput('#mixing-fraction',fractions.fraction_a*100);
      $('#process-steps').hidden=false;
      $('#process-steps').innerHTML=`<div class="process-step"><span><strong>${escape(result.states[0].label)}</strong> + <strong>${escape(result.states[1].label)}</strong> → <strong>Mixed air</strong></span><span>${compact(fractions.fraction_a*100)} / ${compact(fractions.fraction_b*100)}%</span></div>`;
      $('#table-note').textContent='Adiabatic mixing. Fractions are based on dry-air mass; water vapor and enthalpy are conserved.';
    }
    if(units.system==='IP' && appMode==='process')$('#table-note').textContent+=' IP enthalpy uses the PsychroLib SI reference.';
    selectState(Math.min(selectedIndex,states.length-1));
  }
  function enableExports(result) {
    $$('.export-action, #download-svg, #download-json, #download-point-json').forEach(button=>button.disabled=false);
    $$('[data-export="process-svg"], [data-export="process-png"]').forEach(button=>{
      button.hidden=!result.process_diagrams?.length;button.disabled=button.hidden;
    });
  }
  function resultPointRole(result,index) {
    if(result.kind==='mixing')return ['Stream A inlet','Stream B inlet','Mixed air'][index]||`Point ${index+1}`;
    const steps=result.inputs?.steps||[];
    if(steps[index]?.kind==='wheel')return 'Outside air';
    if(index>0){
      const step=steps[index-1];
      if(step?.kind==='wheel')return 'Supply outlet';
      if(step?.heat_source==='hot_gas_reheat')return 'Reheat outlet';
      if(step)return {sensible:'Sensible treatment outlet',cooling_coil:'Cooling coil outlet',evaporative:'Evaporative cooler outlet',humidification:'Humidifier outlet'}[step.kind]||'Process outlet';
    }
    return index===0?'Entering air':index===result.states.length-1?'Leaving air':'Intermediate air';
  }
  function resultPointMass(result,index) {
    let mass=result.state_dry_air_mass_flows?.[index]??result.dry_air_mass_flow;
    if(mass!=null&&result.kind==='mixing'&&index<2)mass*=index===0?result.mixing.fraction_a:result.mixing.fraction_b;
    return mass;
  }
  function renderStateProperties(result) {
    const native=property=>inputUnits.nativeUnit(property,result.units.system);
    const chosen=property=>inputUnits.options(property).includes(resultUnits[property])?resultUnits[property]:defaultDisplayUnit(property,result.units.system);
    const value=(state,property)=>inputUnits.convert(state[property],property,native(property),chosen(property));
    const formatted=(state,property)=>inputUnits.format(value(state,property));
    const select=(property,label)=>unitSelect(property,chosen(property),`data-result-unit="${property}"`,label).replace('field-unit-select','result-unit-select');
    $$('#state-table thead th').slice(1).forEach((cell,index)=>{const [property,label]=properties[index];cell.innerHTML=`<span data-property-info="${property}">${escape(label)}</span> ${select(property,label)}`;});
    $('#process-state-results').innerHTML=result.states.map((state,index)=>{
      const role=resultPointRole(result,index),label=state.label||role,mass=resultPointMass(result,index),ip=result.units.system==='IP';
      const airflow=mass==null?null:mass*state.specific_volume*(ip?1:1000);
      return `<article id="process-result-point-${index}" class="process-result-point" data-result-point="${index}" data-result-state="${index}" style="--point-color:${colors[index]}" aria-label="${escape(role)}: ${escape(label)}"><header><button type="button" data-select-result-state="${index}" aria-pressed="${index===selectedIndex}" aria-label="Select ${escape(label)} on the chart"><span class="result-point-number">${index+1}</span><span><small>${escape(role)}</small><strong>${escape(label)}</strong></span></button></header><dl>${properties.map(([property,title])=>`<div><dt data-property-info="${property}">${escape(title)}</dt><dd><output>${formatted(state,property)}</output>${select(property,`${label} ${title.toLowerCase()}`)}</dd></div>`).join('')}</dl>${mass==null?'':`<footer><span>Actual airflow <strong>${escape(inputUnits.format(airflow))} ${ip?'CFM':'L/s'}</strong></span><span>Dry-air mass <strong>${escape(inputUnits.format(mass))} ${ip?'lb/min':'kg/s'}</strong></span></footer>`}</article>`;
    }).join('');
    $('#state-table tbody').innerHTML=result.states.map((state,index)=>`<tr tabindex="0" data-result-state="${index}" aria-label="Select ${escape(state.label)}"><td><span class="table-state"><span class="legend-dot" style="background:${colors[index]}"></span>${escape(state.label)}</span></td>${properties.map(([property])=>`<td data-copy-value="${value(state,property)}">${formatted(state,property)}</td>`).join('')}</tr>`).join('');
    if(appMode==='point') {
      const state=result.states[0],given=new Set([states[0].firstProperty,states[0].property]);
      $('#point-result-label').textContent=state.label;
      $('#point-result-pressure').textContent=`${format(result.pressure,3)} ${result.units.pressure}`;
      $('#point-results tbody').innerHTML=properties.map(([property,label])=>`<tr><th scope="row" data-property-info="${property}">${escape(label)}</th><td><span class="property-value" data-copy-value="${value(state,property)}">${formatted(state,property)}</span> ${select(property,label)}</td><td><span class="property-source ${given.has(property)?'given':'calculated'}">${given.has(property)?'Given':'Calculated'}</span></td></tr>`).join('');
    }
  }
  document.addEventListener('change',event=>{
    const property=event.target.dataset.resultUnit;if(!property||!lastResult)return;
    checkpoint('Change result unit');resultUnits[property]=event.target.value;
    const panel=event.target.closest('[data-result-point]')?.id||event.target.closest('table')?.id;renderStateProperties(lastResult);
    $$('[data-result-state]').forEach(row=>row.classList.toggle('is-selected',Number(row.dataset.resultState)===selectedIndex));
    document.querySelector(`#${panel} [data-result-unit="${property}"]`)?.focus();
    emit('change',{snapshot:getSnapshot()});
  });
  function selectState(index) {
    if(!Number.isInteger(index)||index<0||index>=states.length)return;
    selectedIndex=index;chart?.selectState(index);
    $$('[data-card-index]').forEach(card=>card.classList.toggle('is-selected',Number(card.dataset.cardIndex)===index));
    $$('[data-result-state]').forEach(row=>row.classList.toggle('is-selected',Number(row.dataset.resultState)===index));
    $$('[data-select-result-state]').forEach(button=>button.setAttribute('aria-pressed',String(Number(button.dataset.selectResultState)===index)));
    emit('selection',{index,result:lastResult,snapshot:getSnapshot()});
  }
  function download(contents,type,extension) {
    const blob=new Blob([contents],{type});const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download=`BuildVision-Psychrometrics-${lastResult?.calculation_id?.slice(0,8) || 'Process'}.${extension}`;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function exportedUrl(kind,result=lastResult) {
    const svg=result?.chart_url;
    if(!svg)return null;
    const base=svg.replace(/\.svg(?:\?.*)?$/,'');
    return ({png:result.chart_png_hires_url || `${base}.png?scale=3`,pdf:result.report_url || `${base}.pdf`,pptx:result.slides_url || `${base}.pptx`,share:result.interactive_chart_url || base,'process-svg':result.process_diagram_url,'process-png':result.process_diagram_png_url})[kind];
  }
  async function copy(text,success) { try {await navigator.clipboard.writeText(text);notify(success);}catch {notify('Clipboard unavailable. Select and copy the displayed endpoint.');} }
  async function searchLocations(query='') {
    const id=++searchId;$('#location-results').innerHTML='<div class="location-empty">Loading locations…</div>';
    try {const response=await fetch(`/api/locations?q=${encodeURIComponent(query)}&limit=50`);if(!response.ok)throw new Error('Unable to search locations.');const data=await response.json();if(id!==searchId)return;const locations=Array.isArray(data)?data:data.locations || [];
      $('#location-results').innerHTML=locations.length?locations.map(location=>`<button class="location-result" type="button" role="listitem" data-location="${escape(location.id)}"><strong>${escape(location.name)}</strong><span>${escape([location.region,location.country].filter(Boolean).join(', '))} · ${format(location.elevation_m,0)} m</span></button>`).join(''):'<div class="location-empty">No matching stations. Try another city or country.</div>';
    }catch(error){if(id===searchId)$('#location-results').innerHTML=`<div class="location-empty">${escape(error.message)}</div>`;}
  }
  async function chooseLocation(id) {
    checkpoint('Apply design location');
    const selection=++locationRequestId;
    invalidateResults();status('Loading location','loading');showError('');
    const revision=requestId;
    try {
      const response=await fetch(`/api/locations/${encodeURIComponent(id)}`);
      if(!response.ok)throw new Error('Unable to load this station.');
      const location=await response.json();
      if(selection!==locationRequestId||revision!==requestId)return;
      selectedLocation=location;emit('location',{location});
      $('#design-condition').innerHTML=selectedLocation.conditions.map(condition=>`<option value="${escape(condition.id)}">${escape(condition.name)}</option>`).join('');
      const preferred=selectedLocation.conditions.find(c=>c.id==='cooling-0.4');if(preferred)$('#design-condition').value=preferred.id;
      $('#location-selection').hidden=false;$$('[data-location]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.location===id)));
      renderSource();applyLocation();
    } catch(error) {
      if(selection!==locationRequestId||revision!==requestId)return;
      showError(error.message);status('Check location','error');
    }
  }
  function renderSource() {
    if(!selectedLocation)return;
    const source=selectedLocation.source,condition=selectedLocation.conditions.find(c=>c.id===$('#design-condition').value);
    const sourceUrl=/^https:\/\//.test(source.url)?source.url:null;
    $('#location-source').innerHTML=`<strong>${escape(selectedLocation.name)}</strong><br>${escape(source.dataset)}${source.period?` · ${escape(source.period)}`:''}<br>${format(temp(condition.dry_bulb_c),1)} ${unit==='SI'?'°C':'°F'} DB${condition.wet_bulb_c!=null?` / ${format(temp(condition.wet_bulb_c),1)} ${unit==='SI'?'°C':'°F'} WB`:' · moisture not specified'}${sourceUrl?`<br><a href="${escape(sourceUrl)}" target="_blank" rel="noopener">Original design-day source</a>`:''}`;
  }
  function applyLocation() {
    if(!selectedLocation)return;
    checkpoint('Apply design condition');
    const condition=selectedLocation.conditions.find(c=>c.id===$('#design-condition').value);
    states[0]={...states[0],label:selectedLocation.name,firstProperty:'dry_bulb',firstValue:temp(condition.dry_bulb_c)};
    if(condition.wet_bulb_c!=null){states[0].property='wet_bulb';states[0].value=temp(condition.wet_bulb_c);}else{states[0].property='relative_humidity';states[0].value='';}
    $('#pressure-mode').value='elevation';setInput('#atmosphere-value',inputUnits.convert(selectedLocation.elevation_m,'elevation','m',selectedUnit('elevation',conditionUnits.elevation)));atmosphereUnits();renderInputs();editedState(0);
    if(condition.wet_bulb_c==null){showError('This heating design condition has no moisture value. Enter relative humidity to calculate this state.');}
    else{appAPI.refresh();}
  }
  function switchUnits(next) {
    if(next===unit)return;
    checkpoint('Change units');
    const previousUnit=unit;
    const mode=$('#pressure-mode').value,atmosphere=conditionValue(mode,'#atmosphere-value'),mass=conditionValue('mass_flow','#mass-flow');
    if(activeRecipe)activeRecipe.inputs=inputUnits.convertRecipe(activeRecipe.inputs,unit,next);
    const toIP=next==='IP';
    states=states.map(state=>convertState(state,unit,next));
    unit=next;
    setInput('#atmosphere-value',inputUnits.convert(atmosphere,mode,inputUnits.nativeUnit(mode,previousUnit),selectedUnit(mode,conditionUnits[mode])));
    setInput('#mass-flow',inputUnits.convert(mass,'mass_flow',inputUnits.nativeUnit('mass_flow',previousUnit),selectedUnit('mass_flow',conditionUnits.mass_flow)));
    $$('[data-unit]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.unit===unit)));atmosphereUnits();renderInputs();renderSource();calculate(appMode==='process'&&$('#preset').value!=='custom'?$('#preset').value:null);
  }
  function syncPresetTabs() {
    $$('[data-preset]').forEach(button=>{const active=button.dataset.preset===$('#preset').value;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
  }
  function convertSnapshot(snapshot) { return snapshot.states.map(state=>convertState(state,snapshot.units,unit)); }
  function switchMode(nextMode) {
    if(nextMode===appMode)return;
    checkpoint('Change workspace');selectedIndex=0;
    modeSnapshots[appMode]={units:unit,preset:$('#preset').value,states:states.map(state=>({...state})),activeRecipe:clone(activeRecipe),
      processDraft:window.PsychroProcessControls?.isDirty()?window.PsychroProcessControls.getDraft():null};
    appMode=nextMode;
    const saved=modeSnapshots[nextMode];
    window.PsychroProcessControls?.prepareRestore?.({processDraft:saved?.processDraft?inputUnits.convertRecipe(saved.processDraft,saved.processDraft.units,unit):null});
    activeRecipe=saved?.activeRecipe?{...clone(saved.activeRecipe),inputs:inputUnits.convertRecipe(saved.activeRecipe.inputs,saved.units,unit)}:null;
    states=saved?convertSnapshot(saved):[{label:'Air state',firstProperty:'dry_bulb',firstValue:unit==='IP'?75:(75-32)*5/9,property:'relative_humidity',value:50}];
    $('#preset').value=saved?.preset || 'custom';
    $('#process-presets').hidden=nextMode!=='process';$('#add-state').hidden=nextMode!=='process';$('.flow-field').hidden=nextMode!=='process';$('#mass-flow').disabled=nextMode!=='process';
    $('#mixing-controls').hidden=nextMode!=='process'||$('#preset').value!=='mixing';$('#mixing-fraction').disabled=$('#mixing-controls').hidden;
    syncPresetTabs();renderInputs();
    calculate(nextMode==='process'&&$('#preset').value!=='custom'?$('#preset').value:null);
  }
  function switchTab(nextTab) {
    if(!['point','process','equations'].includes(nextTab))return;
    if(window.PsychroWorkspace){
      const changed=nextTab!==activeTab;
      syncTabUI(nextTab);
      if(nextTab==='equations'){
        if(changed)window.PsychroCalculators?.openLibrary?.({focus:false}).catch(error=>notify(error.message));
      } else {
        window.PsychroCalculators?.close?.({restoreFocus:false});
        switchMode(nextTab);
      }
      return;
    }
    if(nextTab===activeTab)return;
    activeTab=nextTab;
    $$('[data-mode]').forEach(button=>{const active=button.dataset.mode===nextTab;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
    $$('[data-workspace-panel]').forEach(panel=>panel.hidden=panel.dataset.workspacePanel!==nextTab);
    $('.studio-tools').hidden=nextTab==='equations';
    if(nextTab!=='equations') {
      if(/^#(equation|calculator)-[a-z0-9-]+$/.test(location.hash))history.replaceState(null,'',location.pathname+location.search);
      $(`#${nextTab}-panel`).append($('.workspace-grid'));
      switchMode(nextTab);
    }
    document.dispatchEvent(new CustomEvent('psychro-tab-change',{detail:{tab:nextTab}}));
  }
  function syncTabUI(nextTab) {
    activeTab=nextTab;
    $$('[data-mode]').forEach(button=>{const active=button.dataset.mode===nextTab;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
    $('.studio-tools').hidden=nextTab==='equations';
    window.PsychroWorkspace?.showTab(nextTab);
    if(nextTab!=='equations'&&/^#(equation|calculator)-[a-z0-9-]+$/.test(location.hash))history.replaceState(null,'',location.pathname+location.search);
    emit('tab-change',{tab:nextTab});
    document.dispatchEvent(new CustomEvent('psychro-tab-change',{detail:{tab:nextTab}}));
  }
  function choosePreset(preset,{record=true}={}) {
    if(record)checkpoint('Load process preset');activeRecipe=null;selectedIndex=0;
    window.PsychroProcessControls?.prepareRestore?.();
    delete extras.processFieldUnits;delete extras.mixingFlow;
    extras.airflow={...(extras.airflow || window.PsychroFlow.defaultConfig(unit)),referenceIndex:0};
    states=states.map(({firstUnit,secondUnit,...state})=>state);
    // A preset starts a new example. Mixing existing named states is an
    // explicit action in Mix With, so a previous coil outlet cannot silently
    // become the second mixing inlet.
    if(preset==='mixing'){
      states=[35,24].map((temperature,index)=>({label:`Stream ${index===0?'A':'B'}`,firstProperty:'dry_bulb',firstValue:temp(temperature),property:'relative_humidity',value:50}));
      setInput('#mixing-fraction',50);
    }else if(preset==='custom'){
      states=[24,29].map((temperature,index)=>({label:index===0?'Entering air':'Leaving air',firstProperty:'dry_bulb',firstValue:temp(temperature),property:'humidity_ratio',value:.009}));
    }
    $('#preset').value=preset;syncPresetTabs();$('#mixing-controls').hidden=preset!=='mixing';$('#mixing-fraction').disabled=preset!=='mixing';
    renderInputs();calculate(preset==='custom'?null:preset);
  }
  function resetCalculation() {
    checkpoint('Reset calculation');
    const preset=$('#preset').value;
    window.PsychroProcessControls?.prepareRestore?.();
    activeRecipe=null;selectedIndex=0;conditionUnits={};resultUnits={};
    extras.airflow=window.PsychroFlow.defaultConfig(unit);delete extras.mixingFlow;delete extras.processFieldUnits;
    selectedLocation=null;locationRequestId++;
    $('#location-selection').hidden=true;$('#location-source').textContent='';$('#location-details').open=false;
    $('#pressure-mode').value='elevation';setInput('#atmosphere-value',0);
    setInput('#mass-flow',inputUnits.convert(1,'mass_flow','kg/s',inputUnits.nativeUnit('mass_flow',unit)));
    setInput('#mixing-fraction',50);atmosphereUnits();
    if(appMode==='point'){
      states=[{label:'Air state',firstProperty:'dry_bulb',firstValue:unit==='IP'?75:(75-32)*5/9,property:'relative_humidity',value:50}];
      renderInputs();calculate();
    }else choosePreset(preset,{record:false});
  }
  function bindTabKeys(container,selector,activate) {
    container.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;const tabs=[...container.querySelectorAll(selector)];const current=tabs.indexOf(document.activeElement);if(current<0)return;event.preventDefault();const index=event.key==='Home'?0:event.key==='End'?tabs.length-1:(current+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;tabs[index].focus();activate(tabs[index]);});
  }
  $$('[data-mode]').forEach(button=>button.addEventListener('click',()=>switchTab(button.dataset.mode)));
  $$('[data-preset]').forEach(button=>button.addEventListener('click',()=>choosePreset(button.dataset.preset)));
  bindTabKeys($('.mode-tabs'),'[data-mode]',button=>switchTab(button.dataset.mode));
  document.addEventListener('psychro-open-equations',()=>switchTab('equations'));
  bindTabKeys($('#process-presets'),'[data-preset]',button=>choosePreset(button.dataset.preset));
  $('#process-form').addEventListener('submit',event=>{event.preventDefault();calculate(appMode==='process'&&$('#preset').value!=='custom'?$('#preset').value:null);});
  $('#state-inputs').addEventListener('input',event=>{const field=event.target.dataset.field,index=Number(event.target.dataset.state);if(!field || ['property','firstProperty'].includes(field))return;
    const state=states[index],property=field==='firstValue'?state.firstProperty:state.property,fieldUnit=field==='firstValue'?state.firstUnit:state.secondUnit;
    state[field]=field==='label'?event.target.value:inputUnits.convert(window.PsychroUnitEntry?.read(event.target)??event.target.value,property,selectedUnit(property,fieldUnit),inputUnits.nativeUnit(property,unit));editedState(index);});
  $('#state-inputs').addEventListener('change',event=>{
    const unitField=event.target.dataset.stateUnit;
    if(unitField){checkpoint('Change field unit');const index=Number(event.target.dataset.state);states[index][unitField]=event.target.value;renderInputs();emit('change',{snapshot:getSnapshot()});document.querySelector(`[data-state="${index}"][data-state-unit="${unitField}"]`)?.focus();return;}
    const field=event.target.dataset.field;
    if(!['property','firstProperty'].includes(field))return;
    checkpoint('Change input property');
    const index=Number(event.target.dataset.state),property=event.target.value,valueField=field==='firstProperty'?'firstValue':'value';
    states[index][field]=property;delete states[index][field==='firstProperty'?'firstUnit':'secondUnit'];states[index][valueField]=previousProperty(index,property) ?? defaultProperty(property);
    renderInputs();editedState(index);
    document.querySelector(`[data-state="${index}"][data-field="${field}"]`).focus();
  });
  $('#state-inputs').addEventListener('click',event=>{const remove=event.target.closest('[data-remove]');if(remove){removeState(Number(remove.dataset.remove));return;}const card=event.target.closest('[data-card-index]');if(card)selectState(Number(card.dataset.cardIndex));});
  $('#add-state').addEventListener('click',()=>{if(appMode!=='process'||states.length>=12)return;checkpoint('Add air state');activeRecipe=null;const previous=lastResult?.states[states.length-1];states.push({label:`Air state ${states.length+1}`,firstProperty:'dry_bulb',firstValue:temp(24),property:'humidity_ratio',value:previous?.humidity_ratio || 0.008});renderInputs();markStale();});
  $('#preset').addEventListener('change',event=>choosePreset(event.target.value));
  $('#reset-button').addEventListener('click',resetCalculation);
  $$('[data-unit]').forEach(button=>button.addEventListener('click',()=>switchUnits(button.dataset.unit)));
  $('#pressure-mode').addEventListener('change',()=>{
    const mode=$('#pressure-mode').value,previous=mode==='pressure'?'elevation':'pressure';
    try {
      const old=conditionValue(previous,'#atmosphere-value');
      if(old!==''){
        const pressure=previous==='pressure'?inputUnits.convert(old,'pressure',inputUnits.nativeUnit('pressure',unit),'Pa'):101325*Math.pow(1-2.25577e-5*inputUnits.convert(old,'elevation',inputUnits.nativeUnit('elevation',unit),'m'),5.2559);
        const value=mode==='pressure'?pressure:(1-Math.pow(pressure/101325,1/5.2559))/2.25577e-5;
        setInput('#atmosphere-value',inputUnits.convert(value,mode,mode==='pressure'?'Pa':'m',selectedUnit(mode,conditionUnits[mode])));
      }
    }catch{ setInput('#atmosphere-value',''); }
    atmosphereUnits();markStale(true);
  });
  $('#process-form').addEventListener('change',event=>{
    const property=event.target.dataset.conditionUnit;if(!property)return;
    checkpoint('Change field unit');const id=property==='mass_flow'?'#mass-flow':'#atmosphere-value';
    setInput(id,inputUnits.convert(readInput(id),property,selectedUnit(property,conditionUnits[property]),event.target.value));
    conditionUnits[property]=event.target.value;emit('change',{snapshot:getSnapshot()});
  });
  ['#atmosphere-value','#mass-flow','#mixing-fraction'].forEach(selector=>{
    const input=$(selector);
    input.addEventListener('input',()=>{inputUnits.clearDisplayValue(input);markStale(true);});
    input.addEventListener('blur',()=>{if(input.value!==''&&input.validity.valid)setInput(selector,readInput(selector));});
  });
  $('#download-svg').addEventListener('click',async()=>{try{const result=await exportResult();if(result)download(result.chart_svg,'image/svg+xml;charset=utf-8','svg');}catch(error){notify(error.message);}});
  $$('#download-json, #download-point-json').forEach(button=>button.addEventListener('click',async()=>{try{const result=await exportResult();if(result){const {chart_svg,...data}=result;download(JSON.stringify(data,null,2),'application/json','json');}}catch(error){notify(error.message);}}));
  $$('.export-action').forEach(button=>button.addEventListener('click',async()=>{
    if(!lastResult)return;
    const kind=button.dataset.export;
    const target=kind==='share'?null:window.open('about:blank','_blank');
    if(target)target.opener=null;
    try{const result=await exportResult();const url=exportedUrl(kind,result);if(kind==='share')await copy(url,'Interactive chart link copied.');else if(target)target.location.replace(url);else notify('Allow pop-ups to open the export.');}
    catch(error){target?.close();notify(error.message);}
    $('.export-menu')?.removeAttribute('open');
  }));
  $('#chart-view').addEventListener('chart-state-select',event=>selectState(event.detail.index));
  $('#state-table-panel').addEventListener('click',event=>{const row=event.target.closest('[data-select-result-state],tr[data-result-state]');if(row)selectState(Number(row.dataset.selectResultState??row.dataset.resultState));});
  $('#state-table').addEventListener('keydown',event=>{if(event.key==='Enter' || event.key===' '){const row=event.target.closest('[data-result-state]');if(row){event.preventDefault();selectState(Number(row.dataset.resultState));}}});
  function updateLayers() {
    $$('[data-chart-layer]').forEach(input=>chart?.setLayer(input.dataset.chartLayer,input.checked));
    $('.chart-layer-count').textContent=$$('[data-chart-layer]:checked').length;emit('change',{snapshot:getSnapshot()});
  }
  $$('[data-chart-layer]').forEach(input=>input.addEventListener('change',updateLayers));
  $$('[data-layer-preset]').forEach(button=>button.addEventListener('click',()=>{
    $$('[data-chart-layer]').forEach(input=>{input.checked=button.dataset.layerPreset==='all'||['rh','wetbulb'].includes(input.dataset.chartLayer);});
    updateLayers();
  }));
  window.initChartWorkspace($('.chart-workspace'));
  $('#chart-logo').addEventListener('change',event=>{chart?.setLogo(event.target.checked);emit('change',{snapshot:getSnapshot()});});
  $('#location-details').addEventListener('toggle',()=>{if($('#location-details').open && !$('#location-results').children.length)searchLocations();});
  $('#location-search').addEventListener('input',event=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>searchLocations(event.target.value),200);});
  $('#location-results').addEventListener('click',event=>{const button=event.target.closest('[data-location]');if(button)chooseLocation(button.dataset.location);});
  $('#design-condition').addEventListener('change',()=>{renderSource();applyLocation();});
  const endpoint='https://buildvisionpsychrometrics.com/mcp';
  $('#hero-mcp-url').textContent=endpoint;
  $('#hero-copy-endpoint').addEventListener('click',()=>copy(endpoint,'MCP endpoint copied.'));
  import('/brand-three.js').then(module=>module.mountBrandLogo($('#brand-three-logo'))).catch(error=>console.info('Using static BuildVision logo:',error));
  const inputHelp=document.createElement('div');inputHelp.id='input-help';inputHelp.className='input-help';inputHelp.role='tooltip';inputHelp.hidden=true;$('.chart-workspace').append(inputHelp);
  const atmosphere=$('#atmosphere-value');atmosphere.dataset.inputHelp='pressure';$('#pressure-mode').dataset.inputHelp='pressure';$('#mass-flow').dataset.inputHelp='mass_flow';$('#mixing-fraction').dataset.inputHelp='mixing_fraction';
  function showInputHelp(target) {
    const name=target.dataset.inputHelp;
    const definition=name==='mixing_fraction'?{title:'Stream A dry-air mass fraction',units:'%',explanation:'The percentage of total dry-air mass supplied by stream A. Stream B supplies the remainder. This is a mass fraction, not a CFM fraction.'}:window.PsychroEducation?.definitions[name];
    if(!definition)return;
    const explanation=target===atmosphere&&$('#pressure-mode').value==='elevation'?'Elevation above mean sea level. The calculator uses it to estimate standard atmospheric pressure. Enter measured absolute pressure when available.':definition.explanation;
    inputHelp.innerHTML=`<strong>${escape(target===atmosphere&&$('#pressure-mode').value==='elevation'?'Elevation':definition.title)}</strong><p>${escape(explanation)}</p><span>${escape(target===atmosphere&&$('#pressure-mode').value==='elevation'?(unit==='IP'?'ft':'m'):definition.units)}</span>`;
    inputHelp.hidden=false;target.setAttribute('aria-describedby',[...new Set([...(target.getAttribute('aria-describedby')||'').split(/\s+/).filter(Boolean),'input-help'])].join(' '));
    const rect=target.getBoundingClientRect();const width=inputHelp.offsetWidth;const height=inputHelp.offsetHeight;
    inputHelp.style.left=`${Math.max(8,Math.min(rect.left,innerWidth-width-8))}px`;
    inputHelp.style.top=`${Math.max(8,rect.bottom+height+10<innerHeight?rect.bottom+8:rect.top-height-8)}px`;
  }
  function hideInputHelp(){inputHelp.hidden=true;$$('[aria-describedby~="input-help"]').forEach(element=>{const ids=element.getAttribute('aria-describedby').split(/\s+/).filter(id=>id!=='input-help');if(ids.length)element.setAttribute('aria-describedby',ids.join(' '));else element.removeAttribute('aria-describedby');});}
  document.addEventListener('psychro-tab-change',hideInputHelp);
  document.addEventListener('pointerover',event=>{const target=event.target.closest('[data-input-help]');if(target)showInputHelp(target);});
  document.addEventListener('pointerout',event=>{if(event.target.closest('[data-input-help]'))hideInputHelp();});
  document.addEventListener('focusin',event=>{const target=event.target.closest('[data-input-help]');if(target)showInputHelp(target);});
  document.addEventListener('focusout',hideInputHelp);document.addEventListener('keydown',event=>{if(event.key==='Escape')hideInputHelp();});
  window.addEventListener('scroll',hideInputHelp,{passive:true});
  if(/^#(equation|calculator)-[a-z0-9-]+$/.test(location.hash))switchTab('equations');
  function getSnapshot() {
    return clone({version:1,units:unit,mode:appMode,preset:$('#preset').value,states,selectedIndex,
      atmosphereMode:$('#pressure-mode').value,atmosphereValue:String(conditionValue($('#pressure-mode').value,'#atmosphere-value')),
      massFlow:String(conditionValue('mass_flow','#mass-flow')),mixingFraction:String(readInput('#mixing-fraction')),
      chartOptions:chartOptions(),locationId:selectedLocation?.id||null,extras,activeRecipe,conditionUnits,resultUnits,
      processDraft:window.PsychroProcessControls?.isDirty()?window.PsychroProcessControls.getDraft():undefined});
  }
  function syncModeUI({preserveTab=false}={}) {
    syncTabUI(preserveTab?activeTab:appMode);
    if(activeTab!=='equations')window.PsychroCalculators?.close?.({restoreFocus:false});
    $$('[data-unit]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.unit===unit)));
    $('#process-presets').hidden=appMode!=='process';$('.flow-field').hidden=appMode!=='process';$('#mass-flow').disabled=appMode!=='process';
    $('#mixing-controls').hidden=appMode!=='process'||$('#preset').value!=='mixing';$('#mixing-fraction').disabled=$('#mixing-controls').hidden;
    syncPresetTabs();atmosphereUnits();renderInputs();
  }
  function applySnapshot(snapshot,{label='Restore calculation',record=true}={}) {
    if(!snapshot || !['SI','IP'].includes(snapshot.units) || !['point','process'].includes(snapshot.mode) || !Array.isArray(snapshot.states) || !snapshot.states.length || snapshot.states.length>12)throw new Error('Cannot restore calculation: invalid state.');
    const keys=properties.map(([key])=>key);
    const object=value=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
    const numeric=value=>value===''||(['number','string'].includes(typeof value)&&String(value).trim()!==''&&Number.isFinite(Number(value)));
    const restored=snapshot.states.map(state=>{
      if(!object(state)||!keys.includes(state.firstProperty)||!keys.includes(state.property)||!independentPair(state.firstProperty,state.property))throw new Error('Cannot restore calculation: invalid property pair.');
      for(const key of ['firstValue','value'])if(!numeric(state[key]))throw new Error('Cannot restore calculation: invalid input.');
      return {label:String(state.label||'Air state').slice(0,64),firstProperty:state.firstProperty,firstValue:state.firstValue,property:state.property,value:state.value,firstUnit:state.firstUnit,secondUnit:state.secondUnit};
    });
    // Validate the complete snapshot before changing the live form or canceling edits.
    if(snapshot.mode==='point'&&restored.length!==1)throw new Error('Cannot restore calculation: point mode requires one air state.');
    if(snapshot.mode==='process'&&snapshot.preset==='mixing'&&![2,3].includes(restored.length))throw new Error('Cannot restore calculation: mixing requires two entering air states.');
    for(const key of ['atmosphereValue','massFlow','mixingFraction'])if(snapshot[key]!=null&&!numeric(snapshot[key]))throw new Error('Cannot restore calculation: invalid input.');
    for(const key of ['conditionUnits','resultUnits','extras'])if(snapshot[key]!=null&&!object(snapshot[key]))throw new Error('Cannot restore calculation: invalid display settings.');
    if(snapshot.selectedIndex!=null&&!Number.isInteger(Number(snapshot.selectedIndex)))throw new Error('Cannot restore calculation: invalid state selection.');
    if(snapshot.chartOptions!=null&&(!object(snapshot.chartOptions)||(snapshot.chartOptions.layers!=null&&(!Array.isArray(snapshot.chartOptions.layers)||!snapshot.chartOptions.layers.every(layer=>typeof layer==='string')))))throw new Error('Cannot restore calculation: invalid chart layers.');
    const validateRecipe=recipe=>{
      if(!object(recipe)||!['SI','IP'].includes(recipe.units)||!object(recipe.initial)||!Array.isArray(recipe.steps)||recipe.steps.length<1||recipe.steps.length>11)throw new Error('Cannot restore calculation: invalid process.');
      for(const step of recipe.steps)if(!object(step)||!['sensible','cooling_coil','evaporative','humidification','wheel'].includes(step.kind)||(step.kind==='wheel'&&!object(step.exhaust)))throw new Error('Cannot restore calculation: invalid process step.');
    };
    if(snapshot.activeRecipe!=null){
      if(!object(snapshot.activeRecipe)||snapshot.activeRecipe.endpoint!=='/api/simulate')throw new Error('Cannot restore calculation: invalid process.');
      validateRecipe(snapshot.activeRecipe.inputs);
    }
    if(snapshot.processDraft!=null)validateRecipe(snapshot.processDraft);
    if(record)checkpoint(label);
    window.PsychroProcessControls?.prepareRestore?.(snapshot);
    invalidateResults();unit=snapshot.units;appMode=snapshot.mode;states=restored;
    conditionUnits=clone(snapshot.conditionUnits||{});resultUnits=clone(snapshot.resultUnits||{});
    selectedIndex=Math.max(0,Math.min(states.length-1,Number(snapshot.selectedIndex)||0));
    $('#preset').value=[...$('#preset').options].some(option=>option.value===snapshot.preset)?snapshot.preset:'custom';
    $('#pressure-mode').value=snapshot.atmosphereMode==='pressure'?'pressure':'elevation';
    const basis=$('#pressure-mode').value;
    setInput('#atmosphere-value',displayValue(snapshot.atmosphereValue??0,basis,conditionUnits[basis]));setInput('#mass-flow',displayValue(snapshot.massFlow??'','mass_flow',conditionUnits.mass_flow));setInput('#mixing-fraction',snapshot.mixingFraction??50);
    extras=clone(snapshot.extras||{});activeRecipe=appMode==='process'&&snapshot.preset!=='mixing'&&snapshot.activeRecipe&&['/api/simulate'].includes(snapshot.activeRecipe.endpoint)?clone(snapshot.activeRecipe):null;
    if(selectedLocation?.id!==snapshot.locationId){selectedLocation=null;locationRequestId++;$('#location-selection').hidden=true;$('#location-source').textContent='';}
    const layers=snapshot.chartOptions?.layers||['grid','rh','wetbulb'];
    $$('[data-chart-layer]').forEach(input=>input.checked=layers.includes(input.dataset.chartLayer));$('#chart-logo').checked=snapshot.chartOptions?.show_logo!==false;
    syncModeUI();updateLayers();emit('change',{snapshot:getSnapshot()});
    calculate(appMode==='process'&&$('#preset').value!=='custom'?$('#preset').value:null);
  }
  function updateState(index,patch,{label='Edit state'}={}) {
    if(!states[index]||($('#preset').value==='mixing'&&index===2)||(activeRecipe&&index>0))return;
    checkpoint(label);states[index]={...states[index],...patch};renderInputs();editedState(index);selectState(index);
  }
  function setPair(index,firstProperty,property) {
    if(!appAPI.isFresh()||!states[index]||!independentPair(firstProperty,property))return false;
    const state=lastResult.states[index];if(state?.[firstProperty]==null||state[property]==null)return false;
    updateState(index,{firstProperty,firstValue:state[firstProperty],property,value:state[property]},{label:'Change property pair'});return true;
  }
  function duplicateState(index) {
    if(!states[index]||states.length>=12||$('#preset').value==='mixing')return;
    checkpoint('Duplicate air state');activeRecipe=null;appMode='process';$('#preset').value='custom';
    states.splice(index+1,0,{...states[index],label:`${states[index].label} copy`.slice(0,64)});selectedIndex=index+1;syncModeUI();markStale();selectState(selectedIndex);
  }
  function removeState(index) {
    if(!states[index]||states.length<=1||$('#preset').value==='mixing')return;
    checkpoint('Delete air state');activeRecipe=null;states.splice(index,1);selectedIndex=Math.min(selectedIndex,states.length-1);renderInputs();markStale();selectState(selectedIndex);
  }
  async function execute(endpoint,payload,{label='Create process',record=true,airflow,preservePreset=false,reportErrors=true}={}) {
    if(!['/api/calculate','/api/simulate','/api/mix'].includes(endpoint))throw new Error('Unsupported calculation.');
    const wasFresh=appAPI.isFresh();
    const previousAirflow=extras.airflow===undefined?undefined:clone(extras.airflow);
    if(record)checkpoint(label);invalidateResults();const id=++requestId;
    if(airflow!==undefined)extras.airflow=clone(airflow);
    calculationController=new AbortController();const signal=calculationController.signal;status('Calculating','loading');showError('');
    try {
      if(endpoint!=='/api/mix'&&window.PsychroFlow?.prepareRequest)payload=await window.PsychroFlow.prepareRequest(payload,endpoint,signal);
      if(id!==requestId)return null;
      const result=await request(endpoint,payload,signal);if(id!==requestId)return null;
      unit=result.units.system;appMode=result.states.length>1?'process':'point';
      states=result.states.map((state,index)=>{
        const input=result.inputs.initial?(index===0?result.inputs.initial:null):result.inputs.states?.[index] || (index===0?result.inputs.stream_a:index===1?result.inputs.stream_b:null);
        const pair=properties.map(([name])=>name).filter(name=>input?.[name]!=null);
        if(pair.length===2){const first=pair.includes(states[index]?.firstProperty)?states[index].firstProperty:pair[0],second=pair.find(name=>name!==first);
          return {label:state.label,firstProperty:first,firstValue:input[first],property:second,value:input[second],firstUnit:states[index]?.firstProperty===first?states[index].firstUnit:undefined,secondUnit:states[index]?.property===second?states[index].secondUnit:undefined};}
        return {label:state.label,firstProperty:'dry_bulb',firstValue:state.dry_bulb,property:'humidity_ratio',value:state.humidity_ratio};
      });
      $('#preset').value=result.kind==='mixing'?'mixing':preservePreset?$('#preset').value:'custom';
      selectedIndex=result.states.length-1;setInput('#mass-flow',displayValue(result.dry_air_mass_flow??'','mass_flow',conditionUnits.mass_flow));
      if(payload.elevation!=null){$('#pressure-mode').value='elevation';setInput('#atmosphere-value',displayValue(payload.elevation,'elevation',conditionUnits.elevation));}else{$('#pressure-mode').value='pressure';setInput('#atmosphere-value',displayValue(result.pressure,'pressure',conditionUnits.pressure));}
      if(payload.fraction_a!=null)setInput('#mixing-fraction',payload.fraction_a*100);
      activeRecipe=endpoint==='/api/simulate'?{endpoint,inputs:clone(result.inputs)}:null;
      syncModeUI({preserveTab:activeTab==='equations'});renderResult(result);document.body.classList.remove('results-stale');status('Calculated','ready');
      emit('result',{result,snapshot:getSnapshot()});emit('change',{snapshot:getSnapshot()});return result;
    } catch(error){
      if(id!==requestId)return null;
      if(error.name!=='AbortError'){
        if(airflow!==undefined){if(previousAirflow===undefined)delete extras.airflow;else extras.airflow=previousAirflow;}
        if(wasFresh){document.body.classList.remove('results-stale');enableExports(lastResult);}
        if(reportErrors)showError(error);
        status(wasFresh?'Calculated':'Check inputs',wasFresh?'ready':'error');emit('change',{snapshot:getSnapshot()});
      }
      throw error;
    }
  }
  const appAPI={getSnapshot,getActiveTab:()=>activeTab,getResult:()=>lastResult,isFresh:()=>Boolean(lastResult)&&!document.body.classList.contains('results-stale'),getSelectedIndex:()=>selectedIndex,
    selectState,updateState,setPair,duplicateState,removeState,applySnapshot,execute,checkpoint,convertProperty,notify,
    invalidate(){invalidateResults();showError('');status('Updating','stale');emit('change',{snapshot:getSnapshot()});},
    refresh:()=>calculate(appMode==='process'&&$('#preset').value!=='custom'?$('#preset').value:null),
    setMassFlow(value){if(String(conditionValue('mass_flow','#mass-flow'))===String(value))return;setInput('#mass-flow',displayValue(value,'mass_flow',conditionUnits.mass_flow));markStale(true);},
    selectLocation:chooseLocation,getExtras:()=>clone(extras),setExtra(key,value){if(value===undefined)delete extras[key];else extras[key]=clone(value);emit('change',{snapshot:getSnapshot()});},
    on(name,callback){const handler=event=>callback(event.detail);document.addEventListener(`psychro:${name}`,handler);return()=>document.removeEventListener(`psychro:${name}`,handler);},
  };
  document.addEventListener('psychro:layout',()=>{
    const host=$('.chart-workspace').closest('[data-workspace-panel]');if(host){host.hidden=false;host.removeAttribute('role');host.removeAttribute('aria-labelledby');}
    $('#point-tab')?.setAttribute('aria-controls','workspace-input-pane');$('#process-tab')?.setAttribute('aria-controls','workspace-input-pane');$('#equations-tab')?.setAttribute('aria-controls','workspace-drawer');
    $('.chart-workspace').append($('#toast'));
    window.PsychroWorkspace.showTab(activeTab);
    if(activeTab==='equations')window.PsychroCalculators?.openLibrary?.({focus:false}).catch(error=>notify(error.message));
  });
  document.addEventListener('psychro:drawer',event=>{
    if(!event.detail.open&&activeTab==='equations'){
      syncTabUI(appMode);
    }
  });
  $('#process-form').addEventListener('focusin',event=>{if(event.target.matches('input'))checkpoint('Edit inputs');});
  setInput('#mass-flow',inputUnits.convert(1,'mass_flow','kg/s',inputUnits.nativeUnit('mass_flow',unit)));
  renderInputs();atmosphereUnits();syncPresetTabs();
  window.PsychroApp=appAPI;emit('ready',{api:appAPI});
  if(requestId===0)calculate();
})();
