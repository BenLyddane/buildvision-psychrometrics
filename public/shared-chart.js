/* Shared chart pages use the same deterministic result and interactions as the workspace. */
(async () => {
  const container = document.getElementById('shared-chart');
  const path = location.pathname;
  let controller;
  try {
    const response = await fetch(`${path}.json`);
    if (!response.ok) throw new Error('This chart could not be loaded. Please generate a new chart in the workspace.');
    const result = await response.json();
    document.getElementById('shared-title').textContent = result.title;
    document.title = `${result.title} | BuildVision Psychrometrics`;
    controller = window.initChart(container, result);
    document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
      controller.setView(button.dataset.view);
      document.querySelectorAll('[data-layer]').forEach(input => { input.disabled = button.dataset.view === '3d'; input.closest('label').hidden = button.dataset.view === '3d'; });
      document.querySelectorAll('[data-view]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    }));
    document.querySelectorAll('[data-layer]').forEach(input => input.addEventListener('change', () => controller.setLayer(input.dataset.layer, input.checked)));
    document.getElementById('shared-reset').addEventListener('click', () => controller.reset());
    for (const type of ['png', 'svg', 'pdf', 'pptx', 'json']) document.getElementById(`export-${type}`).href = `${path}.${type}${type === 'png' ? '?scale=3' : ''}`;
    const meta = document.getElementById('shared-meta');
    for (const text of [`${result.states.length} air states`, `${result.pressure.toFixed(3)} ${result.units.pressure}`, `${result.engine.name} ${result.engine.version}`, `Calculation ${result.calculation_id.slice(0, 12)}`]) {
      const item = document.createElement('span'); item.textContent = text; meta.append(item);
    }
    for (const text of result.assumptions || []) { const item = document.createElement('li'); item.textContent = text; document.getElementById('shared-assumptions').append(item); }
  } catch (error) { container.textContent = error.message; container.classList.add('shared-error'); }
  document.getElementById('copy-chart').addEventListener('click', async event => {
    try { await navigator.clipboard.writeText(location.href); event.target.textContent = 'Link Copied'; }
    catch { event.target.textContent = 'Copy the URL from your address bar'; }
  });
})();
