const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const codec = require('../public/sharing.js');
const inputUnits = require('../public/input-units.js');
const properties = ['dry_bulb','wet_bulb','dew_point','relative_humidity','humidity_ratio','enthalpy','specific_volume','density'];
const plain = value => JSON.parse(JSON.stringify(value));
const rawToken = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
const frame = (workspace = snapshot(), calculator) => ({v:1,workspace,tab:calculator?'equations':workspace.mode,...(calculator?{calculator}:{})});
function snapshot(units = 'IP') {
  return {version:1,units,mode:'point',preset:'custom',selectedIndex:0,
    states:[{label:'Étage 2 • 外気 🌡',firstProperty:'dry_bulb',firstValue:75.1234567890123,property:'humidity_ratio',value:1.23456789012345e-8,firstUnit:'°F',secondUnit:'grains/lb'}],
    atmosphereMode:'pressure',atmosphereValue:'14.6959487755142',massFlow:'132.27735731092654',mixingFraction:'50',
    chartOptions:{layers:['grid','rh','enthalpy','wetbulb','volume','density','dewpoint'],show_logo:false},
    conditionUnits:{pressure:'psi',elevation:'ft',mass_flow:'lb/min'},resultUnits:{dry_bulb:'°C',humidity_ratio:'g/kg',enthalpy:'Btu/lb'},
    extras:{airflow:{value:'2000.00000000001',unit:'CFM',referenceIndex:0}},activeRecipe:null};
}
function step(kind) {
  return ({sensible:{kind,target_dry_bulb:26},cooling_coil:{kind,target_dry_bulb:12,relative_humidity:95},evaporative:{kind,efficiency:.82},humidification:{kind,delta_humidity_ratio:.00012},
    wheel:{kind,wheel_type:'enthalpy',exhaust:{label:'Return air',dry_bulb:24,relative_humidity:50},sensible_effectiveness:.76,latent_effectiveness:.68,exhaust_volume_flow:950,purge_volume_flow:10}})[kind];
}
function process(preset = 'custom', count = 3) {
  const value = snapshot('SI');value.mode='process';value.preset=preset;value.selectedIndex=count-1;
  value.states=Array.from({length:count},(_,index)=>({...value.states[0],label:`State ${index+1}`,firstValue:30-index*2}));
  return value;
}
function equation() {
  return {id:'heat-recovery-wheel',inputs:{supply_dry_bulb:'89.1234567890123',supply_relative_humidity:60,exhaust_dry_bulb:75,exhaust_humidity_ratio:63.7777777777777,sensible_effectiveness:.78},
    input_units:{supply_dry_bulb:'°F',supply_relative_humidity:'%',exhaust_dry_bulb:'°F',exhaust_humidity_ratio:'grains/lb',sensible_effectiveness:'fraction'},
    output_units:{total_load:'Btu/h'},output_system:'IP',state_pairs:{supply:['dry_bulb','relative_humidity'],exhaust:['dry_bulb','humidity_ratio']}};
}

test('SI and IP point links preserve Unicode labels, all property pairs, units, and full numerical precision', () => {
  let cases = 0;
  for (const units of ['SI','IP']) for (const first of properties) for (const second of properties) {
    if(first===second||[first,second].includes('dew_point')&&[first,second].includes('humidity_ratio'))continue;
    const value=snapshot(units),state=value.states[0];
    Object.assign(state,{firstProperty:first,property:second,firstUnit:inputUnits.options(first).at(-1),secondUnit:inputUnits.options(second)[0]});
    const data=frame(value),url=codec.createLink('https://example.test/?tracking=private#calculator-old',data);
    assert.deepEqual(codec.readLink(url),data);
    assert.ok(!url.includes('tracking'));cases++;
  }
  assert.equal(cases,108);
});

test('every per-field display unit and pressure/elevation basis survives links', () => {
  for (const units of ['SI','IP']) for(const atmosphereMode of ['pressure','elevation']) {
    for(const property of properties) for(const unit of inputUnits.options(property)) {
      const value=snapshot(units);value.atmosphereMode=atmosphereMode;value.atmosphereValue=atmosphereMode==='pressure'?'101.325':'5300.123456789';
      const other=property==='dry_bulb'?'relative_humidity':'dry_bulb';
      Object.assign(value.states[0],{firstProperty:property,firstUnit:unit,property:other,secondUnit:inputUnits.options(other)[0]});
      value.resultUnits[property]=unit;
      assert.deepEqual(codec.decode(codec.encode(frame(value))).workspace,value);
    }
  }
});

