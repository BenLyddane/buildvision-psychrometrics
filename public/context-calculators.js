/* Bring equation tools to the states currently being inspected. */
(() => {
  'use strict';
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number=value=>Number(value).toLocaleString('en-US',{maximumFractionDigits:2});
  let initialized=false;
  function setup(){
    if(initialized || !window.PsychroApp || !document.getElementById('workspace-drawer'))return;
    initialized=true;
    const api=window.PsychroApp,panel=document.querySelector('.chart-workspace');
    const drawer=document.getElementById('workspace-drawer'),mount=document.getElementById('workspace-context-actions');
    const explorerPanel=document.querySelector('.equations-panel');
    let fromIndex=0,toIndex=1,lastFocus=null,opening=false,contextSignature=null,contextOptions=null,openRequest=0;
    const header=document.createElement('header');header.className='context-drawer-header';
    header.innerHTML='<div><h3 id="context-drawer-title">Calculators</h3><p id="context-drawer-note" role="status"></p></div><div class="context-drawer-tools"><button type="button" data-context-library>All Equations</button><button type="button" data-context-reference aria-pressed="false">Reference</button><button type="button" data-context-close aria-label="Close calculators">Close</button></div>';
    const content=document.createElement('div');content.className='context-drawer-content';
    const comparison=document.createElement('section');comparison.className='context-comparison';comparison.hidden=true;
    drawer.append(header,content);if(explorerPanel)content.append(explorerPanel);content.append(comparison);
    drawer.setAttribute('role','region');drawer.setAttribute('aria-labelledby','context-drawer-title');
    const bar=document.createElement('div');bar.className='context-action-bar';
    bar.innerHTML='<div class="context-state-pair"><label>From<select id="context-state-from" aria-label="Calculator entering air state"></select></label><label>To<select id="context-state-to" aria-label="Calculator leaving air state"></select></label></div><div class="context-action-buttons"><button type="button" data-context-action="load">Heat Load</button><button type="button" data-context-action="mix">Mix Air</button><button type="button" data-context-action="compare">Compare</button></div><span class="context-action-note" role="status"></span>';
    const toolsMenu=document.createElement('details');toolsMenu.className='context-tools-menu';
    const toolsSummary=document.createElement('summary');toolsSummary.textContent='State Tools';
    toolsMenu.append(toolsSummary,bar);mount?.append(toolsMenu);
    const fromSelect=bar.querySelector('#context-state-from'),toSelect=bar.querySelector('#context-state-to');
    const note=header.querySelector('#context-drawer-note'),title=header.querySelector('#context-drawer-title');
    const explorer=()=>window.PsychroEducation?.calculators;
    const entries=()=>explorer()?.getEntries()||[];
    function resultSignature(){const result=api.getResult();return result?`${result.calculation_id||JSON.stringify(result.inputs)}:${fromIndex}:${toIndex}`:null;}
    function selectedStates(){const result=api.getResult();return{result,first:result?.states[fromIndex],second:result?.states[toIndex]};}
    function pairIsReady(){const {first,second}=selectedStates();return api.isFresh()&&Boolean(first&&second)&&fromIndex!==toIndex;}
    function rebuildStates(){
      const result=api.getResult(),states=result?.states||[];
      fromIndex=Math.max(0,Math.min(fromIndex,states.length-1));
      toIndex=Math.max(0,Math.min(toIndex,states.length-1));
      if(toIndex===fromIndex&&states.length>1)toIndex=fromIndex===0?1:0;
      const options=states.map((state,index)=>`<option value="${index}">${escape(state.label)}</option>`).join('');
      fromSelect.innerHTML=options;toSelect.innerHTML=options;
      fromSelect.value=String(fromIndex);toSelect.value=String(toIndex);
      updateAvailability();
    }
    function updateAvailability(){
      const ready=pairIsReady(),fresh=api.isFresh(),hasStates=(api.getResult()?.states?.length||0)>1;
      toolsMenu.hidden=api.getActiveTab()!=='process';
      if(toolsMenu.hidden)toolsMenu.open=false;
      bar.classList.toggle('context-single-state',!hasStates);
      bar.querySelectorAll('[data-context-action]').forEach(button=>{button.disabled=!ready;});
      fromSelect.disabled=toSelect.disabled=!fresh||!hasStates;
      bar.querySelector('.context-action-note').textContent=!fresh?'Update valid inputs to use these states.':!hasStates?'Add a second state to compare, mix, or calculate loads.':'';
      if(!drawer.hidden && contextSignature && (!fresh || contextSignature!==resultSignature())){
        note.textContent='Workspace changed. These calculator inputs are a snapshot. Use Current States to refresh them.';
        header.querySelector('[data-context-refresh]').hidden=!fresh;
      }
    }
    const refresh=document.createElement('button');refresh.type='button';refresh.dataset.contextRefresh='';refresh.textContent='Use Current States';refresh.hidden=true;header.querySelector('.context-drawer-tools').prepend(refresh);
    function reveal(){
      if(drawer.hidden)lastFocus=document.activeElement;
      drawer.hidden=false;panel.classList.add('has-calculator-drawer');
      document.dispatchEvent(new CustomEvent('psychro:drawer',{detail:{open:true}}));
    }
    function close({restoreFocus=true}={}){
      openRequest++;
      drawer.hidden=true;panel.classList.remove('has-calculator-drawer');
      document.dispatchEvent(new CustomEvent('psychro:drawer',{detail:{open:false}}));
      if(restoreFocus&&lastFocus?.isConnected){
        const target=lastFocus.closest?.('details:not([open])')?.querySelector('summary')||lastFocus;
        target.focus?.({preventScroll:true});
      }
    }
    function setReference(active,{scroll=false}={}){
      const reference=content.querySelector('.equation-reference-detail');
      drawer.classList.toggle('show-calculator-reference',active);
      header.querySelector('[data-context-reference]').setAttribute('aria-pressed',String(active));
      if(reference){reference.open=active;if(active&&scroll)reference.scrollIntoView({block:'nearest'});}
    }
    function showLibrary({focus=true}={}){
      comparison.hidden=true;if(explorerPanel)explorerPanel.hidden=false;
      drawer.classList.remove('context-calculator-focused');setReference(false);
      title.textContent=api.getActiveTab()==='equations'?'Equations':'Calculators';note.textContent='Choose a calculator or search by what you need to solve.';
      contextSignature=null;contextOptions=null;refresh.hidden=true;reveal();
      if(focus)explorer()?.focusSearch();
    }
    // Supply values with their actual display units. The equation catalog owns
    // all subsequent conversion, including absolute vs differential temperature.
    function currentInputs(id){
      const calculator=entries().find(entry=>entry.id===id);
      if(!calculator)throw new Error('That calculator is unavailable.');
      if(!api.isFresh())throw new Error('Complete the air-state inputs before using them in a calculator.');
      const {result,first,second}=selectedStates();
      if(!first)throw new Error('Select an air state first.');
      const ip=result.units.system==='IP',temperatureUnit=ip?'°F':'°C',pressureUnit=ip?'psi':'kPa',massUnit=ip?'lb/min':'kg/s',enthalpyUnit=ip?'Btu/lb dry air':'kJ/kg dry air';
      const pair=fromIndex!==toIndex?second:null;
      let mass=result.state_dry_air_mass_flows?.[fromIndex]??result.dry_air_mass_flow;
      if(mass!=null && result.kind==='mixing' && fromIndex<2 && result.mixing){mass*=fromIndex===0?result.mixing.fraction_a:result.mixing.fraction_b;}
      const volume=mass!=null?mass*first.specific_volume:null;
      const pairs={dry_bulb:[first.dry_bulb,temperatureUnit],temperature_c:[first.dry_bulb,temperatureUnit],wet_bulb:[first.wet_bulb,temperatureUnit],relative_humidity:[first.relative_humidity,'%'],humidity_ratio:[first.humidity_ratio,ip?'lb/lb dry air':'kg/kg dry air'],enthalpy:[first.enthalpy,enthalpyUnit],pressure:[result.pressure,pressureUnit],pressure_kpa:[result.pressure,pressureUnit],entering_temperature:[first.dry_bulb,temperatureUnit],entering_rh:[first.relative_humidity,'%'],entering_humidity_ratio:[first.humidity_ratio,ip?'lb/lb dry air':'kg/kg dry air']};
      if(pair)Object.assign(pairs,{target_temperature:[pair.dry_bulb,temperatureUnit],leaving_temperature:[pair.dry_bulb,temperatureUnit],leaving_rh:[pair.relative_humidity,'%'],leaving_humidity_ratio:[pair.humidity_ratio,ip?'lb/lb dry air':'kg/kg dry air'],delta_temperature:[pair.dry_bulb-first.dry_bulb,temperatureUnit],delta_enthalpy:[pair.enthalpy-first.enthalpy,enthalpyUnit],delta_grains:[(pair.humidity_ratio-first.humidity_ratio)*7000,'grains/lb dry air']});
      if(mass!=null){pairs.dry_air_mass_flow=[mass,massUnit];pairs.mass_flow=[mass,massUnit];pairs.volume_flow=[volume,ip?'CFM':'m³/s'];pairs.cfm=[volume,ip?'CFM':'m³/s'];pairs.supply_airflow=[volume,ip?'CFM':'m³/s'];}
      const selectedStep=toIndex===fromIndex+1?result.inputs?.steps?.[fromIndex]:null;
      if(id==='direct-evaporative-cooling'&&selectedStep?.kind==='evaporative')pairs.efficiency=[selectedStep.efficiency,'fraction'];
      if(id==='isothermal-humidification'&&selectedStep?.kind==='humidification')pairs.humidity_increase=[selectedStep.delta_humidity_ratio,ip?'lb/lb dry air':'kg/kg dry air'];
      let inputFields=calculator.inputs;
      if (['dry-wheel','enthalpy-wheel'].includes(id)) {
        const prior = result.segments?.find(segment => segment.from === fromIndex && segment.wheel)?.wheel;
        pairs.purge_fraction=[prior?.purge_fraction??0,'fraction'];
        if (prior) {
          pairs.leaving_temperature=[prior.exhaust_inlet.dry_bulb,temperatureUnit];pairs.leaving_rh=[prior.exhaust_inlet.relative_humidity,'%'];
          if (prior.exhaust_dry_air_mass_flow != null) pairs.exhaust_airflow=[prior.exhaust_dry_air_mass_flow*prior.exhaust_inlet.specific_volume,ip?'CFM':'m³/s'];
          pairs.sensible_effectiveness=[prior.sensible_effectiveness,'fraction'];pairs.latent_effectiveness=[prior.latent_effectiveness,'fraction'];
          const totalField=calculator.optional_inputs?.find(field=>field.key==='total_effectiveness');
          if(id==='enthalpy-wheel'&&prior.effectiveness_mode==='total'&&totalField){
            pairs.total_effectiveness=[prior.total_effectiveness,'fraction'];
            inputFields=inputFields.filter(field=>field.key!=='latent_effectiveness').map(field=>field.key==='sensible_effectiveness'?totalField:field);
          }
          const volumeField=calculator.optional_inputs?.find(field=>field.key==='purge_volume_flow');
          if(result.inputs?.steps?.[fromIndex]?.purge_volume_flow!=null&&volumeField){
            pairs.purge_volume_flow=[prior.purge_volume_flow,ip?'CFM':'m³/s'];
            inputFields=inputFields.map(field=>field.key==='purge_fraction'?volumeField:field);
          }
        } else if (pair && mass != null) {
          let exhaustMass = result.state_dry_air_mass_flows?.[toIndex]??result.dry_air_mass_flow;
          if (result.kind==='mixing' && toIndex<2 && result.mixing) exhaustMass*=toIndex===0?result.mixing.fraction_a:result.mixing.fraction_b;
          pairs.exhaust_airflow=[exhaustMass*pair.specific_volume,ip?'CFM':'m³/s'];
        }
      }
      const snapshot=api.getSnapshot();
      if(snapshot.atmosphereMode==='elevation'&&String(snapshot.atmosphereValue).trim()!==''){pairs.elevation=[Number(snapshot.atmosphereValue),ip?'ft':'m'];pairs.elevation_m=pairs.elevation;}
      if(result.kind==='mixing'&&[fromIndex,toIndex].every(index=>index===0||index===1)&&fromIndex!==toIndex&&result.mixing?.fraction_a!=null)pairs.fraction_a=[fromIndex===0?result.mixing.fraction_a:result.mixing.fraction_b??1-result.mixing.fraction_a,'fraction'];
      const inputs={},input_units={};
      for(const field of inputFields){
        const source=pairs[field.key],allowed=field.units?.length?field.units:[field.unit];
        if(source&&Number.isFinite(Number(source[0]))){
          let unit=source[1];if(unit==='CFM'&&!allowed.includes(unit)&&allowed.includes('ft³/min'))unit='ft³/min';
          const humidityUnit=ip?'grains/lb dry air':'g/kg dry air';
          if(['kg/kg dry air','lb/lb dry air'].includes(unit)&&allowed.includes(humidityUnit)){
            inputs[field.key]=Number(source[0])*(ip?7000:1000);input_units[field.key]=humidityUnit;continue;
          }
          if(allowed.includes(unit)){inputs[field.key]=Number(source[0]);input_units[field.key]=unit;continue;}
        }
        inputs[field.key]='';
        input_units[field.key]=allowed.includes(field.preferred_units?.[result.units.system])?field.preferred_units[result.units.system]:field.unit;
      }
      const usesPair=calculator.inputs.some(field=>['leaving_temperature','leaving_rh','leaving_humidity_ratio','delta_temperature','delta_enthalpy','delta_grains'].includes(field.key));
      return{inputs,input_units,...(['dry-wheel','enthalpy-wheel'].includes(id)?{wheel_points:{supply:'inlet',exhaust:'inlet'}}:{}),system:result.units.system,context:`Using ${first.label}${usesPair&&pair?` → ${pair.label}`:''}. ${Object.values(inputs).some(value=>value==='')?'Enter the remaining values.':'Values copied from the current calculation.'}`};
    }
    async function open(id,options={}){
      const request=++openRequest;
      if(!id)showLibrary(options);
      await window.PsychroEducation?.ready;
      if(request!==openRequest)return;
      if(!explorer())throw new Error('Calculators are unavailable. Try reloading the workspace.');
      if(!id){if(options.focus!==false)explorer().focusSearch();return;}
      const standalone=api.getActiveTab()==='equations';
      let prepared=options;
      if(!standalone&&!Object.prototype.hasOwnProperty.call(options,'inputs'))prepared={...currentInputs(id),...options};
      contextOptions=standalone?null:{id};contextSignature=standalone?null:resultSignature();refresh.hidden=true;
      opening=true;
      try{explorer().open(id,{...prepared,system:prepared.system||api.getSnapshot().units});}
      finally{opening=false;}
      comparison.hidden=true;if(explorerPanel)explorerPanel.hidden=false;
      drawer.classList.toggle('context-calculator-focused',!standalone);setReference(false);
      title.textContent=standalone?'Equations':'Calculator';note.textContent=standalone?'Choose a calculator or search by what you need to solve.':String(prepared.context||'Inputs copied into this calculator. Changes here do not modify the chart.');
      reveal();content.scrollTop=0;
      const firstInput=content.querySelector('[data-input-key]');firstInput?.focus({preventScroll:true});
    }
    function compare(){
      if(!pairIsReady())return;
      openRequest++;
      const {result,first,second}=selectedStates(),ip=result.units.system==='IP';
      const fields=[['Dry bulb','dry_bulb',ip?'°F':'°C',1],['Wet bulb','wet_bulb',ip?'°F':'°C',1],['Relative humidity','relative_humidity','%',1],['Dew point','dew_point',ip?'°F':'°C',1],['Humidity ratio','humidity_ratio',ip?'gr/lb':'g/kg',ip?7000:1000],['Enthalpy','enthalpy',ip?'Btu/lb':'kJ/kg',1],['Specific volume','specific_volume',ip?'ft³/lb':'m³/kg',1]];
      comparison.innerHTML=`<div class="context-comparison-table"><table><thead><tr><th>Property</th><th>${escape(first.label)}</th><th>${escape(second.label)}</th><th>Change</th></tr></thead><tbody>${fields.map(([label,key,unit,factor])=>{const delta=(second[key]-first[key])*factor;return`<tr><th>${label}<small>${unit}</small></th><td>${number(first[key]*factor)}</td><td>${number(second[key]*factor)}</td><td>${delta>0?'+':''}${number(delta)}</td></tr>`;}).join('')}</tbody></table></div><p>Change is the second state minus the first. Enthalpy uses the common SI reference in both unit systems.</p>`;
      if(explorerPanel)explorerPanel.hidden=true;comparison.hidden=false;drawer.classList.remove('context-calculator-focused');
      title.textContent='Compare States';note.textContent=`${first.label} → ${second.label}`;contextSignature=resultSignature();contextOptions={compare:true};refresh.hidden=true;reveal();
    }
    fromSelect.addEventListener('change',()=>{fromIndex=Number(fromSelect.value);updateAvailability();});
    toSelect.addEventListener('change',()=>{toIndex=Number(toSelect.value);updateAvailability();});
    bar.addEventListener('click',async event=>{
      const action=event.target.closest('[data-context-action]')?.dataset.contextAction;if(!action)return;
      toolsMenu.open=false;
      try{
        if(action==='load')await open('actual-cfm-heat-loads');
        else if(action==='compare')compare();
        else if(action==='mix'){
          if(window.PsychroMixing?.open)await window.PsychroMixing.open({fromIndex,toIndex});
          else document.dispatchEvent(new CustomEvent('psychro:mix-selected',{detail:{fromIndex,toIndex}}));
        }
      }catch(error){api.notify(error.message);}
    });
    refresh.addEventListener('click',()=>{if(contextOptions?.compare)compare();else if(contextOptions?.id)open(contextOptions.id).catch(error=>api.notify(error.message));});
    header.querySelector('[data-context-close]').addEventListener('click',()=>close());
    header.querySelector('[data-context-library]').addEventListener('click',()=>{
      document.dispatchEvent(new CustomEvent('psychro-open-equations'));
      document.getElementById('equations-tab')?.focus({preventScroll:true});
    });
    header.querySelector('[data-context-reference]').addEventListener('click',()=>setReference(!content.querySelector('.equation-reference-detail')?.open,{scroll:true}));
    content.addEventListener('toggle',event=>{
      if(event.target!==content.querySelector('.equation-reference-detail'))return;
      drawer.classList.toggle('show-calculator-reference',event.target.open);
      header.querySelector('[data-context-reference]').setAttribute('aria-pressed',String(event.target.open));
    },true);
    // Let Escape close the local tool first, before the outer fullscreen handler.
    window.addEventListener('keydown',event=>{if(event.key==='Escape'&&api.getActiveTab()!=='equations'&&!drawer.hidden&&drawer.contains(event.target)){event.preventDefault();event.stopImmediatePropagation();close();}},true);
    panel.addEventListener('click',event=>{
      const link=event.target.closest?.('a[href]');
      if(!link || event.button!==0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || link.target==='_blank')return;
      const destination=new URL(link.href,location.href);
      if(destination.origin!==location.origin || destination.pathname!==location.pathname || destination.search!==location.search)return;
      const match=/^#(equation|calculator)-([a-z0-9-]+)$/.exec(destination.hash);if(!match)return;
      const entry=entries().find(item=>match[1]==='calculator'?item.id===match[2]:item.equation_id===match[2]);if(!entry)return;
      event.preventDefault();event.stopPropagation();
      open(entry.id).then(()=>{
        setReference(true,{scroll:match[1]==='equation'});
      }).catch(error=>api.notify(error.message));
    },true);
    document.addEventListener('psychro:calculator-selected',event=>{
      if(opening)return;
      if(location.hash.startsWith('#equation-')){
        if(drawer.hidden){reveal();drawer.classList.add('context-calculator-focused');}
        setReference(true);
      }
      if(!drawer.hidden){comparison.hidden=true;if(explorerPanel)explorerPanel.hidden=false;contextSignature=null;contextOptions=null;refresh.hidden=true;note.textContent='Calculator inputs are independent of the chart.';}
    });
    document.addEventListener('psychro:result',rebuildStates);
    document.addEventListener('psychro:change',updateAvailability);
    document.addEventListener('psychro:selection',event=>{if(Number.isInteger(event.detail?.index)){const index=event.detail.index;fromIndex=index>0?index-1:0;toIndex=index>0?index:1;rebuildStates();}});
    document.addEventListener('psychro:calculator-explorer-ready',()=>{updateAvailability();document.dispatchEvent(new CustomEvent('psychro:calculators-ready'));});
    document.addEventListener('psychro:open-calculator',event=>open(event.detail?.id,event.detail?.options||{}).catch(error=>api.notify(error.message)));
    document.addEventListener('psychro:tab-change',()=>{toolsMenu.open=false;updateAvailability();});
    document.addEventListener('pointerdown',event=>{if(!toolsMenu.contains(event.target))toolsMenu.open=false;});
    toolsMenu.addEventListener('keydown',event=>{if(event.key==='Escape'){toolsMenu.open=false;toolsSummary.focus();}});
    window.PsychroCalculators={open,openLibrary:options=>open(null,options),close,getEntries:entries,getSelectedId:()=>explorer()?.getSelectedId()||null,compare};
    rebuildStates();if(explorer())document.dispatchEvent(new CustomEvent('psychro:calculators-ready'));
  }
  document.addEventListener('psychro:ready',setup);document.addEventListener('psychro:layout',setup);if(window.PsychroApp)setup();
})();
