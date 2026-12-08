/* Two-stream wheel results accompany the supply process chain. */
(() => {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num = value => value == null ? 'Add supply airflow' : Number(value).toLocaleString('en-US', {maximumFractionDigits:2});
  function render(result) {
    const ip = result.units.system === 'IP', units = result.units;
    const fields = [['dry_bulb','Dry bulb',units.temperature,1],['wet_bulb','Wet bulb',units.temperature,1],['dew_point','Dew point',units.temperature,1],['relative_humidity','RH','%',1],['humidity_ratio','Humidity ratio',ip?'grains/lb':'g/kg',ip?7000:1000],['enthalpy','Enthalpy',units.enthalpy,1],['specific_volume','Specific volume',units.specific_volume,1],['density','Moist-air density',units.density,1]];
    return (result.segments || []).map((segment, index) => {
      const w = segment.wheel; if (!w) return '';
      const states = [result.states[segment.from], result.states[segment.to], w.exhaust_inlet, w.exhaust_outlet];
      return `<section class="wheel-result"><h4>Step ${index + 1}: ${w.wheel_type === 'dry' ? 'Dry sensible wheel' : 'Enthalpy wheel'}</h4><p>Sensible effectiveness ${num(w.sensible_effectiveness * 100)}% · Latent effectiveness ${num(w.latent_effectiveness * 100)}% · Return / supply inlet dry-air mass ${num(w.exhaust_flow_ratio)}</p><div class="wheel-result-table" tabindex="0" role="region" aria-label="Wheel inlet and outlet properties"><table><thead><tr><th>Property</th><th>Supply inlet</th><th>Supply outlet</th><th>Return air inlet</th><th>Exhaust outlet</th></tr></thead><tbody>${w.supply_outlet_volume_flow == null ? '' : `<tr><th scope="row">Actual airflow<small>${ip?'CFM':'m³/s'}</small></th>${[w.supply_dry_air_mass_flow*states[0].specific_volume,w.supply_outlet_volume_flow,w.exhaust_dry_air_mass_flow*w.exhaust_inlet.specific_volume,w.exhaust_outlet_volume_flow].map(value=>`<td>${num(value)}</td>`).join('')}</tr>`}${fields.map(([key,label,unit,factor])=>`<tr><th scope="row"><span data-property-info="${key}">${label}</span><small>${escape(unit)}</small></th>${states.map(state=>`<td>${num(state[key]*factor)}</td>`).join('')}</tr>`).join('')}</tbody></table></div><dl class="wheel-transfer">${[['Core total transfer',w.total_load,units.load],['Core sensible transfer',w.sensible_load,units.load],['Core latent transfer',w.latent_load,units.load],...(w.purge_fraction>0?[['Delivered recovery',w.delivered_total_load,units.load],['Purge airflow',w.purge_volume_flow,ip?'CFM':'m³/s'],['Purge percentage',w.purge_fraction*100,'%']]:[]),['Vapor transfer',w.moisture_transfer_rate,units.water_rate],['Supply dry-air flow',w.supply_dry_air_mass_flow,units.mass_flow],['Return inlet dry-air flow',w.exhaust_dry_air_mass_flow,units.mass_flow]].map(([label,value,unit])=>`<div><dt>${label}</dt><dd>${num(value)}${value == null ? '' : ` <small>${escape(unit)}</small>`}</dd></div>`).join('')}</dl><p>Transfers are signed into the supply air. Moisture passes between streams; it is not condensate. The chart shows the supply process. ${w.purge_fraction>0?'Purge is diverted from the calculated supply outlet and mixed into exhaust. Effectiveness is held fixed; additional purge-sector exchange, leakage and carryover are not modeled.':'Outlet states assume no condensation, frost or leakage. Purge allowance is zero.'}</p></section>`;
    }).join('');
  }
  window.PsychroWheelResults = {render};
  function setup() {
    const anchor = document.getElementById('process-steps'); if (!anchor || document.getElementById('wheel-results')) return;
    const host = document.createElement('div'); host.id = 'wheel-results'; host.hidden = true; anchor.after(host);
    const update = ({result}) => { host.innerHTML = render(result); host.hidden = !host.innerHTML; };
    window.PsychroApp.on('result', update);
    if (window.PsychroApp.getResult()) update({result:window.PsychroApp.getResult()});
  }
  if (window.PsychroApp) setup(); else document.addEventListener('psychro:ready', setup, {once:true});
})();
