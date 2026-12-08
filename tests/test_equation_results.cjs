const test = require('node:test');
const assert = require('node:assert/strict');
const {displayedResults, conversionPresentation, sameUnit} = require('../public/equation-results.js');
const {number} = require('../public/equation-format.js');

// Canonical values and affine units match the server response contract. Expected
// displayed values below use familiar independent conversion reference points.
const families = {
  temperature: {preferred: ['°C', '°F'], units: {'°C': [1, 0], '°F': [5 / 9, -32 * 5 / 9], K: [1, -273.15], '°R': [5 / 9, -273.15]}},
  humidity_ratio: {preferred: ['g/kg dry air', 'grains/lb dry air'], units: {'kg/kg dry air': [1, 0], 'lb/lb dry air': [1, 0], 'g/kg dry air': [.001, 0], 'grains/lb dry air': [1 / 7000, 0]}},
  pressure: {preferred: ['kPa', 'psi'], units: {kPa: [1000, 0], Pa: [1, 0], psi: [6894.757293168, 0], bar: [100000, 0], hPa: [100, 0], mbar: [100, 0]}},
  length: {preferred: ['m', 'ft'], units: {m: [1, 0], ft: [.3048, 0]}},
  heat_rate: {preferred: ['kW', 'Btu/h'], units: {kW: [1, 0], W: [.001, 0], 'Btu/h': [1 / 3412.14163312794, 0], 'refrigeration tons': [12000 / 3412.14163312794, 0]}},
  enthalpy: {preferred: ['kJ/kg dry air', 'Btu/lb dry air'], units: {'kJ/kg dry air': [1, 0], 'J/kg dry air': [.001, 0], 'Btu/lb dry air': [2.326, 0]}},
  mass_flow: {preferred: ['kg/s', 'lb/min'], units: {'kg/s': [1, 0], 'lb/min': [1 / 2.2046226218487757 / 60, 0], 'kg/h': [1 / 3600, 0]}},
  volume_flow: {preferred: ['m³/s', 'CFM'], units: {'m³/s': [1, 0], 'L/s': [.001, 0], CFM: [1 / 2118.880003289315, 0], 'ft³/min': [1 / 2118.880003289315, 0]}},
};
function row(key, quantity, nativeUnit, canonicalValue, extra = {}) {
  const family = families[quantity], [nativeScale, nativeOffset] = family.units[nativeUnit];
  const value = (canonicalValue - nativeOffset) / nativeScale;
  return {key, label: key, quantity, native_value: value, native_unit: nativeUnit, value, unit: nativeUnit,
    units: [nativeUnit, ...Object.keys(family.units).filter(unit => unit !== nativeUnit)],
    unit_conversions: Object.fromEntries(Object.entries(family.units).map(([unit, [scale, offset]]) =>
      [unit, {scale: scale / nativeScale, offset: (offset - nativeOffset) / nativeScale}])),
    preferred_units: {SI: family.preferred[0], IP: family.preferred[1]}, ...extra};
}
function temperature(unit, input) {
  const [scale, offset] = families.temperature.units[unit], celsius = input * scale + offset;
  return {calculator_id: 'temperature-unit-conversion', inputs: {temperature_c: input},
    effective_input_units: {temperature_c: unit}, results: [
      row('fahrenheit', 'temperature', '°F', celsius, {conversion_input: 'temperature_c'}),
      row('kelvin', 'temperature', 'K', celsius, {conversion_input: 'temperature_c', equivalent_to: 'fahrenheit'}),
    ]};
}
const temperatureCalculator = {method: 'unit_conversion', inputs: [{key: 'temperature_c', symbol: 'T', label: 'Temperature'}]};
const saved = (result, system = 'IP', output_units = {}) => ({input_units: result.effective_input_units, output_system: system, output_units});
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9 * Math.max(1, Math.abs(expected)), `${actual} differs from ${expected}`);

