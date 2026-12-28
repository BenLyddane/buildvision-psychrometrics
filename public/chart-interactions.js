/* Shared interactive presentation for server-calculated chart results. */
(() => {
  // Chart paths are polylines from the server. Use their actual segments, not
  // overlapping SVG hit strokes, to resolve the closest visible reference.
  function parsePolyline(path) {
    const tokens = String(path || '').match(/[MLHVZmlhvz]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi) || [];
    const points = [];
    let command = '', x = 0, y = 0, start = null, i = 0;
    while (i < tokens.length) {
      if (/^[a-z]$/i.test(tokens[i])) command = tokens[i++];
      const relative = command === command.toLowerCase(), kind = command.toUpperCase();
      if (kind === 'Z') { if (start) points.push([...start]); command = ''; continue; }
      const count = kind === 'H' || kind === 'V' ? 1 : kind === 'M' || kind === 'L' ? 2 : 0;
      if (!count || i + count > tokens.length || tokens.slice(i, i + count).some(value => !Number.isFinite(Number(value)))) break;
      const a = Number(tokens[i++]), b = count === 2 ? Number(tokens[i++]) : 0;
      if (kind === 'H') x = relative ? x + a : a;
      else if (kind === 'V') y = relative ? y + a : a;
      else { x = relative ? x + a : a; y = relative ? y + b : b; }
      if (kind === 'M') {
        if (points.length) points.push(null); // Never bridge separate subpaths.
        start = [x, y]; command = relative ? 'l' : 'L';
      }
      points.push([x, y]);
    }
    return points;
  }
  // Clip the actual SVG polyline before measuring hover distance. The optional
  // envelope is the monotonic-x saturation edge, without its closing bottom edge.
  function clipPolyline(points, {left, top, width, height}, envelopePoints = null) {
    const right = left + width, bottom = top + height, epsilon = 1e-9;
    const output = [];
    let connected = false;
    const equal = (a, b) => Math.abs(a[0] - b[0]) <= epsilon && Math.abs(a[1] - b[1]) <= epsilon;
    const append = (a, b) => {
      if (connected && output.length && equal(output[output.length - 1], a)) output.push(b);
      else {
        if (output.length) output.push(null);
        output.push(a, b);
      }
      connected = true;
    };
    const envelope = envelopePoints?.length >= 2 ? envelopePoints : null;
    const edgeAt = x => {
      let low = 0, high = envelope.length - 1;
      while (low + 1 < high) {
        const middle = (low + high) >> 1;
        if (envelope[middle][0] <= x) low = middle;
        else high = middle;
      }
      return Math.min(low, envelope.length - 2);
    };
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (!a || !b) { connected = false; continue; }
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const at = t => [a[0] + dx * t, a[1] + dy * t];
      let enter = 0, leave = 1;
      // Liang-Barsky rectangle clipping retains the precise boundary endpoint.
      for (const [p, q] of [[-dx, a[0] - left], [dx, right - a[0]], [-dy, a[1] - top], [dy, bottom - a[1]]]) {
        if (p === 0) {
          if (q < 0) { enter = 1; leave = 0; break; }
        } else if (p < 0) enter = Math.max(enter, q / p);
        else leave = Math.min(leave, q / p);
      }
      if (enter > leave) { connected = false; continue; }
      if (!envelope) { append(at(enter), at(leave)); continue; }
      const intervals = [];
      // On each saturation edge the signed vertical separation is linear.
      // Split at its zero to keep only the portion inside the air envelope.
      const keepAbove = (from, to, edge) => {
        const [ex, ey] = envelope[edge], [fx, fy] = envelope[edge + 1];
        if (fx <= ex || from > to) return;
        const slope = (fy - ey) / (fx - ex);
        const separation = t => a[1] + dy * t - ey - slope * (a[0] + dx * t - ex);
        const start = separation(from), end = separation(to);
        if (start < -epsilon && end < -epsilon) return;
        if (start < 0 && end >= 0) from += (to - from) * -start / (end - start);
        else if (start >= 0 && end < 0) to = from + (to - from) * start / (start - end);
        intervals.push([from, to]);
      };
      if (dx === 0) {
        if (a[0] >= envelope[0][0] && a[0] <= envelope[envelope.length - 1][0]) keepAbove(enter, leave, edgeAt(a[0]));
      } else {
        const minX = Math.max(envelope[0][0], Math.min(at(enter)[0], at(leave)[0]));
        const maxX = Math.min(envelope[envelope.length - 1][0], Math.max(at(enter)[0], at(leave)[0]));
        if (minX <= maxX) {
          for (let edge = edgeAt(minX); edge < envelope.length - 1 && envelope[edge][0] <= maxX; edge++) {
            const first = (envelope[edge][0] - a[0]) / dx;
            const second = (envelope[edge + 1][0] - a[0]) / dx;
            keepAbove(Math.max(enter, Math.min(first, second)), Math.min(leave, Math.max(first, second)), edge);
          }
        }
        intervals.sort((one, two) => one[0] - two[0]);
      }
      if (!intervals.length) connected = false;
      for (const [from, to] of intervals) append(at(from), at(to));
    }
    return output;
  }
  function nearestOnPolyline(points, point, maxDistance = Infinity) {
    let nearest = null, best = maxDistance * maxDistance;
    for (let i = 1; i < points.length; i++) {
      if (!points[i - 1] || !points[i]) continue;
      const [ax, ay] = points[i - 1], [bx, by] = points[i];
      const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
      const along = length ? Math.max(0, Math.min(1, ((point.x - ax) * dx + (point.y - ay) * dy) / length)) : 0;
      const x = ax + along * dx, y = ay + along * dy;
      const distance = (point.x - x) ** 2 + (point.y - y) ** 2;
      if (distance <= best) { best = distance; nearest = {x, y, distance: Math.sqrt(distance)}; }
    }
    return nearest;
  }
  function nearestCurve(curves, point, tolerance, previous = null, isVisiblePoint = () => true) {
    let nearest = null;
    for (const curve of curves) {
      if (curve.visible === false) continue;
      const projected = nearestOnPolyline(curve.points, point, tolerance);
      if (!projected || !isVisiblePoint(projected, curve)) continue;
      if (!nearest || projected.distance < nearest.point.distance - 1e-7 ||
          (Math.abs(projected.distance - nearest.point.distance) <= 1e-7 && curve === previous)) nearest = {curve, point: projected};
    }
    return nearest;
  }
  function chartZoomSlot(container) {
    return ['chart-view','shared-chart'].includes(container.id) ? container.closest('.chart-workspace')?.querySelector('[data-chart-zoom]') : null;
  }
  function scopeChartSvg(markup,prefix) {
    const ids=new Map();
    let scoped=String(markup||'').replace(/(\s)id=(["'])([^"']+)\2/g,(_,space,quote,id)=>{
      const next=prefix+id;ids.set(id,next);return `${space}id=${quote}${next}${quote}`;
    });
    scoped=scoped.replace(/url\(\s*(["']?)#([^)'"\s]+)\1\s*\)/g,(value,quote,id)=>ids.has(id)?`url(${quote}#${ids.get(id)}${quote})`:value);
    scoped=scoped.replace(/\b((?:xlink:)?href)=(["'])#([^"']+)\2/g,(value,attribute,quote,id)=>ids.has(id)?`${attribute}=${quote}#${ids.get(id)}${quote}`:value);
    return scoped.replace(/\b(aria-labelledby|aria-describedby)=(["'])([^"']*)\2/g,(_,attribute,quote,references)=>`${attribute}=${quote}${references.split(/\s+/).map(id=>ids.get(id)||id).join(' ')}${quote}`);
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {parsePolyline, clipPolyline, nearestOnPolyline, nearestCurve, chartZoomSlot, scopeChartSvg};
  if (typeof window === 'undefined') return;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number = (value, decimals = 2) => Number(value).toLocaleString('en-US',
    Math.abs(value) < 1 ? {maximumSignificantDigits: 4} : {maximumFractionDigits: decimals});
  let chartInstance = 0;
  window.initChart = function initChart(container, result, previousView = null) {
    if (!container || !result) throw new Error('A container and calculation result are required.');
    const displayStates = result.chart_states || result.states;
    container.replaceChildren();
    const root = document.createElement('div');
    root.className = 'chart-interactive';
    const stage2d = document.createElement('div');
    stage2d.className = 'chart-stage';
    const chartPrefix=`chart-${++chartInstance}-`;
    stage2d.innerHTML = scopeChartSvg(result.chart_svg,chartPrefix);
    const stage3d = document.createElement('div');
    stage3d.hidden = true;
    const tooltip = document.createElement('div');
    tooltip.className = 'chart-tooltip';
    tooltip.hidden = true;
    tooltip.setAttribute('role', 'tooltip');
    tooltip.id = `chart-tooltip-${++chartInstance}`;
    root.append(stage2d, stage3d, tooltip);
    container.append(root);
    let three = null, threePromise = null, view = '2d', destroyed = false;
    let selected = -1;
    let activeReference = null, highlighted = [];
    const svg = stage2d.querySelector('svg');
    const plot = svg?.querySelector(`#${chartPrefix}chart-plot`);
    if (plot) {
      const {left,top,width,height}=plot.dataset;
      const geometry=[left,top,width,height].map(Number);
      if(geometry.every(Number.isFinite) && geometry[2]>0 && geometry[3]>0) {
        // The workspace already supplies the title and state readout. Frame the
        // plot, reference key and axes, leaving report-only furniture in exports.
        svg.setAttribute('viewBox',`${geometry[0]-70} ${geometry[1]-52} ${geometry[2]+260} ${geometry[3]+122}`);
        // Clip report furniture as well as framing it. SVG letterboxing can
        // otherwise reveal content outside the viewBox on tall mobile screens.
        const clip=document.createElementNS('http://www.w3.org/2000/svg','clipPath');
        clip.id=`workspace-chart-crop-${++chartInstance}`;
        const rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
        ['x','y','width','height'].forEach((key,index)=>rect.setAttribute(key,[geometry[0]-70,geometry[1]-52,geometry[2]+260,geometry[3]+122][index]));
        clip.append(rect);svg.querySelector('defs')?.append(clip);
        svg.querySelector(':scope > g')?.setAttribute('clip-path',`url(#${clip.id})`);
      }
    }
    svg?.setAttribute('role','group');
    svg?.setAttribute('preserveAspectRatio','xMidYMid meet');
    const originalViewBox = svg?.getAttribute('viewBox');
    const baseBox = originalViewBox?.split(/\s+/).map(Number);
    if(baseBox) stage2d.style.setProperty('--chart-aspect',`${baseBox[2]} / ${baseBox[3]}`);
    let zoomLevel = 1, panStart = null, dragged = false, lastPointerType = 'mouse', pointerDownTarget = null;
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
    const zoomSlot = chartZoomSlot(container);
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
      zoomHint.textContent = next > 1 ? 'Drag to pan. Hover axes and lines to explore.' : 'Hover axes and lines to explore. Select a state to see its properties.';
      svg.style.cursor = next>1 ? 'grab' : '';
      svg.style.touchAction = next>1 ? 'none' : '';
      hide();
    }
    zoomTools.querySelectorAll('button')[0].addEventListener('click',()=>zoom(1/1.25));
    zoomTools.querySelectorAll('button')[1].addEventListener('click',()=>zoom(1.25));
    svg?.addEventListener('pointerdown',event=>{
      if (event.isPrimary === false || panStart) return;
      lastPointerType = event.pointerType;
      pointerDownTarget = event.target;
      dragged = false;
      if (event.pointerType === 'touch') hide();
      if (zoomLevel<=1 || (event.pointerType !== 'touch' && event.target.closest('[data-state-index], text[data-parameter], [data-family-key]'))) return;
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
    displayStates.forEach((state,index)=>{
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
      const state=displayStates[index];
      inspector.dataset.chartStateIndex=String(index);
      stateTabs.querySelectorAll('button').forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
      if(!state){stateValues.replaceChildren();return;}
      const units=result.units || {}, ip=units.system==='IP';
      const values=[['dry_bulb','Dry bulb',state.dry_bulb,units.temperature,1],['wet_bulb','Wet bulb',state.wet_bulb,units.temperature,1],['relative_humidity','Relative humidity',state.relative_humidity,'%',1],['dew_point','Dew point',state.dew_point,units.temperature,1],['humidity_ratio','Humidity ratio',state.humidity_ratio*(ip?7000:1000),ip?'gr/lb':'g/kg',2],['enthalpy','Enthalpy',state.enthalpy,ip?'Btu/lb':'kJ/kg',2]];
      stateValues.innerHTML=values.map(([key,label,value,unit,digits])=>`<div><dt data-property-info="${key}">${escape(label)}</dt><dd data-copy-value="${value}" data-copy-unit="${escape(unit)}">${number(value,digits)} <span>${escape(unit)}</span></dd></div>`).join('');
    }
    const format = (label, value) => `<div class="tooltip-row"><span>${escape(label)}</span><span>${escape(value)}</span></div>`;
    function tooltipContent(index) {
      const state = displayStates[index], units = result.units || {};
      if (!state) return '';
      return `<strong>${escape(state.label)}</strong>` +
        format('Dry bulb', `${number(state.dry_bulb)} ${units.temperature || '°C'}`) +
        format('Wet bulb', `${number(state.wet_bulb)} ${units.temperature || '°C'}`) +
        format('Dew point', `${number(state.dew_point)} ${units.temperature || '°C'}`) +
        format('Relative humidity', `${number(state.relative_humidity, 1)}%`) +
        format('Humidity ratio', `${number(state.humidity_ratio * (units.system === 'IP' ? 7000 : 1000), 2)} ${units.system === 'IP' ? 'grains/lb' : 'g/kg'} dry air`) +
        format('Enthalpy', `${number(state.enthalpy)} ${units.system === 'IP' ? 'Btu/lb' : 'kJ/kg'}`) +
        format('Specific volume', `${number(state.specific_volume)} ${units.system === 'IP' ? 'ft³/lb' : 'm³/kg'}`) +
        format('Moist-air density', `${number(state.density)} ${units.system === 'IP' ? 'lb/ft³' : 'kg/m³'}`) +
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
      clearHighlight();
      tooltip.innerHTML = tooltipContent(index);
      tooltip.hidden = false;
      positionTip(event, target);
    }
    function clearHighlight() {
      highlighted.forEach(node => { node.classList.remove('is-chart-highlighted'); node.removeAttribute('aria-describedby'); });
      highlighted = [];
      activeReference = null;
      root.classList.remove('chart-family-hover');
      stage2d.querySelectorAll('.chart-reference-guide').forEach(node => node.remove());
    }
    function hide() { tooltip.hidden = true; clearHighlight(); }
    function selectState(index, dispatch = false) {
      if (!Number.isInteger(index) || index < -1 || index >= displayStates.length) return;
      selected = index;
      updateInspector(index);
      if (view === '3d') three?.selectState?.(index);
      stage2d.querySelectorAll('[data-state-index]').forEach(node => {
        const active=Number(node.dataset.stateIndex)===index;
        node.classList.toggle('is-selected',active);
        node.setAttribute('aria-pressed',String(active));
      });
      container.dispatchEvent(new CustomEvent('chart-inspector-change', {bubbles:true, detail:{index}}));
      if (dispatch && index < result.states.length) container.dispatchEvent(new CustomEvent('chart-state-select', {bubbles:true, detail:{index}}));
    }
    stage3d.addEventListener('chart-display-state-select', event => {
      event.stopPropagation();
      selectState(event.detail.index, true);
    });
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
      node.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch' && !panStart) show(index, event, node); });
      node.addEventListener('pointermove', event => { if (event.pointerType !== 'touch') positionTip(event, node); });
      node.addEventListener('pointerleave', hide);
      node.addEventListener('focus', () => { if (node.matches(':focus-visible')) show(index, null, node); });
      node.addEventListener('blur', hide);
      node.addEventListener('click', event => { if (!dragged) { selectState(index, true); if (event.pointerType !== 'touch') show(index, event, node); } });
      node.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectState(index, true); show(index, null, node); }
        if (event.key === 'Escape') { hide(); node.blur(); }
      });
    });
    const help = document.createElement('details');
    help.className = 'chart-help';
    help.innerHTML = '<summary>Read the Chart</summary><p>Hover an axis, tick, or line to highlight its reference and read its value. Tap a reference for the same details. Select a parameter below for its meaning and equation. Use + / - to zoom, arrow keys to pan, and 0 to fit the focused chart.</p><div class="chart-help-buttons"></div><div class="chart-help-panel" hidden aria-live="polite"></div>';
    root.append(help);
    help.addEventListener('toggle',()=>{root.classList.toggle('chart-reading-mode',help.open);hide();});
    zoomHint.textContent='Hover axes and lines to explore. Select a state to see its properties.';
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
    const referenceTitles = {dry_bulb:'Dry-bulb temperature',humidity_ratio:'Humidity ratio',relative_humidity:'Relative humidity',saturation:'Saturation boundary',enthalpy:'Enthalpy',wet_bulb:'Wet-bulb temperature',specific_volume:'Specific volume',density:'Moist-air density',dew_point:'Dew-point temperature',process:'Process path'};
    const referenceReadings = {
      dry_bulb:'Read temperature along the bottom axis. Each vertical line holds dry-bulb temperature constant; moving right means warmer air.',
      humidity_ratio:'Read moisture content on the right axis. Each horizontal line holds humidity ratio constant; moving up means more water vapor per mass of dry air.',
      relative_humidity:'Every point on this curve has the same relative humidity. Follow the highlighted curve to compare temperature and moisture content.',
      saturation:'This is the 100% relative-humidity boundary. Dry bulb, wet bulb, and dew point coincide here.',
      enthalpy:'This sloping line holds energy per mass of dry air constant. Its value is labelled along the upper edge. Wet-bulb lines are separate references.',
      wet_bulb:'This dotted line holds thermodynamic wet-bulb temperature constant. Follow it to saturation, where wet bulb equals dry bulb.',
      specific_volume:'This dashed line holds volume per mass of dry air constant at the chart pressure.',
      density:'This dashed line holds moist-air mass per volume constant at the chart pressure.',
      dew_point:'Follow horizontally to the saturation boundary. The temperature there is the dew point at this moisture content.',
      process:'Follow the arrow from the entering state to the leaving state. Right or left changes temperature; up or down changes moisture content.'
    };
    const familyParameters = {drybulb:'dry_bulb',humidity:'humidity_ratio',rh:'relative_humidity',wetbulb:'wet_bulb',volume:'specific_volume',dewpoint:'dew_point',enthalpy:'enthalpy',density:'density'};
    // Older shared SVGs still have family/value metadata on reference paths.
    stage2d.querySelectorAll('text[data-scale]').forEach(node => {
      const line = stage2d.querySelector(`path[data-family="${node.dataset.scale}"][data-value-si="${node.dataset.valueSi}"]`);
      if (line && !node.dataset.parameter) { node.dataset.parameter = line.dataset.parameter; node.dataset.value = line.dataset.value; }
    });
    const geometry = plot ? Object.fromEntries(Object.entries(plot.dataset).map(([key,value]) => [key,Number(value)])) : null;
    const envelope = svg?.querySelector(`#${chartPrefix}air-envelope path`);
    const saturationEdge = envelope ? parsePolyline(envelope.getAttribute('d')).slice(1,-2) : null;
    const curves = Array.from(stage2d.querySelectorAll('path[data-family], path[data-parameter="process"]'), node => {
      const points = parsePolyline(node.getAttribute('d'));
      const airClipped = Boolean(node.closest(`[clip-path="url(#${chartPrefix}air-envelope)"]`));
      return {node, points:geometry ? clipPolyline(points,geometry,airClipped ? saturationEdge : null) : points, visible:true};
    });
    function matchingReferences(node) {
      const family = node.dataset.family || node.dataset.scale || node.dataset.axis || node.dataset.familyKey;
      if (!family) return [node];
      const value = node.dataset.valueSi;
      return [node,...stage2d.querySelectorAll('[data-family], [data-scale], [data-axis], [data-family-key]')].filter(candidate => {
        const sameFamily = (candidate.dataset.family || candidate.dataset.scale || candidate.dataset.axis || candidate.dataset.familyKey) === family;
        return sameFamily && (value === undefined || candidate.dataset.valueSi === value);
      });
    }
    function dewPointGuide(node) {
      if (!geometry || node.dataset.humidityRatioSi === undefined) return;
      const y = geometry.top + geometry.height * (1 - Number(node.dataset.humidityRatioSi) / geometry.humidityRatioMax);
      const group = document.createElementNS('http://www.w3.org/2000/svg','g');
      group.classList.add('chart-reference-guide');
      group.setAttribute('clip-path',`url(#${chartPrefix}plot-clip)`);
      group.innerHTML = `<g clip-path="url(#${chartPrefix}air-envelope)"><path class="is-chart-highlighted" d="M${geometry.left},${y} H${geometry.left + geometry.width}" fill="none"/></g>`;
      plot.append(group);
    }
    function showReference(node, event) {
      if (!node) { hide(); return; }
      if (activeReference !== node) {
        clearHighlight();
        activeReference = node;
        highlighted = [...new Set(matchingReferences(node))];
        highlighted.forEach(target => target.classList.add('is-chart-highlighted'));
        node.setAttribute('aria-describedby',tooltip.id);
        root.classList.toggle('chart-family-hover',node.dataset.valueSi === undefined && Boolean(node.dataset.axis || node.dataset.familyKey));
        dewPointGuide(node);
        const key = node.dataset.parameter || familyParameters[node.dataset.axis || node.dataset.familyKey];
        const value = node.dataset.value;
        const title = referenceTitles[key] || getDefinition(key)?.title || 'Chart reference';
        const reading = node.dataset.familyKey
          ? `Each highlighted line represents a different ${title.toLowerCase()} value. Follow one line to hold that property constant.`
          : referenceReadings[key] || getDefinition(key)?.reading || '';
        const kind = node.dataset.axis ? 'Axis reference' : node.dataset.familyKey ? 'Reference family' : key === 'process' ? 'Air-state connection' : 'Constant-property reference';
        const pathNote = key === 'process' && node.dataset.illustrative === 'true' ? ' This connection illustrates the endpoints; intermediate conditions are not a solved equipment model.' : '';
        tooltip.innerHTML = `<span class="tooltip-unit">${escape(kind)}</span><strong>${escape(title)}${value ? ` · ${escape(value)}` : ''}</strong><p class="tooltip-reading">${escape(reading + pathNote)}</p>`;
      }
      tooltip.hidden = false;
      positionTip(event,node);
    }
    const explicitTarget = target => target.closest('text[data-parameter], [data-scale], [data-axis], [data-family-key]');
    function resolveReference(event, target = event.target) {
      const direct = explicitTarget(target);
      if (direct) return direct;
      const matrix = svg?.getScreenCTM();
      if (!matrix) return null;
      const point = new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
      // Uniform viewBox scaling preserves proportions. Convert a fixed screen
      // radius to chart coordinates so zoom and letterboxing do not change hits.
      const tolerance = 7 / Math.hypot(matrix.a,matrix.b);
      curves.forEach(curve => { curve.visible = curve.node.getClientRects().length > 0; });
      return nearestCurve(curves,point,tolerance,curves.find(curve => curve.node === activeReference))?.curve.node || null;
    }
    stage2d.addEventListener('pointermove',event => {
      if (event.pointerType === 'touch' || panStart || !svg) return;
      if (event.target.closest('[data-state-index]')) return;
      showReference(resolveReference(event),event);
    });
    stage2d.addEventListener('pointerleave',hide);
    stage2d.addEventListener('pointercancel',hide);
    stage2d.addEventListener('click',event => {
      if (dragged || event.target.closest('[data-state-index]')) return;
      const target = event.pointerType === 'touch' && pointerDownTarget ? pointerDownTarget : event.target;
      const node = resolveReference(event,target);
      pointerDownTarget = null;
      showReference(node,event);
      if (node && help.open) selectHelp(node.dataset.parameter);
    });
    stage2d.querySelectorAll('text[data-parameter], [data-family-key]').forEach(node => {
      node.setAttribute('tabindex','0');
      node.setAttribute('aria-label',`${referenceTitles[node.dataset.parameter] || 'Chart reference'}${node.dataset.value ? `: ${node.dataset.value}` : ''}`);
      node.addEventListener('focus',() => { if (node.matches(':focus-visible')) showReference(node); });
      node.addEventListener('blur',hide);
      node.addEventListener('keydown',event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); showReference(node); if (help.open) selectHelp(node.dataset.parameter); }
      });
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
          threePromise = import('/chart-three.js?v=20261207-process-review3').then(async module => {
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
      hide();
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
      zoomHint.textContent='Hover axes and lines to explore. Select a state to see its properties.';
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
    selectState(Math.max(0,Math.min(displayStates.length-1,previousView?.selected || 0)));
    function getViewState() {
      const box=svg?.getAttribute('viewBox').split(/\s+/).map(Number);
      return {zoomLevel,selected,reading:help.open,x:zoomLevel>1?(box[0]-baseBox[0])/(baseBox[2]-box[2]):0,y:zoomLevel>1?(box[1]-baseBox[1])/(baseBox[3]-box[3]):0};
    }
    function destroy() { destroyed = true; three?.dispose?.(); viewControls.remove(); document.removeEventListener('psychro-education-ready',buildHelp); container.replaceChildren(); }
    return {setView, setLayer, setLogo, reset, selectState, destroy, getViewState, get selectedState() { return selected; }};
  };
})();
