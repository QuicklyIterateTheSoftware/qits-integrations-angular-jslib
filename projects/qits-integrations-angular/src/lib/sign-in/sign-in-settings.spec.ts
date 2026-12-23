import { DOCUMENT, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, type Route } from '@angular/router';
import { QitsAuthCallbackPage } from './auth-callback.page';
import { QITS_WEB_SOCKET } from './bearer-web-socket';
import { QITS_EVENT_SOURCE } from './fetch-event-source';
import { provideQitsBearerSignIn } from './provide-qits-bearer-sign-in';
import { QitsTokens } from './qits-tokens';
import { isPlatformUrl, platformDomainOf, QITS_SIGN_IN } from './sign-in-settings';
import type { QitsBearerSignInOptions } from './sign-in-settings';

describe('platformDomainOf', () => {
  it('answers the apex itself, and drops the label of an application host', () => {
    expect(platformDomainOf('qits.example.com')).toBe('qits.example.com');
    expect(platformDomainOf('ci.qits.example.com')).toBe('qits.example.com');
    expect(platformDomainOf('registry.qits.qits.dev')).toBe('qits.qits.dev');
    expect(platformDomainOf('qits.qits.dev')).toBe('qits.qits.dev');
  });
});

describe('isPlatformUrl', () => {
  const page = 'https://ci.qits.example/runs';

  it('takes this origin, the apex and every https name under it', () => {
    expect(isPlatformUrl('/ci/api/runs', page, 'qits.example')).toBe(true);
    expect(isPlatformUrl('https://qits.example/x', page, 'qits.example')).toBe(true);
    expect(isPlatformUrl('https://projects.qits.example/x', page, 'qits.example')).toBe(true);
  });

  it('refuses plain http, look-alikes and other hosts', () => {
    expect(isPlatformUrl('http://projects.qits.example/x', page, 'qits.example')).toBe(false);
    expect(isPlatformUrl('https://evilqits.example/x', page, 'qits.example')).toBe(false);
    expect(isPlatformUrl('https://qits.example.evil/x', page, 'qits.example')).toBe(false);
    expect(isPlatformUrl('https://other.example/x', page, '')).toBe(false);
  });

  const PUBLIC = [
    'https://public.qits.example/x',
    'https://PUBLIC.Qits.Example/x',
    'https://public.qits.example./x',
    'https://public.qits.example:443/x',
    'https://public.qits.example:8443/x',
    'https://public.qits.example.:8443/x',
    'https://user:pw@public.qits.example/x',
    'https://a.public.qits.example/x',
    'https://a.b.public.qits.example:8443/x',
    'https://\uff50ublic.qits.example/x',
    'https://public\u3002qits.example/x',
    '//public.qits.example/x',
    'http://public.qits.example/x',
  ];

  it('refuses the public host and every name under it (qits-5079)', () => {
    for (const url of PUBLIC) {
      expect(isPlatformUrl(url, page, 'qits.example'), url).toBe(false);
      expect(isPlatformUrl(url, page, '.Qits.Example.'), url).toBe(false);
    }
  });

  it('refuses the public host to a page on it, its own origin included', () => {
    for (const own of PUBLIC.filter((url) => !url.startsWith('//'))) {
      expect(isPlatformUrl('/x', own, 'qits.example'), own).toBe(false);
      expect(isPlatformUrl(own, own, 'qits.example'), own).toBe(false);
    }
  });

  it('keeps every other platform host, look-alikes of the public one included', () => {
    for (const url of [
      'https://notpublic.qits.example/x',
      'https://public-x.qits.example/x',
      'https://public.ci.qits.example/x',
      'https://ci.qits.example:8443/x',
      'https://ci.qits.example/public.qits.example',
      'https://public.qits.example@ci.qits.example/x',
    ]) {
      expect(isPlatformUrl(url, page, 'qits.example'), url).toBe(true);
    }
    expect(isPlatformUrl('https://public.qits.example.evil/x', page, 'qits.example')).toBe(false);
    expect(isPlatformUrl('/x', 'https://public.example/', '')).toBe(true);
  });

  it('takes the loopback page’s own calls under ng serve', () => {
    expect(isPlatformUrl('/projects/api', 'http://localhost:4200/', 'qits.example')).toBe(true);
  });
});