test('Fahrenheit inputs default to Celsius and Celsius inputs default to Fahrenheit', () => {
  for (const [unit, input, expectedUnit, expected] of [
    ['°F', 77, '°C', 25], ['°C', 25, '°F', 77], ['°F', 32, '°C', 0],
    ['°C', 0, '°F', 32], ['°F', 0, '°C', -17.77777777777778],
    ['°F', -40, '°C', -40], ['°C', -40, '°F', -40],
  ]) {
    const result = temperature(unit, input);
    for (const system of ['SI', 'IP']) {
      const actual = displayedResults(result, saved(result, system));
      assert.equal(actual[0].unit, expectedUnit);
      near(actual[0].value, expected);
      assert.equal(actual[1].unit, 'K');
      near(actual[1].value, unit === '°C' ? input + 273.15 : (input - 32) / 1.8 + 273.15);
    }
  }
});

test('kelvin and Rankine preserve absolute-temperature offsets in both directions', () => {
  for (const [unit, input, target, expected] of [
    ['K', 273.15, '°C', 0], ['°R', 491.67, '°C', 0], ['K', 0, '°F', -459.67],
    ['°R', 0, 'K', 0], ['°C', 0, '°R', 491.67], ['°F', 32, 'K', 273.15],
  ]) {
    const result = temperature(unit, input), state = saved(result, 'IP', {fahrenheit: target});
    const actual = displayedResults(result, state).find(item => item.key === 'fahrenheit');
    assert.equal(actual.unit, target);
    near(actual.value, expected);
  }
});

test('all converter families choose useful output units independently of the preset', () => {
  const cases = [
    temperature('°F', 77),
    {effective_input_units: {humidity_ratio: 'grains/lb dry air'}, results: [
      row('g_per_kg', 'humidity_ratio', 'g/kg dry air', .01, {conversion_input: 'humidity_ratio'}),
      row('grains_per_lb', 'humidity_ratio', 'grains/lb dry air', .01, {conversion_input: 'humidity_ratio', equivalent_to: 'g_per_kg'}),
      row('lb_per_lb', 'humidity_ratio', 'lb/lb dry air', .01, {conversion_input: 'humidity_ratio', equivalent_to: 'g_per_kg'}),
    ]},
    {effective_input_units: {pressure_kpa: 'psi', elevation_m: 'm'}, results: [
      row('pressure_psi', 'pressure', 'psi', 101325, {conversion_input: 'pressure_kpa'}),
      row('pressure_pa', 'pressure', 'Pa', 101325, {conversion_input: 'pressure_kpa', equivalent_to: 'pressure_psi'}),
      row('elevation_ft', 'length', 'ft', 1000, {conversion_input: 'elevation_m'}),
    ]},
    {effective_input_units: {heat_kw: 'Btu/h', enthalpy: 'kJ/kg dry air', mass_flow: 'lb/min', volume_flow: 'ft³/min'}, results: [
      row('heat_btuh', 'heat_rate', 'Btu/h', 10, {conversion_input: 'heat_kw'}),
      row('enthalpy_btulb', 'enthalpy', 'Btu/lb dry air', 50, {conversion_input: 'enthalpy'}),
      row('mass_flow_lbmin', 'mass_flow', 'lb/min', 1, {conversion_input: 'mass_flow'}),
      row('cfm', 'volume_flow', 'CFM', 1, {conversion_input: 'volume_flow'}),
    ]},
  ];
  for (const result of cases) {
    for (const system of ['SI', 'IP']) {
      const rows = displayedResults(result, saved(result, system));
      assert.deepEqual(new Set(rows.map(item => item.conversion_input)), new Set(Object.keys(result.effective_input_units)));
      rows.forEach((item, index) => {
        assert.equal(sameUnit(item, item.unit, result.effective_input_units[item.conversion_input]), false);
        rows.slice(0, index).filter(other => other.conversion_input === item.conversion_input).forEach(other =>
          assert.equal(sameUnit(item, item.unit, other.unit), false));
      });
    }
  }
  const outputs = displayedResults(cases[3], saved(cases[3]));
  assert.deepEqual(outputs.map(item => item.unit), ['kW', 'Btu/lb dry air', 'kg/s', 'm³/s']);
  outputs.forEach((item, index) => near(item.value, [10, 50 / 2.326, 1, 1][index]));
});

