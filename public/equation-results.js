/* Result units and conversion equations share the server's affine unit metadata. */
(() => {
  'use strict';
  const choices = field => field.units?.length ? field.units : [field.unit];
  const affine = (field, unit) => field.unit_conversions?.[unit] || {scale: 1, offset: 0};
  const preferredUnit = (field, system) => choices(field).includes(field.preferred_units?.[system]) ? field.preferred_units[system] : field.unit;
  const sameUnit = (field, first, second) => {
    if (!first || !second) return false;
    const a = affine(field, first), b = affine(field, second);
    return Math.abs(a.scale - b.scale) <= 1e-12 * Math.max(Math.abs(a.scale), Math.abs(b.scale)) && Math.abs(a.offset - b.offset) < 1e-10;
  };
  function displayedResults(result, saved) {
    const used = new Map();
    return (result.results || []).flatMap(row => {
      const source = row.conversion_input && (saved.input_units?.[row.conversion_input] || result.effective_input_units?.[row.conversion_input]);
      const group = row.conversion_input || row.equivalent_to || row.key;
      const previous = used.get(group) || [];
      const retained = saved.output_units?.[row.key];
      let unit;
      if (choices(row).includes(retained) && (!source || !sameUnit(row, source, retained))) unit = retained;
      else {
        const primary = source ? preferredUnit(row, sameUnit(row, source, preferredUnit(row, 'IP')) ? 'SI' : 'IP') :
          saved.output_system ? preferredUnit(row, saved.output_system) : row.unit;
        const candidates = [...new Set([previous.length ? row.native_unit || row.unit : primary, row.native_unit || row.unit,
          preferredUnit(row, 'SI'), preferredUnit(row, 'IP'), ...choices(row)])];
        unit = candidates.find(candidate => !previous.some(other => sameUnit(row, other, candidate)) && (!source || !sameUnit(row, source, candidate)));
        if (!unit) return [];
      }
      used.set(group, [...previous, unit]);
      const native = row.native_value ?? (row.value * affine(row, row.unit).scale + affine(row, row.unit).offset);
      const conversion = affine(row, unit);
      return [{...row, unit, value: (native - conversion.offset) / conversion.scale}];
    });
  }
  const coefficient = value => String(Number(value.toPrecision(12)));
  function conversionExpression(row, sourceUnit, operand) {
    const source = affine(row, sourceUnit), target = affine(row, row.unit);
    const scale = source.scale / target.scale, offset = (source.offset - target.offset) / target.scale;
    // Show the familiar exact temperature relations, including their offset order.
    if (sourceUnit === '°F' && row.unit === '°C') return `(${operand} − 32) / 1.8`;
    if (sourceUnit === '°F' && row.unit === 'K') return `(${operand} − 32) / 1.8 + 273.15`;
    if (sourceUnit === '°C' && row.unit === '°F') return `${operand} × 1.8 + 32`;
    let expression = operand;
    if (Math.abs(scale - 1) > 1e-12) expression += scale < 1 ? ` / ${coefficient(1 / scale)}` : ` × ${coefficient(scale)}`;
    if (Math.abs(offset) > 1e-10) expression += ` ${offset < 0 ? '−' : '+'} ${coefficient(Math.abs(offset))}`;
    return expression;
  }
  function conversionPresentation(calculator, result, saved, rows, format, formatInput = format) {
    if (calculator.method !== 'unit_conversion') return null;
    const formula = [], substitution = [];
    rows.forEach(row => {
      const field = calculator.inputs.find(input => input.key === row.conversion_input);
      if (!field) return;
      const unit = saved.input_units[field.key] || result.effective_input_units[field.key];
      const symbol = field.symbol || field.label;
      formula.push(`${symbol} [${row.unit}] = ${conversionExpression(row, unit, `${symbol} [${unit}]`)}`);
      const raw = Number(result.inputs[field.key]);
      const operand = raw < 0 ? `(${formatInput(raw)})` : formatInput(raw);
      substitution.push(`${formatInput(raw)} ${unit} → ${format(row.value)} ${row.unit} (${conversionExpression(row, unit, operand)})`);
    });
    return {formula: formula.join('; '), substitution: substitution.join('; ')};
  }
  const api = {displayedResults, conversionPresentation, sameUnit};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.PsychroEquationResults = api;
})();
