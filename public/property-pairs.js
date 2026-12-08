/* Reuse a solved air state with a different pair of known properties. */
(() => {
  'use strict';
  const pairs = [
    {label:'DB + RH', first:'dry_bulb', second:'relative_humidity', name:'Dry bulb and relative humidity'},
    {label:'DB + WB', first:'dry_bulb', second:'wet_bulb', name:'Dry bulb and wet bulb'},
    {label:'DB + DP', first:'dry_bulb', second:'dew_point', name:'Dry bulb and dew point'},
    {label:'h + W', first:'enthalpy', second:'humidity_ratio', name:'Enthalpy and humidity ratio'},
  ];
  let mounted = false;
  function mount() {
    const api = window.PsychroApp;
    const target = document.getElementById('workspace-state-options-content');
    if (mounted || !api || !target) return;
    mounted = true;
    const group = document.createElement('div');
    group.className = 'property-pair-shortcuts';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Quick known-property pairs');
    const label = document.createElement('span');
    label.className = 'state-options-label';
    label.textContent = 'Known property pairs';
    group.append(label);
    const buttons = pairs.map(pair => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = pair.label;
      button.setAttribute('aria-label', pair.name);
      button.addEventListener('click', () => {
        const snapshot = api.getSnapshot(), index = api.getSelectedIndex();
        if (!canEdit(snapshot, index) || !api.isFresh()) return;
        const state = snapshot.states[index];
        if (state.firstProperty === pair.first && state.property === pair.second) return;
        if (!api.setPair(index, pair.first, pair.second)) api.notify('Calculate valid air conditions before changing the known-property pair.');
        else { const menu = target.closest('details'); menu.open = false; menu.querySelector('summary')?.focus({preventScroll: true}); }
      });
      group.append(button);
      return button;
    });
    target.append(group);
    function canEdit(snapshot, index) {
      return Boolean(snapshot.states[index]) && !(snapshot.mode === 'process' &&
        ((snapshot.preset === 'mixing' && index === 2) || (snapshot.activeRecipe && index > 0)));
    }
    function render() {
      const snapshot = api.getSnapshot(), index = api.getSelectedIndex(), state = snapshot.states[index];
      const editable = canEdit(snapshot, index), fresh = api.isFresh();
      group.hidden=!editable;
      pairs.forEach((pair, offset) => {
        const button = buttons[offset];
        const active = state && ((state.firstProperty === pair.first && state.property === pair.second) ||
          (state.firstProperty === pair.second && state.property === pair.first));
        button.setAttribute('aria-pressed', String(Boolean(active)));
        button.disabled = !editable || !fresh;
        button.title = !editable ? 'This state is calculated from its entering air and process settings.' :
          !fresh ? 'Complete valid inputs before changing the known-property pair.' : `${pair.name}. Keeps the current air condition.`;
      });
    }
    ['inputs','selection','result','change'].forEach(name => api.on(name, render));
    render();
  }
  document.addEventListener('psychro:ready', mount, {once:true});
  document.addEventListener('psychro:layout', mount);
  if (window.PsychroApp) mount();
})();