test('same-value alternate rows remain distinct under SI and IP presets', () => {
  const result = {results: [
    row('heat_btuh', 'heat_rate', 'Btu/h', 12000 / 3412.14163312794),
    row('heat_kw', 'heat_rate', 'kW', 12000 / 3412.14163312794, {equivalent_to: 'heat_btuh'}),
    row('refrigeration_tons', 'heat_rate', 'refrigeration tons', 12000 / 3412.14163312794, {equivalent_to: 'heat_btuh'}),
  ]};
  for (const system of ['SI', 'IP']) {
    const actual = displayedResults(result, saved(result, system));
    assert.equal(actual.length, 3);
    assert.equal(new Set(actual.map(item => item.unit)).size, 3);
    assert.equal(actual[0].unit, system === 'SI' ? 'kW' : 'Btu/h');
    near(actual.find(item => item.unit === 'refrigeration tons').value, 1);
    near(actual.find(item => item.unit === 'Btu/h').value, 12000);
  }
});

test('equal physical values do not merge distinct loads or air streams', () => {
  const result = {results: [
    row('total_load', 'heat_rate', 'kW', 10), row('sensible_load', 'heat_rate', 'kW', 10), row('latent_load', 'heat_rate', 'kW', 0),
    row('supply_temperature', 'temperature', '°C', 25), row('exhaust_temperature', 'temperature', '°C', 25),
  ]};
  const actual = displayedResults(result, saved(result));
  assert.deepEqual(actual.map(item => item.key), result.results.map(item => item.key));
  assert.deepEqual(actual.map(item => item.unit), ['Btu/h', 'Btu/h', 'Btu/h', '°F', '°F']);
  near(actual[0].value, actual[1].value);
  near(actual[3].value, 77);
  near(actual[4].value, 77);
});

test('explicit output selections persist and unsupported retained units fall back safely', () => {
  const result = temperature('°F', 77);
  const explicit = displayedResults(result, saved(result, 'SI', {fahrenheit: '°R', kelvin: '°C'}));
  assert.deepEqual(explicit.map(item => item.unit), ['°R', '°C']);
  near(explicit[0].value, 536.67);
  near(explicit[1].value, 25);
  const invalid = displayedResults(result, saved(result, 'IP', {fahrenheit: 'psi'}));
  assert.equal(invalid[0].unit, '°C');
});

test('a retained target never becomes a no-op after changing conversion source units', () => {
  const celsius = temperature('°C', 25);
  const changed = displayedResults(celsius, saved(celsius, 'IP', {fahrenheit: '°C', kelvin: '°R'}));
  assert.equal(changed[0].unit, '°F');
  near(changed[0].value, 77);
  assert.equal(changed[1].unit, '°R');
  near(changed[1].value, 536.67);
  const flow = {effective_input_units: {volume_flow: 'ft³/min'}, results: [
    row('cfm', 'volume_flow', 'CFM', 1, {conversion_input: 'volume_flow'}),
  ]};
  const alias = displayedResults(flow, saved(flow, 'IP', {cfm: 'CFM'}));
  assert.equal(alias[0].unit, 'm³/s');
  near(alias[0].value, 1);
  const ordinary = {results: [row('dry_bulb', 'temperature', '°C', 25)]};
  const retained = displayedResults(ordinary, saved(ordinary, 'IP', {dry_bulb: '°C'}));
  assert.equal(retained[0].unit, '°C');
  near(retained[0].value, 25);
});

test('live conversion formula and substitution track selected source and target units', () => {
  const result = temperature('°F', 77), state = saved(result);
  let presentation = conversionPresentation(temperatureCalculator, result, state, displayedResults(result, state), number);
  assert.match(presentation.formula, /T \[°C\] = \(T \[°F\] − 32\) \/ 1\.8/);
  assert.match(presentation.substitution, /77 °F → 25 °C/);
  state.output_units.fahrenheit = 'K';
  presentation = conversionPresentation(temperatureCalculator, result, state, displayedResults(result, state), number);
  assert.match(presentation.formula, /T \[K\] = \(T \[°F\] − 32\) \/ 1\.8 \+ 273\.15/);
  assert.match(presentation.substitution, /77 °F → 298\.15 K/);
  const celsius = temperature('°C', -40), celsiusState = saved(celsius);
  presentation = conversionPresentation(temperatureCalculator, celsius, celsiusState, displayedResults(celsius, celsiusState), number);
  assert.match(presentation.formula, /T \[°F\] = T \[°C\] × 1\.8 \+ 32/);
  assert.match(presentation.substitution, /\(-40\) × 1\.8 \+ 32/);
  assert.equal(conversionPresentation({method: 'psychrolib'}, result, state, [], number), null);
});
