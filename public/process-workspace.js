/* The process editor keeps live controls beside the equipment and its air streams. */
(() => {
  'use strict';
  const equipment = {
    cooling_coil: {title: 'Cooling Coil', image: 'cooling-coil', note: 'Remove heat and moisture'},
    hot_gas_reheat: {title: 'Hot Gas Reheat Coil (HGRH)', tabTitle: 'HGRH Coil', image: 'hot-gas-reheat-coil', note: 'Reheat with recovered refrigerant heat'},
    sensible: {title: 'Sensible Heating / Cooling', image: 'heating-coil', note: 'Change temperature at constant moisture'},
    evaporative: {title: 'Evaporative Cooler', image: 'evaporative-media', note: 'Cool air by evaporating water'},
    humidification: {title: 'Humidifier', image: 'steam-humidifier', note: 'Add moisture at constant temperature'},
    wheel: {title: 'Recovery Wheel', image: 'recovery-wheel', note: 'Exchange energy between two air streams'},
    mixing: {title: 'Mixing Box', image: 'air-mixing', note: 'Combine two entering air streams'},
    custom: {title: 'Specified Air States', note: 'Define the conditions at each point'},
  };
  const defaults = {cooling: 'wet_bulb', heating: 'humidity_ratio', dehumidification: 'dew_point', evaporative: 'wet_bulb', humidification: 'humidity_ratio'};
  const properties = [['dry_bulb', 'Dry bulb'], ['wet_bulb', 'Wet bulb'], ['dew_point', 'Dew point'], ['relative_humidity', 'Relative humidity'], ['humidity_ratio', 'Humidity ratio'], ['enthalpy', 'Enthalpy'], ['specific_volume', 'Specific volume'], ['density', 'Density']];
  const equipmentForStep = step => equipment[step?.kind === 'sensible' && step.heat_source === 'hot_gas_reheat' ? 'hot_gas_reheat' : step?.kind] || equipment.custom;
  if (typeof module !== 'undefined' && module.exports) { module.exports = {equipment, defaults, equipmentForStep}; return; }
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const make = (tag, className, text) => { const node = document.createElement(tag); node.className = className || ''; if (text) node.textContent = text; return node; };
  const html = (node, value) => { if (node.innerHTML !== value) node.innerHTML = value; };
  let mounted = false;
  function mount() {
    const api = window.PsychroApp, workspace = window.PsychroWorkspace;
    const form = document.getElementById('process-form'), states = document.getElementById('state-inputs');
    if (mounted || !api || !workspace || !form || !states) return;
    mounted = true;
    const {panel, inputPane, chartPane, resultsPane} = workspace.elements;
    const anchors = new Map();
    function move(node, target) {
      if (!node || node.parentElement === target) return;
      if (!anchors.has(node)) { const anchor = document.createComment(`Original ${node.id || node.className}`); node.before(anchor); anchors.set(node, anchor); }
      target.append(node);
    }
    function restore() { for (const [node, anchor] of anchors) if (anchor.isConnected) anchor.after(node); }
    const host = make('section', 'process-workbench'); host.id = 'process-workbench'; host.hidden = true;
    const toolbar = make('div', 'process-workbench-toolbar');
    const presetMount = make('div', 'process-workbench-preset');
    const conditions = make('div', 'process-workbench-conditions');
    const actions = make('div', 'process-workbench-actions');
    toolbar.append(presetMount, conditions, actions);
    const flowMount = make('div', 'process-workbench-flow');
    const stageBar = make('div', 'process-stage-bar');
    const stages = make('div', 'process-stage-tabs'); stages.setAttribute('role', 'tablist'); stages.setAttribute('aria-label', 'Process equipment');
    const add = make('button', 'process-stage-add', 'Add Step'); add.type = 'button';
    add.addEventListener('click', () => { api.selectState(api.getSnapshot().states.length - 1); window.PsychroProcessActions?.open(); });
    stageBar.append(stages, add);
    const addStepMount = make('div', 'process-workbench-add-step');
    const board = make('div', 'process-board'); board.id = 'process-board'; board.setAttribute('role', 'tabpanel'); board.setAttribute('aria-label', 'Selected process equipment');
    const visual = make('section', 'process-air-visual'); visual.setAttribute('aria-label', 'Airflow and process calculation');
    const explainer = window.PsychroProcessExplainer?.mount(visual);
    const inlet = make('section', 'process-stream process-stream-inlet');
    const inletHeading = make('h3', '', 'Entering Air');
    const inletFields = make('div', 'process-inlet-fields');
    const inletValues = make('div', 'process-stream-values');
    inlet.append(inletHeading, inletFields, inletValues);
    const outlet = make('section', 'process-stream process-stream-outlet');
    const exhaust = make('section', 'process-stream process-stream-exhaust'); exhaust.hidden = true;
    const wheelInlet = make('section', 'process-stream process-stream-wheel-inlet'); wheelInlet.hidden = true;
    const fallback = make('section', 'process-equipment-fallback');
    const fallbackFigure = make('div'); const mixingMount = make('div'); fallback.append(fallbackFigure, mixingMount);
    board.append(inlet, fallback, outlet, exhaust, wheelInlet);
    const totals = make('div', 'process-workbench-totals'); totals.setAttribute('aria-live', 'polite');
    const secondary = make('div', 'process-workbench-secondary');
    const analysisButtons = make('div', 'process-analysis-buttons');
    analysisButtons.setAttribute('role', 'group'); analysisButtons.setAttribute('aria-label', 'Process workspace view');
    const chartMount = make('section', 'process-chart-mount');
    const resultsMount = make('section', 'process-results-mount');
    let analysis = '', active = false, currentStep = 0, pendingDefault = null, frame = 0, exhaustStep = null, previousPane = 'chart';
    api.on('preset-loaded', ({preset}) => { pendingDefault = preset; schedule(); });
    for (const [view, label] of [['', 'Process Visual'], ['chart', 'Psychrometric Chart'], ['results', 'All Results']]) {
      const button = make('button', '', label); button.type = 'button'; button.dataset.processView = view; button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        analysis = view;
        if (analysis) workspace.showPane(analysis);
        refresh();
        requestAnimationFrame(() => panel.dispatchEvent(new Event('chart-resize')));
      });
      analysisButtons.append(button);
    }
    host.append(toolbar, analysisButtons, chartMount, flowMount, stageBar, addStepMount, visual, board, totals, resultsMount, secondary); form.prepend(host);
    function number(value) { return window.PsychroEquationFormat?.number(value) ?? Number(value).toLocaleString('en-US', {maximumFractionDigits: 2}); }
    function values(state, system, omitted = []) {
      if (!state) return '<p class="process-stream-pending">Complete the inputs to calculate this air state.</p>';
      const tools = window.PsychroInputUnits;
      return `<dl class="process-property-grid">${properties.filter(([key]) => !omitted.includes(key)).map(([key, label]) => {
        const native = tools.nativeUnit(key, system), unit = key === 'humidity_ratio' ? system === 'IP' ? 'grains/lb' : 'g/kg' : native;
        const value = tools.convert(state[key], key, native, unit);
        return `<div><dt data-property-info="${key}">${label}</dt><dd>${escape(number(value))}<small>${escape(unit)}</small></dd></div>`;
      }).join('')}</dl>`;
    }
    function stream(state, system, title, note, volume = null, fresh = true) { return `<header><h3>${escape(title)}</h3><span class="process-stream-badge">${fresh && state ? 'Calculated' : state ? 'Previous result' : 'Awaiting calculation'}</span></header><p class="process-stream-name">${escape(state?.label || note || '')}</p>${volume == null ? '' : `<p class="process-stream-flow"><span>${title === 'Supply Outlet' ? 'Net supply airflow' : 'Total exhaust airflow'}</span><strong>${escape(number(volume))} <small>${system === 'IP' ? 'CFM' : 'm³/s'}</small></strong></p>`}${values(state, system)}`; }
    function figure(item) {
      return `<div class="process-unit-settings-heading">${item.image ? `<img src="/assets/processes/${item.image}.webp" alt="" width="52" height="44">` : ''}<div><span>PROCESS SETTINGS</span><h3 class="process-unit-title">${escape(item.title)}</h3></div></div>`;
    }
    function arrangeEquipment(editor, steps) {
      editor?.querySelectorAll('.process-editor-step').forEach((step, index) => {
        step.hidden = index !== currentStep;
        let core = step.querySelector('.process-equipment-core');
        if (!core) {
          core = make('div', 'process-equipment-core');
          const image = make('div', 'process-equipment-figure'); core.append(image);
          const children = [...step.children].filter(child => !child.matches('legend,.process-wheel-exhaust'));
          core.append(...children); step.append(core);
        }
        html(core.querySelector('.process-equipment-figure'), figure(equipmentForStep(steps[index])));
      });
    }
    function applyDefault(snapshot, result) {
      if(pendingDefault!==snapshot.preset){pendingDefault=null;return;}
      const property = defaults[pendingDefault];
      if(!property){pendingDefault=null;return;}
      if (!api.isFresh() || !result?.states[0]) return;
      const preset=pendingDefault;
      pendingDefault = null;
      const state = snapshot.states[0];
      if (state.firstProperty !== 'dry_bulb' || state.property !== 'relative_humidity') return;
      const patch = {property, value: result.states[0][property], secondUnit: undefined};
      queueMicrotask(() => { if (api.getActiveTab() === 'process' && api.getSnapshot().preset === preset && api.isFresh() && api.getResult() === result) api.updateState(0, patch, {label: 'Use process input properties'}); });
    }
    function refresh() {
      cancelAnimationFrame(frame);
      const snapshot = api.getSnapshot(), enabled = api.getActiveTab() === 'process';
      panel.classList.toggle('has-process-workbench', enabled); host.hidden = !enabled;
      if (!enabled) {
        if (active) {
          explainer?.suspend();
          window.PsychroProcessControls?.mountWheelExhaust?.(null);
          exhaustStep = null; states.hidden = false;
          restore();
          chartPane.inert = false; resultsPane.inert = false;
          chartPane.removeAttribute('aria-hidden'); resultsPane.removeAttribute('aria-hidden');
          states.querySelectorAll('.state-card').forEach(card => {card.hidden = Number(card.dataset.cardIndex) !== api.getSelectedIndex();});
          workspace.showPane(previousPane);
        }
        active = false; return;
      }
      if (!active) previousPane = workspace.visiblePane;
      active = true;
      const editor = document.getElementById('process-parameter-editor');
      const recipe = window.PsychroProcessControls?.getDraft?.() || snapshot.activeRecipe?.inputs;
      const steps = recipe?.steps || [], mixing = snapshot.preset === 'mixing';
      currentStep = Math.max(0, Math.min(steps.length - 1, window.PsychroProcessControls?.getSelectedStep?.() ?? Math.max(0, api.getSelectedIndex() - 1)));
      if (!steps.length && !mixing) currentStep = Math.max(0, Math.min(snapshot.states.length - 2, api.getSelectedIndex() - 1));
      const step = steps[currentStep], kind = mixing ? 'mixing' : step?.kind || 'custom';
      const wheel = kind === 'wheel', custom = kind === 'custom';
      board.dataset.kind = kind;
      panel.classList.toggle('process-analysis-open', Boolean(analysis));
      panel.classList.toggle('process-analysis-results', analysis === 'results');
      board.hidden = analysis === 'results'; stageBar.hidden = analysis === 'results'; totals.hidden = analysis === 'results' || mixing;
      visual.hidden = Boolean(analysis);
      chartMount.hidden = analysis !== 'chart'; resultsMount.hidden = analysis !== 'results';
      for (const button of analysisButtons.children) button.setAttribute('aria-pressed', String(button.dataset.processView === analysis));
      inputPane.inert = false; inputPane.removeAttribute('aria-hidden');
      chartPane.inert = analysis !== 'chart'; resultsPane.inert = analysis !== 'results';
      if (analysis) (analysis === 'chart' ? chartPane : resultsPane).removeAttribute('aria-hidden');
      move(document.getElementById('workspace-preset-control'), presetMount);
      move(document.getElementById('workspace-atmosphere'), conditions);
      move(document.getElementById('form-error'), host);
      const formError = document.getElementById('form-error');
      if(formError && formError.nextSibling !== board) board.before(formError);
      move(panel.querySelector('.chart-actions'), actions);
      move(panel.querySelector('.chart-heading'), chartMount);
      move(chartPane, chartMount); move(resultsPane, resultsMount);
      move(document.getElementById('process-airflow'), flowMount);
      move(document.getElementById('process-step-panel')?.closest('.process-continuation'), addStepMount);
      move(document.getElementById('location-details'), secondary);
      move(states, inletFields); move(editor, board);
      move(document.getElementById('mixing-controls'), mixingMount);
      const originalReset = document.getElementById('reset-button'); move(originalReset, secondary);
      html(stages, steps.length ? steps.map((item, index) => {
        const unit = equipmentForStep(item);
        return `<button type="button" role="tab" aria-controls="process-board" aria-selected="${index === currentStep}" tabindex="${index === currentStep ? 0 : -1}" data-process-stage="${index}"><span>${index + 1}</span><span class="process-stage-copy"><strong>${escape(unit.tabTitle || unit.title)}</strong><small>${escape(item.label || 'Leaving air')}</small></span></button>`;
      }).join('') : `<span class="process-stage-title">${mixing ? 'Two Streams to Mixed Air' : 'Air State Conditions'}</span>`);
      add.hidden = mixing; add.disabled = !api.isFresh() || snapshot.states.length >= 12;
      const result = api.getResult(), fresh = api.isFresh(), system = result?.units?.system || snapshot.units;
      if (!analysis) explainer?.update({kind, step, result, index:currentStep, fresh, units:snapshot.units});
      else explainer?.suspend();
      board.classList.toggle('is-pending', !fresh);
      outlet.setAttribute('aria-busy', String(!fresh));
      const entering = result?.states?.[currentStep], leaving = result?.states?.[mixing ? 2 : currentStep + 1];
      const showInputs = custom || mixing || currentStep === 0;
      states.hidden = !showInputs;
      states.querySelectorAll('.state-card').forEach(card => {
        const index = Number(card.dataset.cardIndex);
        card.hidden = custom ? false : mixing ? index > 1 : index !== 0;
        if (!card.hidden) { card.removeAttribute('role'); card.removeAttribute('aria-labelledby'); }
      });
      inletHeading.textContent = mixing ? 'Entering Air Streams' : custom ? 'Known Air Conditions' : wheel ? 'Supply Inlet' : 'Entering Air';
      const known = snapshot.states[0];
      html(inletValues, custom || mixing ? '' : `${!showInputs ? `<p class="process-stream-name">${escape(entering?.label || '')}<span class="process-stream-badge">From Previous Step</span></p>` : ''}${values(entering, system, showInputs ? [known.firstProperty, known.property] : [])}`);
      outlet.hidden = custom;
      const wheelResult = wheel ? result?.segments?.[currentStep]?.wheel : null;
      html(outlet, stream(leaving, system, mixing ? 'Mixed Air' : wheel ? 'Supply Outlet' : 'Leaving Air', null, wheelResult?.supply_outlet_volume_flow, fresh));
      exhaust.hidden = !wheel;
      wheelInlet.hidden = !wheel;
      if ((wheel ? currentStep : null) !== exhaustStep) {
        window.PsychroProcessControls?.mountWheelExhaust?.(wheel ? wheelInlet : null, currentStep);
        exhaustStep = wheel ? currentStep : null;
      }
      html(exhaust, wheel ? stream(wheelResult?.exhaust_outlet, system, 'Exhaust Outlet', null, wheelResult?.exhaust_outlet_volume_flow, fresh) : '');
      const purgeOutput=editor?.querySelector(`[data-purge-result="${currentStep}"]`);
      if(purgeOutput)html(purgeOutput,wheelResult?.purge_fraction>0?`${fresh?'Purge to exhaust':'Previous purge'}: <strong>${escape(number(wheelResult.purge_volume_flow))} ${system==='IP'?'CFM':'m³/s'}</strong> (${escape(number(wheelResult.purge_fraction*100))}%)`:'');
      fallback.hidden = Boolean(steps.length) || custom;
      html(fallbackFigure, figure(equipmentForStep(step || {kind})));
      if (editor && steps.length) arrangeEquipment(editor, steps);
      window.PsychroValidation?.refresh();
      const segment = result?.segments?.[currentStep], ip = system === 'IP';
      html(totals, segment ? `<span class="process-total-status">${fresh ? 'Calculated' : window.PsychroValidation?.hasError() ? 'Check inputs. Previous results shown.' : 'Updating. Previous results shown.'}</span>${(wheelResult?.purge_fraction>0 ? [['Core recovery', segment.total_load], ['Delivered recovery', wheelResult.delivered_total_load], ['Recovery diverted with purge', wheelResult.purge_total_load]] : [['Total heat', segment.total_load], ['Sensible', segment.sensible_load], ['Latent', segment.latent_load]]).filter(([, value]) => value != null).map(([label, value]) => `<span>${label}<strong>${escape(number(value))} <small>${ip ? 'Btu/h' : 'kW'}</small></strong></span>`).join('')}` : '');
      applyDefault(snapshot, result);
      window.PsychroMobileWorkspace?.refreshAccess();
    }
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(refresh); };
    stages.addEventListener('click', event => {
      const button = event.target.closest('[data-process-stage]'); if (!button) return;
      const index = Number(button.dataset.processStage);
      api.selectState(index + 1); window.PsychroProcessControls?.selectStep?.(index); refresh();
    });
    stages.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const buttons = [...stages.querySelectorAll('button')], index = buttons.indexOf(event.target); if (index < 0) return;
      event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next].click(); stages.querySelector(`[data-process-stage="${next}"]`)?.focus();
    });
    for (const event of ['inputs', 'result', 'change', 'selection', 'tab-change']) api.on(event, schedule);
    document.addEventListener('psychro:process-controls-rendered', schedule);
    document.addEventListener('psychro:process-status', schedule);
    document.addEventListener('psychro:validation', ({detail}) => { if(detail.error && analysis === 'results')analysis=''; schedule(); });
    window.matchMedia('(max-width: 800px)').addEventListener('change', schedule);
    document.addEventListener('psychro:mobile-view', ({detail}) => {
      if (api.getActiveTab() === 'process' && ['inputs', 'chart', 'results'].includes(detail?.view)) analysis = detail.view === 'inputs' ? '' : detail.view;
      schedule();
    });
    document.addEventListener('psychro:workspace-pane', ({detail}) => {
      if (api.getActiveTab() === 'process' && ['chart', 'results'].includes(detail?.pane)) analysis = detail.pane;
      schedule();
    });
    refresh();
  }
  document.addEventListener('psychro:ready', mount);
  document.addEventListener('DOMContentLoaded', mount, {once: true});
  if (window.PsychroApp) mount();
})();
