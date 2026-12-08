/* Shared interactive presentation for server-calculated chart results. */
(() => {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number = (value, decimals = 2) => Number(value).toLocaleString('en-US', {maximumFractionDigits: decimals});
  let chartInstance = 0;
  window.initChart = function initChart(container, result, previousView = null) {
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
    const plot = svg?.querySelector('#chart-plot');
    if (plot) {
      const {left,top,width,height}=plot.dataset;
      const geometry=[left,top,width,height].map(Number);
      if(geometry.every(Number.isFinite) && geometry[2]>0 && geometry[3]>0) {
        // The workspace already supplies the title and state readout. Frame the
        // plot, reference key and axes, leaving report-only furniture in exports.
        svg.setAttribute('viewBox',`${geometry[0]-70} ${geometry[1]-52} ${geometry[2]+240} ${geometry[3]+122}`);
        // Clip report furniture as well as framing it. SVG letterboxing can
        // otherwise reveal content outside the viewBox on tall mobile screens.
        const clip=document.createElementNS('http://www.w3.org/2000/svg','clipPath');
        clip.id=`workspace-chart-crop-${++chartInstance}`;
        const rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
        ['x','y','width','height'].forEach((key,index)=>rect.setAttribute(key,[geometry[0]-70,geometry[1]-52,geometry[2]+240,geometry[3]+122][index]));
        clip.append(rect);svg.querySelector('defs')?.append(clip);
        svg.querySelector(':scope > g')?.setAttribute('clip-path',`url(#${clip.id})`);
      }
    }
    svg?.setAttribute('role','group');
    const originalViewBox = svg?.getAttribute('viewBox');
    const baseBox = originalViewBox?.split(/\s+/).map(Number);
    if(baseBox) stage2d.style.setProperty('--chart-aspect',`${baseBox[2]} / ${baseBox[3]}`);
    let zoomLevel = 1, panStart = null, dragged = false, lastPointerType = 'mouse';
    const viewControls = document.createElement('div');
    viewControls.className = 'chart-view-controls';
    viewControls.setAttribute('aria-label', '2D chart controls');
    const zoomLabel = document.createElement('span');
    zoomLabel.className = 'chart-control-label';
    zoomLabel.textContent = 'Zoom';
    const zoomTools = document.createElement('div');
    zoomTools.className = 'chart-zoom-tools';
    zoomTools.setAttribute('aria-label','Chart zoom');
    zoomTools.innerHTML = '<button type="button" aria-label="Zoom out" title="Zoom out (-)" disabled><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg></button><span aria-live="polite">100%</span><button type="button" aria-label="Zoom in" title="Zoom in (+)"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>';
    const fitButton = document.createElement('button');
    fitButton.type = 'button';
    fitButton.className = 'chart-control-button';
    fitButton.textContent = 'Fit View';
    fitButton.title = 'Fit the whole chart (0)';
    fitButton.addEventListener('click', reset);
    const zoomHint = document.createElement('span');
    zoomHint.className = 'chart-zoom-hint';
    zoomHint.textContent = 'Zoom in to pan the chart';
    viewControls.append(zoomLabel, zoomTools, fitButton);
    const panel = container.closest('.chart-workspace');
    const zoomSlot = panel?.querySelector('[data-chart-zoom]');
    (zoomSlot || root).prepend(viewControls);
    stage2d.tabIndex = 0;
    stage2d.setAttribute('role', 'region');
    stage2d.setAttribute('aria-label', 'Chart plot. Use plus and minus to zoom, arrow keys to pan, and 0 to fit.');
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
      zoomHint.textContent = next > 1 ? 'Drag to pan. Use Fit View to see the whole chart.' : 'Select a state to see its properties. Zoom in for a closer look.';
      svg.style.cursor = next>1 ? 'grab' : '';
      svg.style.touchAction = next>1 ? 'none' : '';
      tooltip.hidden = true;
    }
    zoomTools.querySelectorAll('button')[0].addEventListener('click',()=>zoom(1/1.25));
    zoomTools.querySelectorAll('button')[1].addEventListener('click',()=>zoom(1.25));
    svg?.addEventListener('pointerdown',event=>{
      if (event.isPrimary === false || panStart) return;
      lastPointerType = event.pointerType;
      dragged = false;
      if (event.pointerType === 'touch') hide();
      if (zoomLevel<=1 || (event.pointerType !== 'touch' && event.target.closest('[data-state-index]'))) return;
      if (event.button !== 0) return;
      panStart={pointerId:event.pointerId,x:event.clientX,y:event.clientY,box:svg.getAttribute('viewBox').split(/\s+/).map(Number)};
      svg.setPointerCapture(event.pointerId);svg.style.cursor='grabbing';
    });
    svg?.addEventListener('pointermove',event=>{
      if(!panStart || !baseBox || event.pointerId!==panStart.pointerId)return;
      if (Math.hypot(event.clientX-panStart.x,event.clientY-panStart.y)>4) dragged=true;
      if (!dragged) return;
      hide();
      const bounds=svg.getBoundingClientRect(),box=panStart.box;
      const scale=Math.max(box[2]/bounds.width,box[3]/bounds.height);
      const x=Math.max(baseBox[0],Math.min(baseBox[0]+baseBox[2]-box[2],box[0]-(event.clientX-panStart.x)*scale));
      const y=Math.max(baseBox[1],Math.min(baseBox[1]+baseBox[3]-box[3],box[1]-(event.clientY-panStart.y)*scale));
      svg.setAttribute('viewBox',`${x} ${y} ${box[2]} ${box[3]}`);
    });
    const stopPan=event=>{
      if (panStart && event.pointerId!==panStart.pointerId) return;
      panStart=null;
      if(svg)svg.style.cursor=zoomLevel>1?'grab':'';
    };
    svg?.addEventListener('pointerup',stopPan);svg?.addEventListener('pointercancel',stopPan);
    svg?.addEventListener('lostpointercapture',stopPan);
    stage2d.addEventListener('keydown',event=>{
      if (event.target!==stage2d || event.ctrlKey || event.metaKey || event.altKey || !svg || !baseBox) return;
      if (['+','=','-','0'].includes(event.key)) {
        event.preventDefault();
        if(event.key==='0')reset();else zoom(event.key==='-'?1/1.25:1.25);
      } else if(zoomLevel>1 && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) {
        event.preventDefault();
        const box=svg.getAttribute('viewBox').split(/\s+/).map(Number);
        const dx=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
        const dy=event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0;
        box[0]=Math.max(baseBox[0],Math.min(baseBox[0]+baseBox[2]-box[2],box[0]+dx*box[2]*.1));
        box[1]=Math.max(baseBox[1],Math.min(baseBox[1]+baseBox[3]-box[3],box[1]+dy*box[3]*.1));
        svg.setAttribute('viewBox',box.join(' '));hide();
      }
    });
    const inspector = document.createElement('section');
    inspector.className = 'chart-state-inspector';
    inspector.setAttribute('aria-label','Air state properties');
    const stateTabs = document.createElement('div');
    stateTabs.className = 'chart-state-tabs';
    stateTabs.setAttribute('role','group');
    stateTabs.setAttribute('aria-label','Select air state');
    const colors = ['#4a3aff','#0891b2','#8b5cf6','#d97706','#059669','#db2777','#2563eb','#dc2626','#7c3aed','#0d9488','#64748b','#c026d3'];
    result.states.forEach((state,index)=>{
      const button=document.createElement('button');
      button.type='button';button.className='chart-state-chip';
      const color=stage2d.querySelector(`[data-state-index="${index}"] [data-state-marker]`)?.getAttribute('fill') || colors[index%colors.length];
      button.innerHTML=`<span class="legend-dot" style="background:${escape(color)}"></span>${escape(state.label)}`;
      button.setAttribute('aria-pressed','false');
      button.addEventListener('click',()=>{hide();selectState(index,true);});
      stateTabs.append(button);
    });
    const stateValues=document.createElement('dl');
    stateValues.className='chart-state-values';
    stateValues.setAttribute('aria-live','polite');
    inspector.append(stateTabs,stateValues);
    root.append(inspector);
    function updateInspector(index) {
      const state=result.states[index];
      stateTabs.querySelectorAll('button').forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
      if(!state){stateValues.replaceChildren();return;}
      const units=result.units || {}, ip=units.system==='IP';
      const values=[['Dry bulb',state.dry_bulb,units.temperature,1],['Wet bulb',state.wet_bulb,units.temperature,1],['Relative humidity',state.relative_humidity,'%',1],['Dew point',state.dew_point,units.temperature,1],['Humidity ratio',state.humidity_ratio*(ip?7000:1000),ip?'gr/lb':'g/kg',2],['Enthalpy',state.enthalpy,ip?'Btu/lb':'kJ/kg',2]];
      stateValues.innerHTML=values.map(([label,value,unit,digits])=>`<div><dt>${escape(label)}</dt><dd>${number(value,digits)} <span>${escape(unit)}</span></dd></div>`).join('');
    }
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
      tooltip.style.top = `${Math.max(4, Math.min(top,bounds.height-tooltip.offsetHeight-4))}px`;
    }
    function show(index, event, target) {
      tooltip.innerHTML = tooltipContent(index);
      tooltip.hidden = false;
      positionTip(event, target);
    }
    function hide() { tooltip.hidden = true; }
    function selectState(index, dispatch = false) {
      if (!Number.isInteger(index) || index < -1 || index >= result.states.length) return;
      selected = index;
      updateInspector(index);
      if (view === '3d') three?.selectState?.(index);
      stage2d.querySelectorAll('[data-state-index]').forEach(node => {
        const active=Number(node.dataset.stateIndex)===index;
        node.classList.toggle('is-selected',active);
        node.setAttribute('aria-pressed',String(active));
      });
      if (dispatch) container.dispatchEvent(new CustomEvent('chart-state-select', {bubbles:true, detail:{index}}));
    }
    // A finger can select within a 44px target even when the SVG is scaled down.
    // Resolve the closest marker so adjacent hit areas do not mask each other.
    stage2d.addEventListener('click', event => {
      const touch = event.pointerType === 'touch' || (!event.pointerType && event.detail > 0 && lastPointerType === 'touch');
      if (!touch) return;
      hide();
      if (dragged) { event.stopPropagation(); return; }
      const plotBounds = svg?.getBoundingClientRect();
      if (!plotBounds) return;
      let nearest = null, distance = Infinity;
      stage2d.querySelectorAll('[data-state-index]').forEach(node => {
        const marker = node.querySelector('[data-state-marker], circle');
        if (!marker || !marker.getClientRects().length) return;
        const bounds = marker.getBoundingClientRect();
        const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2;
        if (x < plotBounds.left || x > plotBounds.right || y < plotBounds.top || y > plotBounds.bottom) return;
        const delta = Math.hypot(event.clientX - x, event.clientY - y);
        if (delta <= Math.max(22, bounds.width / 2) && delta < distance) {
          nearest = Number(node.dataset.stateIndex);
          distance = delta;
        }
      });
      if (nearest !== null) {
        event.stopPropagation();
        selectState(nearest, true);
      }
    }, true);
    stage2d.querySelectorAll('[data-state-index]').forEach(node => {
      const index = Number(node.dataset.stateIndex);
      node.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') show(index, event, node); });
      node.addEventListener('pointermove', event => { if (event.pointerType !== 'touch') positionTip(event, node); });
      node.addEventListener('pointerleave', hide);
      node.addEventListener('focus', () => { if (node.matches(':focus-visible')) show(index, null, node); });
      node.addEventListener('blur', hide);
      node.addEventListener('click', event => { selectState(index, true); show(index, event, node); });
      node.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectState(index, true); show(index, null, node); }
        if (event.key === 'Escape') { hide(); node.blur(); }
      });
    });
    const help = document.createElement('details');
    help.className = 'chart-help';
    help.innerHTML = '<summary>Read the Chart</summary><p>While this guide is open, tap or hover a line or axis for context. Select a parameter for its meaning, units, and equation. Use the zoom controls for a closer look, then drag to pan. On a keyboard, use + / - to zoom, arrow keys to pan, and 0 to fit the focused chart.</p><div class="chart-help-buttons"></div><div class="chart-help-panel" hidden aria-live="polite"></div>';
    root.append(help);
    help.addEventListener('toggle',()=>{root.classList.toggle('chart-reading-mode',help.open);hide();});
    zoomHint.textContent='Select a state to see its properties. Zoom in for a closer look.';
    zoomHint.classList.add('chart-interaction-hint');
    root.append(zoomHint);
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
        button.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') showParameter(key, null, event, button); });
        button.addEventListener('pointerleave', hide);
        button.addEventListener('focus', () => { if (button.matches(':focus-visible')) showParameter(key, null, null, button); });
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
      target.addEventListener('pointerenter', event => {if(event.pointerType !== 'touch' && help.open && !panStart)showParameter(key, node.dataset.value, event, target);});
      target.addEventListener('pointermove', event => {if(event.pointerType !== 'touch' && help.open && !panStart)positionTip(event, target);});
      target.addEventListener('pointerleave', hide);
      target.addEventListener('click', () => { if(help.open && !dragged){selectHelp(key);hide();} });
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
      zoomHint.textContent='Select a state to see its properties. Zoom in for a closer look.';
      panStart=null;dragged=false;
      three?.reset?.();
      hide();
    }
    if(previousView?.zoomLevel>1 && baseBox && svg) {
      zoom(previousView.zoomLevel);
      const box=svg.getAttribute('viewBox').split(/\s+/).map(Number);
      box[0]=baseBox[0]+Math.max(0,Math.min(1,previousView.x || 0))*(baseBox[2]-box[2]);
      box[1]=baseBox[1]+Math.max(0,Math.min(1,previousView.y || 0))*(baseBox[3]-box[3]);
      svg.setAttribute('viewBox',box.join(' '));
    }
    help.open=Boolean(previousView?.reading);
    selectState(Math.max(0,Math.min(result.states.length-1,previousView?.selected || 0)));
    function getViewState() {
      const box=svg?.getAttribute('viewBox').split(/\s+/).map(Number);
      return {zoomLevel,selected,reading:help.open,x:zoomLevel>1?(box[0]-baseBox[0])/(baseBox[2]-box[2]):0,y:zoomLevel>1?(box[1]-baseBox[1])/(baseBox[3]-box[3]):0};
    }
    function destroy() { destroyed = true; three?.dispose?.(); viewControls.remove(); document.removeEventListener('psychro-education-ready',buildHelp); container.replaceChildren(); }
    return {setView, setLayer, setLogo, reset, selectState, destroy, getViewState, get selectedState() { return selected; }};
  };
})();
