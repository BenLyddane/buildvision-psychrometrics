const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {activeFields, availableFields, independentPair, shareState, validatePrefill} = require('../public/methodology.js');
const source = fs.readFileSync(require.resolve('../public/methodology.js'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const field = (key, unit, value = 1) => ({key, property: key, label: key, unit, units: [unit], default: value});
function stateCalculator() {
  const properties = [field('dry_bulb', '°C', 25), field('wet_bulb', '°C', 18), field('relative_humidity', '%', 50),
    field('enthalpy', 'kJ/kg dry air', 50), field('dew_point', '°C', 13), field('humidity_ratio', 'kg/kg dry air', .01)];
  return {id: 'air-state', inputs: [properties[0], properties[2], field('pressure', 'kPa', 101.325)],
    state_groups: [{id: 'air', label: 'Air', properties, default_properties: ['dry_bulb', 'relative_humidity']}]};
}
function harness(calculator, {catalog = [calculator], system = 'IP'} = {}) {
  const state = {selected: calculator.id, preferredSystem: system, group: 'Common', query: ''};
  const calculatorValues = new Map(), entries = catalog.map(calculator => ({calculator})), education = {}, window = {}, events = [];
  const context = {state, calculatorValues, entries, education, window, shareState, validatePrefill,
    activeFields, availableFields, independentPair, fieldUnits: value => value.units || [value.unit],
    entryById: new Map([[calculator.id, {calculator}]]), search: {value: ''},
    renderDetail() {}, renderNavigation() {}, cancelCalculation() {},
    history: {replaceState(...args) {events.push(args);}}, document: {dispatchEvent(event) {events.push(event);}},
    CustomEvent: class {constructor(type, options) {this.type = type;this.detail = options.detail;}},
  };
  vm.createContext(context);
  const helpers = source.slice(source.indexOf('    function choices(field)'), source.indexOf('    function variableRows(equation)'));
  vm.runInContext(helpers, context);
  vm.runInContext(source.slice(source.indexOf('    const allowedOutputUnits='), source.indexOf('    renderNavigation();revealEquation();')), context);
  const saved = context.initialValues(calculator);
  calculatorValues.set(calculator.id, saved);
  return {state, calculatorValues, events, saved, api: window.PsychroCalculatorExplorer, education, initialValues: context.initialValues};
}

test('sharing round trips selected property order, exact values and independent display units', () => {
  const calculator = stateCalculator(), h = harness(calculator);
  Object.assign(h.saved, {state_properties: {air: ['relative_humidity', 'wet_bulb']},
    inputs: {relative_humidity: '48.1234567890123', wet_bulb: 18.0123456789012, pressure: '101.325', dry_bulb: 999},
    input_units: {relative_humidity: '%', wet_bulb: '°C', pressure: 'kPa', dry_bulb: '°C'},
    output_units: {enthalpy: 'kJ/kg dry air'}, output_system: 'SI', result: {private: 'computed'}, signature: 'do not serialize'});
  const shared = plain(h.api.getShareState());
  assert.deepEqual(Object.keys(shared.inputs), ['relative_humidity', 'wet_bulb', 'pressure']);
  assert.ok(!Object.hasOwn(shared, 'result'));
  assert.ok(!Object.hasOwn(shared, 'signature'));
  assert.equal(h.education.calculators, h.api);
  const recipient = harness(calculator);
  recipient.api.open(shared.id, shared);
  assert.deepEqual(plain(recipient.api.getShareState()), shared);
  assert.equal(recipient.state.preferredSystem, 'SI');
  assert.equal(recipient.calculatorValues.get(shared.id).diagram_units, 'SI');
  assert.equal(recipient.calculatorValues.get(shared.id).native_values.wet_bulb, 18.0123456789012);
  shared.state_pairs.air.reverse();
  assert.deepEqual(plain(h.saved.state_properties.air), ['relative_humidity', 'wet_bulb']);
});

test('sharing preserves unfinished fields and excludes inactive inputs', () => {
  const h = harness(stateCalculator());
  h.saved.inputs.dry_bulb = '';
  h.saved.inputs.not_selected = '100';
  const shared = plain(h.api.getShareState());
  assert.equal(shared.inputs.dry_bulb, '');
  assert.ok(!Object.hasOwn(shared.inputs, 'not_selected'));
  h.api.open(shared.id, shared);
  assert.equal(h.saved.inputs.dry_bulb, '');
  assert.equal(h.calculatorValues.get(shared.id).native_values.dry_bulb, null);
});

test('solve directions and alternative purge inputs survive sharing', () => {
  const flow = field('flow', 'CFM', 1000), heat = field('heat', 'kW', 10), delta = field('delta', '°C', 10);
  const sensible = {id: 'heat', inputs: [flow, delta], default_solve_for: 'heat', solve_for_options: [
    {key: 'heat', inputs: [flow, delta]}, {key: 'flow', inputs: [heat, delta]},
  ]};
  const purge = {id: 'wheel', inputs: [flow, field('purge_fraction', '%', 5)], optional_inputs: [field('purge_volume', 'CFM', 50)],
    input_basis: {id: 'purge', default: 'fraction', options: [{key: 'fraction', field: 'purge_fraction'}, {key: 'volume', field: 'purge_volume'}]}};
  for (const [calculator, options] of [[sensible, {solve_for: 'flow', inputs: {heat: 12.34567890123, delta: 10}}],
    [purge, {inputs: {flow: 1234.567890123, purge_volume: 45.678901234}}]]) {
    const h = harness(calculator);h.api.open(calculator.id, options);
    const shared = plain(h.api.getShareState()), recipient = harness(calculator);
    recipient.api.open(shared.id, shared);
    assert.deepEqual(plain(recipient.api.getShareState()), shared);
  }
});

test('malformed shared equation settings fail before changing live state', () => {
  for (const corrupt of [
    saved => {saved.id = 'unknown';},
    saved => {saved.inputs.dry_bulb = true;},
    saved => {saved.inputs.dry_bulb = {};},
    saved => {saved.inputs.dry_bulb = 'Infinity';},
    saved => {saved.inputs = [];},
    saved => {saved.inputs.extra = 25;},
    saved => {saved.input_units.dry_bulb = 'psi';},
    saved => {saved.output_system = 'UNKNOWN';},
    saved => {saved.output_units.enthalpy = 'unsupported';},
    saved => {saved.output_units['constructor.prototype'] = '°C';},
    saved => {saved.solve_for = 'not-a-target';},
    saved => {saved.state_pairs.air = ['dry_bulb', 'dry_bulb'];},
    saved => {saved.state_pairs.air = ['dew_point', 'humidity_ratio'];},
    saved => {saved.state_pairs.air = ['wet_bulb', 'relative_humidity'];},
    saved => {saved.state_pairs.air = null;},
    saved => {saved.state_pairs.air = '';},
    saved => {saved.state_pairs.unknown = ['dry_bulb', 'relative_humidity'];},
  ]) {
    const h = harness(stateCalculator()), shared = plain(h.api.getShareState()), previous = plain(h.state), retained = h.saved;
    shared.output_system = 'SI';corrupt(shared);
    assert.throws(() => h.api.open('air-state', shared));
    assert.deepEqual(plain(h.state), previous);
    assert.equal(h.calculatorValues.get('air-state'), retained);
    assert.deepEqual(h.events, []);
  }
});

test('existing contextual prefill infers a valid property pair without share-only fields', () => {
  const h = harness(stateCalculator());
  h.api.open('air-state', {inputs: {enthalpy: 42, humidity_ratio: .008, pressure: 100},
    input_units: {enthalpy: 'kJ/kg dry air', humidity_ratio: 'kg/kg dry air'}, system: 'SI'});
  const shared = plain(h.api.getShareState());
  assert.deepEqual(shared.state_pairs.air, ['enthalpy', 'humidity_ratio']);
  assert.deepEqual(shared.inputs, {enthalpy: 42, humidity_ratio: .008, pressure: 100});
});

test('restoring shared equations can retain the complete URL for reload', () => {
  const h = harness(stateCalculator()), shared = h.api.getShareState();
  h.api.open(shared.id, {...shared, updateHash: false});
  assert.equal(h.events.some(Array.isArray), false);
  assert.equal(h.events.at(-1).type, 'psychro:calculator-selected');
  h.api.open(shared.id, shared);
  assert.deepEqual(plain(h.events.find(Array.isArray)), [null, '', '#calculator-air-state']);
});

// Run against a fresh catalog exported from the Python backend when requested:
// PSYCHRO_SHARING_CATALOG=/tmp/catalog.json node --test tests/test_equation_sharing.cjs
if (process.env.PSYCHRO_SHARING_CATALOG) test('every catalog option survives an equation share round trip', t => {
  const {calculators, cases} = JSON.parse(fs.readFileSync(process.env.PSYCHRO_SHARING_CATALOG, 'utf8'));
  const counts = {calculators: calculators.length, configurations: 0, roundTrips: 0, inputUnits: 0, outputUnits: 0};
  for (const calculator of calculators) for (const system of ['SI', 'IP']) {
    const h = harness(calculator, {catalog: calculators, system});
    const configurations = (calculator.solve_for_options || [null]).flatMap(option => {
      const configuration = {solve_for: option?.key};
      const variants = [configuration];
      if (calculator.input_basis) for (const basis of calculator.input_basis.options) {
        variants.push({...configuration, input_basis: {[calculator.input_basis.id]: basis.key}});
      }
      for (const group of calculator.state_groups || []) for (const first of group.properties) for (const second of group.properties) {
        if (independentPair(first.property, second.property)) variants.push({...configuration, state_properties: {[group.id]: [first.property, second.property]}});
      }
      return variants;
    });
    function roundTrip(saved) {
      h.calculatorValues.set(calculator.id, saved);
      const shared = plain(h.api.getShareState());
      h.calculatorValues.delete(calculator.id);
      h.api.open(shared.id, {...shared, updateHash: false});
      assert.deepEqual(plain(h.api.getShareState()), shared, `${calculator.id}: ${JSON.stringify(shared)}`);
      assert.equal(h.calculatorValues.get(shared.id).diagram_units, system);
      counts.roundTrips++;
    }
    for (const configuration of configurations) {
      counts.configurations++;
      roundTrip(h.initialValues(calculator, {}, {}, system, configuration));
      for (const input of activeFields(calculator, configuration)) for (const unit of input.units || [input.unit]) {
        roundTrip(h.initialValues(calculator, {[input.key]: unit}, {}, system, configuration));
        counts.inputUnits++;
      }
    }
    for (const result of cases.filter(item => item.id === calculator.id)) {
      for (const output of result.outputs) for (const unit of output.units || [output.unit]) {
        roundTrip(h.initialValues(calculator, {}, {[output.key]: unit}, system, {solve_for: result.solve_for}));
        counts.outputUnits++;
      }
    }
  }
  assert.ok(counts.configurations > calculators.length);
  t.diagnostic(JSON.stringify(counts));
});
