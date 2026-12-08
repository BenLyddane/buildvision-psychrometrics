/* Air-stream topology and live balances, shared by the 2D and 3D process views. */
(() => {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number = (value, digits = 1) => Number.isFinite(value) ? value.toLocaleString('en-US', {maximumFractionDigits:digits}) : '…';
  const tones = {a:'#c57516', b:'#2563eb', out:'#6d4aff'};
  function model({kind, step = {}, result, index = 0, fresh = false, units = 'IP'}) {
    const solved = fresh ? result : null, states = solved?.states || [];
    const inlet = states[index], outlet = states[kind === 'mixing' ? 2 : index + 1];
    const segment = solved?.segments?.[index], wheel = segment?.wheel;
    const heating = inlet && outlet ? outlet.dry_bulb >= inlet.dry_bulb : true;
    const condensing = kind === 'cooling_coil' && Boolean(inlet && outlet && inlet.humidity_ratio - outlet.humidity_ratio > 1e-10);
    const moistureAdding = Boolean(inlet && outlet && outlet.humidity_ratio - inlet.humidity_ratio > 1e-10);
    const noChange = Boolean(inlet && outlet && Math.abs(outlet.dry_bulb-inlet.dry_bulb)<1e-6 && Math.abs(outlet.humidity_ratio-inlet.humidity_ratio)<1e-10);
    const hgrh = kind === 'sensible' && step.heat_source === 'hot_gas_reheat';
    const dry = step.wheel_type === 'dry';
    const titles = {mixing:'Two streams. One mixed-air condition.', wheel:dry ? 'Sensible recovery across a rotating wheel' : 'Heat and moisture recovery across a rotating wheel', cooling_coil:condensing ? 'Cool the air. Collect the condensate.' : 'Remove heat at the cooling coil', sensible:hgrh ? 'Recovered refrigerant heat warms the air' : !solved ? 'Change temperature at constant moisture content' : heating ? 'Add heat at constant moisture content' : 'Remove heat at constant moisture content', evaporative:'Water evaporates. Air cools.', humidification:'Add moisture while holding temperature', custom:'Follow the air from one state to the next'};
    const notes = {mixing:'Stream A and Stream B enter separately. Their dry-air mass flows determine the mixed-air condition.', wheel:'Supply passes through one half of the rotor. Return air passes through the other half in the opposite direction.', cooling_coil:'Heat leaves the air at the coil. Water drains away when the leaving humidity ratio is lower.', sensible:hgrh ? 'The reheat coil adds recovered refrigerant heat after cooling. Humidity ratio stays constant as relative humidity falls.' : 'The air changes temperature without adding or removing water vapor. Relative humidity changes with temperature.', evaporative:'Liquid water becomes vapor, lowering dry-bulb temperature while moist-air enthalpy stays constant.', humidification:'Water vapor enters the air. External heat maintains the specified dry-bulb temperature.', custom:'Each air condition is specified directly. Connections show the state sequence, not a model of equipment.'};
    if(noChange && !['mixing','wheel','custom'].includes(kind)) { titles[kind]='Air conditions remain unchanged'; notes[kind]='At these settings, the leaving air has the same temperature and moisture content as the entering air.'; }
    const stream = (role, state, tone, stateIndex, direction = 'Inlet') => ({role,state,tone,stateIndex,direction});
    const left = kind === 'mixing' ? [stream('Stream A',states[0],'a',0),stream('Stream B',states[1],'b',1)] : [stream(kind === 'wheel' ? 'Supply inlet' : 'Entering air',inlet,'a',index)];
    const right = [stream(kind === 'mixing' ? 'Mixed air' : kind === 'wheel' ? 'Supply outlet' : 'Leaving air',outlet,kind === 'wheel' ? 'a' : 'out',kind === 'mixing' ? 2 : index + 1,'Outlet')];
    if (kind === 'wheel') { left.push(stream('Exhaust outlet',wheel?.exhaust_outlet,'b',null,'Outlet')); right.push(stream('Return air inlet',wheel?.exhaust_inlet,'b',null)); }
    return {kind, sceneKind:hgrh ? 'hot_gas_reheat' : kind, title:titles[kind] || titles.custom, note:notes[kind] || notes.custom, left,right,heating,condensing,moistureAdding,noChange,dry,wheel,segment,inlet,outlet,states,units:solved?.units?.system || units,fresh:Boolean(solved),fraction:solved?.mixing?.fraction_a ?? .5,mass:solved?.dry_air_mass_flow};
  }
  function card(item, view) {
    const state = item.state, ip = view.units === 'IP';
    const secondary = state?.label && state.label.toLowerCase() !== item.role.toLowerCase() ? `<span class="air-station-name">${escape(state.label)}</span>` : '';
    return `<article class="air-station" data-tone="${item.tone}"><header><span class="air-station-dot"></span><h4>${escape(item.role)}</h4><small>${item.direction === 'Inlet' ? 'IN' : 'OUT'}</small></header>${secondary}<div class="air-station-primary"><strong>${number(state?.dry_bulb)}<small>${ip ? '°F' : '°C'}</small></strong><span>${number(state?.relative_humidity)}<small>% RH</small></span></div><dl><div><dt>Humidity ratio</dt><dd>${number(state ? state.humidity_ratio * (ip ? 7000 : 1000) : null,2)} <small>${ip ? 'gr/lb' : 'g/kg'}</small></dd></div><div><dt>Enthalpy</dt><dd>${number(state?.enthalpy,2)} <small>${ip ? 'Btu/lb' : 'kJ/kg'}</small></dd></div></dl>${view.kind === 'mixing' && item.direction === 'Inlet' ? `<p class="air-station-share">${view.fresh ? number(100*(item.tone === 'a' ? view.fraction : 1-view.fraction),1)+'% of dry-air mass' : 'Dry-air mass share pending'}</p>` : ''}</article>`;
  }
  function diagram(view) {
    const path = (d,tone,width=22,active=true) => `<path d="${d}" fill="none" stroke="${active?tones[tone]:'#94a3b8'}" stroke-opacity=".11" stroke-width="${width+18}" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${active?tones[tone]:'#94a3b8'}" stroke-width="${active?3:2}" ${active?`marker-end="url(#air-head-${tone})"`:'stroke-dasharray="5 7"'}/>`;
    const label = (x,y,text,color='#64748b') => `<text x="${x}" y="${y}" text-anchor="middle" fill="${color}" font-size="12">${escape(text)}</text>`;
    let drawing;
    if(view.kind === 'mixing') {
      drawing = `<rect x="218" y="69" width="127" height="172" rx="12" fill="#f3f0ff" stroke="#c4b5fd"/><path d="M244 98L321 212M244 212L321 98" stroke="#ddd6fe" stroke-width="2"/>${path('M30 65H136Q182 65 214 115L270 155','a',22,view.fraction>0)}${path('M30 245H136Q182 245 214 195L270 155','b',22,view.fraction<1)}${path('M300 155H524','out',34)}<circle cx="285" cy="155" r="18" fill="#fff" stroke="#a78bfa" stroke-width="2"/><path d="M278 155H292M285 148V162" stroke="#6d4aff" stroke-width="2"/>${label(105,35,view.fraction===0?'STREAM A · NO FLOW':'STREAM A',tones.a)}${label(105,284,view.fraction===1?'STREAM B · NO FLOW':'STREAM B',tones.b)}${label(450,118,'MIXED AIR',tones.out)}${label(282,267,'Mixing chamber')}`;
    } else if(view.kind === 'wheel') {
      drawing = `<rect x="22" y="46" width="516" height="76" rx="8" fill="#fff7ed" stroke="#fed7aa"/><rect x="22" y="188" width="516" height="76" rx="8" fill="#eff6ff" stroke="#bfdbfe"/>${path('M38 84H180','a')}${path('M374 84H520','a')}${path('M520 226H374','b')}${path('M180 226H38','b')}<circle cx="280" cy="155" r="119" fill="#f8fafc" stroke="#64748b" stroke-width="5"/><path d="M161 155A119 119 0 0 1 399 155Z" fill="#ffedd5"/><path d="M161 155A119 119 0 0 0 399 155Z" fill="#dbeafe"/>${Array.from({length:24},(_,i)=>{const a=i*Math.PI/12;return `<path d="M280 155L${280+110*Math.cos(a)} ${155+110*Math.sin(a)}" stroke="#94a3b8" stroke-width="1"/>`;}).join('')}<circle cx="280" cy="155" r="93" fill="none" stroke="#94a3b8"/><circle cx="280" cy="155" r="66" fill="none" stroke="#94a3b8"/><path d="M163 155H397" stroke="#475569" stroke-width="5"/><circle cx="280" cy="155" r="21" fill="#fff" stroke="#64748b" stroke-width="4"/><path d="M324 134A49 49 0 0 1 323 178" fill="none" stroke="#6d4aff" stroke-width="3" marker-end="url(#air-head-out)"/>${label(95,30,'SUPPLY AIR',tones.a)}${label(461,289,'RETURN / EXHAUST',tones.b)}`;
    } else {
      const coil = ['cooling_coil','sensible'].includes(view.kind);
      const tint = view.kind === 'cooling_coil' || (view.kind === 'sensible' && !view.heating) ? '#2563eb' : view.kind === 'evaporative' ? '#0d9488' : '#c57516';
      drawing = `<rect x="24" y="107" width="512" height="100" rx="10" fill="#f8fafc" stroke="#cbd5e1"/>${path('M40 157H210','a')}${path('M350 157H520','out')}<rect x="226" y="76" width="108" height="161" rx="8" fill="#fff" stroke="${tint}" stroke-width="2"/>${Array.from({length:9},(_,i)=>`<path d="M${237+i*11} 88V225" stroke="${tint}" stroke-opacity=".35" stroke-width="${coil?3:6}"/>`).join('')}`;
      if (view.kind === 'custom') drawing = `${path('M60 155H496','out')}<circle cx="100" cy="155" r="22" fill="#fff" stroke="${tones.a}" stroke-width="3"/><circle cx="455" cy="155" r="22" fill="#fff" stroke="${tones.out}" stroke-width="3"/>${label(100,160,String(view.left[0].stateIndex+1))}${label(455,160,String(view.right[0].stateIndex+1))}${label(280,115,'Specified state connection')}`;
      else if (view.kind === 'cooling_coil') drawing += `${view.noChange ? label(280,35,'No heat removed') : path('M280 72V28','b',0)+label(385,35,'Heat removed',tones.b)}${view.condensing ? path('M280 240V278','b',0)+label(395,282,'Condensate drain',tones.b) : label(280,277,view.fresh?'No moisture removal':'Moisture removal follows the calculation')}`;
      else if (view.kind === 'sensible') drawing += `${view.noChange ? label(280,36,'No heat added or removed') : path(view.heating?'M280 26V70':'M280 72V28','a',0)+label(405,36,view.sceneKind==='hot_gas_reheat'?'Recovered heat':view.heating?'Heat added':'Heat removed',tones.a)}${label(280,277,'Humidity ratio stays constant')}`;
      else drawing += `${view.noChange ? label(280,36,'No water added') : path('M280 27V70','b',0)+label(406,36,'Water added',tones.b)}${label(280,277,view.kind === 'evaporative' ? 'Wetted media · constant enthalpy' : 'Vapor addition · constant dry bulb')}`;
    }
    return `<svg viewBox="0 0 560 310" role="img" aria-label="${escape(view.title+'. '+view.note)}" xmlns="http://www.w3.org/2000/svg"><defs>${Object.entries(tones).map(([key,color])=>`<marker id="air-head-${key}" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M1 1L7 4L1 7" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker>`).join('')}</defs><g font-family="Inter, sans-serif">${drawing}</g></svg>`;
  }
  function balance(view) {
    const ip = view.units === 'IP', factor = ip ? 7000 : 1000;
    if (view.kind === 'mixing') {
      const [a,b,m] = view.states, f=view.fraction;
      const equation = (key,label,unit,multiplier=1) => `<div class="air-balance-equation"><span>${label}<sub>mixed</sub></span><b>=</b><span data-tone="a">${view.fresh ? number(f*a[key]*multiplier,2) : '…'}<small>from A</small></span><b>+</b><span data-tone="b">${view.fresh ? number((1-f)*b[key]*multiplier,2) : '…'}<small>from B</small></span><b>=</b><strong>${view.fresh ? number(m[key]*multiplier,2) : '…'} <small>${unit}</small></strong></div>`;
      return `<div class="air-balance-heading"><strong>How the two streams combine</strong><span>Weighted by dry-air mass</span></div><div class="air-mass-legend"><span data-tone="a">A · ${view.fresh ? number(f*100)+'%' : '…'}</span><span data-tone="b">B · ${view.fresh ? number((1-f)*100)+'%' : '…'}</span><strong>${view.fresh ? number(view.mass,2) : '…'} ${ip?'lb/min':'kg/s'} total dry air</strong></div><div class="air-mass-bar" role="img" aria-label="${view.fresh ? `Stream A ${number(f*100)} percent and Stream B ${number((1-f)*100)} percent of dry-air mass` : 'Mass shares pending'}"><span style="width:${f*100}%"></span><span style="width:${(1-f)*100}%"></span></div><div class="air-balance-equations">${equation('enthalpy','h',ip?'Btu/lb':'kJ/kg')}${equation('humidity_ratio','W',ip?'gr/lb':'g/kg',factor)}</div><p>h<sub>mixed</sub> = f<sub>A</sub>h<sub>A</sub> + f<sub>B</sub>h<sub>B</sub> · W<sub>mixed</sub> = f<sub>A</sub>W<sub>A</sub> + f<sub>B</sub>W<sub>B</sub>. Dry-bulb temperature follows from h and W. Equal volume flows can have different mass shares.</p>`;
    }
    const deltaT = view.inlet && view.outlet ? view.outlet.dry_bulb-view.inlet.dry_bulb : null;
    const deltaW = view.inlet && view.outlet ? (view.outlet.humidity_ratio-view.inlet.humidity_ratio)*factor : null;
    const signed = (value,digits=1) => Number.isFinite(value) ? `${value>0?'+':''}${number(value,digits)}` : '…';
    const transfer = view.noChange && view.kind!=='wheel' ? 'There is no temperature or moisture change at these settings.' : view.kind === 'wheel' ? view.dry ? 'The rotor transfers sensible heat only. No water vapor transfers through the rotor.' : 'Heat and water vapor transfer through the rotor. The two main airflow paths stay separate.' : view.kind === 'custom' ? 'Loads describe the difference between the specified states.' : view.kind === 'evaporative' ? 'Sensible heat becomes latent heat as water evaporates.' : view.kind === 'humidification' ? 'Moisture increases; dry-bulb temperature stays constant.' : 'Follow the change in the air from inlet to outlet.';
    return `<div class="air-effect-summary"><div><span>${view.kind === 'wheel'?'Supply temperature change':'Temperature change'}</span><strong>${signed(deltaT)} <small>${ip?'°F':'°C'}</small></strong></div><div><span>${view.kind === 'wheel'?'Supply moisture change':'Moisture change'}</span><strong>${signed(deltaW,2)} <small>${ip?'gr/lb':'g/kg'}</small></strong></div><div><span>${view.kind === 'wheel'?'Heat transferred to supply':'Heat added to air'}</span><strong>${signed(view.segment?.total_load)} <small>${ip?'Btu/h':'kW'}</small></strong></div></div><p>${escape(transfer)}${view.wheel?.purge_fraction>0?' A portion of supply outlet air is diverted to exhaust by the specified purge allowance.':''}</p>`;
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = {model,diagram,balance,card}; return; }
  const instances = new WeakMap();
  function mount(host) {
    if (instances.has(host)) return instances.get(host);
    host.classList.add('process-explainer');
    host.innerHTML = `<header class="air-explainer-heading"><div><span class="air-explainer-eyebrow">FOLLOW THE AIR</span><h3></h3><p></p></div><div class="air-view-controls" role="group" aria-label="Equipment visualization"><button type="button" data-air-view="3d" aria-pressed="true">3D equipment</button><button type="button" data-air-view="diagram" aria-pressed="false">Flow diagram</button></div></header><div class="air-explainer-body"><div class="air-stations air-stations-left"></div><div class="air-scene-area"><div class="air-scene-fallback"></div><div class="air-scene-canvas"></div><p class="air-transfer-note" hidden></p><p class="air-scene-caption"></p></div><div class="air-stations air-stations-right"></div></div><section class="air-balance" aria-label="Process balance"></section><p class="air-explainer-status" role="status"></p>`;
    const query = selector => host.querySelector(selector), scene = query('.air-scene-canvas');
    let selectedView='3d', current, lastSignature='';
    function setHtml(node, value) {if(node.innerHTML!==value)node.innerHTML=value;}
    function show() {
      const view = current?.kind === 'custom' ? 'diagram' : selectedView;
      host.dataset.view = view;
      scene.hidden=view!=='3d';
      query('.air-view-controls').hidden=current?.kind==='custom';
      if (view === '3d' && current) window.PsychroProcessScene?.mount(scene,{kind:current.sceneKind,heating:current.heating,condensing:current.condensing,moistureAdding:current.moistureAdding,fresh:current.fresh,mixingFraction:current.fraction,wheelType:current.dry?'dry':'enthalpy',purgeFraction:current.wheel?.purge_fraction || 0});
      query('.air-scene-caption').textContent = current?.kind === 'wheel' ? 'Upper path: supply. Lower path: return to exhaust.' : current?.kind === 'mixing' ? 'Two inlets converge at the mixing chamber.' : current?.kind === 'custom' ? 'Connection between specified air conditions.' : 'Air flows from the inlet through the equipment to the outlet.';
      for(const button of host.querySelectorAll('[data-air-view]'))button.setAttribute('aria-pressed',String(button.dataset.airView===view));
    }
    host.addEventListener('click',event=>{const button=event.target.closest('[data-air-view]');if(!button)return;selectedView=button.dataset.airView;show();});
    document.addEventListener('psychro:process-scene-ready',show);
    const instance = {
      update(input) {
        current=model(input); const signature=JSON.stringify(current);
        if(signature!==lastSignature) {
          lastSignature=signature; host.dataset.kind=current.kind; host.classList.toggle('is-pending',!current.fresh);
          query('.air-explainer-heading h3').textContent=current.title; query('.air-explainer-heading p').textContent=current.note;
          setHtml(query('.air-stations-left'),current.left.map(item=>card(item,current)).join(''));
          setHtml(query('.air-stations-right'),current.right.map(item=>card(item,current)).join(''));
          setHtml(query('.air-scene-fallback'),diagram(current));
          setHtml(query('.air-balance'),balance(current));
          const transfer=query('.air-transfer-note'); transfer.hidden=current.kind!=='wheel';
          if (current.kind==='wheel') {
            const direction=(delta,tolerance)=>Math.abs(delta)<tolerance?'no transfer':delta>0?'return to supply':'supply to return';
            transfer.textContent=current.fresh?`Heat: ${direction(current.outlet.dry_bulb-current.inlet.dry_bulb,.00001)}${current.dry?' · No vapor transfer':` · Vapor: ${direction(current.outlet.humidity_ratio-current.inlet.humidity_ratio,1e-10)}`}`:'Heat exchange through the rotating matrix';
          }
          query('.air-explainer-status').textContent=current.fresh?'Live calculated conditions':'Complete valid inputs to update the air conditions.';
        }
        show();
      },
      suspend() {window.PsychroProcessScene?.dispose(scene);},
    };
    instances.set(host,instance); return instance;
  }
  window.PsychroProcessExplainer={mount};
})();
