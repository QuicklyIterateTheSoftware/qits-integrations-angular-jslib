import { nearestAppComponent } from './app-component';
import { captureOptions, captureRelay } from './capture-config';
import { buildCapturePayload, type CapturePayload, type CaptureSelection } from './capture-payload';
import { CaptureError, postCapture, type CaptureFetch } from './capture-transport';
import { freezeDocument, freezeElement } from './document-freeze';
import { selectorFor } from './element-selector';
import { captureScreenshot } from './screenshot-capture';

export interface CaptureResult {
  /** The qualified id of the filed ticket, e.g. qits-1234. */
  qualifiedId: string;
}

export interface CaptureNowOptions {
  /** Optional user note describing what looks wrong or should change. */
  note?: string;
}

/** A frozen page + screenshot captured before the note dialog opens, ready to POST on submit. */
export interface CaptureSnapshot {
  payload: CapturePayload;
  ingestUrl: string;
}

/**
 * Captures the undisturbed page (picked-element-first frozen HTML, owning `app-*` component
 * selection, and a best-effort PNG screenshot of the visible viewport) without posting yet.
 * Used by `QitsCaptureButton` right after `pickElement` resolves so the note dialog never appears
 * in the screenshot or DOM snapshot.
 */
export async function prepareCaptureSnapshot(target?: Element): Promise<CaptureSnapshot> {
  const relay = captureRelay();
  if (!relay) {
    throw new CaptureError(
      'Capture is not active: config.json reported no capture relay (app running standalone?)',
    );
  }
  const maxBytes = captureOptions().maxDomBytes;
  const dom = freezeDocument(document, { maxBytes, picked: target });
  if (!dom) {
    throw new CaptureError('Could not freeze the document');
  }
  const selection = target ? buildSelection(target, maxBytes) : undefined;
  // When no target was picked, `dom.html` is already in normal visual order — reuse it for the
  // screenshot instead of freezing the document twice. When a target was picked, `dom.html` is
  // picked-element-first, so capture the undisturbed visual page separately.
  const screenshot = await captureScreenshot(document, target ? undefined : dom.html);
  const payload = buildCapturePayload(dom, relay, selection, { screenshot });
  return { payload, ingestUrl: relay.ingestUrl };
}

/** POSTs a previously prepared capture snapshot, attaching an optional user note. */
export function submitCaptureSnapshot(
  snapshot: CaptureSnapshot,
  note?: string,
  fetchFn?: CaptureFetch,
): Promise<CaptureResult> {
  const trimmed = note?.trim();
  const payload: CapturePayload = trimmed
    ? { ...snapshot.payload, note: trimmed }
    : snapshot.payload;
  return postCapture(payload, snapshot.ingestUrl, fetchFn);
}

/**
 * Snapshot the running app into qits: freeze the page (picked-element-first when a target is
 * supplied), capture a best-effort PNG screenshot of the visible viewport, and — when a picked
 * element is supplied — freeze the nearest enclosing `app-*` component's subtree alongside it, then
 * POST to the capture ingest and resolve the qualified id of the filed ticket. The ingest requires
 * a person's bearer: pass `fetchFn` (e.g. `QitsBearerFetch.fetch`) to carry it; the default is the
 * global fetch. The shipped button picks an element, prompts for a note, and shows the filed
 * ticket; custom triggers (withFeatureCapture({renderButton: false})) supply their own target (or
 * none) and follow-through.
 */
export async function captureNow(
  target?: Element,
  fetchFn?: CaptureFetch,
  options?: CaptureNowOptions,
): Promise<CaptureResult> {
  const snapshot = await prepareCaptureSnapshot(target);
  return submitCaptureSnapshot(snapshot, options?.note, fetchFn);
}

/**
 * Freezes the picked element's owning `app-*` component (the pick and everything around it, trimmed
 * to the component boundary) and records the pick's provenance. Best-effort: a subtree that fails to
 * freeze drops the selection, never the whole capture.
 */
function buildSelection(target: Element, maxBytes: number): CaptureSelection | undefined {
  const component = nearestAppComponent(target);
  const frozen = freezeElement(component, { maxBytes, picked: target });
  if (!frozen) {
    return undefined;
  }
  const componentTag = component.tagName.toLowerCase();
  return {
    html: frozen.html,
    truncated: frozen.truncated,
    bytes: frozen.bytes,
    selector: selectorFor(target),
    tag: target.tagName.toLowerCase(),
    component: componentTag.startsWith('app-') ? componentTag : null,
  };
}