test('all process presets retain their recipe, chart settings, and selected state', () => {
  const recipes={cooling:[step('cooling_coil'),{...step('sensible'),heat_source:'hot_gas_reheat'}],heating:[step('sensible')],dehumidification:[step('cooling_coil')],evaporative:[step('evaporative')],humidification:[step('humidification')],dry_wheel:[{...step('wheel'),wheel_type:'dry',latent_effectiveness:0}],enthalpy_wheel:[step('wheel')]};
  const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
  const select=html.match(/<select id="preset"[\s\S]*?<\/select>/)[0];
  const presets=[...select.matchAll(/option value="([^"]+)"/g)].map(match=>match[1]);
  for(const preset of presets) for(const units of ['IP','SI']) {
    const value=process(preset);value.units=units;
    if(recipes[preset])value.activeRecipe={endpoint:'/api/simulate',inputs:{units,initial:{label:'Outdoor air',dry_bulb:35,relative_humidity:50},steps:recipes[preset],pressure:101.325,dry_air_mass_flow:1.23456789}};
    if(preset==='mixing')value.extras.mixingFlow={valueA:'1234.56789',unitA:'m³/h',valueB:'5.123456789',unitB:'lb/s'};
    assert.deepEqual(codec.readLink(codec.createLink('https://example.test/',frame(value))).workspace,value,preset);
  }
});

test('shared recipes and drafts must match the workspace unit system', () => {
  for (const key of ['activeRecipe', 'processDraft']) {
    const saved = process();
    const recipe = {units:'IP',initial:{dry_bulb:75,relative_humidity:50},steps:[{kind:'sensible',target_dry_bulb:78}]};
    saved[key] = key === 'processDraft' ? recipe : {endpoint:'/api/simulate', inputs:recipe};
    assert.throws(() => codec.decode(rawToken(frame(saved))), /invalid/);
    assert.throws(() => codec.encode(frame(saved)), /invalid/);
  }
});

test('twelve-state custom processes and eleven-step drafts retain every state and step', () => {
  const value=process('custom',12);
  value.activeRecipe={endpoint:'/api/simulate',inputs:{units:'SI',initial:{dry_bulb:35,relative_humidity:50},steps:Array.from({length:11},(_,index)=>({...step(['wheel','cooling_coil','sensible','evaporative','humidification'][index%5]),label:`Process ${index+1}`}))}};
  value.processDraft=plain(value.activeRecipe.inputs);
  value.processDraft.steps[2].target_dry_bulb='';
  value.processDraft.steps[0].purge_fraction=.025;delete value.processDraft.steps[0].purge_volume_flow;
  value.processDraft.steps[0].exhaust_flow_ratio=1.2;delete value.processDraft.steps[0].exhaust_volume_flow;
  value.extras.processFieldUnits=[{exhaust_dry_bulb:'°F',purge_fraction:'%'},null,{target_dry_bulb:'°C'},null,{delta_humidity_ratio:'g/kg'}];
  assert.deepEqual(codec.decode(codec.encode(frame(value))).workspace,value);
});

test('mixing retains zero-flow streams and every supported airflow unit', () => {
  for(const unit of ['CFM','L/s','m³/s','m³/h','kg/s','kg/h','lb/s','lb/min','lb/h']) {
    const value=process('mixing',3);value.mixingFraction='0';
    value.extras.mixingFlow={valueA:'0',unitA:unit,valueB:'1.23456789012345',unitB:unit};
    assert.deepEqual(codec.decode(codec.encode(frame(value))).workspace.extras.mixingFlow,value.extras.mixingFlow);
  }
});

test('every chart layer combination and logo option survives sharing', () => {
  const layers=snapshot().chartOptions.layers;
  for(let mask=0;mask<2**layers.length;mask++)for(const show_logo of [true,false]) {
    const value=snapshot();value.chartOptions={layers:layers.filter((_,index)=>mask&(1<<index)),show_logo};
    assert.deepEqual(codec.decode(codec.encode(frame(value))).workspace.chartOptions,value.chartOptions);
  }
});

test('process airflow retains all reference states and supported units', () => {
  for(const unit of ['CFM','L/s','m³/s','kg/s','lb/min'])for(let referenceIndex=0;referenceIndex<12;referenceIndex++) {
    const value=process('custom',12);value.extras.airflow={unit,referenceIndex,value:'.12345678912345'};
    assert.deepEqual(codec.decode(codec.encode(frame(value))).workspace.extras.airflow,value.extras.airflow);
  }
});

test('equation links retain alternative state pairs, selected solve target, and output units', () => {
  for(const calculator of [equation(),{id:'sensible-heat',inputs:{airflow:'',delta_temperature:'12.123456789'},input_units:{airflow:'CFM',delta_temperature:'°F'},output_units:{heat_load:'kW'},output_system:'SI',solve_for:'heat_load'}]) {
    const data=frame(snapshot(),calculator);
    assert.deepEqual(codec.decode(codec.encode(data)),data);
  }
});

