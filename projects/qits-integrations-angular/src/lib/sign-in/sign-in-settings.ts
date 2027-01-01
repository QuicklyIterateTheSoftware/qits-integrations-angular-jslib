import { isPlatformBrowser } from '@angular/common';
import { DOCUMENT, inject, InjectionToken, PLATFORM_ID } from '@angular/core';

/** What `provideQitsBearerSignIn` takes. */
export interface QitsBearerSignInOptions {
  /**
   * The idp's public PKCE client: `qits-spa` for a page deployed under the platform domain,
   * `qits-landing-dev` under `ng serve` (its only redirect is
   * `http://{localhost|127.0.0.1|[::1]}:<port>/auth/callback`).
   */
  readonly clientId: string;
  /**
   * The platform domain, e.g. `qits.example.com`: the landing app answers at its apex, every other
   * application at `<label>.<domain>`. Leave it out on a deployed page: it is then read from the
   * page's hostname ({@link platformDomainOf}). Set it under `ng serve`, where the page is on
   * localhost.
   */
  readonly platformDomain?: string | null;
  /** The idp's origin, no trailing slash. Default `https://idp.<platform domain>`. */
  readonly idpOrigin?: string | null;
  /**
   * Put `auth/callback` ({@link QitsAuthCallbackPage}) in front of the app's routes. Default true;
   * false when the app places `qitsAuthCallbackRoute` itself.
   */
  readonly callbackRoute?: boolean;
}

/** The sign-in's settings, resolved for this page. */
export interface QitsSignInSettings {
  readonly clientId: string;
  /** The platform domain; `''` on the server when none was given. */
  readonly platformDomain: string;
  /** The idp's origin, no trailing slash; `''` when there is no platform domain. */
  readonly idpOrigin: string;
}

/** The route the idp sends the visitor back to; the redirect URI is `<page origin>/auth/callback`. */
export const CALLBACK_PATH = '/auth/callback';

