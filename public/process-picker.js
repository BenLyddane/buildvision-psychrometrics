/* Visual process presets share the existing selector and calculation handlers. */
(() => {
  'use strict';
  let initialized = false;
  const processes = [
    {id: 'cooling', name: 'Cooling + Reheat', effect: 'Cool, Dry, Hot Gas Reheat', description: 'Remove heat and moisture, then warm the supply air with a hot gas reheat (HGRH) coil.', image: 'cooling-coil'},
    {id: 'heating', name: 'Sensible Heating', effect: 'Add Heat', description: 'Raise air temperature without adding moisture.', image: 'heating-coil'},
    {id: 'dehumidification', name: 'Cooling + Dehumidification', effect: 'Remove Heat + Moisture', description: 'Cool the air and remove moisture at a cooling coil.', image: 'cooling-coil'},
    {id: 'evaporative', name: 'Evaporative Cooling', effect: 'Cool + Add Moisture', description: 'Evaporate water to cool the air and increase humidity.', image: 'evaporative-media'},
    {id: 'mixing', name: 'Air Mixing', effect: 'Two Inlets, One Mixed Outlet', description: 'Combine Stream A and Stream B. Set each inlet condition and airflow to find the mixed-air state.', image: 'air-mixing'},
    {id: 'humidification', name: 'Isothermal Humidification', effect: 'Add Moisture', description: 'Add moisture while holding the air temperature constant.', image: 'steam-humidifier'},
    {id: 'dry_wheel', name: 'Dry Sensible Wheel', effect: 'Recover Heat Only', description: 'Recover heat between air streams without transferring moisture.', image: 'recovery-wheel'},
    {id: 'enthalpy_wheel', name: 'Enthalpy Wheel', effect: 'Recover Heat + Moisture', description: 'Exchange heat and moisture between supply and exhaust air.', image: 'enthalpy-wheel'},
    {id: 'custom', name: 'Custom Process', effect: 'Define Your Air States', description: 'Set each air state directly to build your own process.'},
  ];

  function mount() {
    if (initialized) return;
    const api = window.PsychroApp;
    const host = document.getElementById('workspace-preset-control');
    const preset = document.getElementById('preset');
    const panel = document.querySelector('.chart-workspace');
    if (!api || !host || !preset || !panel) return;
    const dialog = document.createElement('dialog');
    if (typeof dialog.showModal !== 'function') return;
    initialized = true;

    const make = (tag, className, text) => {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text) element.textContent = text;
      return element;
    };
    const imageUrl = process => `/assets/processes/${process.image}.webp`;
    const available = processes.filter(process => [...preset.options].some(option => option.value === process.id));
    const byId = new Map(available.map(process => [process.id, process]));
    const trigger = make('button', 'process-picker-trigger');
    trigger.type = 'button';
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', 'process-picker');
    const preview = make('img', 'process-picker-preview');
    preview.alt = ''; preview.width = 80; preview.height = 80;
    const previewCopy = make('span', 'process-picker-preview-copy');
    const previewName = make('strong');
    const previewEffect = make('span', 'process-picker-effect');
    const change = make('span', 'process-picker-change', 'Change Process');
    previewCopy.append(previewName, previewEffect, change);
    trigger.append(preview, previewCopy);

    dialog.id = 'process-picker';
    dialog.className = 'process-picker';
    dialog.setAttribute('aria-labelledby', 'process-picker-title');
    const header = make('header', 'process-picker-header');
    const heading = make('div');
    const title = make('h2', '', 'Choose Process'); title.id = 'process-picker-title';
    heading.append(title);
    const dismiss = make('button', 'process-picker-close', 'Close'); dismiss.type = 'button';
    dismiss.setAttribute('aria-label', 'Close process picker');
    header.append(heading, dismiss);
    const grid = make('div', 'process-picker-grid');
    const tiles = new Map();
    for (const process of available) {
      const tile = make('button', 'process-picker-tile'); tile.type = 'button';
      tile.dataset.processChoice = process.id;
      const selected = make('span', 'process-picker-selected', 'Selected');
      selected.setAttribute('aria-hidden', 'true');
      tile.append(selected);
      if (process.image) {
        const image = make('img', 'process-picker-image');
        image.src = imageUrl(process); image.alt = ''; image.width = 200; image.height = 104;
        tile.append(image);
      } else {
        tile.classList.add('process-picker-custom');
      }
      const copy = make('span', 'process-picker-tile-copy');
      copy.append(make('strong', '', process.name), make('span', '', process.description));
      tile.append(copy); grid.append(tile); tiles.set(process.id, tile);
      tile.addEventListener('click', () => {
        close();
        if (preset.value === process.id) return;
        preset.value = process.id;
        preset.dispatchEvent(new Event('change', {bubbles: true}));
        render();
      });
    }
    dialog.append(header, grid);
    panel.append(dialog);
    // Retain the original selector and its listeners without leaving two
    // labelable controls inside the layout's persistent label element.
    preset.hidden = true;
    preset.tabIndex = -1;
    host.before(preset);
    host.classList.add('has-process-picker');
    host.append(trigger);

    let lastPreset = null, restoreFocus = true;
    function render() {
      if (preset.value === lastPreset) return;
      lastPreset = preset.value;
      const process = byId.get(preset.value) || byId.get('custom');
      if (!process) return;
      preview.hidden = !process.image;
      trigger.classList.toggle('process-picker-custom', !process.image);
      if (process.image) preview.src = imageUrl(process);
      else preview.removeAttribute('src');
      previewName.textContent = process.name;
      previewEffect.textContent = process.effect;
      trigger.setAttribute('aria-label', `Change process. Current process: ${process.name}. ${process.effect}.`);
      for (const [id, tile] of tiles) tile.setAttribute('aria-pressed', String(id === preset.value));
    }
    function close({focus = true} = {}) {
      if (!dialog.open) return;
      restoreFocus = focus;
      dialog.close();
    }
    trigger.addEventListener('click', () => {
      render(); restoreFocus = true;
      dialog.showModal();
      (tiles.get(preset.value) || dismiss).focus();
    });
    dismiss.addEventListener('click', () => close());
    dialog.addEventListener('cancel', event => {event.preventDefault(); close();});
    dialog.addEventListener('close', () => {
      if (restoreFocus && !host.hidden && trigger.isConnected) trigger.focus({preventScroll: true});
    });
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
    });
    // The nested modal handles its own Escape and native focus loop before the
    // outer workspace fullscreen handler receives either key.
    window.addEventListener('keydown', event => {
      if (!dialog.open) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopImmediatePropagation(); close();
      } else if (event.key === 'Tab') event.stopPropagation();
    }, true);
    document.addEventListener('psychro:tab-change', () => close({focus: false}));
    preset.addEventListener('change', render);
    for (const event of ['inputs', 'change', 'result']) api.on(event, render);
    render();
  }

  document.addEventListener('psychro:ready', mount);
  document.addEventListener('psychro:layout', mount);
  if (window.PsychroApp) mount();
})();
