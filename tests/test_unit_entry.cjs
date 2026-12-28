const test=require('node:test');
const assert=require('node:assert/strict');
const {parse}=require('../public/unit-entry.js');
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-9,`${actual} != ${expected}`);
test('temperature suffixes convert into native or chosen display units',()=>{
  near(parse('75 F','dry_bulb','SI').value,(75-32)*5/9);
  near(parse('24 °C','dry_bulb','IP').value,75.2);
  near(parse('75 fahrenheit','dry_bulb','SI','K').value,297.0388888888889);
  assert.equal(parse('24 degrees Celsius','dry_bulb','SI').unitLabel,'°C');
  assert.equal(parse('24','dry_bulb','SI','°F').converted,false);
});
test('humidity units are explicit and bare values follow the selected unit',()=>{
  near(parse('50%','relative_humidity','SI','fraction').value,.5);
  near(parse('0.5 fraction','relative_humidity','IP').value,50);
  near(parse('.5','relative_humidity','IP').value,.5);
  near(parse('65 gr/lb','humidity_ratio','SI').value,65/7000);
  near(parse('9 g/kg dry air','humidity_ratio','IP').value,.009);
});
test('enthalpy, volume and density use shared unit conversion',()=>{
  near(parse('20 Btu/lb','enthalpy','SI').value,46.52);
  near(parse('850 J/kg','enthalpy','IP','kJ/kg').value,.85);
  near(parse('13.5 ft^3/lb','specific_volume','SI').value,13.5/16.01846337396014);
  near(parse('1.2 kg/m³','density','IP').value,1.2/16.01846337396014);
});
test('numeric scientific notation is accepted without ambiguous loose parsing',()=>{
  near(parse(' 9e-3 kg/kg ','humidity_ratio','SI').value,.009);
  near(parse('0e-999 °C','dry_bulb','SI').value,0);
  for(const raw of ['NaN','Infinity','1e999','1e-999','1e','1.2.3','1,2','hello',''])assert.throws(()=>parse(raw,'dry_bulb','SI'));
  assert.throws(()=>parse('5e-324 g/kg','humidity_ratio','SI'));
  assert.throws(()=>parse('5e-324','humidity_ratio','SI','g/kg'));
});
test('incompatible or unknown suffixes are rejected',()=>{
  assert.throws(()=>parse('75 psi','dry_bulb','IP'),/Use/);
  assert.throws(()=>parse('50 C','relative_humidity','SI'),/Use/);
  assert.throws(()=>parse('9 gr','humidity_ratio','SI'),/Use/);
});
test('bounds are validated after conversion, including exclusive zero',()=>{
  assert.throws(()=>parse('101%','relative_humidity','SI'),/no more than/);
  assert.throws(()=>parse('-1 g/kg','humidity_ratio','SI'),/at least/);
  assert.throws(()=>parse('0 m³/kg','specific_volume','SI'),/more than/);
  assert.throws(()=>parse('200 F','dry_bulb','SI'),/no more than/);
  near(parse('-112 F','dry_bulb','SI').value,-80);
  near(parse('176 F','dry_bulb','SI').value,80);
});
