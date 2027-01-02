/**
 * Public API of `@qits/angular/terminal`: shared xterm.js terminal screen and reconnecting PTY
 * socket (qits-6201). Kept in its own secondary entry point with zero runtime imports from
 * `@qits/angular` so consumers and the primary entry's lazy terminal dialog can import it without
 * circular dependencies or eager bundle bloat.
 */
export { QITS_WEB_OSC, QitsTerminalScreen } from './qits-terminal-screen.component';
export type {
  QitsTerminalScreenLayout,
  ScreenFrames,
  ScreenSize,
} from './qits-terminal-screen.component';
export { pastedImages } from './pasted-images';
export { scrollPane } from './scroll-pane';
export { RECONNECT_BACKOFF_MS, ReconnectingSocket } from './reconnecting-socket';
export type {
  SocketHandlers,
  SocketLink,
  TerminalWebSocketFactory,
  TerminalWebSocketLike,
} from './reconnecting-socket';
export {
  agentTerminalSocketUrl,
  EMPTY_TERMINAL_FRAMES,
  TERMINAL_BACKOFF_MS,
  TerminalSocket,
} from './terminal-socket';
export type { TerminalFrames, TerminalLink } from './terminal-socket';