test('links omit calculation results, location metadata, session baselines, and URL tracking', () => {
  const value=snapshot();value.result={secret:'calculated payload'};value.locationId='private-location';value.undoHistory=['session'];
  value.extras.baseline={states:['private comparison']};value.extras.resultCache={secret:'cached'};
  const data={...frame(value),result:{private:'data'}},url=codec.createLink('https://user:password@example.test/private?utm_source=campaign&token=secret#old',data);
  assert.ok(url.startsWith('https://example.test/#share='));
  const decoded=codec.readLink(url),json=JSON.stringify(decoded);
  for(const privateText of ['secret','calculated payload','private-location','undoHistory','baseline','resultCache','private comparison'])assert.ok(!json.includes(privateText),privateText);
  assert.deepEqual(Object.keys(decoded).sort(),['tab','v','workspace']);
  assert.equal(codec.websiteLink(url),'https://example.test/');
  assert.equal(codec.readLink('https://example.test/#calculator-sensible-heat'),null);
  assert.equal(codec.readLink('https://example.test/'),null);
});

test('malformed, unsupported, oversized, and unsafe links are rejected', () => {
  for(const token of ['', 'bad+', '%7B', 'A', 'a'.repeat(48001), rawToken('{'), Buffer.from([0xff,0xfe]).toString('base64url')])assert.throws(()=>codec.decode(token));
  assert.throws(()=>codec.decode(rawToken({...frame(),v:2})),/unsupported format/);
  const hostile=JSON.stringify(frame()).replace('"v":1','"v":1,"__proto__":{"polluted":true}');
  assert.throws(()=>codec.decode(rawToken(hostile)),/invalid/);assert.equal({}.polluted,undefined);
  for(const mutate of [
    data=>data.workspace.states[0].property=data.workspace.states[0].firstProperty,
    data=>data.workspace.states[0].firstValue='Infinity',
    data=>data.workspace.states[0].firstValue='0x20',
    data=>data.workspace.extras.airflow.value='1e-999',
    data=>data.workspace.states.push(plain(data.workspace.states[0])),
    data=>data.workspace.chartOptions.layers.push('javascript:alert(1)'),
    data=>data.workspace.selectedIndex=99,
    data=>data.workspace.extras.airflow.unit='unsupported',
    data=>data.workspace.activeRecipe={endpoint:'https://attacker.test/',inputs:{}},
    data=>data.tab='elsewhere',
    data=>data.workspace.conditionUnits.pressure={},
    data=>data.workspace.states[0].label='x'.repeat(65),
  ]) {const data=frame();mutate(data);assert.throws(()=>codec.decode(rawToken(data)));}
  const huge=frame();huge.workspace.states[0].unrecognized=Array.from({length:30},()=> 'x'.repeat(2000));
  assert.throws(()=>codec.encode(huge),/too large/);
  assert.throws(()=>codec.createLink('javascript:alert(1)',frame()));
});

function lifecycle(href) {
  const applied=[],notices=[],opened=[],events=[],handlers=new Map(),windowHandlers=new Map();
  const location={href};let resolveReady;
  const ready=new Promise(resolve=>{resolveReady=resolve;});
  const context={URL,TextEncoder,TextDecoder,Uint8Array,btoa,atob,location,
    CustomEvent:class{constructor(type,options){this.type=type;this.detail=options?.detail;}},
    document:{getElementById:()=>({hidden:true}),addEventListener:(name,callback)=>handlers.set(name,callback),dispatchEvent:event=>{events.push(event.type);handlers.get(event.type)?.(event);}},
    window:{PsychroInputUnits:inputUnits,addEventListener:(name,callback)=>windowHandlers.set(name,callback),PsychroEducation:{ready},PsychroCalculators:{open:async(...args)=>opened.push(plain(args))}},
    requestId:0,calculate:()=>events.push('default-calculation'),
  };
  context.appAPI={getActiveTab:()=> 'point',getSnapshot:()=>snapshot(),notify:message=>notices.push(message),applySnapshot(value,options){
    applied.push({value:plain(value),options:plain(options)});context.requestId++;
    context.document.dispatchEvent(new context.CustomEvent('psychro:tab-change'));
  }};
  context.emit=name=>context.document.dispatchEvent(new context.CustomEvent(`psychro:${name}`));
  vm.createContext(context);vm.runInContext(fs.readFileSync(require.resolve('../public/sharing.js'),'utf8'),context);
  const appSource=fs.readFileSync(require.resolve('../public/app.js'),'utf8');
  const startup=appSource.match(/window\.PsychroApp=appAPI;emit\('ready',\{api:appAPI\}\);\s*if\(requestId===0\)calculate\(\);/)[0];
  vm.runInContext(startup,context);
  return {context,applied,notices,opened,events,resolveReady,
    hash(href){location.href=href;windowHandlers.get('hashchange')();},
    async settle(){await new Promise(resolve=>setImmediate(resolve));},
  };
}

