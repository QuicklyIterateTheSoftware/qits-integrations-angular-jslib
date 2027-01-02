import { isPlatformBrowser } from '@angular/common';
import {
  computed,
  DestroyRef,
  DOCUMENT,
  inject,
  Injectable,
  Injector,
  PLATFORM_ID,
  signal,
  type Signal,
} from '@angular/core';
import {
  encodeNativeVoiceCommand,
  getNativeVoiceBridgePort,
  subscribeNativeVoiceBridge,
  type QitsNativeVoiceBridgePort,
  type QitsNativeVoiceCommand,
  type QitsNativeVoiceStateSnapshot,
} from './native-voice-bridge';
import type { VoiceRuntimeHandle } from './voice-runtime';
import type { VoiceBridgeState, VoiceLiveHarness } from './voice-tokens';

/** Where the currently active browser Voice Live session was started from. */
export type QitsVoiceSessionOrigin = 'dock' | 'terminal';

export interface QitsVoiceStartOptions {
  readonly workspacesOrigin: string;
  readonly agentId: string;
  readonly agentLabel?: string | null;
  readonly harness?: VoiceLiveHarness;
  readonly sessionOrigin: QitsVoiceSessionOrigin;
  /**
   * Optional terminal input sender (for example an attached terminal WebSocket). When omitted,
   * when `isTerminalInputAttached()` returns `false`, or when calling it throws, command delivery
   * falls back to the short-lived no-`resize` `/workspaces/agent/{agentId}/terminal` command
   * socket.
   */
  readonly sendTerminalInput?: (data: string) => void;
  readonly isTerminalInputAttached?: () => boolean;
}

export interface QitsVoiceStopOptions {
  readonly sendStopCommand?: boolean;
}

type VoiceRuntimeModule = typeof import('./voice-runtime');

// The one place the heavy voice runtime (AgentVoiceBridge, BrowserAgentAudioEngine, PCM resampler,
// micwire protocol, BearerBinaryWebSocket, terminal command helper) is imported. Dynamic on
// purpose: ng-packagr splits it into a lazy FESM chunk so apps never download it until Voice Live
// is opened or started (qits-6144).
const defaultVoiceRuntimeLoader = (): Promise<VoiceRuntimeModule> => import('./voice-runtime');
let voiceRuntimeLoader: () => Promise<VoiceRuntimeModule> = defaultVoiceRuntimeLoader;

/** Test seam: replace the lazy voice runtime loader to count calls or simulate chunk failures. */
export function setVoiceRuntimeLoaderForTesting(loader: () => Promise<VoiceRuntimeModule>): void {
  voiceRuntimeLoader = loader;
}

/** Test seam: restore the default dynamic import() loader for the voice runtime chunk. */
export function resetVoiceRuntimeLoaderForTesting(): void {
  voiceRuntimeLoader = defaultVoiceRuntimeLoader;
}

/**
 * Lightweight eager tab-wide singleton facade owning the single browser Voice Live session
 * (qits-6140, qits-6144).
 *
 * Exposes reactive signals immediately at startup without pulling the browser audio engine, PCM
 * resampler, micwire protocol, or binary WebSocket stack into the initial bundle. The runtime
 * chunk (`voice-runtime.ts`) is loaded on demand via {@link ensureLoaded} (triggered when opening
 * the Agents popover) or lazily on cold {@link start}. Once loaded, {@link start} runs
 * synchronously into `AudioContext` unlock inside the user click gesture.
 */
@Injectable({ providedIn: 'root' })
export class QitsAgentVoiceService {
  private readonly injector = inject(Injector);
  private readonly nativeBridgePort: QitsNativeVoiceBridgePort | null = isPlatformBrowser(
    inject(PLATFORM_ID),
  )
    ? getNativeVoiceBridgePort(inject(DOCUMENT, { optional: true })?.defaultView)
    : null;
  private readonly _runtime = signal<VoiceRuntimeHandle | null>(null);

