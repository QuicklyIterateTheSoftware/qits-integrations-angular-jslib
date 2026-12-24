import { nearestAppComponent } from './app-component';
import { captureOptions, captureRelay } from './capture-config';
import { buildCapturePayload, type CaptureSelection } from './capture-payload';
import { CaptureError, postCapture, type CaptureFetch } from './capture-transport';
import { freezeDocument, freezeElement } from './document-freeze';
import { selectorFor } from './element-selector';

export interface CaptureResult {
  /** The qualified id of the filed ticket, e.g. qits-1234. */
  qualifiedId: string;
}

/**
 * Snapshot the running app into qits: freeze the page (its `<body>`), and — when a picked element
 * is supplied — the nearest enclosing `app-*` component's subtree alongside it, then POST both to
 * the capture ingest and resolve the qualified id of the filed ticket. The ingest requires a
 * person's bearer: pass `fetchFn` (e.g. `QitsBearerFetch.fetch`) to carry it; the default is the
 * global fetch. The shipped button picks an element and shows the filed ticket; custom triggers
 * (withFeatureCapture({renderButton: false})) supply their own target (or none) and follow-through.
 */
export async function captureNow(target?: Element, fetchFn?: CaptureFetch): Promise<CaptureResult> {
  const relay = captureRelay();
  if (!relay) {
    throw new CaptureError(
      'Capture is not active: config.json reported no capture relay (app running standalone?)',
    );
  }
  const maxBytes = captureOptions().maxDomBytes;
  const dom = freezeDocument(document, { maxBytes });
  if (!dom) {
    throw new CaptureError('Could not freeze the document');
  }
  const selection = target ? buildSelection(target, maxBytes) : undefined;
  return postCapture(buildCapturePayload(dom, relay, selection), relay.ingestUrl, fetchFn);
}

/**
 * Freezes the picked element's owning `app-*` component (the pick and everything around it, trimmed
 * to the component boundary) and records the pick's provenance. Best-effort: a subtree that fails to
 * freeze drops the selection, never the whole capture.
 */
function buildSelection(target: Element, maxBytes: number): CaptureSelection | undefined {
  const component = nearestAppComponent(target);
  const frozen = freezeElement(component, { maxBytes });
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
