import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet, type Routes } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { chai } from 'vitest';
import {
  DEFAULT_ROUTE_SPECS,
  FREEZE_COLOR_SCHEME_COMMAND,
  FREEZE_COMMAND,
  RESET_COLOR_SCHEME,
  fitViewportHeight,
  freezeScreenshots,
  renderedThroughRoutes,
  viewportCut,
} from './freeze-screenshots';

const mockViewport = vi.fn(async (width: number, height: number) => {
  setWindowSize(width, height);
});
const mockFreeze = vi.fn(async () => undefined);
const mockColorScheme = vi.fn(async () => undefined);

vi.mock('vitest/browser', () => ({
  page: { viewport: mockViewport },
  commands: {
    [FREEZE_COMMAND]: mockFreeze,
    [FREEZE_COLOR_SCHEME_COMMAND]: mockColorScheme,
  },
  server: { config: { root: '' } },
}));

function setWindowSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}
import {
  atShot,
  COLOR_SCHEMES,
  colorSchemesOption,
  SCREENSHOT_KINDS,
  SCREENSHOT_VIEWPORTS,
  shotColorSchemes,
  shotRequest,
  shotViewports,
  viewportName,
  viewportSize,
  vitestArgs,
} from './screenshot-options';

@Component({ selector: 'qits-stub-page', template: '<p>page</p>' })
class StubPage {}

@Component({ selector: 'qits-other-page', template: '<p>other</p>' })
class OtherPage {}

@Component({ selector: 'qits-stub-layout', imports: [RouterOutlet], template: '<router-outlet />' })
class StubLayout {}

/** The app's routes, as `app.routes.ts` gives them: a root page, and a layout above two pages. */
const routes: Routes = [
  { path: '', pathMatch: 'full', component: StubPage },
  {
    path: 'projects',
    component: StubLayout,
    data: { section: 'projects' },
    children: [
      { path: ':slug', component: StubPage },
      { path: ':slug/work', loadComponent: () => Promise.resolve(OtherPage) },
    ],
  },
];

/** The TestBed's router after opening `url` with `table` provided. */
async function routerAt(table: Routes, url: string): Promise<Router> {
  TestBed.configureTestingModule({ providers: [provideRouter(table)] });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  return TestBed.inject(Router);
}

describe('renderedThroughRoutes', () => {
  it("holds for a page opened through the app's routes", async () => {
    // The router copies every route it is given: the match is the router's copy, not the element.
    const router = await routerAt(routes, '/projects/demo');
    expect(router.routerState.snapshot.root.firstChild?.routeConfig).not.toBe(routes[1]);
    expect(renderedThroughRoutes(router, routes)).toBe(true);
  });

  it('holds for the root page, whose route pattern is empty, and for a lazy page', async () => {
    const router = await routerAt(routes, '/');
    expect(renderedThroughRoutes(router, routes)).toBe(true);
    await router.navigateByUrl('/projects/demo/work');
    expect(renderedThroughRoutes(router, routes)).toBe(true);
  });

  it('holds for a copy of the table', async () => {
    expect(renderedThroughRoutes(await routerAt([...routes], '/projects/demo'), routes)).toBe(true);
  });

  it('fails for a stand-in route', async () => {
    const standIn: Routes = [{ path: 'projects/:slug', component: StubPage }];
    const router = await routerAt(standIn, '/projects/demo');
    expect(renderedThroughRoutes(router, standIn)).toBe(true);
    expect(renderedThroughRoutes(router, routes)).toBe(false);
  });

  it('fails for a stand-in layout with fewer children, or another component', async () => {
    const fewer: Routes = [
      { ...routes[1], children: [{ path: ':slug', component: StubPage }] } as (typeof routes)[1],
    ];
    expect(renderedThroughRoutes(await routerAt(fewer, '/projects/demo'), routes)).toBe(false);
  });

  it('fails for a stand-in page with the same path', async () => {
    const other: Routes = [{ path: '', pathMatch: 'full', component: OtherPage }];
    expect(renderedThroughRoutes(await routerAt(other, '/'), routes)).toBe(false);
  });

  it('fails without a router, and for a router that has not navigated', () => {
    expect(renderedThroughRoutes(undefined, routes)).toBe(false);
    expect(renderedThroughRoutes(null, routes)).toBe(false);
    TestBed.configureTestingModule({ providers: [provideRouter(routes)] });
    expect(renderedThroughRoutes(TestBed.inject(Router), routes)).toBe(false);
  });
});

