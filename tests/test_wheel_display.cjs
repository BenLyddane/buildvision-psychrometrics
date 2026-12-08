const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = {window: {}, document: {addEventListener() {}}};
vm.createContext(context);
vm.runInContext(fs.readFileSync(require.resolve('../public/wheel-results.js'), 'utf8'), context);
const render = context.window.PsychroWheelResults.render;
const state = {dry_bulb: 24, wet_bulb: 18, dew_point: 12, relative_humidity: 50, humidity_ratio: .009,
  enthalpy: 47, specific_volume: .85, density: 1.2};
function result(mode) {
  return {units: {system: 'SI', temperature: '°C', enthalpy: 'kJ/kg', load: 'kW'}, states: [state, state],
    segments: [{from: 0, to: 1, wheel: {wheel_type: 'enthalpy', effectiveness_mode: mode,
      total_effectiveness: mode === 'total' ? .72 : null, sensible_effectiveness: .75, latent_effectiveness: .65,
      exhaust_flow_ratio: .8, exhaust_inlet: state, exhaust_outlet: state}}]};
}

test('total mode presents only the chosen effectiveness and its moisture assumption', () => {
  const html = render(result('total'));
  assert.match(html, /Total effectiveness 72%/);
  assert.doesNotMatch(html, /Sensible effectiveness|Latent effectiveness/);
  assert.match(html, /assumes moisture effectiveness equals total effectiveness/);
  for (const station of ['Outside air (OA)', 'Supply outlet (SA)', 'Return air inlet (RA)', 'Exhaust outlet (EA)']) {
    assert.ok(html.includes(station));
  }
  assert.match(html, /scope="colgroup" class="wheel-supply-heading">Supply airstream/);
  assert.match(html, /scope="colgroup" class="wheel-return-heading">Return airstream/);
  for (const heading of ['Heat recovery', 'Moisture transfer', 'Airflow']) assert.ok(html.includes(`<h5>${heading}</h5>`));
  assert.match(html, /both the supply and return processes/);
});

test('separate mode keeps independently supplied sensible and latent settings', () => {
  const html = render(result('separate'));
  assert.match(html, /Sensible effectiveness 75%/);
  assert.match(html, /Latent effectiveness 65%/);
  assert.doesNotMatch(html, /Total effectiveness|assumes moisture effectiveness/);
});
