/* Atmospheric conditions remain visible beside the air-state inputs. */
(() => {
  'use strict';
  function mount() {
    const atmosphere = document.getElementById('workspace-atmosphere');
    if (!atmosphere || atmosphere.classList.contains('atmosphere-always-visible')) return;
    atmosphere.classList.add('atmosphere-always-visible');
    atmosphere.open = true;
    // Keep the original element and controls so layout moves, validation,
    // pressure/elevation conversion, undo, and saved setups retain their bindings.
    atmosphere.addEventListener('toggle', () => { if (!atmosphere.open) atmosphere.open = true; });
  }
  document.addEventListener('psychro:layout', mount);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once: true});
  else mount();
})();