describe('DEFAULT_ROUTE_SPECS', () => {
  it('names the page and layout specs under src/app/routes/', () => {
    const matches = (path: string) => DEFAULT_ROUTE_SPECS.test(path);
    expect(matches('/home/me/app/src/app/routes/projects/projects.page.browser.spec.ts')).toBe(
      true,
    );
    expect(matches('src/app/routes/projects/[slug]/work/work.layout.browser.spec.ts')).toBe(true);
    expect(matches('src/app/layout/shell/shell.layout.browser.spec.ts')).toBe(false);
    expect(matches('src/app/routes/projects/project-card.browser.spec.ts')).toBe(false);
    expect(matches('src/app/patterns/list/list.page.browser.spec.ts')).toBe(false);
  });
});

// Ticket qits-2046: the kind and the preset widths a toMatchScreenshot call gives. The matcher
// itself needs a browser run: vitest-run.test.mjs (screenshots/test) takes the shots.
describe('the screenshot options', () => {
  it('names the kinds and the preset sizes', () => {
    expect(SCREENSHOT_KINDS).toEqual(['DATA', 'NO_DATA', 'PENDING', 'ERROR']);
    expect(SCREENSHOT_VIEWPORTS).toEqual({
      PHONE: { width: 390, height: 844 },
      TABLET: { width: 1024, height: 768 },
      DESKTOP: { width: 1440, height: 900 },
    });
    // Against stock Tailwind v4: PHONE below sm, TABLET between md and xl, DESKTOP above xl.
    expect(SCREENSHOT_VIEWPORTS.PHONE.width).toBeLessThan(640);
    expect(SCREENSHOT_VIEWPORTS.TABLET.width).toBeGreaterThan(768);
    expect(SCREENSHOT_VIEWPORTS.TABLET.width).toBeLessThan(1280);
    expect(SCREENSHOT_VIEWPORTS.DESKTOP.width).toBeGreaterThan(1280);
    expect(Object.isFrozen(SCREENSHOT_VIEWPORTS.PHONE)).toBe(true);
  });

  it('reads the kind after a name or as the only argument, and strips its keys for Vitest', () => {
    for (const kind of SCREENSHOT_KINDS) {
      expect(shotRequest(['list', { kind, timeout: 9 }])).toEqual({
        name: 'list',
        options: { timeout: 9 },
        kind,
        viewports: undefined,
        reason: undefined,
        problem: undefined,
      });
    }
    const alone = shotRequest([{ kind: 'ERROR' }]);
    expect([alone.name, alone.options, alone.kind]).toEqual([undefined, {}, 'ERROR']);
    expect(vitestArgs(alone.name, alone.options)).toEqual([{}]);
    const none = shotRequest([]);
    expect([none.kind, none.options, none.problem]).toEqual([null, undefined, undefined]);
    expect(vitestArgs(none.name, none.options)).toEqual([]);
    expect(vitestArgs('list', undefined)).toEqual(['list']);
    const named = shotRequest(['list']);
    expect([named.name, named.kind, named.options]).toEqual(['list', null, undefined]);
  });

  it('names a kind outside the enum as a problem', () => {
    expect(shotRequest(['x', { kind: 'data' }]).problem).toBe(
      "its kind \"data\" is not one of 'DATA', 'NO_DATA', 'PENDING', 'ERROR'",
    );
    expect(shotRequest(['x', { kind: 'data' }]).kind).toBeNull();
  });

  it('takes an opt-out with a reason, in preset order, and refuses one without or with an unknown width', () => {
    const optOut = shotRequest([
      'hover',
      { kind: 'DATA', viewports: ['DESKTOP', 'TABLET'], reason: 'needs a fine pointer' },
    ]);
    expect(optOut.problem).toBeUndefined();
    expect(optOut.viewports).toEqual(['TABLET', 'DESKTOP']);
    expect(optOut.options).toEqual({});
    expect(shotRequest(['x', { kind: 'DATA', viewports: ['DESKTOP'] }]).problem).toMatch(
      /without a reason/,
    );
    expect(
      shotRequest(['x', { kind: 'DATA', viewports: ['DESKTOP'], reason: '  ' }]).problem,
    ).toMatch(/without a reason/);
    expect(shotRequest(['x', { kind: 'DATA', viewports: ['WATCH'], reason: 'r' }]).problem).toMatch(
      /its viewports name "WATCH", not one of 'PHONE', 'TABLET', 'DESKTOP'/,
    );
    expect(shotRequest(['x', { kind: 'DATA', viewports: [], reason: 'r' }]).problem).toMatch(
      /non-empty list/,
    );
    expect(shotRequest(['x', { kind: 'DATA', viewports: 'PHONE', reason: 'r' }]).problem).toMatch(
      /non-empty list/,
    );
  });

  it('takes every preset width in a viewport spec only, and keeps a tall test viewport', () => {
    expect(shotViewports({ viewports: undefined }, true)).toEqual(['PHONE', 'TABLET', 'DESKTOP']);
    expect(shotViewports({ viewports: ['DESKTOP'] }, true)).toEqual(['DESKTOP']);
    expect(shotViewports({ viewports: undefined }, false)).toBeUndefined();
    // Outside the viewport specs, an opt-out is ignored: one shot at the test's own viewport.
    expect(shotViewports({ viewports: ['DESKTOP'] }, false)).toBeUndefined();
    expect(viewportSize('PHONE', { height: 600 })).toEqual({ width: 390, height: 844 });
    expect(viewportSize('TABLET', { height: 3400 })).toEqual({ width: 1024, height: 3400 });
    expect(viewportName('menu/open', 'PHONE')).toBe('menu/open-phone');
    expect(viewportName('list', 'DESKTOP')).toBe('list-desktop');
  });
});

