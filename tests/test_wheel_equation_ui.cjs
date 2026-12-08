const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {activeFields, availableFields, independentPair, requestPayload, shareState, validatePrefill, selectedFormula} = require('../public/methodology.js');
const plain = value => JSON.parse(JSON.stringify(value));
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);

function wheelCalculator() {
  const field = (key, unit, value, displayUnit=unit, scale=1, offset=0) => ({key,label:key,symbol:key,unit,default:value,units:[...new Set([unit,displayUnit])],
    preferred_units:{SI:unit,IP:displayUnit},unit_conversions:{[displayUnit]:{scale,offset}}});
  const group = (id,label) => ({id,label,default_properties:['dry_bulb','relative_humidity'],properties:[
    {...field(`${id}_temperature`,'°C',id==='entering'?35:24,'°F',5/9,-32*5/9),property:'dry_bulb'},
    {...field(`${id}_rh`,'%',50),property:'relative_humidity'},
    {...field(`${id}_humidity_ratio`,'kg/kg dry air',.01,'grains/lb dry air',1/7000),property:'humidity_ratio'},
    {...field(`${id}_enthalpy`,'kJ/kg dry air',50,'Btu/lb dry air',2.326),property:'enthalpy'},
  ]});
  const entering=group('entering','Outside air'),leaving=group('leaving','Return air');
  const effectiveness=key=>field(key,'fraction',.7,'%',.01);
  return {id:'enthalpy-wheel',formula:'Separate effectiveness formula',inputs:[...entering.properties.slice(0,2),...leaving.properties.slice(0,2),
    field('pressure','kPa',101.325),field('supply_airflow','m³/s',1,'CFM',1/2118.880003289315),field('exhaust_airflow','m³/s',.8,'CFM',1/2118.880003289315),
    effectiveness('sensible_effectiveness'),effectiveness('latent_effectiveness'),effectiveness('purge_fraction')],
    optional_inputs:[effectiveness('total_effectiveness'),field('purge_volume_flow','m³/s',0,'CFM',1/2118.880003289315)],state_groups:[entering,leaving],
    wheel_station_options:{supply:[{key:'inlet',label:'Outside air'},{key:'outlet',label:'Supply outlet'}],exhaust:[{key:'inlet',label:'Return air'},{key:'outlet',label:'Exhaust outlet'}]},
    effectiveness_basis:{default:'separate',label:'Effectiveness input',options:[{key:'separate',label:'Sensible and latent',fields:['sensible_effectiveness','latent_effectiveness']},{key:'total',label:'Total effectiveness',fields:['total_effectiveness'],formula:'Total effectiveness formula'}]},
    input_basis:{id:'purge',default:'fraction',label:'Purge input',options:[{key:'fraction',label:'Percentage',field:'purge_fraction'},{key:'volume',label:'Actual airflow',field:'purge_volume_flow'}]}};
}
function harness({system='IP',calculate,configuration={}}={}) {
  const calculator=wheelCalculator(),source=fs.readFileSync(require.resolve('../public/methodology.js'),'utf8');
  const helpers=source.slice(source.indexOf('    function choices(field)'),source.indexOf('    function variableRows(equation)'));
  const selections={supply:{value:'inlet',focus(){}},exhaust:{value:'inlet',focus(){}},effectiveness:{value:'separate',focus(){}}};
  const state={selected:calculator.id,preferredSystem:system},calculatorValues=new Map();
  const context={activeFields,availableFields,calculatorValues,state,solveRevision:0,debounce:null,clearTimeout,
    detail:{querySelector:selector=>selector.includes('data-wheel-point="supply"')?selections.supply:selector.includes('data-wheel-point="exhaust"')?selections.exhaust:selections.effectiveness},
    requestSignature:(calculator,saved)=>JSON.stringify(requestPayload(calculator,saved)),
    calculate:()=>calculate?.(calculatorValues.get(calculator.id)),
    invalidate(){const saved=calculatorValues.get(calculator.id);saved.result=null;saved.signature=null;},renderCalculator(){},
  };
  const handlers=vm.runInNewContext(`${helpers}; ({initialValues,changeEffectivenessBasis,changeWheelPoint});`,context);
  const saved=handlers.initialValues(calculator,{}, {},system,configuration);calculatorValues.set(calculator.id,saved);
  return {calculator,saved,selections,context,state,calculatorValues,...handlers,
    choose(stream,key){selections[stream].value=key;return handlers.changeWheelPoint({calculator},stream,key);},
    effectiveness(key){selections.effectiveness.value=key;handlers.changeEffectivenessBasis({calculator},key);}};
}

