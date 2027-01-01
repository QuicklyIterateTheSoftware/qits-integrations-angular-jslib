import { computed, DestroyRef, inject, Injectable, signal, type Signal } from '@angular/core';
import { QITS_WEB_SOCKET } from '../sign-in/bearer-web-socket';
import { QITS_AGENT_AUDIO_ENGINE_FACTORY } from './agent-audio-engine';
import {
  AgentVoiceBridge,
  type VoiceBridgeState,
  type VoiceLiveHarness,
} from './agent-voice-bridge';
import { QITS_AUDIO_WEB_SOCKET } from './audio-socket';
import { sendAgentTerminalCommand } from './terminal-command';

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

/**
 * Shared tab-wide singleton owning the single browser {@link AgentVoiceBridge} session (qits-6140).
 *
 * Used by both `<qits-capture-button>`'s bottom-left Agents menu (`sessionOrigin: 'dock'`) and
 * terminal UIs such as `qits-landing-app`'s `VoiceLiveButton` (`sessionOrigin: 'terminal'`), so
 * both surfaces stay in sync without ever opening duplicate `/audio` sockets or triggering
 * `1000 superseded`, and dock-started sessions persist cleanly across SPA route navigation.
 */
@Injectable({ providedIn: 'root' })
export class QitsAgentVoiceService {
  private readonly openAudioSocket = inject(QITS_AUDIO_WEB_SOCKET);
  private readonly openTerminalSocket = inject(QITS_WEB_SOCKET);
  private readonly createAudioEngine = inject(QITS_AGENT_AUDIO_ENGINE_FACTORY);
  private readonly bridge = new AgentVoiceBridge(this.openAudioSocket, this.createAudioEngine);

  private readonly _agentId = signal<string | null>(null);
  private readonly _agentLabel = signal<string | null>(null);
  private readonly _harness = signal<VoiceLiveHarness | null>(null);
  private readonly _origin = signal<QitsVoiceSessionOrigin | null>(null);

  private activeWorkspacesOrigin: string | null = null;
  private terminalSender: ((data: string) => void) | null = null;
  private isTerminalSenderAttached: (() => boolean) | null = null;

  readonly state: Signal<VoiceBridgeState> = this.bridge.state;
  readonly active: Signal<boolean> = this.bridge.active;
  readonly live: Signal<boolean> = this.bridge.live;
  readonly muted: Signal<boolean> = this.bridge.muted;
  readonly error: Signal<string | null> = this.bridge.error;
  readonly hint: Signal<string | null> = this.bridge.hint;

  /** Active agent id while a Voice Live session is starting, connecting, or live; otherwise `null`. */
  readonly activeAgentId: Signal<string | null> = computed(() =>
    this.bridge.active() ? this._agentId() : null,
  );
  /** Readable label for the active agent while a session is active; otherwise `null`. */
  readonly activeAgentLabel: Signal<string | null> = computed(() =>
    this.bridge.active() ? this._agentLabel() : null,
  );
  /** Harness (`'AGY'` or `'CLAUDE'`) of the active session; otherwise `null`. */
  readonly activeHarness: Signal<VoiceLiveHarness | null> = computed(() =>
    this.bridge.active() ? this._harness() : null,
  );
  /** Origin (`'dock'` or `'terminal'`) of the active session; otherwise `null`. */
  readonly sessionOrigin: Signal<QitsVoiceSessionOrigin | null> = computed(() =>
    this.bridge.active() ? this._origin() : null,
  );
  /**
   * Most recently started agent id, retained across `'error'` transitions so agent-scoped callers
   * (such as a terminal Voice Live button) can attribute errors to the right agent. Cleared on
   * explicit {@link stop}.
   */
  readonly lastAgentId: Signal<string | null> = this._agentId.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.stop({ sendStopCommand: false });
    });
  }

  /**
   * Starts Voice Live for `options.agentId`, synchronously unlocking `AudioContext` inside the
   * user click gesture.
   *
   * - If `options.agentId` is already active, returns immediately without reopening the socket.
   * - If a different agent is currently active, cleanly stops that session (sending its harness
   *   stop command first) before starting the new agent.
   */
  start(options: QitsVoiceStartOptions): Promise<void> {
    const agentId = options.agentId.trim();
    if (!agentId) return Promise.resolve();

    if (this.bridge.active()) {
      if (this._agentId() === agentId) {
        return Promise.resolve();
      }
      this.stop({ sendStopCommand: true });
    }

    const harness: VoiceLiveHarness = options.harness ?? 'AGY';
    const label = options.agentLabel?.trim() || agentId;

    this._agentId.set(agentId);
    this._agentLabel.set(label);
    this._harness.set(harness);
    this._origin.set(options.sessionOrigin);
    this.activeWorkspacesOrigin = options.workspacesOrigin;
    this.terminalSender = options.sendTerminalInput ?? null;
    this.isTerminalSenderAttached = options.isTerminalInputAttached ?? null;

    return this.bridge.start({
      workspacesOrigin: options.workspacesOrigin,
      agentId,
      harness,
      sendTerminalInput: (command) =>
        this.deliverCommand(
          options.workspacesOrigin,
          agentId,
          command,
          this.terminalSender,
          this.isTerminalSenderAttached,
        ),
    });
  }

  /** Toggles microphone mute without interrupting speaker playback or closing sockets. */
  setMuted(muted: boolean): void {
    this.bridge.setMuted(muted);
  }

  /** Flips microphone mute state while a session is active. */
  toggleMute(): void {
    if (!this.bridge.active()) return;
    this.bridge.setMuted(!this.bridge.muted());
  }

  /**
   * Stops the active Voice Live session, sending the harness stop command when `sendStopCommand`
   * is true (default `true`) and the bridge is live, tearing down mic/speaker/audio WebSocket,
   * and resetting active state.
   */
  stop(options?: QitsVoiceStopOptions): void {
    const sendStopCommand = options?.sendStopCommand ?? true;
    const workspacesOrigin = this.activeWorkspacesOrigin;
    const agentId = this._agentId();
    const sender = this.terminalSender;
    const isAttached = this.isTerminalSenderAttached;

    this.activeWorkspacesOrigin = null;
    this.terminalSender = null;
    this.isTerminalSenderAttached = null;
    this._agentId.set(null);
    this._agentLabel.set(null);
    this._harness.set(null);
    this._origin.set(null);

    this.bridge.stop({
      sendStopCommand,
      sendTerminalInput:
        workspacesOrigin && agentId
          ? (command) => this.deliverCommand(workspacesOrigin, agentId, command, sender, isAttached)
          : undefined,
    });
  }

  private deliverCommand(
    workspacesOrigin: string,
    agentId: string,
    command: string,
    sender: ((data: string) => void) | null,
    isAttached: (() => boolean) | null,
  ): void {
    if (sender && (!isAttached || isAttached())) {
      try {
        sender(command);
        return;
      } catch {
        // Fall through to the short-lived no-resize terminal command socket.
      }
    }
    void sendAgentTerminalCommand({
      workspacesOrigin,
      agentId,
      command,
      openWebSocket: this.openTerminalSocket,
    });
  }
}
