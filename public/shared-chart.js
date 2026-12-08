/* Shared chart pages use the same deterministic result and interactions as the workspace. */
(async () => {
  const container = document.getElementById('shared-chart');
  const panel = container.closest('.chart-workspace');
  const exportStatus = document.getElementById('shared-export-status');
  const exportMenu = panel.querySelector('.export-menu');
  const path = location.pathname;
  let controller, result, exportRevision = 0;
  window.initChartWorkspace(panel);
  try {
    const response = await fetch(`${path}.json`);
    if (!response.ok) throw new Error('This chart could not be loaded. Please generate a new chart in the workspace.');
    result = await response.json();
    document.getElementById('shared-title').textContent = result.title;
    document.title = `${result.title} | BuildVision Psychrometrics`;
    document.getElementById('shared-pressure').textContent = `${result.pressure.toFixed(2)} ${result.units.pressure} · ${result.units.system} units`;
    controller = window.initChart(container, result);
    if (result.process_diagrams?.length) {
      const diagrams = document.createElement('section');
      diagrams.setAttribute('aria-label', 'Process diagrams and equations');
      panel.before(diagrams);
      window.PsychroProcessVisuals?.render(diagrams, result.process_diagrams, {result});
    }
    const defaults=['grid','rh','enthalpy','wetbulb','volume'];
    const layerInputs = [...panel.querySelectorAll('input[data-layer]')];
    const updateLayerCount = () => {
      panel.querySelector('.chart-layer-count').textContent = String(layerInputs.filter(input=>input.checked).length);
    };
    layerInputs.forEach(input=>{
      input.checked=(result.chart_options?.layers || defaults).includes(input.dataset.layer);
      controller.setLayer(input.dataset.layer,input.checked);
      input.addEventListener('change',()=>{exportRevision++;controller.setLayer(input.dataset.layer,input.checked);updateLayerCount();});
    });
    updateLayerCount();
    panel.querySelectorAll('[data-layer-preset]').forEach(button=>button.addEventListener('click',()=>{
      layerInputs.forEach(input=>{
        input.checked=button.dataset.layerPreset==='all'||['rh','wetbulb'].includes(input.dataset.layer);
        input.dispatchEvent(new Event('change',{bubbles:true}));
      });
    }));
    const logo=document.getElementById('shared-logo');
    logo.checked=result.chart_options?.show_logo!==false;
    controller.setLogo(logo.checked);
    logo.addEventListener('change',()=>{exportRevision++;controller.setLogo(logo.checked);});
    const gridLayers=(result.chart_options?.layers || defaults).includes('grid')?['grid']:[];
    const selectedOptions=()=>({layers:[...gridLayers,...layerInputs.filter(input=>input.checked).map(input=>input.dataset.layer)],show_logo:logo.checked});
    async function selectedResult() {
      const options=selectedOptions(), revision=exportRevision;
      if(JSON.stringify(result.chart_options)===JSON.stringify(options))return result;
      const endpoint=result.inputs.initial?'/api/simulate':result.inputs.stream_a?'/api/mix':'/api/calculate';
      const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...result.inputs,chart_options:options})});
      if(!response.ok)throw new Error('Unable to prepare the export.');
      const selected=await response.json();
      if(revision!==exportRevision || JSON.stringify(options)!==JSON.stringify(selectedOptions()))throw new Error('Chart options changed while preparing the export. Export again with the current options.');
      result=selected;return result;
    }
    for(const type of ['png','svg','pdf','pptx','json']) {
      const link=document.getElementById(`export-${type}`);
      link.href=`${path}.${type}${type==='png'?'?scale=3':''}`;
      link.addEventListener('click',async event=>{
        event.preventDefault();exportStatus.textContent='';
        const target=window.open('about:blank','_blank');
        if(!target){exportStatus.textContent='Allow pop-ups to open this export, then try again.';return;}
        target.opener=null;
        try{const selected=await selectedResult();const base=selected.chart_url.replace(/\.svg$/,'');target.location.replace(`${base}.${type}${type==='png'?'?scale=3':''}`);exportMenu.open=false;}
        catch(error){target.close();exportStatus.textContent=error.message;}
      });
    }
    document.getElementById('copy-chart').addEventListener('click',async event=>{
      const button=event.currentTarget;
      exportStatus.textContent='';button.disabled=true;
      try{const selected=await selectedResult();await navigator.clipboard.writeText(selected.interactive_chart_url);exportStatus.textContent='Interactive chart link copied.';exportMenu.open=false;}
      catch(error){exportStatus.textContent=error.message || 'Unable to copy the link. Check clipboard permissions and try again.';}
      finally{button.disabled=false;}
    });
    const wheelResults = document.createElement('div');
    wheelResults.innerHTML = window.PsychroWheelResults?.render(result) || '';
    document.getElementById('shared-meta').before(wheelResults);
    const meta = document.getElementById('shared-meta');
    for (const text of [`${(result.chart_states || result.states).length} air states`, `${result.pressure.toFixed(2)} ${result.units.pressure}`, `${result.engine.name} ${result.engine.version}`, `Calculation ${result.calculation_id.slice(0, 12)}`]) {
      const item = document.createElement('span'); item.textContent = text; meta.append(item);
    }
    for (const text of result.assumptions || []) { const item = document.createElement('li'); item.textContent = text; document.getElementById('shared-assumptions').append(item); }
  } catch (error) { container.textContent = error.message; container.classList.add('shared-error'); }
})();
