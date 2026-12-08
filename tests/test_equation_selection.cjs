const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {activeFields, availableFields, independentPair, selectedFormula, requestPayload} = require('../public/methodology.js');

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


test('diagram presentation units follow the selected system without altering independent input units', () => {
  const saved = {diagram_units: 'IP', inputs: Object.fromEntries(calculator.inputs.map(field => [field.key, 1])), input_units: {pressure: 'Pa', mass: 'kg/s'}};
  const result = requestPayload(calculator, saved);
  assert.equal(result.diagram_units, 'IP');
  assert.equal(result.input_units.pressure, 'Pa');
  assert.equal(result.input_units.mass, 'kg/s');
  assert.ok(!Object.hasOwn(requestPayload(calculator, {...saved, diagram_units: undefined}), 'diagram_units'));
});

// Exercise the production defaults and direction-switch handlers with a small
// DOM boundary. The deferred calculation represents the actual network wait.
function solveHarness(equation, {system = 'IP', calculate} = {}) {
  const source = fs.readFileSync(require.resolve('../public/methodology.js'), 'utf8');
  const helpers = source.slice(source.indexOf('    function choices(field)'), source.indexOf('    function variableRows(equation)'));
  const selection = {value: equation.default_solve_for, focus() {}}, calculatorValues = new Map();
  const state = {selected: equation.id, preferredSystem: system};
  const context = {
    activeFields, availableFields, calculatorValues, state, solveRevision: 0, debounce: null, clearTimeout,
    detail: {querySelector: () => selection},
    requestSignature: (calculator, saved) => JSON.stringify(requestPayload(calculator, saved)),
    calculate: () => calculate?.(calculatorValues.get(equation.id)),
    invalidate() {const saved = calculatorValues.get(equation.id); saved.result = null; saved.signature = null;},
    renderCalculator() {},
  };
  const handlers = vm.runInNewContext(`${helpers}; ({initialValues, changeSolveFor, changeInputBasis});`, context);
  const saved = handlers.initialValues(equation);
  calculatorValues.set(equation.id, saved);
  return {saved, selection, state, calculatorValues, context, ...handlers,
    select(key) {selection.value = key; return handlers.changeSolveFor({calculator: equation}, key);}};
}

function liquidEquation() {
  const field = (key, unit, si, siScale, value) => ({key, unit, default: value, units: [unit, si],
    preferred_units: {IP: unit, SI: si}, unit_conversions: {[unit]: {scale: 1, offset: 0}, [si]: {scale: siScale, offset: 0}}});
  const inputs = [field('gpm', 'US GPM', 'L/s', 1 / .0630901964, 24),
    field('delta_temperature', '°F', 'K', 1.8, 10),
    field('fluid_density', 'lb/US gal', 'kg/m³', 1 / 119.82642731689663, 8.33),
    field('specific_heat', 'Btu/(lb·°F)', 'kJ/(kg·K)', 1 / 4.1868, 1)];
  const fields = [field('heat_btuh', 'Btu/h', 'kW', 3412.14163312794, 119952), ...inputs];
  return {id: 'hydronic-fluid-heat', inputs, default_solve_for: 'heat_btuh',
    solve_for_options: fields.map(unknown => ({key: unknown.key, inputs: fields.filter(known => known.key !== unknown.key)}))};
}

test('all five liquid solve directions reset to complete defaults in retained units', () => {
  const equation = liquidEquation(), h = solveHarness(equation, {system: 'SI'});
  for (const option of equation.solve_for_options) {
    const defaults = h.initialValues(equation, {delta_temperature: '°F'}, {heat_btuh: 'kW'}, 'SI', {solve_for: option.key});
    assert.equal(defaults.solve_for, option.key);
    assert.equal(defaults.output_units.heat_btuh, 'kW');
    assert.deepEqual(Object.keys(defaults.inputs), option.inputs.map(field => field.key));
    for (const field of option.inputs) {
      assert.equal(defaults.native_values[field.key], field.default);
      assert.ok(Number.isFinite(defaults.inputs[field.key]));
      assert.equal(defaults.input_units[field.key], field.key === 'delta_temperature' ? '°F' : field.preferred_units.SI);
    }
  }
});

