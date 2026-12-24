import { APP_BASE_HREF } from '@angular/common';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router, type CanActivateFn } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ɵsetOutcomeRecorder, type OutcomeRecord } from '../outcomes/outcome-recorder';
import { QITS_LEAVE_APP } from '../outcomes/outcomes';
import { QitsAuthCallbackPage, qitsAuthCallbackRoute } from './auth-callback.page';
import { QitsBearerFetch } from './bearer-fetch';
import { provideQitsBearerSignIn } from './provide-qits-bearer-sign-in';
import {
  pendingKey,
  QITS_SIGN_IN_FETCH,
  QitsSignInError,
  QitsSignInFailure,
  QitsTokens,
} from './qits-tokens';

/** The page's work runs after a few awaits; let them run. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('QitsAuthCallbackPage', () => {
  let navigate: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  let records: OutcomeRecord[];

  function open(callback?: Pick<QitsTokens, 'complete'>): ComponentFixture<QitsAuthCallbackPage> {
    history.replaceState({}, '', '/auth/callback?code=C&state=S');
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        // An app's `<base href="/">`.
        { provide: APP_BASE_HREF, useValue: '/' },
        ...(callback ? [{ provide: QitsTokens, useValue: callback }] : []),
      ],
    });
    navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    return TestBed.createComponent(QitsAuthCallbackPage);
  }

  beforeEach(() => {
    error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    records = [];
    ɵsetOutcomeRecorder((record) => records.push(record));
  });

  afterEach(() => {
    ɵsetOutcomeRecorder(null);
    history.replaceState({}, '', '/');
    error.mockRestore();
  });

  it('finishes the sign-in with the query and goes on to the path it answers', async () => {
    const complete = vi.fn(async (_query: URLSearchParams) => '/projects/qits');
    open({ complete });
    await settle();
    expect(complete.mock.calls[0][0].toString()).toBe('code=C&state=S');
    expect(navigate).toHaveBeenCalledWith('/projects/qits', { replaceUrl: true });
    expect(records).toEqual([
      {
        interaction: 'sign-in',
        outcome: 'succeeded',
        kind: 'returnTo',
        to: null,
        url: '/projects/qits',
      },
    ]);
  });

  it('goes on to the root when the return path leads off the site', async () => {
    open({ complete: async () => '//elsewhere.example/' });
    await settle();
    expect(navigate).toHaveBeenCalledWith('/', { replaceUrl: true });
  });

  it('shows the signing-in state while complete is pending', async () => {
    let resolve!: (path: string) => void;
    const fixture = open({ complete: async () => new Promise((r) => (resolve = r)) });
    fixture.detectChanges();
    const status = fixture.nativeElement.querySelector('[role="status"]') as HTMLElement;
    expect(status).not.toBeNull();
    expect(status.textContent).toContain('Signing you in…');
    resolve('/');
    await settle();
  });

  it('stays put when the sign-in fails', async () => {
    const fixture = open({ complete: async () => Promise.reject(new Error('refused')) });
    await settle();
    fixture.detectChanges();
    expect(navigate).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Sign-in failed');
    expect(fixture.nativeElement.textContent).toContain('Something went wrong while signing in.');
    expect(fixture.nativeElement.querySelector('a[href="/"]')?.textContent).toContain(
      'Start again',
    );
    expect(records).toEqual([
      { interaction: 'sign-in', outcome: 'failed', kind: 'stay', to: null },
    ]);
  });

  it('starts again through the declared exit to the root', async () => {
    const fixture = open({ complete: async () => Promise.reject(new Error('refused')) });
    await settle();
    fixture.detectChanges();
    const link = fixture.nativeElement.querySelector('a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/');
    expect(link.getAttribute('data-qits-outcome')).toBe('sign-in-failed:restarted');
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/', undefined);
    expect(records.at(-1)).toEqual({
      interaction: 'sign-in-failed',
      outcome: 'restarted',
      kind: 'exit',
      to: '',
      url: '/',
    });
  });

  it('goes on to the root where nothing signs in this way', async () => {
    open();
    await settle();
    expect(navigate).toHaveBeenCalledWith('/', { replaceUrl: true });
  });

  it.each<[QitsSignInFailure, string]>([
    ['refused', 'The sign-in service refused the sign-in.'],
    ['unknown-state', 'This sign-in was started in another tab, or by an old link.'],
    ['no-code', 'The sign-in came back incomplete.'],
    [
      'not-swapped',
      'The sign-in could not be finished: its code was wrong, already used or expired.',
    ],
    ['unavailable', 'The sign-in service cannot be reached right now. Try again in a moment.'],
  ])('shows the %s sentence and a way to start again', async (reason, sentence) => {
    const fixture = open({
      complete: async () => Promise.reject(new QitsSignInError(reason, 'x')),
    });
    await settle();
    fixture.detectChanges();
    expect(navigate).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Sign-in failed');
    expect(fixture.nativeElement.textContent).toContain(sentence);
    const link = fixture.nativeElement.querySelector('a[href="/"]') as HTMLAnchorElement;
    expect(link.textContent).toContain('Start again');
  });
});

@Component({ template: 'target page' })
class TargetPage {}

/** The page with the library's own sign-in and a real router: what it does once signed in. */
describe('QitsAuthCallbackPage leaving for the return path (qits-5167)', () => {
  const CLIENT_ID = 'qits-spa';
  const CALLBACK = '/auth/callback?code=C&state=S';
  const NOT_OPENED = 'You are signed in, but the page did not open.';
  const never = () => new Promise<never>(() => undefined);
  const swapped = async () =>
    new Response(JSON.stringify({ access_token: 'T', expires_in: 900 }), { status: 200 });

  let error: ReturnType<typeof vi.spyOn>;
  let leave: ReturnType<typeof vi.fn>;
  let swap: ReturnType<typeof vi.fn<() => Promise<Response>>>;
  let records: OutcomeRecord[];

  /** Opens the callback of a sign-in that started on `returnPath`. */
  async function openCallback(
    returnPath: string,
    guard: CanActivateFn = () => true,
  ): Promise<RouterTestingHarness> {
    sessionStorage.setItem(
      pendingKey(CLIENT_ID, 'S'),
      JSON.stringify({ verifier: 'V', returnPath }),
    );
    // The page reads the document's address, the router its own.
    history.replaceState({}, '', CALLBACK);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          qitsAuthCallbackRoute,
          { path: '**', component: TargetPage, canActivate: [guard] },
        ]),
        { provide: APP_BASE_HREF, useValue: '/' },
        provideQitsBearerSignIn({
          clientId: CLIENT_ID,
          platformDomain: 'qits.example.test',
          callbackRoute: false,
        }),
        {
          provide: QITS_SIGN_IN_FETCH,
          // Every platform call but the code swap is refused.
          useValue: (url: string) =>
            url.endsWith('/idp/token')
              ? swap()
              : Promise.resolve(new Response(null, { status: 401 })),
        },
        { provide: QITS_LEAVE_APP, useValue: leave },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(CALLBACK);
    return harness;
  }

  async function text(harness: RouterTestingHarness): Promise<string> {
    await harness.fixture.whenStable();
    return harness.routeNativeElement?.textContent ?? '';
  }

  async function expectNotOpened(harness: RouterTestingHarness): Promise<void> {
    expect(await text(harness)).toContain(NOT_OPENED);
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBe('Page not opened');
    const link = harness.routeNativeElement?.querySelector('a[href="/"]');
    expect(link?.textContent).toContain('Start again');
    expect(error).toHaveBeenCalledOnce();
    // The sign-in itself worked: no second outcome.
    expect(records.map(({ interaction, outcome }) => `${interaction}:${outcome}`)).toEqual([
      'sign-in:succeeded',
    ]);
  }

  beforeEach(() => {
    error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    leave = vi.fn();
    swap = vi.fn(swapped);
    records = [];
    ɵsetOutcomeRecorder((record) => records.push(record));
  });

  afterEach(() => {
    vi.useRealTimers();
    ɵsetOutcomeRecorder(null);
    sessionStorage.clear();
    localStorage.clear();
    history.replaceState({}, '', '/');
    error.mockRestore();
  });

  it('starts no second sign-in when a platform call gets a 401 during the code swap', async () => {
    swap.mockImplementation(never);
    const harness = await openCallback('/projects/qits');
    const response = await TestBed.inject(QitsBearerFetch).fetch(
      'https://workspaces.qits.example.test/workspaces/api/capture',
    );
    await settle();
    expect(response.status).toBe(401);
    expect(leave).not.toHaveBeenCalled();
    // Nor is one pending: the page took the first one's entry.
    const pending = pendingKey(CLIENT_ID, '');
    expect(Object.keys(sessionStorage).filter((key) => key.startsWith(pending))).toEqual([]);
    expect(await text(harness)).toContain('Signing you in…');
  });

  it('opens the root when the return path is the callback itself', async () => {
    const harness = await openCallback('/auth/callback?code=C1&state=S1');
    await settle();
    expect(TestBed.inject(Router).url).toBe('/');
    expect(await text(harness)).toBe('target page');
    expect(swap).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
  });

  it('opens a normal return path, and says nothing after it left', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const harness = await openCallback('/projects/qits?tab=work');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(TestBed.inject(Router).url).toBe('/projects/qits?tab=work');
    expect(await text(harness)).toBe('target page');
    expect(error).not.toHaveBeenCalled();
  });

  it('says that the page did not open when a guard refuses it', async () => {
    const harness = await openCallback('/projects/qits', () => false);
    await settle();
    await expectNotOpened(harness);
  });

  it('says that the page did not open when the navigation throws, with the cause', async () => {
    const cause = new Error('chunk not loaded');
    const harness = await openCallback('/projects/qits', () => {
      throw cause;
    });
    await settle();
    await expectNotOpened(harness);
    expect(error).toHaveBeenCalledWith(expect.any(String), cause);
  });

  it('says that the page did not open when the router ends on the callback again', async () => {
    const harness = await openCallback('/projects/qits', () =>
      TestBed.inject(Router).parseUrl('/auth/callback'),
    );
    await settle();
    await expectNotOpened(harness);
  });

  it('says once that the page did not open when the navigation has not ended after 15 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let refuse!: (allowed: boolean) => void;
    const harness = await openCallback(
      '/projects/qits',
      () => new Promise<boolean>((resolve) => (refuse = resolve)),
    );
    await vi.advanceTimersByTimeAsync(14_900);
    expect(error).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(error).toHaveBeenCalledOnce();
    refuse(false);
    await vi.advanceTimersByTimeAsync(20_000);
    vi.useRealTimers();
    await expectNotOpened(harness);
  });

  it('says nothing after 15 s when the page was left while the navigation was pending', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const harness = await openCallback('/projects/qits', never);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(records).toHaveLength(1);
    harness.fixture.destroy();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(error).not.toHaveBeenCalled();
  });
});
