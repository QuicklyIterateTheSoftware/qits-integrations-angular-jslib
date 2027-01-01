import { APP_BASE_HREF } from '@angular/common';
import { MOCK_PLATFORM_LOCATION_CONFIG } from '@angular/common/testing';
import {
  ApplicationRef,
  Component,
  EnvironmentInjector,
  type EnvironmentProviders,
  type Provider,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet, type Routes } from '@angular/router';
import type { Subscription } from 'rxjs';
import { captureOptions, resetCaptureForTesting, setCaptureRelay } from './capture-config';
import type { CaptureFeatureOptions } from './capture-config';
import { QITS_ELEMENT_SHARE, type QitsElementShareHandler } from './element-share';
import { provideQitsIntegration } from './provide-qits-integration';
import { resetRouteContextForTesting } from './route-context';
import { qitsAuthCallbackRoute } from './sign-in/auth-callback.page';
import { provideQitsBearerSignIn } from './sign-in/provide-qits-bearer-sign-in';
import { pendingKey, QITS_SIGN_IN_FETCH } from './sign-in/qits-tokens';
import {
  mountCaptureButton,
  resetCaptureButtonMountForTesting,
  setCaptureButtonLoaderForTesting,
  withFeatureCapture,
} from './with-feature-capture';

const RELAY = { ingestUrl: 'http://qits:8080/api/capture', resourceAttributes: {} };

