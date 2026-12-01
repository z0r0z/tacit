// Native dialog supplies modal focus containment, autofocus, and Escape.
export function backdropClose(dialog, close = () => dialog.close()) {
  let down = null;
  dialog.addEventListener('pointerdown', (event) => { down = event.target; });
  dialog.addEventListener('pointercancel', () => { down = null; });
  dialog.addEventListener('click', (event) => {
    const hit = event.target === dialog && down === dialog;
    down = null;
    if (hit) close(event);
  });
}

const sheetEntries = new WeakMap();
const enterDuration = 210, exitDuration = 160, offscreen = 'translateY(100%)';
function animateDrawer(element, from, to, duration, done) {
  const motion = element.animate({ transform: [from, to] }, { duration, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'both' });
  motion.onfinish = done;
  return motion;
}

export function mountSheet(dialog, { dismissOnBackdrop = false, slide = false, beforeOpen, onClose, canRestoreFocus } = {}) {
  const doc = dialog.ownerDocument;
  const reduced = slide && doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
  let opener, motion;
  let slideOpen = false;

  function stopMotion() {
    motion?.cancel();
    motion = null;
    dialog.removeAttribute('data-sheet-exiting');
  }

  function move(from, to, duration, done) {
    motion = animateDrawer(dialog, from, to, duration, done);
  }

  function dismiss(pointer) {
    if (dialog.hasAttribute('data-sheet-exiting')) return;
    if (!pointer || !slideOpen || reduced.matches) { close(); return; }
    const { transform } = doc.defaultView.getComputedStyle(dialog);
    stopMotion();
    dialog.setAttribute('data-sheet-exiting', '');
    move(transform, offscreen, exitDuration, close);
  }

  function finishClose() {
    if (dialog.open || opener === undefined) return;
    const trigger = opener;
    opener = undefined;
    slideOpen = false;
    stopMotion();
    onClose?.();
    if (trigger?.isConnected && !doc.querySelector('dialog[open]') && (canRestoreFocus?.() ?? true)) {
      trigger.focus({ preventScroll: true });
    }
  }

  function close() {
    if (dialog.open) dialog.close();
    // Programmatic callers can continue with their layout as soon as this returns.
    finishClose();
  }

  dialog.addEventListener('close', finishClose);
  dialog.addEventListener('click', (event) => {
    const control = event.target.closest('[data-sheet-close]');
    if (control?.closest('dialog') === dialog) dismiss(event.detail > 0);
  });
  if (dismissOnBackdrop) backdropClose(dialog, (event) => dismiss(event.detail > 0));
  if (reduced) {
    sheetEntries.set(dialog, () => {
      if (!dialog.hasAttribute('data-sheet-exiting')) stopMotion();
    });
    reduced.addEventListener('change', () => {
      if (!reduced.matches) return;
      if (dialog.hasAttribute('data-sheet-exiting')) close();
      else stopMotion();
    });
    dialog.addEventListener('keydown', (event) => {
      if (!dialog.hasAttribute('data-sheet-exiting') || event.key === 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }

  return {
    get isOpen() { return dialog.open; },
    open(trigger = doc.activeElement, { animate = false } = {}) {
      if (dialog.open) return false;
      // Escape queues the native close event. Finish that session before opening another.
      finishClose();
      beforeOpen?.(trigger);
      dialog.showModal();
      opener = trigger;
      slideOpen = !!(animate && reduced && typeof dialog.animate === 'function');
      if (slideOpen && !reduced.matches) {
        move(offscreen, 'none', enterDuration, stopMotion);
      }
      return true;
    },
    close,
  };
}


// Keep the picker inside the transaction's modal layer, but size it to the visible screen.
export function mountMobilePicker(box, { animate = false } = {}) {
  const sheet = box.closest('#mobile-transaction[open]');
  if (!sheet) return null;

  // A transformed dialog would become the containing block for the fixed picker.
  sheetEntries.get(sheet)?.();
  const panel = box.querySelector('.pk-s');
  panel.classList.add('mobile-drawer');
  panel.dataset.drawerHeight = 'tall';
  panel.querySelector('.pk-h').classList.add('mobile-drawer-head');
  panel.querySelector('.pk-x').classList.add('mobile-drawer-close');
  box.setAttribute('data-mobile-picker', '');
  const viewport = window.visualViewport;
  const update = () => {
    box.style.setProperty('--picker-top', `${viewport.offsetTop}px`);
    box.style.setProperty('--picker-height', `${viewport.height}px`);
  };
  viewport?.addEventListener('resize', update);
  viewport?.addEventListener('scroll', update);
  if (viewport) update();

  const blocked = [];
  for (let el = box; el !== sheet; el = el.parentElement) {
    for (const sibling of el.parentElement.children) {
      if (sibling === el || sibling.inert) continue;
      sibling.inert = true;
      blocked.push(sibling);
    }
  }

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let motion, exit;
  const stopMotion = () => { motion?.cancel(); motion = null; };
  const onPreferenceChange = () => {
    if (!reduced.matches) return;
    if (exit) exit();
    else stopMotion();
  };
  reduced.addEventListener('change', onPreferenceChange);
  if (animate && !reduced.matches && panel.animate) {
    motion = animateDrawer(panel, offscreen, 'none', enterDuration, stopMotion);
  }

  return {
    get exiting() { return !!exit; },
    focus(control) { control?.focus({ preventScroll: true }); },
    dismiss(event, close) {
      if (exit) return;
      if (!event.detail || reduced.matches || !panel.animate) { close(); return; }
      const { transform } = getComputedStyle(panel);
      stopMotion();
      box.setAttribute('data-picker-exiting', '');
      exit = close;
      motion = animateDrawer(panel, transform, offscreen, exitDuration, close);
    },
    release() {
      stopMotion();
      exit = null;
      reduced.removeEventListener('change', onPreferenceChange);
      box.removeAttribute('data-mobile-picker');
      box.removeAttribute('data-picker-exiting');
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      box.style.removeProperty('--picker-top');
      box.style.removeProperty('--picker-height');
      for (const sibling of blocked) sibling.inert = false;
    },
  };
}
