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
      const totalMode = w.effectiveness_mode === 'total';
      const effectiveness = totalMode ? `Total effectiveness ${num(w.total_effectiveness * 100)}%` : `Sensible effectiveness ${num(w.sensible_effectiveness * 100)}% · Latent effectiveness ${num(w.latent_effectiveness * 100)}%`;
      const groups = [
        ['Heat recovery', [['Core total transfer', w.total_load, units.load], ['Core sensible transfer', w.sensible_load, units.load], ['Core latent transfer', w.latent_load, units.load], ...(w.purge_fraction > 0 ? [['Delivered recovery', w.delivered_total_load, units.load]] : [])]],
        ['Moisture transfer', [['Vapor transferred into supply', w.moisture_transfer_rate, units.water_rate]]],
        ['Airflow', [['Outside inlet dry-air flow', w.supply_dry_air_mass_flow, units.mass_flow], ['Return inlet dry-air flow', w.exhaust_dry_air_mass_flow, units.mass_flow], ...(w.purge_fraction > 0 ? [['Purge airflow', w.purge_volume_flow, ip ? 'CFM' : 'm³/s'], ['Purge percentage', w.purge_fraction * 100, '%']] : [])]],
      ];
      const transfers = groups.map(([heading, rows]) => `<section class="wheel-transfer-group"><h5>${heading}</h5><dl class="wheel-transfer">${rows.map(([label, value, unit]) => `<div><dt>${label}</dt><dd>${num(value)}${value == null ? '' : ` <small>${escape(unit)}</small>`}</dd></div>`).join('')}</dl></section>`).join('');
      return `<section class="wheel-result"><h4>Step ${index + 1}: ${w.wheel_type === 'dry' ? 'Dry sensible wheel' : 'Enthalpy wheel'}</h4><p>${effectiveness} · Return / outside inlet dry-air mass ${num(w.exhaust_flow_ratio)}</p><div class="wheel-result-table" tabindex="0" role="region" aria-label="Wheel inlet and outlet properties"><table><thead><tr><th rowspan="2" scope="col">Property</th><th colspan="2" scope="colgroup" class="wheel-supply-heading">Supply airstream</th><th colspan="2" scope="colgroup" class="wheel-return-heading">Return airstream</th></tr><tr><th scope="col" class="wheel-supply-heading">Outside air (OA)</th><th scope="col" class="wheel-supply-heading">Supply outlet (SA)</th><th scope="col" class="wheel-return-heading">Return air inlet (RA)</th><th scope="col" class="wheel-return-heading">Exhaust outlet (EA)</th></tr></thead><tbody>${w.supply_outlet_volume_flow == null ? '' : `<tr><th scope="row">Actual airflow<small>${ip?'CFM':'m³/s'}</small></th>${[w.supply_dry_air_mass_flow*states[0].specific_volume,w.supply_outlet_volume_flow,w.exhaust_dry_air_mass_flow*w.exhaust_inlet.specific_volume,w.exhaust_outlet_volume_flow].map(value=>`<td>${num(value)}</td>`).join('')}</tr>`}${fields.map(([key,label,unit,factor])=>`<tr><th scope="row"><span data-property-info="${key}">${label}</span><small>${escape(unit)}</small></th>${states.map(state=>`<td>${num(state[key]*factor)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${transfers}<p>Transfers are signed into the supply air. Moisture passes between streams; it is not condensate. The chart shows both the supply and return processes. ${totalMode ? 'Total mode assumes moisture effectiveness equals total effectiveness to estimate both outlet states. ' : ''}${w.purge_fraction>0?'Purge is diverted from the calculated supply outlet and mixed into exhaust. Effectiveness is held fixed; additional purge-sector exchange, leakage and carryover are not modeled.':'Outlet states assume no condensation, frost or leakage. Purge allowance is zero.'}</p></section>`;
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
