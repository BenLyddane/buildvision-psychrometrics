/* Sharing controls stay with the workspace in normal and fullscreen views. */
(() => {
  'use strict';
  let mounted = false;

  function mount() {
    const api = window.PsychroApp, sharing = window.PsychroSharing;
    const workspace = document.querySelector('.chart-workspace');
    const target = document.getElementById('workspace-actions');
    if (mounted || !api || !sharing || !workspace || !target) return;
    mounted = true;
    let previousFocus, refreshTimer, sharingNow = false;
    const trigger = document.createElement('button');
    trigger.type = 'button';trigger.className = 'workspace-share-button';trigger.textContent = 'Share';
    trigger.setAttribute('aria-haspopup', 'dialog');trigger.setAttribute('aria-controls', 'workspace-share-dialog');
    target.append(trigger);
    const dialog = document.createElement('dialog');
    dialog.id = 'workspace-share-dialog';dialog.className = 'workspace-share-dialog';
    dialog.setAttribute('aria-labelledby', 'workspace-share-title');
    dialog.setAttribute('aria-describedby', 'workspace-share-description');
    dialog.innerHTML = '<div class="workspace-share-heading"><h2 id="workspace-share-title">Share Psychrometrics</h2><button type="button" data-share-close aria-label="Close sharing">Close</button></div>' +
      '<fieldset class="workspace-share-scope"><legend>What would you like to share?</legend><div><label><input type="radio" name="workspace-share-scope" value="calculation" checked><span>Current calculation</span></label><label><input type="radio" name="workspace-share-scope" value="website"><span>Website only</span></label></div></fieldset>' +
      '<p id="workspace-share-description"></p><label class="workspace-share-url-label" for="workspace-share-url">Share link</label><textarea id="workspace-share-url" readonly rows="3" spellcheck="false" aria-describedby="workspace-share-status"></textarea>' +
      '<div class="workspace-share-actions"><button type="button" data-share-copy>Copy link</button><a data-share-email>Email link</a><button type="button" data-share-native hidden>Share via device</button></div><p id="workspace-share-status" role="status" aria-live="polite"></p>';
    workspace.append(dialog);
    const field = dialog.querySelector('textarea');
    const description = dialog.querySelector('#workspace-share-description');
    const status = dialog.querySelector('#workspace-share-status');
    const copyButton = dialog.querySelector('[data-share-copy]');
    const nativeButton = dialog.querySelector('[data-share-native]');
    const email = dialog.querySelector('[data-share-email]');
    const closeButton = dialog.querySelector('[data-share-close]');
    const websiteOnly = () => dialog.querySelector('input[value="website"]').checked;
    const title = () => websiteOnly() ? 'BuildVision Psychrometrics' : sharing.getShareTitle();

    function refresh() {
      clearTimeout(refreshTimer);
      if (!dialog.open) return null;
      const website = websiteOnly();
      description.textContent = website
        ? 'Send a link to the free psychrometric calculator and HVAC tools.'
        : 'Anyone with this link can open and edit the same inputs. It includes your air-state names, units, and calculation settings.';
      try {
        const url = website ? sharing.getWebsiteLink() : sharing.getCurrentLink();
        if (field.value !== url) status.textContent = '';
        field.value = url;
        email.href = `mailto:?subject=${encodeURIComponent(title())}&body=${encodeURIComponent(`${website ? 'Explore BuildVision Psychrometrics:' : 'Open this calculation with the inputs already filled in:'}\n\n${url}`)}`;
        email.removeAttribute('aria-disabled');email.removeAttribute('tabindex');
        copyButton.disabled = false;nativeButton.disabled = sharingNow;
        return url;
      } catch (error) {
        field.value = '';email.removeAttribute('href');email.setAttribute('aria-disabled', 'true');email.setAttribute('tabindex', '-1');
        copyButton.disabled = true;nativeButton.disabled = true;
        status.textContent = error.message || 'This calculation is not ready to share. You can still share the website.';
        return null;
      }
    }
    function manualCopy(message) {
      field.focus();field.select();
      status.textContent = message || 'Clipboard access is unavailable. Copy the selected link with your device’s copy command.';
    }
    function close() { dialog.close(); }
    trigger.addEventListener('click', () => {
      previousFocus = document.activeElement;
      dialog.showModal();refresh();
      (copyButton.disabled ? closeButton : copyButton).focus();
    });
    closeButton.addEventListener('click', close);
    dialog.addEventListener('cancel', event => {event.preventDefault();close();});
    dialog.addEventListener('close', () => {
      clearTimeout(refreshTimer);status.textContent = '';
      if (previousFocus?.isConnected) previousFocus.focus({preventScroll:true});
    });
    dialog.addEventListener('change', event => {
      if (event.target.name === 'workspace-share-scope') {status.textContent = '';refresh();}
    });
    field.addEventListener('click', () => field.select());
    copyButton.addEventListener('click', async () => {
      const url = refresh();if (!url) return;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(url);
        if (dialog.open) status.textContent = 'Link copied. Ready to paste into a message.';
      } catch {if (dialog.open) manualCopy();}
    });
    email.addEventListener('click', event => {if (!refresh()) event.preventDefault();});
    nativeButton.hidden = typeof navigator.share !== 'function';
    nativeButton.addEventListener('click', async () => {
      const url = refresh();if (!url || sharingNow) return;
      sharingNow = true;nativeButton.disabled = true;status.textContent = '';
      try {await navigator.share({title:title(), url});}
      catch (error) {
        if (error.name !== 'AbortError' && dialog.open) manualCopy('Device sharing is unavailable. Copy the selected link or use Email link.');
      } finally {sharingNow = false;if (dialog.open) nativeButton.disabled = !field.value;}
    });
    // Let the dialog handle Tab without the workspace's fullscreen focus trap.
    window.addEventListener('keydown', event => {
      if (!dialog.open || !['Escape', 'Tab'].includes(event.key)) return;
      event.stopImmediatePropagation();
      if (event.key === 'Escape') {event.preventDefault();close();}
    }, true);
    function scheduleRefresh(event) {
      if (!dialog.open || (event?.target && dialog.contains(event.target))) return;
      clearTimeout(refreshTimer);refreshTimer = setTimeout(refresh, 100);
    }
    for (const name of ['input', 'change', 'psychro:change', 'psychro:result', 'psychro:calculator-selected']) document.addEventListener(name, scheduleRefresh);
  }
  document.addEventListener('psychro:ready', mount, {once:true});
  document.addEventListener('psychro:layout', mount);
  if (window.PsychroApp) mount();
})();
