import {
  APP_BOOTSTRAP_LISTENER,
  ApplicationRef,
  createComponent,
  EnvironmentInjector,
  inject,
  provideEnvironmentInitializer,
} from '@angular/core';
import { QitsCaptureButton } from './capture-button.component';
import { captureOptions, captureRelay, setCaptureOptions } from './capture-config';
import type { CaptureFeatureOptions } from './capture-config';
import { captureApiAvailable, type CaptureFetch } from './capture-transport';
import { QitsBearerFetch } from './sign-in/bearer-fetch';
import type { QitsIntegrationFeature } from './provide-qits-integration';

/**
 * Feature capture for provideQitsIntegration: the floaty capture button (see
 * QitsCaptureButton), gated by config.json's `capture` relay — standalone runs and capture-less
 * backends show no button. The code always ships; the button appears only where a qits can
 * receive. `renderButton: false` keeps everything but the button: trigger via captureNow().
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
          return () => mountCaptureButton(appRef, environmentInjector, fetchFn);
        },
      },
    ],
  };
}

let mounted = false;

/** Exported for specs; not part of the public API. */
export async function mountCaptureButton(
  appRef: ApplicationRef,
  environmentInjector: EnvironmentInjector,
  fetchFn?: CaptureFetch,
): Promise<void> {
  const relay = captureRelay();
  if (mounted || !relay || !captureOptions().renderButton) {
    return;
  }
  // The relay proves intent; the OPTIONS probe proves the ingest exists AND is reachable from
  // this browser (a 404-ing or unreachable target keeps the button hidden instead of doomed).
  if (!(await captureApiAvailable(relay, fetchFn)) || mounted) {
    return;
  }
  mounted = true;
  const ref = createComponent(QitsCaptureButton, { environmentInjector });
  // An attached view participates in appRef.tick() — signals + OnPush keep it zoneless-correct.
  appRef.attachView(ref.hostView);
  document.body.appendChild(ref.location.nativeElement);
}

/** Test seam: the module-level mounted flag would otherwise leak across specs. */
export function resetCaptureButtonMountForTesting(): void {
  mounted = false;
}
