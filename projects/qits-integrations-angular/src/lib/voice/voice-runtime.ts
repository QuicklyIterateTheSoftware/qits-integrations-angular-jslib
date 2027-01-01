import type { Injector, Signal } from '@angular/core';
import { QITS_WEB_SOCKET } from '../sign-in/bearer-web-socket';
import { BrowserAgentAudioEngine } from './agent-audio-engine';
import { AgentVoiceBridge } from './agent-voice-bridge';
import { createDefaultAudioSocketFactory } from './audio-socket';
import { sendAgentTerminalCommand } from './terminal-command';
import {
  QITS_AGENT_AUDIO_ENGINE_FACTORY,
  QITS_AUDIO_WEB_SOCKET,
  type VoiceBridgeState,
  type VoiceLiveHarness,
} from './voice-tokens';

export interface VoiceRuntimeStartOptions {
  readonly workspacesOrigin: string;
  readonly agentId: string;
  readonly harness: VoiceLiveHarness;
  readonly sendTerminalInput?: (data: string) => void;
  readonly isTerminalInputAttached?: () => boolean;
}

export interface VoiceRuntimeStopOptions {
  readonly sendStopCommand?: boolean;
}

export interface VoiceRuntimeHandle {
  readonly state: Signal<VoiceBridgeState>;
  readonly active: Signal<boolean>;
  readonly live: Signal<boolean>;
  readonly muted: Signal<boolean>;
  readonly error: Signal<string | null>;
  readonly hint: Signal<string | null>;
  start(options: VoiceRuntimeStartOptions): Promise<void>;
  setMuted(muted: boolean): void;
  toggleMute(): void;
  stop(options?: VoiceRuntimeStopOptions): void;
}

/**
 * Lazy-loaded Voice Live audio & WebSocket runtime (qits-6144). Reached only through the dynamic
 * `import('./voice-runtime')` in {@link QitsAgentVoiceService}, keeping `AgentVoiceBridge`,
 * `BrowserAgentAudioEngine`, `Pcm16kResampler`, `MicwireSpeakerParser`, `BearerBinaryWebSocket`,
 * and `sendAgentTerminalCommand` out of the eager `@qits/angular` FESM bundle.
 */
export function createVoiceRuntime(injector: Injector): VoiceRuntimeHandle {
  const openAudioSocket =
    injector.get(QITS_AUDIO_WEB_SOCKET, null) ?? createDefaultAudioSocketFactory(injector);
  const createAudioEngine =
    injector.get(QITS_AGENT_AUDIO_ENGINE_FACTORY, null) ?? (() => new BrowserAgentAudioEngine());
  const openTerminalSocket = injector.get(QITS_WEB_SOCKET);
  const bridge = new AgentVoiceBridge(openAudioSocket, createAudioEngine);

  let activeWorkspacesOrigin: string | null = null;
  let activeAgentId: string | null = null;
  let terminalSender: ((data: string) => void) | null = null;
  let isTerminalSenderAttached: (() => boolean) | null = null;

  const deliverCommand = (
    workspacesOrigin: string,
    agentId: string,
    command: string,
    sender: ((data: string) => void) | null,
    isAttached: (() => boolean) | null,
  ): void => {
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
      openWebSocket: openTerminalSocket,
    });
  };

  return {
    state: bridge.state,
    active: bridge.active,
    live: bridge.live,
    muted: bridge.muted,
    error: bridge.error,
    hint: bridge.hint,

    start(options: VoiceRuntimeStartOptions): Promise<void> {
      activeWorkspacesOrigin = options.workspacesOrigin;
      activeAgentId = options.agentId;
      terminalSender = options.sendTerminalInput ?? null;
      isTerminalSenderAttached = options.isTerminalInputAttached ?? null;

      return bridge.start({
        workspacesOrigin: options.workspacesOrigin,
        agentId: options.agentId,
        harness: options.harness,
        sendTerminalInput: (command) =>
          deliverCommand(
            options.workspacesOrigin,
            options.agentId,
            command,
            terminalSender,
            isTerminalSenderAttached,
          ),
      });
    },

    setMuted(muted: boolean): void {
      bridge.setMuted(muted);
    },

    toggleMute(): void {
      if (!bridge.active()) return;
      bridge.setMuted(!bridge.muted());
    },

    stop(options?: VoiceRuntimeStopOptions): void {
      const sendStopCommand = options?.sendStopCommand ?? true;
      const workspacesOrigin = activeWorkspacesOrigin;
      const agentId = activeAgentId;
      const sender = terminalSender;
      const isAttached = isTerminalSenderAttached;

      activeWorkspacesOrigin = null;
      activeAgentId = null;
      terminalSender = null;
      isTerminalSenderAttached = null;

      bridge.stop({
        sendStopCommand,
        sendTerminalInput:
          workspacesOrigin && agentId
            ? (command) => deliverCommand(workspacesOrigin, agentId, command, sender, isAttached)
            : undefined,
      });
    },
  };
}