test('shared inputs restore before startup calculation and preserve selected state', () => {
  const value=process('custom',12),h=lifecycle(codec.createLink('https://example.test/',frame(value)));
  assert.equal(h.applied.length,1);assert.equal(h.applied[0].value.selectedIndex,11);
  assert.equal(h.applied[0].options.record,false);assert.equal(h.events.includes('default-calculation'),false);
  assert.match(h.notices.at(-1),/Shared inputs loaded/);
});

test('malformed incoming links leave default inputs untouched and calculate normally', () => {
  const h=lifecycle('https://example.test/#share=not-valid');
  assert.deepEqual(h.applied,[]);assert.ok(h.events.includes('default-calculation'));assert.match(h.notices[0],/invalid/);
  h.hash('https://example.test/#share=also-invalid');assert.deepEqual(h.applied,[]);
});

test('equation inputs wait for metadata and a newer shared link supersedes pending restoration', async () => {
  const first=frame(snapshot(),equation()),h=lifecycle(codec.createLink('https://example.test/',first));
  assert.equal(h.applied.length,1);assert.equal(h.opened.length,0);
  const second=frame(snapshot(),{...equation(),id:'another-calculator'});
  h.hash(codec.createLink('https://example.test/',second));h.resolveReady();await h.settle();
  assert.equal(h.opened.length,1);assert.equal(h.opened[0][0],'another-calculator');
  assert.equal(h.opened[0][1].system,'IP');assert.deepEqual(h.opened[0][1].state_pairs,second.calculator.state_pairs);
  assert.equal(h.opened[0][1].updateHash,false,'Restoration must retain the prefilled share URL for refresh');
  assert.ok(h.events.includes('psychro-open-equations'));
});

test('recipient edits or navigation cancel delayed equation restoration', async () => {
  for(const type of ['input','change','psychro:beforechange','psychro:tab-change']) {
    const h=lifecycle(codec.createLink('https://example.test/',frame(snapshot(),equation())));
    assert.equal(h.applied.length,1);
    h.context.document.dispatchEvent(new h.context.CustomEvent(type));h.resolveReady();await h.settle();
    assert.equal(h.opened.length,0,type);
    assert.ok(!h.events.includes('psychro-open-equations'),type);
    assert.ok(!h.notices.some(message=>message.startsWith('Shared inputs loaded')),type);
  }
});

test('current links follow the active point, process, and equation selections', () => {
  const h=lifecycle('https://example.test/?tracking=secret');
  for(const mode of ['point','process','equations']) {
    const value=mode==='process'?process('enthalpy_wheel'):snapshot();
    h.context.appAPI.getActiveTab=()=>mode;h.context.appAPI.getSnapshot=()=>value;
    h.context.window.PsychroEducation.calculators={getShareState:()=>equation()};
    const result=codec.readLink(h.context.window.PsychroSharing.getCurrentLink());
    assert.equal(result.tab,mode);assert.deepEqual(result.workspace,value);
    assert.equal(Boolean(result.calculator),mode==='equations');
  }
  h.context.window.PsychroEducation.calculators.getShareState=()=>null;
  assert.throws(()=>h.context.window.PsychroSharing.getCurrentLink(),/Choose an equation calculator/);
  assert.equal(h.context.window.PsychroSharing.getWebsiteLink(),'https://example.test/');
});

test('total wheel recipes and known point selections survive share round trips', () => {
  const value = process('enthalpy_wheel', 2);
  const wheel = {...step('wheel'), total_effectiveness: .7123456789};
  delete wheel.sensible_effectiveness; delete wheel.latent_effectiveness;
  value.activeRecipe = {endpoint: '/api/simulate', inputs: {units: 'SI', initial: {dry_bulb: 35, relative_humidity: 50}, steps: [wheel]}};
  value.processDraft = plain(value.activeRecipe.inputs);
  value.extras.processFieldUnits = [{total_effectiveness: '%'}];
  const calculator = {...equation(), id: 'enthalpy-wheel', inputs: {total_effectiveness: 71.23456789}, input_units: {total_effectiveness: '%'}};
  for (const supply of ['inlet', 'outlet']) for (const exhaust of ['inlet', 'outlet']) {
    calculator.wheel_points = {supply, exhaust};
    const data = frame(value, calculator);
    assert.deepEqual(codec.decode(codec.encode(data)), data);
  }
  for (const wheel_points of [{supply: 'bogus', exhaust: 'inlet'}, {supply: 'outlet'}, {supply: 'inlet', exhaust: 'inlet', extra: 'inlet'}, [], 'inlet']) {
    assert.throws(() => codec.encode(frame(value, {...calculator, wheel_points})));
  }
  assert.throws(() => codec.encode(frame(value, {...calculator, id: 'humidity-ratio'})));
});
