/* Copy the result at hand, with the units that make it useful elsewhere. */
(() => {
  'use strict';
  const fields = [['dry_bulb','Dry bulb'],['wet_bulb','Wet bulb'],['dew_point','Dew point'],['relative_humidity','Relative humidity'],['humidity_ratio','Humidity ratio'],['enthalpy','Enthalpy'],['specific_volume','Specific volume'],['density','Moist-air density']];
  const clean = value => String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const labelCell = value => /^[=+\-@]/.test(clean(value)) ? `'${clean(value)}` : clean(value);
  const number = value => value != null && String(value).trim() !== '' && Number.isFinite(Number(value))
    ? String(Number(Number(value).toPrecision(12))) : '';
  let api, workspace, fallback, lastFocus;
  function button(text, action, className = 'copy-result-button') {
    const element = document.createElement('button');
    element.type = 'button';element.className = className;element.dataset.copyResult = action;
    if (text) element.textContent = text;
    else element.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-copy"/></svg>';
    return element;
  }
  function textWithoutControls(element) {
    if (!element) return '';
    const copy = element.cloneNode(true);
    copy.querySelectorAll('button,select').forEach(control => control.remove());
    return clean(copy.textContent);
  }
  function cellText(cell) {
    if (!cell) return '';
    const raw = cell.dataset?.copyValue ?? cell.querySelector('[data-copy-value]')?.dataset.copyValue;
    const text = raw == null ? textWithoutControls(cell) : number(raw);
    const units = [cell.dataset?.copyUnit, ...Array.from(cell.querySelectorAll('select'), select => clean(select.selectedOptions[0]?.textContent))];
    return clean([text,...units].filter(Boolean).join(' '));
  }
  function tableText(table) {
    return Array.from(table.rows, row => Array.from(row.cells, cell => {
      const value = cellText(cell);
      return /^[-+]?(?:\d[\d,]*\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(value) ? value.replaceAll(',','') : labelCell(value);
    }).join('\t')).join('\n');
  }
  function stateText() {
    const result = api.getResult(), inspector = workspace.querySelector('.chart-state-inspector');
    const index = inspector?.dataset.chartStateIndex;
    const state = index == null ? result?.states?.[api.getSelectedIndex()] : (result?.chart_states || result?.states)?.[Number(index)];
    if (!state) return '';
    const ip = result.units.system === 'IP';
    const units = {dry_bulb:ip?'°F':'°C',wet_bulb:ip?'°F':'°C',dew_point:ip?'°F':'°C',relative_humidity:'%',humidity_ratio:ip?'grains/lb dry air':'g/kg dry air',enthalpy:ip?'Btu/lb dry air':'kJ/kg dry air',specific_volume:ip?'ft³/lb dry air':'m³/kg dry air',density:ip?'lb/ft³':'kg/m³'};
    const rows = [['Air state',labelCell(state.label)],['Property','Value','Unit'],...fields.map(([key,label]) => [label,number(state[key]*(key==='humidity_ratio'?(ip?7000:1000):1)),units[key]]),['Pressure',number(result.pressure),ip?'psi':'kPa']];
    return rows.map(row => row.map(clean).join('\t')).join('\n');
  }
  function closeFallback() {
    if (!fallback) return;
    fallback.remove();fallback = null;
    if (lastFocus?.isConnected) lastFocus.focus({preventScroll:true});
  }
  function manualCopy(text) {
    closeFallback();lastFocus = document.activeElement;
    fallback = document.createElement('section');fallback.className = 'copy-manual-dialog';
    fallback.setAttribute('role','dialog');fallback.setAttribute('aria-modal','true');fallback.setAttribute('aria-labelledby','copy-manual-title');
    fallback.innerHTML = '<div class="copy-manual-card"><div class="copy-manual-heading"><h3 id="copy-manual-title">Copy results</h3><button type="button" aria-label="Close copy results">Close</button></div><p>Clipboard access is unavailable. Copy the selected text with your device’s copy command.</p><textarea readonly aria-label="Results ready to copy" spellcheck="false"></textarea></div>';
    fallback.querySelector('textarea').value = text;
    fallback.querySelector('button').addEventListener('click',closeFallback);
    workspace.append(fallback);
    fallback.querySelector('textarea').focus();fallback.querySelector('textarea').select();
  }
  async function copy(text, message) {
    if (!api.isFresh() || !text) {api.notify('Calculate valid inputs before copying results.');return;}
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      api.notify(message);
    } catch {manualCopy(text);}
  }
  function decorate() {
    if (!api) return;
    const inspector = workspace.querySelector('.chart-state-inspector');
    if (inspector && !inspector.querySelector('[data-copy-result="state"]')) {
      const heading = document.createElement('div');heading.className = 'copy-inspector-heading';
      const tabs = inspector.querySelector('.chart-state-tabs');
      const copyButton = button('Copy state','state');
      inspector.prepend(heading);if (tabs) heading.append(tabs);heading.append(copyButton);
    }
    workspace.querySelectorAll('.chart-state-values>div').forEach(group => {
      let control = group.querySelector('[data-copy-result="value"]');
      if (!control) {control = button('','value','copy-value-button');group.append(control);}
      const value = cellText(group.querySelector('dd')), label = clean(group.querySelector('dt')?.textContent);
      control.dataset.copyText = value;control.setAttribute('aria-label',`Copy ${label}: ${value}`);control.title = `Copy ${label}`;
    });
    for (const id of ['point-results','state-table']) {
      const table = document.getElementById(id);if (!table) continue;
      const panel = table.closest('.state-table-panel'), heading = panel?.querySelector('.table-heading');
      if (heading && !heading.querySelector('[data-copy-result="table"]')) {
        const control = button('Copy table','table');control.dataset.copyTable = id;
        control.setAttribute('aria-label','Copy air state table with units');heading.append(control);
      }
      if (id === 'point-results') Array.from(table.tBodies[0]?.rows || []).forEach(row => {
        if (!row.querySelector('.property-value')) return;
        const cell = row.cells[1];let control = cell.querySelector('[data-copy-result="property"]');
        if (!control) {control = button('','property','copy-value-button copy-property-button');cell.append(control);}
        const label = clean(row.cells[0].textContent), value = cellText(cell);
        control.dataset.copyText = value;control.setAttribute('aria-label',`Copy ${label}: ${value}`);control.title = `Copy ${label}`;
      });
    }
    workspace.querySelectorAll('[data-copy-result]').forEach(control => {control.disabled = !api.isFresh();});
  }
  function setup() {
    if (api || !window.PsychroApp) return;
    workspace = document.querySelector('.chart-workspace');if (!workspace) return;
    api = window.PsychroApp;
    // Handle the local dialog before the fullscreen workspace's capture listener.
    window.addEventListener('keydown', event => {
      if (!fallback || !['Escape', 'Tab'].includes(event.key)) return;
      event.preventDefault();event.stopImmediatePropagation();
      if (event.key === 'Escape') { closeFallback();return; }
      const controls = Array.from(fallback.querySelectorAll('button,textarea'));
      const index = controls.indexOf(document.activeElement);
      const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
        : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
      controls[next].focus();
    }, true);
    workspace.addEventListener('chart-inspector-change', decorate);
    workspace.addEventListener('click', event => {
      const control = event.target.closest('[data-copy-result]');if (!control || control.disabled) return;
      event.preventDefault();event.stopPropagation();
      const action = control.dataset.copyResult;
      if (action === 'state') copy(stateText(),'Air state copied with units.');
      else if (action === 'table') copy(tableText(document.getElementById(control.dataset.copyTable)),'Table copied. Paste into a spreadsheet.');
      else copy(control.dataset.copyText,'Value copied with units.');
    });
    ['result','selection','change'].forEach(name => api.on(name,decorate));
    decorate();
  }
  document.addEventListener('psychro:ready',setup,{once:true});
  if (window.PsychroApp) setup();
})();
