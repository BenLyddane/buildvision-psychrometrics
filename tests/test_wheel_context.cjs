const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../public/context-calculators.js'), 'utf8');
const currentInputsSource = source.slice(source.indexOf('    function currentInputs(id)'), source.indexOf('    async function open(id,'));
const plain = value => JSON.parse(JSON.stringify(value));

test('opening the wheel calculator preserves total mode, independent airflow and purge basis together', () => {
  const fields = [
    ['entering_temperature','°C'], ['entering_rh','%'], ['leaving_temperature','°C'], ['leaving_rh','%'],
    ['supply_airflow','m³/s'], ['exhaust_airflow','m³/s'], ['sensible_effectiveness','fraction'], ['latent_effectiveness','fraction'], ['purge_fraction','fraction']
  ].map(([key, unit]) => ({key, unit}));
  const calculator = {id:'enthalpy-wheel', inputs:fields, optional_inputs:[{key:'total_effectiveness',unit:'fraction'}, {key:'purge_volume_flow',unit:'m³/s'}]};
  const first = {label:'Outside air', dry_bulb:35, relative_humidity:50, specific_volume:.9};
  const second = {label:'Supply outlet', dry_bulb:27, relative_humidity:55};
  const prior = {effectiveness_mode:'total', total_effectiveness:.7123456789, sensible_effectiveness:null, latent_effectiveness:null,
    exhaust_inlet:{dry_bulb:24, relative_humidity:45, specific_volume:.85}, exhaust_dry_air_mass_flow:1.5, purge_fraction:.02, purge_volume_flow:.036};
  const result = {units:{system:'SI'}, pressure:101.325, dry_air_mass_flow:2, segments:[{from:0,wheel:prior}], inputs:{steps:[{purge_volume_flow:.036}]}};
  const context = {entries:()=>[calculator], api:{isFresh:()=>true,getSnapshot:()=>({atmosphereMode:'pressure'})},
    selectedStates:()=>({result,first,second}),fromIndex:0,toIndex:1};
  vm.createContext(context); vm.runInContext(currentInputsSource, context);
  const prepared = context.currentInputs('enthalpy-wheel');
  assert.equal(prepared.inputs.total_effectiveness,.7123456789);
  assert.equal(prepared.inputs.supply_airflow,1.8);
  assert.equal(prepared.inputs.exhaust_airflow,1.275);
  assert.equal(prepared.inputs.purge_volume_flow,.036);
  assert.equal(prepared.inputs.leaving_temperature,24);
  assert.equal(prepared.inputs.leaving_rh,45);
  for (const key of ['sensible_effectiveness','latent_effectiveness','purge_fraction']) assert.ok(!Object.hasOwn(prepared.inputs,key));
  assert.deepEqual(plain(prepared.wheel_points),{supply:'inlet',exhaust:'inlet'});
});
