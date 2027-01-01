import type { WebSocketFactory, WebSocketLike } from '../sign-in/bearer-web-socket';

/** Default handshake timeout for short-lived agent terminal slash commands. */
export const TERMINAL_COMMAND_TIMEOUT_MS = 10_000;

/** Brief flush window after sending the `data` frame before closing the short-lived socket. */
export const TERMINAL_COMMAND_CLOSE_DELAY_MS = 150;

export interface SendAgentTerminalCommandOptions {
  readonly workspacesOrigin: string;
  readonly agentId: string;
  readonly command: string;
  readonly openWebSocket: WebSocketFactory;
  readonly timeoutMs?: number;
  readonly closeDelayMs?: number;
}

/**
 * The agent's raw harness terminal socket:
 * `wss://workspaces.qits.<domain>/workspaces/agent/<agent id>/terminal`.
 */
export function agentRawTerminalSocketUrl(workspacesOrigin: string, agentId: string): string {
  const normalized = workspacesOrigin.replace(/\/+$/, '');
  const wsOrigin = normalized.replace(/^http(s?):/i, 'ws$1:');
  return `${wsOrigin}/workspaces/agent/${encodeURIComponent(agentId)}/terminal`;
}

/**
 * Sends a single slash command (such as `/voice live\r`, `/voice stop\r`, `/voice call\r`, or
 * `/voice hangup\r`) to a running agent's raw terminal WebSocket without ever sending a `resize`
 * frame (qits-6140). Leaving out `resize` ensures `qits-workspace-godaemon` never alters any
 * attached terminal viewer's PTY dimensions (`sink.used == 0`).
 *
 * Resolves `true` once the `data` frame has been sent and the socket closed cleanly, or `false`
 * if the handshake failed or timed out. Never rejects.
 */
export function sendAgentTerminalCommand(
  options: SendAgentTerminalCommandOptions,
): Promise<boolean> {
  const url = agentRawTerminalSocketUrl(options.workspacesOrigin, options.agentId);
  const timeoutMs = options.timeoutMs ?? TERMINAL_COMMAND_TIMEOUT_MS;
  const closeDelayMs = options.closeDelayMs ?? TERMINAL_COMMAND_CLOSE_DELAY_MS;

  return new Promise<boolean>((resolve) => {
    let socket: WebSocketLike;
    try {
      socket = options.openWebSocket(url);
    } catch {
      resolve(false);
      return;
    }

    let settled = false;
    let sent = false;
    let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (closeSocket: boolean): void => {
      if (handshakeTimer !== null) {
        clearTimeout(handshakeTimer);
        handshakeTimer = null;
      }
      if (closeTimer !== null) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (closeSocket) {
        try {
          socket.close();
        } catch {
          // Ignore close errors during teardown.
        }
      }
    };

    const finish = (ok: boolean, closeSocket: boolean): void => {
      if (settled) return;
      settled = true;
      cleanup(closeSocket);
      resolve(ok);
    };

    if (timeoutMs > 0) {
      handshakeTimer = setTimeout(() => {
        finish(false, true);
      }, timeoutMs);
    }

    socket.onopen = () => {
      if (settled) return;
      if (handshakeTimer !== null) {
        clearTimeout(handshakeTimer);
        handshakeTimer = null;
      }
      try {
        socket.send(JSON.stringify({ type: 'data', data: options.command }));
        sent = true;
      } catch {
        finish(false, true);
        return;
      }

      if (closeDelayMs <= 0) {
        finish(true, true);
        return;
      }
      closeTimer = setTimeout(() => {
        finish(true, true);
      }, closeDelayMs);
    };

    socket.onerror = () => {
      if (!sent) {
        finish(false, true);
      }
    };

    socket.onclose = () => {
      finish(sent, false);
    };
  });
}