test('wheel fields group independent airflows beside each selected known station',()=>{
  const h=harness();
  for(const supply of ['inlet','outlet'])for(const exhaust of ['inlet','outlet']){
    h.saved.wheel_points={supply,exhaust};
    const fields=activeFields(h.calculator,h.saved);
    assert.deepEqual(fields.slice(0,6).map(field=>field.key),['entering_temperature','entering_rh','supply_airflow','leaving_temperature','leaving_rh','exhaust_airflow']);
    const outsideLabel=supply==='inlet'?'Outside air':'Supply outlet',returnLabel=exhaust==='inlet'?'Return air':'Exhaust outlet';
    assert.equal(fields[0].state_group.label,outsideLabel);
    assert.equal(fields[2].label,`${outsideLabel} airflow`);
    assert.equal(fields[3].state_group.label,returnLabel);
    assert.equal(fields[5].label,`${returnLabel} airflow`);
  }
});

test('total mode sends only total effectiveness while retaining separate entries for a later switch',()=>{
  const h=harness();h.saved.inputs.sensible_effectiveness=73.123456789;
  h.effectiveness('total');h.saved.inputs.total_effectiveness=71.23456789;
  const request=requestPayload(h.calculator,h.saved);
  assert.equal(request.inputs.total_effectiveness,71.23456789);
  assert.equal(request.input_units.total_effectiveness,'%');
  assert.ok(!Object.hasOwn(request.inputs,'sensible_effectiveness'));
  assert.ok(!Object.hasOwn(request.inputs,'latent_effectiveness'));
  assert.equal(selectedFormula(h.calculator,h.saved),'Total effectiveness formula');
  h.effectiveness('separate');
  assert.equal(requestPayload(h.calculator,h.saved).inputs.sensible_effectiveness,73.123456789);
  assert.ok(!Object.hasOwn(requestPayload(h.calculator,h.saved).inputs,'total_effectiveness'));
  h.effectiveness('total');assert.equal(h.saved.inputs.total_effectiveness,71.23456789);
});

test('total mode and known station selections round trip through shared equation inputs',()=>{
  const h=harness({configuration:{effectiveness_basis:'total',wheel_points:{supply:'outlet',exhaust:'inlet'},input_basis:{purge:'volume'}}});
  const shared=shareState(h.calculator,h.saved),checked=validatePrefill(h.calculator,shared);
  assert.equal(checked.configuration.effectiveness_basis,'total');
  assert.deepEqual(checked.configuration.wheel_points,{supply:'outlet',exhaust:'inlet'});
  assert.deepEqual(checked.configuration.input_basis,{purge:'volume'});
  const recipient=h.initialValues(h.calculator,shared.input_units,{},shared.output_system,checked.configuration);
  recipient.inputs={...shared.inputs};
  assert.deepEqual(plain(shareState(h.calculator,recipient)),plain(shared));
  assert.throws(()=>validatePrefill(h.calculator,{...shared,inputs:{...shared.inputs,sensible_effectiveness:75}}),/Choose total/);
  assert.throws(()=>validatePrefill(h.calculator,{...shared,wheel_points:{supply:'unknown'}}),/known station/);
});

