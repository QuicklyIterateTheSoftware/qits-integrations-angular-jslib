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

  it('suppresses pointerdown, mousedown, and click so underlying link/button handlers never run', async () => {
    const onPointerDown = vi.fn();
    const onMouseDown = vi.fn();
    const onClick = vi.fn();
    sibling.addEventListener('pointerdown', onPointerDown);
    sibling.addEventListener('mousedown', onMouseDown);
    sibling.addEventListener('click', onClick);

    const pending = pickElement(document);
    const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    sibling.dispatchEvent(pointerDown);
    sibling.dispatchEvent(mouseDown);
    const clickEvent = click(sibling);

    expect(await pending).toBe(sibling);
    expect(pointerDown.defaultPrevented).toBe(true);
    expect(mouseDown.defaultPrevented).toBe(true);
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(onPointerDown).not.toHaveBeenCalled();
    expect(onMouseDown).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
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
});