test('changing liquid direction waits for the current result and retains precision and known inputs', async () => {
  const equation = liquidEquation();
  let finish;
  const h = solveHarness(equation, {system: 'SI', calculate: saved => new Promise(resolve => {
    finish = () => {saved.result = {results: [{key: 'heat_btuh', native_value: 123456.789012345, native_unit: 'Btu/h', value: 36.18, unit: 'kW'}]}; resolve();};
  })});
  const existing = {...h.saved.inputs};
  const changing = h.select('gpm');
  assert.equal(h.saved.solve_for, 'heat_btuh');
  finish();
  await changing;
  assert.equal(h.saved.solve_for, 'gpm');
  assert.equal(h.saved.native_values.heat_btuh, 123456.789012345);
  assert.equal(h.saved.input_units.heat_btuh, 'kW');
  assert.equal(h.saved.inputs.heat_btuh, 123456.789012345 / 3412.14163312794);
  for (const key of ['delta_temperature', 'fluid_density', 'specific_heat']) assert.equal(h.saved.inputs[key], existing[key]);
  assert.deepEqual(Object.keys(requestPayload(equation, h.saved).inputs), ['heat_btuh', 'delta_temperature', 'fluid_density', 'specific_heat']);
});

test('successive liquid inverses carry the newly solved property into the next direction', async () => {
  const equation = liquidEquation(), h = solveHarness(equation);
  h.saved.result = {results: [{key: 'heat_btuh', native_value: 119952, native_unit: 'Btu/h'}]};
  await h.select('specific_heat');
  h.saved.result = {results: [{key: 'specific_heat', native_value: .987654321098765, native_unit: 'Btu/(lb·°F)'}]};
  await h.select('fluid_density');
  assert.equal(h.saved.native_values.specific_heat, .987654321098765);
  assert.equal(h.saved.inputs.heat_btuh, 119952);
  assert.equal(h.saved.inputs.gpm, 24);
  assert.equal(h.saved.inputs.delta_temperature, 10);
  assert.deepEqual(Object.keys(requestPayload(equation, h.saved).inputs), ['heat_btuh', 'gpm', 'delta_temperature', 'specific_heat']);
});

test('a stale direction request cannot overwrite a newer choice or another calculator', async () => {
  const equation = liquidEquation();
  for (const action of ['new choice', 'navigation', 'reset', 'input edit']) {
    let finish;
    const h = solveHarness(equation, {calculate: () => new Promise(resolve => {finish = resolve;})});
    const changing = h.select('gpm');
    if (action === 'new choice') h.selection.value = 'specific_heat';
    if (action === 'navigation') h.state.selected = 'hvac-water-gpm';
    if (action === 'reset') h.calculatorValues.set(equation.id, h.initialValues(equation));
    if (action === 'input edit') h.saved.inputs.delta_temperature = 15;
    finish();
    await changing;
    assert.equal(h.saved.solve_for, 'heat_btuh', action);
    assert.ok(!Object.hasOwn(h.saved.inputs, 'heat_btuh'), action);
    if (action === 'input edit') assert.equal(h.selection.value, 'heat_btuh');
  }
});

test('switching before the scheduled calculation runs cancels its timer', async () => {
  const equation = liquidEquation();
  let finish, scheduledCalls = 0;
  const h = solveHarness(equation, {calculate: saved => new Promise(resolve => {
    finish = () => {saved.result = {results: [{key: 'heat_btuh', native_value: 119952, native_unit: 'Btu/h'}]}; resolve();};
  })});
  h.context.debounce = setTimeout(() => {scheduledCalls++;}, 0);
  const changing = h.select('gpm');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduledCalls, 0);
  assert.equal(h.context.debounce, null);
  finish();
  await changing;
  assert.equal(h.saved.inputs.heat_btuh, 119952);
});

