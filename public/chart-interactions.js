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
    const zoomTools = document.createElement('div');
    zoomTools.className = 'chart-zoom-tools';
    zoomTools.setAttribute('aria-label','Chart zoom');
    zoomTools.innerHTML = '<button type="button" aria-label="Zoom out" title="Zoom out">−</button><span>100%</span><button type="button" aria-label="Zoom in" title="Zoom in">+</button>';
    root.append(zoomTools);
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
        format('Relative humidity', `${number(state.relative_humidity, 1)}%`) +
        format('Humidity ratio', `${number(state.humidity_ratio, 6)} ${units.system === 'IP' ? 'lb/lb' : 'kg/kg'}`) +
        format('Enthalpy', `${number(state.enthalpy)} ${units.system === 'IP' ? 'Btu/lb' : 'kJ/kg'}`);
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
    async function setView(nextView) {
      view = nextView;
      zoomTools.hidden = nextView==='3d';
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
    function reset() {
      if (originalViewBox && svg) {svg.setAttribute('viewBox', originalViewBox);svg.style.cursor='';svg.style.touchAction='';}
      zoomLevel=1;zoomTools.querySelector('span').textContent='100%';
      three?.reset?.();
      hide();
      selectState(-1, true);
    }
    function destroy() { destroyed = true; three?.dispose?.(); container.replaceChildren(); }
    return {setView, setLayer, reset, selectState, destroy, get selectedState() { return selected; }};
  };
})();
