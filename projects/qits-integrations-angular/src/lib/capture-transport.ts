import type { CaptureRelay } from './capture-config';
import type { CapturePayload } from './capture-payload';

/**
 * Probe the capture ingest with an OPTIONS: qits' CORS route answers 204 where the API exists; a
 * backend without it 404s and an unreachable host throws — both mean "hide the button". A relayed
 * config section proves intent, this proves the POST would actually land. The platform's ingress
 * gate refuses an OPTIONS that is not a preflight and carries no credential (401), so a caller
 * passes `fetchFn` that carries the person's bearer, as for the POST (qits-5088); the default
 * resolves `window.fetch` at call time.
 */
export async function captureApiAvailable(
  relay: CaptureRelay,
  fetchFn: CaptureFetch = (u, i) => window.fetch(u, i),
): Promise<boolean> {
  try {
    const response = await fetchFn(relay.ingestUrl, { method: 'OPTIONS' });
    return response.ok;
  } catch {
    return false;
  }
}

export class CaptureError extends Error {}

/** The `fetch` a capture POST goes through: the global one, or e.g. the bearer-carrying one. */
export type CaptureFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Gzip-POST the payload; resolves the qualified id of the filed ticket from the 201 body
 * (`{"work":{"qualifiedId":"qits-1"}}`). The ingest requires a person's bearer, so a caller
 * passes `fetchFn` that carries it; the default resolves `window.fetch` at call time.
 */
export async function postCapture(
  payload: CapturePayload,
  url: string,
  fetchFn: CaptureFetch = (u, i) => window.fetch(u, i),
): Promise<{ qualifiedId: string }> {
  const body = await gzip(JSON.stringify(payload));
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body,
    });
  } catch {
    throw new CaptureError('Could not reach the qits capture endpoint');
  }
  if (response.status !== 201) {
    throw new CaptureError(`Capture ingest answered ${response.status}`);
  }
  const created = (await response.json()) as { work?: { qualifiedId?: unknown } };
  const qualifiedId = created?.work?.qualifiedId;
  if (typeof qualifiedId !== 'string' || !qualifiedId.trim()) {
    throw new CaptureError('Capture ingest answered no filed ticket');
  }
  return { qualifiedId };
}

// Buffered, not streamed: a streaming fetch body needs `duplex`, and the DOM dominates the
// payload anyway — ~10:1 compression on one buffered body is plenty.
async function gzip(json: string): Promise<ArrayBuffer> {
  const compressed = new Response(json).body!.pipeThrough(new CompressionStream('gzip'));
  return new Response(compressed).arrayBuffer();
}
