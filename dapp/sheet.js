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

const flickWindow = 100, flickSpeed = .24;
const drawerControls = 'button, a, input, textarea, select, label, summary, [contenteditable], [role="button"], [role="slider"]';

function mountDrawerDrag(panel, head, { canStart, reduced, onRelease }) {
  const doc = panel.ownerDocument;
  const handle = doc.createElement('div');
  handle.className = 'mobile-drawer-handle';
  handle.setAttribute('aria-hidden', 'true');
  head.prepend(handle);
  let drag;

  function reset() {
    if (!drag) return;
    const { pointerId } = drag;
    drag = null;
    panel.style.removeProperty('transform');
    if (pointerId != null && panel.hasPointerCapture(pointerId)) panel.releasePointerCapture(pointerId);
  }

  function start(event, point, touchId = null) {
    if (drag || !canStart() || event.target.closest(drawerControls) || doc.getSelection()?.isCollapsed === false) return;
    if (event.target === panel) {
      const box = panel.getBoundingClientRect();
      if (point.clientY < box.top || point.clientY >= box.bottom ||
          point.clientX < box.left || point.clientX >= box.right) return;
    }
    drag = {
      target: event.target, fromHeader: head.contains(event.target),
      pointerId: touchId == null ? event.pointerId : null, touchId,
      x: point.clientX, y: point.clientY, height: panel.offsetHeight, distance: 0,
      samples: [{ time: event.timeStamp, y: point.clientY }],
    };
  }

  function move(event, point) {
    const x = Math.abs(point.clientX - drag.x), y = point.clientY - drag.y;
    if (!drag.started) {
      // Touch direction has to be decided before the browser claims the scroll.
      const slop = drag.touchId == null ? 4 : 0;
      if (Math.max(x, Math.abs(y)) <= slop) return;
      if (x >= y || (!drag.fromHeader && contentIsScrolled(drag.target))) {
        reset();
        return;
      }
      drag.started = true;
      if (drag.pointerId != null) panel.setPointerCapture(drag.pointerId);
    }
    if (event.cancelable) event.preventDefault();
    const { samples } = drag;
    samples.push({ time: event.timeStamp, y: point.clientY });
    while (samples.length > 2 && event.timeStamp - samples[0].time > flickWindow) samples.shift();
    drag.distance = Math.min(drag.height, Math.max(0, y));
    if (!reduced.matches && panel.animate) panel.style.transform = `translateY(${drag.distance}px)`;
  }

  function contentIsScrolled(target) {
    for (let el = target; el && el !== panel.parentElement; el = el.parentElement) {
      if (el.scrollTop > 1) return true;
    }
    return false;
  }

  function finish(event, released) {
    const { distance, fromHeader, samples } = drag;
    const first = samples[0], last = samples.at(-1);
    // Count the motion just before release. Holding briefly after a pull is not a flick.
    const recent = event.timeStamp - last.time <= flickWindow;
    // A short touch flick can arrive as one move after the browser's touch slop.
    const elapsed = last.time - first.time;
    const interval = samples.length === 2 && elapsed > flickWindow ? 40 : elapsed;
    const speed = (last.y - first.y) / Math.max(1, interval);
    const flick = recent && distance >= (fromHeader ? 10 : 16) && speed >= flickSpeed;
    const pull = distance >= (fromHeader ? 28 : 48);
    const dismiss = released && (pull || flick);
    reset();
    if (distance) onRelease(dismiss, `translateY(${distance}px)`);
  }

  // Mouse and pen use pointer capture. Touch only claims a downward move from
  // the top of the scrollable content, leaving other moves to native scrolling.
  panel.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || !event.isPrimary || event.button !== 0) return;
    start(event, event);
    if (drag?.pointerId === event.pointerId) event.preventDefault();
  });
  panel.addEventListener('pointermove', (event) => {
    if (event.pointerId === drag?.pointerId) move(event, event);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    panel.addEventListener(type, (event) => {
      if (event.pointerId === drag?.pointerId) finish(event, type === 'pointerup');
    });
  }
  panel.addEventListener('pointerleave', (event) => {
    if (event.pointerId === drag?.pointerId && !drag.started) reset();
  });
  panel.addEventListener('touchstart', (event) => {
    if (event.touches.length === 1) {
      const point = event.touches[0];
      start(event, point, point.identifier);
    } else if (drag?.touchId != null) {
      finish(event, false);
    }
  }, { passive: true });
  panel.addEventListener('touchmove', (event) => {
    if (drag?.touchId == null) return;
    const point = Array.from(event.changedTouches).find((touch) => touch.identifier === drag.touchId);
    if (!point) return;
    if (!event.cancelable && !drag.fromHeader) { finish(event, false); return; }
    move(event, point);
  }, { passive: false });
  for (const type of ['touchend', 'touchcancel']) {
    panel.addEventListener(type, (event) => {
      if (drag?.touchId != null && Array.from(event.changedTouches).some((touch) => touch.identifier === drag.touchId)) {
        finish(event, type === 'touchend');
      }
    });
  }
  return reset;
}

