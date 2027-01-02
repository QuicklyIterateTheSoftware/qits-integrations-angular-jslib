/**
 * The nearest ancestor of `el` that may scroll it vertically (`overflow-y` `auto` or `scroll`), or
 * the document's root element when none does. Whether it overflows now does not count: what sizes
 * itself to the pane (the terminal's screen) would otherwise flip between two panes as it grows.
 * The root element stands for the window: its `scrollTop`, `scrollBy` and `clientHeight` are the
 * window's.
 */
export function scrollPane(el: Element): HTMLElement {
  const view = el.ownerDocument.defaultView;
  for (let node = el.parentElement; node && view; node = node.parentElement) {
    const { overflowY } = view.getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return el.ownerDocument.documentElement;
}
