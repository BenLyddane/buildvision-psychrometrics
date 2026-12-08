/* One error message with accessible markers on the inputs that need attention. */
(() => {
  'use strict';
  const unique = values => [...new Set(values.filter(Boolean))];
  function fromResponse(data) {
    const detail = data.detail || data.error || 'Calculation could not be completed.';
    const issues = data.issues || (Array.isArray(detail) ? detail.map(item => ({path: (item.loc || []).filter(part => part !== 'body'), message: item.msg})) : []);
    const messages = issues.length ? issues.map(item => item.message) : Array.isArray(detail) ? detail.map(item => item.msg) : [typeof detail === 'string' ? detail : JSON.stringify(detail)];
    return Object.assign(new Error(unique(messages).join(' ')), {issues});
  }
  function selectorsFor(path) {
    const [group, index, field, property] = path || [];
    const safe = value => typeof value === 'string' && /^[a-z_]+$/.test(value);
    const state = (i, key) => key === 'label' ? `[data-state="${i}"][data-field="label"]` : safe(key) ? `[data-state="${i}"][data-property="${key}"]` : `[data-state="${i}"][data-property]`;
    if (group === 'initial') return [state(0, index)];
    if (group === 'states' && Number.isInteger(index)) return [state(index, field)];
    if (group === 'stream_a' || group === 'stream_b') return [state(group === 'stream_a' ? 0 : 1, index)];
    if (group === 'steps' && Number.isInteger(index)) {
      if (field === 'exhaust') return [safe(property) ? `[data-step="${index}"][data-exhaust-value="${property}"]` : `[data-step="${index}"][data-exhaust-value]`];
      if (field === 'wheel_type') return [`[data-step="${index}"][data-wheel-type]`];
      if (field === 'kind') return [`[data-step="${index}"][data-process-kind]`];
      if (field === 'label') return [`[data-step="${index}"][data-process-label]`];
      return [safe(field) ? `[data-step="${index}"][data-process-field="${field}"]` : `[data-step="${index}"][data-process-field]`];
    }
    if (group === 'pressure' || group === 'elevation') return ['#atmosphere-value'];
    if (group === 'dry_air_mass_flow') return ['#process-airflow-value', '#mass-flow', '#mixing-flow-A', '#mixing-flow-B'];
    if (group === 'airflow_reference') return ['#process-airflow-reference'];
    if (group === 'mixing_flow' && ['A', 'B'].includes(index)) return [`#mixing-flow-${index}`];
    if (group === 'fraction_a') return ['#mixing-fraction', '#mixing-flow-A', '#mixing-flow-B'];
    return [];
  }
  const helpers = {fromResponse, selectorsFor};
  if (typeof module !== 'undefined' && module.exports) module.exports = helpers;
  if (typeof document === 'undefined') return;
  let current = null;
  const marked = new Set(), groups = new Set();
  function unmark() {
    for (const element of marked) {
      element.removeAttribute('aria-invalid');
      const descriptions = (element.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== current?.container?.id);
      if (descriptions.length) element.setAttribute('aria-describedby', descriptions.join(' '));
      else element.removeAttribute('aria-describedby');
    }
    for (const element of groups) element.classList.remove('has-input-error');
    marked.clear(); groups.clear();
  }
  function clear() {
    unmark();
    if (current?.container) { current.container.textContent = ''; current.container.hidden = true; }
    current = null;
    document.dispatchEvent(new CustomEvent('psychro:validation', {detail: {issues: [], error: false}}));
  }
  function refresh() {
    if (!current) return;
    unmark();
    const {issues, container, controls, resolvePaths} = current;
    const targets = unique([...controls.filter(control => control.isConnected !== false), ...(resolvePaths ? issues.flatMap(issue => selectorsFor(issue.path).flatMap(selector => [...document.querySelectorAll(selector)])) : [])]);
    for (const control of targets) {
      if (control.disabled) continue;
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-describedby', unique([...(control.getAttribute('aria-describedby') || '').split(/\s+/), container.id]).join(' '));
      marked.add(control);
      const group = control.closest('.field, .process-parameter, .process-wheel-property, .process-step-field, .process-airflow-entry, .mixing-flow-field');
      if (group) { group.classList.add('has-input-error'); groups.add(group); }
    }
    for (const issue of issues) if (resolvePaths && issue.path?.[0] === 'steps') {
      const tab = document.querySelector(`[data-process-stage="${Number(issue.path[1])}"]`);
      if (tab) { tab.classList.add('has-input-error'); groups.add(tab); }
    }
  }
  function report(error, {container = document.getElementById('form-error'), controls = [], resolvePaths = true} = {}) {
    clear();
    if (!container) return;
    if (!container.id) container.id = 'process-validation-error';
    const issues = error?.issues || [];
    current = {issues, container, controls, resolvePaths};
    container.textContent = unique(issues.length ? issues.map(issue => issue.message) : [error?.message || String(error)]).join(' ');
    container.hidden = false;
    container.setAttribute('role', 'alert');
    const first = issues.find(issue => issue.path?.[0] === 'steps');
    const inlet = issues.some(issue => issue.path?.[0] === 'initial' || issue.path?.[0] === 'states' && issue.path[1] === 0);
    const recipe = window.PsychroApp?.getSnapshot?.()?.activeRecipe;
    if (resolvePaths && inlet && recipe?.endpoint === '/api/simulate') window.PsychroProcessControls?.selectStep(0);
    else if (resolvePaths && first) window.PsychroProcessControls?.selectStep(Number(first.path[1]));
    refresh();
    document.dispatchEvent(new CustomEvent('psychro:validation', {detail: {issues, error: true}}));
  }
  function reportInvalid(controls) {
    const issues = controls.map(control => {
      const d = control.dataset || {};
      const path = d.processField ? ['steps', Number(d.step), d.processField] : d.exhaustValue ? ['steps', Number(d.step), 'exhaust', d.exhaustValue]
        : d.property ? ['states', Number(d.state), d.property] : d.field === 'label' ? ['states', Number(d.state), 'label']
        : Object.hasOwn(d, 'processLabel') ? ['steps', Number(d.step), 'label']
        : d.mixingValue ? ['mixing_flow', d.mixingValue]
        : control.id === 'atmosphere-value' ? ['pressure']
        : ['process-airflow-value', 'mass-flow'].includes(control.id) ? ['dry_air_mass_flow']
        : control.id === 'process-airflow-reference' ? ['airflow_reference']
        : control.id === 'mixing-fraction' ? ['fraction_a'] : [];
      return {path, message: `${control.getAttribute('aria-label') || 'Input'}: ${control.validationMessage || 'Enter a valid value.'}`};
    });
    report({issues}, {controls});
  }
  window.PsychroValidation = {...helpers, clear, report, reportInvalid, refresh, hasError: () => Boolean(current)};
  for (const event of ['psychro:inputs', 'psychro:process-controls-rendered']) document.addEventListener(event, refresh);
})();
