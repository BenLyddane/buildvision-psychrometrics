/* A compact reference point for comparing air-state and process changes. */
(() => {
  'use strict';
  const LOAD_FACTOR = 3412.14163312794;
  const fields = ['dry_bulb', 'relative_humidity', 'humidity_ratio', 'enthalpy'];
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  function stateSI(state, system) {
    if (!state || !['SI', 'IP'].includes(system) || fields.some(key => !finite(state[key]))) throw new Error('Calculate a valid air state before pinning a baseline.');
    return {
      dry_bulb: system === 'IP' ? (state.dry_bulb - 32) * 5 / 9 : state.dry_bulb,
      relative_humidity: state.relative_humidity,
      humidity_ratio: state.humidity_ratio,
      enthalpy: system === 'IP' ? state.enthalpy * 2.326 : state.enthalpy,
    };
  }
  function totalLoad(result) {
    if (!['SI', 'IP'].includes(result?.units?.system) || result.kind === 'mixing' || !finite(result.dry_air_mass_flow) || result.dry_air_mass_flow <= 0 || !result.segments?.length) return null;
    if (result.segments.some(segment => !finite(segment.total_load))) return null;
    return {value: result.segments.reduce((sum, segment) => sum + segment.total_load, 0) / (result.units.system === 'IP' ? LOAD_FACTOR : 1), unit: 'kW', kind: result.kind};
  }
  function capture(result, index) {
    const state = result?.states?.[index];
    return {version: 1, label: String(state?.label || 'Air state').slice(0, 64), units: 'SI', state: stateSI(state, result?.units?.system), load: totalLoad(result), savedAt: new Date().toISOString()};
  }
  function valid(baseline) {
    return baseline?.version === 1 && baseline.units === 'SI' && typeof baseline.label === 'string' && baseline.state && fields.every(key => finite(baseline.state[key]));
  }
  function compare(baseline, result, index) {
    if (!valid(baseline)) throw new Error('Pin a valid baseline first.');
    const current = stateSI(result?.states?.[index], result?.units?.system), ip = result.units.system === 'IP';
    const definitions = [
      ['Dry bulb', 'dry_bulb', ip ? '°F' : '°C', 1, value => ip ? value * 9 / 5 + 32 : value],
      ['Relative humidity', 'relative_humidity', '%', 1, value => value],
      ['Humidity ratio', 'humidity_ratio', ip ? 'gr/lb' : 'g/kg', 2, value => value * (ip ? 7000 : 1000)],
      ['Enthalpy', 'enthalpy', ip ? 'Btu/lb' : 'kJ/kg', 2, value => ip ? value / 2.326 : value],
    ];
    const rows = definitions.map(([label, key, unit, digits, convert]) => {
      const before = convert(baseline.state[key]), after = convert(current[key]);
      return {label, key, unit, digits, before, after, delta: after - before};
    });
    const load = totalLoad(result), pinnedLoad = baseline.load;
    if (load && pinnedLoad?.unit === 'kW' && finite(pinnedLoad.value) && pinnedLoad.kind === load.kind) {
      const factor = ip ? LOAD_FACTOR : 1, before = pinnedLoad.value * factor, after = load.value * factor;
      rows.push({label: 'Process heat', key: 'load', unit: ip ? 'Btu/h' : 'kW', digits: ip ? 0 : 2, before, after, delta: after - before});
    }
    return rows;
  }
  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined') module.exports = {capture, compare, totalLoad, valid, LOAD_FACTOR};
    return;
  }
  let mounted = false;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
  const format = (value, digits) => (Math.abs(value) < .5 * 10 ** -digits ? 0 : value).toLocaleString('en-US', {maximumFractionDigits: digits});
  function mount() {
    const api = window.PsychroApp, actions = document.getElementById('workspace-actions'), results = document.getElementById('workspace-results-pane');
    if (mounted || !api || !actions || !results) return;
    mounted = true;
    const button = document.createElement('button');
    button.type = 'button';button.id = 'baseline-pin-button';button.className = 'baseline-button';button.setAttribute('aria-controls', 'baseline-comparison');
    actions.append(button);
    const panel = document.createElement('section');
    panel.id = 'baseline-comparison';panel.className = 'baseline-comparison';panel.hidden = true;
    panel.setAttribute('aria-label', 'Baseline comparison');
    panel.innerHTML = '<div class="baseline-heading"><h3>Baseline comparison</h3><div><button type="button" data-baseline-update>Replace baseline</button><button type="button" data-baseline-clear>Clear</button></div></div><p class="baseline-labels"></p><p class="baseline-status" role="status"></p><div class="baseline-table-scroll" tabindex="0" aria-label="Baseline and current properties"><table><thead><tr><th>Property</th><th>Baseline</th><th>Current</th><th>Change</th></tr></thead><tbody></tbody></table></div><p class="baseline-footnote"></p>';
    results.prepend(panel);
    const update = panel.querySelector('[data-baseline-update]');
    const getBaseline = () => api.getExtras().baseline;
    function pin() {
      if (!api.isFresh()) return;
      try {
        const baseline = capture(api.getResult(), api.getSelectedIndex());
        api.checkpoint(valid(getBaseline()) ? 'Replace baseline' : 'Pin baseline');
        api.setExtra('baseline', baseline);
        api.notify(`Baseline pinned: ${baseline.label}.`);
      } catch (error) {api.notify(error.message);}
    }
    function reveal() {
      window.PsychroCalculators?.close?.();
      window.PsychroWorkspace?.showPane('results');
      panel.scrollIntoView({block: 'nearest', behavior: 'instant'});
      panel.tabIndex = -1;panel.focus({preventScroll: true});
    }
    button.addEventListener('click', () => valid(getBaseline()) ? reveal() : pin());
    update.addEventListener('click', pin);
    panel.querySelector('[data-baseline-clear]').addEventListener('click', () => {
      api.checkpoint('Clear baseline');api.setExtra('baseline', undefined);api.notify('Baseline cleared.');button.focus({preventScroll: true});
    });
    function render() {
      const baseline = getBaseline(), hasBaseline = valid(baseline), result = api.getResult(), fresh = api.isFresh();
      button.textContent = hasBaseline ? 'Baseline' : 'Pin Baseline';button.disabled = !hasBaseline && !fresh;
      button.title = hasBaseline ? `Compare with ${baseline.label}` : 'Pin the selected air state for comparison';
      button.setAttribute('aria-label', button.title);button.classList.toggle('has-baseline', hasBaseline);
      panel.hidden = !hasBaseline;update.disabled = !fresh;
      if (!hasBaseline) return;
      const selected = result?.states?.[api.getSelectedIndex()];
      panel.querySelector('.baseline-labels').innerHTML = `<span><b>Baseline</b> ${escape(baseline.label)}</span><span><b>Current</b> ${escape(selected?.label || 'Air state')}</span>`;
      panel.classList.toggle('is-pending', !fresh);
      panel.querySelector('.baseline-status').textContent = fresh ? '' : 'Complete valid inputs to compare with this baseline.';
      let rows;
      try {rows = compare(baseline, result, api.getSelectedIndex());} catch {rows = [];}
      panel.querySelector('tbody').innerHTML = rows.map(row => {
        const delta = format(row.delta, row.digits), sign = row.delta > 0 && delta !== '0' ? '+' : '';
        return `<tr><th><span data-property-info="${row.key === 'load' ? 'total_load' : row.key}">${row.label}</span><small>${row.unit}</small></th><td>${format(row.before, row.digits)}</td><td>${fresh ? format(row.after, row.digits) : 'Pending'}</td><td class="baseline-delta">${fresh ? sign + delta : 'Pending'}</td></tr>`;
      }).join('');
      panel.querySelector('.baseline-footnote').textContent = rows.some(row => row.key === 'load')
        ? 'Change is current minus baseline. Process heat covers the whole process; cooling is negative.'
        : 'Change is current minus baseline. Process heat is compared when both calculations have airflow and the same process type.';
    }
    ['result', 'selection', 'change'].forEach(name => api.on(name, render));
    render();
  }
  document.addEventListener('psychro:ready', mount, {once: true});
  document.addEventListener('psychro:layout', mount);
  if (window.PsychroApp) mount();
})();