// Ticket qits-2083: the colour schemes an app takes its shots in, and a shot's opt-out of one. The
// switching itself needs a browser run: vitest-run.test.mjs (screenshots/test) takes the shots.
describe('the colour schemes', () => {
  it('names the schemes, LIGHT first, and the command', () => {
    expect(COLOR_SCHEMES).toEqual(['LIGHT', 'DARK']);
    expect(Object.isFrozen(COLOR_SCHEMES)).toBe(true);
    expect(FREEZE_COLOR_SCHEME_COMMAND).toBe('qitsColorScheme');
    expect(RESET_COLOR_SCHEME).toBe('reset');
  });

  it('reads the option in scheme order, and refuses anything but a non-empty list of them', () => {
    expect(colorSchemesOption(undefined)).toBeUndefined();
    expect(colorSchemesOption(['DARK', 'LIGHT'])).toEqual(['LIGHT', 'DARK']);
    expect(colorSchemesOption(['DARK'])).toEqual(['DARK']);
    expect(() => colorSchemesOption([])).toThrow(
      "freezeScreenshots: the option colorSchemes must be a non-empty list of 'LIGHT', 'DARK', " +
        "such as colorSchemes: ['LIGHT', 'DARK'].",
    );
    expect(() => colorSchemesOption('DARK')).toThrow(/non-empty list/);
    expect(() => colorSchemesOption(['light'])).toThrow(
      /the option colorSchemes name "light", not one of 'LIGHT', 'DARK'/,
    );
  });

  it('refuses a bad option at setup, before it registers anything', () => {
    expect(() =>
      freezeScreenshots({ colorSchemes: ['SEPIA'] as unknown as readonly ['LIGHT'] }),
    ).toThrow(/freezeScreenshots: the option colorSchemes name "SEPIA"/);
  });

  it('takes an opt-out with a reason, strips it for Vitest, and refuses one without', () => {
    const optOut = shotRequest([
      'chart',
      {
        kind: 'DATA',
        colorSchemes: ['DARK', 'LIGHT'],
        reason: 'no dark palette yet',
        scale: 'css',
      },
    ]);
    expect(optOut.problem).toBeUndefined();
    expect(optOut.colorSchemes).toEqual(['LIGHT', 'DARK']);
    expect(optOut.reason).toBe('no dark palette yet');
    expect(optOut.options).toEqual({ scale: 'css' });
    expect(shotRequest(['x', { kind: 'DATA' }]).colorSchemes).toBeUndefined();
    expect(shotRequest(['x', { kind: 'DATA', colorSchemes: ['LIGHT'] }]).problem).toBe(
      'its colorSchemes leave schemes out without a reason (give { reason: "…" })',
    );
    // One reason covers both lists; without it, one problem names both.
    expect(
      shotRequest(['x', { kind: 'DATA', viewports: ['DESKTOP'], colorSchemes: ['LIGHT'] }]).problem,
    ).toBe(
      'its viewports and colorSchemes leave widths and schemes out without a reason (give { reason: "…" })',
    );
    const both = shotRequest([
      'x',
      { kind: 'DATA', viewports: ['DESKTOP'], colorSchemes: ['LIGHT'], reason: 'r' },
    ]);
    expect([both.problem, both.viewports, both.colorSchemes]).toEqual([
      undefined,
      ['DESKTOP'],
      ['LIGHT'],
    ]);
    expect(shotRequest(['x', { colorSchemes: [], reason: 'r' }]).problem).toBe(
      "its colorSchemes must be a non-empty list of 'LIGHT', 'DARK'",
    );
    expect(shotRequest(['x', { colorSchemes: ['DUSK'], reason: 'r' }]).problem).toBe(
      `its colorSchemes name "DUSK", not one of 'LIGHT', 'DARK'`,
    );
  });

  it("takes the app's schemes, the shot's own in their place, and none without the option", () => {
    expect(shotColorSchemes({ colorSchemes: undefined }, ['LIGHT', 'DARK'])).toEqual([
      'LIGHT',
      'DARK',
    ]);
    expect(shotColorSchemes({ colorSchemes: ['DARK'] }, ['LIGHT', 'DARK'])).toEqual(['DARK']);
    // In an app without the option, an opt-out is ignored: one shot, no switching.
    expect(shotColorSchemes({ colorSchemes: ['DARK'] }, undefined)).toBeUndefined();
  });

  it('names a shot with the scheme last, and a failure by width and scheme', () => {
    expect(viewportName('list', 'PHONE', 'DARK')).toBe('list-phone-dark');
    expect(viewportName('list', null, 'LIGHT')).toBe('list-light');
    expect(viewportName('list', 'TABLET')).toBe('list-tablet');
    const size = { width: 1024, height: 768 };
    const message = (at: Parameters<typeof atShot>[1]) =>
      (atShot(new Error('differs'), at) as Error).message;
    expect(message({ viewport: 'TABLET', size, scheme: 'DARK' })).toBe(
      'at TABLET (1024x768), DARK: differs',
    );
    expect(message({ viewport: 'TABLET', size })).toBe('at TABLET (1024x768): differs');
    expect(message({ scheme: 'DARK' })).toBe('at DARK: differs');
    expect((atShot('text', { scheme: 'LIGHT' }) as Error).message).toBe('at LIGHT: text');
  });
});

