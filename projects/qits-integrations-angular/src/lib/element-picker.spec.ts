import { pickElement } from './element-picker';

/**
 * The picker is pure event wiring (no layout math on the resolve path), so jsdom is enough — the
 * frozen-styles round-trip lives in document-freeze's browser spec.
 */
describe('pickElement', () => {
  let target: HTMLElement;
  let sibling: HTMLElement;

  beforeEach(() => {
    target = document.createElement('button');
    target.textContent = 'pick me';
    sibling = document.createElement('a');
    sibling.setAttribute('href', '#should-not-navigate');
    sibling.textContent = 'link target';
    document.body.append(target, sibling);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    target.remove();
    sibling.remove();
    document.querySelectorAll('[data-qits-pick-overlay]').forEach((n) => n.remove());
  });

  function click(el: Element): MouseEvent {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event;
  }

  function makeTouchEvent(
    type: 'touchstart' | 'touchmove' | 'touchend',
    clientX: number,
    clientY: number,
  ): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const touch = { clientX, clientY } as Touch;
    Object.defineProperty(event, 'touches', {
      value: type === 'touchend' ? [] : [touch],
    });
    Object.defineProperty(event, 'changedTouches', {
      value: [touch],
    });
    return event;
  }

  it('resolves the clicked element and tears down its chrome', async () => {
    const pending = pickElement(document);
    expect(document.querySelectorAll('[data-qits-pick-overlay]').length).toBe(2); // overlay + hint

    click(target);
    expect(await pending).toBe(target);
    expect(document.querySelectorAll('[data-qits-pick-overlay]').length).toBe(0);
  });

  it('renders a custom hint when supplied', async () => {
    const pending = pickElement(document, { hint: 'Tap or click an element to send to an agent' });
    const overlays = document.querySelectorAll('[data-qits-pick-overlay]');
    expect(overlays[1].textContent).toContain('Tap or click an element to send to an agent');

    click(target);
    expect(await pending).toBe(target);
  });

  it('cancels to undefined on Escape', async () => {
    const pending = pickElement(document);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(await pending).toBeUndefined();
    expect(document.querySelectorAll('[data-qits-pick-overlay]').length).toBe(0);
  });

  it('cancels to undefined on right-click', async () => {
    const pending = pickElement(document);
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(await pending).toBeUndefined();
    expect(document.querySelectorAll('[data-qits-pick-overlay]').length).toBe(0);
  });

  it('cancels to undefined when the hint Cancel button is clicked or tapped', async () => {
    const pendingClick = pickElement(document);
    const cancelBtn = document.querySelector<HTMLButtonElement>('[data-qits-pick-cancel]')!;
    expect(cancelBtn).not.toBeNull();
    click(cancelBtn);
    expect(await pendingClick).toBeUndefined();
    expect(document.querySelectorAll('[data-qits-pick-overlay]').length).toBe(0);

    const pendingTouch = pickElement(document);
    const cancelBtnTouch = document.querySelector<HTMLButtonElement>('[data-qits-pick-cancel]')!;
    const touchStart = makeTouchEvent('touchstart', 0, 0);
    cancelBtnTouch.dispatchEvent(touchStart);
    expect(touchStart.defaultPrevented).toBe(true);
    expect(await pendingTouch).toBeUndefined();
    expect(document.querySelectorAll('[data-qits-pick-overlay]').length).toBe(0);
  });

  it('ignores clicks on its own overlay chrome (outside Cancel), then resolves the next real pick', async () => {
    const pending = pickElement(document);
    const hint = document.querySelectorAll('[data-qits-pick-overlay]')[1];

    const swallowed = click(hint);
    expect(swallowed.defaultPrevented).toBe(true);
    click(target);

    expect(await pending).toBe(target);
  });

  it('suppresses pointerdown, mousedown, pointerup, mouseup, auxclick, and click so host handlers never run', async () => {
    const events = [
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'auxclick',
      'click',
    ] as const;
    const elementSpies = Object.fromEntries(events.map((type) => [type, vi.fn()]));
    const docSpies = Object.fromEntries(events.map((type) => [type, vi.fn()]));
    for (const type of events) {
      sibling.addEventListener(type, elementSpies[type]);
      document.addEventListener(type, docSpies[type]);
    }

    try {
      const pending = pickElement(document);
      const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
      const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      const pointerUp = new Event('pointerup', { bubbles: true, cancelable: true });
      const mouseUp = new MouseEvent('mouseup', { bubbles: true, cancelable: true });
      const auxClick = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
      sibling.dispatchEvent(pointerDown);
      sibling.dispatchEvent(mouseDown);
      sibling.dispatchEvent(pointerUp);
      sibling.dispatchEvent(mouseUp);
      sibling.dispatchEvent(auxClick);
      const clickEvent = click(sibling);

      expect(await pending).toBe(sibling);
      expect(pointerDown.defaultPrevented).toBe(true);
      expect(mouseDown.defaultPrevented).toBe(true);
      expect(pointerUp.defaultPrevented).toBe(true);
      expect(mouseUp.defaultPrevented).toBe(true);
      expect(auxClick.defaultPrevented).toBe(true);
      expect(clickEvent.defaultPrevented).toBe(true);
      for (const type of events) {
        expect(elementSpies[type], `element ${type}`).not.toHaveBeenCalled();
        expect(docSpies[type], `document ${type}`).not.toHaveBeenCalled();
      }

      // After finish(), capture listeners are removed and normal events reach the document again.
      const afterPointerUp = new Event('pointerup', { bubbles: true, cancelable: true });
      const afterMouseUp = new MouseEvent('mouseup', { bubbles: true, cancelable: true });
      const afterAuxClick = new MouseEvent('auxclick', {
        bubbles: true,
        cancelable: true,
        button: 1,
      });
      sibling.dispatchEvent(afterPointerUp);
      sibling.dispatchEvent(afterMouseUp);
      sibling.dispatchEvent(afterAuxClick);
      expect(docSpies['pointerup']).toHaveBeenCalledTimes(1);
      expect(docSpies['mouseup']).toHaveBeenCalledTimes(1);
      expect(docSpies['auxclick']).toHaveBeenCalledTimes(1);
    } finally {
      for (const type of events) {
        sibling.removeEventListener(type, elementSpies[type]);
        document.removeEventListener(type, docSpies[type]);
      }
    }
  });

  it('suppresses host pointer/mouse/click events on picker Cancel without preventing pointerdown click synthesis', async () => {
    const events = [
      'pointerdown',
      'mousedown',
      'pointerup',
      'mouseup',
      'auxclick',
      'click',
    ] as const;
    const docSpies = Object.fromEntries(events.map((type) => [type, vi.fn()]));
    for (const type of events) {
      document.addEventListener(type, docSpies[type]);
    }

    try {
      const pending = pickElement(document);
      const cancelBtn = document.querySelector<HTMLButtonElement>('[data-qits-pick-cancel]')!;
      expect(cancelBtn).not.toBeNull();

      const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
      const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      const pointerUp = new Event('pointerup', { bubbles: true, cancelable: true });
      const mouseUp = new MouseEvent('mouseup', { bubbles: true, cancelable: true });
      const auxClick = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });

      cancelBtn.dispatchEvent(pointerDown);
      cancelBtn.dispatchEvent(mouseDown);
      cancelBtn.dispatchEvent(pointerUp);
      cancelBtn.dispatchEvent(mouseUp);
      cancelBtn.dispatchEvent(auxClick);
      const clickEvent = click(cancelBtn);

      expect(await pending).toBeUndefined();
      // pointerdown stops propagation without preventDefault so browser click synthesis on Cancel stays intact.
      expect(pointerDown.defaultPrevented).toBe(false);
      // mousedown calls preventDefault so Cancel never steals focus from a host input/trigger.
      expect(mouseDown.defaultPrevented).toBe(true);
      expect(pointerUp.defaultPrevented).toBe(true);
      expect(mouseUp.defaultPrevented).toBe(true);
      expect(auxClick.defaultPrevented).toBe(true);
      expect(clickEvent.defaultPrevented).toBe(true);
      for (const type of events) {
        expect(docSpies[type], `document ${type}`).not.toHaveBeenCalled();
      }
      expect(document.querySelectorAll('[data-qits-pick-overlay]').length).toBe(0);
    } finally {
      for (const type of events) {
        document.removeEventListener(type, docSpies[type]);
      }
    }
  });

  it('supports touch tap + touchmove (elementFromPoint) + touchend without click-through', async () => {
    const onClick = vi.fn();
    const onTouchStart = vi.fn();
    const onTouchEnd = vi.fn();
    sibling.addEventListener('click', onClick);
    sibling.addEventListener('touchstart', onTouchStart);
    sibling.addEventListener('touchend', onTouchEnd);

    const origElementFromPoint = document.elementFromPoint;
    const elementFromPoint = vi.fn((x: number, y: number) => {
      if (x === 50 && y === 60) {
        return sibling;
      }
      return target;
    });
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      writable: true,
      value: elementFromPoint,
    });

    try {
      const pending = pickElement(document);
      const start = makeTouchEvent('touchstart', 10, 10);
      target.dispatchEvent(start);
      expect(start.defaultPrevented).toBe(true);

      const move = makeTouchEvent('touchmove', 50, 60);
      target.dispatchEvent(move);
      expect(move.defaultPrevented).toBe(true);
      expect(elementFromPoint).toHaveBeenCalledWith(50, 60);

      const end = makeTouchEvent('touchend', 50, 60);
      target.dispatchEvent(end);
      expect(end.defaultPrevented).toBe(true);

      expect(await pending).toBe(sibling);
      expect(onTouchStart).not.toHaveBeenCalled();
      expect(onTouchEnd).not.toHaveBeenCalled();
      expect(onClick).not.toHaveBeenCalled();
      expect(document.querySelectorAll('[data-qits-pick-overlay]').length).toBe(0);
    } finally {
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        writable: true,
        value: origElementFromPoint,
      });
    }
  });

  it('swallows a touch gesture that ends over the hint banner instead of picking an element', async () => {
    const origElementFromPoint = document.elementFromPoint;
    const pending = pickElement(document);
    const hint = document.querySelectorAll('[data-qits-pick-overlay]')[1];
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      writable: true,
      value: (x: number) => (x === 100 ? hint : target),
    });

    try {
      target.dispatchEvent(makeTouchEvent('touchstart', 10, 10));
      target.dispatchEvent(makeTouchEvent('touchmove', 100, 10));
      target.dispatchEvent(makeTouchEvent('touchend', 100, 10));

      // Still armed: a subsequent real pick resolves.
      expect(document.querySelectorAll('[data-qits-pick-overlay]').length).toBe(2);
      click(target);
      expect(await pending).toBe(target);
    } finally {
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        writable: true,
        value: origElementFromPoint,
      });
    }
  });

  it('resolves undefined when the document has no rendering context', async () => {
    const xml = document.implementation.createDocument(null, 'root', null);
    expect(await pickElement(xml)).toBeUndefined();
  });

  it('picks [data-qits-pickable] descendants nested inside [data-qits-pick-overlay], suppresses their clicks, and keeps overlay chrome & nested overlays unpickable (qits-6202)', async () => {
    const host = document.createElement('div');
    host.setAttribute('data-qits-pick-overlay', '');

    const dockBtn = document.createElement('button');
    dockBtn.textContent = 'Dock';

    const popover = document.createElement('div');
    popover.setAttribute('data-qits-pickable', '');

    const rowBtn = document.createElement('button');
    rowBtn.textContent = 'Agent Row';
    rowBtn.getBoundingClientRect = () =>
      ({
        left: 20,
        top: 40,
        right: 220,
        bottom: 80,
        width: 200,
        height: 40,
        x: 20,
        y: 40,
        toJSON: () => ({}),
      }) as DOMRect;

    const nestedOverlay = document.createElement('div');
    nestedOverlay.setAttribute('data-qits-pick-overlay', '');
    const nestedOverlayBtn = document.createElement('button');
    nestedOverlayBtn.textContent = 'Nested Dialog';
    nestedOverlay.appendChild(nestedOverlayBtn);

    popover.append(rowBtn, nestedOverlay);
    host.append(dockBtn, popover);
    document.body.appendChild(host);

    const rowClickSpy = vi.fn();
    rowBtn.addEventListener('click', rowClickSpy);

    try {
      const pending = pickElement(document);
      const pickerChrome = Array.from(
        document.querySelectorAll<HTMLElement>('body > [data-qits-pick-overlay]'),
      );
      // Picker overlay + hint are appended after `host`.
      const highlightEl = pickerChrome[pickerChrome.length - 2];
      const hintEl = pickerChrome[pickerChrome.length - 1];

      // Hovering dock button (inside overlay, outside pickable) hides highlight; clicking it does not pick.
      dockBtn.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      expect(highlightEl.style.display).toBe('none');
      const dockClick = click(dockBtn);
      expect(dockClick.defaultPrevented).toBe(true);

      // Hovering nested [data-qits-pick-overlay] inside [data-qits-pickable] hides highlight; clicking it does not pick.
      nestedOverlayBtn.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      expect(highlightEl.style.display).toBe('none');
      const nestedClick = click(nestedOverlayBtn);
      expect(nestedClick.defaultPrevented).toBe(true);

      // Picker's own hint and highlight cannot be picked.
      expect(click(hintEl).defaultPrevented).toBe(true);
      expect(click(highlightEl).defaultPrevented).toBe(true);

      // Hovering the row inside [data-qits-pickable] positions the highlight overlay onto it.
      rowBtn.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      expect(highlightEl.style.display).toBe('block');
      expect(highlightEl.style.left).toBe('20px');
      expect(highlightEl.style.top).toBe('40px');
      expect(highlightEl.style.width).toBe('200px');
      expect(highlightEl.style.height).toBe('40px');

      // Clicking the row resolves it and suppresses its own click handler.
      const rowClick = click(rowBtn);
      expect(rowClick.defaultPrevented).toBe(true);
      expect(await pending).toBe(rowBtn);
      expect(rowClickSpy).not.toHaveBeenCalled();
    } finally {
      rowBtn.removeEventListener('click', rowClickSpy);
      host.remove();
    }
  });
});
