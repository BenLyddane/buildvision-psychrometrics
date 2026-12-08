/* Full-screen presentation for a persistent chart panel. */
(() => {
  const workspaces = new WeakMap();

  window.initChartWorkspace = function initChartWorkspace(panel) {
    if (!panel) return null;
    if (workspaces.has(panel)) return workspaces.get(panel);
    const button = panel.querySelector('[data-chart-fullscreen]');
    if (!button) return null;
    const label = button.querySelector('[data-fullscreen-label]');
    const initialLabel = label?.textContent || 'Full Screen';
    const initialTitle = button.getAttribute('title');
    const initialAriaLabel = button.getAttribute('aria-label');
    let mode = null, dialog = null, placeholder = null, originalParent = null;
    let originalNext = null, previousFocus = null, scrollState = null;
    let pending = false, wanted = false, destroyed = false, attempt = 0, resizeFrame = 0;
    let inertElements = [];

    function resize() {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        panel.dispatchEvent(new Event('chart-resize'));
      });
    }

    function updateButton(active) {
      panel.classList.toggle('is-fullscreen', active);
      button.setAttribute('aria-pressed', String(active));
      button.setAttribute('aria-label', active ? 'Exit full screen' : initialAriaLabel || 'Full screen chart');
      button.setAttribute('title', active ? 'Exit full screen (Esc)' : initialTitle || 'Full screen chart');
      if (label) label.textContent = active ? 'Exit Full Screen' : initialLabel;
      resize();
    }

    function lockScroll() {
      if (scrollState) return;
      scrollState = {
        x: window.scrollX, y: window.scrollY,
        elements: [document.documentElement, document.body].map(element => ({
          element,
          value: element.style.getPropertyValue('overflow'),
          priority: element.style.getPropertyPriority('overflow'),
        })),
      };
      scrollState.elements.forEach(({element}) => element.style.setProperty('overflow', 'hidden'));
    }

    function restoreScroll() {
      if (!scrollState) return;
      const saved = scrollState;
      scrollState = null;
      saved.elements.forEach(({element, value, priority}) => {
        if (value) element.style.setProperty('overflow', value, priority);
        else element.style.removeProperty('overflow');
      });
      window.scrollTo({left: saved.x, top: saved.y, behavior: 'instant'});
    }

    function focusControl() {
      if (button.isConnected && !button.disabled) button.focus({preventScroll: true});
    }

    function restoreFocus() {
      const target = previousFocus?.isConnected ? previousFocus : button;
      previousFocus = null;
      target?.focus?.({preventScroll: true});
    }

    function activateNative() {
      if (mode === 'native') return;
      mode = 'native';
      lockScroll();
      updateButton(true);
      focusControl();
    }

    function finish() {
      mode = null;
      wanted = false;
      updateButton(false);
      restoreScroll();
      restoreFocus();
    }

    function closeDialog() {
      if (!dialog) return;
      const closing = dialog;
      dialog = null;
      closing.removeEventListener('cancel', onDialogCancel);
      closing.removeEventListener('close', onDialogClose);
      if (closing.open && typeof closing.close === 'function') closing.close();
      if (placeholder?.parentNode) placeholder.replaceWith(panel);
      else if (originalParent) originalParent.insertBefore(panel, originalNext?.parentNode === originalParent ? originalNext : null);
      placeholder = null;
      originalParent = null;
      originalNext = null;
      closing.remove();
      inertElements.forEach(({element, wasInert}) => { element.inert = wasInert; });
      inertElements = [];
      finish();
    }

    function onDialogCancel(event) {
      event.preventDefault();
      void exit();
    }

    function onDialogClose() {
      if (mode === 'dialog') closeDialog();
    }

    function menus() {
      return Array.from(panel.querySelectorAll('.chart-layers-menu, .export-menu'));
    }

    function closeMenus() {
      const openMenus = menus().filter(menu => menu.open);
      const focusedMenu = openMenus.find(menu => menu.contains(document.activeElement));
      openMenus.forEach(menu => { menu.open = false; });
      focusedMenu?.querySelector('summary')?.focus({preventScroll: true});
      return openMenus.length > 0;
    }

    function onPointerDown(event) {
      menus().forEach(menu => {
        if (menu.open && !menu.contains(event.target)) menu.open = false;
      });
    }

    function onMenuToggle(event) {
      if (!event.target.matches?.('.chart-layers-menu, .export-menu') || !event.target.open) return;
      menus().forEach(menu => {
        if (menu !== event.target) menu.open = false;
      });
    }

    function openDialog() {
      originalParent = panel.parentNode;
      originalNext = panel.nextSibling;
      placeholder = document.createComment('Chart workspace position');
      originalParent.insertBefore(placeholder, panel);
      dialog = document.createElement('dialog');
      dialog.className = 'chart-fullscreen-dialog';
      dialog.setAttribute('aria-label', 'Psychrometric chart, full screen');
      dialog.setAttribute('aria-modal', 'true');
      dialog.addEventListener('cancel', onDialogCancel);
      dialog.addEventListener('close', onDialogClose);
      document.body.append(dialog);
      dialog.append(panel);
      mode = 'dialog';
      lockScroll();
      updateButton(true);
      try {
        dialog.showModal();
      } catch {
        // Retain a usable expanded view in browsers without modal dialogs.
        dialog.setAttribute('open', '');
        dialog.setAttribute('role', 'dialog');
        inertElements = Array.from(document.body.children)
          .filter(element => element !== dialog)
          .map(element => ({element, wasInert: element.inert}));
        inertElements.forEach(({element}) => { element.inert = true; });
      }
      focusControl();
    }

    async function enter() {
      if (destroyed || pending || mode || !panel.isConnected) return;
      previousFocus = document.activeElement;
      wanted = true;
      pending = true;
      lockScroll();
      const currentAttempt = ++attempt;
      try {
        if (typeof panel.requestFullscreen === 'function' && document.fullscreenEnabled !== false) {
          try {
            await panel.requestFullscreen();
          } catch {
            // Embedded browsers and device policies can reject native fullscreen.
          }
        }
        if (destroyed || !wanted || currentAttempt !== attempt) {
          // A newer entry may already own the same native fullscreen element.
          if (document.fullscreenElement === panel && (destroyed || !wanted || mode === 'dialog')) {
            await document.exitFullscreen().catch(() => {});
          }
          return;
        }
        if (document.fullscreenElement === panel) activateNative();
        else if (panel.isConnected) openDialog();
        else finish();
      } finally {
        if (currentAttempt === attempt) pending = false;
      }
    }

    async function exit() {
      wanted = false;
      pending = false;
      attempt++;
      if (mode === 'dialog') closeDialog();
      else if (document.fullscreenElement === panel) {
        try { await document.exitFullscreen(); } catch {
          // If native exit is denied, retain the exit control until the browser exits.
          if (document.fullscreenElement === panel) {
            wanted = true;
            return;
          }
        }
        if (mode === 'native') finish();
      } else if (mode || scrollState) finish();
    }

    function onFullscreenChange() {
      if (document.fullscreenElement === panel) {
        if (wanted && !destroyed && mode !== 'dialog') activateNative();
        else void document.exitFullscreen().catch(() => {});
      } else if (mode === 'native') finish();
    }

    function onClick() {
      if (mode || pending) void exit();
      else void enter();
    }

    async function onNavigate(event) {
      if (!mode || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const link = event.target.closest?.('a[href]');
      if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
      const destination = new URL(link.href, location.href);
      if (!destination.hash || destination.origin !== location.origin || destination.pathname !== location.pathname || destination.search !== location.search) return;
      let targetId;
      try { targetId = decodeURIComponent(destination.hash.slice(1)); }
      catch { targetId = destination.hash.slice(1); }
      const target = document.getElementById(targetId);
      if (target && panel.contains(target)) return;
      event.preventDefault();
      await exit();
      location.assign(destination.href);
    }

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        if (closeMenus()) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (!mode) return;
        event.preventDefault();
        event.stopPropagation();
        void exit();
      } else if (event.key === 'Tab' && mode === 'dialog') {
        const focusable = Array.from(panel.querySelectorAll('button, input, select, textarea, a[href], summary, [tabindex]'))
          .filter(element => !element.disabled && element.tabIndex >= 0 && !element.closest('[inert]') && element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden');
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (!first) {
          event.preventDefault();
          focusControl();
        } else if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    function onFocusIn(event) {
      if (mode === 'dialog' && !panel.contains(event.target)) focusControl();
    }

    function onResize() {
      if (mode) resize();
    }

    async function destroy() {
      if (destroyed) return;
      destroyed = true;
      await exit();
      if (mode) finish();
      button.removeEventListener('click', onClick);
      panel.removeEventListener('click', onNavigate);
      panel.removeEventListener('toggle', onMenuToggle, true);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      cancelAnimationFrame(resizeFrame);
      restoreScroll();
      workspaces.delete(panel);
    }

    button.addEventListener('click', onClick);
    panel.addEventListener('click', onNavigate);
    panel.addEventListener('toggle', onMenuToggle, true);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    button.setAttribute('aria-pressed', 'false');
    const controller = {enter, exit, destroy, get isFullscreen() { return Boolean(mode); }};
    workspaces.set(panel, controller);
    return controller;
  };
})();
