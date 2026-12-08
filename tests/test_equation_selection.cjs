const test = require('node:test');
const assert = require('node:assert/strict');
const {activeFields, independentPair, selectedFormula, requestPayload} = require('../public/methodology.js');

const properties = ['dry_bulb', 'relative_humidity', 'enthalpy', 'humidity_ratio', 'wet_bulb', 'dew_point'];
const group = prefix => ({id: prefix, label: prefix, default_properties: ['dry_bulb', 'relative_humidity'],
  properties: properties.map(property => ({property, key: `${prefix}_${property}`}))});
const calculator = {id: 'state-loads', formula: 'Q = m(h2 - h1)', state_groups: [group('entering'), group('leaving')],
  inputs: ['entering_dry_bulb', 'entering_relative_humidity', 'leaving_dry_bulb', 'leaving_relative_humidity', 'pressure', 'mass'].map(key => ({key}))};

test('each equation air state keeps its own selectable pair and fixed flow inputs', () => {
  const saved = {state_properties: {entering: ['wet_bulb', 'relative_humidity'], leaving: ['enthalpy', 'humidity_ratio']}};
  const fields = activeFields(calculator, saved);
  assert.deepEqual(fields.map(field => field.key), ['entering_wet_bulb', 'entering_relative_humidity', 'leaving_enthalpy', 'leaving_humidity_ratio', 'pressure', 'mass']);
  assert.deepEqual(fields.slice(0, 4).map(field => [field.state_group.id, field.property_index]), [['entering', 0], ['entering', 1], ['leaving', 0], ['leaving', 1]]);
  assert.deepEqual(activeFields(calculator, {}).map(field => field.key), calculator.inputs.map(field => field.key));
});

test('requests contain only selected properties and their selected units', () => {
  const saved = {state_properties: {entering: ['wet_bulb', 'relative_humidity'], leaving: ['enthalpy', 'humidity_ratio']},
    inputs: {entering_dry_bulb: 99, entering_wet_bulb: '70', entering_relative_humidity: '50', leaving_enthalpy: 20, leaving_humidity_ratio: 0.01, pressure: 14.7, mass: 100},
    input_units: {entering_dry_bulb: '°F', entering_wet_bulb: '°F', entering_relative_humidity: '%', leaving_enthalpy: 'Btu/lb dry air', leaving_humidity_ratio: 'lb/lb dry air', pressure: 'psi', mass: 'lb/min'}};
  const payload = requestPayload(calculator, saved);
  assert.equal(payload.inputs.entering_wet_bulb, 70);
  assert.ok(!('entering_dry_bulb' in payload.inputs));
  assert.ok(!('entering_dry_bulb' in payload.input_units));
  assert.deepEqual(Object.keys(payload.inputs), Object.keys(payload.input_units));
  assert.ok(!('solve_for' in payload));
});

test('solve target changes known fields and formula without retaining the unknown input', () => {
  const equation = {id: 'sensible', inputs: [{key: 'cfm'}, {key: 'delta_temperature'}], formula: 'Q = 1.085 CFM ΔT', default_solve_for: 'heat_btuh',
    solve_for_options: [
      {key: 'heat_btuh', inputs: [{key: 'cfm'}, {key: 'delta_temperature'}], formula: 'Q = 1.085 CFM ΔT'},
      {key: 'cfm', inputs: [{key: 'heat_btuh'}, {key: 'delta_temperature'}], formula: 'CFM = Q / (1.085 ΔT)'},
    ]};
  const saved = {solve_for: 'cfm', inputs: {cfm: 1000, heat_btuh: -21700, delta_temperature: -20}, input_units: {cfm: 'CFM', heat_btuh: 'Btu/h', delta_temperature: '°F'}};
  assert.equal(selectedFormula(equation, saved), 'CFM = Q / (1.085 ΔT)');
  assert.deepEqual(requestPayload(equation, saved), {calculator_id: 'sensible', solve_for: 'cfm', inputs: {heat_btuh: -21700, delta_temperature: -20}, input_units: {heat_btuh: 'Btu/h', delta_temperature: '°F'}});
  assert.deepEqual(activeFields(equation, {}).map(field => field.key), ['cfm', 'delta_temperature']);
});

test('dependent moisture pair and duplicate properties are unavailable', () => {
  for (const property of properties) assert.equal(independentPair(property, property), false);
  assert.equal(independentPair('dew_point', 'humidity_ratio'), false);
  assert.equal(independentPair('humidity_ratio', 'dew_point'), false);
  assert.equal(independentPair('relative_humidity', 'wet_bulb'), true);
  assert.equal(independentPair('enthalpy', 'humidity_ratio'), true);
});
