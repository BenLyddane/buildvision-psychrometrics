/* Calculators and chart help use the same server-owned equations and unit metadata. */
(() => {
  'use strict';
  const escape=value=>String(value??'').replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  const education=window.PsychroEducation={definitions:{},equations:[],ready:null};
  const number=value=>Number(value).toLocaleString('en-US',Math.abs(Number(value))>=0.1?{maximumFractionDigits:3}:{maximumSignificantDigits:6});
  const normalize=value=>String(value||'').replace(/\s+/g,' ').trim();
  const inputText=value=>typeof value==='number'&&Number.isFinite(value)?String(Number(value.toPrecision(12))):String(value??'');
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
    function showHelp(button,pinned=false){
      clearTimeout(helpTimer);
      if(activeHelp?.button!==button)closeHelp();
      activeHelp={button,pinned:pinned||Boolean(activeHelp?.pinned)};button.setAttribute('aria-expanded','true');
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
    function initialValues(calculator,retainedUnits={}) {
      const units=Object.fromEntries(calculator.inputs.map(field=>[field.key,retainedUnits[field.key]||preferredUnit(field,state.preferredSystem)]));
      return{inputs:Object.fromEntries(calculator.inputs.map(field=>[field.key,fromNative(field,field.default,units[field.key])])),input_units:units,native_values:Object.fromEntries(calculator.inputs.map(field=>[field.key,field.default])),result:null,signature:null};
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
      detail.innerHTML=`<div id="calculator-${escape(calculator.id)}" class="equation-selected" tabindex="-1"><header class="equation-detail-header"><div><span class="equation-detail-category">${escape(groupLabels[equation.group]||equation.group)}</span><h3>${escape(calculator.title)}</h3></div>${calculator.approximate?'<span class="equation-approximation">Standard-air estimate</span>':''}</header><section class="equation-calculator" aria-labelledby="equation-calculator-heading"><div class="equation-calculator-heading"><h4 id="equation-calculator-heading">Inputs</h4><div class="equation-unit-presets" role="group" aria-label="Preferred field units"><button type="button" data-equation-unit-system="IP">Use IP</button><button type="button" data-equation-unit-system="SI">Use SI</button></div></div><div id="equation-calculator-form"></div></section><section id="equation-${escape(equation.id)}" class="equation-reference-detail"><header class="equation-reference-header"><h4>Equation and Variables</h4><button type="button" class="equation-copy" id="equation-copy">Copy Equation</button></header><div class="equation-native-basis">Calculator formula: ${escape(calculator.unit_system)}. Field values are converted to the formula units before calculation.</div><div class="equation-formulas"><p>${escape(calculator.formula)}</p></div>${referenceLines.length?`<div class="equation-related-relations"><h5>Related Reference Relations</h5><p class="equation-native-basis">${escape(equation.unit_basis)}</p><div class="equation-formulas">${referenceLines.map(line=>`<p class="${/^(For |Solve )/.test(line)?'equation-formula-condition':''}">${escape(line)}</p>`).join('')}</div></div>`:''}<section class="equation-variables" aria-labelledby="equation-variables-heading"><h4 id="equation-variables-heading">Reference Variable Definitions</h4>${equation.variables?.length?`<div class="equation-variable-table"><table><thead><tr><th scope="col">Symbol</th><th scope="col">Description</th><th scope="col">Reference Unit</th></tr></thead><tbody>${variableRows(equation)}</tbody></table></div>`:`<p>${escape(equation.symbols)}</p>`}</section>${calculator.use_when||equation.use_when?`<section class="equation-use"><h4>When to Use</h4><p>${escape(calculator.use_when||equation.use_when)}</p></section>`:''}<section class="equation-assumptions"><h4>Assumptions and Conventions</h4><p>${escape(equation.note)}</p>${(calculator.assumptions||[]).filter(assumption=>!normalize(equation.note).includes(normalize(assumption))).map(assumption=>`<p>${escape(assumption)}</p>`).join('')}${(equation.sources||calculator.sources)?.length?`<div class="equation-detail-sources">${(equation.sources||calculator.sources).filter(source=>/^https:\/\//.test(source.url)).map(source=>`<a href="${escape(source.url)}" target="_blank" rel="noopener">${escape(source.label)}</a>`).join('')}</div>`:''}</section></section></div>`;
      detail.querySelector('#equation-copy').addEventListener('click',async event=>copyText([calculator.title,`Calculator formula (${calculator.unit_system})`,calculator.formula,'Calculator inputs (native units)',...calculator.inputs.map(field=>`${field.symbol}: ${field.description} (${field.unit})`),...(referenceLines.length?['Related reference relations',equation.unit_basis||'',...referenceLines]:[]),'Reference variables',...(equation.variables||[]).map(variable=>`${variable.symbol}: ${variable.description} (${variable.unit})`),equation.note].filter(Boolean).join('\n'),event.currentTarget,'Copied'));
      renderCalculator(entry);
    }
    function renderCalculator(entry) {
      const{equation,calculator}=entry;
      const saved=calculatorValues.get(calculator.id),target=detail.querySelector('#equation-calculator-form');
      target.innerHTML=`<form id="equation-input-form" novalidate><div class="equation-input-grid">${calculator.inputs.map((field,index)=>{
        const selected=saved.input_units[field.key],bounds=constraints(field,selected);
        return`<div class="equation-input"><div class="equation-input-label-row"><label for="eq-value-${index}"><span>${escape(field.label)}</span><code>${escape(field.symbol)}</code></label><button type="button" class="equation-input-help" data-help-title="${escape(field.label)}" data-help-explanation="${escape(field.explanation||field.description)}" aria-label="What is ${escape(field.label.toLowerCase())}?" aria-expanded="false" aria-controls="equation-definition-popover"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01"/></svg></button></div><div class="equation-input-value"><input id="eq-value-${index}" type="number" step="any" inputmode="decimal" data-input-key="${escape(field.key)}" value="${escape(inputText(saved.inputs[field.key]))}" ${bounds.min!=null?`min="${bounds.min}"`:''} ${bounds.max!=null?`max="${bounds.max}"`:''} aria-describedby="eq-description-${index} eq-error-${index}"><select data-input-unit="${escape(field.key)}" aria-label="${escape(field.label)} unit" title="${escape(selected)}">${choices(field).map(unit=>`<option value="${escape(unit)}" ${unit===selected?'selected':''}>${escape(unit)}</option>`).join('')}</select></div>${field.role&&normalize(field.role)!==normalize(field.label)?`<p class="equation-input-role">${escape(field.role)}</p>`:''}<p id="eq-description-${index}" class="sr-only">${escape(field.description)}</p><p id="eq-error-${index}" class="equation-input-error" hidden></p></div>`;
      }).join('')}</div><div class="equation-calculate-actions"><button type="button" class="equation-reset-inputs">Reset Inputs</button><span class="equation-calculation-state" role="status"></span></div><div class="equation-calculation-error" role="alert" hidden></div></form><div class="equation-calculation-result" hidden></div>`;
      const form=target.querySelector('form');
      form.addEventListener('submit',event=>{event.preventDefault();schedule(entry,0);});
      form.addEventListener('input',event=>{
        const key=event.target.dataset.inputKey;if(!key)return;
        const field=calculator.inputs.find(input=>input.key===key),value=event.target.value;
        saved.inputs[key]=value;saved.native_values[key]=value.trim()!==''&&Number.isFinite(Number(value))?toNative(field,value,saved.input_units[key]):null;
        invalidate(entry);schedule(entry,300);
      });
      form.addEventListener('change',event=>{
        const key=event.target.dataset.inputUnit;if(!key)return;
        const field=calculator.inputs.find(input=>input.key===key);
        changeFieldUnit(entry,field,event.target.value);invalidate(entry);schedule(entry,300);
      });
      target.querySelector('.equation-reset-inputs').addEventListener('click',()=>{cancelCalculation();calculatorValues.set(calculator.id,initialValues(calculator,saved.input_units));renderCalculator(entry);});
      detail.querySelectorAll('[data-equation-unit-system]').forEach(button=>button.onclick=()=>{
        state.preferredSystem=button.dataset.equationUnitSystem;
        calculator.inputs.forEach(field=>changeFieldUnit(entry,field,preferredUnit(field,state.preferredSystem)));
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
      detail.querySelectorAll('[data-equation-unit-system]').forEach(button=>button.setAttribute('aria-pressed',String(entry.calculator.inputs.every(field=>saved.input_units[field.key]===preferredUnit(field,button.dataset.equationUnitSystem)))));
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
      entry.calculator.inputs.forEach((field,index)=>{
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
    function requestSignature(calculator,saved) {return JSON.stringify({calculator_id:calculator.id,inputs:Object.fromEntries(calculator.inputs.map(field=>[field.key,Number(saved.inputs[field.key])])),input_units:saved.input_units});}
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
    function renderCalculationResult(target,result) {
      const output=target.querySelector('.equation-calculation-result');output.hidden=false;
      output.innerHTML=`<div class="equation-result-heading"><h5>Results</h5><button type="button" class="equation-copy-result">Copy Results</button></div><div class="equation-result-values">${(result.results||[]).map(item=>`<div><span>${escape(item.label)}</span><output title="${escape(item.value)} ${escape(item.unit)}">${escape(number(item.value))}<small>${escape(item.unit)}</small></output></div>`).join('')}</div>${result.substitution?`<details class="equation-substitution"><summary>Calculation Steps</summary><code>${escape(result.substitution)}</code></details>`:''}`;
      output.querySelector('.equation-copy-result').addEventListener('click',async event=>{
        const inputLines=Object.entries(result.inputs||{}).map(([key,value])=>`${key}: ${value} ${result.input_units?.[key]||''}`.trim());
        await copyText([result.title,result.formula,...inputLines,result.substitution,...result.results.map(item=>`${item.label}: ${item.value} ${item.unit}`),...(result.assumptions||[])].filter(Boolean).join('\n'),event.currentTarget,'Copied');
      });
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
      state.group=entry.equation.group;state.query='';search.value='';
      let ancestor=section.parentElement;while(ancestor){if(ancestor.tagName==='DETAILS')ancestor.open=true;ancestor=ancestor.parentElement;}
      selectCalculator(entry.calculator.id,{updateHash:false});
      const target=match[1]==='equation'?detail.querySelector(`#equation-${CSS.escape(entry.equation.id)}`):detail.querySelector('.equation-selected');
      target?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    }
    window.addEventListener('hashchange',revealEquation);
    education.openEquation=id=>{location.hash=`equation-${id}`;revealEquation();};
    renderNavigation();revealEquation();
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
