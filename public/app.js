(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const colors = ['#4a3aff','#0891b2','#8b5cf6','#d97706','#059669','#db2777','#2563eb','#dc2626','#7c3aed','#0d9488','#64748b','#c026d3'];
  const properties = [['relative_humidity','Relative humidity'],['wet_bulb','Wet bulb'],['dew_point','Dew point'],['humidity_ratio','Humidity ratio'],['enthalpy','Enthalpy']];
  let unit = 'SI';
  let states = [{label:'Outdoor air',dry_bulb:35,property:'relative_humidity',value:50},{label:'Coil leaving',dry_bulb:13,property:'relative_humidity',value:95},{label:'Supply air',dry_bulb:22,property:'humidity_ratio',value:0.0088}];
  let lastResult = null, chart = null, requestId = 0, searchId = 0, selectedLocation = null, searchTimer = null, toastTimer = null, currentView = '2d';
  const format = (value, digits = 2) => Number(value).toLocaleString('en-US',{maximumFractionDigits:digits,minimumFractionDigits:digits});
  const compact = value => Number(value).toLocaleString('en-US',{maximumFractionDigits:Math.abs(value)>=1000 ? 0 : Math.abs(value)>=100 ? 1 : 2});
  const temp = value => unit === 'IP' ? value * 9 / 5 + 32 : value;
  const propertyUnit = prop => ({relative_humidity:'%',wet_bulb:unit==='SI'?'°C':'°F',dew_point:unit==='SI'?'°C':'°F',humidity_ratio:unit==='SI'?'kg/kg':'lb/lb',enthalpy:unit==='SI'?'kJ/kg':'Btu/lb'})[prop];
  const roundInput = (value, prop) => Number(Number(value).toFixed(prop === 'humidity_ratio' ? 9 : 6));
  function notify(message) { clearTimeout(toastTimer); $('#toast').textContent = message; $('#toast').hidden = false; toastTimer = setTimeout(()=>$('#toast').hidden=true,4000); }
  function status(text, state = 'ready') { $('#calculation-status').dataset.state=state; $('#calculation-status').innerHTML=`<span class="status-dot"></span>${escape(text)}`; }
  function showError(message) { $('#form-error').textContent=message; $('#form-error').hidden=!message; }
  function markStale() { requestId++; document.body.classList.remove('loading'); $('#calculate-button').disabled=false; $('#calculate-button span').textContent='Calculate process'; $('#chart-view').classList.remove('loading'); status('Inputs changed','stale'); showError(''); $('#preset').value='custom'; $('#mixing-controls').hidden=true; $('#mixing-fraction').disabled=true; }
  function renderInputs() {
    $('#state-inputs').innerHTML = states.map((state,index)=>`<div class="state-card" data-card-index="${index}"><div class="state-card-head"><span class="state-number" style="color:${colors[index]}">${String(index+1).padStart(2,'0')}</span><input class="state-name" value="${escape(state.label)}" aria-label="State ${index+1} name" data-state="${index}" data-field="label" maxlength="64" required>${states.length>1?`<button type="button" class="remove-state" data-remove="${index}" aria-label="Remove ${escape(state.label)}"><svg class="icon"><use href="#i-close"/></svg></button>`:''}</div><div class="state-fields"><div class="field"><label class="field-label" for="dry-${index}">Dry-bulb temperature</label><div class="input-with-unit"><input id="dry-${index}" type="number" value="${state.dry_bulb}" step="any" required data-state="${index}" data-field="dry_bulb"><span>${unit==='SI'?'°C':'°F'}</span></div></div><div class="field"><label for="prop-${index}" class="sr-only">Moisture property for ${escape(state.label)}</label><select id="prop-${index}" class="state-property-select" data-state="${index}" data-field="property">${properties.map(([value,label])=>`<option value="${value}" ${state.property===value?'selected':''}>${label}</option>`).join('')}</select><div class="input-with-unit"><input id="moisture-${index}" type="number" aria-label="${escape(properties.find(p=>p[0]===state.property)[1])} for ${escape(state.label)}" value="${state.value}" step="any" ${state.property==='relative_humidity'?'min="0" max="100"':state.property==='humidity_ratio'?'min="0" max="0.5"':''} required data-property="${state.property}" data-state="${index}" data-field="value"><span>${propertyUnit(state.property)}</span></div></div></div></div>`).join('');
    $('#state-count').textContent=`${states.length} / 12`; $('#add-state').disabled=states.length>=12;
  }
  function atmosphereUnits() {
    const mode=$('#pressure-mode').value;
    $('#atmosphere-label').textContent=mode==='pressure'?'Pressure':'Elevation';
    $('#atmosphere-unit').textContent=mode==='pressure'?(unit==='SI'?'kPa':'psi'):(unit==='SI'?'m':'ft');
    $('#flow-unit').textContent=unit==='SI'?'kg/s':'lb/min';
  }
  function commonRequest() {
    const body={units:unit,title:$('#preset').value==='custom'?'Air treatment process':$('#preset').selectedOptions[0].textContent};
    body[$('#pressure-mode').value]=Number($('#atmosphere-value').value);
    if ($('#mass-flow').value.trim()) body.dry_air_mass_flow=Number($('#mass-flow').value);
    return body;
  }
  function stateRequest(state) { return {label:state.label,dry_bulb:Number(state.dry_bulb),[state.property]:Number(state.value)}; }
  async function request(endpoint, body) {
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    let data;
    try { data=await response.json(); } catch { throw new Error('The calculation service returned an unexpected response. Please try again.'); }
    if (!response.ok) {
      const detail=data.detail || data.error || 'Calculation could not be completed.';
      throw new Error(Array.isArray(detail)?detail.map(e=>e.msg || String(e)).join(' '):typeof detail==='object'?JSON.stringify(detail):detail);
    }
    return data;
  }
  async function calculate(preset = null) {
    if (!preset && !$('#process-form').reportValidity()) return;
    if (preset && (!$('#atmosphere-value').reportValidity() || !$('#mass-flow').reportValidity() || (preset==='mixing' && !$('#mixing-fraction').reportValidity()))) return;
    const id=++requestId;
    document.body.classList.add('loading'); $('#calculate-button').disabled=true; $('#calculate-button span').textContent='Calculating…'; $('#chart-view').classList.add('loading'); status('Calculating','loading');showError('');
    try {
      let endpoint='/api/calculate',body={...commonRequest(),states:states.map(stateRequest)};
      if (preset) {
        const presetResponse=await fetch(`/api/presets/${encodeURIComponent(preset)}?units=${unit}`);
        if(!presetResponse.ok) throw new Error('This preset could not be loaded. Please try again.');
        const definition=await presetResponse.json();
        endpoint=definition.mode==='mixing'?'/api/mix':'/api/simulate';
        body={...definition.request,...commonRequest()};
        // Pressure and elevation are alternative atmospheric bases.
        if($('#pressure-mode').value==='elevation')delete body.pressure;else delete body.elevation;
        if(!$('#mass-flow').value.trim())delete body.dry_air_mass_flow;
        if(definition.mode==='mixing')body.fraction_a=Number($('#mixing-fraction').value)/100;
        if(id!==requestId)return;
      }
      const result=await request(endpoint,body);
      if (id!==requestId) return;
      if (preset) {
        const initial=body.initial || {};
        const firstProp=properties.find(([name])=>initial[name]!=null)?.[0] || 'relative_humidity';
        states=result.states.map((state,index)=>({label:state.label,dry_bulb:roundInput(state.dry_bulb),property:index===0&&body.initial?firstProp:'humidity_ratio',value:index===0&&body.initial?initial[firstProp]:state.humidity_ratio}));
        renderInputs();
      }
      renderResult(result);status('Calculated','ready');
    } catch(error) {
      if(id!==requestId)return;
      showError(error.message);status('Check inputs','error');
      if(!lastResult)$('#chart-view').innerHTML='<div class="chart-empty"><span>Enter valid air states to draw your chart.</span></div>';
    } finally {
      if(id===requestId){document.body.classList.remove('loading');$('#calculate-button').disabled=false;$('#calculate-button span').textContent='Calculate process';$('#chart-view').classList.remove('loading');}
    }
  }
  function setMetric(selector,value,unitLabel) { $(selector).innerHTML=value==null?'<span class="no-flow">Set flow</span>':`${compact(value)}<small>${escape(unitLabel)}</small>`; }
  function renderResult(result) {
    lastResult=result;
    $('#mixing-controls').hidden=result.kind!=='mixing'; $('#mixing-fraction').disabled=result.kind!=='mixing';
    ['Total heat transfer','Sensible heat','Latent heat','Moisture removed'].forEach((label,index)=>$$('.metric-label')[index].textContent=label);
    $$('.metric-note')[1].textContent='Temperature change';$$('.metric-note')[2].textContent='Moisture change';
    chart?.destroy();chart=window.initChart($('#chart-view'),result);chart.setView(currentView);
    $$('[data-chart-layer]').forEach(input=>chart.setLayer(input.dataset.chartLayer,input.checked));
    const units=result.units || {}, segments=result.segments || [];
    const hasFlow=result.dry_air_mass_flow!=null;
    const sum=field=>segments.reduce((total,segment)=>total+(segment[field]||0),0);
    setMetric('#metric-total',hasFlow?sum('total_load'):null,units.load);
    setMetric('#metric-sensible',hasFlow?sum('sensible_load'):null,units.load);
    setMetric('#metric-latent',hasFlow?sum('latent_load'):null,units.load);
    const netWaterRemoved=sum('condensate_rate')-sum('water_added_rate');
    setMetric('#metric-water',hasFlow?netWaterRemoved:null,units.water_rate);
    $('#metric-total-note').textContent=hasFlow?(sum('total_load')<0?'Net cooling across process':'Net heating across process'):'Add a mass flow for loads';
    $('#metric-water-note').textContent=hasFlow&&netWaterRemoved<0?'Negative means moisture added':'Net across the process';
    $('#pressure-caption').textContent=`${format(result.pressure,3)} ${units.pressure}`;
    $('#chart-legend').innerHTML=result.states.map((state,index)=>`<span class="legend-item"><span class="legend-dot" style="background:${colors[index]}"></span>${escape(state.label)}</span>`).join('');
    $$('[data-unit-label]').forEach(el=>{const key=el.dataset.unitLabel;el.textContent=key==='display_humidity'?(unit==='SI'?'g/kg dry air':'gr/lb dry air'):key==='enthalpy'?(unit==='SI'?'kJ/kg':'Btu/lb'):units[key] || '';});
    $('#state-table tbody').innerHTML=result.states.map((state,index)=>`<tr tabindex="0" data-result-state="${index}" aria-label="Select ${escape(state.label)}"><td><span class="table-state"><span class="legend-dot" style="background:${colors[index]}"></span>${escape(state.label)}</span></td><td>${format(state.dry_bulb,1)}</td><td>${format(state.wet_bulb,1)}</td><td>${format(state.relative_humidity,1)}</td><td>${format(state.humidity_ratio*(unit==='SI'?1000:7000),2)}</td><td>${format(state.enthalpy,2)}</td></tr>`).join('');
    $('#process-steps').hidden=segments.length<1 || !hasFlow;
    $('#process-steps').innerHTML=segments.map((segment,index)=>`<div class="process-step"><span><strong>${escape(result.states[index]?.label || segment.from)}</strong> → <strong>${escape(result.states[index+1]?.label || segment.to)}</strong></span><span>${compact(segment.total_load || 0)} ${escape(units.load)}</span></div>`).join('');
    $('#download-svg').disabled=false;$('#download-json').disabled=false;
    $$('.export-action').forEach(button=>button.disabled=false);
    $('#table-note').textContent='Properties per unit of dry air. Heat added is positive; heat removed is negative.';
    if(result.kind==='mixing') {
      const mixed=result.states[2], fractions=result.mixing;
      ['Stream A fraction','Stream B fraction','Mixed dry bulb','Mixed relative humidity'].forEach((label,index)=>$$('.metric-label')[index].textContent=label);
      setMetric('#metric-total',fractions.fraction_a*100,'%');setMetric('#metric-sensible',fractions.fraction_b*100,'%');setMetric('#metric-latent',mixed.dry_bulb,units.temperature);setMetric('#metric-water',mixed.relative_humidity,'%');
      ['Of dry-air mass','Of dry-air mass','Adiabatic mixing','Calculated mixed state'].forEach((note,index)=>$$('.metric-note')[index].textContent=note);
      $('#mixing-fraction').value=fractions.fraction_a*100;
      $('#process-steps').hidden=false;
      $('#process-steps').innerHTML=`<div class="process-step"><span><strong>${escape(result.states[0].label)}</strong> + <strong>${escape(result.states[1].label)}</strong> → <strong>Mixed air</strong></span><span>${compact(fractions.fraction_a*100)} / ${compact(fractions.fraction_b*100)}%</span></div>`;
      $('#table-note').textContent='Adiabatic mixing. Fractions are based on dry-air mass; water vapor and enthalpy are conserved.';
    }
  }
  function selectState(index) {
    chart?.selectState(index);
    $$('[data-card-index]').forEach(card=>card.classList.toggle('is-selected',Number(card.dataset.cardIndex)===index));
    $$('[data-result-state]').forEach(row=>row.classList.toggle('is-selected',Number(row.dataset.resultState)===index));
  }
  function download(contents,type,extension) {
    const blob=new Blob([contents],{type});const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download=`BuildVision-Psychrometrics-${lastResult?.calculation_id?.slice(0,8) || 'Process'}.${extension}`;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function exportedUrl(kind) {
    const svg=lastResult?.chart_url;
    if(!svg)return null;
    const base=svg.replace(/\.svg(?:\?.*)?$/,'');
    return ({png:lastResult.chart_png_hires_url || `${base}.png?scale=3`,pdf:lastResult.report_url || `${base}.pdf`,pptx:lastResult.slides_url || `${base}.pptx`,share:lastResult.interactive_chart_url || base})[kind];
  }
  async function copy(text,success) { try {await navigator.clipboard.writeText(text);notify(success);}catch {notify('Clipboard unavailable. Select and copy the displayed endpoint.');} }
  async function searchLocations(query='') {
    const id=++searchId;$('#location-results').innerHTML='<div class="location-empty">Loading locations…</div>';
    try {const response=await fetch(`/api/locations?q=${encodeURIComponent(query)}&limit=50`);if(!response.ok)throw new Error('Unable to search locations.');const data=await response.json();if(id!==searchId)return;const locations=Array.isArray(data)?data:data.locations || [];
      $('#location-results').innerHTML=locations.length?locations.map(location=>`<button class="location-result" type="button" role="listitem" data-location="${escape(location.id)}"><strong>${escape(location.name)}</strong><span>${escape([location.region,location.country].filter(Boolean).join(', '))} · ${format(location.elevation_m,0)} m</span></button>`).join(''):'<div class="location-empty">No matching stations. Try another city or country.</div>';
    }catch(error){if(id===searchId)$('#location-results').innerHTML=`<div class="location-empty">${escape(error.message)}</div>`;}
  }
  async function chooseLocation(id) {
    try {const response=await fetch(`/api/locations/${encodeURIComponent(id)}`);if(!response.ok)throw new Error('Unable to load this station.');selectedLocation=await response.json();
      $('#design-condition').innerHTML=selectedLocation.conditions.map(condition=>`<option value="${escape(condition.id)}">${escape(condition.name)}</option>`).join('');
      const preferred=selectedLocation.conditions.find(c=>c.id==='cooling-0.4');if(preferred)$('#design-condition').value=preferred.id;
      $('#location-selection').hidden=false;$$('[data-location]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.location===id)));renderSource();
    }catch(error){notify(error.message);}
  }
  function renderSource() {
    if(!selectedLocation)return;
    const source=selectedLocation.source,condition=selectedLocation.conditions.find(c=>c.id===$('#design-condition').value);
    const sourceUrl=/^https:\/\//.test(source.url)?source.url:null;
    $('#location-source').innerHTML=`<strong>${escape(selectedLocation.name)}</strong><br>${escape(source.dataset)}${source.period?` · ${escape(source.period)}`:''}<br>${format(temp(condition.dry_bulb_c),1)} ${unit==='SI'?'°C':'°F'} DB${condition.wet_bulb_c!=null?` / ${format(temp(condition.wet_bulb_c),1)} ${unit==='SI'?'°C':'°F'} WB`:' · moisture not specified'}${sourceUrl?`<br><a href="${escape(sourceUrl)}" target="_blank" rel="noopener">Original design-day source</a>`:''}`;
  }
  function applyLocation() {
    if(!selectedLocation)return;
    const condition=selectedLocation.conditions.find(c=>c.id===$('#design-condition').value);
    states[0]={...states[0],label:selectedLocation.name,dry_bulb:roundInput(temp(condition.dry_bulb_c))};
    if(condition.wet_bulb_c!=null){states[0].property='wet_bulb';states[0].value=roundInput(temp(condition.wet_bulb_c));}
    $('#pressure-mode').value='elevation';$('#atmosphere-value').value=roundInput(selectedLocation.elevation_m*(unit==='SI'?1:1/0.3048));atmosphereUnits();renderInputs();markStale();
    if(condition.wet_bulb_c==null){showError('This heating design condition has no moisture value. Enter your outdoor moisture assumption before calculating.');notify('Heating temperature applied. Review the outdoor moisture property.');}
    else{notify(`${selectedLocation.name} design condition applied.`);calculate();}
  }
  function switchUnits(next) {
    if(next===unit)return;
    const toIP=next==='IP',convertT=v=>toIP?Number(v)*9/5+32:(Number(v)-32)*5/9;
    states=states.map(state=>({...state,dry_bulb:roundInput(convertT(state.dry_bulb)),value:roundInput(['wet_bulb','dew_point'].includes(state.property)?convertT(state.value):state.property==='enthalpy'?Number(state.value)*(toIP?1000/2326:2326/1000):state.value,state.property)}));
    const mode=$('#pressure-mode').value,atmosphere=Number($('#atmosphere-value').value);
    $('#atmosphere-value').value=roundInput(atmosphere*(mode==='elevation'?(toIP?1/0.3048:0.3048):(toIP?1000/6894.757293168:6894.757293168/1000)));
    if($('#mass-flow').value)$('#mass-flow').value=roundInput(Number($('#mass-flow').value)*(toIP?132.27735731092654:1/132.27735731092654));
    unit=next;$$('[data-unit]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.unit===unit)));atmosphereUnits();renderInputs();renderSource();calculate($('#preset').value==='custom'?null:$('#preset').value);
  }
  function setPanel(id) {
    $$('[data-panel]').forEach(button=>{const active=button.dataset.panel===id;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
    $$('.integration-panel').forEach(panel=>panel.hidden=panel.id!==id);
  }
  $('#process-form').addEventListener('submit',event=>{event.preventDefault();calculate($('#preset').value==='custom'?null:$('#preset').value);});
  $('#state-inputs').addEventListener('input',event=>{const field=event.target.dataset.field,index=Number(event.target.dataset.state);if(!field || field==='property')return;states[index][field]=event.target.value;markStale();});
  $('#state-inputs').addEventListener('change',event=>{if(event.target.dataset.field!=='property')return;const index=Number(event.target.dataset.state),property=event.target.value;states[index].property=property;states[index].value=lastResult?.states[index]?.[property] ?? ({relative_humidity:50,wet_bulb:temp(15),dew_point:temp(10),humidity_ratio:0.008,enthalpy:unit==='SI'?40:17.2})[property];renderInputs();markStale();});
  $('#state-inputs').addEventListener('click',event=>{const remove=event.target.closest('[data-remove]');if(remove){states.splice(Number(remove.dataset.remove),1);renderInputs();markStale();return;}const card=event.target.closest('[data-card-index]');if(card)selectState(Number(card.dataset.cardIndex));});
  $('#add-state').addEventListener('click',()=>{if(states.length>=12)return;const previous=lastResult?.states[states.length-1];states.push({label:`Air state ${states.length+1}`,dry_bulb:temp(24),property:'humidity_ratio',value:previous?.humidity_ratio || 0.008});renderInputs();markStale();});
  $('#preset').addEventListener('change',event=>{$('#mixing-controls').hidden=event.target.value!=='mixing';$('#mixing-fraction').disabled=event.target.value!=='mixing';if(event.target.value!=='custom')calculate(event.target.value);});
  $('#mixing-fraction').addEventListener('change',()=>{if($('#preset').value==='mixing')calculate('mixing');});
  $('#reset-button').addEventListener('click',()=>{$('#preset').value='cooling';$('#pressure-mode').value='elevation';$('#atmosphere-value').value='0';$('#mass-flow').value=unit==='SI'?'1':'132.277357';atmosphereUnits();calculate('cooling');});
  $$('[data-unit]').forEach(button=>button.addEventListener('click',()=>switchUnits(button.dataset.unit)));
  $('#pressure-mode').addEventListener('change',()=>{$('#atmosphere-value').value=$('#pressure-mode').value==='elevation'?'0':unit==='SI'?'101.325':'14.695949';atmosphereUnits();markStale();});
  ['#atmosphere-value','#mass-flow'].forEach(selector=>$(selector).addEventListener('input',markStale));
  $('#download-svg').addEventListener('click',()=>{if(lastResult)download(lastResult.chart_svg,'image/svg+xml;charset=utf-8','svg');});
  $('#download-json').addEventListener('click',()=>{if(lastResult){const {chart_svg,...data}=lastResult;download(JSON.stringify(data,null,2),'application/json','json');}});
  $$('.export-action').forEach(button=>button.addEventListener('click',()=>{if(!lastResult)return;const kind=button.dataset.export;const url=exportedUrl(kind);if(kind==='share')copy(url,'Interactive chart link copied.');else if(url)window.open(url,'_blank','noopener');$('.export-menu')?.removeAttribute('open');}));
  $('#chart-view').addEventListener('chart-state-select',event=>selectState(event.detail.index));
  $('#state-table').addEventListener('click',event=>{const row=event.target.closest('[data-result-state]');if(row)selectState(Number(row.dataset.resultState));});
  $('#state-table').addEventListener('keydown',event=>{if(event.key==='Enter' || event.key===' '){const row=event.target.closest('[data-result-state]');if(row){event.preventDefault();selectState(Number(row.dataset.resultState));}}});
  $$('[data-chart-view]').forEach(button=>button.addEventListener('click',()=>{currentView=button.dataset.chartView;$$('[data-chart-view]').forEach(other=>other.setAttribute('aria-pressed',String(other===button)));chart?.setView(currentView);$('.chart-layers').style.visibility=currentView==='2d'?'visible':'hidden';$('#chart-reset').style.visibility='visible';}));
  $$('[data-chart-layer]').forEach(input=>input.addEventListener('change',()=>chart?.setLayer(input.dataset.chartLayer,input.checked)));
  $('#chart-reset').addEventListener('click',()=>chart?.reset());
  $('#location-details').addEventListener('toggle',()=>{if($('#location-details').open && !$('#location-results').children.length)searchLocations();});
  $('#location-search').addEventListener('input',event=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>searchLocations(event.target.value),200);});
  $('#location-results').addEventListener('click',event=>{const button=event.target.closest('[data-location]');if(button)chooseLocation(button.dataset.location);});
  $('#design-condition').addEventListener('change',renderSource);$('#apply-location').addEventListener('click',applyLocation);
  const endpoint='https://buildvisionpsychrometrics.com/mcp';
  $('#hero-mcp-url').textContent=endpoint;$('#hero-copy-endpoint').addEventListener('click',()=>copy(endpoint,'MCP endpoint copied.'));
  import('/brand-three.js').then(module=>module.mountBrandLogo($('#brand-three-logo'))).catch(error=>console.info('Using static BuildVision logo:',error));
  const config={mcpServers:{'buildvision-psychrometrics':{url:endpoint}}};
  $('#mcp-url').textContent=endpoint;$('#mcp-config').innerHTML=escape(JSON.stringify(config,null,2)).replace(/(&quot;[^\n]*?&quot;)(\s*:)/g,'<span class="code-key">$1</span>$2');
  $('#copy-endpoint').addEventListener('click',()=>copy(endpoint,'MCP endpoint copied.'));$('#copy-config').addEventListener('click',()=>copy(JSON.stringify(config,null,2),'MCP configuration copied.'));
  $$('[data-panel]').forEach(button=>button.addEventListener('click',()=>setPanel(button.dataset.panel)));
  $('.integration-tabs').addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const tabs=$$('[data-panel]'),current=tabs.indexOf(document.activeElement),index=event.key==='Home'?0:event.key==='End'?tabs.length-1:(current+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;setPanel(tabs[index].dataset.panel);tabs[index].focus();});
  $$('a[href="#connect"]').forEach(anchor=>anchor.addEventListener('click',()=>setPanel('connect')));
  if(location.hash==='#method' || location.hash==='#sources')setPanel(location.hash.slice(1));
  renderInputs();atmosphereUnits();calculate('cooling');
})();
