import { DATA_QITS_CAPTURE_REDACT, freezeDocument, freezeElement } from './document-freeze';

/**
 * Style freezing needs a real layout engine (jsdom computes no styles), so this runs in Vitest
 * browser mode. A same-origin `srcdoc` iframe stands in for the captured app document.
 */

function frameWith(html: string): Promise<HTMLIFrameElement> {
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.style.width = '600px';
    iframe.style.height = '400px';
    const onLoad = () => {
      if (iframe.contentDocument?.body?.childElementCount) {
        iframe.removeEventListener('load', onLoad);
        resolve(iframe);
      }
    };
    iframe.addEventListener('load', onLoad);
    iframe.srcdoc = html;
    document.body.appendChild(iframe);
  });
}

describe('freezeDocument', () => {
  afterEach(() => {
    document.querySelectorAll('iframe').forEach((f) => f.remove());
  });

  it('round-trips: the frozen page renders alike after its stylesheets are removed', async () => {
    const iframe = await frameWith(
      '<style>button { color: rgb(255, 0, 0); } span { font-weight: 700; }</style>' +
        '<div><button>Go <span>now</span></button></div>',
    );

    const frozen = freezeDocument(iframe.contentDocument!)!;
    expect(frozen.truncated).toBe(false);
    expect(frozen.bytes).toBe(new TextEncoder().encode(frozen.html).length);

    const rendered = await frameWith(frozen.html);
    const doc = rendered.contentDocument!;
    doc.querySelectorAll('style, link[rel="stylesheet"]').forEach((s) => s.remove());
    const view = doc.defaultView!;
    expect(view.getComputedStyle(doc.querySelector('button')!).color).toBe('rgb(255, 0, 0)');
    expect(view.getComputedStyle(doc.querySelector('span')!).fontWeight).toBe('700');
  });

  it('omits properties left at their UA default', async () => {
    const iframe = await frameWith('<style>p { color: rgb(255, 0, 0); }</style><p>plain</p>');
    const frozen = freezeDocument(iframe.contentDocument!)!;
    expect(frozen.html).not.toContain('display: block');
    expect(frozen.html).toContain('color: rgb(255, 0, 0)');
  });

  it('records scroll positions as attributes — a frozen DOM renders at scroll zero', async () => {
    const iframe = await frameWith(
      '<div id="scroller" style="height: 50px; width: 50px; overflow: scroll">' +
        '<div style="height: 500px; width: 500px">tall</div></div>',
    );
    const scroller = iframe.contentDocument!.getElementById('scroller')!;
    scroller.scrollTop = 120;
    scroller.scrollLeft = 40;

    const frozen = freezeDocument(iframe.contentDocument!)!;
    expect(frozen.html).toContain('data-qits-scroll-top="120"');
    expect(frozen.html).toContain('data-qits-scroll-left="40"');
  });

  it('reflects live form state into attributes', async () => {
    const iframe = await frameWith(
      '<input id="name"><input id="check" type="checkbox">' +
        '<textarea id="notes"></textarea>' +
        '<select id="pick"><option value="a">a</option><option value="b">b</option></select>',
    );
    const doc = iframe.contentDocument!;
    (doc.getElementById('name') as HTMLInputElement).value = 'anna';
    (doc.getElementById('check') as HTMLInputElement).checked = true;
    (doc.getElementById('notes') as HTMLTextAreaElement).value = 'typed text';
    (doc.getElementById('pick') as HTMLSelectElement).value = 'b';

    const frozen = freezeDocument(doc)!;
    expect(frozen.html).toContain('value="anna"');
    expect(frozen.html).toMatch(/<input[^>]*id="check"[^>]*checked/);
    expect(frozen.html).toMatch(/<textarea[^>]*>typed text<\/textarea>/);
    expect(frozen.html).toMatch(/<option[^>]*value="b"[^>]*selected/);
  });

  it('replaces a canvas with a data-URL image of its pixels', async () => {
    const iframe = await frameWith('<canvas id="c" width="10" height="10"></canvas>');
    const canvas = iframe.contentDocument!.getElementById('c') as HTMLCanvasElement;
    canvas.getContext('2d')!.fillRect(0, 0, 10, 10);

    const frozen = freezeDocument(iframe.contentDocument!)!;
    expect(frozen.html).not.toContain('<canvas');
    expect(frozen.html).toMatch(/<img[^>]*src="data:image\/png;base64,/);
  });

  it('drops scripts, pick overlays, and its own baseline iframe from the snapshot', async () => {
    const iframe = await frameWith(
      '<script>window.secret = 1;</script>' +
        '<div data-qits-pick-overlay="">overlay</div><p>content</p>',
    );

    const frozen = freezeDocument(iframe.contentDocument!)!;
    expect(frozen.html).not.toContain('<script');
    expect(frozen.html).not.toContain('data-qits-pick-overlay');
    expect(frozen.html).not.toContain('<iframe'); // the baseline iframe never leaks into its own snapshot
    expect(frozen.html).toContain('<p');
    // The captured document is left untouched (baseline iframe cleaned up).
    expect(iframe.contentDocument!.querySelector('iframe')).toBeNull();
  });

  it('truncates depth-first under a byte budget instead of failing', async () => {
    const items = Array.from({ length: 50 }, (_, i) => `<li>item number ${i}</li>`).join('');
    const iframe = await frameWith(`<ul>${items}</ul>`);

    const capped = freezeDocument(iframe.contentDocument!, { maxBytes: 500 })!;
    const uncapped = freezeDocument(iframe.contentDocument!)!;

    expect(capped.truncated).toBe(true);
    expect(uncapped.truncated).toBe(false);
    expect(capped.bytes).toBeLessThan(uncapped.bytes);
  });

  it('trims to the body — the head, its stylesheets and scripts, are dropped', async () => {
    const iframe = await frameWith(
      '<head><title>t</title><style>p { color: red }</style></head>' +
        '<body><p>content</p></body>',
    );
    const frozen = freezeDocument(iframe.contentDocument!)!;
    expect(frozen.html.startsWith('<!doctype html><body')).toBe(true);
    expect(frozen.html).not.toContain('<head');
    expect(frozen.html).not.toContain('<title');
    expect(frozen.html).not.toContain('<style');
    expect(frozen.html).toContain('<p');
  });

  it('freezes the picked element and its app-* component first with data-qits-picked="true" even under a tight budget', async () => {
    const filler = Array.from({ length: 60 }, (_, i) => `<li>before item number ${i}</li>`).join(
      '',
    );
    const iframe = await frameWith(
      `<ul>${filler}</ul><app-card><button id="target">Pick me</button></app-card>`,
    );
    const doc = iframe.contentDocument!;
    const button = doc.getElementById('target')!;

    const frozen = freezeDocument(doc, { maxBytes: 500, picked: button })!;
    expect(frozen.html.startsWith('<!doctype html><!-- qits-picked --><app-card')).toBe(true);
    expect(frozen.html).toContain('data-qits-picked="true"');
    expect(frozen.html).toContain('Pick me');
    // The picked element is preserved even though earlier page content exceeded the budget.
    expect(frozen.truncated).toBe(true);
  });

  it('includes surrounding page context after the picked subtree without duplicating it', async () => {
    const iframe = await frameWith(
      '<header>Top nav</header><app-card><button id="target">Go</button></app-card><footer>End</footer>',
    );
    const doc = iframe.contentDocument!;
    const button = doc.getElementById('target')!;

    const frozen = freezeDocument(doc, { picked: button })!;
    const pickedMarker = frozen.html.indexOf('<!-- qits-picked -->');
    const contextMarker = frozen.html.indexOf('<!-- qits-page-context -->');
    expect(pickedMarker).toBeGreaterThan(-1);
    expect(contextMarker).toBeGreaterThan(pickedMarker);
    const pickedSection = frozen.html.slice(pickedMarker, contextMarker);
    const contextSection = frozen.html.slice(contextMarker);
    expect(pickedSection).toContain('<app-card');
    expect(pickedSection).toContain('data-qits-picked="true"');
    expect(contextSection).toContain('Top nav');
    expect(contextSection).toContain('End');
    expect(contextSection).not.toContain('data-qits-picked="true"');
  });

  it('redacts elements marked with data-qits-capture-redact while preserving layout styles', async () => {
    const secret = ['join', 'cmd', 'alpha', '999'].join('-');
    const secretAttr = ['attr', 'secret', 'val'].join('-');
    const iframe = await frameWith(
      '<style>.box { color: rgb(255, 0, 0); }</style>' +
        `<div id="secret-box" class="box" title="${secretAttr}" data-join-line="${secretAttr}" ${DATA_QITS_CAPTURE_REDACT}>` +
        `<code>${secret}</code><button>Copy</button></div>` +
        '<p>public text</p>',
    );

    const frozen = freezeDocument(iframe.contentDocument!)!;
    expect(frozen.html).not.toContain(secret);
    expect(frozen.html).not.toContain(secretAttr);
    expect(frozen.html).not.toContain('<code');
    expect(frozen.html).not.toContain('<button');
    expect(frozen.html).not.toContain('id="secret-box"');
    expect(frozen.html).not.toContain('class="box"');
    expect(frozen.html).not.toContain('data-join-line');
    expect(frozen.html).toContain(`${DATA_QITS_CAPTURE_REDACT}=""`);
    expect(frozen.html).toContain('color: rgb(255, 0, 0)');
    expect(frozen.html).toContain('[redacted]');
    expect(frozen.html).toContain('public text');
  });

  it('redacts form inputs, textareas, checkboxes, and canvases marked with data-qits-capture-redact', async () => {
    const secretInput = ['input', 'secret', '111'].join('-');
    const secretNotes = ['notes', 'secret', '222'].join('-');
    const secretNested = ['nested', 'secret', '333'].join('-');
    const iframe = await frameWith(
      `<input id="sec-in" ${DATA_QITS_CAPTURE_REDACT}>` +
        `<input id="sec-chk" type="checkbox" ${DATA_QITS_CAPTURE_REDACT}>` +
        `<textarea id="sec-ta" ${DATA_QITS_CAPTURE_REDACT}></textarea>` +
        `<div ${DATA_QITS_CAPTURE_REDACT}><input id="sec-nested"></div>` +
        `<canvas id="sec-cv" width="10" height="10" ${DATA_QITS_CAPTURE_REDACT}></canvas>`,
    );
    const doc = iframe.contentDocument!;
    (doc.getElementById('sec-in') as HTMLInputElement).value = secretInput;
    (doc.getElementById('sec-chk') as HTMLInputElement).checked = true;
    (doc.getElementById('sec-ta') as HTMLTextAreaElement).value = secretNotes;
    (doc.getElementById('sec-nested') as HTMLInputElement).value = secretNested;
    (doc.getElementById('sec-cv') as HTMLCanvasElement).getContext('2d')!.fillRect(0, 0, 10, 10);

    const frozen = freezeDocument(doc)!;
    expect(frozen.html).not.toContain(secretInput);
    expect(frozen.html).not.toContain(secretNotes);
    expect(frozen.html).not.toContain(secretNested);
    expect(frozen.html).not.toContain('checked');
    expect(frozen.html).not.toContain('data:image/png');
    expect(frozen.html).toContain('value="[redacted]"');
    expect(frozen.html).toMatch(/<textarea[^>]*>\[redacted\]<\/textarea>/);
  });

  it('redacts when picking a descendant inside a redacted app-* component', async () => {
    const secret = ['picked', 'comp', 'secret'].join('-');
    const iframe = await frameWith(
      `<app-copy-text data-join-line="${secret}" ${DATA_QITS_CAPTURE_REDACT}>` +
        `<code id="target">${secret}</code></app-copy-text><p>visible</p>`,
    );
    const doc = iframe.contentDocument!;
    const target = doc.getElementById('target')!;

    const frozen = freezeDocument(doc, { picked: target })!;
    expect(frozen.html).not.toContain(secret);
    expect(frozen.html).not.toContain('<code');
    expect(frozen.html).toContain('[redacted]');
    expect(frozen.html).toContain('visible');
  });

  it('redacts when picking a descendant whose app-* component is inside a redacted ancestor', async () => {
    const secret = ['picked', 'ancestor', 'secret'].join('-');
    const iframe = await frameWith(
      `<div ${DATA_QITS_CAPTURE_REDACT}><app-copy-text>` +
        `<code id="target">${secret}</code></app-copy-text></div><p>visible</p>`,
    );
    const doc = iframe.contentDocument!;
    const target = doc.getElementById('target')!;

    const frozen = freezeDocument(doc, { picked: target })!;
    expect(frozen.html).not.toContain(secret);
    expect(frozen.html).not.toContain('<code');
    expect(frozen.html).toContain('[redacted]');
    expect(frozen.html).toContain('visible');
  });

  it('preserves zero border widths under Tailwind v4 preflight (* { border: 0 solid }) without phantom 3px borders or downward shift', async () => {
    const iframe = await frameWith(
      '<style>' +
        '*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }' +
        '#pinned { height: 46px; display: flex; align-items: center; background: rgb(248, 250, 252); color: rgb(17, 24, 39); border-bottom-width: 1px; border-bottom-color: rgb(226, 232, 240); }' +
        'nav ul { display: flex; list-style: none; }' +
        'a { display: inline-flex; align-items: center; padding: 0 12px; height: 32px; }' +
        '</style>' +
        '<div id="pinned"><nav><ul><li><a><span id="label">Refinement</span></a></li></ul></nav></div>',
    );
    const origDoc = iframe.contentDocument!;
    const origTop = origDoc.getElementById('label')!.getBoundingClientRect().top;

    const frozen = freezeDocument(origDoc)!;
    expect(frozen.html).toContain('border-top-width: 0px');
    expect(frozen.html).toContain('border-right-width: 0px');
    expect(frozen.html).toContain('border-left-width: 0px');

    const rendered = await frameWith(frozen.html);
    const doc = rendered.contentDocument!;
    doc.querySelectorAll('style, link[rel="stylesheet"]').forEach((s) => s.remove());
    const view = doc.defaultView!;
    for (const selector of ['#pinned', 'nav', 'ul', 'li', 'a', '#label']) {
      const style = view.getComputedStyle(doc.querySelector(selector)!);
      expect(style.borderTopWidth).toBe('0px');
      expect(style.borderRightWidth).toBe('0px');
      expect(style.borderLeftWidth).toBe('0px');
    }
    expect(view.getComputedStyle(doc.querySelector('#pinned')!).borderBottomWidth).toBe('1px');
    const renderedTop = doc.getElementById('label')!.getBoundingClientRect().top;
    expect(Math.abs(renderedTop - origTop)).toBeLessThanOrEqual(1);
  });

  it('preserves zero outline-width and column-rule-width when their paired style is non-none', async () => {
    const iframe = await frameWith(
      '<style>#box { outline: 0 solid rgb(255, 0, 0); column-count: 2; column-rule: 0 solid rgb(0, 0, 255); }</style>' +
        '<div id="box"><p>One</p><p>Two</p></div>',
    );

    const frozen = freezeDocument(iframe.contentDocument!)!;
    expect(frozen.html).toContain('outline-width: 0px');
    expect(frozen.html).toContain('column-rule-width: 0px');

    const rendered = await frameWith(frozen.html);
    const doc = rendered.contentDocument!;
    doc.querySelectorAll('style, link[rel="stylesheet"]').forEach((s) => s.remove());
    const style = doc.defaultView!.getComputedStyle(doc.getElementById('box')!);
    expect(style.outlineWidth).toBe('0px');
    expect(style.columnRuleWidth).toBe('0px');
  });

  it('freezes inline <svg> and <path> using SVG namespace probes without HTMLUnknownElement default mismatches', async () => {
    const iframe = await frameWith(
      '<style>svg { color: rgb(22, 163, 74); }</style>' +
        '<svg id="icon" width="24" height="24" viewBox="0 0 24 24">' +
        '<path id="stroke-path" d="M4 12h16" stroke="currentColor" stroke-width="2" fill="none"></path>' +
        '<path id="default-path" d="M2 2h4v4H2z"></path>' +
        '</svg>',
    );

    const frozen = freezeDocument(iframe.contentDocument!)!;
    const rendered = await frameWith(frozen.html);
    const doc = rendered.contentDocument!;
    doc.querySelectorAll('style, link[rel="stylesheet"]').forEach((s) => s.remove());
    const view = doc.defaultView!;
    const strokeStyle = view.getComputedStyle(doc.getElementById('stroke-path')!);
    expect(strokeStyle.stroke).toBe('rgb(22, 163, 74)');
    expect(strokeStyle.strokeWidth).toBe('2px');
    expect(strokeStyle.fill).toBe('none');
    // An <svg> element's SVG-namespace UA default for overflow is `hidden`, whereas
    // `createElement('svg')` (HTMLUnknownElement) has `visible` — verify it is not spuriously
    // emitted as a diff on a plain <svg>.
    const svgMatch = /<svg[^>]*style="([^"]*)"/.exec(frozen.html);
    expect(svgMatch?.[1] ?? '').not.toContain('overflow: hidden');
  });

  it('redacts when picking a plain descendant inside a redacted ancestor with no app-* wrapper', async () => {
    const secret = ['picked', 'plain', 'secret'].join('-');
    const iframe = await frameWith(
      `<div ${DATA_QITS_CAPTURE_REDACT}><span id="target">${secret}</span></div><p>visible</p>`,
    );
    const doc = iframe.contentDocument!;
    const target = doc.getElementById('target')!;

    const frozen = freezeDocument(doc, { picked: target })!;
    expect(frozen.html).not.toContain(secret);
    expect(frozen.html).toContain('[redacted]');
    expect(frozen.html).toContain('visible');
  });

  it('promotes [data-qits-pickable] descendants from [data-qits-pick-overlay] with fixed viewport anchoring and inherited z-index while dropping overlay chrome (qits-6202)', async () => {
    const iframe = await frameWith(
      '<style>' +
        'body { margin: 0; }' +
        '.dock-host { position: fixed; left: 16px; bottom: 16px; z-index: 2147483000; }' +
        '.dock-inner { position: relative; }' +
        '.popover { position: absolute; left: 0; bottom: 52px; width: 200px; height: 90px; background: rgb(31, 41, 55); color: rgb(249, 250, 251); }' +
        '.explicit-z { position: absolute; left: 220px; bottom: 52px; width: 80px; height: 40px; z-index: 500; background: rgb(17, 24, 39); }' +
        '.dock-btn { width: 44px; height: 44px; }' +
        '</style>' +
        '<main><p>Page body</p></main>' +
        '<div class="dock-host" data-qits-pick-overlay="">' +
        '  <div class="dock-inner">' +
        '    <div id="pop" class="popover" data-qits-pickable="">' +
        '      <button id="row">Refiner</button>' +
        '      <div data-qits-pick-overlay="">nested-overlay-chrome</div>' +
        '    </div>' +
        '    <div id="pop-z" class="explicit-z" data-qits-pickable="">CustomZ</div>' +
        '    <button class="dock-btn">DockButton</button>' +
        '  </div>' +
        '  <div class="modal" data-qits-pick-overlay="">ModalDialog</div>' +
        '</div>',
    );
    const origDoc = iframe.contentDocument!;
    const origRect = origDoc.getElementById('pop')!.getBoundingClientRect();

    const frozen = freezeDocument(origDoc)!;
    expect(frozen.html).not.toContain('data-qits-pick-overlay');
    expect(frozen.html).not.toContain('DockButton');
    expect(frozen.html).not.toContain('ModalDialog');
    expect(frozen.html).not.toContain('nested-overlay-chrome');
    expect(frozen.html).toContain('Refiner');
    expect(frozen.html).toContain('Page body');

    const rendered = await frameWith(frozen.html);
    const rdoc = rendered.contentDocument!;
    rdoc.querySelectorAll('style, link[rel="stylesheet"]').forEach((s) => s.remove());
    const rview = rdoc.defaultView!;

    const pop = rdoc.getElementById('pop')!;
    expect(pop).not.toBeNull();
    const popStyle = rview.getComputedStyle(pop);
    expect(popStyle.position).toBe('fixed');
    expect(popStyle.zIndex).toBe('2147483000');
    const renderedRect = pop.getBoundingClientRect();
    expect(Math.abs(renderedRect.left - origRect.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(renderedRect.top - origRect.top)).toBeLessThanOrEqual(1);

    // Explicit z-index on a promoted pickable root is preserved rather than overwritten.
    const popZ = rdoc.getElementById('pop-z')!;
    expect(rview.getComputedStyle(popZ).zIndex).toBe('500');
  });

  it('marks picked element inside a promoted [data-qits-pickable] popover and elides it from surrounding page context without duplication (qits-6202)', async () => {
    const iframe = await frameWith(
      '<style>.dock { position: fixed; left: 16px; bottom: 16px; z-index: 2147483000; }</style>' +
        '<main>Host page</main>' +
        '<div class="dock" data-qits-pick-overlay="">' +
        '  <div class="popover" data-qits-pickable="">' +
        '    <button id="agent-row">Delivery Desk</button>' +
        '    <button id="other-row">Refiner</button>' +
        '  </div>' +
        '  <button>HiddenDockBtn</button>' +
        '</div>',
    );
    const doc = iframe.contentDocument!;
    const picked = doc.getElementById('agent-row')!;

    const frozen = freezeDocument(doc, { picked })!;
    const pickedMarker = frozen.html.indexOf('<!-- qits-picked -->');
    const contextMarker = frozen.html.indexOf('<!-- qits-page-context -->');
    expect(pickedMarker).toBeGreaterThan(-1);
    expect(contextMarker).toBeGreaterThan(pickedMarker);

    const pickedSection = frozen.html.slice(pickedMarker, contextMarker);
    const contextSection = frozen.html.slice(contextMarker);
    expect(pickedSection).toContain('data-qits-picked="true"');
    expect(pickedSection).toContain('Delivery Desk');
    expect(contextSection).toContain('Host page');
    expect(contextSection).toContain('Refiner');
    expect(contextSection).not.toContain('data-qits-picked="true"');
    expect(contextSection).not.toContain('HiddenDockBtn');
    expect(frozen.html).not.toContain('data-qits-pick-overlay');
  });
});

