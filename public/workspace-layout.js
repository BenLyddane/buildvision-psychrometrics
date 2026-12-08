/* A persistent, editable workspace shared by the normal and full-screen views. */
(() => {
  'use strict';
  let initialized = false;

  function mount() {
    if (initialized) return;
    const api = window.PsychroApp;
    const panel = document.querySelector('.chart-workspace');
    const inputPanel = document.querySelector('.input-panel');
    const chart = document.getElementById('chart-view');
    const stateInputs = document.getElementById('state-inputs');
    if (!api || !panel || !inputPanel || !chart || !stateInputs) return;
    initialized = true;

    const make = (tag, id, className, label) => {
      const element = document.createElement(tag);
      if (id) element.id = id;
      if (className) element.className = className;
      if (label) element.setAttribute('aria-label', label);
      return element;
    };
    const button = (className, text) => {
      const element = make('button', null, className);
      element.type = 'button';
      element.textContent = text;
      return element;
    };

    panel.classList.add('workspace-unified');
    panel.closest('.workspace-grid')?.classList.add('has-unified-workspace');
    panel.closest('.results-column')?.classList.add('unified-results-column');
    document.body.classList.add('has-editable-workspace');

    // Keep mode and unit controls inside the same fullscreen root as the editor.
    const modeBar = document.querySelector('#studio > .section-top');
    if (modeBar) panel.prepend(modeBar);
    const presets = document.getElementById('process-presets');
    if (presets) (modeBar || panel.querySelector('.chart-heading')).after(presets);
    // One selector replaces the second row of nine process tabs.
    const preset = document.getElementById('preset');
    const presetControl = make('label', 'workspace-preset-control', 'workspace-preset-control');
    const presetLabel = make('span'); presetLabel.textContent = 'Process';
    presetControl.append(presetLabel, preset);
    preset.hidden = false; preset.removeAttribute('aria-hidden'); preset.removeAttribute('tabindex');
    document.querySelector('label[for="preset"]')?.remove();
    preset.setAttribute('aria-label', 'Process preset');
    inputPanel.querySelector('.panel-heading').after(presetControl);
    const workspaceActions = make('div', 'workspace-actions', 'workspace-actions', 'Workspace actions');
    const studioTools = panel.querySelector('.studio-tools');
    if (studioTools) studioTools.before(workspaceActions);
    else (modeBar || panel.querySelector('.chart-heading')).append(workspaceActions);

    const stateTools = make('div', 'workspace-state-tools', 'workspace-state-tools', 'Actions for selected state');
    stateInputs.before(stateTools);

    const contextBar = make('div', null, 'workspace-context-bar');
    const contextActions = make('div', 'workspace-context-actions', 'workspace-context-actions', 'Tools for selected states');
    const mixingControls = document.getElementById('mixing-controls');
    if (mixingControls) contextActions.append(mixingControls);
    const viewActions = make('div', null, 'workspace-view-actions');
    const editButton = button('chart-control-button workspace-editor-shortcut', 'Edit State');
    editButton.setAttribute('aria-controls', 'workspace-input-pane');
    const resultsButton = button('chart-control-button workspace-results-toggle', 'All Results');
    resultsButton.setAttribute('aria-controls', 'workspace-results-pane');
    resultsButton.setAttribute('aria-pressed', 'false');
    viewActions.append(editButton, resultsButton);
    contextBar.append(contextActions, viewActions);

    const body = make('div', null, 'workspace-body');
    const inputPane = make('section', 'workspace-input-pane', 'workspace-pane workspace-input-pane', 'Selected state inputs');
    const chartPane = make('section', 'workspace-chart-pane', 'workspace-pane workspace-chart-pane', 'Chart and selected state');
    const resultsPane = make('section', 'workspace-results-pane', 'workspace-pane workspace-results-pane', 'All calculation results');
    const drawer = make('aside', 'workspace-drawer', 'workspace-drawer', 'Calculator');
    drawer.hidden = true;
    inputPane.append(inputPanel);
    const environment = inputPanel.querySelector('.environment-fields');
    if (environment) {
      const details = make('details', 'workspace-atmosphere', 'workspace-atmosphere');
      const summary = make('summary');
      details.append(summary); environment.before(details); details.append(environment);
      const locationPicker = inputPanel.querySelector('.location-picker');
      if (locationPicker) details.before(locationPicker);
      const updateAtmosphere = () => {
        const mode=environment.querySelector('#pressure-mode').value;
        const raw=environment.querySelector('#atmosphere-value').value;
        const value=raw.trim()===''?NaN:Number(raw);
        const unitControl=environment.querySelector('#atmosphere-unit');
        const unit=unitControl.value || unitControl.textContent;
        summary.textContent=`${mode==='elevation'?'Elevation':'Pressure'} · ${Number.isFinite(value)?value.toLocaleString('en-US',{maximumFractionDigits:2}):'Enter value'} ${unit}`;
      };
      api.on('change',updateAtmosphere); api.on('result',updateAtmosphere); updateAtmosphere();
      environment.addEventListener('invalid',()=>{details.open=true;},true);
    }
    chartPane.append(chart);
    for (const id of ['metrics', 'point-results-panel', 'state-table-panel', 'process-steps']) {
      const element = document.getElementById(id);
      if (element) resultsPane.append(element);
    }
    body.append(inputPane, chartPane, resultsPane, drawer);
    const toolbar = panel.querySelector('.chart-toolbar');
    const chartHeading = panel.querySelector('.chart-heading');
    if (toolbar && chartHeading) chartHeading.insertBefore(toolbar, chartHeading.querySelector('.chart-actions'));
    panel.append(contextBar, body);
    const heading = inputPanel.querySelector('.panel-heading .eyebrow');
    if (heading) heading.textContent = 'AIR INPUTS';

    function showTab(tab) {
      const equations = tab === 'equations';
      panel.dataset.activeTab = tab;
      panel.classList.toggle('workspace-equations', equations);
      panel.setAttribute('aria-label', equations ? 'Equation calculators' : 'Psychrometric chart workspace');
      for (const pane of [inputPane, chartPane, resultsPane]) pane.hidden = equations;
      workspaceActions.hidden = equations;
      presetControl.hidden = tab !== 'process';
      drawer.setAttribute('role', equations ? 'tabpanel' : 'region');
      drawer.setAttribute('aria-labelledby', equations ? 'equations-tab' : 'context-drawer-title');
      panel.dispatchEvent(new Event('chart-resize'));
    }

    let visiblePane = 'chart';
    function showPane(name, {focus = false} = {}) {
      if (name !== 'chart' && name !== 'results') return;
      visiblePane = name;
      panel.classList.toggle('workspace-show-results', name === 'results');
      resultsButton.setAttribute('aria-pressed', String(name === 'results'));
      resultsButton.textContent = name === 'results' ? 'Show Chart' : 'All Results';
      const selectedPane = name === 'results' ? resultsPane : chartPane;
      if (focus) {
        selectedPane.tabIndex = -1;
        selectedPane.focus({preventScroll: true});
      }
      panel.dispatchEvent(new Event('chart-resize'));
      document.dispatchEvent(new CustomEvent('psychro:workspace-pane', {detail: {pane: name}}));
    }
    function showEditor({focus = true} = {}) {
      document.dispatchEvent(new CustomEvent('psychro:mobile-view', {detail: {view: 'inputs'}}));
      if (!focus) return;
      const index = api.getSelectedIndex();
      const firstField = inputPane.querySelector(`[data-card-index="${index}"] input[data-field="firstValue"]`);
      if (firstField) {
        firstField.focus({preventScroll: true});
        firstField.scrollIntoView({block: 'nearest', inline: 'nearest', behavior: 'instant'});
      }
    }
    resultsButton.addEventListener('click', () => showPane(visiblePane === 'chart' ? 'results' : 'chart'));
    editButton.addEventListener('click', () => showEditor());

    // Compute available height from the actual header, including saved-setup tools.
    let frame = 0;
    function updateAvailableHeight() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (panel.classList.contains('is-fullscreen')) return;
        const top = Math.max(0, panel.getBoundingClientRect().top);
        panel.style.setProperty('--workspace-top', `${Math.ceil(top)}px`);
      });
    }
    window.addEventListener('resize', updateAvailableHeight, {passive: true});
    window.visualViewport?.addEventListener('resize', updateAvailableHeight, {passive: true});
    document.addEventListener('fullscreenchange', updateAvailableHeight);
    document.addEventListener('psychro:change', updateAvailableHeight);
    document.addEventListener('psychro:inputs', updateAvailableHeight);
    panel.addEventListener('chart-resize', updateAvailableHeight);
    document.addEventListener('psychro:selection', () => {
      const state = api.getSnapshot().states[api.getSelectedIndex()];
      editButton.setAttribute('aria-label', state ? `Edit ${state.label}` : 'Edit selected state');
    });

    window.PsychroWorkspace = {
      showTab,
      showPane,
      showEditor,
      get visiblePane() { return visiblePane; },
      elements: {panel, body, inputPane, chartPane, resultsPane, drawer, stateTools, contextActions, workspaceActions},
    };
    updateAvailableHeight();
    document.dispatchEvent(new CustomEvent('psychro:layout', {detail: window.PsychroWorkspace.elements}));
  }

  document.addEventListener('psychro:ready', mount, {once: true});
  if (window.PsychroApp) mount();
})();
