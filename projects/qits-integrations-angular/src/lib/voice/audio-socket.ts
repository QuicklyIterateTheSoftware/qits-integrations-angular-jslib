import { DOCUMENT, inject, InjectionToken } from '@angular/core';
import {
  BEARER_PROTOCOL,
  WEB_SOCKET_CLOSED,
  WEB_SOCKET_CONNECTING,
} from '../sign-in/bearer-web-socket';
import { QitsTokens } from '../sign-in/qits-tokens';
import { isPlatformSocketUrl, QITS_SIGN_IN } from '../sign-in/sign-in-settings';

/**
 * Binary WebSocket seam for the agent voice audio bridge (qits-6046, qits-6140). `WebSocketLike` /
 * `BearerWebSocket` only forwards string frames and does not set `binaryType` on its
 * asynchronously constructed browser `WebSocket`, so the audio bridge uses this binary-aware
 * socket factory instead.
 */
export interface AudioWebSocketLike {
  readonly url: string;
  binaryType: BinaryType;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  readonly readyState: number;
  send(data: BufferSource): void;
  close(code?: number, reason?: string): void;
}

/** Opens a binary WebSocket at an absolute `ws://` or `wss://` URL. */
export type AudioWebSocketFactory = (url: string, protocols?: string[]) => AudioWebSocketLike;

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
      this.onclose?.(abnormalCloseEvent());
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
 * Injectable factory for binary agent audio bridge WebSockets (qits-6046, qits-6140). When bearer
 * sign-in is configured (`provideQitsBearerSignIn`), opens a {@link BearerBinaryWebSocket} that
 * offers `['qits.bearer', <accessToken>]` on trusted platform URLs and configures
 * `binaryType = 'arraybuffer'`.
 */
export const QITS_AUDIO_WEB_SOCKET = new InjectionToken<AudioWebSocketFactory>(
  'QITS_AUDIO_WEB_SOCKET',
  {
    providedIn: 'root',
    factory: () => {
      const signIn = inject(QITS_SIGN_IN, { optional: true });
      const tokens = signIn ? inject(QitsTokens, { optional: true }) : null;
      if (!signIn || !tokens) return openNativeBinarySocket;
      const doc = inject(DOCUMENT);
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
    },
  },
);
