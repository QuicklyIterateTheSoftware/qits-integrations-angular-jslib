import { DOCUMENT, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, type Route } from '@angular/router';
import { QitsAuthCallbackPage } from './auth-callback.page';
import { QITS_WEB_SOCKET } from './bearer-web-socket';
import { QITS_EVENT_SOURCE } from './fetch-event-source';
import { provideQitsBearerSignIn } from './provide-qits-bearer-sign-in';
import { QitsTokens } from './qits-tokens';
import {
  isPlatformSocketUrl,
  isPlatformUrl,
  platformDomainOf,
  QITS_SIGN_IN,
  resolveCurrentProjectSlug,
  resolveTrustedProjectsOrigin,
  resolveTrustedWorkspacesOrigin,
} from './sign-in-settings';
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

  const BELOW_NODES = [
    'https://web1.nodes.example.org/x',
    'https://WEB1.Nodes.example.org./x',
    'https://web1.nodes.example.org:8443/x',
    'https://public.web1.nodes.example.org/x',
    'https://acme.public.web1.nodes.example.org:8443/x',
    'https://public.nodes.example.org/x',
  ];

  it('takes exactly https://nodes.<domain> (qits-5014)', () => {
    const at = 'https://ci.qits.example.org/runs';
    for (const url of [
      'https://nodes.example.org',
      'https://nodes.example.org/nodes/api/nodes?a=b',
      'https://nodes.example.org?a',
      'https://nodes.example.org#a',
      'https://nodes.example.org:443/x',
    ]) {
      expect(isPlatformUrl(url, at, 'qits.example.org'), url).toBe(true);
      expect(isPlatformUrl(url, at, '.Qits.Example.org.'), url).toBe(true);
      expect(isPlatformUrl(url, 'http://localhost:4200/', 'qits.example.org'), url).toBe(true);
    }
  });

  it('refuses what only looks like nodes.<domain>, and every name below it', () => {
    const at = 'https://ci.qits.example.org/runs';
    for (const url of [
      ...BELOW_NODES,
      'http://nodes.example.org/x',
      'http://nodes.example.org:443/x',
      '//nodes.example.org/x',
      'HTTPS://nodes.example.org/x',
      'https://nodes.example.org:8443/x',
      'https://nodes.example.org./x',
      'https://NODES.example.org/x',
      'https://nodes.Example.org/x',
      'https://user:pw@nodes.example.org/x',
      'https://@nodes.example.org/x',
      'https://nodes.example.org@evil.test/x',
      'https://nodes.example.org:443@evil.test/x',
      'https://nodes.example.org.evil/x',
      'https://nodes.example.organic/x',
      'https://xnodes.example.org/x',
      'https://x-nodes.example.org/x',
      'https://node.example.org/x',
      'https://nodes.example.com/x',
      'https://nodes.org/x',
      'https://\uff4eodes.example.org/x',
      'https://nodes\u3002example.org/x',
      'https://example.org/x',
    ]) {
      expect(isPlatformUrl(url, at, 'qits.example.org'), url).toBe(false);
    }
  });

  it('knows no nodes host without a platform domain of the form qits.<domain>', () => {
    const at = 'https://ci.qits.example.org/runs';
    for (const [url, domain] of [
      ['https://nodes.example.org/x', ''],
      ['https://nodes.example.org/x', 'other.example.org'],
      ['https://nodes.example.org/x', 'example.org.evil'],
      ['https://nodes.dev/x', 'qits.dev'], // <domain> would be a top-level domain
      ['https://nodes./x', 'qits.'],
    ]) {
      expect(isPlatformUrl(url, at, domain), `${url} ${domain}`).toBe(false);
    }
  });

  it('refuses a node to a page on it, its own origin included', () => {
    for (const own of BELOW_NODES) {
      expect(isPlatformUrl('/x', own, 'qits.example.org'), own).toBe(false);
    }
  });

  it('refuses public.<domain> and every name under it, to a page on it too', () => {
    for (const own of [
      'https://public.example.org/x',
      'https://PUBLIC.Example.org./x',
      'https://acme.public.example.org:8443/x',
      'https://a.b.public.example.org/x',
      'https://public.qits.example.org/x',
      'https://nodes.public.example.org/x',
    ]) {
      expect(isPlatformUrl(own, 'https://qits.example.org/', 'qits.example.org'), own).toBe(false);
      expect(isPlatformUrl('/x', own, 'qits.example.org'), own).toBe(false);
    }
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

  it('derives platformDomain qits.<domain> from idpOrigin on private sibling subdomains (qits-6140)', () => {
    expect(
      settings(
        { clientId: 'qits-spa', idpOrigin: 'https://idp.qits.example.org/' },
        'app.myproj.example.org',
      ),
    ).toEqual({
      clientId: 'qits-spa',
      platformDomain: 'qits.example.org',
      idpOrigin: 'https://idp.qits.example.org',
    });
    TestBed.resetTestingModule();
    expect(
      settings(
        { clientId: 'qits-spa', idpOrigin: 'https://idp.qits.example.org' },
        'myproj.example.org',
      ),
    ).toEqual({
      clientId: 'qits-spa',
      platformDomain: 'qits.example.org',
      idpOrigin: 'https://idp.qits.example.org',
    });
  });

  it('refuses a missing client id', () => {
    expect(() => settings({ clientId: '' })).toThrow(/clientId/);
  });

  describe('streams and sockets', () => {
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
            useValue: {
              location: { hostname: 'qits.example.org', href: 'https://qits.example.org/' },
            },
          },
          provideQitsBearerSignIn({ clientId: 'qits-spa', callbackRoute: false }),
          { provide: QitsTokens, useValue: { accessToken: async () => 'A1', retryToken } },
        ],
      });
    });

    afterEach(() => vi.unstubAllGlobals());

    // Without a scheme: 'https' for a stream, 'wss' for a socket.
    const REFUSED = [
      '://a.Public.qits.example.org:8443/s',
      '://public.qits.example.org./s',
      '://acme.public.example.org:8443/s',
      '://web1.nodes.example.org/s',
      '://public.web1.nodes.example.org/s',
      '://nodes.example.org.evil/s',
      '://xnodes.example.org/s',
      '://nodes.example.org./s',
      '://NODES.example.org/s',
      '://user:pw@nodes.example.org/s',
      '://nodes.example.org:8443/s',
      '://elsewhere.test/s',
    ];

    it('opens no socket to a host that gets no bearer, since it could only sign in (qits-5079, qits-5014)', async () => {
      const open = TestBed.inject(QITS_WEB_SOCKET);
      for (const url of [
        ...REFUSED.map((rest) => `wss${rest}`),
        'ws://ci.qits.example.org/s',
        'ws://nodes.example.org/s',
      ]) {
        const closed = vi.fn();
        open(url).onclose = closed;
        await vi.waitFor(() => expect(closed, url).toHaveBeenCalled());
      }
      expect(sockets).toEqual([]);
    });

    it('opens a socket to a platform host with the bearer', async () => {
      const open = TestBed.inject(QITS_WEB_SOCKET);
      const urls = [
        'wss://ci.qits.example.org/s',
        'wss://qits.example.org/s',
        'wss://nodes.example.org/s',
      ];
      for (const url of urls) open(url);
      await vi.waitFor(() =>
        expect(sockets).toEqual(urls.map((url) => ({ url, protocols: ['qits.bearer', 'A1'] }))),
      );
    });

    it('opens a plain socket of the page itself, under ng serve', async () => {
      TestBed.overrideProvider(DOCUMENT, {
        useValue: { location: { hostname: 'localhost', href: 'http://localhost:4200/' } },
      });
      TestBed.inject(QITS_WEB_SOCKET)('ws://localhost:4200/s');
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
    });

    it('reads a stream of such a host without the bearer, on the retry too', async () => {
      const open = TestBed.inject(QITS_EVENT_SOURCE);
      for (const url of REFUSED.map((rest) => `https${rest}`)) {
        requests.length = 0;
        const failed = vi.fn();
        open(url).onerror = failed;
        await vi.waitFor(() => expect(failed, url).toHaveBeenCalled());
        expect(
          requests.map((request) => request.authorization),
          url,
        ).toEqual([null]);
      }
      expect(retryToken).not.toHaveBeenCalled();
    });

    it('reads a stream of a platform host with the bearer', async () => {
      const open = TestBed.inject(QITS_EVENT_SOURCE);
      for (const url of ['/s', 'https://ci.qits.example.org/s', 'https://nodes.example.org/s']) {
        requests.length = 0;
        open(url);
        await vi.waitFor(() =>
          expect(requests.map((request) => request.authorization)).toEqual([
            'Bearer A1',
            'Bearer A2',
          ]),
        );
      }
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

describe('resolveTrustedWorkspacesOrigin (qits-6140)', () => {
  const INGEST = 'https://workspaces.qits.example.org/workspaces/api/capture';
  const SETTINGS = {
    clientId: 'qits-spa',
    platformDomain: 'qits.example.org',
    idpOrigin: 'https://idp.qits.example.org',
  };

  it('admits platform hosts, private sibling subdomains, and loopback against workspaces.qits.<domain>', () => {
    for (const page of [
      'https://qits.example.org/',
      'https://ci.qits.example.org/runs',
      'https://workspaces.qits.example.org/agents',
      'https://myproj.example.org/',
      'https://app.myproj.example.org/dashboard',
      'http://localhost:4200/',
      'http://localhost/app',
      'http://127.0.0.1:4200/app',
    ]) {
      expect(resolveTrustedWorkspacesOrigin(INGEST, page, SETTINGS), page).toBe(
        'https://workspaces.qits.example.org',
      );
    }
  });

  it('admits loopback ingestUrl only when the page is also loopback', () => {
    expect(
      resolveTrustedWorkspacesOrigin(
        'http://localhost:8080/workspaces/api/capture',
        'http://localhost:4200/app',
        SETTINGS,
      ),
    ).toBe('http://localhost:8080');
    expect(
      resolveTrustedWorkspacesOrigin(
        'http://127.0.0.1:8080/workspaces/api/capture',
        'http://localhost:4200/app',
      ),
    ).toBe('http://127.0.0.1:8080');
    expect(
      resolveTrustedWorkspacesOrigin(
        'http://localhost:8080/workspaces/api/capture',
        'https://app.myproj.example.org/',
        SETTINGS,
      ),
    ).toBeNull();
  });

  it('rejects public, nodes, node, multi-label, apex, non-HTTPS, ports, userinfo, non-ASCII, and foreign pages', () => {
    for (const page of [
      'https://public.example.org/',
      'https://app.public.example.org/',
      'https://a.b.public.example.org/',
      'https://public.qits.example.org/',
      'https://a.public.qits.example.org/',
      'https://nodes.example.org/',
      'https://web1.nodes.example.org/',
      'https://public.web1.nodes.example.org/',
      'https://node.example.org/',
      'https://a.node.example.org/',
      'https://a.b.qits.example.org/',
      'https://a.b.c.example.org/',
      'https://example.org/',
      'http://app.myproj.example.org/',
      'https://app.myproj.example.org:8443/',
      'https://app.myproj.example.org:443/',
      'https://app.myproj.example.org./',
      'https://user:pw@app.myproj.example.org/',
      'https://\uff50ublic.example.org/',
      'https://evil.example/',
      'https://app.myproj.example.org.evil/',
      'null',
      '',
    ]) {
      expect(resolveTrustedWorkspacesOrigin(INGEST, page, SETTINGS), page).toBeNull();
    }
  });

  it('rejects untrusted ingest URLs and mismatched sign-in settings', () => {
    const page = 'https://app.myproj.example.org/';
    for (const badIngest of [
      '',
      'http://workspaces.qits.example.org/workspaces/api/capture',
      'https://workspaces.qits.example.org:8443/workspaces/api/capture',
      'https://workspaces.qits.example.org:443/workspaces/api/capture',
      'https://workspaces.qits.example.org./workspaces/api/capture',
      'https://user:pw@workspaces.qits.example.org/workspaces/api/capture',
      'https://other.qits.example.org/workspaces/api/capture',
      'https://workspaces.qits.dev/workspaces/api/capture',
      'https://workspaces.qits.evil.org/workspaces/api/capture',
      'http://qits:8080/api/capture',
    ]) {
      expect(resolveTrustedWorkspacesOrigin(badIngest, page, SETTINGS), badIngest).toBeNull();
    }

    expect(
      resolveTrustedWorkspacesOrigin(INGEST, page, {
        clientId: 'qits-spa',
        platformDomain: 'qits.other.org',
        idpOrigin: 'https://idp.qits.other.org',
      }),
    ).toBeNull();
    expect(
      resolveTrustedWorkspacesOrigin(INGEST, page, {
        clientId: 'qits-spa',
        platformDomain: 'myproj.example.org',
        idpOrigin: 'https://idp.myproj.example.org',
      }),
    ).toBeNull();
    expect(
      resolveTrustedWorkspacesOrigin(INGEST, page, {
        clientId: 'qits-spa',
        platformDomain: 'qits.example.org',
        idpOrigin: 'https://idp.qits.other.org',
      }),
    ).toBeNull();
    expect(
      resolveTrustedWorkspacesOrigin(INGEST, page, {
        clientId: 'qits-spa',
        platformDomain: '',
        idpOrigin: '',
      }),
    ).toBeNull();
  });

  it('rejects non-ws schemes in isPlatformSocketUrl and admits sibling-derived platformDomain sockets', () => {
    expect(
      isPlatformSocketUrl(
        'https://workspaces.qits.example.org/workspaces/agent/a1/audio',
        'https://app.myproj.example.org/',
        'qits.example.org',
      ),
    ).toBe(false);
    expect(
      isPlatformSocketUrl(
        'wss://workspaces.qits.example.org/workspaces/agent/a1/audio',
        'https://app.myproj.example.org/',
        'qits.example.org',
      ),
    ).toBe(true);
    expect(
      isPlatformSocketUrl(
        'ws://localhost:8080/workspaces/agent/a1/audio',
        'http://localhost:4200/',
        'qits.example.org',
      ),
    ).toBe(true);
    expect(
      isPlatformSocketUrl(
        'ws://localhost:8080/workspaces/agent/a1/audio',
        'https://app.myproj.example.org/',
        'qits.example.org',
      ),
    ).toBe(false);
  });
});

describe('resolveTrustedProjectsOrigin & resolveCurrentProjectSlug (qits-6151)', () => {
  const INGEST = 'https://workspaces.qits.example.org/workspaces/api/capture';

  it('maps trusted workspaces origins to projects origins and passes loopback through', () => {
    expect(resolveTrustedProjectsOrigin('https://workspaces.qits.example.org')).toBe(
      'https://projects.qits.example.org',
    );
    expect(resolveTrustedProjectsOrigin('https://workspaces.qits.sub.example.org')).toBe(
      'https://projects.qits.sub.example.org',
    );
    expect(resolveTrustedProjectsOrigin('http://localhost:8080')).toBe('http://localhost:8080');
    expect(resolveTrustedProjectsOrigin('http://localhost:80')).toBe('http://localhost');
    expect(resolveTrustedProjectsOrigin('http://127.0.0.1:4200')).toBe('http://127.0.0.1:4200');
  });

  it('returns null for untrusted or non-workspaces origins', () => {
    for (const bad of [
      null,
      undefined,
      '',
      'https://projects.qits.example.org',
      'https://other.qits.example.org',
      'http://workspaces.qits.example.org',
      'https://workspaces.qits.example.org:8443',
      'https://workspaces.qits.example.org:443',
      'https://workspaces.qits.example.org.',
      'https://user:pw@workspaces.qits.example.org',
      'https://workspaces.qits.dev',
      'https://evil.test',
    ]) {
      expect(resolveTrustedProjectsOrigin(bad), String(bad)).toBeNull();
    }
  });

  it('resolves project slug from resource attributes, sibling subdomains, and defaults to qits', () => {
    expect(
      resolveCurrentProjectSlug(INGEST, 'https://shop.example.org/', {
        'qits.project.slug': 'explicit-slug',
        'qits.project.id': 'explicit-id',
      }),
    ).toBe('explicit-slug');
    expect(
      resolveCurrentProjectSlug(INGEST, 'https://shop.example.org/', {
        'qits.project.slug': '   ',
        'qits.project.id': 'proj-uuid-1',
      }),
    ).toBe('proj-uuid-1');

    expect(resolveCurrentProjectSlug(INGEST, 'https://shop.example.org/', {})).toBe('shop');
    expect(resolveCurrentProjectSlug(INGEST, 'https://app.shop.example.org/dashboard', {})).toBe(
      'shop',
    );
    expect(resolveCurrentProjectSlug(INGEST, 'https://qits.example.org/', {})).toBe('qits');
    expect(resolveCurrentProjectSlug(INGEST, 'https://ci.qits.example.org/runs', {})).toBe('qits');

    // Loopback, public, nodes, foreign, or missing ingest default to 'qits'.
    expect(resolveCurrentProjectSlug(INGEST, 'http://localhost:4200/', {})).toBe('qits');
    expect(resolveCurrentProjectSlug(INGEST, 'https://public.example.org/', {})).toBe('qits');
    expect(resolveCurrentProjectSlug(INGEST, 'https://web1.nodes.example.org/', {})).toBe('qits');
    expect(resolveCurrentProjectSlug(INGEST, 'https://evil.test/', {})).toBe('qits');
    expect(resolveCurrentProjectSlug(null, 'https://shop.example.org/', {})).toBe('qits');
  });
});
