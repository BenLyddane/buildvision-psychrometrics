const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const units = require('../public/input-units.js');
const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
const functions = source.slice(source.indexOf('  function resultPointRole('), source.indexOf("  document.addEventListener('change',event=>{", source.indexOf('  function resultPointRole(')));
const properties = [['dry_bulb','Dry bulb'],['wet_bulb','Wet bulb'],['dew_point','Dew point'],['relative_humidity','Relative humidity'],['humidity_ratio','Humidity ratio'],['enthalpy','Enthalpy'],['specific_volume','Specific volume'],['density','Moist-air density']];
function harness(system='SI') {
  const nodes=new Map(),headers=Array.from({length:9},()=>({innerHTML:''}));
  const context={properties,selectedIndex:0,appMode:'process',resultUnits:{},inputUnits:units,colors:['#4a3aff','#0891b2','#8b5cf6'],
    defaultDisplayUnit:(property,system)=>property==='humidity_ratio'?(system==='IP'?'grains/lb':'g/kg'):units.nativeUnit(property,system),
    format:units.format,escape:value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),
    unitSelect:(property,chosen,attributes,label)=>`<select ${attributes} aria-label="${label}"><option>${chosen}</option></select>`,
    $:selector=>{if(!nodes.has(selector))nodes.set(selector,{});return nodes.get(selector);},$$:()=>headers};
  vm.createContext(context);vm.runInContext(functions,context);
  return {context,nodes,render:result=>{context.renderStateProperties(result);return nodes.get('#process-state-results').innerHTML;}};
}
const air=(label,temperature=25)=>({label,dry_bulb:temperature,wet_bulb:18,dew_point:14,relative_humidity:50,humidity_ratio:.01,enthalpy:50,specific_volume:.85,density:1.18});

test('each process point has a separate complete property card with its own role and escaped project label',()=>{
  for(const [kind,role] of [['sensible','Sensible treatment outlet'],['cooling_coil','Cooling coil outlet'],['evaporative','Evaporative cooler outlet'],['humidification','Humidifier outlet'],['wheel','Supply outlet']]){
    const h=harness(),states=[air('Lab <outside>'),air('Project supply',18)],result={states,units:{system:'SI'},dry_air_mass_flow:1,inputs:{steps:[{kind}]}};
    const markup=h.render(result),cards=markup.match(/<article[\s\S]*?<\/article>/g);
    assert.equal(cards.length,2);
    assert.match(cards[0],kind==='wheel'?/Outside air/:/Entering air/);
    assert.ok(cards[1].includes(role));
    assert.match(cards[0],/Lab &lt;outside>/);
    assert.match(cards[1],/Project supply/);
    for(const card of cards){assert.equal((card.match(/<output>/g)||[]).length,8);assert.equal((card.match(/data-result-unit=/g)||[]).length,8);}
    assert.match(cards[0],/<output>25<\/output>/);
    assert.match(cards[1],/<output>18<\/output>/);
    assert.match(cards[0],/data-select-result-state="0" aria-pressed="true"/);
    assert.match(cards[1],/data-select-result-state="1" aria-pressed="false"/);
    assert.match(h.nodes.get('#state-table tbody').innerHTML,/Project supply/);
  }
});

test('mixing cards distinguish both inlets and mixed outlet with independent stream flows',()=>{
  const h=harness(),result={kind:'mixing',states:[air('Intake'),air('Return'),air('Mixed')],units:{system:'SI'},dry_air_mass_flow:2,mixing:{fraction_a:.25,fraction_b:.75}};
  const cards=h.render(result).match(/<article[\s\S]*?<\/article>/g);
  for(const [index,role,mass,flow] of [[0,'Stream A inlet',.5,425],[1,'Stream B inlet',1.5,1275],[2,'Mixed air',2,1700]]){
    assert.ok(cards[index].includes(role));
    assert.ok(cards[index].includes(`${mass} kg/s`));
    assert.ok(cards[index].includes(`${flow} L/s`));
  }
  result.mixing={fraction_a:0,fraction_b:1};
  assert.match(h.render(result).split('</article>')[0],/0 L\/s/);
});

test('purged process cards show remaining flow per point and retain independent display units',()=>{
  const h=harness('IP');h.context.resultUnits={dry_bulb:'°C',humidity_ratio:'g/kg'};
  const inlet=air('Outside air',95),outlet=air('Supply outlet',75.2);inlet.specific_volume=14.5;outlet.specific_volume=13.5;
  const result={states:[inlet,outlet],units:{system:'IP'},dry_air_mass_flow:100,state_dry_air_mass_flows:[100,90],inputs:{steps:[{kind:'wheel'}]}};
  const cards=h.render(result).match(/<article[\s\S]*?<\/article>/g);
  assert.match(cards[0],/1450 CFM/);assert.match(cards[1],/1215 CFM/);
  assert.match(cards[0],/100 lb\/min/);assert.match(cards[1],/90 lb\/min/);
  assert.match(cards[0],/<output>35<\/output>/);assert.match(cards[1],/<output>24<\/output>/);
  assert.match(cards[0],/<output>10<\/output><select data-result-unit="humidity_ratio"/);
  delete result.dry_air_mass_flow;delete result.state_dry_air_mass_flows;
  assert.doesNotMatch(h.render(result),/<footer>/);
});

test('point cards preserve the all-point comparison table as a collapsed option',()=>{
  const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
  assert.match(html,/<div id="process-state-results"/);
  assert.match(html,/<details class="process-state-comparison"><summary>Compare all points in a table<\/summary>/);
  assert.match(html,/<details class="process-state-comparison">[\s\S]*?<table id="state-table">[\s\S]*?<\/table><\/div><\/details>/);
});

test('small nonzero property values remain visible when using native humidity-ratio units',()=>{
  const h=harness();h.context.resultUnits={humidity_ratio:'kg/kg'};
  const state={...air('Dry air'),humidity_ratio:.0000123456789};
  assert.match(h.render({states:[state],units:{system:'SI'}}),/<output>1\.23e-5<\/output>/);
  assert.match(h.nodes.get('#state-table tbody').innerHTML,/<td data-copy-value="0\.0000123456789">1\.23e-5<\/td>/);
});