describe('provideQitsBearerSignIn', () => {
  function settings(options: QitsBearerSignInOptions, hostname = 'ci.qits.example') {
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: 'browser' },
        { provide: DOCUMENT, useValue: { location: { hostname } } },
        provideQitsBearerSignIn({ ...options, callbackRoute: false }),
      ],
    });
    return TestBed.inject(QITS_SIGN_IN);
  }

  it("reads the platform domain from the page's host, and the idp under it", () => {
    expect(settings({ clientId: 'qits-spa' })).toEqual({
      clientId: 'qits-spa',
      platformDomain: 'qits.example',
      idpOrigin: 'https://idp.qits.example',
    });
  });

  it('takes a stated domain and idp (ng serve)', () => {
    expect(
      settings({ clientId: 'qits-landing-dev', platformDomain: 'qits.wohlben.eu' }, 'localhost'),
    ).toEqual({
      clientId: 'qits-landing-dev',
      platformDomain: 'qits.wohlben.eu',
      idpOrigin: 'https://idp.qits.wohlben.eu',
    });
    TestBed.resetTestingModule();
    expect(settings({ clientId: 'qits-spa', idpOrigin: 'https://login.example/' }).idpOrigin).toBe(
      'https://login.example',
    );
  });

  it('refuses a missing client id', () => {
    expect(() => settings({ clientId: '' })).toThrow(/clientId/);
  });

  describe('streams and sockets (qits-5079)', () => {
    const sockets: { url: string; protocols?: string[] }[] = [];
    const requests: { url: string; authorization: string | null }[] = [];
    const retryToken = vi.fn(async () => 'A2');

    beforeEach(() => {
      sockets.length = 0;
      requests.length = 0;
      retryToken.mockClear();
      vi.stubGlobal(
        'WebSocket',
        class {
          constructor(url: string, protocols?: string[]) {
            sockets.push({ url, protocols });
          }
        },
      );
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        requests.push({ url, authorization: new Headers(init.headers).get('authorization') });
        return new Response('', { status: 401 });
      });
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM_ID, useValue: 'browser' },
          {
            provide: DOCUMENT,
            useValue: { location: { hostname: 'qits.example', href: 'https://qits.example/' } },
          },
          provideQitsBearerSignIn({ clientId: 'qits-spa', callbackRoute: false }),
          { provide: QitsTokens, useValue: { accessToken: async () => 'A1', retryToken } },
        ],
      });
    });

    afterEach(() => vi.unstubAllGlobals());

    it('opens no socket to a public host, since it could only sign in', async () => {
      const open = TestBed.inject(QITS_WEB_SOCKET);
      const refused = open('wss://a.Public.qits.example:8443/s');
      const closed = vi.fn();
      refused.onclose = closed;
      await vi.waitFor(() => expect(closed).toHaveBeenCalled());
      expect(sockets).toEqual([]);
      open('wss://ci.qits.example/s');
      await vi.waitFor(() =>
        expect(sockets).toEqual([
          { url: 'wss://ci.qits.example/s', protocols: ['qits.bearer', 'A1'] },
        ]),
      );
    });

    it('reads a stream of a public host without the bearer, on the retry too', async () => {
      const open = TestBed.inject(QITS_EVENT_SOURCE);
      const failed = vi.fn();
      open('https://public.qits.example./s').onerror = failed;
      await vi.waitFor(() => expect(failed).toHaveBeenCalled());
      expect(requests.map((request) => request.authorization)).toEqual([null]);
      expect(retryToken).not.toHaveBeenCalled();
      requests.length = 0;
      open('https://ci.qits.example/s').onerror = failed;
      await vi.waitFor(() =>
        expect(requests.map((request) => request.authorization)).toEqual([
          'Bearer A1',
          'Bearer A2',
        ]),
      );
    });
  });

  function routes(appRoutes: Route[], callbackRoute?: boolean): Route[] {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(appRoutes),
        provideQitsBearerSignIn({ clientId: 'qits-spa', callbackRoute }),
      ],
    });
    return TestBed.inject(Router).config;
  }

  it("puts auth/callback in front of the app's routes, before a wildcard", () => {
    const config = routes([{ path: '**', redirectTo: '' }]);
    expect(config.map((route) => route.path)).toEqual(['auth/callback', '**']);
    expect(config[0].component).toBe(QitsAuthCallbackPage);
  });

  it('leaves an app that placed the route itself, or opted out, alone', () => {
    expect(routes([{ path: 'auth/callback', redirectTo: '' }]).length).toBe(1);
    TestBed.resetTestingModule();
    expect(routes([{ path: '**', redirectTo: '' }], false).map((r) => r.path)).toEqual(['**']);
  });
});
