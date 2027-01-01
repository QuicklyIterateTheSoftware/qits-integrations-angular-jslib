import {
  APP_BOOTSTRAP_LISTENER,
  ApplicationRef,
  createComponent,
  DestroyRef,
  EnvironmentInjector,
  inject,
  provideEnvironmentInitializer,
} from '@angular/core';
import { NavigationEnd, Router, ROUTES } from '@angular/router';
import { captureOptions, captureRelay, setCaptureOptions } from './capture-config';
import type { CaptureFeatureOptions } from './capture-config';
import { captureApiAvailable, type CaptureFetch } from './capture-transport';
import { QitsBearerFetch } from './sign-in/bearer-fetch';
import { isCallbackUrl } from './sign-in/sign-in-settings';
import type { QitsIntegrationFeature } from './provide-qits-integration';

/**
 * Feature capture for provideQitsIntegration: the floaty capture button (see
 * QitsCaptureButton), gated by config.json's `capture` relay — standalone runs and capture-less
 * backends show no button. The code always ships; the button appears only where a qits can
 * receive. `renderButton: false` keeps everything but the button: trigger via captureNow().
 *
 * In an app with a router the ingest is probed once a page other than `/auth/callback` has opened
 * (qits-5167): on the callback page there is no bearer yet, and the probe runs once per page load.
 */
export function withFeatureCapture(options?: CaptureFeatureOptions): QitsIntegrationFeature {
  return {
    providers: [
      provideEnvironmentInitializer(() => setCaptureOptions(options ?? {})),
      {
        provide: APP_BOOTSTRAP_LISTENER,
        multi: true,
        useFactory: () => {
          // Injected in the factory: inside the listener the injection context is gone, and an
          // app initializer could not inject ApplicationRef at all (cyclic — it is still being
          // constructed there; bootstrap listeners run after it exists).
          const appRef = inject(ApplicationRef);
          const environmentInjector = inject(EnvironmentInjector);
          // The probe carries the bearer, as the POST does: the ingress refuses it without one.
          const bearerFetch = inject(QitsBearerFetch, { optional: true });
          const fetchFn: CaptureFetch | undefined = bearerFetch
            ? (u, i) => bearerFetch.fetch(u, i)
            : undefined;
          return () => {
            if (!buttonWanted()) return;
            onceOffCallback(
              environmentInjector,
              () => void mountCaptureButton(appRef, environmentInjector, fetchFn),
            );
          };
        },
      },
    ],
  };
}

/**
 * Runs `action` once a navigation has ended outside the sign-in callback: at once when the last one
 * already did, or when the app has no router. Never when `injector` is destroyed first.
 */
function onceOffCallback(injector: EnvironmentInjector, action: () => void): void {
  // Router is provided in root, so it can be injected in every app. Only an app that set routing up
  // provides ROUTES, and only there will a navigation ever end.
  if (!injector.get(ROUTES, null)) {
    action();
    return;
  }
  const router = injector.get(Router);
  // Not `router.navigated` and `router.url`: a cancelled first navigation sets them to true and '/'.
  const opened = router.lastSuccessfulNavigation()?.finalUrl;
  if (opened && !isCallbackUrl(router.serializeUrl(opened))) {
    action();
    return;
  }
  const events = router.events.subscribe((event) => {
    if (!(event instanceof NavigationEnd) || isCallbackUrl(event.urlAfterRedirects)) return;
    events.unsubscribe();
    forget();
    action();
  });
  const forget = injector.get(DestroyRef).onDestroy(() => events.unsubscribe());
}

type CaptureButtonModule = typeof import('./capture-button.component');

// The one place QitsCaptureButton is imported. Dynamic on purpose: ng-packagr splits it into a
// lazy FESM chunk so dark/standalone and `renderButton: false` apps never download the dock UI
// (qits-6144).
const defaultCaptureButtonLoader = (): Promise<CaptureButtonModule> =>
  import('./capture-button.component');
let captureButtonLoader: () => Promise<CaptureButtonModule> = defaultCaptureButtonLoader;

/** Test seam: replace the capture button loader to count calls or simulate a failed chunk load. */
export function setCaptureButtonLoaderForTesting(loader: () => Promise<CaptureButtonModule>): void {
  captureButtonLoader = loader;
}

let mounted = false;
let mounting = false;

/** Whether there is a button to probe for: capture is lit, the app wants one, and none is there. */
function buttonWanted(): boolean {
  return !mounted && !mounting && !!captureRelay() && captureOptions().renderButton;
}

/** Exported for specs; not part of the public API. */
export async function mountCaptureButton(
  appRef: ApplicationRef,
  environmentInjector: EnvironmentInjector,
  fetchFn?: CaptureFetch,
): Promise<void> {
  const relay = captureRelay();
  if (!relay || !buttonWanted()) {
    return;
  }
  mounting = true;
  try {
    // The relay proves intent; the OPTIONS probe proves the ingest exists AND is reachable from
    // this browser (a 404-ing or unreachable target keeps the button hidden instead of doomed).
    if (!(await captureApiAvailable(relay, fetchFn)) || mounted) {
      return;
    }
    if (appRef.destroyed || environmentInjector.destroyed) {
      return;
    }
    let mod: CaptureButtonModule;
    try {
      mod = await captureButtonLoader();
    } catch {
      return;
    }
    if (mounted || appRef.destroyed || environmentInjector.destroyed) {
      return;
    }
    mounted = true;
    const ref = createComponent(mod.default, { environmentInjector });
    // An attached view participates in appRef.tick() — signals + OnPush keep it zoneless-correct.
    appRef.attachView(ref.hostView);
    document.body.appendChild(ref.location.nativeElement);
  } finally {
    mounting = false;
  }
}

/** Test seam: the module-level mount guards and loader would otherwise leak across specs. */
export function resetCaptureButtonMountForTesting(): void {
  mounted = false;
  mounting = false;
  captureButtonLoader = defaultCaptureButtonLoader;
}
