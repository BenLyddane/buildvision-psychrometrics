/* The equation explorer and chart help share the server's sourced reference. */
(() => {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  const education = window.PsychroEducation = {definitions:{},equations:[],ready:null};
  const number = value => Number(value).toLocaleString('en-US',Math.abs(Number(value))>=0.1?{maximumFractionDigits:3}:{maximumSignificantDigits:6});
  const normalize = value => String(value||'').replace(/\s+/g,' ').trim();
  function buildExplorer(section, data) {
    const equations = data.equations;
    const groups = [...new Set(equations.map(equation=>equation.group))];
    const groupLabels = {'Air properties':'Air Properties','Pressure and saturation':'Pressure','Energy and moisture':'Heat & Moisture','Process models':'Processes','Units and conventions':'Units','Practical HVAC':'HVAC'};
    const state = {group:'All',query:'',selected:equations.some(equation=>equation.id==='enthalpy')?'enthalpy':equations[0]?.id,calculator:null};
    const calculatorValues = new Map();
    let calculationRevision = 0;
    section.classList.add('equation-section','equation-explorer');
    section.innerHTML = `<div class="equation-searchbar"><label for="equation-search">Search equations</label><div class="equation-search-control"><input id="equation-search" type="search" placeholder="Name, symbol, or CFM" autocomplete="off" aria-controls="equation-results"><button id="equation-clear" type="button" hidden>Clear</button></div><span id="equation-count" class="equation-count" aria-live="polite"></span></div><div class="equation-category-tabs" role="tablist" aria-label="Equation category">${['All',...groups].map((group,index)=>`<button type="button" role="tab" data-equation-category="${escape(group)}" aria-selected="${index===0}" tabindex="${index===0?0:-1}" aria-controls="equation-results">${escape(groupLabels[group]||group)}<span>${group==='All'?equations.length:equations.filter(equation=>equation.group===group).length}</span></button>`).join('')}</div><div id="equation-results" class="equation-explorer-grid"><nav class="equation-navigation" aria-label="Equations"><div id="equation-list" class="equation-list"></div></nav><article id="equation-detail" class="equation-detail" aria-live="polite"></article></div><div id="equation-empty" class="equation-empty" hidden><p>No matching equations.</p><button type="button" id="equation-reset-search">Clear Filters</button></div><div class="equation-reference"><span>${escape(data.version)}</span><details><summary>Sources and calculation basis</summary><p>${escape(data.basis)}</p><div>${(data.sources||[]).filter(source=>/^https:\/\//.test(source.url)).map(source=>`<a href="${escape(source.url)}" target="_blank" rel="noopener">${escape(source.label)}</a>`).join('')}</div></details></div>`;
    const search = section.querySelector('#equation-search');
    const list = section.querySelector('#equation-list');
    const detail = section.querySelector('#equation-detail');
    function matches() {
      const tokens=state.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
      return equations.filter(equation=>{
        const text=JSON.stringify([equation.title,equation.group,equation.formula,equation.symbols,equation.note,equation.explanation,equation.use_when,equation.variables,equation.calculators]).toLocaleLowerCase();
        return (state.group==='All'||equation.group===state.group)&&tokens.every(token=>text.includes(token));
      });
    }
    function renderNavigation(focusId) {
      const filtered=matches();
      if(!filtered.some(equation=>equation.id===state.selected))state.selected=filtered[0]?.id || null;
      section.querySelector('#equation-count').textContent=`${filtered.length} ${filtered.length===1?'equation':'equations'}`;
      section.querySelector('#equation-clear').hidden=!state.query;
      section.querySelector('#equation-empty').hidden=filtered.length>0;
      section.querySelector('#equation-results').hidden=filtered.length===0;
      section.querySelectorAll('[data-equation-category]').forEach(button=>{const active=button.dataset.equationCategory===state.group;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
      list.innerHTML=filtered.map(equation=>`<button type="button" class="equation-nav-item" data-equation-id="${escape(equation.id)}" aria-pressed="${equation.id===state.selected}" aria-controls="equation-detail"><span>${escape(equation.title)}</span>${state.group==='All'?`<small>${escape(groupLabels[equation.group]||equation.group)}</small>`:''}</button>`).join('');
      if(focusId)list.querySelector(`[data-equation-id="${CSS.escape(focusId)}"]`)?.focus();
      renderDetail();
    }
    function variableRows(equation) {
      return (equation.variables||[]).map(variable=>`<tr><th scope="row"><code>${escape(variable.symbol)}</code></th><td>${escape(variable.description||variable.label)}</td><td>${escape(variable.unit)}</td></tr>`).join('');
    }
    function renderDetail() {
      calculationRevision++;
      const equation=equations.find(item=>item.id===state.selected);
      if(!equation){detail.replaceChildren();return;}
      const calculators=equation.calculators||[];
      if(!calculators.some(calculator=>calculator.id===state.calculator))state.calculator=calculators[0]?.id || null;
      detail.innerHTML=`<div id="equation-${escape(equation.id)}" class="equation-selected" tabindex="-1"><header class="equation-detail-header"><div><span class="equation-detail-category">${escape(groupLabels[equation.group]||equation.group)}</span><h3>${escape(equation.title)}</h3></div><button type="button" class="equation-copy" id="equation-copy">Copy Equation</button></header>${equation.explanation?`<p class="equation-explanation">${escape(equation.explanation)}</p>`:''}<div class="equation-formulas">${(equation.formula||[]).map(line=>`<p class="${/^(For |Solve )/.test(line)?'equation-formula-condition':''}">${escape(line)}</p>`).join('')}</div>${equation.unit_basis?`<p class="equation-unit-basis">${escape(equation.unit_basis)}</p>`:''}${calculators.length?`<section class="equation-calculator" aria-labelledby="equation-calculator-heading"><div class="equation-calculator-heading"><h4 id="equation-calculator-heading">Calculate</h4><span id="equation-calculator-unit"></span></div>${calculators.length>1?`<div class="equation-calculator-tabs" role="tablist" aria-label="Calculation">${calculators.map(calculator=>`<button type="button" role="tab" data-calculator-id="${escape(calculator.id)}" aria-selected="${calculator.id===state.calculator}" tabindex="${calculator.id===state.calculator?0:-1}">${escape(calculator.title)}</button>`).join('')}</div>`:''}<div id="equation-calculator-form"></div></section>`:''}<section class="equation-variables" aria-labelledby="equation-variables-heading"><h4 id="equation-variables-heading">Variables</h4>${equation.variables?.length?`<div class="equation-variable-table"><table><thead><tr><th scope="col">Symbol</th><th scope="col">Description</th><th scope="col">Unit</th></tr></thead><tbody>${variableRows(equation)}</tbody></table></div>`:`<p>${escape(equation.symbols)}</p>`}</section>${equation.use_when&&normalize(equation.use_when)!==normalize(equation.explanation)?`<section class="equation-use"><h4>When to Use</h4><p>${escape(equation.use_when)}</p></section>`:''}<section class="equation-assumptions"><h4>Assumptions and Conventions</h4><p>${escape(equation.note)}</p>${equation.sources?.length?`<div class="equation-detail-sources">${equation.sources.filter(source=>/^https:\/\//.test(source.url)).map(source=>`<a href="${escape(source.url)}" target="_blank" rel="noopener">${escape(source.label)}</a>`).join('')}</div>`:''}</section></div>`;
      detail.querySelector('#equation-copy').addEventListener('click',async event=>{
        const text=[equation.title,...equation.formula,equation.unit_basis||'',...(equation.variables||[]).map(variable=>`${variable.symbol}: ${variable.description} (${variable.unit})`),equation.note].filter(Boolean).join('\n');
        await copyText(text,event.currentTarget,'Copied');
      });
      detail.querySelectorAll('[data-calculator-id]').forEach(button=>button.addEventListener('click',()=>{state.calculator=button.dataset.calculatorId;renderCalculator(equation);updateCalculatorTabs();}));
      const calcTabs=detail.querySelector('.equation-calculator-tabs');
      if(calcTabs)bindTabKeys(calcTabs,'[data-calculator-id]',button=>{state.calculator=button.dataset.calculatorId;renderCalculator(equation);updateCalculatorTabs();});
      if(calculators.length)renderCalculator(equation);
    }
    function updateCalculatorTabs() {
      detail.querySelectorAll('[data-calculator-id]').forEach(button=>{const active=button.dataset.calculatorId===state.calculator;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
    }
    function renderCalculator(equation) {
      calculationRevision++;
      const calculator=equation.calculators.find(item=>item.id===state.calculator);
      if(!calculator)return;
      if(!calculatorValues.has(calculator.id))calculatorValues.set(calculator.id,{inputs:Object.fromEntries(calculator.inputs.map(input=>[input.key,input.default])),result:null});
      const saved=calculatorValues.get(calculator.id);
      const target=detail.querySelector('#equation-calculator-form');
      detail.querySelector('#equation-calculator-unit').textContent=`${calculator.unit_system} inputs`;
      target.innerHTML=`${calculator.formula&&!(equation.formula||[]).some(line=>normalize(line)===normalize(calculator.formula))?`<div class="equation-calculator-formula">${escape(calculator.formula)}</div>`:''}${calculator.assumptions?.length&&!normalize(equation.note).includes(normalize(calculator.assumptions[0]))?`<p class="equation-calculator-basis">${escape(calculator.assumptions[0])}</p>`:''}<form id="equation-input-form"><div class="equation-input-grid">${calculator.inputs.map((input,index)=>`<div class="equation-input"><label for="eq-value-${index}"><span>${escape(input.label)}</span><code>${escape(input.symbol)}</code></label><div class="equation-input-value"><input id="eq-value-${index}" type="number" step="any" required data-input-key="${escape(input.key)}" value="${escape(saved.inputs[input.key]??'')}" ${input.min!=null?`min="${input.min}"`:''} ${input.max!=null?`max="${input.max}"`:''} aria-describedby="eq-description-${index}"><span>${escape(input.unit)}</span></div><p id="eq-description-${index}">${escape(input.description)}</p></div>`).join('')}</div><div class="equation-calculate-actions"><button type="submit" class="equation-calculate-button">Calculate</button><button type="button" class="equation-reset-inputs">Reset Inputs</button><span class="equation-calculation-state" role="status"></span></div><div class="equation-calculation-error" role="alert" hidden></div></form><div class="equation-calculation-result" hidden></div>`;
      const form=target.querySelector('form');
      form.addEventListener('input',event=>{
        const key=event.target.dataset.inputKey;if(!key)return;
        saved.inputs[key]=event.target.value;saved.result=null;calculationRevision++;
        target.querySelector('.equation-calculation-result').hidden=true;
        target.querySelector('.equation-calculation-error').hidden=true;
        target.querySelector('.equation-calculation-state').textContent='';
        target.querySelector('.equation-calculate-button').disabled=false;
      });
      target.querySelector('.equation-reset-inputs').addEventListener('click',()=>{calculatorValues.delete(calculator.id);renderCalculator(equation);});
      form.addEventListener('submit',async event=>{
        event.preventDefault();if(!form.reportValidity())return;
        const revision=++calculationRevision;
        const inputValues=Object.fromEntries(calculator.inputs.map(input=>[input.key,Number(form.querySelector(`[data-input-key="${CSS.escape(input.key)}"]`).value)]));
        const button=target.querySelector('.equation-calculate-button');
        const status=target.querySelector('.equation-calculation-state');
        const error=target.querySelector('.equation-calculation-error');
        button.disabled=true;status.textContent='Calculating…';error.hidden=true;
        try {
          const response=await fetch('/api/equations/calculate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({calculator_id:calculator.id,inputs:inputValues})});
          const result=await response.json();
          if(!response.ok){const issue=result.detail||result.error||'Unable to calculate.';throw new Error(Array.isArray(issue)?issue.map(item=>item.msg||String(item)).join(' '):typeof issue==='string'?issue:JSON.stringify(issue));}
          if(revision!==calculationRevision)return;
          saved.inputs=inputValues;saved.result=result;renderCalculationResult(target,result,equation,calculator);status.textContent='Calculated';
        } catch(issue) {
          if(revision!==calculationRevision)return;
          error.textContent=issue.message;error.hidden=false;status.textContent='Check inputs';
        } finally {if(revision===calculationRevision)button.disabled=false;}
      });
      if(saved.result)renderCalculationResult(target,saved.result,equation,calculator);
    }
    function renderCalculationResult(target,result,equation,calculator) {
      const additionalAssumptions=(result.assumptions||[]).filter(assumption=>!normalize(equation.note).includes(normalize(assumption))&&normalize(assumption)!==normalize(calculator.assumptions?.[0]));
      const output=target.querySelector('.equation-calculation-result');
      output.hidden=false;
      output.innerHTML=`<div class="equation-result-heading"><h5>Results</h5><button type="button" class="equation-copy-result">Copy Results</button></div><div class="equation-result-values">${(result.results||[]).map(item=>`<div><span>${escape(item.label)}</span><output title="${escape(item.value)} ${escape(item.unit)}">${escape(number(item.value))}<small>${escape(item.unit)}</small></output></div>`).join('')}</div>${result.substitution?`<div class="equation-substitution"><span>Substitution</span><code>${escape(result.substitution)}</code></div>`:''}${additionalAssumptions.length?`<div class="equation-result-assumptions">${additionalAssumptions.map(assumption=>`<p>${escape(assumption)}</p>`).join('')}</div>`:''}`;
      output.querySelector('.equation-copy-result').addEventListener('click',async event=>{await copyText([result.title,result.formula,result.substitution,...result.results.map(item=>`${item.label}: ${item.value} ${item.unit}`),...(result.assumptions||[])].filter(Boolean).join('\n'),event.currentTarget,'Copied');});
    }
    async function copyText(text,button,success) {
      const original=button.textContent;
      try {await navigator.clipboard.writeText(text);button.textContent=success;}
      catch {button.textContent='Copy unavailable';}
      setTimeout(()=>{if(button.isConnected)button.textContent=original;},1800);
    }
    function selectEquation(id,{focusList=false,scroll=false,updateHash=true}={}) {
      if(!equations.some(equation=>equation.id===id))return;
      state.selected=id;renderNavigation(focusList?id:null);
      if(updateHash)history.replaceState(null,'',`#equation-${id}`);
      if(scroll)detail.querySelector('.equation-selected')?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    }
    list.addEventListener('click',event=>{const button=event.target.closest('[data-equation-id]');if(button)selectEquation(button.dataset.equationId,{scroll:matchMedia('(max-width: 760px)').matches});});
    list.addEventListener('keydown',event=>{
      if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
      const buttons=[...list.querySelectorAll('[data-equation-id]')],current=buttons.indexOf(document.activeElement);if(current<0)return;
      event.preventDefault();const index=event.key==='Home'?0:event.key==='End'?buttons.length-1:(current+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
      selectEquation(buttons[index].dataset.equationId,{focusList:true});
    });
    function selectCategory(button) {state.group=button.dataset.equationCategory;state.calculator=null;renderNavigation();}
    section.querySelectorAll('[data-equation-category]').forEach(button=>button.addEventListener('click',()=>selectCategory(button)));
    bindTabKeys(section.querySelector('.equation-category-tabs'),'[data-equation-category]',selectCategory);
    search.addEventListener('input',event=>{state.query=event.target.value;renderNavigation();});
    function clearFilters(){state.query='';state.group='All';search.value='';renderNavigation();search.focus();}
    section.querySelector('#equation-clear').addEventListener('click',()=>{state.query='';search.value='';renderNavigation();search.focus();});
    section.querySelector('#equation-reset-search').addEventListener('click',clearFilters);
    search.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();clearFilters();}});
    function revealEquation() {
      const id=/^#equation-([a-z0-9-]+)$/.exec(location.hash)?.[1];
      const equation=equations.find(item=>item.id===id);if(!equation)return;
      state.group=equation.group;state.query='';search.value='';
      let ancestor=section.parentElement;while(ancestor){if(ancestor.tagName==='DETAILS')ancestor.open=true;ancestor=ancestor.parentElement;}
      selectEquation(id,{scroll:true,updateHash:false});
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
  education.ready=fetch('/api/methodology').then(response=>{
    if(!response.ok)throw new Error('Equation reference unavailable.');return response.json();
  }).then(data=>{
    education.definitions=data.definitions;education.equations=data.equations;
    const section=document.getElementById('equations');if(section)buildExplorer(section,data);
    document.dispatchEvent(new CustomEvent('psychro-education-ready'));return data;
  }).catch(error=>{
    const section=document.getElementById('equations');
    if(section)section.innerHTML=`<p class="equation-error">${escape(error.message)} <a href="https://psychrometrics.github.io/psychrolib/api_docs.html" target="_blank" rel="noopener">PsychroLib reference</a></p>`;
    return null;
  });
})();
