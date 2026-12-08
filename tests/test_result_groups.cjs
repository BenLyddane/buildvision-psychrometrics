const test = require('node:test');
const assert = require('node:assert/strict');
const {groupResults} = require('../public/equation-results.js');
const row = (key, label = key, value = 1) => ({key, label, value, unit:'°C'});

test('wheel results distinguish four stations and retain every transfer exactly once', () => {
  const rows = [row('outside_air_dry_bulb','Outside air: dry-bulb temperature',35),
    row('supply_outlet_dry_bulb','Supply outlet: dry-bulb temperature',26),
    row('return_air_dry_bulb','Return air: dry-bulb temperature',24),
    row('exhaust_outlet_dry_bulb','Exhaust outlet: dry-bulb temperature',31),
    row('supply_dry_air_mass_flow'),row('exhaust_dry_air_mass_flow'),
    row('total_load'),row('delivered_total_load'),row('moisture_transfer_rate'),row('purge_total_load')];
  const result = {wheel_points:{supply:'outlet',exhaust:'inlet'},process_diagrams:[{}]};
  const groups = groupResults(result,rows);
  assert.deepEqual(groups.slice(0,4).map(group=>group.label),['Outside air','Supply outlet','Return air','Exhaust outlet']);
  assert.deepEqual(groups.slice(0,4).map(group=>group.status),['Calculated point','Known point','Known point','Calculated point']);
  assert.equal(groups[0].rows[0].display_label,'Dry-bulb temperature');
  assert.equal(groups[0].rows[0].value,35);
  assert.equal(groups[0].rows[1].key,'supply_dry_air_mass_flow');
  assert.deepEqual(groups.flatMap(group=>group.rows.map(item=>item.key)).sort(),rows.map(item=>item.key).sort());
  assert.equal(new Set(groups.flatMap(group=>group.rows.map(item=>item.key))).size,rows.length);
});

test('mixing and ordinary processes have distinct point cards and unchanged small values', () => {
  for(const prefixes of [['stream_a','stream_b','mixed'],['entering','leaving']]){
    const rows=prefixes.map(prefix=>row(`${prefix}_humidity_ratio`,`${prefix}: humidity ratio`,1e-10));
    const groups=groupResults({process_diagrams:[{}]},rows);
    assert.deepEqual(groups.map(group=>group.id),prefixes);
    assert.ok(groups.every(group=>group.rows[0].value===1e-10));
    assert.ok(rows.every(item=>!Object.hasOwn(item,'display_label')));
  }
});

test('simple nonprocess calculators retain a compact result layout', () => {
  const rows=[row('heat_btuh')];
  assert.deepEqual(groupResults({},rows),[{id:'results',label:'',rows}]);
});