// Ticket qits-5824: preset viewports grow their height to fit tall elements, and any shot whose
// element still extends outside the viewport fails loudly instead of capturing a white clip.
describe('viewport height fitting and cut detection (qits-5824)', () => {
  it('grows preset viewport height only when rect.bottom exceeds it past the 1e-3 tolerance', () => {
    expect(fitViewportHeight({ bottom: 768 }, 768)).toBeNull();
    expect(fitViewportHeight({ bottom: 844 }, 844)).toBeNull();
    expect(fitViewportHeight({ bottom: 900 }, 900)).toBeNull();
    expect(fitViewportHeight({ bottom: 600 }, 844)).toBeNull();
    // Subpixel jitter within 1e-3 does not trigger a resize.
    expect(fitViewportHeight({ bottom: 844.0005 }, 844)).toBeNull();
    expect(fitViewportHeight({ bottom: 844.001 }, 844)).toBeNull();
    // Overflow past 1e-3 rounds up to enclosing whole pixels.
    expect(fitViewportHeight({ bottom: 844.002 }, 844)).toBe(845);
    expect(fitViewportHeight({ bottom: 2975 }, 844)).toBe(2975);
    expect(fitViewportHeight({ bottom: 2975.2 }, 844)).toBe(2976);
  });

  it('returns null when the element lies completely inside the viewport within 1e-3 tolerance', () => {
    const viewport = { width: 800, height: 600 };
    expect(viewportCut({ left: 0, top: 0, right: 800, bottom: 600 }, viewport)).toBeNull();
    expect(viewportCut({ left: 10, top: 20, right: 400, bottom: 300 }, viewport)).toBeNull();
    expect(
      viewportCut({ left: -0.0005, top: -0.001, right: 800.0005, bottom: 600.001 }, viewport),
    ).toBeNull();
  });

  it('names each cut side, the element box, and the viewport size when cut', () => {
    expect(
      viewportCut({ left: 0, top: 0, right: 400, bottom: 663 }, { width: 800, height: 600 }),
    ).toBe(
      'cut on the bottom (663 > 600): element box [0..400]x[0..663] (400x663) extends outside the 800x600 viewport',
    );
    expect(
      viewportCut({ left: 0, top: 0, right: 500, bottom: 40 }, { width: 390, height: 844 }),
    ).toBe(
      'cut on the right (500 > 390): element box [0..500]x[0..40] (500x40) extends outside the 390x844 viewport',
    );
    // 1px subpixel clip just past the bottom edge is caught.
    expect(
      viewportCut({ left: 0, top: 550, right: 400, bottom: 600.002 }, { width: 800, height: 600 }),
    ).toBe(
      'cut on the bottom (601 > 600): element box [0..400]x[550..601] (400x51) extends outside the 800x600 viewport',
    );
    // Negative left/top and multi-side cuts name every side.
    expect(
      viewportCut({ left: -10, top: -5, right: 900, bottom: 700 }, { width: 800, height: 600 }),
    ).toBe(
      'cut on the left (-10 < 0), top (-5 < 0), right (900 > 800), bottom (700 > 600): ' +
        'element box [-10..900]x[-5..700] (910x705) extends outside the 800x600 viewport',
    );
  });
});