  private readonly _nativeState = signal<VoiceBridgeState>('idle');
  private readonly _nativeMuted = signal(false);
  private readonly _nativeError = signal<string | null>(null);
  private readonly _nativeHint = signal<string | null>(null);

  private readonly _agentId = signal<string | null>(null);
  private readonly _agentLabel = signal<string | null>(null);
  private readonly _harness = signal<VoiceLiveHarness | null>(null);
  private readonly _origin = signal<QitsVoiceSessionOrigin | null>(null);
  private readonly _loadError = signal<string | null>(null);

  private loadPromise: Promise<VoiceRuntimeHandle | null> | null = null;
  private startSeq = 0;
  private destroyed = false;

  /** Whether Voice Live calls are delegated to the Android app's native VoiceLiveService bridge. */
  readonly nativeBridge: boolean = this.nativeBridgePort !== null;

  readonly state: Signal<VoiceBridgeState> = computed(() => {
    if (this.nativeBridgePort) return this._nativeState();
    const runtime = this._runtime();
    if (runtime) return runtime.state();
    return this._loadError() ? 'error' : 'idle';
  });
  readonly active: Signal<boolean> = computed(() => {
    if (this.nativeBridgePort) {
      const s = this._nativeState();
      return s === 'requesting-mic' || s === 'connecting' || s === 'reconnecting' || s === 'live';
    }
    return this._runtime()?.active() ?? false;
  });
  readonly live: Signal<boolean> = computed(() => {
    if (this.nativeBridgePort) return this._nativeState() === 'live';
    return this._runtime()?.live() ?? false;
  });
  readonly muted: Signal<boolean> = computed(() => {
    if (this.nativeBridgePort) return this._nativeMuted();
    return this._runtime()?.muted() ?? false;
  });
  readonly error: Signal<string | null> = computed(() => {
    if (this.nativeBridgePort) return this._nativeError();
    return this._runtime()?.error() ?? this._loadError();
  });
  readonly hint: Signal<string | null> = computed(() => {
    if (this.nativeBridgePort) return this._nativeHint();
    return this._runtime()?.hint() ?? null;
  });

  /** Active agent id while a Voice Live session is starting, connecting, or live; otherwise `null`. */
  readonly activeAgentId: Signal<string | null> = computed(() =>
    this.active() ? this._agentId() : null,
  );
  /** Readable label for the active agent while a session is active; otherwise `null`. */
  readonly activeAgentLabel: Signal<string | null> = computed(() =>
    this.active() ? this._agentLabel() : null,
  );
  /** Harness (`'AGY'` or `'CLAUDE'`) of the active session; otherwise `null`. */
  readonly activeHarness: Signal<VoiceLiveHarness | null> = computed(() =>
    this.active() ? this._harness() : null,
  );
  /** Origin (`'dock'` or `'terminal'`) of the active session; otherwise `null`. */
  readonly sessionOrigin: Signal<QitsVoiceSessionOrigin | null> = computed(() =>
    this.active() ? this._origin() : null,
  );
  /**
   * Most recently started agent id, retained across `'error'` transitions so agent-scoped callers
   * can attribute errors to the right agent. Cleared on explicit {@link stop}.
   */
  readonly lastAgentId: Signal<string | null> = this._agentId.asReadonly();

