const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const units = require('../public/input-units.js');

test('display formatting limits decimals without grouping, trailing zeroes or negative zero', () => {
  for (const [value, expected] of [[1234.56789, '1234.57'], [24, '24'], [1.2, '1.2'], [-0, '0'], [-.001, '-1e-3'], [.00987, '0.00987'], [1e-9, '1e-9'], ['', ''], [' ', ''], [null, '']]) {
    assert.equal(units.format(value), expected);
  }
});

test('small humidity ratios, densities and process loads remain meaningful in every display unit', () => {
  for (const [from, to, factor] of [['g/kg', 'kg/kg', 1000], ['grains/lb', 'lb/lb', 7000]]) {
    for (const ratio of [.0051, .009, .0149]) {
      const converted = units.convert(ratio * factor, 'humidity_ratio', from, to);
      const input = {value: ''};
      units.setDisplayValue(input, converted);
      assert.equal(Number(input.value), ratio);
      assert.equal(units.readDisplayValue(input), converted);
      assert.equal(Number(units.formatResult(converted)), ratio);
    }
  }
  assert.equal(units.formatResult(.07451), '0.07451');
  assert.equal(Number(units.formatResult(-.00023)), -.00023);
  assert.equal(units.formatResult(101.325, 3), '101.325');
  assert.equal(units.formatResult(1234.567, 1), '1,234.6');
});

test('small nonzero inputs remain distinguishable from zero without losing their exact values', () => {
  for (const value of [1e-7, -1e-7, .00000123456789, Number.MIN_VALUE]) {
    const input = {value: ''};
    units.setDisplayValue(input, value);
    assert.notEqual(Number(input.value), 0);
    assert.equal(units.readDisplayValue(input), value);
  }
});

test('formatted inputs retain raw precision until the user edits them', () => {
  const input = {value: ''}, original = 101.325;
  units.setDisplayValue(input, original);
  assert.equal(input.value, '101.33');
  assert.equal(units.readDisplayValue(input), original);
  input.value = '99.123456';
  assert.equal(units.readDisplayValue(input), '99.123456');
  units.setDisplayValue(input, original);
  units.clearDisplayValue(input);
  assert.equal(units.readDisplayValue(input), '101.33');
});

test('committing invalid text leaves it visible instead of displaying a different decimal value', () => {
  for (const raw of ['0x10', '0b10', '0o10', '1e-999', '12.1.2']) {
    const input = {value: ''};
    units.setDisplayValue(input, raw);
    assert.equal(input.value, raw);
    assert.throws(() => units.convert(units.readDisplayValue(input), 'dry_bulb', '°C', '°C'));
  }
  assert.equal(units.convert(' +.25e+2 ', 'dry_bulb', '°C', '°C'), 25);
  assert.equal(units.convert('10.', 'dry_bulb', '°C', '°C'), 10);
});

test('repeated unit changes use raw values instead of the rounded display', () => {
  const input = {value: ''}, original = .0123456789123;
  units.setDisplayValue(input, original);
  for (let index = 0; index < 100; index++) {
    units.setDisplayValue(input, units.convert(units.readDisplayValue(input), 'humidity_ratio', 'kg/kg', 'grains/lb'));
    units.setDisplayValue(input, units.convert(units.readDisplayValue(input), 'humidity_ratio', 'grains/lb', 'kg/kg'));
  }
  assert.equal(input.value, '0.01235');
  assert.ok(Math.abs(units.readDisplayValue(input) - original) < 1e-14);
});

test('explicit-unit entry rounds on commit while retaining the converted value', () => {
  const listeners = new Map();
  const input = {value: '', dataset: {property: 'dry_bulb'}, validity: {valid: true}, classList: {add() {}},
    matches: () => true, closest: () => ({querySelector: () => ({value: '°C'})}),
    setCustomValidity(message) { this.validity.valid = !message; }, removeAttribute() {}, setAttribute() {}};
  const document = {querySelectorAll: () => [input], addEventListener(name, listener) { listeners.set(name, listener); }};
  const window = {PsychroInputUnits: units, PsychroApp: {getSnapshot: () => ({units: 'SI'})}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/unit-entry.js'), 'utf8'), {window, document});
  input.value = '75 F';
  listeners.get('input')({target: input});
  const converted = window.PsychroUnitEntry.read(input);
  listeners.get('focusout')({target: input});
  assert.equal(input.value, '23.89');
  assert.equal(window.PsychroUnitEntry.read(input), converted);
  assert.ok(Math.abs(converted - (75 - 32) * 5 / 9) < 1e-12);
  listeners.get('input')({target: input});
  assert.equal(window.PsychroUnitEntry.read(input), 23.89);
});