describe('withFeatureCapture', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = window.fetch;
  });

  afterEach(() => {
    window.fetch = originalFetch;
    resetCaptureForTesting();
    resetCaptureButtonMountForTesting();
    document.querySelectorAll('qits-capture-button').forEach((el) => el.remove());
  });

  /** The OPTIONS availability probe — qits' CORS route answers 204 where the ingest exists. */
  function stubProbe(status: number | Error): ReturnType<typeof vi.fn> {
    const mock =
      status instanceof Error
        ? vi.fn().mockRejectedValue(status)
        : vi.fn().mockResolvedValue({ ok: status >= 200 && status < 300, status });
    window.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  function mount(): Promise<void> {
    return mountCaptureButton(TestBed.inject(ApplicationRef), TestBed.inject(EnvironmentInjector));
  }

  it('stashes the feature options via an environment initializer', () => {
    TestBed.configureTestingModule({
      providers: [provideQitsIntegration(withFeatureCapture({ renderButton: false }))],
    });
    TestBed.inject(EnvironmentInjector); // creating the environment runs its initializers
    expect(captureOptions().renderButton).toBe(false);
  });

  it('does not mount the button when capture is dark (no relay in config.json)', async () => {
    const probe = stubProbe(204);
    TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });
    await mount();
    expect(document.querySelector('qits-capture-button')).toBeNull();
    expect(probe).not.toHaveBeenCalled(); // dark ⇒ not even probed
  });

  it('does not mount the button with renderButton: false — captureNow() is the trigger then', async () => {
    stubProbe(204);
    setCaptureRelay(RELAY);
    TestBed.configureTestingModule({
      providers: [provideQitsIntegration(withFeatureCapture({ renderButton: false }))],
    });
    TestBed.inject(EnvironmentInjector);
    await mount();
    expect(document.querySelector('qits-capture-button')).toBeNull();
  });

  it('mounts the button once when the relay is lit and the ingest answers the OPTIONS probe', async () => {
    const probe = stubProbe(204);
    setCaptureRelay(RELAY);
    TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });
    await mount();
    await mount();
    TestBed.inject(ApplicationRef).tick();
    const buttons = document.querySelectorAll('qits-capture-button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].parentElement).toBe(document.body);
    // The picker/freeze exclusion convention — the snapshot must not contain its own trigger.
    expect(buttons[0].hasAttribute('data-qits-pick-overlay')).toBe(true);
    // Opt-in: without QITS_ELEMENT_SHARE only the single camera button renders.
    expect(buttons[0].querySelectorAll('button.qits-capture-button')).toHaveLength(1);
    expect(buttons[0].querySelector('button.qits-element-share-button')).toBeNull();
    // The probe targets exactly where the POST would go.
    expect(probe).toHaveBeenCalledWith(RELAY.ingestUrl, { method: 'OPTIONS' });
  });

  it('renders both floating buttons inside [data-qits-pick-overlay] when QITS_ELEMENT_SHARE is provided', async () => {
    stubProbe(204);
    setCaptureRelay(RELAY);
    const handler: QitsElementShareHandler = {
      listTargets: () => [],
      send: async () => undefined,
    };
    TestBed.configureTestingModule({
      providers: [
        provideQitsIntegration(withFeatureCapture()),
        { provide: QITS_ELEMENT_SHARE, useValue: handler },
      ],
    });
    await mount();
    TestBed.inject(ApplicationRef).tick();
    const host = document.querySelector('qits-capture-button')!;
    expect(host).not.toBeNull();
    expect(host.hasAttribute('data-qits-pick-overlay')).toBe(true);
    expect(host.querySelectorAll('button.qits-capture-button')).toHaveLength(2);
    expect(host.querySelector('button.qits-element-share-button')).not.toBeNull();
  });

  it('probes through the bearer-carrying fetch when one is given (the ingress 401s without)', async () => {
    const global = stubProbe(401);
    const bearer = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    setCaptureRelay(RELAY);
    TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });
    await mountCaptureButton(
      TestBed.inject(ApplicationRef),
      TestBed.inject(EnvironmentInjector),
      bearer,
    );
    expect(bearer).toHaveBeenCalledWith(RELAY.ingestUrl, { method: 'OPTIONS' });
    expect(global).not.toHaveBeenCalled();
    expect(document.querySelectorAll('qits-capture-button')).toHaveLength(1);
  });

  it('hides the button when the probe answers 401 (no credential reached the ingress)', async () => {
    stubProbe(401);
    setCaptureRelay(RELAY);
    TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });
    await mount();
    expect(document.querySelector('qits-capture-button')).toBeNull();
  });

  it('hides the button when the probe 404s (backend without the ingest)', async () => {
    stubProbe(404);
    setCaptureRelay(RELAY);
    TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });
    await mount();
    expect(document.querySelector('qits-capture-button')).toBeNull();
  });

  it('hides the button when the ingest is unreachable from this browser', async () => {
    stubProbe(new Error('unreachable'));
    setCaptureRelay(RELAY);
    TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });
    await mount();
    expect(document.querySelector('qits-capture-button')).toBeNull();
  });

  it('never loads the capture button chunk when dark, renderButton is false, or the probe fails', async () => {
    const loader = vi.fn(() => import('./capture-button.component'));
    setCaptureButtonLoaderForTesting(loader);

    // Dark (no relay)
    stubProbe(204);
    TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });
    await mount();
    expect(loader).not.toHaveBeenCalled();

    // renderButton: false
    TestBed.resetTestingModule();
    setCaptureRelay(RELAY);
    TestBed.configureTestingModule({
      providers: [provideQitsIntegration(withFeatureCapture({ renderButton: false }))],
    });
    TestBed.inject(EnvironmentInjector);
    await mount();
    expect(loader).not.toHaveBeenCalled();

    // Probe failures (401, 404, network error)
    for (const status of [401, 404, new Error('offline')] as const) {
      TestBed.resetTestingModule();
      setCaptureRelay(RELAY);
      stubProbe(status);
      TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });
      await mount();
      expect(loader).not.toHaveBeenCalled();
    }
  });

  it('loads the capture button chunk once on 204 even under concurrent calls, and degrades cleanly on chunk failure', async () => {
    let rejectFirst!: (err: Error) => void;
    const loader = vi
      .fn<() => Promise<typeof import('./capture-button.component')>>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(() => import('./capture-button.component'));
    setCaptureButtonLoaderForTesting(loader);
    stubProbe(204);
    setCaptureRelay(RELAY);
    TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });

    // Concurrent calls while first mount is in flight deduplicate via the mounting guard.
    const first = mount();
    const second = mount();
    await vi.waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    rejectFirst(new Error('chunk network error'));
    await expect(Promise.all([first, second])).resolves.toBeDefined();
    expect(document.querySelector('qits-capture-button')).toBeNull();

    // Retry after failed chunk load succeeds cleanly.
    await mount();
    TestBed.inject(ApplicationRef).tick();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll('qits-capture-button')).toHaveLength(1);
  });

  it('aborts cleanly if the environment injector is destroyed while the capture button chunk is loading', async () => {
    let resolveChunk!: (mod: typeof import('./capture-button.component')) => void;
    const loader = vi.fn(
      () =>
        new Promise<typeof import('./capture-button.component')>((resolve) => {
          resolveChunk = resolve;
        }),
    );
    setCaptureButtonLoaderForTesting(loader);
    stubProbe(204);
    setCaptureRelay(RELAY);
    TestBed.configureTestingModule({ providers: [provideQitsIntegration(withFeatureCapture())] });

    const pending = mount();
    await vi.waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    const realMod = await import('./capture-button.component');
    TestBed.resetTestingModule();
    resolveChunk(realMod);
    await pending;
    expect(document.querySelector('qits-capture-button')).toBeNull();
  });
});

