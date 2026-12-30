// The two menus and the non-modal page editor share one top-bar focus owner.
export function createReaderMenus({ beforeOpen, prepareOffset, library, libraryButton, noRecent, refreshLibrary }) {
  const $ = id => document.getElementById(id);
  const list = $('library-list');
  let active = null;

  function close(restore = false) {
    if (!active) return false;
    const { trigger, panel } = active;
    active = null;
    panel.classList.add('hidden');
    trigger.setAttribute('aria-expanded', 'false');
    if (restore) trigger.focus({ preventScroll: true });
    return true;
  }

  function items(panel) {
    return [...panel.querySelectorAll('[role="menuitem"]:enabled')].filter(b => b.getClientRects().length);
  }

  function focusItem(button) {
    if (!button) return;
    button.focus({ preventScroll: true });
    // Menus can be taller than the window. Reveal the item without
    // recentering the panel or moving the document beneath it.
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function renderLibrary() {
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.doc : null;
    const buttons = library().slice(0, 50).map(doc => {
      const button = libraryButton(doc);
      button.dataset.doc = doc.id;
      button.setAttribute('role', 'menuitem');
      return button;
    });
    // A refresh often returns the same rows. Keep the DOM (and any
    // pointer press in progress) intact in that case.
    if (buttons.length && buttons.length === list.childElementCount
        && buttons.every((button, i) => button.isEqualNode(list.children[i]))) return;
    list.replaceChildren(...buttons);
    if (!buttons.length) {
      const message = document.createElement('div');
      message.className = 'menu-empty';
      message.textContent = noRecent();
      list.append(message);
    }
    if (focused) focusItem(buttons.find(b => b.dataset.doc === focused) || $('btn-pick'));
  }

  function open(trigger, panel) {
    close();
    beforeOpen();
    if (panel === $('offset-popover') && !prepareOffset()) return;
    // Each opening has a unique identity, even after closing and reopening
    // the same library before the first request finishes.
    const session = active = { trigger, panel };
    trigger.setAttribute('aria-expanded', 'true');
    panel.classList.remove('hidden');
    panel.scrollTop = 0;
    if (panel === $('offset-popover')) {
      const rect = trigger.getBoundingClientRect();
      const left = rect.left - panel.offsetParent.getBoundingClientRect().left;
      panel.style.setProperty('--offset-center', (left + rect.width / 2) + 'px');
      $('offset-input').focus({ preventScroll: true });
      $('offset-input').select();
      return;
    }
    if (panel === $('library-menu')) {
      renderLibrary();
      list.scrollTop = 0;
      const current = () => active === session;
      // A failed refresh leaves the cached books and file picker usable.
      refreshLibrary(current).then(() => {
        if (current()) renderLibrary();
      }, () => {});
    }
    focusItem(items(panel).find(b => !b.classList.contains('missing')));
  }

  for (const id of ['btn-library', 'btn-more', 'btn-page-offset']) {
    const trigger = $(id);
    const panel = $(trigger.getAttribute('aria-controls'));
    const isMenu = trigger.getAttribute('aria-haspopup') === 'menu';
    trigger.addEventListener('click', () => {
      if (active?.trigger === trigger) close(true);
      else open(trigger, panel);
    });
    trigger.addEventListener('keydown', event => {
      if (!isMenu || event.key !== 'ArrowDown') return;
      event.preventDefault();
      event.stopPropagation();
      open(trigger, panel);
    });
    panel.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Tab' && isMenu) {
        // Resume native Tab order at the trigger, not the detached popup.
        close(true);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      if (!isMenu || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const buttons = items(panel);
      const index = buttons.indexOf(document.activeElement);
      const next = { Home: 0, End: buttons.length - 1, ArrowDown: index + 1, ArrowUp: index - 1 };
      focusItem(buttons[(next[event.key] + buttons.length) % buttons.length]);
    });
  }

  function dismissOutside(event) {
    if (active && !active.trigger.contains(event.target) && !active.panel.contains(event.target)) close();
  }
  document.addEventListener('pointerdown', dismissOutside, true);
  document.addEventListener('focusin', dismissOutside);
  return { close };
}