/** Whether an in-app URL is {@link CALLBACK_PATH}, whatever its query and fragment (qits-5167). */
export function isCallbackUrl(url: string): boolean {
  return url.split(/[?#]/, 1)[0] === CALLBACK_PATH;
}

/** The sign-in's settings. `provideQitsBearerSignIn` provides it; a spec may give its own. */
export const QITS_SIGN_IN = new InjectionToken<QitsSignInSettings>('QITS_SIGN_IN');

/**
 * The platform domain a page at `hostname` belongs to. The landing app is served at the apex,
 * `qits.<domain>`; every other platform page at `<label>.qits.<domain>`. So a hostname whose first
 * label is `qits` is the apex itself, and any other loses its first label.
 */
export function platformDomainOf(hostname: string): string {
  const labels = hostname.split('.');
  if (labels.length < 2 || labels[0] === 'qits') return hostname;
  return labels.slice(1).join('.');
}

/** Resolves the options against this page (`provideQitsBearerSignIn`'s factory for {@link QITS_SIGN_IN}). */
export function resolveSignInSettings(options: QitsBearerSignInOptions): QitsSignInSettings {
  if (!options.clientId) throw new Error('provideQitsBearerSignIn needs a clientId.');
  const browser = isPlatformBrowser(inject(PLATFORM_ID));
  const hostname = browser ? inject(DOCUMENT).location.hostname : '';
  const platformDomain =
    options.platformDomain ||
    platformDomainFromIdpOrigin(options.idpOrigin) ||
    (hostname ? platformDomainOf(hostname) : '');
  const idpOrigin = (
    options.idpOrigin || (platformDomain ? `https://idp.${platformDomain}` : '')
  ).replace(/\/+$/, '');
  return { clientId: options.clientId, platformDomain, idpOrigin };
}

/**
 * True for a URL on `public.<platform domain>`, on `public.<domain>` (the platform domain is
 * `qits.<domain>`) or on a name under either, whatever its scheme or port. Those hosts serve the
 * public internet and may be hostile, so no token goes there (qits-3523, qits-5005, qits-5079).
 */
export function isPublicUrl(url: string, base: string, platformDomain: string): boolean {
  if (!URL.canParse(url, base)) return false;
  // The URL parser has mapped a host outside ASCII already (a fullwidth p, an ideographic full stop).
  const host = bareHost(new URL(url, base).hostname);
  return [bareHost(platformDomain), domainOf(platformDomain)].some(
    (domain) => !!domain && (host === `public.${domain}` || host.endsWith(`.public.${domain}`)),
  );
}

/** Lower case, without dots at either end. */
function bareHost(host: string): string {
  return host.toLowerCase().replace(/^\.+|\.+$/g, '');
}

/** `<domain>` of a platform domain `qits.<domain>`; `''` for any other. */
function domainOf(platformDomain: string): string {
  const domain = bareHost(platformDomain);
  return domain.startsWith('qits.') ? domain.slice('qits.'.length) : '';
}

/**
 * True for exactly `https://nodes.<domain>` on the default port, the service that manages the nodes
 * (qits-5014). It compares the URL as written: user info, upper case, a trailing dot or another port
 * is no match. A `<domain>` of one label has no such host: `nodes.dev` would be somebody else's.
 */
function isNodesUrl(url: string, target: URL, platformDomain: string): boolean {
  const domain = domainOf(platformDomain);
  const origin = `https://nodes.${domain}`;
  return (
    domain.includes('.') &&
    target.origin === origin &&
    !target.username &&
    !target.password &&
    /^(:443)?([/?#]|$)/.test(url.startsWith(origin) ? url.slice(origin.length) : 'x')
  );
}

/** True for a name under `nodes.<domain>`: a node, or what it serves (`public.<node>.nodes.<domain>`). */
function isBelowNodes(target: URL, platformDomain: string): boolean {
  const domain = domainOf(platformDomain);
  return !!domain && bareHost(target.hostname).endsWith(`.nodes.${domain}`);
}

/**
 * True for a URL that gets the bearer: this page's own origin (a relative URL included), an `https`
 * host that is the platform domain or a name under it, or exactly `https://nodes.<domain>`, where
 * the platform domain is `qits.<domain>`. Nothing else ever sees the token.
 *
 * Never a public host ({@link isPublicUrl}) or a name under `nodes.<domain>`, not even for a page on
 * it: being the page's own origin does not make that host the platform's. Its calls go out without
 * the bearer, and its 401 starts no sign-in.
 */
export function isPlatformUrl(url: string, base: string, platformDomain: string): boolean {
  let target: URL;
  let page: URL;
  try {
    page = new URL(base);
    target = new URL(url, page);
  } catch {
    return false;
  }
  if (isPublicUrl(url, base, platformDomain) || isBelowNodes(target, platformDomain)) return false;
  if (target.origin === page.origin) return true;
  if (isLoopbackTargetPair(page, target)) return true;
  if (!platformDomain || target.protocol !== 'https:') return false;
  const host = target.hostname;
  return (
    host === platformDomain ||
    host.endsWith(`.${platformDomain}`) ||
    isNodesUrl(url, target, platformDomain)
  );
}

/** {@link isPlatformUrl} for a WebSocket: `wss` counts as `https`, and `ws` as `http`. */
export function isPlatformSocketUrl(url: string, base: string, platformDomain: string): boolean {
  const httpUrl = url.replace(/^ws(s?):/i, 'http$1:');
  if (httpUrl === url) return false;
  return isPlatformUrl(httpUrl, base, platformDomain);
}

const ASCII_HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DISALLOWED_PRIVATE_SUBDOMAIN_LABELS = new Set(['public', 'nodes', 'node', 'qits']);

interface ParsedStrictOrigin {
  readonly protocol: 'http:' | 'https:';
  readonly host: string;
  readonly port: string;
  readonly origin: string;
}

function hasWhitespaceOrControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function parseStrictOrigin(rawUrl: string): ParsedStrictOrigin | null {
  if (!rawUrl || hasWhitespaceOrControl(rawUrl)) return null;
  let protocol: 'http:' | 'https:';
  let rest: string;
  if (/^https:\/\//i.test(rawUrl)) {
    protocol = 'https:';
    rest = rawUrl.slice('https://'.length);
  } else if (/^http:\/\//i.test(rawUrl)) {
    protocol = 'http:';
    rest = rawUrl.slice('http://'.length);
  } else {
    return null;
  }

  const slashIdx = rest.search(/[/?#]/);
  const authority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  if (!authority || !/^[a-zA-Z0-9.:-]+$/.test(authority)) return null;

  let rawHost = authority;
  let port = '';
  const colonIdx = authority.indexOf(':');
  if (colonIdx !== -1) {
    if (authority.indexOf(':', colonIdx + 1) !== -1) return null;
    rawHost = authority.slice(0, colonIdx);
    port = authority.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(port)) return null;
    const portNum = Number(port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
  }

  const host = rawHost.toLowerCase();
  if (!host || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return null;
  for (const label of host.split('.')) {
    if (!ASCII_HOST_LABEL.test(label)) return null;
  }

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== protocol || parsed.username || parsed.password) return null;
    if (parsed.hostname.toLowerCase() !== host) return null;
  } catch {
    return null;
  }

  const defaultPort =
    (protocol === 'http:' && port === '80') || (protocol === 'https:' && port === '443');
  const origin = port && !defaultPort ? `${protocol}//${host}:${port}` : `${protocol}//${host}`;
  return { protocol, host, port, origin };
}

function isStrictLoopbackOrigin(parsed: ParsedStrictOrigin): boolean {
  return (
    parsed.protocol === 'http:' && (parsed.host === 'localhost' || parsed.host === '127.0.0.1')
  );
}

function isStrictHttpsHost(parsed: ParsedStrictOrigin): boolean {
  return parsed.protocol === 'https:' && parsed.port === '';
}

function isLoopbackTargetPair(page: URL, target: URL): boolean {
  if (page.protocol !== 'http:' || target.protocol !== 'http:') return false;
  if (page.username || page.password || target.username || target.password) return false;
  const pageHost = page.hostname.toLowerCase();
  const targetHost = target.hostname.toLowerCase();
  return (
    (pageHost === 'localhost' || pageHost === '127.0.0.1') &&
    (targetHost === 'localhost' || targetHost === '127.0.0.1')
  );
}

function platformDomainFromIdpOrigin(idpOrigin: string | null | undefined): string {
  if (!idpOrigin) return '';
  const parsed = parseStrictOrigin(idpOrigin.replace(/\/+$/, ''));
  if (!parsed || !isStrictHttpsHost(parsed)) return '';
  if (!parsed.host.startsWith('idp.qits.')) return '';
  const platformDomain = parsed.host.slice('idp.'.length);
  const rootDomain = domainOf(platformDomain);
  if (!rootDomain || !rootDomain.includes('.')) return '';
  return platformDomain;
}

function isPrivateHostUnderRoot(host: string, rootDomain: string): boolean {
  const suffix = `.${rootDomain}`;
  if (!host.endsWith(suffix)) return false;
  const prefix = host.slice(0, -suffix.length);
  if (!prefix) return false;
  const labels = prefix.split('.');
  if (labels.length === 1) {
    const label = labels[0];
    return label === 'qits' || !DISALLOWED_PRIVATE_SUBDOMAIN_LABELS.has(label);
  }
  if (labels.length === 2) {
    const [app, second] = labels;
    if (second === 'qits') return app !== 'public';
    return !DISALLOWED_PRIVATE_SUBDOMAIN_LABELS.has(second);
  }
  return false;
}

function settingsBelongsToRootDomain(settings: QitsSignInSettings, rootDomain: string): boolean {
  const expectedPlatformDomain = `qits.${rootDomain}`;
  const rawPlatformDomain = settings.platformDomain?.trim() ?? '';
  const rawIdpOrigin = settings.idpOrigin?.trim() ?? '';
  if (!rawPlatformDomain && !rawIdpOrigin) return false;

  if (rawPlatformDomain && bareHost(rawPlatformDomain) !== expectedPlatformDomain) {
    return false;
  }
  if (rawIdpOrigin) {
    const parsedIdp = parseStrictOrigin(rawIdpOrigin.replace(/\/+$/, ''));
    if (!parsedIdp || !isStrictHttpsHost(parsedIdp)) return false;
    const isIdpOnRoot =
      parsedIdp.host === expectedPlatformDomain ||
      (parsedIdp.host.endsWith(`.${expectedPlatformDomain}`) &&
        parsedIdp.host !== `public.${expectedPlatformDomain}` &&
        !parsedIdp.host.endsWith(`.public.${expectedPlatformDomain}`));
    if (!isIdpOnRoot) return false;
  }
  return true;
}

/**
 * Resolves a trusted `qits-workspaces` origin from `capture.ingestUrl` for the current page
 * (qits-6140), or `null` if either the ingest URL, the page origin, or the sign-in settings do not
 * satisfy strict same-root private subdomain / loopback rules.
 *
 * Admitted pairs:
 * - `ingestUrl` origin `https://workspaces.qits.<rootDomain>` (no port, no userinfo, ASCII host,
 *   `<rootDomain>` containing at least one dot) with a page on `qits.<rootDomain>`,
 *   `<app>.qits.<rootDomain>` (`<app> !== 'public'`), `<project>.<rootDomain>`,
 *   `<app>.<project>.<rootDomain>`, or loopback `http://localhost[:port]` / `http://127.0.0.1[:port]`.
 * - Loopback `ingestUrl` (`http://localhost[:port]` / `http://127.0.0.1[:port]`) when the page is
 *   also loopback.
 *
 * Strictly refuses `public.<rootDomain>`, `*.public.<rootDomain>`, `public.qits.<rootDomain>`,
 * `*.public.qits.<rootDomain>`, `nodes.<rootDomain>`, `*.nodes.<rootDomain>`, `node.<rootDomain>`,
 * `*.node.<rootDomain>`, apex `<rootDomain>`, non-HTTPS non-loopback, custom ports on HTTPS,
 * userinfo, non-ASCII hosts, and foreign domains.
 */
export function resolveTrustedWorkspacesOrigin(
  ingestUrl: string | null | undefined,
  pageHref: string | null | undefined,
  settings?: QitsSignInSettings | null,
): string | null {
  if (!ingestUrl || !pageHref) return null;
  const ingest = parseStrictOrigin(ingestUrl);
  const page = parseStrictOrigin(pageHref);
  if (!ingest || !page) return null;

  if (isStrictLoopbackOrigin(ingest)) {
    return isStrictLoopbackOrigin(page) ? ingest.origin : null;
  }

  if (!isStrictHttpsHost(ingest) || !ingest.host.startsWith('workspaces.qits.')) {
    return null;
  }
  const rootDomain = ingest.host.slice('workspaces.qits.'.length);
  if (!rootDomain || !rootDomain.includes('.')) return null;

  const pageTrusted =
    isStrictLoopbackOrigin(page) ||
    (isStrictHttpsHost(page) && isPrivateHostUnderRoot(page.host, rootDomain));
  if (!pageTrusted) return null;

  if (settings && !settingsBelongsToRootDomain(settings, rootDomain)) {
    return null;
  }

  return ingest.origin;
}

/**
 * Derives the trusted `qits-projects` origin from an already-validated `qits-workspaces` origin
 * (qits-6151): maps `https://workspaces.qits.<rootDomain>` to `https://projects.qits.<rootDomain>`,
 * passes loopback (`http://localhost[:port]` / `http://127.0.0.1[:port]`) through, and returns
 * `null` for any other input.
 */
export function resolveTrustedProjectsOrigin(
  workspacesOrigin: string | null | undefined,
): string | null {
  if (!workspacesOrigin) return null;
  const parsed = parseStrictOrigin(workspacesOrigin);
  if (!parsed) return null;

  if (isStrictLoopbackOrigin(parsed)) {
    return parsed.origin;
  }

  if (!isStrictHttpsHost(parsed) || !parsed.host.startsWith('workspaces.qits.')) {
    return null;
  }
  const rootDomain = parsed.host.slice('workspaces.qits.'.length);
  if (!rootDomain || !rootDomain.includes('.')) return null;

  return `https://projects.qits.${rootDomain}`;
}

/**
 * Resolves the current project slug for browser-initiated Ad Hoc agent creation (qits-6151):
 * prefers `resourceAttributes['qits.project.slug']`, then `resourceAttributes['qits.project.id']`,
 * then derives `<project>` from a trusted `<project>.<rootDomain>` or `<app>.<project>.<rootDomain>`
 * page host (or `'qits'` for `qits.<rootDomain>` / `<app>.qits.<rootDomain>`), falling back to
 * `'qits'`.
 */
export function resolveCurrentProjectSlug(
  ingestUrl: string | null | undefined,
  pageHref: string | null | undefined,
  resourceAttributes?: Readonly<Record<string, string | null | undefined>> | null,
): string {
  const fromSlug = resourceAttributes?.['qits.project.slug']?.trim();
  if (fromSlug) return fromSlug;
  const fromId = resourceAttributes?.['qits.project.id']?.trim();
  if (fromId) return fromId;

  if (ingestUrl && pageHref) {
    const ingest = parseStrictOrigin(ingestUrl);
    const page = parseStrictOrigin(pageHref);
    if (
      ingest &&
      page &&
      isStrictHttpsHost(ingest) &&
      ingest.host.startsWith('workspaces.qits.') &&
      isStrictHttpsHost(page)
    ) {
      const rootDomain = ingest.host.slice('workspaces.qits.'.length);
      if (rootDomain && rootDomain.includes('.') && isPrivateHostUnderRoot(page.host, rootDomain)) {
        const prefix = page.host.slice(0, -(rootDomain.length + 1));
        const labels = prefix.split('.');
        if (labels.length === 1 && labels[0]) {
          return labels[0];
        }
        if (labels.length === 2 && labels[1]) {
          return labels[1];
        }
      }
    }
  }

  return 'qits';
}