@Component({
  selector: 'qits-capture-spec-root',
  imports: [RouterOutlet],
  template: '<router-outlet />',
})
class RoutedRoot {}

@Component({ selector: 'qits-capture-spec-root', template: '' })
class PlainRoot {}

@Component({ template: 'page' })
class Page {}

/** The bootstrap listener in a bootstrapped app: when it probes (qits-5167). */
describe('withFeatureCapture at bootstrap', () => {
  const INGEST_URL = 'https://workspaces.qits.example.test/workspaces/api/capture';
  const CALLBACK = '/auth/callback?code=C&state=S';
  const PAGES: Routes = [
    { path: 'auth/callback', component: Page },
    { path: '**', component: Page },
  ];

  let originalFetch: typeof fetch;
  let probe: ReturnType<typeof vi.fn>;
  let host: HTMLElement;
  let subscriptions: Subscription[];

  /** An app opened at `url`, up to the point where it bootstraps. */
  function configure(
    providers: (Provider | EnvironmentProviders)[],
    { url = '/', options }: { url?: string; options?: CaptureFeatureOptions } = {},
  ): void {
    TestBed.configureTestingModule({
      providers: [
        { provide: APP_BASE_HREF, useValue: '/' },
        {
          provide: MOCK_PLATFORM_LOCATION_CONFIG,
          useValue: { startUrl: `http://localhost${url}` },
        },
        provideQitsIntegration(withFeatureCapture(options)),
        ...providers,
      ],
    });
  }

  /** Bootstraps `root`, which runs the listeners and the router's initial navigation. */
  async function bootstrap(root: typeof RoutedRoot | typeof PlainRoot = RoutedRoot): Promise<void> {
    // From here on, so not the route telemetry's own, which an app initializer opened.
    const events = TestBed.inject(Router).events;
    const subscribe = events.subscribe.bind(events) as (next: unknown) => Subscription;
    vi.spyOn(events, 'subscribe').mockImplementation(((next: unknown) => {
      const subscription = subscribe(next);
      subscriptions.push(subscription);
      return subscription;
    }) as typeof events.subscribe);
    TestBed.inject(ApplicationRef).bootstrap(root, host);
    await settle();
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const buttons = () => document.querySelectorAll('qits-capture-button').length;
  /** Whether the bootstrap left a subscription to the router's events open. */
  const waiting = () => subscriptions.some((subscription) => !subscription.closed);

  beforeEach(() => {
    originalFetch = window.fetch;
    subscriptions = [];
    probe = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    window.fetch = probe as unknown as typeof fetch;
    host = document.body.appendChild(document.createElement('qits-capture-spec-root'));
    setCaptureRelay({ ingestUrl: INGEST_URL, resourceAttributes: {} });
  });

  afterEach(() => {
    window.fetch = originalFetch;
    TestBed.resetTestingModule();
    host.remove();
    resetRouteContextForTesting(); // spec files share a worker's modules, and so this route
    resetCaptureForTesting();
    resetCaptureButtonMountForTesting();
    document.querySelectorAll('qits-capture-button').forEach((el) => el.remove());
    sessionStorage.clear();
    localStorage.clear();
    history.replaceState({}, '', '/');
  });

  it('waits for a fresh sign-in, then probes once with its bearer and mounts the button', async () => {
    const clientId = 'qits-spa';
    const calls: { url: string; authorization: string | null }[] = [];
    let answerSwap!: (response: Response) => void;
    sessionStorage.setItem(
      pendingKey(clientId, 'S'),
      JSON.stringify({ verifier: 'V', returnPath: '/projects/qits' }),
    );
    history.replaceState({}, '', CALLBACK);
    configure(
      [
        provideRouter([qitsAuthCallbackRoute, { path: '**', component: Page }]),
        provideQitsBearerSignIn({ clientId, platformDomain: 'qits.example.test' }),
        {
          provide: QITS_SIGN_IN_FETCH,
          useValue: async (url: string, init: RequestInit) => {
            if (url.endsWith('/idp/token')) {
              return new Promise<Response>((resolve) => (answerSwap = resolve));
            }
            const authorization = new Headers(init.headers).get('authorization');
            calls.push({ url, authorization });
            return new Response(null, { status: authorization ? 204 : 401 });
          },
        },
      ],
      { url: CALLBACK },
    );
    await bootstrap();
    expect(TestBed.inject(Router).url).toBe(CALLBACK);
    expect(calls).toEqual([]);

    answerSwap(new Response(JSON.stringify({ access_token: 'T', expires_in: 900 })));
    await settle();
    expect(TestBed.inject(Router).url).toBe('/projects/qits');
    expect(calls).toEqual([{ url: INGEST_URL, authorization: 'Bearer T' }]);
    expect(buttons()).toBe(1);

    await TestBed.inject(Router).navigateByUrl('/elsewhere');
    await settle();
    expect(calls).toHaveLength(1);
    expect(waiting()).toBe(false);
  });

  it('probes after the first navigation of an app that opens on another page', async () => {
    configure([provideRouter(PAGES)], { url: '/projects/qits?from=/auth/callback' });
    await bootstrap();
    expect(probe).toHaveBeenCalledExactlyOnceWith(INGEST_URL, { method: 'OPTIONS' });
    expect(buttons()).toBe(1);
  });

  it('judges a navigation by where its redirects end', async () => {
    configure([provideRouter([{ path: 'old', redirectTo: 'auth/callback' }, ...PAGES])], {
      url: '/old',
    });
    await bootstrap();
    expect(TestBed.inject(Router).url).toBe('/auth/callback');
    expect(probe).not.toHaveBeenCalled();
  });

  it('probes at once when a navigation to a page has already ended', async () => {
    configure([provideRouter(PAGES)]);
    await TestBed.inject(Router).navigateByUrl('/projects/qits');
    await bootstrap();
    expect(probe).toHaveBeenCalledOnce();
    expect(waiting()).toBe(false);
  });

  it('still waits when the navigation that has already ended opened the callback', async () => {
    configure([provideRouter(PAGES)], { url: CALLBACK });
    await TestBed.inject(Router).navigateByUrl(CALLBACK);
    await bootstrap();
    expect(probe).not.toHaveBeenCalled();
    await TestBed.inject(Router).navigateByUrl('/projects/qits');
    await settle();
    expect(probe).toHaveBeenCalledOnce();
  });

  it('still waits when the only navigation so far was refused', async () => {
    configure([
      provideRouter([{ path: 'refused', component: Page, canActivate: [() => false] }, ...PAGES]),
    ]);
    await TestBed.inject(Router).navigateByUrl('/refused');
    await bootstrap();
    expect(probe).not.toHaveBeenCalled();
    expect(waiting()).toBe(true);
  });

  it('probes at once in an app without a router', async () => {
    configure([]);
    await bootstrap(PlainRoot);
    expect(probe).toHaveBeenCalledOnce();
    expect(buttons()).toBe(1);
  });

  it('stops waiting when the app is destroyed on the callback page', async () => {
    configure([provideRouter(PAGES)], { url: CALLBACK });
    await bootstrap();
    expect(waiting()).toBe(true);
    TestBed.resetTestingModule();
    expect(waiting()).toBe(false);
    expect(probe).not.toHaveBeenCalled();
  });

  it.each<[string, boolean, CaptureFeatureOptions]>([
    ['capture is dark', false, {}],
    ['the app renders no button', true, { renderButton: false }],
  ])('neither waits nor probes when %s', async (_name, lit, options) => {
    if (!lit) setCaptureRelay(null);
    configure([provideRouter(PAGES)], { url: CALLBACK, options });
    await bootstrap();
    expect(waiting()).toBe(false);
    await TestBed.inject(Router).navigateByUrl('/projects/qits');
    await settle();
    expect(probe).not.toHaveBeenCalled();
  });
});
