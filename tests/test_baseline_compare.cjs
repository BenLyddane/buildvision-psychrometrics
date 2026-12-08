const test = require('node:test');
const assert = require('node:assert/strict');
const {capture, compare, totalLoad, LOAD_FACTOR} = require('../public/baseline-compare.js');
const result = (system='SI', overrides={}) => ({kind:'simulated_process', units:{system}, dry_air_mass_flow:1, segments:[{total_load:-10}], states:[{label:'Supply air',dry_bulb:20,relative_humidity:50,humidity_ratio:.008,enthalpy:40}], ...overrides});
const near = (actual, expected) => assert.ok(Math.abs(actual-expected)<1e-8, `${actual} != ${expected}`);
test('baseline and current preserve zero deltas through SI to IP conversion', () => {
  const baseline=capture(result(),0);
  const current=result('IP',{segments:[{total_load:-10*LOAD_FACTOR}],states:[{label:'Supply air',dry_bulb:68,relative_humidity:50,humidity_ratio:.008,enthalpy:40/2.326}]});
  const rows=compare(baseline,current,0);
  assert.equal(rows.length,5);rows.forEach(row=>near(row.delta,0));
  assert.equal(rows[0].unit,'°F');near(rows[2].before,56);
});
test('deltas use differences without applying temperature offsets', () => {
  const baseline=capture(result('IP',{states:[{label:'Before',dry_bulb:68,relative_humidity:50,humidity_ratio:.008,enthalpy:40/2.326}]}),0);
  const rows=compare(baseline,result('SI',{states:[{label:'After',dry_bulb:25,relative_humidity:55,humidity_ratio:.01,enthalpy:50}]}),0);
  near(rows[0].delta,5);near(rows[1].delta,5);near(rows[2].delta,2);near(rows[3].delta,10);
});
test('loads are withheld for missing flow, mixing, incompatible kinds and invalid segment loads', () => {
  const baseline=capture(result(),0);
  for(const current of [result('SI',{dry_air_mass_flow:null}),result('SI',{kind:'mixing'}),result('SI',{kind:'process'}),result('SI',{segments:[{total_load:null}]})]) {
    assert.equal(compare(baseline,current,0).some(row=>row.key==='load'),false);
  }
  assert.equal(totalLoad(result('SI',{segments:[]})),null);
});
test('capture remains compact and independent of live results', () => {
  const source=result('SI',{chart_svg:'<svg>large content</svg>'});
  const baseline=capture(source,0);source.states[0].dry_bulb=99;
  near(baseline.state.dry_bulb,20);assert.equal(baseline.chart_svg,undefined);assert.equal(baseline.units,'SI');
  assert.throws(()=>capture(result('SI',{states:[{dry_bulb:NaN}]}),0));
});
