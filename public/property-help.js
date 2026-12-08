/* Visible, accessible explanations backed by the shared psychrometric glossary. */
(() => {
  'use strict';
  const propertySelectors = '.state-property-select,[data-exhaust-property],select[aria-label^="Exhaust known property"]';
  const controlHelp = {
    'pressure-mode': ['Atmospheric basis', 'Use elevation to estimate standard atmospheric pressure, or enter a measured absolute pressure. Pressure affects air density and the calculated air properties.'],
    'design-condition': ['Design condition', 'Choose the outdoor design condition for the selected weather station. Each condition represents a different heating, cooling, or moisture design case.'],
    'process-airflow-reference': ['Airflow reference state', 'The air state at which the entered volumetric airflow is measured. Its specific volume converts CFM or L/s to dry-air mass flow. The same dry-air mass can occupy a different volume after treatment.'],
    'equation-solve-for': ['Solve for', 'Choose the quantity to calculate. The remaining quantities become inputs for this equation.'],
    'equation-picker': ['Calculator', 'Choose the equation or HVAC calculation to work with. Each calculator shows its required inputs, result, and calculation basis.'],
    'Wheel exhaust source': ['Exhaust inlet conditions', 'Enter a separate exhaust air state, or use an existing air state as the exhaust inlet to the recovery wheel. The exhaust stream exchanges energy with the supply stream.'],
    'Air stream to mix with': ['Mixing stream', 'Choose an existing air state or enter a new stream to mix with this air. The mixture is calculated from both streams and their dry-air mass flows.'],
    'Treatment step': ['Air treatment', 'Choose how the equipment changes the entering air. The selected treatment determines the settings used to calculate the leaving air state.'],
  };
  const extraSelectors = Object.keys(controlHelp).map(key => key.includes(' ') ? `select[aria-label="${key}"]` : `#${key}`).join(',');
  const selector = `${propertySelectors},${extraSelectors},select[data-wheel-type],select[data-process-kind]`;
  const bindings = new WeakMap(), selectButtons = new WeakMap();
  let tooltip, active = null, closeTimer, refreshFrame, serial = 0;

  function definitionFor(select) {
    if (select.matches(propertySelectors)) return window.PsychroEducation?.definitions[select.value];
    if (select.hasAttribute('data-wheel-type')) return {title: 'Wheel type', explanation: select.value === 'dry'
      ? 'A dry wheel transfers sensible heat between supply and exhaust air. It changes temperature without transferring water vapor.'
      : 'An enthalpy wheel transfers both sensible heat and moisture between supply and exhaust air. Choose separate sensible and latent effectiveness, or one total effectiveness. Total mode assumes the same effectiveness for moisture transfer to estimate both outlet states.'};
    if (select.hasAttribute('data-process-kind')) return {title: 'Process type', explanation: 'Choose the treatment performed at this step. Each treatment uses its own settings to calculate the next air state from the entering air.'};
    const item = controlHelp[select.id] || controlHelp[select.getAttribute('aria-label')];
    return item && {title: item[0], explanation: item[1]};
  }

  function buttonFor(resolve) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'property-info-button';
    button.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-info"/></svg>';
    bindings.set(button, resolve);
    updateButton(button);
    return button;
  }

  function updateButton(button, select) {
    const definition = bindings.get(button)?.();
    const hidden = !definition || Boolean(select?.closest('[hidden]'));
    if (button.hidden !== hidden) button.hidden = hidden;
    button.disabled = false; // Help remains available for calculated, read-only states.
    if (definition) {
      const label = `About ${definition.title.toLowerCase()}`;
      if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
    }
  }

  function placeBySelect(select, button) {
    const label = select.labels?.[0];
    if (label && !label.contains(select)) {
      let row = label.parentElement;
      if (!row.classList.contains('property-info-label-row')) {
        row = document.createElement('div'); row.className = 'property-info-label-row';
        label.before(row); row.append(label);
      }
      row.append(button);
      label.removeAttribute('title');
    } else if (label) {
      // Keep the help button outside the label so tapping it cannot open the select.
      const field = document.createElement('div');
      field.className = 'property-info-field';
      if (label.classList.contains('process-step-field-wide')) field.classList.add('property-info-wide');
      if (label.classList.contains('process-airflow-reference')) field.classList.add('property-info-inline');
      label.before(field); field.append(label, button);
    } else {
      const row = document.createElement('div'); row.className = 'property-info-select-row';
      select.before(row); row.append(select, button);
    }
  }

  function refresh() {
    refreshFrame = 0;
    document.querySelectorAll(selector).forEach(select => {
      let button = selectButtons.get(select);
      if (!button?.isConnected) {
        button = buttonFor(() => definitionFor(select));
        placeBySelect(select, button); selectButtons.set(select, button);
      }
      updateButton(button, select);
    });
    document.querySelectorAll('[data-property-info]').forEach(label => {
      let button = label.querySelector('.property-info-button');
      if (!button) {
        button = buttonFor(() => window.PsychroEducation?.definitions[label.dataset.propertyInfo]);
        label.append(button);
      }
      label.removeAttribute('title');
      label.closest('th')?.removeAttribute('title');
      updateButton(button);
    });
    if (active && (!active.button.isConnected || active.button.closest('[hidden]'))) close();
  }

  function scheduleRefresh() {
    if (!refreshFrame) refreshFrame = requestAnimationFrame(refresh);
  }

  function describe(button, add) {
    const ids = new Set((button.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
    if (add) ids.add(tooltip.id); else ids.delete(tooltip.id);
    if (ids.size) button.setAttribute('aria-describedby', [...ids].join(' '));
    else button.removeAttribute('aria-describedby');
  }

  function close() {
    clearTimeout(closeTimer);
    if (active) describe(active.button, false);
    active = null;
    if (tooltip) tooltip.hidden = true;
  }

  function show(button, pinned = false) {
    const definition = bindings.get(button)?.();
    if (!definition) return;
    clearTimeout(closeTimer);
    const keepPinned = active?.button === button && active.pinned;
    if (active?.button !== button) close();
    active = {button, pinned: pinned || keepPinned};
    const root = document.fullscreenElement || button.closest('.chart-workspace') || document.body;
    if (tooltip.parentElement !== root) root.append(tooltip);
    const title = document.createElement('strong'), text = document.createElement('p');
    title.textContent = definition.title; text.textContent = definition.explanation;
    tooltip.replaceChildren(title, text);
    if (definition.units) {
      const units = document.createElement('span'); units.textContent = definition.units; tooltip.append(units);
    }
    tooltip.hidden = false;
    describe(button, true);
    const anchor = button.getBoundingClientRect(), bounds = tooltip.getBoundingClientRect();
    tooltip.style.left = `${Math.max(12, Math.min(anchor.left, innerWidth - bounds.width - 12))}px`;
    tooltip.style.top = `${Math.max(12, anchor.bottom + bounds.height + 8 <= innerHeight - 12 ? anchor.bottom + 8 : anchor.top - bounds.height - 8)}px`;
  }

  function queueClose() {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      if (active && !active.pinned && document.activeElement !== active.button && !tooltip.matches(':hover') && !active.button.matches(':hover')) close();
    }, 140);
  }

  function mount() {
    if (tooltip) return;
    tooltip = document.createElement('div');
    tooltip.id = `property-info-tooltip-${++serial}`;
    tooltip.className = 'property-info-tooltip';
    tooltip.setAttribute('role', 'tooltip'); tooltip.hidden = true;
    document.body.append(tooltip);
    const trigger = target => target instanceof Element ? target.closest('.property-info-button') : null;
    document.addEventListener('pointerover', event => {
      const button = trigger(event.target);
      if (button && event.pointerType !== 'touch' && !button.contains(event.relatedTarget)) show(button);
    });
    document.addEventListener('pointerout', event => {
      const button = trigger(event.target);
      if (button && !button.contains(event.relatedTarget)) queueClose();
    });
    document.addEventListener('focusin', event => { const button = trigger(event.target); if (button) show(button); });
    document.addEventListener('focusout', event => {
      if (trigger(event.target) && !tooltip.contains(event.relatedTarget)) close();
    });
    document.addEventListener('click', event => {
      const button = trigger(event.target);
      if (!button) return;
      event.preventDefault();
      if (active?.button === button && active.pinned) close(); else show(button, true);
    });
    document.addEventListener('pointerdown', event => {
      if (active && !active.button.contains(event.target) && !tooltip.contains(event.target)) close();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && active) {
        close(); event.preventDefault(); event.stopPropagation();
      }
    }, true);
    tooltip.addEventListener('pointerenter', () => clearTimeout(closeTimer));
    tooltip.addEventListener('pointerleave', queueClose);
    window.addEventListener('scroll', event => { if (!tooltip.contains(event.target)) close(); }, {capture: true, passive: true});
    window.addEventListener('resize', close);
    document.addEventListener('fullscreenchange', close);
    document.addEventListener('psychro-tab-change', close);
    document.addEventListener('change', () => { close(); scheduleRefresh(); });
    document.addEventListener('psychro-education-ready', scheduleRefresh);
    // Renderers replace result grids and move controls between workspace panes.
    // Observe structure and visibility, ignoring our own tooltip content.
    new MutationObserver(records => {
      if (records.some(record => !tooltip.contains(record.target))) scheduleRefresh();
    }).observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['hidden']});
    refresh();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once: true});
  else mount();
})();
