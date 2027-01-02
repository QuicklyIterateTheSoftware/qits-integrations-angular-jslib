import { DOCUMENT, type Injector } from '@angular/core';
import {
  BEARER_PROTOCOL,
  WEB_SOCKET_CLOSED,
  WEB_SOCKET_CONNECTING,
} from '../sign-in/bearer-web-socket';
import { QitsTokens } from '../sign-in/qits-tokens';
import { isPlatformSocketUrl, QITS_SIGN_IN } from '../sign-in/sign-in-settings';
import type { AudioWebSocketFactory, AudioWebSocketLike } from './voice-tokens';

export {
  QITS_AUDIO_WEB_SOCKET,
  type AudioWebSocketFactory,
  type AudioWebSocketLike,
} from './voice-tokens';

/**
 * Binary WebSocket that authenticates with the bearer token via `Sec-WebSocket-Protocol:
 * qits.bearer, <accessToken>` (matching `qits-workspaces-goservice`'s `selectBearerProtocol` on
 * `kindAudio` upgrades) and sets `binaryType = 'arraybuffer'` immediately upon constructing the
 * underlying browser socket.
 */
export class BearerBinaryWebSocket implements AudioWebSocketLike {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<ArrayBuffer | Blob | string>) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  private _binaryType: BinaryType = 'arraybuffer';
  private socket: AudioWebSocketLike | null = null;
  private closed = false;

  constructor(
    readonly url: string,
    token: () => Promise<string | null>,
    open: AudioWebSocketFactory,
    readonly protocols: readonly string[] = [],
  ) {
    void this.run(token, open);
  }

  get binaryType(): BinaryType {
    return this.socket ? this.socket.binaryType : this._binaryType;
  }

  set binaryType(value: BinaryType) {
    this._binaryType = value;
    if (this.socket) this.socket.binaryType = value;
  }

  get readyState(): number {
    if (this.socket) return this.socket.readyState;
    return this.closed ? WEB_SOCKET_CLOSED : WEB_SOCKET_CONNECTING;
  }

  send(data: BufferSource): void {
    if (!this.socket) throw new Error('The audio socket is not open yet.');
    this.socket.send(data);
  }

  close(code?: number, reason?: string): void {
    if (this.socket) {
      this.socket.close(code, reason);
      return;
    }
    if (this.closed) return;
    this.closed = true;
    this.onclose?.(abnormalCloseEvent(code, reason));
  }

  private async run(
    token: () => Promise<string | null>,
    open: AudioWebSocketFactory,
  ): Promise<void> {
    const bearer = await token().catch(() => null);
    if (this.closed) return;
    if (!bearer) {
      this.closed = true;
      this.onerror?.(new Event('error'));
      this.onclose?.(abnormalCloseEvent(4401, 'unauthorized'));
      return;
    }
    const socket = open(this.url, [BEARER_PROTOCOL, bearer, ...this.protocols]);
    socket.binaryType = this._binaryType;
    socket.onopen = (event) => this.onopen?.(event);
    socket.onmessage = (event) => this.onmessage?.(event);
    socket.onerror = (event) => this.onerror?.(event);
    socket.onclose = (event) => this.onclose?.(event);
    this.socket = socket;
  }
}

function abnormalCloseEvent(code = 1006, reason = ''): CloseEvent {
  return new CloseEvent('close', { code, reason, wasClean: false });
}

function openNativeBinarySocket(url: string, protocols?: string[]): AudioWebSocketLike {
  const ws = new WebSocket(url, protocols);
  ws.binaryType = 'arraybuffer';
  return ws;
}

/**
 * Constructs the default binary agent audio bridge WebSocket factory (qits-6046, qits-6140,
 * qits-6144). When bearer sign-in is configured (`provideQitsBearerSignIn`), opens a
 * {@link BearerBinaryWebSocket} that offers `['qits.bearer', <accessToken>]` on trusted platform
 * URLs and configures `binaryType = 'arraybuffer'`; otherwise falls back to native `WebSocket`.
 */
export function createDefaultAudioSocketFactory(injector: Injector): AudioWebSocketFactory {
  const signIn = injector.get(QITS_SIGN_IN, null);
  const tokens = signIn ? injector.get(QitsTokens, null) : null;
  if (!signIn || !tokens) return openNativeBinarySocket;
  const doc = injector.get(DOCUMENT);
  return (url, protocols) =>
    new BearerBinaryWebSocket(
      url,
      async () =>
        isPlatformSocketUrl(url, doc.location?.href ?? '', signIn.platformDomain)
          ? tokens.accessToken()
          : null,
      openNativeBinarySocket,
      protocols,
    );
}
