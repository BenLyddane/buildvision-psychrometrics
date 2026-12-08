const test=require('node:test');
const assert=require('node:assert/strict');
const {number,inputText}=require('../public/equation-format.js');

test('small humidity ratios, moisture changes and pressures remain distinguishable',()=>{
  assert.equal(number(.009880991523996), '0.009881');
  assert.equal(number(.01188104369075), '0.01188');
  assert.equal(number(.002), '0.002');
  assert.equal(number(-.002), '-0.002');
  assert.equal(number(.07472), '0.07472');
  for(const value of [1e-9,-1e-9,1.23456e-12,5e-300]){
    const displayed=number(value);
    assert.notEqual(Number(displayed),0);
    assert.ok(Math.abs((Number(displayed)-value)/value)<.0005,displayed);
  }
});

test('ordinary result values remain compact and zero has no negative sign',()=>{
  assert.equal(number(1234.56789),'1,234.57');
  assert.equal(number(32),'32');
  assert.equal(number(-0),'0');
  for(const value of ['', ' ',null,undefined])assert.equal(number(value),'');
});

test('typed precision survives blur and rerender, including scientific notation',()=>{
  for(const value of ['0.002','101.325','75.1234567891234','1.230000','1e-9']){
    assert.equal(inputText(value),value);
    assert.equal(Number(inputText(value)),Number(value));
  }
  assert.equal(inputText('-0.00'),'0');
  for(const value of ['', ' ',null,undefined])assert.equal(inputText(value),'');
});

test('converted values retain meaningful precision without floating point tails',()=>{
  assert.equal(inputText(0.1+0.2),'0.3');
  assert.equal(inputText(101.325),'101.325');
  assert.equal(inputText(.002),'0.002');
  assert.equal(inputText(-0),'0');
  for(const value of [(75-32)*5/9,.00988104369075,101325/6894.757293168,1/2118.880003289315,1e-15]){
    const displayed=Number(inputText(value));
    assert.ok(Math.abs((displayed-value)/value)<5e-12,`${value}: ${displayed}`);
  }
});
