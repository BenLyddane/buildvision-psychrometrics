const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../public/context-calculators.js'), 'utf8');
const currentInputsSource = source.slice(source.indexOf('    function currentInputs(id)'), source.indexOf('    async function open(id,'));
const plain = value => JSON.parse(JSON.stringify(value));

function prepare(calculator, {units='SI',kind='simulated_process',step=null,fromIndex=0,toIndex=1,fraction=.3}={}) {
  const states=units==='SI'?[{label:'Entering air',dry_bulb:35,relative_humidity:50,specific_volume:.9},{label:'Leaving air',dry_bulb:12,relative_humidity:95,specific_volume:.82}]:[{label:'Entering air',dry_bulb:95,relative_humidity:50,specific_volume:14.4},{label:'Leaving air',dry_bulb:53.6,relative_humidity:95,specific_volume:13.12}];
  const result={units:{system:units},kind,states,pressure:units==='SI'?101.325:14.6959487755,dry_air_mass_flow:2,
    inputs:{steps:step?[step]:[]},mixing:{fraction_a:fraction,fraction_b:1-fraction}};
  const context={entries:()=>[calculator],api:{isFresh:()=>true,getSnapshot:()=>({atmosphereMode:'pressure'})},
    selectedStates:()=>({result,first:states[fromIndex],second:states[toIndex]}),fromIndex,toIndex};
  vm.createContext(context);vm.runInContext(currentInputsSource,context);
  return context.currentInputs(calculator.id);
}
const field=(key,unit,units=[unit])=>({key,unit,units});

test('cooling and sensible context copy their known leaving dry bulb in exact active units',()=>{
  for(const units of ['SI','IP'])for(const id of ['specified-cooling-coil','sensible-treatment']){
    const inputs=[field('dry_bulb','°C',['°C','°F']),field('relative_humidity','%'),field('target_temperature','°C',['°C','°F']),field('dry_air_mass_flow','kg/s',['kg/s','lb/min'])];
    if(id==='specified-cooling-coil')inputs.push(field('leaving_rh','%'));
    const result=prepare({id,inputs},{units,step:{kind:id==='specified-cooling-coil'?'cooling_coil':'sensible'}});
    assert.equal(result.inputs.target_temperature,units==='SI'?12:53.6);
    assert.equal(result.input_units.target_temperature,units==='SI'?'°C':'°F');
    if(id==='specified-cooling-coil')assert.equal(result.inputs.leaving_rh,95);
    assert.ok(Object.values(result.inputs).every(value=>value!==''));
  }
});

test('evaporative and humidification context retain matching step settings without guesses',()=>{
  for(const units of ['SI','IP']){
    const evaporation={id:'direct-evaporative-cooling',inputs:[field('efficiency','fraction',['fraction','%'])]};
    assert.equal(prepare(evaporation,{units,step:{kind:'evaporative',efficiency:.8123456789}}).inputs.efficiency,.8123456789);
    assert.equal(prepare(evaporation,{units,step:{kind:'sensible'}}).inputs.efficiency,'');
    const humidification={id:'isothermal-humidification',inputs:[field('humidity_increase','kg/kg dry air',['kg/kg dry air','lb/lb dry air','g/kg dry air','grains/lb dry air'])]};
    const prepared=prepare(humidification,{units,step:{kind:'humidification',delta_humidity_ratio:.00123456789}});
    assert.equal(prepared.inputs.humidity_increase,.00123456789*(units==='IP'?7000:1000));
    assert.equal(prepared.input_units.humidity_increase,units==='IP'?'grains/lb dry air':'g/kg dry air');
    assert.equal(prepare(humidification,{units,step:{kind:'cooling_coil'}}).inputs.humidity_increase,'');
  }
});

test('reversing mixing inputs also reverses the known dry-air fraction including closed streams',()=>{
  const calculator={id:'adiabatic-air-mixing',inputs:[field('fraction_a','fraction')]};
  for(const fraction of [0,.3123456789,1])for(const [fromIndex,toIndex] of [[0,1],[1,0]]){
    const prepared=prepare(calculator,{kind:'mixing',fraction,fromIndex,toIndex});
    assert.equal(prepared.inputs.fraction_a,fromIndex===0?fraction:1-fraction);
    assert.deepEqual(plain(prepared.input_units),{fraction_a:'fraction'});
  }
});