export function mountSheet(dialog, { dismissOnBackdrop = false, slide = false, beforeOpen, onClose, canRestoreFocus } = {}) {
  const doc = dialog.ownerDocument;
  const reduced = slide && doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
  const phone = slide && doc.defaultView.matchMedia('(max-width: 640px)');
  let opener, motion;
  let slideOpen = false;

  function stopMotion() {
    resetDrag?.();
    motion?.cancel();
    motion = null;
    dialog.removeAttribute('data-sheet-exiting');
  }

  function move(from, to, duration, done) {
    motion = animateDrawer(dialog, from, to, duration, done);
  }

  function dismiss(pointer, from) {
    if (dialog.hasAttribute('data-sheet-exiting')) return;
    if (!pointer || reduced?.matches !== false || (!slideOpen && (!from || !dialog.animate))) { close(); return; }
    const transform = from ?? doc.defaultView.getComputedStyle(dialog).transform;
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

  const resetDrag = slide ? mountDrawerDrag(dialog, dialog.querySelector('.mobile-drawer-head'), {
    canStart: () => phone.matches && dialog.open && !motion && !dialog.querySelector('[data-mobile-picker]'),
    reduced,
    onRelease(dismissed, from) {
      if (dismissed) dismiss(true, from);
      else if (!reduced.matches && dialog.animate) move(from, 'none', exitDuration, stopMotion);
    },
  }) : null;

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
export function mountMobilePicker(box, { animate = false, onDismiss } = {}) {
  const sheet = box.closest('#mobile-transaction[open]');
  if (!sheet) return null;

  // A transformed dialog would become the containing block for the fixed picker.
  sheetEntries.get(sheet)?.();
  const panel = box.querySelector('.pk-s');
  panel.classList.add('mobile-drawer');
  panel.dataset.drawerHeight = 'tall';
  const head = panel.querySelector('.pk-h');
  head.classList.add('mobile-drawer-head');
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
  const stopMotion = () => { resetDrag(); motion?.cancel(); motion = null; };
  function dismiss(pointer, close, from) {
    if (exit) return;
    if (!pointer || reduced.matches || !panel.animate) { close(); return; }
    const transform = from ?? getComputedStyle(panel).transform;
    stopMotion();
    box.setAttribute('data-picker-exiting', '');
    exit = close;
    motion = animateDrawer(panel, transform, offscreen, exitDuration, close);
  }
  const resetDrag = mountDrawerDrag(panel, head, {
    canStart: () => !!onDismiss && !motion && !exit,
    reduced,
    onRelease(dismissed, from) {
      if (dismissed) dismiss(true, onDismiss, from);
      else if (!reduced.matches && panel.animate) motion = animateDrawer(panel, from, 'none', exitDuration, stopMotion);
    },
  });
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
    dismiss(event, close) { dismiss(event.detail > 0, close); },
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
