export interface PickElementOptions {
  /** Custom prompt shown in the bottom hint banner while picking. */
  hint?: string;
}

const DEFAULT_HINT = 'Tap or click an element to capture';

/**
 * The in-app element picker for the capture button — a single-shot analogue of the qits webui's
 * cross-iframe `DomPicker`, but operating on the app's OWN document (same realm, so ordinary code
 * on real nodes; no `contentDocument` hop). Arming shows a `pointer-events: none` highlight
 * overlay that tracks the hovered or touched element and a hint banner with a clickable/tappable
 * Cancel button; capture-phase listeners keep pointer, mouse, touch, and click events from
 * reaching the app (no navigation, no button handler, no focus stealing). The first pick resolves
 * the chosen element; Cancel, Escape, or a right-click cancels and resolves `undefined`.
 *
 * The overlay and hint are marked `data-qits-pick-overlay` — the same convention the capture
 * button's host carries — so the freeze that follows drops them, and so taps/clicks on the
 * picker's own chrome (or the still-mounted capture button) are ignored rather than mistaken for
 * a pick.
 */
export function pickElement(
  doc: Document,
  options?: PickElementOptions,
): Promise<Element | undefined> {
  const view = doc.defaultView;
  if (!view || !doc.body) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    let finished = false;
    let touchActive = false;
    let highlighted: Element | null = null;

    const overlay = doc.createElement('div');
    overlay.setAttribute('data-qits-pick-overlay', '');
    Object.assign(overlay.style, {
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: '2147483646',
      outline: '2px solid #3b82f6',
      background: 'rgba(59, 130, 246, 0.15)',
      display: 'none',
    });

    const hint = doc.createElement('div');
    hint.setAttribute('data-qits-pick-overlay', '');
    Object.assign(hint.style, {
      position: 'fixed',
      pointerEvents: 'auto',
      zIndex: '2147483647',
      left: '50%',
      bottom: '16px',
      transform: 'translateX(-50%)',
      background: '#1f2937',
      color: '#f9fafb',
      padding: '8px 10px 8px 14px',
      borderRadius: '8px',
      font: '13px/1.3 system-ui, sans-serif',
      boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)',
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      maxWidth: 'calc(100vw - 32px)',
      boxSizing: 'border-box',
    });

    const hintText = doc.createElement('span');
    hintText.textContent = options?.hint ?? DEFAULT_HINT;

    const cancelButton = doc.createElement('button');
    cancelButton.type = 'button';
    cancelButton.textContent = 'Cancel';
    cancelButton.setAttribute('data-qits-pick-cancel', '');
    Object.assign(cancelButton.style, {
      pointerEvents: 'auto',
      border: '1px solid #4b5563',
      borderRadius: '6px',
      background: '#374151',
      color: '#f9fafb',
      padding: '4px 10px',
      font: '12px/1.2 system-ui, sans-serif',
      fontWeight: '500',
      cursor: 'pointer',
      flexShrink: '0',
    });

    hint.append(hintText, cancelButton);
    doc.body.append(overlay, hint);

    const isCancel = (target: EventTarget | null): boolean => {
      const el = asElement(target);
      return el !== null && (el === cancelButton || cancelButton.contains(el));
    };

    const highlight = (target: Element | null): void => {
      highlighted = target;
      if (!target) {
        overlay.style.display = 'none';
        return;
      }
      const rect = target.getBoundingClientRect();
      Object.assign(overlay.style, {
        display: 'block',
        left: rect.left + 'px',
        top: rect.top + 'px',
        width: rect.width + 'px',
        height: rect.height + 'px',
      });
    };

    const finish = (picked: Element | undefined): void => {
      if (finished) {
        return;
      }
      finished = true;
      doc.removeEventListener('mousemove', onMouseMove, true);
      doc.removeEventListener('pointermove', onPointerMove, true);
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('pointerup', onSuppress, true);
      doc.removeEventListener('mousedown', onMouseDown, true);
      doc.removeEventListener('mouseup', onSuppress, true);
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('auxclick', onSuppress, true);
      doc.removeEventListener('touchstart', onTouchStart, true);
      doc.removeEventListener('touchmove', onTouchMove, true);
      doc.removeEventListener('touchend', onTouchEnd, true);
      doc.removeEventListener('touchcancel', onTouchCancel, true);
      doc.removeEventListener('contextmenu', onContextMenu, true);
      doc.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      hint.remove();
      resolve(picked);
    };

    const onMouseMove = (event: MouseEvent): void => {
      highlight(pickable(event.target));
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') {
        return;
      }
      highlight(pickable(event.target));
    };

    const onPointerDown = (event: Event): void => {
      // On Cancel, stop propagation so host document:pointerdown listeners never see the press,
      // without preventDefault() so click synthesis on Cancel stays intact.
      if (isCancel(event.target)) {
        stopPropagationOnly(event);
        return;
      }
      stop(event);
    };

    const onMouseDown = (event: Event): void => {
      // Suppress propagation and default focus transfer everywhere (including Cancel); Cancel
      // still receives click so onClick cancels cleanly without blurring host inputs or triggers.
      stop(event);
    };

    const onSuppress = (event: Event): void => {
      stop(event);
    };

    const onClick = (event: MouseEvent): void => {
      if (isCancel(event.target)) {
        stop(event);
        finish(undefined);
        return;
      }
      // Clicks on the picker's own chrome / the capture button are swallowed, not picks.
      if (isOverlay(event.target)) {
        stop(event);
        return;
      }
      const target = pickable(event.target);
      if (!target) {
        return;
      }
      stop(event); // the pick must not reach the app
      finish(target);
    };

    const elementAtTouch = (touch: Touch | undefined): Element | null => {
      if (!touch || typeof doc.elementFromPoint !== 'function') {
        return null;
      }
      return doc.elementFromPoint(touch.clientX, touch.clientY);
    };

    const onTouchStart = (event: TouchEvent): void => {
      const touch = event.touches?.[0];
      const hit = elementAtTouch(touch);
      if (isCancel(event.target) || isCancel(hit)) {
        stop(event);
        finish(undefined);
        return;
      }
      stop(event);
      if (isOverlay(event.target) || isOverlay(hit)) {
        touchActive = false;
        highlight(null);
        return;
      }
      touchActive = true;
      highlight(pickable(hit) ?? pickable(event.target));
    };

    const onTouchMove = (event: TouchEvent): void => {
      stop(event);
      const touch = event.touches?.[0];
      if (touch && typeof doc.elementFromPoint === 'function') {
        const hit = doc.elementFromPoint(touch.clientX, touch.clientY);
        highlight(pickable(hit));
        return;
      }
      highlight(pickable(event.target));
    };

    const onTouchEnd = (event: TouchEvent): void => {
      const touch = event.changedTouches?.[0];
      const hit = elementAtTouch(touch);
      if (isCancel(event.target) || isCancel(hit)) {
        stop(event);
        finish(undefined);
        return;
      }
      stop(event);
      if (touchActive) {
        touchActive = false;
        const picked = highlighted;
        if (picked) {
          finish(picked);
        }
        return;
      }
      if (isOverlay(event.target) || isOverlay(hit)) {
        return;
      }
      const picked = pickable(hit) ?? pickable(event.target);
      if (picked) {
        finish(picked);
      }
    };

    const onTouchCancel = (event: TouchEvent): void => {
      stop(event);
      touchActive = false;
      highlight(null);
    };

    // A right-click would open the native context menu over the pick — cancel instead.
    const onContextMenu = (event: Event): void => {
      stop(event);
      finish(undefined);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        stop(event);
        finish(undefined);
      }
    };

    doc.addEventListener('mousemove', onMouseMove, true);
    doc.addEventListener('pointermove', onPointerMove, true);
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('pointerup', onSuppress, true);
    doc.addEventListener('mousedown', onMouseDown, true);
    doc.addEventListener('mouseup', onSuppress, true);
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('auxclick', onSuppress, true);
    doc.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });
    doc.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    doc.addEventListener('touchend', onTouchEnd, { capture: true, passive: false });
    doc.addEventListener('touchcancel', onTouchCancel, { capture: true, passive: false });
    doc.addEventListener('contextmenu', onContextMenu, true);
    doc.addEventListener('keydown', onKeyDown, true);
  });
}

function stop(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function stopPropagationOnly(event: Event): void {
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function asElement(target: EventTarget | null): Element | null {
  if (!target) {
    return null;
  }
  const node = target as Node;
  if (node.nodeType === Node.ELEMENT_NODE) {
    return node as Element;
  }
  if (node.nodeType === Node.TEXT_NODE) {
    return node.parentElement;
  }
  return null;
}

/** The event target as an element, or null when it is not one (document, overlay chrome, …). */
function pickable(target: EventTarget | null): Element | null {
  const element = asElement(target);
  return element && !isOverlay(element) ? element : null;
}

/**
 * True when the element sits within unpickable overlay chrome (the picker's own chrome, dock
 * buttons, or modal dialogs) rather than a pickable popover nested inside it.
 */
function isOverlay(target: EventTarget | null): boolean {
  const element = asElement(target);
  const nearest = element?.closest('[data-qits-pick-overlay], [data-qits-pickable]') ?? null;
  return nearest !== null && nearest.hasAttribute('data-qits-pick-overlay');
}
