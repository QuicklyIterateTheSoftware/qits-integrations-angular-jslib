import {
  DOCUMENT,
  inject,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
  type EnvironmentProviders,
  type Provider,
} from '@angular/core';
import { Router } from '@angular/router';
import { qitsAuthCallbackRoute } from './auth-callback.page';
import { QitsBearerFetch } from './bearer-fetch';
import { BearerWebSocket, QITS_WEB_SOCKET, type WebSocketLike } from './bearer-web-socket';
import { FetchEventSource, QITS_EVENT_SOURCE } from './fetch-event-source';
import { QitsSession } from './qits-session';
import { QitsTokens } from './qits-tokens';
import { QitsSessionExpiry } from './session-expiry';
import {
  isPublicUrl,
  QITS_SIGN_IN,
  resolveSignInSettings,
  type QitsBearerSignInOptions,
} from './sign-in-settings';

/**
 * The bearer sign-in for a platform page (epic qits-543): OIDC authorization code with PKCE against
 * the idp's public client `options.clientId`, the bearer on every platform call, the event stream
 * through `fetch()` with the bearer, WebSockets with the bearer as a subprotocol.
 *
 * - {@link QitsTokens}: the flow, the token store (`sessionStorage`, this tab), the user signed in
 *   last (the `sub` alone, `localStorage`, for an offline relaunch), the refresh ahead of expiry,
 *   one refresh in flight.
 * - {@link QitsSession} (and `qitsSignedInGuard`): signed in means holding a usable token; offline,
 *   being the remembered user, who signs in once the network is back.
 * - {@link QitsSessionExpiry}: a platform call answered 401 and no refresh helps, so the visitor
 *   signs in again (`session-expired:signedOut`), for `qitsBearerInterceptor` and
 *   {@link QitsBearerFetch}.
 * - `auth/callback` ({@link QitsAuthCallbackPage}) in front of the app's routes, unless
 *   `callbackRoute: false`. The redirect URI is `<page origin>/auth/callback`.
 * - {@link QITS_EVENT_SOURCE} opens a {@link FetchEventSource} (onopen, reconnect after a drop,
 *   one refresh on a 401); {@link QITS_WEB_SOCKET} a {@link BearerWebSocket}. On a public host
 *   (`isPublicUrl`) the stream is read without the bearer, and the socket is not opened (1006).
 * - {@link QitsBearerFetch}: `fetch()` with the bearer, and object URLs for `<img>`s and downloads.
 *
 * Not wired here, because `HttpClient` takes it only there: add `qitsBearerInterceptor` to
 * `provideHttpClient(withFetch(), withInterceptors([qitsBearerInterceptor]))`.
 */
export function provideQitsBearerSignIn(options: QitsBearerSignInOptions): EnvironmentProviders {
  const providers: (Provider | EnvironmentProviders)[] = [
    { provide: QITS_SIGN_IN, useFactory: () => resolveSignInSettings(options) },
    QitsTokens,
    QitsSession,
    QitsSessionExpiry,
    QitsBearerFetch,
    {
      provide: QITS_EVENT_SOURCE,
      useFactory: () => {
        const tokens = inject(QitsTokens);
        const isPublic = publicHosts();
        return (url: string) =>
          isPublic(url)
            ? new FetchEventSource(url, async () => null)
            : new FetchEventSource(url, () => tokens.accessToken(), undefined, {
                retryToken: (used) => tokens.retryToken(used),
              });
      },
    },
    {
      provide: QITS_WEB_SOCKET,
      useFactory: () => {
        const tokens = inject(QitsTokens);
        const isPublic = publicHosts();
        return (url: string, protocols?: string[]) =>
          new BearerWebSocket(
            url,
            async () => (isPublic(url) ? null : tokens.accessToken()),
            (to, offered) => new WebSocket(to, offered) as WebSocketLike,
            protocols,
          );
      },
    },
  ];
  if (options.callbackRoute !== false) {
    providers.push(provideEnvironmentInitializer(prependCallbackRoute));
  }
  return makeEnvironmentProviders(providers);
}

/** Whether a URL of this page is on a public host, which gets no bearer. */
function publicHosts(): (url: string) => boolean {
  const { platformDomain } = inject(QITS_SIGN_IN);
  const location = inject(DOCUMENT).location;
  return (url) => isPublicUrl(url, location.href, platformDomain);
}

/**
 * Puts `auth/callback` first in the router's config, so no guard, no `''` shell and no `**` of the
 * app's own comes before it. Runs before the initial navigation; an app without a router, or whose
 * config already has the route at the top, is left as it is.
 */
function prependCallbackRoute(): void {
  const router = inject(Router, { optional: true });
  if (!router || router.config.some((route) => route.path === qitsAuthCallbackRoute.path)) return;
  router.resetConfig([qitsAuthCallbackRoute, ...router.config]);
}