  constructor() {
    let unsubscribeNative: (() => void) | null = null;
    if (this.nativeBridgePort) {
      unsubscribeNative = subscribeNativeVoiceBridge(this.nativeBridgePort, (snapshot) => {
        if (this.destroyed) return;
        this.applyNativeSnapshot(snapshot);
      });
      this.postNativeCommand({ type: 'sync' });
    }

    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      if (unsubscribeNative) {
        unsubscribeNative();
        unsubscribeNative = null;
      }
      if (!this.nativeBridgePort) {
        this.stop({ sendStopCommand: false });
      }
    });
  }

  /** Whether the lazy voice runtime chunk (or native bridge) is ready for synchronous start. */
  isLoaded(): boolean {
    return this.nativeBridgePort !== null || this._runtime() !== null;
  }

  /**
   * Loads and initializes the lazy voice runtime chunk if not yet loaded. Idempotent and
   * deduplicates concurrent loads; clears the cached promise on rejection so retries succeed.
   * No-op when delegating through the Android app's native Voice Live bridge.
   */
  ensureLoaded(): Promise<void> {
    if (this.nativeBridgePort || this._runtime() || this.destroyed) {
      return Promise.resolve();
    }
    if (!this.loadPromise) {
      this.loadPromise = voiceRuntimeLoader()
        .then((mod) => {
          if (this.destroyed) {
            this.loadPromise = null;
            return null;
          }
          const runtime = mod.createVoiceRuntime(this.injector);
          this._runtime.set(runtime);
          this._loadError.set(null);
          return runtime;
        })
        .catch((err) => {
          this.loadPromise = null;
          throw err;
        });
    }
    return this.loadPromise.then(() => undefined);
  }

  /**
   * Starts Voice Live for `options.agentId`.
   *
   * - **Warm path** (when {@link ensureLoaded} has already resolved — guaranteed for clicks inside
   *   the Agents popover): executes synchronously up to `AudioContext` unlock inside the user
   *   click gesture.
   * - **Cold path** (programmatic `start()` before the runtime chunk is loaded): awaits
   *   {@link ensureLoaded} with a generation guard so an intervening {@link stop}, newer
   *   {@link start}, or service teardown aborts cleanly.
   * - If `options.agentId` is already active, returns immediately without reopening the socket.
   * - If a different agent is currently active, cleanly stops that session (sending its harness
   *   stop command first) before starting the new agent.
   */
  start(options: QitsVoiceStartOptions): Promise<void> {
    const agentId = options.agentId.trim();
    if (!agentId || this.destroyed) return Promise.resolve();

    if (this.nativeBridgePort) {
      return this.startWithNativeBridge(agentId, options);
    }

    const runtime = this._runtime();
    if (runtime) {
      this.startSeq++;
      return this.startWithRuntime(runtime, agentId, options);
    }

    const seq = ++this.startSeq;
    this._loadError.set(null);
    return this.ensureLoaded().then(
      () => {
        if (this.destroyed || seq !== this.startSeq) return;
        const loaded = this._runtime();
        if (!loaded) return;
        return this.startWithRuntime(loaded, agentId, options);
      },
      (err) => {
        if (this.destroyed || seq !== this.startSeq) return;
        this._agentId.set(agentId);
        this._agentLabel.set(options.agentLabel?.trim() || agentId);
        this._harness.set(options.harness ?? 'AGY');
        this._origin.set(options.sessionOrigin);
        this._loadError.set(formatVoiceError(err, 'Could not load Voice Live runtime.'));
      },
    );
  }

  /** Toggles microphone mute without interrupting speaker playback or closing sockets. */
  setMuted(muted: boolean): void {
    if (this.nativeBridgePort) {
      if (!this.active()) return;
      this.postNativeCommand({ type: 'setMuted', muted: Boolean(muted) });
      return;
    }
    this._runtime()?.setMuted(muted);
  }

  /** Flips microphone mute state while a session is active. */
  toggleMute(): void {
    if (this.nativeBridgePort) {
      if (!this.active()) return;
      this.postNativeCommand({ type: 'toggleMute' });
      return;
    }
    this._runtime()?.toggleMute();
  }

  /**
   * Stops the active Voice Live session, sending the harness stop command when `sendStopCommand`
   * is true (default `true`) and the bridge is live, tearing down mic/speaker/audio WebSocket,
   * and resetting active state. No-op on the runtime chunk when not yet loaded.
   */
  stop(options?: QitsVoiceStopOptions): void {
    this.startSeq++;
    this._loadError.set(null);
    this._agentId.set(null);
    this._agentLabel.set(null);
    this._harness.set(null);
    this._origin.set(null);

    if (this.nativeBridgePort) {
      this._nativeState.set('idle');
      this._nativeMuted.set(false);
      this._nativeError.set(null);
      this._nativeHint.set(null);
      if (!this.destroyed) {
        this.postNativeCommand({
          type: 'stop',
          sendStopCommand: options?.sendStopCommand ?? true,
        });
      }
      return;
    }

    const runtime = this._runtime();
    if (!runtime) return;
    runtime.stop(options);
  }

  private startWithNativeBridge(agentId: string, options: QitsVoiceStartOptions): Promise<void> {
    if (this.active() && this._agentId() === agentId) {
      return Promise.resolve();
    }

    const harness: VoiceLiveHarness = options.harness ?? 'AGY';
    const label = options.agentLabel?.trim() || agentId;

    this._loadError.set(null);
    this._agentId.set(agentId);
    this._agentLabel.set(label);
    this._harness.set(harness);
    this._origin.set(options.sessionOrigin);
    this._nativeMuted.set(false);
    this._nativeError.set(null);
    this._nativeHint.set(null);
    this._nativeState.set('connecting');

    const sent = this.postNativeCommand({
      type: 'start',
      agentId,
      agentLabel: label,
      harness,
    });
    if (!sent) {
      this._nativeState.set('error');
      this._nativeError.set('Could not reach native Voice Live service.');
    }
    return Promise.resolve();
  }

  private applyNativeSnapshot(snapshot: QitsNativeVoiceStateSnapshot): void {
    this._nativeState.set(snapshot.state);
    const keepLiveMeta = snapshot.state === 'live' || snapshot.state === 'reconnecting';
    this._nativeMuted.set(keepLiveMeta ? snapshot.muted : false);
    this._nativeError.set(snapshot.state === 'error' ? snapshot.error : null);
    this._nativeHint.set(keepLiveMeta ? snapshot.hint : null);

    if (snapshot.state === 'idle') {
      this._agentId.set(null);
      this._agentLabel.set(null);
      this._harness.set(null);
      this._origin.set(null);
      return;
    }

    if (snapshot.agentId) {
      const sameAgent = this._agentId() === snapshot.agentId;
      this._agentId.set(snapshot.agentId);
      this._agentLabel.set(
        snapshot.agentLabel ?? (sameAgent ? this._agentLabel() : null) ?? snapshot.agentId,
      );
      this._harness.set(snapshot.harness ?? (sameAgent ? this._harness() : null));
      if (!sameAgent) {
        this._origin.set(null);
      }
    } else if (snapshot.state === 'error') {
      this._origin.set(null);
    }
  }

  private postNativeCommand(command: QitsNativeVoiceCommand): boolean {
    const port = this.nativeBridgePort;
    if (!port) return false;
    try {
      port.postMessage(encodeNativeVoiceCommand(command));
      return true;
    } catch {
      return false;
    }
  }

  private startWithRuntime(
    runtime: VoiceRuntimeHandle,
    agentId: string,
    options: QitsVoiceStartOptions,
  ): Promise<void> {
    if (runtime.active()) {
      if (this._agentId() === agentId) {
        return Promise.resolve();
      }
      this.stop({ sendStopCommand: true });
    }

    const harness: VoiceLiveHarness = options.harness ?? 'AGY';
    const label = options.agentLabel?.trim() || agentId;

    this._loadError.set(null);
    this._agentId.set(agentId);
    this._agentLabel.set(label);
    this._harness.set(harness);
    this._origin.set(options.sessionOrigin);

    return runtime.start({
      workspacesOrigin: options.workspacesOrigin,
      agentId,
      harness,
      sendTerminalInput: options.sendTerminalInput,
      isTerminalInputAttached: options.isTerminalInputAttached,
    });
  }
}

function formatVoiceError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return fallback;
}
