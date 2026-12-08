/* Shared process schematics are rendered by the same solver as reports and MCP. */
(() => {
  'use strict';
  let descriptionId = 0;
  const revisions = new WeakMap();
  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };
  function downloadSvg(svg, title) {
    const url = URL.createObjectURL(new Blob([svg], {type: 'image/svg+xml;charset=utf-8'}));
    const link = make('a'); link.href = url;
    link.download = `${String(title || 'process').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'process'}.svg`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function safeUrl(value) {
    if (!value) return null;
    try { const url = new URL(value, location.href); return url.origin === location.origin ? url.href : null; }
    catch { return null; }
  }
  function setStatus(container, message = '', {error = false} = {}) {
    if (!container) return;
    if (message || error) revisions.set(container, (revisions.get(container) || 0) + 1);
    const status = container.querySelector('.process-visual-status');
    if (status) { status.textContent = error ? 'Check inputs' : message || 'Live'; status.classList.toggle('is-error', error); }
    container.classList.toggle('is-pending', Boolean(message));
    container.setAttribute('aria-busy', String(Boolean(message) && !error));
    const pending = container.querySelector('.process-visual-pending');
    if (pending) { pending.textContent = message ? 'Previous calculation shown.' : ''; pending.hidden = !message; }
    container.querySelectorAll('[data-process-download]').forEach(link => {
      if (link.tagName === 'BUTTON') link.disabled = Boolean(message);
      else { link.setAttribute('aria-disabled', String(Boolean(message))); link.tabIndex = message ? -1 : 0; }
    });
  }
  function render(container, diagrams, {result = null, workspace = false, exportRequest = null} = {}) {
    if (!container) return;
    revisions.set(container, (revisions.get(container) || 0) + 1);
    const items = (diagrams || []).filter(diagram => typeof diagram.svg === 'string' && diagram.svg.includes('<svg'));
    container.hidden = !items.length;
    container.classList.add('process-visuals');
    container.replaceChildren();
    if (!items.length) return;
    const header = make('header', 'process-visual-heading');
    const heading = make('div', 'process-visual-heading-copy');
    heading.append(make('h4', '', items.length > 1 ? 'Process sequence' : 'Live process'));
    const status = make('span', 'process-visual-status', 'Live'); status.setAttribute('role', 'status');
    heading.append(status); header.append(heading);
    const actions = make('div', 'process-visual-actions');
    const svgUrl = safeUrl(result?.process_diagram_url);
    const pngUrl = safeUrl(result?.process_diagram_png_url);
    const exportLabel = format => `${items.length > 1 ? 'All diagrams' : 'Diagram'} (${format})`;
    for (const [name, url] of [['SVG', svgUrl], ['PNG', pngUrl]]) {
      if (!url) continue;
      const link = make('a', '', exportLabel(name)); link.href = url; link.download = ''; link.dataset.processDownload = name;
      link.addEventListener('click', event => { if (link.getAttribute('aria-disabled') === 'true') event.preventDefault(); });
      actions.append(link);
    }
    if (!svgUrl && items.length === 1) {
      const button = make('button', '', exportLabel('SVG')); button.type = 'button'; button.dataset.processDownload = 'svg';
      button.addEventListener('click', () => downloadSvg(items[0].svg, items[0].title)); actions.append(button);
    }
    if (!pngUrl && exportRequest) {
      const button = make('button', '', exportLabel('PNG')); button.type = 'button'; button.dataset.processDownload = 'png';
      button.addEventListener('click', async () => {
        if (container.isConnected === false || container.classList.contains('is-pending')) return;
        const revision = revisions.get(container);
        button.disabled = true; button.textContent = 'Preparing…';
        try {
          const response = await fetch('/api/equations/export?format=png&scale=3', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(exportRequest)});
          if (!response.ok) throw new Error('Unable to export this calculation.');
          const blob = await response.blob();
          if (revision !== revisions.get(container) || container.isConnected === false || container.classList.contains('is-pending')) return;
          const url = URL.createObjectURL(blob), link = make('a');
          link.href = url; link.download = `${exportRequest.calculator_id || 'process'}.png`; document.body.append(link);link.click();link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch {
          if (revision !== revisions.get(container)) return;
          status.textContent = 'Export unavailable. Try again.';status.classList.add('is-error');
        } finally {
          button.textContent = exportLabel('PNG');button.disabled = container.classList.contains('is-pending');
        }
      });
      actions.append(button);
    }
    if (workspace) {
      const button = make('button', 'process-visual-expand', 'Expand'); button.type = 'button';
      const pane = container.closest('.workspace-chart-pane');
      const update = () => { const expanded = Boolean(pane?.classList.contains('process-view-expanded')); button.textContent = expanded ? 'Show chart too' : 'Expand'; button.setAttribute('aria-expanded', String(expanded)); };
      button.addEventListener('click', () => { pane?.classList.toggle('process-view-expanded'); update(); }); update(); actions.append(button);
    }
    header.append(actions); container.append(header);
    const pending = make('p', 'process-visual-pending'); pending.hidden = true; container.append(pending);
    const body = make('div', 'process-visual-body');
    for (const diagram of items) {
      const figure = make('figure', 'process-visual-figure');
      figure.dataset.processKind = diagram.kind || 'connection';
      const scroll = make('div', 'process-visual-scroll'); scroll.tabIndex = 0;
      scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', `${diagram.title || 'Process'} diagram. Scroll horizontally on small screens.`);
      const image = make('img', 'process-visual-image');
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(diagram.svg)}`;
      image.alt = diagram.description || `${diagram.title || 'Process'}: inlet and outlet air conditions, transfer rates and process equations.`;
      image.draggable = false; scroll.append(image); figure.append(scroll);
      if (diagram.description) {
        const guide = make('p', 'process-visual-explainer', diagram.description);
        figure.append(guide);
      }
      const description = make('figcaption', 'process-visual-description');
      description.id = `process-visual-description-${++descriptionId}`;
      const number = value => value == null ? 'Not supplied' : Number(value).toLocaleString('en-US', {maximumFractionDigits: 2});
      description.textContent = [
        ...(diagram.streams || []).map(stream => `${stream.label}${stream.state?.label && stream.state.label !== stream.label ? ` (${stream.state.label})` : ''}: ${number(stream.state?.dry_bulb)} ${diagram.units?.temperature || ''}, ${number(stream.state?.relative_humidity)}% relative humidity, enthalpy ${number(stream.state?.enthalpy)} ${diagram.units?.enthalpy || ''}.`),
        ...(diagram.metrics || []).map(metric => `${metric.label}: ${number(metric.value)} ${metric.value == null ? '' : metric.unit || ''}.`),
        ...(diagram.equations || []).map(equation => `${equation.label}: ${equation.formula}. ${equation.substitution}.`),
      ].join(' ');
      if (description.textContent) { image.setAttribute('aria-describedby', description.id); figure.append(description); }
      if (items.length > 1 && !svgUrl) {
        const caption = make('figcaption');
        const button = make('button', '', 'Diagram (SVG)'); button.type = 'button'; button.dataset.processDownload = 'svg';
        button.addEventListener('click', () => downloadSvg(diagram.svg, diagram.title)); caption.append(button); figure.append(caption);
      }
      body.append(figure);
    }
    container.append(body); setStatus(container);
  }
  window.PsychroProcessVisuals = {render, setStatus};
  let api = null, host = null;
  function mount() {
    api ||= window.PsychroApp;
    const chart = document.getElementById('chart-view');
    if (!api || !chart || host) return;
    host = make('section', 'process-visuals workspace-process-visuals'); host.id = 'workspace-process-visuals'; host.hidden = true;
    host.setAttribute('aria-label', 'Live process diagrams'); chart.before(host);
    const update = ({result}) => {
      render(host, result?.process_diagrams, {result, workspace: true});
      if (host.hidden) host.closest('.workspace-chart-pane')?.classList.remove('process-view-expanded');
    };
    api.on('result', update);
    api.on('change', () => {
      if (api.getSnapshot().mode !== 'process') { host.hidden = true; host.closest('.workspace-chart-pane')?.classList.remove('process-view-expanded'); }
      else if (!api.isFresh()) setStatus(host, 'Updating process…');
    });
    document.addEventListener('psychro:process-status', event => setStatus(host, event.detail?.message || (api.isFresh() ? '' : 'Updating process…'), {error: event.detail?.error}));
    if (api.getResult()) { update({result: api.getResult()}); if (!api.isFresh()) setStatus(host, 'Updating process…'); }
  }
  document.addEventListener('psychro:layout', mount);
  if (window.PsychroApp) mount(); else document.addEventListener('psychro:ready', mount, {once: true});
})();
