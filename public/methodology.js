/* Calculators and chart help use the same server-owned equations and unit metadata. */
(() => {
  'use strict';
  const escape=value=>String(value??'').replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  function independentPair(first,second) {
    return first!==second&&!([first,second].includes('dew_point')&&[first,second].includes('humidity_ratio'));
  }
  function selectedSolveOption(calculator,saved) {
    return(calculator.solve_for_options||[]).find(option=>option.key===(saved.solve_for||calculator.default_solve_for));
  }
  function activeFields(calculator,saved) {
    const solveOption=selectedSolveOption(calculator,saved);
    if(solveOption)return solveOption.inputs;
    const groups=calculator.state_groups||[],emitted=new Set();
    return calculator.inputs.flatMap(field=>{
      const group=groups.find(item=>item.properties.some(property=>property.key===field.key));
      if(!group)return[field];
      if(emitted.has(group.id))return[];
      emitted.add(group.id);
      return(saved.state_properties?.[group.id]||group.default_properties).map((property,index)=>({
        ...group.properties.find(item=>item.property===property),state_group:group,property_index:index,
      }));
    });
  }
  function availableFields(calculator) {
    return[...new Map([...calculator.inputs,...(calculator.state_groups||[]).flatMap(group=>group.properties),
      ...(calculator.solve_for_options||[]).flatMap(option=>option.inputs)].map(field=>[field.key,field])).values()];
  }
  function selectedFormula(calculator,saved) {return selectedSolveOption(calculator,saved)?.formula||calculator.formula;}
  function requestPayload(calculator,saved) {
    const fields=activeFields(calculator,saved);
    return{calculator_id:calculator.id,inputs:Object.fromEntries(fields.map(field=>[field.key,Number(saved.inputs[field.key])])),
      input_units:Object.fromEntries(fields.map(field=>[field.key,saved.input_units[field.key]])),
      ...(calculator.solve_for_options?.length?{solve_for:saved.solve_for||calculator.default_solve_for}:{})};
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={independentPair,activeFields,availableFields,selectedFormula,requestPayload};return;}
  const education=window.PsychroEducation={definitions:{},equations:[],ready:null};
  const number=value=>Number(value).toLocaleString('en-US',{maximumFractionDigits:2});
  const normalize=value=>String(value||'').replace(/\s+/g,' ').trim();
  const inputText=value=>value!=null&&String(value).trim()!==''&&Number.isFinite(Number(value))?Number(value).toLocaleString('en-US',{maximumFractionDigits:2,useGrouping:false}):String(value??'');
  function buildExplorer(section,data) {
    const equations=data.equations;
    const entries=equations.flatMap(equation=>(equation.calculators||[]).map(calculator=>({equation,calculator})));
    const entryById=new Map(entries.map(entry=>[entry.calculator.id,entry]));
    const commonIds=['hvac-sensible-cfm','hvac-total-cfm','hvac-latent-cfm','actual-cfm-heat-loads'].filter(id=>entryById.has(id));
    const groups=[...new Set(entries.map(entry=>entry.equation.group))];
    const groupLabels={'Air properties':'Air Properties','Pressure and saturation':'Pressure','Energy and moisture':'Heat & Moisture','Process models':'Processes','Units and conventions':'Units','Practical HVAC':'HVAC'};
    const state={group:commonIds.length?'Common':'All',query:'',selected:commonIds[0]||entries[0]?.calculator.id,preferredSystem:'IP'};
    const calculatorValues=new Map();
    let calculationRevision=0,debounce=null,activeRequest=null;
    section.classList.add('equation-section','equation-explorer','calculator-explorer');
    const categoryCount=group=>group==='Common'?commonIds.length:group==='All'?entries.length:entries.filter(entry=>entry.equation.group===group).length;
    section.innerHTML=`<div class="equation-searchbar"><label for="equation-search">Find a calculator</label><div class="equation-search-control"><input id="equation-search" type="search" placeholder="Sensible heat, dew point, CFM" autocomplete="off" aria-controls="equation-results"><button id="equation-clear" type="button" hidden>Clear</button></div><span id="equation-count" class="equation-count" aria-live="polite"></span></div><div class="equation-category-tabs" role="tablist" aria-label="Calculator category">${[...(commonIds.length?['Common']:[]),'All',...groups].map(group=>`<button type="button" role="tab" data-equation-category="${escape(group)}" aria-selected="${group===state.group}" tabindex="${group===state.group?0:-1}" aria-controls="equation-results">${escape(groupLabels[group]||group)}<span>${categoryCount(group)}</span></button>`).join('')}</div><div id="equation-results" class="equation-explorer-grid"><nav class="equation-navigation" aria-label="Calculators"><div id="equation-list" class="equation-list"></div></nav><article id="equation-detail" class="equation-detail" aria-live="polite"></article></div><div id="equation-empty" class="equation-empty" hidden><p>No matching calculators.</p><button type="button" id="equation-reset-search">Clear Filters</button></div><div class="equation-reference"><span>${escape(data.version)}</span><details><summary>Sources and calculation basis</summary><p>${escape(data.basis)}</p><div>${(data.sources||[]).filter(source=>/^https:\/\//.test(source.url)).map(source=>`<a href="${escape(source.url)}" target="_blank" rel="noopener">${escape(source.label)}</a>`).join('')}</div></details></div>`;
    const search=section.querySelector('#equation-search'),list=section.querySelector('#equation-list'),detail=section.querySelector('#equation-detail');
    const helpPopover=document.createElement('div');
    helpPopover.id='equation-definition-popover';helpPopover.className='equation-definition-popover';helpPopover.hidden=true;helpPopover.setAttribute('role','tooltip');document.body.append(helpPopover);
    let activeHelp=null,helpTimer=null;
    function closeHelp(){clearTimeout(helpTimer);if(activeHelp?.button.isConnected)activeHelp.button.setAttribute('aria-expanded','false');activeHelp=null;helpPopover.hidden=true;}
    document.addEventListener('psychro-tab-change',closeHelp);
    function showHelp(button,pinned=false){
      clearTimeout(helpTimer);
      if(activeHelp?.button!==button)closeHelp();
      activeHelp={button,pinned:pinned||Boolean(activeHelp?.pinned)};button.setAttribute('aria-expanded','true');
      (section.closest('.chart-workspace') || document.body).append(helpPopover);
      helpPopover.innerHTML=`<strong>${escape(button.dataset.helpTitle)}</strong><p>${escape(button.dataset.helpExplanation)}</p>`;helpPopover.hidden=false;
      const anchor=button.getBoundingClientRect(),bounds=helpPopover.getBoundingClientRect();
      const left=Math.max(12,Math.min(anchor.left,innerWidth-bounds.width-12));
      let top=anchor.bottom+9;if(top+bounds.height>innerHeight-12)top=Math.max(12,anchor.top-bounds.height-9);
      helpPopover.style.left=`${left}px`;helpPopover.style.top=`${top}px`;
    }
    function queueHelpClose(){clearTimeout(helpTimer);helpTimer=setTimeout(()=>{if(activeHelp&&!activeHelp.pinned&&document.activeElement!==activeHelp.button&&!helpPopover.matches(':hover'))closeHelp();},120);}
    section.addEventListener('pointerover',event=>{const button=event.target.closest('[data-help-explanation]');if(button&&!button.contains(event.relatedTarget))showHelp(button);});
    section.addEventListener('pointerout',event=>{const button=event.target.closest('[data-help-explanation]');if(button&&!button.contains(event.relatedTarget))queueHelpClose();});
    section.addEventListener('focusin',event=>{const button=event.target.closest('[data-help-explanation]');if(button)showHelp(button);});
    section.addEventListener('focusout',event=>{if(event.target.closest('[data-help-explanation]'))queueHelpClose();});
    section.addEventListener('click',event=>{const button=event.target.closest('[data-help-explanation]');if(!button)return;if(activeHelp?.button===button&&activeHelp.pinned)closeHelp();else showHelp(button,true);});
    helpPopover.addEventListener('pointerenter',()=>clearTimeout(helpTimer));helpPopover.addEventListener('pointerleave',queueHelpClose);
    document.addEventListener('pointerdown',event=>{if(activeHelp&&!activeHelp.button.contains(event.target)&&!helpPopover.contains(event.target))closeHelp();});
    document.addEventListener('keydown',event=>{if(event.key==='Escape')closeHelp();});
    window.addEventListener('scroll',closeHelp,{capture:true,passive:true});window.addEventListener('resize',closeHelp);
    function matches() {
      const tokens=state.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
      return entries.filter(({equation,calculator})=>{
        const groupMatches=state.group==='All'||state.group==='Common'&&commonIds.includes(calculator.id)||equation.group===state.group;
        const text=JSON.stringify([calculator,equation.title,equation.formula,equation.variables,equation.note]).toLocaleLowerCase();
        return groupMatches&&tokens.every(token=>text.includes(token));
      });
    }
    function renderNavigation(focusId) {
      const filtered=matches();
      if(!filtered.some(entry=>entry.calculator.id===state.selected))state.selected=filtered[0]?.calculator.id||null;
      section.querySelector('#equation-count').textContent=`${filtered.length} ${filtered.length===1?'calculator':'calculators'}`;
      section.querySelector('#equation-clear').hidden=!state.query;
      section.querySelector('#equation-empty').hidden=filtered.length>0;
      section.querySelector('#equation-results').hidden=filtered.length===0;
      section.querySelectorAll('[data-equation-category]').forEach(button=>{const active=button.dataset.equationCategory===state.group;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
      list.innerHTML=filtered.map(({equation,calculator})=>`<button type="button" class="equation-nav-item" data-calculator-id="${escape(calculator.id)}" data-equation-id="${escape(equation.id)}" aria-pressed="${calculator.id===state.selected}" aria-controls="equation-detail"><span>${escape(calculator.title)}</span>${state.group==='All'?`<small>${escape(groupLabels[equation.group]||equation.group)}</small>`:''}</button>`).join('');
      if(focusId)list.querySelector(`[data-calculator-id="${CSS.escape(focusId)}"]`)?.focus();
      if(detail.dataset.calculatorId!==state.selected)renderDetail();
    }
    function cancelCalculation() {calculationRevision++;clearTimeout(debounce);debounce=null;activeRequest?.abort();activeRequest=null;}
    function choices(field) {return field.units?.length?field.units:[field.unit];}
    function affine(field,unit) {return field.unit_conversions?.[unit]||{scale:1,offset:0};}
    function toNative(field,value,unit) {const conversion=affine(field,unit);return Number(value)*conversion.scale+conversion.offset;}
    function fromNative(field,value,unit) {const conversion=affine(field,unit);return (Number(value)-conversion.offset)/conversion.scale;}
    function preferredUnit(field,system) {const preferred=field.preferred_units?.[system];return preferred&&choices(field).includes(preferred)?preferred:field.unit;}
    function constraints(field,unit) {
      const minimum=field.min==null?null:Number(fromNative(field,field.min,unit).toPrecision(12)),maximum=field.max==null?null:Number(fromNative(field,field.max,unit).toPrecision(12));
      if(minimum!=null&&maximum!=null)return{min:Math.min(minimum,maximum),max:Math.max(minimum,maximum)};
      return{min:minimum,max:maximum};
    }
    function initialValues(calculator,retainedUnits={},retainedOutputUnits={},outputSystem=null,configuration={}) {
      const saved={inputs:{},input_units:{},native_values:{},output_units:{...retainedOutputUnits},output_system:outputSystem,
        state_properties:Object.fromEntries((calculator.state_groups||[]).map(group=>[group.id,[...(configuration.state_properties?.[group.id]||group.default_properties)]])),
        solve_for:configuration.solve_for||calculator.default_solve_for,result:null,signature:null};
      activeFields(calculator,saved).forEach(field=>{
        const unit=choices(field).includes(retainedUnits[field.key])?retainedUnits[field.key]:preferredUnit(field,state.preferredSystem);
        saved.input_units[field.key]=unit;saved.native_values[field.key]=field.default;saved.inputs[field.key]=fromNative(field,field.default,unit);
      });
      return saved;
    }
    function setKnownValue(saved,field,nativeValue) {
      const unit=choices(field).includes(saved.input_units[field.key])?saved.input_units[field.key]:preferredUnit(field,state.preferredSystem);
      saved.input_units[field.key]=unit;
      saved.native_values[field.key]=nativeValue==null?null:nativeValue;
      saved.inputs[field.key]=nativeValue==null?'':fromNative(field,nativeValue,unit);
    }
    function changeProperty(entry,group,index,property) {
      const saved=calculatorValues.get(entry.calculator.id),pair=saved.state_properties[group.id];
      if(!group.properties.some(field=>field.property===property)||!independentPair(property,pair[1-index]))return;
      const resolved=saved.result?.resolved_states?.[group.id];
      pair[index]=property;
      const field=group.properties.find(item=>item.property===property);
      setKnownValue(saved,field,resolved?.[property]);
      invalidate(entry);renderCalculator(entry);
      detail.querySelector(`[data-state-group="${CSS.escape(group.id)}"][data-property-index="${index}"]`)?.focus();
    }
    function changeSolveFor(entry,key) {
      const saved=calculatorValues.get(entry.calculator.id),option=entry.calculator.solve_for_options.find(item=>item.key===key);
      if(!option)return;
      const oldKeys=new Set(activeFields(entry.calculator,saved).map(field=>field.key)),result=saved.result;
      saved.solve_for=key;
      for(const field of option.inputs){
        if(oldKeys.has(field.key))continue;
        const row=result?.results?.find(item=>item.key===field.key);
        setKnownValue(saved,field,row&&choices(field).includes(row.native_unit||row.unit)?toNative(field,row.native_value??row.value,row.native_unit||row.unit):null);
      }
      invalidate(entry);renderCalculator(entry);detail.querySelector('[data-solve-for]')?.focus();
    }
    function variableRows(equation) {return(equation.variables||[]).map(variable=>`<tr><th scope="row"><button type="button" class="equation-symbol-help" data-help-title="${escape(variable.symbol)}" data-help-explanation="${escape(variable.explanation||variable.description)}" aria-label="Explain ${escape(variable.symbol)}" aria-expanded="false" aria-controls="equation-definition-popover"><code>${escape(variable.symbol)}</code></button></th><td>${escape(variable.description||variable.label)}</td><td>${escape(variable.unit)}</td></tr>`).join('');}
    function renderDetail() {
      closeHelp();cancelCalculation();
      const entry=entryById.get(state.selected);
      detail.dataset.calculatorId=state.selected||'';
      if(!entry){detail.replaceChildren();return;}
      const{equation,calculator}=entry;
      if(!calculatorValues.has(calculator.id))calculatorValues.set(calculator.id,initialValues(calculator));
      const referenceLines=(equation.formula||[]).filter(line=>normalize(line)!==normalize(calculator.formula));
      detail.innerHTML=`<div id="calculator-${escape(calculator.id)}" class="equation-selected" tabindex="-1"><header class="equation-detail-header"><div><span class="equation-detail-category">${escape(groupLabels[equation.group]||equation.group)}</span><h3>${escape(calculator.title)}</h3></div>${calculator.approximate?'<span class="equation-approximation">Standard-air estimate</span>':''}</header><section class="equation-calculator" aria-labelledby="equation-calculator-heading"><div class="equation-calculator-heading"><h4 id="equation-calculator-heading">Inputs</h4><div class="equation-unit-presets" role="group" aria-label="Preferred field units"><button type="button" data-equation-unit-system="IP">Use IP</button><button type="button" data-equation-unit-system="SI">Use SI</button></div></div><div id="equation-calculator-form"></div></section><section id="equation-${escape(equation.id)}" class="equation-reference-detail"><header class="equation-reference-header"><h4>Equation and Variables</h4><button type="button" class="equation-copy" id="equation-copy">Copy Equation</button></header><div class="equation-native-basis">Calculator formula: ${escape(calculator.unit_system)}. Field values are converted to the formula units before calculation.${calculator.state_groups?.length?' The selected properties determine each air state before this relation is evaluated.':''}</div><div class="equation-formulas"><p data-active-formula>${escape(calculator.formula)}</p></div>${referenceLines.length?`<div class="equation-related-relations"><h5>Related Reference Relations</h5><p class="equation-native-basis">${escape(equation.unit_basis)}</p><div class="equation-formulas">${referenceLines.map(line=>`<p class="${/^(For |Solve )/.test(line)?'equation-formula-condition':''}">${escape(line)}</p>`).join('')}</div></div>`:''}<section class="equation-variables" aria-labelledby="equation-variables-heading"><h4 id="equation-variables-heading">Reference Variable Definitions</h4>${equation.variables?.length?`<div class="equation-variable-table"><table><thead><tr><th scope="col">Symbol</th><th scope="col">Description</th><th scope="col">Reference Unit</th></tr></thead><tbody>${variableRows(equation)}</tbody></table></div>`:`<p>${escape(equation.symbols)}</p>`}</section>${calculator.use_when||equation.use_when?`<section class="equation-use"><h4>When to Use</h4><p>${escape(calculator.use_when||equation.use_when)}</p></section>`:''}<section class="equation-assumptions"><h4>Assumptions and Conventions</h4><p>${escape(equation.note)}</p>${(calculator.assumptions||[]).filter(assumption=>!normalize(equation.note).includes(normalize(assumption))).map(assumption=>`<p>${escape(assumption)}</p>`).join('')}${(equation.sources||calculator.sources)?.length?`<div class="equation-detail-sources">${(equation.sources||calculator.sources).filter(source=>/^https:\/\//.test(source.url)).map(source=>`<a href="${escape(source.url)}" target="_blank" rel="noopener">${escape(source.label)}</a>`).join('')}</div>`:''}</section></section></div>`;
      detail.querySelector('#equation-copy').addEventListener('click',async event=>copyText([calculator.title,`Calculator formula (${calculator.unit_system})`,selectedFormula(calculator,calculatorValues.get(calculator.id)),'Calculator inputs (native units)',...activeFields(calculator,calculatorValues.get(calculator.id)).map(field=>`${field.symbol}: ${field.description} (${field.unit})`),...(referenceLines.length?['Related reference relations',equation.unit_basis||'',...referenceLines]:[]),'Reference variables',...(equation.variables||[]).map(variable=>`${variable.symbol}: ${variable.description} (${variable.unit})`),equation.note].filter(Boolean).join('\n'),event.currentTarget,'Copied'));
      renderCalculator(entry);
    }
    function renderCalculator(entry) {
      const{calculator}=entry;
      const saved=calculatorValues.get(calculator.id),target=detail.querySelector('#equation-calculator-form'),fields=activeFields(calculator,saved);
      closeHelp();
      detail.querySelector('[data-active-formula]').textContent=selectedFormula(calculator,saved);
      target.innerHTML=`<form id="equation-input-form" novalidate>${calculator.solve_for_options?.length?`<div class="equation-solve-control"><label for="equation-solve-for">Solve for</label><select id="equation-solve-for" data-solve-for>${calculator.solve_for_options.map(option=>`<option value="${escape(option.key)}" ${option.key===saved.solve_for?'selected':''}>${escape(option.label)}</option>`).join('')}</select><p>Enter the known values below.</p></div>`:''}<div class="equation-input-grid">${fields.map((field,index)=>{
        const selected=saved.input_units[field.key],bounds=constraints(field,selected),group=field.state_group;
        const groupTitle=group&&field.property_index===0?`<div class="equation-state-heading"><strong>${escape(group.label)}</strong><span>Choose two independent properties.</span></div>`:'';
        const propertySelect=group?`<label for="eq-property-${index}" class="equation-property-label">Known property ${field.property_index+1}</label><select id="eq-property-${index}" class="equation-property-select" data-state-group="${escape(group.id)}" data-property-index="${field.property_index}" aria-label="${escape(group.label)} known property ${field.property_index+1}">${group.properties.map(option=>`<option value="${escape(option.property)}" ${option.property===field.property?'selected':''} ${independentPair(option.property,saved.state_properties[group.id][1-field.property_index])?'':'disabled'}>${escape(option.label)}</option>`).join('')}</select>`:'';
        return`${groupTitle}<div class="equation-input">${propertySelect}<div class="equation-input-label-row"><label for="eq-value-${index}"><span>${escape(field.label)}</span><code>${escape(field.symbol)}</code></label><button type="button" class="equation-input-help" data-help-title="${escape(field.label)}" data-help-explanation="${escape(field.explanation||field.description)}" aria-label="What is ${escape(field.label.toLowerCase())}?" aria-expanded="false" aria-controls="equation-definition-popover"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01"/></svg></button></div><div class="equation-input-value"><input id="eq-value-${index}" type="number" step="any" inputmode="decimal" data-input-key="${escape(field.key)}" aria-label="${escape(field.label)}" value="${escape(inputText(saved.inputs[field.key]))}" ${bounds.min!=null?`min="${bounds.min}"`:''} ${bounds.max!=null?`max="${bounds.max}"`:''} aria-describedby="eq-description-${index} eq-error-${index}"><select data-input-unit="${escape(field.key)}" aria-label="${escape(field.label)} unit" title="${escape(selected)}">${choices(field).map(unit=>`<option value="${escape(unit)}" ${unit===selected?'selected':''}>${escape(unit)}</option>`).join('')}</select></div>${field.role&&normalize(field.role)!==normalize(field.label)?`<p class="equation-input-role">${escape(field.role)}</p>`:''}<p id="eq-description-${index}" class="sr-only">${escape(field.description)}</p><p id="eq-error-${index}" class="equation-input-error" hidden></p></div>`;
      }).join('')}</div><div class="equation-calculate-actions"><button type="button" class="equation-reset-inputs">Reset Inputs</button><span class="equation-calculation-state" role="status"></span></div><div class="equation-calculation-error" role="alert" hidden></div></form><div class="equation-calculation-result" hidden></div>`;
      const form=target.querySelector('form');
      form.addEventListener('submit',event=>{event.preventDefault();schedule(entry,0);});
      form.addEventListener('input',event=>{
        const key=event.target.dataset.inputKey;if(!key)return;
        const field=fields.find(input=>input.key===key),value=event.target.value;
        saved.inputs[key]=value;saved.native_values[key]=value.trim()!==''&&Number.isFinite(Number(value))?toNative(field,value,saved.input_units[key]):null;
        invalidate(entry);schedule(entry,300);
      });
      form.addEventListener('focusout',event=>{
        const key=event.target.dataset.inputKey;if(!key)return;
        event.target.value=inputText(saved.inputs[key]);
      });
      form.addEventListener('change',event=>{
        if(event.target.matches('[data-solve-for]')){changeSolveFor(entry,event.target.value);return;}
        if(event.target.dataset.stateGroup){
          const group=calculator.state_groups.find(item=>item.id===event.target.dataset.stateGroup);
          changeProperty(entry,group,Number(event.target.dataset.propertyIndex),event.target.value);return;
        }
        const key=event.target.dataset.inputUnit;if(!key)return;
        const field=fields.find(input=>input.key===key);
        changeFieldUnit(entry,field,event.target.value);invalidate(entry);schedule(entry,300);
      });
      target.querySelector('.equation-reset-inputs').addEventListener('click',()=>{cancelCalculation();calculatorValues.set(calculator.id,initialValues(calculator,saved.input_units,saved.output_units,saved.output_system,saved));renderCalculator(entry);});
      detail.querySelectorAll('[data-equation-unit-system]').forEach(button=>button.onclick=()=>{
        state.preferredSystem=button.dataset.equationUnitSystem;
        saved.output_system=state.preferredSystem;saved.output_units={};
        fields.forEach(field=>changeFieldUnit(entry,field,preferredUnit(field,state.preferredSystem)));
        invalidate(entry);schedule(entry,300);
      });
      updateUnitPresetState(entry);
      const signature=requestSignature(calculator,saved);
      if(saved.result&&saved.signature===signature){renderCalculationResult(target,saved.result);target.querySelector('.equation-calculation-state').textContent='Calculated';}
      else schedule(entry,0);
    }
    function changeFieldUnit(entry,field,unit) {
      const saved=calculatorValues.get(entry.calculator.id);
      if(!choices(field).includes(unit))return;
      saved.input_units[field.key]=unit;
      if(saved.native_values[field.key]!=null)saved.inputs[field.key]=fromNative(field,saved.native_values[field.key],unit);
      const input=detail.querySelector(`[data-input-key="${CSS.escape(field.key)}"]`),select=detail.querySelector(`[data-input-unit="${CSS.escape(field.key)}"]`);
      input.value=inputText(saved.inputs[field.key]);select.value=unit;select.title=unit;
      const bounds=constraints(field,unit);
      for(const key of ['min','max']){if(bounds[key]!=null)input.setAttribute(key,String(bounds[key]));else input.removeAttribute(key);}
      updateUnitPresetState(entry);
    }
    function updateUnitPresetState(entry) {
      const saved=calculatorValues.get(entry.calculator.id);
      const results=saved.result?displayedResults(saved.result,saved):[];
      detail.querySelectorAll('[data-equation-unit-system]').forEach(button=>{
        const system=button.dataset.equationUnitSystem;
        const selected=activeFields(entry.calculator,saved).every(field=>saved.input_units[field.key]===preferredUnit(field,system))&&results.every(row=>row.unit===preferredUnit(row,system));
        button.setAttribute('aria-pressed',String(selected));
      });
    }
    function invalidate(entry) {
      cancelCalculation();
      const saved=calculatorValues.get(entry.calculator.id);saved.result=null;saved.signature=null;
      detail.querySelector('.equation-calculation-result').hidden=true;
      detail.querySelector('.equation-calculation-error').hidden=true;
      detail.querySelector('.equation-calculation-state').textContent='';
    }
    function validate(entry) {
      const saved=calculatorValues.get(entry.calculator.id);
      let valid=true;
      activeFields(entry.calculator,saved).forEach((field,index)=>{
        const raw=saved.inputs[field.key],unit=saved.input_units[field.key],bounds=constraints(field,unit);
        const input=detail.querySelector(`[data-input-key="${CSS.escape(field.key)}"]`),error=detail.querySelector(`#eq-error-${index}`);
        let message='';
        if(raw==null||String(raw).trim()===''||!Number.isFinite(Number(raw))||input.validity.badInput)message='Enter a value.';
        else {
          const value=Number(raw),tolerance=1e-10*Math.max(1,Math.abs(value));
          if(bounds.min!=null&&value<bounds.min-tolerance||bounds.max!=null&&value>bounds.max+tolerance){
            message=bounds.min!=null&&bounds.max!=null?`Use ${number(bounds.min)} to ${number(bounds.max)} ${unit}.`:bounds.min!=null?`Minimum: ${number(bounds.min)} ${unit}.`:`Maximum: ${number(bounds.max)} ${unit}.`;
          }
        }
        error.textContent=message;error.hidden=!message;input.setAttribute('aria-invalid',String(Boolean(message)));if(message)valid=false;
      });
      return valid;
    }
    function requestSignature(calculator,saved) {return JSON.stringify(requestPayload(calculator,saved));}
    function schedule(entry,delay) {
      clearTimeout(debounce);
      debounce=setTimeout(()=>calculate(entry),delay);
    }
    async function calculate(entry) {
      if(state.selected!==entry.calculator.id)return;
      const target=detail.querySelector('#equation-calculator-form'),status=target.querySelector('.equation-calculation-state'),error=target.querySelector('.equation-calculation-error');
      if(!validate(entry)){status.textContent='Check inputs';return;}
      const saved=calculatorValues.get(entry.calculator.id),signature=requestSignature(entry.calculator,saved);
      if(saved.result&&saved.signature===signature){renderCalculationResult(target,saved.result);status.textContent='Calculated';return;}
      activeRequest?.abort();const controller=new AbortController();activeRequest=controller;
      const revision=++calculationRevision;status.textContent='Calculating…';error.hidden=true;
      try {
        const response=await fetch('/api/equations/calculate',{method:'POST',headers:{'Content-Type':'application/json'},body:signature,signal:controller.signal});
        const result=await response.json();
        if(!response.ok){const issue=result.detail||result.error||'Unable to calculate.';throw new Error(Array.isArray(issue)?issue.map(item=>item.msg||String(item)).join(' '):typeof issue==='string'?issue:JSON.stringify(issue));}
        if(revision!==calculationRevision||state.selected!==entry.calculator.id)return;
        saved.result=result;saved.signature=signature;renderCalculationResult(target,result);status.textContent='Calculated';
      } catch(issue) {
        if(issue.name==='AbortError'||revision!==calculationRevision||state.selected!==entry.calculator.id)return;
        error.textContent=issue.message;error.hidden=false;status.textContent='Check inputs';
      } finally {if(activeRequest===controller)activeRequest=null;}
    }
    function displayedResults(result,saved) {
      return(result.results||[]).map(row=>{
        const retained=saved.output_units[row.key];
        const unit=choices(row).includes(retained)?retained:saved.output_system?preferredUnit(row,saved.output_system):row.unit;
        const nativeValue=row.native_value??toNative(row,row.value,row.unit);
        return{...row,unit,value:fromNative(row,nativeValue,unit)};
      });
    }
    function renderCalculationResult(target,result) {
      const saved=calculatorValues.get(result.calculator_id),rows=displayedResults(result,saved);
      const output=target.querySelector('.equation-calculation-result');output.hidden=false;
      output.innerHTML=`<div class="equation-result-heading"><h5>Results</h5><button type="button" class="equation-copy-result">Copy Results</button></div><div class="equation-result-values">${rows.map(item=>`<div><span>${escape(item.label)}</span><output data-output-value="${escape(item.key)}" aria-label="${escape(item.label)}: ${escape(number(item.value))} ${escape(item.unit)}" title="${escape(number(item.value))} ${escape(item.unit)}">${escape(number(item.value))}</output><select class="equation-result-unit" data-output-unit="${escape(item.key)}" aria-label="${escape(item.label)} result unit" title="${escape(item.unit_note||item.unit)}">${choices(item).map(unit=>`<option value="${escape(unit)}" ${unit===item.unit?'selected':''}>${escape(unit)}</option>`).join('')}</select></div>`).join('')}</div>${result.substitution?`<details class="equation-substitution"><summary>Calculation Steps</summary><code>${escape(result.substitution)}</code></details>`:''}`;
      output.querySelectorAll('[data-output-unit]').forEach(select=>select.addEventListener('change',()=>{
        const key=select.dataset.outputUnit,row=result.results.find(item=>item.key===key);
        if(!row||!choices(row).includes(select.value))return;
        saved.output_units[key]=select.value;
        const displayed=displayedResults(result,saved).find(item=>item.key===key),value=output.querySelector(`[data-output-value="${CSS.escape(key)}"]`);
        value.textContent=number(displayed.value);value.title=`${number(displayed.value)} ${displayed.unit}`;
        value.setAttribute('aria-label',`${displayed.label}: ${number(displayed.value)} ${displayed.unit}`);
        select.title=displayed.unit_note||displayed.unit;
        updateUnitPresetState(entryById.get(result.calculator_id));
      }));
      output.querySelector('.equation-copy-result').addEventListener('click',async event=>{
        const inputLines=Object.entries(result.inputs||{}).map(([key,value])=>`${key}: ${number(value)} ${result.effective_input_units?.[key]||result.input_units?.[key]||''}`.trim());
        await copyText([result.title,result.formula,...inputLines,result.substitution,...displayedResults(result,saved).map(item=>`${item.label}: ${number(item.value)} ${item.unit}`),...(result.assumptions||[])].filter(Boolean).join('\n'),event.currentTarget,'Copied');
      });
      updateUnitPresetState(entryById.get(result.calculator_id));
    }
    async function copyText(text,button,success) {
      const original=button.textContent;
      try{await navigator.clipboard.writeText(text);button.textContent=success;}catch{button.textContent='Copy unavailable';}
      setTimeout(()=>{if(button.isConnected)button.textContent=original;},1800);
    }
    function selectCalculator(id,{focusList=false,scroll=false,updateHash=true}={}) {
      if(!entryById.has(id))return;
      state.selected=id;renderNavigation(focusList?id:null);
      if(updateHash)history.replaceState(null,'',`#calculator-${id}`);
      document.dispatchEvent(new CustomEvent('psychro:calculator-selected',{detail:{id}}));
      if(scroll)detail.querySelector('.equation-selected')?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    }
    list.addEventListener('click',event=>{const button=event.target.closest('[data-calculator-id]');if(button)selectCalculator(button.dataset.calculatorId,{scroll:matchMedia('(max-width: 760px)').matches});});
    list.addEventListener('keydown',event=>{
      if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
      const buttons=[...list.querySelectorAll('[data-calculator-id]')],current=buttons.indexOf(document.activeElement);if(current<0)return;
      event.preventDefault();const index=event.key==='Home'?0:event.key==='End'?buttons.length-1:(current+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
      selectCalculator(buttons[index].dataset.calculatorId,{focusList:true});
    });
    function selectCategory(button){state.group=button.dataset.equationCategory;renderNavigation();}
    section.querySelectorAll('[data-equation-category]').forEach(button=>button.addEventListener('click',()=>selectCategory(button)));
    bindTabKeys(section.querySelector('.equation-category-tabs'),'[data-equation-category]',selectCategory);
    search.addEventListener('input',event=>{state.query=event.target.value;if(state.query.trim())state.group='All';renderNavigation();});
    function clearFilters(){state.query='';state.group='All';search.value='';renderNavigation();search.focus();}
    section.querySelector('#equation-clear').addEventListener('click',()=>{state.query='';search.value='';renderNavigation();search.focus();});
    section.querySelector('#equation-reset-search').addEventListener('click',clearFilters);
    search.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();clearFilters();}});
    function revealEquation() {
      const match=/^#(equation|calculator)-([a-z0-9-]+)$/.exec(location.hash);if(!match)return;
      const entry=match[1]==='calculator'?entryById.get(match[2]):entries.find(item=>item.equation.id===match[2]);if(!entry)return;
      document.dispatchEvent(new CustomEvent('psychro-open-equations'));
      state.group=entry.equation.group;state.query='';search.value='';
      let ancestor=section.parentElement;while(ancestor){if(ancestor.tagName==='DETAILS')ancestor.open=true;ancestor=ancestor.parentElement;}
      selectCalculator(entry.calculator.id,{updateHash:false});
      const target=match[1]==='equation'?detail.querySelector(`#equation-${CSS.escape(entry.equation.id)}`):detail.querySelector('.equation-selected');
      target?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    }
    window.addEventListener('hashchange',revealEquation);
    education.openEquation=id=>{location.hash=`equation-${id}`;revealEquation();};
    education.calculators={
      getEntries:()=>entries.map(({equation,calculator})=>({...calculator,group:equation.group,equation_id:equation.id})),
      getSelectedId:()=>state.selected,
      open(id,{inputs,input_units={},system,solve_for}={}) {
        const entry=entryById.get(id);
        if(!entry)throw new Error('That calculator is unavailable.');
        const calculator=entry.calculator,configuration={solve_for:solve_for||calculator.default_solve_for,state_properties:{}};
        if(solve_for&&!calculator.solve_for_options?.some(option=>option.key===solve_for))throw new Error('That calculation target is unavailable.');
        if(inputs){
          for(const group of calculator.state_groups||[]){
            const supplied=group.properties.filter(field=>Object.prototype.hasOwnProperty.call(inputs,field.key));
            if(supplied.length&&supplied.length!==2)throw new Error(`Choose two known properties for ${group.label}.`);
            if(supplied.length===2){
              const pair=supplied.map(field=>field.property);
              if(!independentPair(...pair))throw new Error(`Choose two independent properties for ${group.label}.`);
              configuration.state_properties[group.id]=pair;
            }
          }
        }
        const fields=activeFields(calculator,configuration);
        if(inputs && Object.keys(inputs).some(key=>!fields.some(field=>field.key===key)))throw new Error('The calculator received an unknown input.');
        if(Object.keys(input_units).some(key=>!fields.some(field=>field.key===key)))throw new Error('The calculator received an unknown input unit.');
        for(const field of fields){if(input_units[field.key] && !choices(field).includes(input_units[field.key]))throw new Error(`Unsupported unit for ${field.label}.`);}
        if(system==='IP'||system==='SI')state.preferredSystem=system;
        if(inputs){
          const previous=calculatorValues.get(id);
          const saved=initialValues(calculator,input_units,previous?.output_units,previous?.output_system,configuration);
          fields.forEach(field=>{
            const raw=Object.prototype.hasOwnProperty.call(inputs,field.key)?inputs[field.key]:'';
            if(raw!=='' && raw!=null && !Number.isFinite(Number(raw)))throw new Error(`Invalid value for ${field.label}.`);
            saved.inputs[field.key]=raw??'';
            saved.native_values[field.key]=raw===''||raw==null?null:toNative(field,raw,saved.input_units[field.key]);
          });
          calculatorValues.set(id,saved);
        }else if(solve_for){
          const saved=calculatorValues.get(id);
          calculatorValues.set(id,initialValues(calculator,saved?.input_units,saved?.output_units,saved?.output_system,configuration));
        }
        state.group='All';state.query='';search.value='';
        state.selected=id;renderDetail();renderNavigation();
        history.replaceState(null,'',`#calculator-${id}`);
        document.dispatchEvent(new CustomEvent('psychro:calculator-selected',{detail:{id}}));
        return entry.calculator;
      },
      cancel:cancelCalculation,
      focusSearch:()=>search.focus(),
    };
    renderNavigation();revealEquation();
    document.dispatchEvent(new CustomEvent('psychro:calculator-explorer-ready'));

  }
  function bindTabKeys(container,selector,activate) {
    container.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      const tabs=[...container.querySelectorAll(selector)],current=tabs.indexOf(document.activeElement);if(current<0)return;
      event.preventDefault();const index=event.key==='Home'?0:event.key==='End'?tabs.length-1:(current+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
      tabs[index].focus();activate(tabs[index]);
    });
  }
  education.ready=fetch('/api/methodology').then(response=>{if(!response.ok)throw new Error('Equation reference unavailable.');return response.json();}).then(data=>{
    education.definitions=data.definitions;education.equations=data.equations;
    const section=document.getElementById('equations');if(section)buildExplorer(section,data);
    document.dispatchEvent(new CustomEvent('psychro-education-ready'));return data;
  }).catch(error=>{
    const section=document.getElementById('equations');if(section)section.innerHTML=`<p class="equation-error">${escape(error.message)} <a href="https://psychrometrics.github.io/psychrolib/api_docs.html" target="_blank" rel="noopener">PsychroLib reference</a></p>`;return null;
  });
})();