test('rapid solve changes keep only the latest request even when the target repeats', async () => {
  const equation = liquidEquation(), finishes = [];
  const h = solveHarness(equation, {calculate: saved => new Promise(resolve => {
    finishes.push(result => {if (result) saved.result = result; resolve();});
  })});
  const first = h.select('gpm'), middle = h.select('specific_heat'), latest = h.select('gpm');
  finishes[0]();
  finishes[1]();
  await Promise.all([first, middle]);
  assert.equal(h.saved.solve_for, 'heat_btuh');
  assert.ok(!Object.hasOwn(h.saved.inputs, 'heat_btuh'));
  finishes[2]({results: [{key: 'heat_btuh', native_value: 119952, native_unit: 'Btu/h'}]});
  await latest;
  assert.equal(h.saved.solve_for, 'gpm');
  assert.equal(h.saved.inputs.heat_btuh, 119952);
});

test('purge basis selects only the requested numeric field and compatible units', () => {
  const wheel={id:'enthalpy-wheel',inputs:[{key:'supply_airflow'},{key:'purge_fraction'}],optional_inputs:[{key:'purge_volume_flow'}],input_basis:{id:'purge',default:'fraction',options:[{key:'fraction',field:'purge_fraction'},{key:'volume',field:'purge_volume_flow'}]}};
  const saved={inputs:{supply_airflow:2000,purge_fraction:5,purge_volume_flow:100},input_units:{supply_airflow:'CFM',purge_fraction:'%',purge_volume_flow:'CFM'}};
  assert.deepEqual(activeFields(wheel,saved).map(field=>field.key),['supply_airflow','purge_fraction']);
  assert.deepEqual(requestPayload(wheel,{...saved,input_basis:{purge:'volume'}}),{calculator_id:'enthalpy-wheel',inputs:{supply_airflow:2000,purge_volume_flow:100},input_units:{supply_airflow:'CFM',purge_volume_flow:'CFM'}});
});

function purgeEquation() {
  return {id:'enthalpy-wheel',inputs:[{key:'supply_airflow',default:1,unit:'m³/s'},
    {key:'purge_fraction',default:.05,unit:'fraction',units:['fraction','%'],preferred_units:{IP:'%',SI:'%'},unit_conversions:{'%':{scale:.01,offset:0}}}],
    optional_inputs:[{key:'purge_volume_flow',default:0,unit:'m³/s',units:['m³/s','CFM'],preferred_units:{IP:'CFM',SI:'m³/s'},unit_conversions:{CFM:{scale:1/2118.880003289315,offset:0}}}],
    input_basis:{id:'purge',default:'fraction',options:[{key:'fraction',field:'purge_fraction'},{key:'volume',field:'purge_volume_flow'}]}};
}

test('purge basis changes preserve full precision using native result values', async () => {
  const equation=purgeEquation(),precise=.0456789012345678;
  const h=solveHarness(equation,{calculate:saved=>{saved.result={results:[{key:'purge_volume_flow',native_value:precise,native_unit:'m³/s',value:96.79,unit:'CFM'}]};}});
  h.selection.value='volume';await h.changeInputBasis({calculator:equation},'volume');
  assert.equal(h.saved.input_basis.purge,'volume');
  assert.equal(h.saved.native_values.purge_volume_flow,precise);
  assert.equal(h.saved.inputs.purge_volume_flow,precise*2118.880003289315);
  assert.ok(!Object.hasOwn(requestPayload(equation,h.saved).inputs,'purge_fraction'));
});

test('editing during a pending purge basis change restores the visible current basis', async () => {
  const equation=purgeEquation();let finish;
  const h=solveHarness(equation,{calculate:()=>new Promise(resolve=>{finish=resolve;})});
  h.selection.value='volume';const pending=h.changeInputBasis({calculator:equation},'volume');
  h.saved.inputs.supply_airflow=2;finish();await pending;
  assert.equal(h.selection.value,'fraction');
  assert.equal(h.saved.input_basis.purge,undefined);
  assert.equal(h.saved.inputs.supply_airflow,2);
  assert.ok(!Object.hasOwn(h.saved.inputs,'purge_volume_flow'));
});