// Ticket qits-5855: skip redundant page.viewport() and settle() calls when the viewport already
// matches the target preset size, while still resizing and restoring when it differs.
describe('viewport resize skipping (qits-5855)', () => {
  const INSTALLED = Symbol.for('qits.freezeScreenshots');
  const proto = chai.Assertion.prototype as unknown as Record<PropertyKey, unknown>;
  const originalMatcher = proto['toMatchScreenshot'];
  const originalInstalled = proto[INSTALLED];
  const initialWidth = window.innerWidth;
  const initialHeight = window.innerHeight;
  const matcher = vi.fn(async () => undefined);

  proto['toMatchScreenshot'] = matcher;
  delete proto[INSTALLED];
  freezeScreenshots({ viewportSpecs: /.*/, colorSchemes: ['LIGHT', 'DARK'] });

  beforeEach(() => {
    mockViewport.mockClear();
    mockFreeze.mockClear();
    mockColorScheme.mockClear();
    matcher.mockClear();
  });

  afterEach(() => {
    setWindowSize(initialWidth, initialHeight);
  });

  afterAll(() => {
    if (originalMatcher === undefined) delete proto['toMatchScreenshot'];
    else proto['toMatchScreenshot'] = originalMatcher;
    if (originalInstalled === undefined) delete proto[INSTALLED];
    else proto[INSTALLED] = originalInstalled;
  });

  function mountBox(rect: { left: number; top: number; right: number; bottom: number }): Element {
    const el = document.createElement('div');
    el.getBoundingClientRect = () =>
      ({
        ...rect,
        x: rect.left,
        y: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
        toJSON: () => rect,
      }) as DOMRect;
    document.body.replaceChildren(el);
    return el;
  }

  it('makes zero page.viewport calls for a single-viewport DESKTOP shot already at DESKTOP', async () => {
    setWindowSize(1440, 900);
    const el = mountBox({ left: 0, top: 0, right: 1440, bottom: 900 });

    await (
      expect(el) as unknown as {
        toMatchScreenshot(name: string, options: object): Promise<void>;
      }
    ).toMatchScreenshot('desktop-only', {
      kind: 'DATA',
      viewports: ['DESKTOP'],
      reason: 'single-width shot',
    });

    expect(mockViewport).not.toHaveBeenCalled();
    expect(mockColorScheme.mock.calls).toEqual([['light'], ['dark'], [RESET_COLOR_SCHEME]]);
    expect(mockFreeze).toHaveBeenCalledTimes(2);
    expect([window.innerWidth, window.innerHeight]).toEqual([1440, 900]);
  });

  it('resizes cleanly across multi-viewport shots and restores own viewport in finally', async () => {
    setWindowSize(800, 600);
    const el = mountBox({ left: 0, top: 0, right: 390, bottom: 500 });

    await (
      expect(el) as unknown as {
        toMatchScreenshot(name: string, options: object): Promise<void>;
      }
    ).toMatchScreenshot('all-widths', { kind: 'DATA' });

    expect(mockViewport.mock.calls).toEqual([
      [390, 844],
      [1024, 768],
      [1440, 900],
      [800, 600],
    ]);
    expect(mockFreeze).toHaveBeenCalledTimes(6);
    expect([window.innerWidth, window.innerHeight]).toEqual([800, 600]);
  });

  it('grows height when a DESKTOP shot overflows and restores own viewport in finally', async () => {
    setWindowSize(1440, 900);
    const el = mountBox({ left: 0, top: 0, right: 1440, bottom: 1600 });

    await (
      expect(el) as unknown as {
        toMatchScreenshot(name: string, options: object): Promise<void>;
      }
    ).toMatchScreenshot('tall-desktop', {
      kind: 'DATA',
      viewports: ['DESKTOP'],
      reason: 'single-width tall shot',
    });

    expect(mockViewport.mock.calls).toEqual([
      [1440, 1600],
      [1440, 900],
    ]);
    expect([window.innerWidth, window.innerHeight]).toEqual([1440, 900]);
  });
});