describe('freezeElement', () => {
  afterEach(() => {
    document.querySelectorAll('iframe').forEach((f) => f.remove());
  });

  it('freezes just the element subtree (no document wrapper) with its applied styles', async () => {
    const iframe = await frameWith(
      '<style>.badge { color: rgb(0, 128, 0); font-weight: 700 }</style>' +
        '<app-widget><span class="badge">hi</span></app-widget><footer>outside</footer>',
    );
    const widget = iframe.contentDocument!.querySelector('app-widget')!;

    const frozen = freezeElement(widget)!;
    expect(frozen.html.startsWith('<app-widget')).toBe(true);
    expect(frozen.html).not.toContain('<!doctype');
    expect(frozen.html).not.toContain('footer'); // only the subtree, not the siblings around it
    expect(frozen.html).toContain('color: rgb(0, 128, 0)');
    expect(frozen.html).toContain('font-weight: 700');
    expect(frozen.bytes).toBe(new TextEncoder().encode(frozen.html).length);
  });

  it('marks the picked element with data-qits-picked="true" when supplied', async () => {
    const iframe = await frameWith('<app-widget><button id="go">Go</button></app-widget>');
    const doc = iframe.contentDocument!;
    const widget = doc.querySelector('app-widget')!;
    const button = doc.getElementById('go')!;

    const frozen = freezeElement(widget, { picked: button })!;
    expect(frozen.html).toContain('data-qits-picked="true"');
  });

  it('redacts the element itself when marked with data-qits-capture-redact', async () => {
    const secret = ['el', 'direct', 'secret'].join('-');
    const iframe = await frameWith(
      `<app-copy-text title="${secret}" ${DATA_QITS_CAPTURE_REDACT}>` +
        `<code>${secret}</code></app-copy-text>`,
    );
    const el = iframe.contentDocument!.querySelector('app-copy-text')!;

    const frozen = freezeElement(el)!;
    expect(frozen.html).not.toContain(secret);
    expect(frozen.html).not.toContain('<code');
    expect(frozen.html).not.toContain('title=');
    expect(frozen.html).toContain(`${DATA_QITS_CAPTURE_REDACT}=""`);
    expect(frozen.html).toContain('[redacted]');
  });

  it('redacts a child element when an ancestor carries data-qits-capture-redact', async () => {
    const secret = ['el', 'child', 'secret'].join('-');
    const iframe = await frameWith(
      '<style>code { color: rgb(0, 0, 255); }</style>' +
        `<div ${DATA_QITS_CAPTURE_REDACT}><code id="target" title="${secret}">${secret}</code></div>`,
    );
    const target = iframe.contentDocument!.getElementById('target')!;

    const frozen = freezeElement(target)!;
    expect(frozen.html).not.toContain(secret);
    expect(frozen.html).not.toContain('id="target"');
    expect(frozen.html).not.toContain('title=');
    expect(frozen.html).toContain(`${DATA_QITS_CAPTURE_REDACT}=""`);
    expect(frozen.html).toContain('color: rgb(0, 0, 255)');
    expect(frozen.html).toContain('[redacted]');
  });
});
