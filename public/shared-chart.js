/* Shared chart pages use the same deterministic result and interactions as the workspace. */
(async () => {
  const container = document.getElementById('shared-chart');
  const path = location.pathname;
  let controller, result;
  try {
    const response = await fetch(`${path}.json`);
    if (!response.ok) throw new Error('This chart could not be loaded. Please generate a new chart in the workspace.');
    result = await response.json();
    document.getElementById('shared-title').textContent = result.title;
    document.title = `${result.title} | BuildVision Psychrometrics`;
    controller = window.initChart(container, result);
    const defaults=['grid','rh','enthalpy','wetbulb','volume'];
    document.querySelectorAll('input[data-layer]').forEach(input=>{
      input.checked=(result.chart_options?.layers || defaults).includes(input.dataset.layer);
      input.addEventListener('change',()=>controller.setLayer(input.dataset.layer,input.checked));
    });
    const logo=document.getElementById('shared-logo');
    logo.checked=result.chart_options?.show_logo!==false;
    logo.addEventListener('change',()=>controller.setLogo(logo.checked));
    document.getElementById('shared-reset').addEventListener('click',()=>controller.reset());
    async function selectedResult() {
      const options={layers:[...(result.chart_options?.layers || defaults).includes('grid')?['grid']:[],...Array.from(document.querySelectorAll('input[data-layer]')).filter(input=>input.checked).map(input=>input.dataset.layer)],show_logo:logo.checked};
      if(JSON.stringify(result.chart_options)===JSON.stringify(options))return result;
      const endpoint=result.inputs.initial?'/api/simulate':result.inputs.stream_a?'/api/mix':'/api/calculate';
      const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...result.inputs,chart_options:options})});
      if(!response.ok)throw new Error('Unable to prepare the export.');
      result=await response.json();return result;
    }
    for(const type of ['png','svg','pdf','pptx','json']) {
      const link=document.getElementById(`export-${type}`);
      link.href=`${path}.${type}${type==='png'?'?scale=3':''}`;
      link.addEventListener('click',async event=>{
        event.preventDefault();const target=window.open('about:blank','_blank');if(target)target.opener=null;
        try{const selected=await selectedResult();const base=selected.chart_url.replace(/\.svg$/,'');if(target)target.location.replace(`${base}.${type}${type==='png'?'?scale=3':''}`);}
        catch(error){target?.close();container.insertAdjacentText('beforeend',error.message);}
      });
    }
    document.getElementById('copy-chart').addEventListener('click',async event=>{
      try{const selected=await selectedResult();await navigator.clipboard.writeText(selected.interactive_chart_url);event.target.textContent='Link copied';}
      catch{event.target.textContent='Unable to copy link';}
    });
    const meta = document.getElementById('shared-meta');
    for (const text of [`${result.states.length} air states`, `${result.pressure.toFixed(3)} ${result.units.pressure}`, `${result.engine.name} ${result.engine.version}`, `Calculation ${result.calculation_id.slice(0, 12)}`]) {
      const item = document.createElement('span'); item.textContent = text; meta.append(item);
    }
    for (const text of result.assumptions || []) { const item = document.createElement('li'); item.textContent = text; document.getElementById('shared-assumptions').append(item); }
  } catch (error) { container.textContent = error.message; container.classList.add('shared-error'); }
})();
