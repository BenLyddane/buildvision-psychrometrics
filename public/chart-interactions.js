/* Shared interactive presentation for server-calculated chart results. */
(() => {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number = (value, decimals = 2) => Number(value).toLocaleString('en-US', {maximumFractionDigits: decimals});
  window.initChart = function initChart(container, result) {
    if (!container || !result) throw new Error('A container and calculation result are required.');
    container.replaceChildren();
    const root = document.createElement('div');
    root.className = 'chart-interactive';
    const stage2d = document.createElement('div');
    stage2d.className = 'chart-stage';
    stage2d.innerHTML = result.chart_svg || '';
    const stage3d = document.createElement('div');
    stage3d.hidden = true;
    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    tooltip.hidden = true;
    tooltip.setAttribute('role', 'tooltip');
    root.append(stage2d, stage3d, tooltip);
    container.append(root);
    let three = null, threePromise = null, view = '2d', destroyed = false;
    let selected = -1;
    const svg = stage2d.querySelector('svg');
    const originalViewBox = svg?.getAttribute('viewBox');
    const baseBox = originalViewBox?.split(/\s+/).map(Number);
    let zoomLevel = 1, panStart = null;
    const viewControls = document.createElement('div');
    viewControls.className = 'chart-view-controls';
    viewControls.setAttribute('aria-label', '2D chart controls');
    const zoomLabel = document.createElement('span');
    zoomLabel.className = 'chart-control-label';
    zoomLabel.textContent = 'Zoom';
    const zoomTools = document.createElement('div');
    zoomTools.className = 'chart-zoom-tools';
    zoomTools.setAttribute('aria-label','Chart zoom');
    zoomTools.innerHTML = '<button type="button" aria-label="Zoom out" title="Zoom out" disabled>−</button><span aria-live="polite">100%</span><button type="button" aria-label="Zoom in" title="Zoom in">+</button>';
    const zoomHint = document.createElement('span');
    zoomHint.className = 'chart-zoom-hint';
    zoomHint.textContent = 'Zoom in to pan the chart';
    viewControls.append(zoomLabel, zoomTools, zoomHint);
    root.append(viewControls);
    function zoom(factor) {
      if (!svg || !baseBox) return;
      const current = svg.getAttribute('viewBox').split(/\s+/).map(Number);
      const next = Math.max(1, Math.min(4, zoomLevel * factor));
      const width = baseBox[2] / next, height = baseBox[3] / next;
      const x = Math.max(baseBox[0], Math.min(baseBox[0]+baseBox[2]-width,current[0]+(current[2]-width)/2));
      const y = Math.max(baseBox[1], Math.min(baseBox[1]+baseBox[3]-height,current[1]+(current[3]-height)/2));
      svg.setAttribute('viewBox',`${x} ${y} ${width} ${height}`);
      zoomLevel = next;
      zoomTools.querySelector('span').textContent = `${Math.round(100*next)}%`;
      zoomTools.querySelectorAll('button')[0].disabled = next <= 1;
      zoomTools.querySelectorAll('button')[1].disabled = next >= 4;
      zoomHint.textContent = next > 1 ? 'Drag the chart to pan' : 'Zoom in to pan the chart';
      svg.style.cursor = next>1 ? 'grab' : '';
      svg.style.touchAction = next>1 ? 'none' : '';
      tooltip.hidden = true;
    }
    zoomTools.querySelectorAll('button')[0].addEventListener('click',()=>zoom(1/1.25));
    zoomTools.querySelectorAll('button')[1].addEventListener('click',()=>zoom(1.25));
    svg?.addEventListener('pointerdown',event=>{
      if (zoomLevel<=1 || event.target.closest('[data-state-index]')) return;
      panStart={x:event.clientX,y:event.clientY,box:svg.getAttribute('viewBox').split(/\s+/).map(Number)};
      svg.setPointerCapture(event.pointerId);svg.style.cursor='grabbing';
    });
    svg?.addEventListener('pointermove',event=>{
      if(!panStart || !baseBox)return;
      const bounds=svg.getBoundingClientRect(),box=panStart.box;
      const scale=Math.max(box[2]/bounds.width,box[3]/bounds.height);
      const x=Math.max(baseBox[0],Math.min(baseBox[0]+baseBox[2]-box[2],box[0]-(event.clientX-panStart.x)*scale));
      const y=Math.max(baseBox[1],Math.min(baseBox[1]+baseBox[3]-box[3],box[1]-(event.clientY-panStart.y)*scale));
      svg.setAttribute('viewBox',`${x} ${y} ${box[2]} ${box[3]}`);
    });
    const stopPan=()=>{panStart=null;if(svg)svg.style.cursor=zoomLevel>1?'grab':'';};
    svg?.addEventListener('pointerup',stopPan);svg?.addEventListener('pointercancel',stopPan);
    const format = (label, value) => `<div class="tooltip-row"><span>${escape(label)}</span><span>${escape(value)}</span></div>`;
    function tooltipContent(index) {
      const state = result.states[index], units = result.units || {};
      if (!state) return '';
      return `<strong>${escape(state.label)}</strong>` +
        format('Dry bulb', `${number(state.dry_bulb)} ${units.temperature || '°C'}`) +
        format('Wet bulb', `${number(state.wet_bulb)} ${units.temperature || '°C'}`) +
        format('Dew point', `${number(state.dew_point)} ${units.temperature || '°C'}`) +
        format('Relative humidity', `${number(state.relative_humidity, 1)}%`) +
        format('Humidity ratio', `${number(state.humidity_ratio, 6)} ${units.system === 'IP' ? 'lb/lb' : 'kg/kg'}`) +
        format('Enthalpy', `${number(state.enthalpy)} ${units.system === 'IP' ? 'Btu/lb' : 'kJ/kg'}`) +
        format('Specific volume', `${number(state.specific_volume, 4)} ${units.system === 'IP' ? 'ft³/lb' : 'm³/kg'}`) +
        format('Moist-air density', `${number(state.density, 4)} ${units.system === 'IP' ? 'lb/ft³' : 'kg/m³'}`) +
        '<p class="tooltip-reading">Properties are calculated at the chart pressure. Open “Read the Chart” below for every parameter and equation.</p>';
    }
    function positionTip(event, target) {
      const bounds = root.getBoundingClientRect();
      const marker = target?.getBoundingClientRect();
      const px = event?.clientX ?? ((marker?.left || bounds.left) + (marker?.width || 0) / 2);
      const py = event?.clientY ?? ((marker?.top || bounds.top) + (marker?.height || 0) / 2);
      const left = Math.max(5, Math.min(px - bounds.left + 16, bounds.width - tooltip.offsetWidth - 6));
      let top = py - bounds.top - tooltip.offsetHeight - 13;
      if (top < 4) top = py - bounds.top + 18;
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${Math.max(4, top)}px`;
    }
    function show(index, event, target) {
      tooltip.innerHTML = tooltipContent(index);
      tooltip.hidden = false;
      positionTip(event, target);
    }
    function hide() { tooltip.hidden = true; }
    function selectState(index, dispatch = false) {
      selected = index;
      if (view === '3d') three?.selectState?.(index);
      stage2d.querySelectorAll('[data-state-index]').forEach(node => node.classList.toggle('is-selected', Number(node.dataset.stateIndex) === index));
      if (dispatch) container.dispatchEvent(new CustomEvent('chart-state-select', {bubbles:true, detail:{index}}));
    }
    stage2d.querySelectorAll('[data-state-index]').forEach(node => {
      const index = Number(node.dataset.stateIndex);
      node.addEventListener('pointerenter', event => show(index, event, node));
      node.addEventListener('pointermove', event => positionTip(event, node));
      node.addEventListener('pointerleave', hide);
      node.addEventListener('focus', () => show(index, null, node));
      node.addEventListener('blur', hide);
      node.addEventListener('click', event => { selectState(index, true); show(index, event, node); });
      node.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectState(index, true); show(index, null, node); }
        if (event.key === 'Escape') { hide(); node.blur(); }
      });
    });
    const help = document.createElement('details');
    help.className = 'chart-help';
    help.innerHTML = '<summary>Read the Chart</summary><p>Hover a line or axis for context. Select a parameter below for its meaning, units, and equation.</p><div class="chart-help-buttons"></div><div class="chart-help-panel" hidden aria-live="polite"></div>';
    root.append(help);
    const helpKeys = ['dry_bulb','humidity_ratio','relative_humidity','saturation','wet_bulb','dew_point','enthalpy','specific_volume','density','pressure','mass_flow','total_load','sensible_load','latent_load','water_rate','process'];
    const getDefinition = key => window.PsychroEducation?.definitions?.[key];
    function definitionContent(key, value) {
      const item = getDefinition(key);
      if (!item) return '<strong>Chart reference</strong><p class="tooltip-explanation">The equation reference is loading. Open Read the Chart below for parameter details.</p>';
      return `<strong>${escape(item.title)}${value ? ` · ${escape(value)}` : ''}</strong><span class="tooltip-unit">${escape(item.symbol)} · ${escape(item.units)}</span><p class="tooltip-explanation">${escape(item.explanation)}</p><p class="tooltip-reading">${escape(item.reading)}</p>`;
    }
    function showParameter(key, value, event, target) {
      tooltip.innerHTML = definitionContent(key, value);
      tooltip.hidden = false;
      positionTip(event, target);
    }
    function selectHelp(key) {
      const item = getDefinition(key);
      if (!item) return;
      const panel = help.querySelector('.chart-help-panel');
      panel.innerHTML = `<strong>${escape(item.title)}</strong><p>${escape(item.explanation)}</p><p>${escape(item.reading)}</p><p><b>${escape(item.symbol)}</b> · ${escape(item.units)}</p><a href="/#equation-${escape(item.equation)}">See the equation ↗</a>`;
      panel.hidden = false;
      help.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.parameter === key)));
    }
    function buildHelp() {
      if (destroyed || !getDefinition('dry_bulb')) return;
      const buttons = help.querySelector('.chart-help-buttons');
      buttons.replaceChildren();
      helpKeys.forEach(key => {
        const item = getDefinition(key), button = document.createElement('button');
        button.type = 'button'; button.dataset.parameter = key; button.textContent = item.title;
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('click', () => selectHelp(key));
        button.addEventListener('pointerenter', event => showParameter(key, null, event, button));
        button.addEventListener('pointerleave', hide);
        button.addEventListener('focus', () => showParameter(key, null, null, button));
        button.addEventListener('blur', hide);
        buttons.append(button);
      });
      // Standard title attributes extend the same definitions to data tables
      // and input labels without putting new controls into the entry workflow.
      const labels = {'Dry-bulb temperature':'dry_bulb','Dry bulb':'dry_bulb','Wet bulb':'wet_bulb','RH':'relative_humidity','Humidity ratio':'humidity_ratio','Enthalpy':'enthalpy','Atmospheric basis':'pressure','Dry-air mass flow':'mass_flow','Total heat transfer':'total_load','Sensible heat':'sensible_load','Latent heat':'latent_load','Moisture removed':'water_rate','Moisture added':'water_rate'};
      document.querySelectorAll('.field-label,.metric-label,#state-table th').forEach(label => {
        const key = Object.keys(labels).find(text => label.textContent.trim().startsWith(text));
        if (key) { const item = getDefinition(labels[key]); label.title = `${item.explanation} ${item.reading}`; }
      });
    }
    // These fallbacks also teach older saved chart SVGs without changing data.
    for (const [layer,key] of [['rh','relative_humidity'],['enthalpy','enthalpy'],['wetbulb','wet_bulb'],['volume','specific_volume'],['density','density'],['dewpoint','dew_point'],['process','process']]) {
      const paths = stage2d.querySelectorAll(`[data-layer="${layer}"] path`);
      paths.forEach((node,index) => {
        if (!node.dataset.parameter) node.dataset.parameter = layer === 'rh' && index === paths.length - 1 ? 'saturation' : key;
      });
    }
    stage2d.querySelectorAll('text').forEach(node => {
      if (node.textContent.startsWith('Dry-bulb temperature')) node.dataset.parameter = 'dry_bulb';
      if (node.textContent.startsWith('Humidity ratio (')) node.dataset.parameter = 'humidity_ratio';
    });
    stage2d.querySelectorAll('[data-parameter]').forEach(node => {
      const key = node.dataset.parameter;
      const target = node.tagName.toLowerCase() === 'path' ? node.cloneNode(false) : node;
      if (target !== node) {
        // Only the line itself is a hit region. Inheriting arrow markers would
        // scale the arrows to the expanded invisible stroke width.
        target.removeAttribute('marker-end'); target.removeAttribute('marker-start'); target.removeAttribute('marker-mid'); target.removeAttribute('stroke-dasharray');
        target.removeAttribute('id');
        target.classList.add('chart-hover-hit');
        target.setAttribute('stroke','transparent'); target.setAttribute('stroke-width','10'); target.setAttribute('fill','none');
        target.style.pointerEvents='stroke'; target.setAttribute('aria-hidden','true');
        // Keep hit regions in their original layer, below the state-marker
        // groups. A marker always remains the topmost interaction target.
        node.parentNode.insertBefore(target, node.nextSibling);
      }
      target.addEventListener('pointerenter', event => showParameter(key, node.dataset.value, event, target));
      target.addEventListener('pointermove', event => positionTip(event, target));
      target.addEventListener('pointerleave', hide);
      target.addEventListener('click', () => { help.open = true; selectHelp(key); hide(); });
    });
    root.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
    if (window.PsychroEducation?.ready) window.PsychroEducation.ready.then(buildHelp);
    else document.addEventListener('psychro-education-ready', buildHelp, {once:true});
    async function setView(nextView) {
      view = nextView;
      viewControls.hidden = nextView==='3d';
      hide();
      if (nextView === '3d') {
        stage2d.hidden = true;
        stage3d.hidden = false;
        if (!threePromise) {
          stage3d.innerHTML = '<div class="chart-empty"><span class="chart-loader"></span><span>Opening the 3D air process.</span></div>';
          threePromise = import('/chart-three.js').then(async module => {
            if (destroyed) return;
            stage3d.replaceChildren();
            three = await module.createThreeChart(stage3d, result);
            if (selected >= 0) three?.selectState?.(selected);
            if (destroyed) three?.dispose();
            else if (view === '3d') three?.resize?.();
          }).catch(error => {
            stage3d.innerHTML = '<div class="chart-3d-error">The 3D view could not start in this browser. The full 2D chart and all calculations remain available.</div>';
            console.error('3D chart unavailable:', error);
          });
        }
        await threePromise;
        if (!destroyed && view === '3d') three?.resize?.();
      } else {
        stage3d.hidden = true;
        stage2d.hidden = false;
      }
    }
    function setLayer(layer, visible) {
      stage2d.querySelectorAll(`[data-layer="${layer}"]`).forEach(node => { node.style.display = visible ? '' : 'none'; });
    }
    function setLogo(visible) {
      stage2d.querySelectorAll('[data-chart-logo]').forEach(node=>{node.style.display=visible?'':'none';});
    }
    function reset() {
      if (originalViewBox && svg) {svg.setAttribute('viewBox', originalViewBox);svg.style.cursor='';svg.style.touchAction='';}
      zoomLevel=1;zoomTools.querySelector('span').textContent='100%';
      zoomTools.querySelectorAll('button')[0].disabled=true;
      zoomTools.querySelectorAll('button')[1].disabled=false;
      zoomHint.textContent='Zoom in to pan the chart';
      three?.reset?.();
      hide();
      selectState(-1, true);
    }
    function destroy() { destroyed = true; three?.dispose?.(); container.replaceChildren(); }
    return {setView, setLayer, setLogo, reset, selectState, destroy, get selectedState() { return selected; }};
  };
})();
