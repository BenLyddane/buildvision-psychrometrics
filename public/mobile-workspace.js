/* One focused mobile workspace pane with a persistent state readout. */
(() => {
  'use strict';
  if (window.PsychroMobileWorkspace) return;
  let initialized = false;
  function mount() {
    if (initialized) return;
    const api = window.PsychroApp, workspace = window.PsychroWorkspace;
    if (!api || !workspace?.elements) return;
    initialized = true;
    const {panel, body, inputPane, chartPane, resultsPane, drawer} = workspace.elements;
    const panes = {inputs: inputPane, chart: chartPane, results: resultsPane};
    const media = window.matchMedia('(max-width: 800px)');
    const bar = panel.querySelector('.workspace-context-bar');
    const barAnchor = document.createComment('Desktop contextual tools');
    bar?.before(barAnchor);
    const tabs = document.createElement('nav');
    tabs.className = 'mobile-workspace-tabs';
    tabs.setAttribute('aria-label', 'Workspace view');
    const tablist = document.createElement('div');
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Workspace view');
    tabs.append(tablist);
    const buttons = {};
    for (const [view, label] of [['inputs', 'Inputs'], ['chart', 'Chart'], ['results', 'Results']]) {
      const button = document.createElement('button');
      button.type = 'button';button.id = `mobile-view-${view}`;
      button.textContent = label;button.dataset.mobileView = view;
      button.setAttribute('role', 'tab');button.setAttribute('aria-controls', panes[view].id);
      buttons[view] = button;tablist.append(button);
      button.addEventListener('click', () => show(view, {closeDrawer: true}));
    }
    const summary = document.createElement('section');
    summary.className = 'mobile-state-summary';
    summary.setAttribute('aria-label', 'Selected air state summary');
    summary.innerHTML = '<div class="mobile-state-caption"><button type="button" class="mobile-state-name" aria-label="Edit selected air state"></button><span class="mobile-state-freshness" role="status"></span></div><dl><div><dt>Dry bulb</dt><dd data-mobile-property="dry_bulb"></dd></div><div><dt>RH</dt><dd data-mobile-property="relative_humidity"></dd></div><div><dt>Enthalpy</dt><dd data-mobile-property="enthalpy"></dd></div></dl>';
    summary.querySelector('.mobile-state-name').addEventListener('click', () => show('inputs', {closeDrawer: true}));
    body.before(summary, tabs);
    let view = 'inputs', syncingPane = false, frame;
    const paneAttributes = new Map(Object.values(panes).map(pane => [pane, {role: pane.getAttribute('role'), labelled: pane.getAttribute('aria-labelledby')} ]));
    const number = (value, digits = 1) => Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-US', {maximumFractionDigits: digits}) : 'Pending';
    function renderSummary() {
      const result = api.getResult(), state = result?.states?.[api.getSelectedIndex()];
      const fresh = api.isFresh(), ip = result?.units?.system === 'IP';
      const label = state?.label || api.getSnapshot().states[api.getSelectedIndex()]?.label || 'Air state';
      summary.querySelector('.mobile-state-name').textContent = label;
      summary.querySelector('.mobile-state-name').setAttribute('aria-label', `Edit ${label}`);
      summary.querySelector('.mobile-state-freshness').textContent = fresh ? 'Calculated' : state ? 'Previous result' : 'Complete inputs';
      summary.classList.toggle('is-pending', !fresh);
      for (const [property, unit] of [['dry_bulb', ip ? '°F' : '°C'], ['relative_humidity', '%'], ['enthalpy', ip ? 'Btu/lb' : 'kJ/kg']]) {
        const cell = summary.querySelector(`[data-mobile-property="${property}"]`);
        cell.replaceChildren(document.createTextNode(state ? `${number(state[property], property === 'enthalpy' ? 2 : 1)} ` : 'Pending'));
        if (state) {const suffix = document.createElement('span');suffix.textContent = unit;cell.append(suffix);}
      }
    }
    function updateHeight() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!media.matches) return;
        const viewport = window.visualViewport;
        const height = viewport?.height || window.innerHeight;
        const top = panel.classList.contains('is-fullscreen') ? 0 : Math.max(0, panel.getBoundingClientRect().top - (viewport?.offsetTop || 0));
        panel.style.setProperty('--mobile-workspace-height', `${Math.max(260, Math.floor(height - top - 8))}px`);
        panel.classList.toggle('mobile-keyboard-open', Boolean(viewport && window.innerHeight - viewport.height > 150));
      });
    }
    function updatePaneAccess() {
      if (!media.matches) return;
      for (const [name, pane] of Object.entries(panes)) {
        const covered = !drawer.hidden || (name !== view && !pane.contains(panes[view]));
        pane.inert = covered;
        pane.setAttribute('role', 'tabpanel');pane.setAttribute('aria-labelledby', buttons[name].id);
        pane.setAttribute('aria-hidden', String(covered));
      }
    }
    function show(next, {closeDrawer = false, notify = false} = {}) {
      if (!Object.hasOwn(panes, next)) return;
      view = next;
      for (const name of Object.keys(panes)) panel.classList.toggle(`workspace-mobile-${name}`, name === view);
      for (const [name, button] of Object.entries(buttons)) {
        button.setAttribute('aria-selected', String(name === view));button.tabIndex = name === view ? 0 : -1;
      }
      if (media.matches) {
        if (closeDrawer && !drawer.hidden) window.PsychroCalculators?.close();
        updatePaneAccess();
        if (!syncingPane && next !== 'inputs') {
          syncingPane = true;workspace.showPane(next);syncingPane = false;
        }
      }
      panel.dispatchEvent(new Event('chart-resize'));
      if (notify) document.dispatchEvent(new CustomEvent('psychro:mobile-view', {detail: {view}}));
      updateHeight();
    }
    function syncViewport() {
      panel.classList.toggle('has-mobile-workspace', media.matches);
      if (bar) {
        if (media.matches && bar.parentNode !== inputPane) inputPane.append(bar);
        else if (!media.matches && bar.parentNode === inputPane) barAnchor.after(bar);
      }
      if (!media.matches) {
        for (const pane of Object.values(panes)) {
          pane.inert = false;pane.removeAttribute('aria-hidden');
          const previous = paneAttributes.get(pane);
          if (previous.role) pane.setAttribute('role', previous.role);else pane.removeAttribute('role');
          if (previous.labelled) pane.setAttribute('aria-labelledby', previous.labelled);else pane.removeAttribute('aria-labelledby');
        }
        panel.classList.remove('mobile-keyboard-open');
      }
      show(view);renderSummary();
    }
    tablist.addEventListener('keydown', event => {
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      const names = Object.keys(buttons), index = names.findIndex(name => buttons[name] === event.target);
      if (index < 0) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? names.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + names.length) % names.length;
      show(names[next], {closeDrawer: true});buttons[names[next]].focus();
    });
    document.addEventListener('psychro:mobile-view', event => show(event.detail?.view));
    document.addEventListener('psychro:workspace-pane', event => {if (!syncingPane && media.matches) show(event.detail?.pane);});
    document.addEventListener('psychro:drawer', () => {
      panel.classList.toggle('mobile-drawer-open', !drawer.hidden);
      updatePaneAccess();
      if (media.matches && !drawer.hidden) {
        const close = drawer.querySelector('[data-context-close]');
        close?.setAttribute('aria-label', 'Close calculators');
      }
    });
    for (const event of ['result','change','selection','inputs']) api.on(event, renderSummary);
    document.addEventListener('psychro:beforechange', () => {
      summary.classList.add('is-pending');
    });
    inputPane.addEventListener('invalid', () => {if (media.matches) show('inputs', {closeDrawer: true});}, true);
    media.addEventListener('change', syncViewport);
    window.addEventListener('resize', updateHeight, {passive: true});
    window.visualViewport?.addEventListener('resize', updateHeight, {passive: true});
    document.addEventListener('fullscreenchange', updateHeight);
    panel.addEventListener('chart-resize', updateHeight);
    window.PsychroMobileWorkspace = {show, refreshAccess: updatePaneAccess, get view() {return view;}};
    syncViewport();
  }
  document.addEventListener('psychro:ready', mount, {once: true});
  document.addEventListener('psychro:layout', mount, {once: true});
  if (window.PsychroApp) mount();
})();
