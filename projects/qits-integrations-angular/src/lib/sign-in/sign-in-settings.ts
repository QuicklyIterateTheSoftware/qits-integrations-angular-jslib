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
  const platformDomain = options.platformDomain || (hostname ? platformDomainOf(hostname) : '');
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
  return isPlatformUrl(url.replace(/^ws(s?:)/i, 'http$1'), base, platformDomain);
}
