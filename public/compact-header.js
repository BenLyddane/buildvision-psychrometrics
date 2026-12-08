/* Keep connection details one click away without occupying the workspace. */
(() => {
  'use strict';
  let mounted = false;
  function mount() {
    if (mounted) return;
    const header = document.querySelector('.utility-header');
    const connection = header?.querySelector('.utility-connection');
    const endpoint = connection?.querySelector('.hero-endpoint-row');
    if (!header || !connection || !endpoint) return;
    mounted = true;
    header.classList.add('has-compact-header');
    connection.classList.add('compact-connection');
    const menu = document.createElement('details');
    menu.className = 'connection-menu';
    const trigger = document.createElement('summary');
    trigger.id = 'connection-toggle';
    trigger.textContent = 'Connect';
    trigger.setAttribute('aria-controls', 'connection-panel');
    const panel = document.createElement('section');
    panel.id = 'connection-panel';
    panel.className = 'connection-panel';
    panel.setAttribute('aria-labelledby', 'connection-heading');
    const heading = document.createElement('h2');
    heading.id = 'connection-heading';
    heading.textContent = 'Connect via MCP';
    const description = document.createElement('p');
    description.textContent = 'Use this endpoint in an MCP-compatible app.';
    const label = connection.querySelector('.endpoint-label');
    const logo = connection.querySelector('#brand-three-logo');
    panel.append(heading, description);
    if (label) panel.append(label);
    panel.append(endpoint);
    if (logo) panel.append(logo);
    menu.append(trigger, panel);
    connection.append(menu);

    function close({restoreFocus = false} = {}) {
      if (!menu.open) return;
      menu.open = false;
      if (restoreFocus) trigger.focus({preventScroll: true});
    }
    document.addEventListener('pointerdown', event => {
      if (menu.open && !menu.contains(event.target)) close();
    });
    document.addEventListener('focusin', event => {
      if (menu.open && !menu.contains(event.target)) close();
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !menu.open) return;
      event.preventDefault();
      event.stopPropagation();
      close({restoreFocus: menu.contains(document.activeElement)});
    });
    document.addEventListener('fullscreenchange', () => close());
  }
  document.addEventListener('DOMContentLoaded', mount, {once: true});
  document.addEventListener('psychro:ready', mount, {once: true});
  mount();
})();