const resolvedResult=()=>({wheel_states:{outside_air:{dry_bulb:35.123456789,relative_humidity:48.123456789,humidity_ratio:.012345678901,enthalpy:57.123456789},
  supply_outlet:{dry_bulb:27.123456789,relative_humidity:51.123456789,humidity_ratio:.009123456789,enthalpy:48.123456789},
  return_air:{dry_bulb:24.123456789,relative_humidity:45.123456789,humidity_ratio:.008123456789,enthalpy:42.123456789},
  exhaust_outlet:{dry_bulb:30.123456789,relative_humidity:49.123456789,humidity_ratio:.011123456789,enthalpy:53.123456789}},
  wheel_airflows:{outside_air:1.123456789,supply_outlet:1.06789123456789,return_air:.923456789,exhaust_outlet:1.03456789123456}});

test('station switching copies precise computed properties and airflow in retained independent units',async()=>{
  for(const system of ['SI','IP'])for(const stream of ['supply','exhaust']){
    const h=harness({system,configuration:{effectiveness_basis:'total',state_properties:{entering:['enthalpy','humidity_ratio'],leaving:['relative_humidity','dry_bulb']}}});
    h.saved.result=resolvedResult();
    const retained=plain(h.saved.inputs),station=stream==='supply'?'supply_outlet':'exhaust_outlet',resolved=h.saved.result;
    await h.choose(stream,'outlet');
    assert.equal(h.saved.wheel_points[stream],'outlet');
    const fields=activeFields(h.calculator,h.saved);
    for(const field of fields){
      if(field.state_group?.wheel_stream===stream){
        assert.equal(h.saved.native_values[field.key],resolved.wheel_states[station][field.property]);
        const conversion=field.unit_conversions[h.saved.input_units[field.key]]||{scale:1,offset:0};
        near(h.saved.inputs[field.key],(resolved.wheel_states[station][field.property]-conversion.offset)/conversion.scale);
      }else if(field.key===(stream==='supply'?'supply_airflow':'exhaust_airflow')){
        assert.equal(h.saved.native_values[field.key],resolved.wheel_airflows[station]);
        near(h.saved.inputs[field.key],resolved.wheel_airflows[station]*(system==='IP'?2118.880003289315:1));
      }else assert.equal(h.saved.inputs[field.key],retained[field.key]);
    }
    assert.equal(h.saved.result,null);
  }
});

test('a pending station switch waits for the current solve and rejects stale edits, navigation or reset',async()=>{
  for(const action of ['none','edit','navigation','reset','new choice']){
    let finish;
    const h=harness({calculate:saved=>new Promise(resolve=>{finish=()=>{saved.result=resolvedResult();resolve();};})});
    const retained=plain(h.saved.inputs),pending=h.choose('supply','outlet');
    assert.equal(h.saved.wheel_points.supply,undefined);
    if(action==='edit')h.saved.inputs.supply_airflow=2000;
    if(action==='navigation')h.state.selected='other-calculator';
    if(action==='reset')h.calculatorValues.set(h.calculator.id,h.initialValues(h.calculator));
    if(action==='new choice')h.selections.supply.value='inlet';
    finish();await pending;
    if(action==='none'){
      assert.equal(h.saved.wheel_points.supply,'outlet');
      near(h.saved.inputs.entering_temperature,27.123456789*1.8+32);
    }else{
      assert.equal(h.saved.wheel_points.supply,undefined,action);
      assert.equal(h.saved.inputs.entering_temperature,retained.entering_temperature,action);
      if(action==='edit')assert.equal(h.selections.supply.value,'inlet');
    }
  }
});

test('only the latest pending station switch applies when the same destination is chosen again',async()=>{
  const finishes=[];
  const h=harness({calculate:saved=>new Promise(resolve=>finishes.push(()=>{saved.result=resolvedResult();resolve();}))});
  const first=h.choose('supply','outlet'),middle=h.choose('exhaust','outlet'),last=h.choose('supply','outlet');
  finishes[0]();finishes[1]();await Promise.all([first,middle]);
  assert.deepEqual(plain(h.saved.wheel_points),{});
  finishes[2]();await last;
  assert.deepEqual(plain(h.saved.wheel_points),{supply:'outlet'});
});
