/* Select one air state at a time without rebuilding its live input fields. */
(() => {
  'use strict';
  let mounted = false;
  const palette = ['#3F31DE', '#087F9C', '#8B5CC7', '#5F4DE4', '#155E75', '#B755A2'];
  const number = value => Number(value).toLocaleString('en-US', {maximumFractionDigits: 1});

  function mount() {
    if (mounted) return;
    const api = window.PsychroApp;
    const inputs = document.getElementById('state-inputs');
    const tools = document.getElementById('workspace-state-tools');
    if (!api || !inputs || !tools) return;
    mounted = true;

    const chain = document.createElement('section');
    chain.id = 'workspace-state-chain';
    chain.className = 'workspace-state-chain';
    chain.setAttribute('aria-label', 'Air state selection');
    const heading = document.createElement('div');
    heading.className = 'state-chain-heading';
    const title = document.createElement('span');
    title.textContent = 'Air States';
    const count = document.createElement('span');
    count.className = 'state-chain-count';
    heading.append(title, count);
    const list = document.createElement('div');
    list.className = 'state-chain-list';
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', 'Choose a state to edit');
    list.setAttribute('aria-orientation', 'vertical');
    const actions = document.createElement('div');
    actions.className = 'state-chain-actions';
    const duplicate = document.createElement('button');
    duplicate.type = 'button';
    duplicate.className = 'chart-control-button';
    duplicate.textContent = 'Duplicate';
    const addStep = document.createElement('button');
    addStep.type = 'button';
    addStep.className = 'chart-control-button state-chain-add-step';
    addStep.textContent = 'Add Step';
    const options = document.createElement('details');
    options.id = 'workspace-state-options';
    options.className = 'state-options-menu';
    const optionsToggle = document.createElement('summary');
    optionsToggle.className = 'chart-control-button';
    const optionsContent = document.createElement('div');
    optionsContent.id = 'workspace-state-options-content';
    optionsContent.className = 'state-options-content';
    optionsContent.setAttribute('aria-label', 'More air state actions');
    duplicate.textContent = 'Duplicate state';
    optionsContent.append(duplicate);
    const addState = document.getElementById('add-state');
    if (addState) optionsContent.append(addState);
    const quickActions = document.querySelector('.process-quick-actions');
    if (quickActions) optionsContent.append(quickActions);
    options.append(optionsToggle, optionsContent);
    actions.append(addStep, options);
    const mixedNote = document.createElement('p');
    mixedNote.className = 'state-chain-mixing-note';
    mixedNote.textContent = 'Select a stream to edit its conditions, or Mixed Air to inspect the result.';
    mixedNote.hidden = true;
    chain.append(heading, list, actions, mixedNote);
    tools.before(chain);
    inputs.classList.add('state-inputs-selected');

    function select(index, {focusTab = false} = {}) {
      api.selectState(index);
      if (focusTab) list.querySelector(`[data-chain-index="${index}"]`)?.focus({preventScroll: true});
    }
    function makeTab(index) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'state-chain-tab';
      tab.dataset.chainIndex = String(index);
      tab.id = `workspace-state-tab-${index}`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', `workspace-state-editor-${index}`);
      const marker = document.createElement('span');
      marker.className = 'state-chain-marker';
      marker.setAttribute('aria-hidden', 'true');
      const body = document.createElement('span');
      body.className = 'state-chain-tab-body';
      const label = document.createElement('span');
      label.className = 'state-chain-label';
      const values = document.createElement('span');
      values.className = 'state-chain-values';
      body.append(label, values);
      const badge = document.createElement('span');
      badge.className = 'state-chain-badge';
      badge.textContent = 'Mixed';
      badge.hidden = true;
      tab.append(marker, body, badge);
      return tab;
    }
    function update() {
      const snapshot = api.getSnapshot();
      const selected = Math.max(0, Math.min(snapshot.states.length - 1, api.getSelectedIndex()));
      const mixing = snapshot.mode === 'process' && snapshot.preset === 'mixing';
      const fresh = api.isFresh();
      const result = fresh ? api.getResult() : null;
      chain.classList.toggle('state-chain-single', snapshot.states.length === 1);
      chain.classList.toggle('state-chain-mixing', mixing);
      chain.classList.toggle('state-chain-point', snapshot.mode === 'point');
      if (snapshot.mode === 'point') {
        if (inputs.nextElementSibling !== chain) inputs.after(chain);
      } else if (chain.nextElementSibling !== tools) tools.before(chain);
      heading.hidden = list.hidden = snapshot.states.length === 1;
      count.textContent = `${snapshot.states.length} / 12`;
      count.hidden = mixing;
      while (list.children.length > snapshot.states.length) list.lastElementChild.remove();
      while (list.children.length < snapshot.states.length) list.append(makeTab(list.children.length));
      Array.from(list.children).forEach((tab, index) => {
        const state = snapshot.states[index];
        const calculated = mixing && index === 2;
        const label = state.label || `Air state ${index + 1}`;
        tab.querySelector('.state-chain-label').textContent = label;
        const point = result?.states[index];
        tab.querySelector('.state-chain-values').textContent = point
          ? `${number(point.dry_bulb)} ${snapshot.units === 'IP' ? '°F' : '°C'} · ${number(point.relative_humidity)}% RH`
          : calculated ? 'Calculated result' : fresh ? 'Air conditions' : 'Updating';
        tab.querySelector('.state-chain-badge').hidden = !calculated;
        const marker = tab.querySelector('.state-chain-marker');
        const svgMarker = document.querySelector(`#chart-view [data-state-index="${index}"] [data-state-marker]`);
        marker.style.backgroundColor = svgMarker?.getAttribute('fill') || palette[index % palette.length];
        marker.textContent = String(index + 1);
        tab.setAttribute('aria-selected', String(index === selected));
        tab.setAttribute('aria-label', `${calculated ? 'Inspect' : 'Edit'} ${label}`);
        tab.tabIndex = index === selected ? 0 : -1;
      });
      inputs.querySelectorAll('.state-card').forEach(card => {
        const index = Number(card.dataset.cardIndex);
        card.id = `workspace-state-editor-${index}`;
        card.setAttribute('role', 'tabpanel');
        card.setAttribute('aria-labelledby', `workspace-state-tab-${index}`);
        if (snapshot.states.length === 1) {
          card.removeAttribute('aria-labelledby');
          card.setAttribute('aria-label', 'Air state inputs');
        } else card.removeAttribute('aria-label');
        card.hidden = index !== selected;
        card.classList.toggle('state-card-active', index === selected);
      });
      actions.hidden = false;
      duplicate.hidden = mixing;
      addStep.hidden = mixing || snapshot.mode !== 'process';
      optionsToggle.textContent = snapshot.mode === 'point' ? 'Air state options' : 'More';
      optionsToggle.setAttribute('aria-label', snapshot.mode === 'point' ? 'Air state options' : 'More air state actions');
      mixedNote.hidden = !mixing;
      duplicate.disabled = snapshot.states.length >= 12;
      duplicate.setAttribute('aria-label', `Duplicate ${snapshot.states[selected]?.label || 'selected state'}`);
      duplicate.title = duplicate.disabled ? 'A process can contain up to 12 states.' : 'Copy this air state into the process';
      addStep.disabled = !fresh || snapshot.states.length >= 12;
      addStep.title = !fresh ? 'Complete the current inputs to add a process step.' : snapshot.states.length >= 12 ? 'A process can contain up to 12 states.' : 'Continue the selected air state with a process step';
    }

    list.addEventListener('click', event => {
      const tab = event.target.closest('[data-chain-index]');
      if (tab) select(Number(tab.dataset.chainIndex));
    });
    list.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const tab = event.target.closest('[data-chain-index]');
      if (!tab) return;
      const total = list.children.length;
      if (!total) return;
      event.preventDefault();
      const index = Number(tab.dataset.chainIndex);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? total - 1
        : (index + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1) + total) % total;
      select(next, {focusTab: true});
    });
    duplicate.addEventListener('click', () => {
      options.open = false;
      api.duplicateState(api.getSelectedIndex());
      optionsToggle.focus({preventScroll: true});
    });
    addState?.addEventListener('click', () => { options.open = false; optionsToggle.focus({preventScroll: true}); });
    options.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !options.open) return;
      event.preventDefault();event.stopPropagation();options.open = false;optionsToggle.focus({preventScroll: true});
    });
    options.addEventListener('toggle', () => {
      if (options.open) optionsContent.scrollIntoView({block: 'nearest', behavior: 'instant'});
    });
    document.addEventListener('click', event => { if (options.open && !options.contains(event.target)) options.open = false; });
    api.on('tab-change', () => { options.open = false; });
    addStep.addEventListener('click', () => {
      if (!api.isFresh()) return;
      if (window.PsychroProcessActions?.open) window.PsychroProcessActions.open();
      else document.dispatchEvent(new CustomEvent('psychro:add-step', {detail: {index: api.getSelectedIndex()}}));
    });
    inputs.addEventListener('invalid', event => {
      const card = event.target.closest('.state-card');
      if (card && card.hidden) {
        select(Number(card.dataset.cardIndex));
        window.PsychroWorkspace?.showEditor({focus: false});
      }
    }, true);
    for (const name of ['inputs', 'result', 'selection', 'change']) api.on(name, update);
    update();
  }

  document.addEventListener('psychro:ready', mount, {once: true});
  document.addEventListener('psychro:layout', mount, {once: true});
  if (window.PsychroApp) mount();
})();
