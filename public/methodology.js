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
    const basis=calculator.input_basis,selectedBasis=basis?.options.find(option=>option.key===(saved.input_basis?.[basis.id]||basis.default));
    const effectiveness=calculator.effectiveness_basis,selectedEffectiveness=effectiveness?.options.find(option=>option.key===(saved.effectiveness_basis||effectiveness.default));
    let emittedEffectiveness=false;
    const fields=calculator.inputs.flatMap(original=>{
      if(effectiveness?.options.some(option=>option.fields.includes(original.key))){
        if(emittedEffectiveness)return[];
        emittedEffectiveness=true;
        return selectedEffectiveness.fields.map(key=>availableFields(calculator).find(field=>field.key===key));
      }
      const field=basis?.options.some(option=>option.field===original.key)?availableFields(calculator).find(item=>item.key===selectedBasis?.field)||original:original;
      const group=groups.find(item=>item.properties.some(property=>property.key===field.key));
      if(!group)return[field];
      if(emitted.has(group.id))return[];
      emitted.add(group.id);
      const stream=group.id==='entering'?'supply':group.id==='leaving'?'exhaust':null;
      const station=calculator.wheel_station_options?.[stream]?.find(option=>option.key===(saved.wheel_points?.[stream]||'inlet'));
      const activeGroup=station?{...group,label:station.label,wheel_stream:stream,properties:group.properties.map(field=>({...field,label:field.label.replace(/^(Outside air|Supply inlet|Return air(?: inlet)?) /,`${station.label} `)}))}:group;
      return(saved.state_properties?.[group.id]||group.default_properties).map((property,index)=>({
        ...activeGroup.properties.find(item=>item.property===property),state_group:activeGroup,property_index:index,
      }));
    });
    if(!calculator.wheel_station_options)return fields;
    // Keep each independently measured airflow next to its known air state.
    const ordered=fields.filter(field=>!['supply_airflow','exhaust_airflow'].includes(field.key));
    for(const [stream,key] of [['supply','supply_airflow'],['exhaust','exhaust_airflow']]){
      const flow=fields.find(field=>field.key===key),index=ordered.findIndex(field=>field.state_group?.wheel_stream===stream&&field.property_index===1);
      const point=calculator.wheel_station_options[stream].find(option=>option.key===(saved.wheel_points?.[stream]||'inlet'));
      if(flow&&index>=0)ordered.splice(index+1,0,{...flow,label:`${point.label} airflow`,role:'Actual airflow at the selected known station',description:'Actual volume at the selected known station, not standardized airflow.',explanation:'Measured volume at this selected air state. Each stream is converted independently to dry-air mass flow using its own density and pressure.'});
    }
    return ordered;
  }
  function availableFields(calculator) {
    return[...new Map([...calculator.inputs,...(calculator.optional_inputs||[]),...(calculator.state_groups||[]).flatMap(group=>group.properties),
      ...(calculator.solve_for_options||[]).flatMap(option=>option.inputs)].map(field=>[field.key,field])).values()];
  }
  function selectedFormula(calculator,saved) {return selectedSolveOption(calculator,saved)?.formula||calculator.effectiveness_basis?.options.find(option=>option.key===(saved.effectiveness_basis||calculator.effectiveness_basis.default))?.formula||calculator.formula;}
  function requestPayload(calculator,saved) {
    const fields=activeFields(calculator,saved);
    return{calculator_id:calculator.id,inputs:Object.fromEntries(fields.map(field=>[field.key,Number(saved.inputs[field.key])])),
      input_units:Object.fromEntries(fields.map(field=>[field.key,saved.input_units[field.key]])),
      ...(calculator.solve_for_options?.length?{solve_for:saved.solve_for||calculator.default_solve_for}:{}),
      ...(calculator.wheel_station_options?{wheel_points:{supply:saved.wheel_points?.supply||'inlet',exhaust:saved.wheel_points?.exhaust||'inlet'}}:{}),
      ...(['SI','IP'].includes(saved.diagram_units)?{diagram_units:saved.diagram_units}:{})};
  }
  const record=value=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
  const fieldUnits=field=>field.units?.length?field.units:[field.unit];
  function shareState(calculator,saved) {
    const fields=activeFields(calculator,saved);
    return {id:calculator.id,
      inputs:Object.fromEntries(fields.map(field=>[field.key,saved.inputs[field.key]??''])),
      input_units:Object.fromEntries(fields.map(field=>[field.key,saved.input_units[field.key]])),
      output_units:{...saved.output_units},output_system:saved.output_system,
      ...(calculator.solve_for_options?.length?{solve_for:saved.solve_for||calculator.default_solve_for}:{}),
      ...(calculator.wheel_station_options?{wheel_points:{supply:saved.wheel_points?.supply||'inlet',exhaust:saved.wheel_points?.exhaust||'inlet'}}:{}),
      state_pairs:Object.fromEntries((calculator.state_groups||[]).map(group=>[group.id,[...(saved.state_properties?.[group.id]||group.default_properties)]]))};
  }
  // URL data must be checked in full before changing the selected calculator or
  // any retained values. Result-specific output units are also checked by the
  // result renderer against the server's metadata when the calculation returns.
  function validatePrefill(calculator,options={},allowedOutputUnits=new Set()) {
    if(!record(options))throw new Error('The calculator received invalid saved inputs.');
    const {inputs,input_units={},system,solve_for,state_pairs,output_units,output_system}=options;
    if(options.id!=null&&options.id!==calculator.id)throw new Error('That calculator is unavailable.');
    for(const value of [system,output_system])if(value!=null&&!['IP','SI'].includes(value))throw new Error('Unsupported calculator unit system.');
    for(const value of [inputs,input_units,state_pairs,output_units])if(value!=null&&!record(value))throw new Error('The calculator received invalid saved inputs.');
    if(solve_for!=null&&!calculator.solve_for_options?.some(option=>option.key===solve_for))throw new Error('That calculation target is unavailable.');
    const configuration={solve_for:solve_for||calculator.default_solve_for,state_properties:{}};
    if(options.wheel_points!=null){
      if(!calculator.wheel_station_options||!record(options.wheel_points)||Object.keys(options.wheel_points).some(key=>!['supply','exhaust'].includes(key))||Object.entries(options.wheel_points).some(([stream,key])=>!calculator.wheel_station_options[stream]?.some(option=>option.key===key)))throw new Error('Choose a valid known station for each wheel stream.');
      configuration.wheel_points={...options.wheel_points};
    }
    const groups=calculator.state_groups||[];
    if(state_pairs&&Object.keys(state_pairs).some(key=>!groups.some(group=>group.id===key)))throw new Error('The calculator received an unknown air state.');
    for(const group of groups){
      const supplied=inputs?group.properties.filter(field=>Object.hasOwn(inputs,field.key)):[];
      const hasExplicit=Boolean(state_pairs&&Object.hasOwn(state_pairs,group.id)),explicit=state_pairs?.[group.id];
      if(supplied.length&&supplied.length!==2)throw new Error(`Choose two known properties for ${group.label}.`);
      const pair=hasExplicit?explicit:supplied.map(field=>field.property);
      if(hasExplicit||supplied.length){
        if(!Array.isArray(pair)||pair.length!==2||pair.some(property=>!group.properties.some(field=>field.property===property))||!independentPair(...pair))throw new Error(`Choose two independent properties for ${group.label}.`);
        if(hasExplicit&&supplied.length&&supplied.some(field=>!pair.includes(field.property)))throw new Error(`The saved inputs do not match the known properties for ${group.label}.`);
        configuration.state_properties[group.id]=[...pair];
      }
    }
    const basis=calculator.input_basis;
    if(basis&&inputs){
      const selected=basis.options.filter(option=>Object.hasOwn(inputs,option.field));
      if(selected.length>1)throw new Error('Choose one purge input basis.');
      if(selected.length)configuration.input_basis={[basis.id]:selected[0].key};
    }
    const effectiveness=calculator.effectiveness_basis;
    if(effectiveness&&inputs){
      const selected=effectiveness.options.filter(option=>option.fields.some(key=>Object.hasOwn(inputs,key)));
      if(selected.length>1)throw new Error('Choose total effectiveness or separate sensible and latent effectiveness.');
      if(selected.length)configuration.effectiveness_basis=selected[0].key;
    }
    const fields=activeFields(calculator,configuration);
    if(inputs&&Object.keys(inputs).some(key=>!fields.some(field=>field.key===key)))throw new Error('The calculator received an unknown input.');
    if(Object.keys(input_units).some(key=>!fields.some(field=>field.key===key)))throw new Error('The calculator received an unknown input unit.');
    for(const field of fields){
      if(Object.hasOwn(input_units,field.key)&&!fieldUnits(field).includes(input_units[field.key]))throw new Error(`Unsupported unit for ${field.label}.`);
      const raw=inputs?.[field.key];
      if(raw!=null&&raw!==''&&(!['number','string'].includes(typeof raw)||String(raw).trim()===''||!Number.isFinite(Number(raw))))throw new Error(`Invalid value for ${field.label}.`);
    }
    for(const [key,value] of Object.entries(output_units||{})){
      if(!/^[a-z][a-z0-9_]{0,79}$/.test(key)||typeof value!=='string'||!allowedOutputUnits.has(value))throw new Error('Unsupported calculator result unit.');
    }
    return {configuration,fields};
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={independentPair,activeFields,availableFields,selectedFormula,requestPayload,shareState,validatePrefill};return;}
  const education=window.PsychroEducation={definitions:{},equations:[],ready:null};
  const {number,inputText}=window.PsychroEquationFormat;
  const {displayedResults,groupResults,conversionPresentation,sameUnit}=window.PsychroEquationResults;
  const normalize=value=>String(value||'').replace(/\s+/g,' ').trim();
  function buildExplorer(section,data) {
    const equations=data.equations;
    const entries=equations.flatMap(equation=>(equation.calculators||[]).map(calculator=>({equation,calculator})));
    const entryById=new Map(entries.map(entry=>[entry.calculator.id,entry]));
    const commonIds=['hvac-sensible-cfm','hvac-total-cfm','hvac-latent-cfm','actual-cfm-heat-loads','hvac-water-gpm','hvac-water-tons','hydronic-fluid-heat'].filter(id=>entryById.has(id));
    const groups=[...new Set(entries.map(entry=>entry.equation.group))];
    const groupLabels={'Air properties':'Air Properties','Pressure and saturation':'Pressure','Energy and moisture':'Heat & Moisture','Process models':'Processes','Units and conventions':'Units','Practical HVAC':'HVAC','Water and hydronics':'Water'};
    const state={group:commonIds.length?'Common':'All',query:'',selected:commonIds[0]||entries[0]?.calculator.id,preferredSystem:'IP'};
    const calculatorValues=new Map();
    let calculationRevision=0,solveRevision=0,debounce=null,activeRequest=null,equationChart=null;
    const mobileLayout=matchMedia('(max-width: 800px)');
    function arrangeCalculator(){
      const live=detail.querySelector('.equation-live'),calculator=detail.querySelector('.equation-calculator');
      if(live&&calculator){if(mobileLayout.matches)calculator.after(live);else calculator.before(live);}
    }
    mobileLayout.addEventListener('change',arrangeCalculator);
    section.classList.add('equation-section','equation-explorer','calculator-explorer');
    const displayTitle=calculator=>calculator.id==='actual-cfm-heat-loads'?'Heat loads from air states':calculator.title.replace(/^(Sensible heat|Total heat|Latent heat|Water heat|Water tonnage|Liquid heat): .+$/, '$1');
    const categoryCount=group=>group==='Common'?commonIds.length:group==='All'?entries.length:entries.filter(entry=>entry.equation.group===group).length;
    section.innerHTML=`<div class="equation-toolbar"><div class="equation-searchbar"><label class="sr-only" for="equation-search">Find a calculator</label><div class="equation-search-control"><input id="equation-search" type="search" placeholder="Find a calculator…" autocomplete="off" aria-controls="equation-results"><button id="equation-clear" type="button" hidden>Clear</button></div></div><div class="equation-category-tabs" role="tablist" aria-label="Calculator category">${[...(commonIds.length?['Common']:[]),'All',...groups].map(group=>`<button type="button" role="tab" data-equation-category="${escape(group)}" aria-selected="${group===state.group}" tabindex="${group===state.group?0:-1}" aria-controls="equation-results">${escape(groupLabels[group]||group)}<span>${categoryCount(group)}</span></button>`).join('')}</div></div><div id="equation-results" class="equation-explorer-grid"><nav class="equation-navigation" aria-label="Calculators"><div class="equation-navigation-heading"><span>Calculators</span><span id="equation-count" class="equation-count" aria-live="polite"></span></div><label class="equation-mobile-picker" for="equation-picker">Calculator<select id="equation-picker" aria-controls="equation-detail"></select></label><div id="equation-list" class="equation-list"></div></nav><article id="equation-detail" class="equation-detail" aria-live="polite"></article></div><div id="equation-empty" class="equation-empty" hidden><p>No matching calculators.</p><button type="button" id="equation-reset-search">Clear Filters</button></div><div class="equation-reference"><span>${escape(data.version)}</span><details><summary>Sources and calculation basis</summary><p>${escape(data.basis)}</p><div>${(data.sources||[]).filter(source=>/^https:\/\//.test(source.url)).map(source=>`<a href="${escape(source.url)}" target="_blank" rel="noopener">${escape(source.label)}</a>`).join('')}</div></details></div>`;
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
      if(state.group==='Common')filtered.sort((a,b)=>commonIds.indexOf(a.calculator.id)-commonIds.indexOf(b.calculator.id));
      if(!filtered.some(entry=>entry.calculator.id===state.selected))state.selected=filtered[0]?.calculator.id||null;
      section.querySelector('#equation-count').textContent=`${filtered.length} ${filtered.length===1?'calculator':'calculators'}`;
      section.querySelector('#equation-clear').hidden=!state.query;
      section.querySelector('#equation-empty').hidden=filtered.length>0;
      section.querySelector('#equation-results').hidden=filtered.length===0;
      section.querySelectorAll('[data-equation-category]').forEach(button=>{const active=button.dataset.equationCategory===state.group;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
      list.innerHTML=filtered.map(({equation,calculator})=>`<button type="button" class="equation-nav-item" data-calculator-id="${escape(calculator.id)}" data-equation-id="${escape(equation.id)}" aria-pressed="${calculator.id===state.selected}" aria-controls="equation-detail"><span>${escape(displayTitle(calculator))}</span>${state.group==='All'?`<small>${escape(groupLabels[equation.group]||equation.group)}</small>`:''}</button>`).join('');
      section.querySelector('#equation-picker').innerHTML=filtered.map(({calculator})=>`<option value="${escape(calculator.id)}" ${calculator.id===state.selected?'selected':''}>${escape(displayTitle(calculator))}</option>`).join('');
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
      const saved={inputs:{},input_units:{},native_values:{},output_units:{...retainedOutputUnits},output_system:outputSystem||state.preferredSystem,
        state_properties:Object.fromEntries((calculator.state_groups||[]).map(group=>[group.id,[...(configuration.state_properties?.[group.id]||group.default_properties)]])),
        input_basis:{...configuration.input_basis},effectiveness_basis:configuration.effectiveness_basis||calculator.effectiveness_basis?.default,
        wheel_points:{...configuration.wheel_points},solve_for:configuration.solve_for||calculator.default_solve_for,diagram_units:outputSystem||state.preferredSystem,result:null,signature:null};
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
    async function changeInputBasis(entry,key) {
      const saved=calculatorValues.get(entry.calculator.id),basis=entry.calculator.input_basis;
      const selected=basis?.options.find(option=>option.key===key);
      if(!selected)return;
      const previous=basis.options.find(option=>option.key===(saved.input_basis?.[basis.id]||basis.default));
      const field=availableFields(entry.calculator).find(item=>item.key===selected.field);
      let nativeValue=0;
      if(saved.native_values[previous.field]!==0){
        const signature=requestSignature(entry.calculator,saved),revision=++solveRevision;
        clearTimeout(debounce);await calculate(entry);
        if(revision!==solveRevision||state.selected!==entry.calculator.id||calculatorValues.get(entry.calculator.id)!==saved)return;
        if(requestSignature(entry.calculator,saved)!==signature){
          const select=detail.querySelector('[data-input-basis]');
          if(select)select.value=saved.input_basis?.[basis.id]||basis.default;
          return;
        }
        const row=saved.result?.results.find(item=>item.key===field.key);
        if(!row){detail.querySelector('[data-input-basis]').value=previous.key;return;}
        nativeValue=Number.isFinite(row.native_value)?toNative(field,row.native_value,row.native_unit||field.unit):toNative(field,row.value,row.unit);
      }
      saved.input_basis={...saved.input_basis,[basis.id]:key};setKnownValue(saved,field,nativeValue);
      invalidate(entry);renderCalculator(entry);detail.querySelector('[data-input-basis]')?.focus();
    }
    function changeEffectivenessBasis(entry,key) {
      const saved=calculatorValues.get(entry.calculator.id),basis=entry.calculator.effectiveness_basis;
      const selected=basis?.options.find(option=>option.key===key);
      if(!selected)return;
      saved.effectiveness_basis=key;
      for(const field of availableFields(entry.calculator).filter(field=>selected.fields.includes(field.key))){
        if(!Object.hasOwn(saved.inputs,field.key))setKnownValue(saved,field,field.default);
      }
      invalidate(entry);renderCalculator(entry);detail.querySelector('[data-effectiveness-basis]')?.focus();
    }
    async function changeWheelPoint(entry,stream,key) {
      const calculator=entry.calculator,saved=calculatorValues.get(calculator.id);
      if(!calculator.wheel_station_options?.[stream]?.some(option=>option.key===key))return;
      const signature=requestSignature(calculator,saved),revision=++solveRevision;
      clearTimeout(debounce);debounce=null;
      if(!saved.result)await calculate(entry);
      if(revision!==solveRevision||state.selected!==calculator.id||calculatorValues.get(calculator.id)!==saved)return;
      const select=detail.querySelector(`[data-wheel-point="${stream}"]`);
      if(select?.value!==key)return;
      if(requestSignature(calculator,saved)!==signature){select.value=saved.wheel_points?.[stream]||'inlet';return;}
      const station=stream==='supply'?(key==='inlet'?'outside_air':'supply_outlet'):(key==='inlet'?'return_air':'exhaust_outlet');
      const resolved=saved.result?.wheel_states?.[station],airflow=saved.result?.wheel_airflows?.[station];
      saved.wheel_points={...saved.wheel_points,[stream]:key};
      for(const field of activeFields(calculator,saved)){
        if(field.state_group?.wheel_stream===stream)setKnownValue(saved,field,resolved?.[field.property]);
        if(field.key===(stream==='supply'?'supply_airflow':'exhaust_airflow'))setKnownValue(saved,field,airflow);
      }
      invalidate(entry);renderCalculator(entry);detail.querySelector(`[data-wheel-point="${stream}"]`)?.focus();
    }
    async function changeSolveFor(entry,key) {
      const saved=calculatorValues.get(entry.calculator.id),option=entry.calculator.solve_for_options.find(item=>item.key===key);
      if(!option)return;
      const revision=++solveRevision;
      if(!saved.result){
        // Finish a pending calculation before making its unknown a known input.
        const signature=requestSignature(entry.calculator,saved);
        clearTimeout(debounce);debounce=null;
        await calculate(entry);
        if(revision!==solveRevision||state.selected!==entry.calculator.id||calculatorValues.get(entry.calculator.id)!==saved)return;
        const select=detail.querySelector('[data-solve-for]');
        if(select?.value!==key)return;
        if(requestSignature(entry.calculator,saved)!==signature){select.value=saved.solve_for;return;}
      }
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
      equationChart?.destroy();equationChart=null;
      const entry=entryById.get(state.selected);
      detail.dataset.calculatorId=state.selected||'';
      if(!entry){detail.replaceChildren();return;}
      const{equation,calculator}=entry;
      if(!calculatorValues.has(calculator.id))calculatorValues.set(calculator.id,initialValues(calculator));
      const referenceLines=(equation.formula||[]).filter(line=>normalize(line)!==normalize(calculator.formula));
      detail.innerHTML=`<div id="calculator-${escape(calculator.id)}" class="equation-selected" tabindex="-1">
        <header class="equation-detail-header"><div><span class="equation-detail-category">${escape(groupLabels[equation.group]||equation.group)}</span><h3>${escape(displayTitle(calculator))}</h3></div>${calculator.approximate?`<span class="equation-approximation">${escape(calculator.approximation_label||'Standard-air estimate')}</span>`:''}</header>
        <section id="equation-process-visuals" class="process-visuals" aria-label="Live process diagram" hidden></section>
        <section id="equation-psychrometric-chart-section" class="equation-psychrometric-chart" aria-label="Calculated air streams on the psychrometric chart" hidden><h4>Psychrometric chart</h4><p data-chart-streams>Calculated air states and process paths.</p><div id="equation-psychrometric-chart"></div></section>
        <section class="equation-live" aria-labelledby="equation-live-heading"><div class="equation-live-heading"><h4 id="equation-live-heading">Live Equation</h4><span>${calculator.method==='unit_conversion'?'Selected input and result units':`Formula units: ${escape(calculator.unit_system)}`}</span><button type="button" class="equation-copy" id="equation-copy">Copy Equation</button></div><code data-active-formula>${escape(calculator.formula)}</code><code class="equation-live-substitution" data-live-substitution hidden></code><p class="equation-live-status" data-live-status role="status">Enter values to complete the equation.</p></section>
        <section class="equation-calculator" aria-labelledby="equation-calculator-heading"><div id="equation-calculator-form"></div></section>
        <details id="equation-${escape(equation.id)}" class="equation-reference-detail"><summary>Variables, Assumptions & Sources</summary><div class="equation-reference-content">
        <div class="equation-native-basis">${calculator.method==='unit_conversion'?'The live equation uses your selected input and result units.':`Inputs are converted to ${escape(calculator.unit_system)} formula units before calculation.`}${calculator.state_groups?.length?' The selected properties determine each air state before this relation is evaluated.':''}</div>
        ${referenceLines.length?`<div class="equation-related-relations"><h5>Related Reference Relations</h5><p class="equation-native-basis">${escape(equation.unit_basis)}</p><div class="equation-formulas">${referenceLines.map(line=>`<p class="${/^(For |Solve )/.test(line)?'equation-formula-condition':''}">${escape(line)}</p>`).join('')}</div></div>`:''}
        <section class="equation-variables" aria-labelledby="equation-variables-heading"><h4 id="equation-variables-heading">Variable Definitions</h4>${equation.variables?.length?`<div class="equation-variable-table"><table><thead><tr><th scope="col">Symbol</th><th scope="col">Description</th><th scope="col">Reference Unit</th></tr></thead><tbody>${variableRows(equation)}</tbody></table></div>`:`<p>${escape(equation.symbols)}</p>`}</section>
        ${calculator.use_when||equation.use_when?`<section class="equation-use"><h4>When to Use</h4><p>${escape(calculator.use_when||equation.use_when)}</p></section>`:''}
        <section class="equation-assumptions"><h4>Assumptions and Conventions</h4><p>${escape(equation.note)}</p>${(calculator.assumptions||[]).filter(assumption=>!normalize(equation.note).includes(normalize(assumption))).map(assumption=>`<p>${escape(assumption)}</p>`).join('')}${(equation.sources||calculator.sources)?.length?`<div class="equation-detail-sources">${(equation.sources||calculator.sources).filter(source=>/^https:\/\//.test(source.url)).map(source=>`<a href="${escape(source.url)}" target="_blank" rel="noopener">${escape(source.label)}</a>`).join('')}</div>`:''}</section></div></details></div>`;
      arrangeCalculator();
      detail.querySelector('#equation-copy').addEventListener('click',async event=>{
        const saved=calculatorValues.get(calculator.id),converting=calculator.method==='unit_conversion';
        await copyText([calculator.title,converting?'Conversion formula':`Calculator formula (${calculator.unit_system})`,
          detail.querySelector('[data-active-formula]').textContent,detail.querySelector('[data-live-substitution]').textContent,
          converting?'Calculator inputs':'Calculator inputs (native units)',
          ...activeFields(calculator,saved).map(field=>`${field.symbol}: ${field.description} (${converting?saved.input_units[field.key]:field.unit})`),
          ...(referenceLines.length?['Related reference relations',equation.unit_basis||'',...referenceLines]:[]),'Reference variables',
          ...(equation.variables||[]).map(variable=>`${variable.symbol}: ${variable.description} (${variable.unit})`),equation.note].filter(Boolean).join('\n'),event.currentTarget,'Copied');
      });
      renderCalculator(entry);
    }
    const isEfficiency = field => ['sensible_effectiveness','latent_effectiveness','total_effectiveness','efficiency'].includes(field.key);
    const efficiencyLabel = field => field.key==='sensible_effectiveness'?'Sensible wheel efficiency':field.key==='latent_effectiveness'?'Latent wheel efficiency':field.label;
    function efficiencySlider(field,saved) {
      const value=saved.native_values[field.key],percent=Number.isFinite(value)?value*100:0;
      return `<div class="efficiency-slider-row"><input type="range" min="0" max="100" step="0.1" value="${escape(percent)}" data-efficiency-slider="${escape(field.key)}" aria-label="${escape(efficiencyLabel(field))} percent" aria-valuetext="${escape(number(percent))}%"><output data-efficiency-percent="${escape(field.key)}">${escape(number(percent))}%</output></div><div class="efficiency-scale"><span>0%</span><span>100%</span></div>`;
    }
    function syncEfficiency(field,saved) {
      if(!isEfficiency(field))return;
      const slider=detail.querySelector(`[data-efficiency-slider="${CSS.escape(field.key)}"]`),output=detail.querySelector(`[data-efficiency-percent="${CSS.escape(field.key)}"]`);
      const value=saved.native_values[field.key],valid=value!=null&&Number.isFinite(value)&&value>=0&&value<=1;
      if(slider&&valid){slider.value=String(value*100);slider.setAttribute('aria-valuetext',`${number(value*100)}%`);}
      if(output)output.textContent=valid?`${number(value*100)}%`:'Check value';
    }
    function renderCalculator(entry) {
      const{calculator}=entry;
      const saved=calculatorValues.get(calculator.id),target=detail.querySelector('#equation-calculator-form'),fields=activeFields(calculator,saved);
      closeHelp();
      detail.querySelector('[data-active-formula]').textContent=selectedFormula(calculator,saved);
      updateLiveEquation();
      target.innerHTML=`<form id="equation-input-form" novalidate><div class="equation-calculator-heading"><h4 id="equation-calculator-heading">Inputs</h4><div class="equation-unit-presets" role="group" aria-label="Preferred field units"><button type="button" data-equation-unit-system="IP">°F / IP</button><button type="button" data-equation-unit-system="SI">°C / SI</button></div></div>${calculator.solve_for_options?.length?`<div class="equation-solve-control"><label for="equation-solve-for">Solve for</label><select id="equation-solve-for" data-solve-for>${calculator.solve_for_options.map(option=>`<option value="${escape(option.key)}" ${option.key===saved.solve_for?'selected':''}>${escape(option.label)}</option>`).join('')}</select></div>`:''}<div class="equation-input-grid">${fields.map((field,index)=>{
        const selected=saved.input_units[field.key],bounds=constraints(field,selected),group=field.state_group,label=efficiencyLabel(field);
        const stream=group?.wheel_stream;
        const stationControl=stream?`<label for="equation-wheel-${stream}">${stream==='supply'?'Outside / supply stream':'Return / exhaust stream'}: known point</label><select id="equation-wheel-${stream}" data-wheel-point="${stream}" aria-label="${stream==='supply'?'Outside / supply':'Return / exhaust'} known point">${calculator.wheel_station_options[stream].map(option=>`<option value="${escape(option.key)}"${option.key===(saved.wheel_points?.[stream]||'inlet')?' selected':''}>${escape(option.label)}</option>`).join('')}</select>`:'';
        const groupTitle=group&&field.property_index===0?`<div class="equation-state-heading${stream?' equation-wheel-station':''}">${stationControl||`<strong>${escape(group.label)}</strong>`}<span>Choose two independent properties.${stream?' Airflow is measured at this point.':''}</span></div>`:'';
        const effectiveness=calculator.effectiveness_basis;
        const firstEfficiency=fields.find(item=>isEfficiency(item));
        const effectivenessControl=field===firstEfficiency&&['dry-wheel','enthalpy-wheel'].includes(calculator.id)?`<div class="equation-state-heading equation-wheel-effectiveness">${effectiveness?`<label for="equation-effectiveness-basis">Effectiveness input</label><select id="equation-effectiveness-basis" data-effectiveness-basis>${effectiveness.options.map(option=>`<option value="${escape(option.key)}"${option.key===(saved.effectiveness_basis||effectiveness.default)?' selected':''}>${escape(option.label)}</option>`).join('')}</select>`:'<strong>Sensible effectiveness</strong>'}<span>${saved.effectiveness_basis==='total'?'Enthalpy-based estimate. Uses the same effectiveness for moisture transfer to estimate both outlet states.':'Operating effectiveness at these airflows.'}</span></div>`:'';
        const propertySelect=group?`<label for="eq-property-${index}" class="equation-property-label">Known property ${field.property_index+1}</label><select id="eq-property-${index}" class="equation-property-select" data-state-group="${escape(group.id)}" data-property-index="${field.property_index}" aria-label="${escape(group.label)} known property ${field.property_index+1}">${group.properties.map(option=>`<option value="${escape(option.property)}" ${option.property===field.property?'selected':''} ${independentPair(option.property,saved.state_properties[group.id][1-field.property_index])?'':'disabled'}>${escape(option.label)}</option>`).join('')}</select>`:'';
        const basis=calculator.input_basis,basisControl=basis?.options.some(option=>option.field===field.key)?`<div class="equation-state-heading equation-purge-heading"><label for="equation-input-basis">${escape(basis.label)}</label><select id="equation-input-basis" data-input-basis aria-label="${escape(basis.label)}">${basis.options.map(option=>`<option value="${escape(option.key)}"${option.key===(saved.input_basis?.[basis.id]||basis.default)?' selected':''}>${escape(option.label)}</option>`).join('')}</select><span>Allowance at the supply outlet. Use 0 for no purge.</span></div>`:'';
        return`${groupTitle}${effectivenessControl}${basisControl}<div class="equation-input${group?' equation-state-input':''}${isEfficiency(field)?' equation-efficiency':''}">${propertySelect}<div class="equation-input-label-row"><label for="eq-value-${index}"><span>${escape(label)}</span><code>${escape(field.symbol)}</code></label><button type="button" class="equation-input-help" data-help-title="${escape(label)}" data-help-explanation="${escape(field.explanation||field.description)}" aria-label="What is ${escape(label.toLowerCase())}?" aria-expanded="false" aria-controls="equation-definition-popover"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#i-info"/></svg></button></div><div class="equation-input-value"><input id="eq-value-${index}" type="number" step="any" inputmode="decimal" data-input-key="${escape(field.key)}" aria-label="${escape(label)}" value="${escape(inputText(saved.inputs[field.key]))}" ${bounds.min!=null?`min="${bounds.min}"`:''} ${bounds.max!=null?`max="${bounds.max}"`:''} aria-describedby="eq-description-${index} eq-error-${index}"><select data-input-unit="${escape(field.key)}" aria-label="${escape(label)} unit" title="${escape(selected)}">${choices(field).map(unit=>`<option value="${escape(unit)}" ${unit===selected?'selected':''}>${escape(unit)}</option>`).join('')}</select></div>${isEfficiency(field)?efficiencySlider(field,saved):''}${field.role&&normalize(field.role)!==normalize(field.label)?`<p class="equation-input-role">${escape(field.role)}</p>`:''}<p id="eq-description-${index}" class="sr-only">${escape(field.description)}</p><p id="eq-error-${index}" class="equation-input-error" hidden></p></div>`;
      }).join('')}</div><div class="equation-calculate-actions"><button type="button" class="equation-reset-inputs">Reset Inputs</button><span class="equation-calculation-state" role="status"></span></div><div class="equation-calculation-error" role="alert" hidden></div></form><div class="equation-calculation-result" hidden></div>`;
      const form=target.querySelector('form');
      form.addEventListener('submit',event=>{event.preventDefault();schedule(entry,0);});
      form.addEventListener('input',event=>{
        const sliderKey=event.target.dataset.efficiencySlider,key=sliderKey||event.target.dataset.inputKey;if(!key)return;
        const field=fields.find(input=>input.key===key);
        if(sliderKey){
          saved.native_values[key]=Number(event.target.value)/100;saved.inputs[key]=fromNative(field,saved.native_values[key],saved.input_units[key]);
          target.querySelector(`[data-input-key="${CSS.escape(key)}"]`).value=inputText(saved.inputs[key]);
        }else{
          const value=event.target.value;saved.inputs[key]=value;saved.native_values[key]=value.trim()!==''&&Number.isFinite(Number(value))?toNative(field,value,saved.input_units[key]):null;
        }
        syncEfficiency(field,saved);invalidate(entry);schedule(entry,sliderKey?150:300);
      });
      form.addEventListener('focusout',event=>{
        const key=event.target.dataset.inputKey;if(!key)return;
        event.target.value=inputText(saved.inputs[key]);
      });
      form.addEventListener('change',event=>{
        if(event.target.matches('[data-effectiveness-basis]')){changeEffectivenessBasis(entry,event.target.value);return;}
        if(event.target.dataset.wheelPoint){changeWheelPoint(entry,event.target.dataset.wheelPoint,event.target.value);return;}
        if(event.target.matches('[data-input-basis]')){changeInputBasis(entry,event.target.value);return;}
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
        saved.output_system=state.preferredSystem;saved.diagram_units=state.preferredSystem;saved.output_units={};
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
      if(saved.input_units[field.key]!==unit){
        for(const row of saved.result?.results||[]){
          if(row.conversion_input===field.key&&sameUnit(row,saved.output_units[row.key],unit))delete saved.output_units[row.key];
        }
      }
      saved.input_units[field.key]=unit;
      if(saved.native_values[field.key]!=null)saved.inputs[field.key]=fromNative(field,saved.native_values[field.key],unit);
      const input=detail.querySelector(`[data-input-key="${CSS.escape(field.key)}"]`),select=detail.querySelector(`[data-input-unit="${CSS.escape(field.key)}"]`);
      input.value=inputText(saved.inputs[field.key]);select.value=unit;select.title=unit;
      const bounds=constraints(field,unit);
      for(const key of ['min','max']){if(bounds[key]!=null)input.setAttribute(key,String(bounds[key]));else input.removeAttribute(key);}
      syncEfficiency(field,saved);updateUnitPresetState(entry);
    }
    function updateUnitPresetState(entry) {
      const saved=calculatorValues.get(entry.calculator.id);
      const results=saved.result?displayedResults(saved.result,saved):[];
      detail.querySelectorAll('[data-equation-unit-system]').forEach(button=>{
        const system=button.dataset.equationUnitSystem;
        const selected=activeFields(entry.calculator,saved).every(field=>saved.input_units[field.key]===preferredUnit(field,system))&&results.filter(row=>!row.conversion_input&&!row.equivalent_to).every(row=>row.unit===preferredUnit(row,system));
        button.setAttribute('aria-pressed',String(selected));
      });
    }
    function invalidate(entry) {
      cancelCalculation();
      const saved=calculatorValues.get(entry.calculator.id);saved.result=null;saved.signature=null;
      detail.querySelector('.equation-calculation-result').hidden=true;
      equationChart?.destroy();equationChart=null;
      const chartSection=detail.querySelector('#equation-psychrometric-chart-section');if(chartSection)chartSection.hidden=true;
      detail.querySelector('.equation-calculation-error').hidden=true;
      detail.querySelector('.equation-calculation-state').textContent='';
      updateLiveEquation('Updating equation…');
      window.PsychroProcessVisuals?.setStatus(detail.querySelector('#equation-process-visuals'),'Updating process…');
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
          if(field.exclusiveMax&&bounds.max!=null&&value>=bounds.max){message=`Use less than ${number(bounds.max)} ${unit}.`;}
          else if(bounds.min!=null&&value<bounds.min-tolerance||bounds.max!=null&&value>bounds.max+tolerance){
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
      if(!validate(entry)){status.textContent='Check inputs';updateLiveEquation('Complete the inputs to see the equation.');window.PsychroProcessVisuals?.setStatus(detail.querySelector('#equation-process-visuals'),'Check inputs',{error:true});return;}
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
        error.textContent=issue.message;error.hidden=false;status.textContent='Check inputs';updateLiveEquation('Check the inputs to complete the equation.');
        window.PsychroProcessVisuals?.setStatus(detail.querySelector('#equation-process-visuals'),'Check inputs',{error:true});
      } finally {if(activeRequest===controller)activeRequest=null;}
    }
    function updateLiveEquation(message='Calculating…',result=null) {
      const substitution=detail.querySelector('[data-live-substitution]'),status=detail.querySelector('[data-live-status]');
      const calculator=entryById.get(state.selected)?.calculator,saved=calculatorValues.get(state.selected);
      const presentation=result&&conversionPresentation(calculator,result,saved,displayedResults(result,saved),number,inputText);
      detail.querySelector('[data-active-formula]').textContent=presentation?.formula||(calculator.method==='unit_conversion'?'':selectedFormula(calculator,saved));
      substitution.hidden=!result?.substitution;
      substitution.textContent=presentation?.substitution||result?.substitution||'';
      status.hidden=Boolean(result?.substitution);status.textContent=message;
    }
    function renderCalculationResult(target,result) {
      const saved=calculatorValues.get(result.calculator_id),rows=displayedResults(result,saved);
      const resultProperty=item=>{
        const key=(item.conversion_input||item.equivalent_to||item.key).replace(/^(?:mixed_|leaving_|entering_|supply_outlet_|exhaust_outlet_)/,'');
        const property={dry_air_mass_flow:'mass_flow',supply_dry_air_mass_flow:'mass_flow',exhaust_dry_air_mass_flow:'mass_flow',pressure_kpa:'pressure'}[key]||key;
        return Object.hasOwn(education.definitions,property)?` data-property-info="${escape(property)}"`:'';
      };
      const output=target.querySelector('.equation-calculation-result');output.hidden=false;
      target.classList.toggle('equation-many-results',rows.length>4);
      updateLiveEquation('',result);
      window.PsychroProcessVisuals?.render(detail.querySelector('#equation-process-visuals'),result.process_diagrams,{result,exportRequest:requestPayload(entryById.get(result.calculator_id).calculator,saved)});
      detail.querySelector('.equation-selected')?.classList.toggle('has-process-visual',Boolean(result.process_diagrams?.length));
      const chartSection=detail.querySelector('#equation-psychrometric-chart-section'),chartTarget=detail.querySelector('#equation-psychrometric-chart');
      if(result.psychrometric_chart_result&&result.psychrometric_chart_svg&&chartTarget){
        const previous=equationChart?.getViewState();equationChart?.destroy();equationChart=null;
        chartSection.hidden=false;
        chartSection.querySelector('[data-chart-streams]').textContent=result.wheel_points?'Outside air → supply outlet · Return air → exhaust outlet':'Calculated air states and process paths.';
        chartTarget.addEventListener('chart-state-select',event=>event.stopPropagation());
        if(window.initChart)equationChart=window.initChart(chartTarget,{...result.psychrometric_chart_result,chart_svg:result.psychrometric_chart_svg},previous);
        else chartTarget.innerHTML=result.psychrometric_chart_svg;
      }

      const resultRow=item=>`<div><span${resultProperty(item)}>${escape(item.display_label||item.label)}</span><div class="equation-result-measure"><output data-output-value="${escape(item.key)}" aria-label="${escape(item.label)}: ${escape(number(item.value))} ${escape(item.unit)}" title="${escape(number(item.value))} ${escape(item.unit)}">${escape(number(item.value))}</output><select class="equation-result-unit" data-output-unit="${escape(item.key)}" aria-label="${escape(item.label)} result unit" title="${escape(item.unit_note||item.unit)}">${choices(item).map(unit=>`<option value="${escape(unit)}" ${unit===item.unit?'selected':''} ${item.conversion_input&&sameUnit(item,saved.input_units[item.conversion_input],unit)?'disabled':''}>${escape(unit)}</option>`).join('')}</select></div></div>`;
      output.innerHTML=`<div class="equation-result-heading"><h5>Results</h5><button type="button" class="equation-copy-result">Copy Results</button></div><div class="equation-result-groups">${groupResults(result,rows).map(group=>group.label?`<section class="equation-result-group" data-result-group="${escape(group.id)}" data-stream-tone="${escape(group.tone)}" aria-label="${escape(group.label)} results"><header>${group.badge?`<span class="equation-point-badge">${escape(group.badge)}</span>`:''}<h6>${escape(group.label)}</h6>${group.status?`<span class="equation-point-status">${escape(group.status)}</span>`:''}</header><div class="equation-result-values">${group.rows.map(resultRow).join('')}</div></section>`:`<div class="equation-result-values">${group.rows.map(resultRow).join('')}</div>`).join('')}</div>`;
      output.querySelectorAll('[data-output-unit]').forEach(select=>select.addEventListener('change',()=>{
        const key=select.dataset.outputUnit,row=result.results.find(item=>item.key===key);
        if(!row||!choices(row).includes(select.value))return;
        saved.output_units[key]=select.value;
        renderCalculationResult(target,result);
        output.querySelector(`[data-output-unit="${CSS.escape(key)}"]`)?.focus();
      }));
      output.querySelector('.equation-copy-result').addEventListener('click',async event=>{
        const inputLines=Object.entries(result.inputs||{}).map(([key,value])=>`${key}: ${inputText(value)} ${result.effective_input_units?.[key]||result.input_units?.[key]||''}`.trim());
        const rows=displayedResults(result,saved),presentation=conversionPresentation(entryById.get(result.calculator_id).calculator,result,saved,rows,number,inputText);
        await copyText([result.title,presentation?.formula||result.formula,...inputLines,presentation?.substitution||result.substitution,...rows.map(item=>`${item.label}: ${number(item.value)} ${item.unit}`),...(result.assumptions||[])].filter(Boolean).join('\n'),event.currentTarget,'Copied');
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
    section.querySelector('#equation-picker').addEventListener('change',event=>selectCalculator(event.target.value));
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
      if(target?.tagName==='DETAILS')target.open=true;
      target?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    }
    window.addEventListener('hashchange',revealEquation);
    education.openEquation=id=>{location.hash=`equation-${id}`;revealEquation();};
    const allowedOutputUnits=new Set([...entries.flatMap(({calculator})=>availableFields(calculator).flatMap(fieldUnits)),
      'kg dry air/m³','lb dry air/ft³']);
    education.calculators=window.PsychroCalculatorExplorer={
      getEntries:()=>entries.map(({equation,calculator})=>({...calculator,group:equation.group,equation_id:equation.id})),
      getSelectedId:()=>state.selected,
      getShareState:()=>{
        const calculator=entryById.get(state.selected)?.calculator,saved=calculatorValues.get(state.selected);
        return calculator&&saved?shareState(calculator,saved):null;
      },
      open(id,options={}) {
        const entry=entryById.get(id);
        if(!entry)throw new Error('That calculator is unavailable.');
        const calculator=entry.calculator,{configuration,fields}=validatePrefill(calculator,options,allowedOutputUnits);
        const {inputs,input_units={},system,solve_for,output_units,output_system}=options;
        const basis=calculator.input_basis;
        if(system||output_system)state.preferredSystem=system||output_system;
        if(inputs){
          const previous=calculatorValues.get(id);
          const saved=initialValues(calculator,input_units,output_units??previous?.output_units,output_system??previous?.output_system,configuration);
          fields.forEach(field=>{
            const raw=Object.prototype.hasOwnProperty.call(inputs,field.key)?inputs[field.key]:basis?.options.some(option=>option.field===field.key)?field.default:'';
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
        if(options.updateHash!==false)history.replaceState(null,'',`#calculator-${id}`);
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
