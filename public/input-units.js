/* Display units convert at the UI boundary. Calculation values keep full precision. */
(() => {
  'use strict';
  const KG_TO_LB = 2.2046226218487757;
  const VOLUME_FACTOR = 16.01846337396014;
  // Each entry is [scale, offset] in the SI native property unit.
  // Conventional inHg follows NIST SP 811, Appendix B.8 (3386.389 Pa).
  const quantities = {
    temperature: {'°C': [1, 0], '°F': [5 / 9, -32 * 5 / 9], K: [1, -273.15], '°R': [5 / 9, -273.15]},
    relative_humidity: {'%': [1, 0], fraction: [100, 0]},
    effectiveness: {fraction: [1, 0], '%': [.01, 0]},
    ratio: {ratio: [1, 0]},
    humidity_ratio: {'kg/kg': [1, 0], 'lb/lb': [1, 0], 'g/kg': [.001, 0], 'grains/lb': [1 / 7000, 0]},
    enthalpy: {'kJ/kg': [1, 0], 'Btu/lb': [2.326, 0], 'J/kg': [.001, 0]},
    specific_volume: {'m³/kg': [1, 0], 'ft³/lb': [1 / VOLUME_FACTOR, 0]},
    density: {'kg/m³': [1, 0], 'lb/ft³': [VOLUME_FACTOR, 0]},
    pressure: {kPa: [1, 0], Pa: [.001, 0], hPa: [.1, 0], bar: [100, 0], psi: [6.894757293168, 0], inHg: [3.386389, 0], atm: [101.325, 0]},
    elevation: {m: [1, 0], ft: [.3048, 0]},
    mass_flow: {'kg/s': [1, 0], 'kg/h': [1 / 3600, 0], 'lb/s': [1 / KG_TO_LB, 0], 'lb/min': [1 / (KG_TO_LB * 60), 0], 'lb/h': [1 / (KG_TO_LB * 3600), 0]},
    volume_flow: {'m³/s': [1, 0], 'L/s': [.001, 0], CFM: [1 / 2118.880003289315, 0]},
  };
  const quantityNames = {
    dry_bulb: 'temperature', wet_bulb: 'temperature', dew_point: 'temperature',
    target_dry_bulb: 'temperature', dry_air_mass_flow: 'mass_flow', delta_humidity_ratio: 'humidity_ratio',
    sensible_effectiveness: 'effectiveness', latent_effectiveness: 'effectiveness', total_effectiveness: 'effectiveness', exhaust_flow_ratio: 'ratio',
    exhaust_volume_flow: 'volume_flow', purge_volume_flow: 'volume_flow', purge_fraction: 'effectiveness',
  };
  const native = {
    temperature: ['°C', '°F'], relative_humidity: ['%', '%'], humidity_ratio: ['kg/kg', 'lb/lb'],
    enthalpy: ['kJ/kg', 'Btu/lb'], specific_volume: ['m³/kg', 'ft³/lb'], density: ['kg/m³', 'lb/ft³'],
    pressure: ['kPa', 'psi'], elevation: ['m', 'ft'], mass_flow: ['kg/s', 'lb/min'],
    effectiveness: ['fraction', 'fraction'], ratio: ['ratio', 'ratio'],
    volume_flow: ['m³/s', 'CFM'],
  };
  const limits = {
    temperature: {min: -80, max: 80}, relative_humidity: {min: 0, max: 100},
    humidity_ratio: {min: 0}, specific_volume: {min: 0, exclusiveMin: true},
    density: {min: 0, exclusiveMin: true}, pressure: {min: 50, max: 120},
    elevation: {min: -500, max: 5500}, mass_flow: {min: 0, exclusiveMin: true},
    effectiveness: {min: 0, max: 1}, ratio: {min: .000001, max: 1000000},
    volume_flow: {min: 0, exclusiveMin: true},
  };
  function quantity(property) {
    const name = quantityNames[property] || property;
    if (!Object.hasOwn(quantities, name)) throw new Error(`Unsupported input property: ${property}.`);
    return name;
  }
  function options(property) { return Object.keys(quantities[quantity(property)]); }
  const displayValues = new WeakMap();
  const displayFormat = new Intl.NumberFormat('en-US', {maximumFractionDigits: 2, useGrouping: false});
  function isDecimal(value) {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'string') return false;
    // Number() also accepts hexadecimal and silently turns underflow into zero.
    const match = value.trim().match(/^[+-]?(\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i);
    if (!match) return false;
    const number = Number(value);
    return Number.isFinite(number) && (number !== 0 || !/[1-9]/.test(match[1]));
  }
  function format(value) {
    if (value == null || typeof value === 'string' && !value.trim()) return '';
    if (!isDecimal(value)) return String(value);
    const numeric = Number(value);
    if (numeric !== 0 && Math.abs(numeric) < .005) return Number(numeric.toPrecision(3)).toExponential();
    // Keep 8.5 g/kg recognizable as 0.0085 kg/kg after a unit change.
    if (Math.abs(numeric) < 1) return String(Number(numeric.toPrecision(4)));
    return displayFormat.format(numeric === 0 ? 0 : numeric);
  }
  function formatResult(value, digits = 2) {
    return Math.abs(value) < 1 ? format(value)
      : Number(value).toLocaleString('en-US', {maximumFractionDigits: digits});
  }
  function setDisplayValue(input, value) {
    input.value = format(value);
    displayValues.set(input, {text: input.value, value});
  }
  function readDisplayValue(input) {
    const cached = displayValues.get(input);
    return cached && input.value === cached.text ? cached.value : input.value;
  }
  function clearDisplayValue(input) { displayValues.delete(input); }
  function nativeUnit(property, system) {
    if (!['SI', 'IP'].includes(system)) throw new Error('Choose SI or IP units.');
    return native[quantity(property)][system === 'IP' ? 1 : 0];
  }
  function convert(value, property, fromUnit, toUnit) {
    const units = quantities[quantity(property)];
    if (!Object.hasOwn(units, fromUnit) || !Object.hasOwn(units, toUnit)) {
      throw new Error(`Choose compatible units for ${property.replaceAll('_', ' ')}.`);
    }
    if (value == null || (typeof value === 'string' && !value.trim())) return value;
    if (!isDecimal(value)) throw new Error('Enter a finite numeric value.');
    const number = Number(value);
    if (fromUnit === toUnit) return number;
    const [fromScale, fromOffset] = units[fromUnit], [toScale, toOffset] = units[toUnit];
    const converted = (number * fromScale + fromOffset - toOffset) / toScale;
    if (!Number.isFinite(converted) || (converted === 0 && number !== 0 && fromOffset === toOffset)) {
      throw new Error('The converted value is outside the supported numeric range.');
    }
    return Object.is(converted, -0) ? 0 : converted;
  }
  function bounds(property, unit) {
    const name = quantity(property), sourceUnit = nativeUnit(property, 'SI');
    // Validate units even for properties without upper or lower limits.
    convert(0, property, sourceUnit, unit);
    const source = property === 'delta_humidity_ratio' ? {min: 0, exclusiveMin: true}
      : property === 'purge_fraction' ? {min: 0, max: 1, exclusiveMax: true}
      : property === 'purge_volume_flow' ? {min: 0}
      : ['wet_bulb', 'dew_point'].includes(property) ? {min: -100, max: 80} : limits[name] || {};
    const result = {unit};
    // Remove representation noise from HTML constraints, never from input values.
    for (const key of ['min', 'max']) if (source[key] != null) result[key] = Number(convert(source[key], property, sourceUnit, unit).toPrecision(15));
    if (source.exclusiveMin) result.exclusiveMin = true;
    if (source.exclusiveMax) result.exclusiveMax = true;
    return result;
  }
  function copy(value) {
    if (Array.isArray(value)) return value.map(copy);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
    return value;
  }
  function convertRecipe(inputs, fromSystem, toSystem) {
    nativeUnit('dry_bulb', fromSystem); nativeUnit('dry_bulb', toSystem);
    if (!inputs || Array.isArray(inputs) || typeof inputs !== 'object') throw new Error('A process input object is required.');
    const result = copy(inputs);
    const convertKeys = (object, keys) => {
      if (!object || typeof object !== 'object') return;
      for (const key of keys) if (Object.hasOwn(object, key)) {
        object[key] = convert(object[key], key, nativeUnit(key, fromSystem), nativeUnit(key, toSystem));
      }
    };
    convertKeys(result, ['pressure', 'elevation', 'dry_air_mass_flow']);
    const stateKeys = ['dry_bulb', 'wet_bulb', 'dew_point', 'relative_humidity', 'humidity_ratio', 'enthalpy', 'specific_volume', 'density'];
    for (const key of ['initial', 'stream_a', 'stream_b']) convertKeys(result[key], stateKeys);
    if (Array.isArray(result.states)) result.states.forEach(state => convertKeys(state, stateKeys));
    if (Array.isArray(result.steps)) result.steps.forEach(step => {
      convertKeys(step, ['target_dry_bulb', 'relative_humidity', 'delta_humidity_ratio', 'exhaust_volume_flow', 'purge_volume_flow', 'purge_fraction']);
      convertKeys(step.exhaust, stateKeys);
    });
    result.units = toSystem;
    return result;
  }
  const api = Object.freeze({options, nativeUnit, convert, bounds, convertRecipe, isDecimal, format, formatResult, setDisplayValue, readDisplayValue, clearDisplayValue});
  if (typeof window !== 'undefined') window.PsychroInputUnits = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
