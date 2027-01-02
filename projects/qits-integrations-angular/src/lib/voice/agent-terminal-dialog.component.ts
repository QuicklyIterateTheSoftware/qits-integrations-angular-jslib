import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  PLATFORM_ID,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  agentTerminalSocketUrl,
  EMPTY_TERMINAL_FRAMES,
  QitsTerminalScreen,
  TerminalSocket,
  type ScreenSize,
  type TerminalLink,
} from '@qits/angular/terminal';
import { QitsBearerFetch } from '../sign-in/bearer-fetch';
import { QITS_WEB_SOCKET } from '../sign-in/bearer-web-socket';
import { QitsTokens } from '../sign-in/qits-tokens';
import { isPlatformUrl, platformDomainOf, QITS_SIGN_IN } from '../sign-in/sign-in-settings';

const LINK_ANNOUNCEMENTS: Readonly<Record<TerminalLink, string>> = {
  connecting: 'Connecting to terminal',
  open: 'Terminal connected',
  reconnecting: 'Reconnecting to terminal',
  disconnected: 'Terminal disconnected',
  lost: 'Terminal connection lost',
};

/** Strips C0/C1 control characters (other than LF and Tab) and DEL from bracketed paste text. */
function stripControlChars(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isAllowed =
      code === 0x09 ||
      code === 0x0a ||
      (code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f));
    if (isAllowed) {
      out += text[i];
    }
  }
  return out;
}

/**
 * Lazy-loaded full-screen agent terminal dialog (qits-6201). Dynamically imported by
 * `<qits-capture-button>` only on the first click of a terminal icon so neither this dialog nor
 * `@qits/angular/terminal` / `@xterm/xterm` lands in the eager bundle, capture button chunk, or
 * Agents popover chunk.
 *
 * Uses a non-native `<div role="dialog" aria-modal="true">` (never `<dialog>.showModal()`) so
 * pressing `Escape` reaches the PTY (`\x1b`) and never dismisses the dialog. Shows only the
 * full-viewport terminal screen and a floating top-right `X` close button.
 */
@Component({
  selector: 'qits-agent-terminal-dialog',
  imports: [QitsTerminalScreen],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-qits-pick-overlay': '',
  },
  template: `
    <div
      class="qits-terminal-dialog"
      role="dialog"
      aria-modal="true"
      [attr.aria-label]="title() + ' terminal'"
      data-qits-pick-overlay=""
      (keydown)="onDialogKeyDown($event)"
    >
      <span class="sr-only" role="status" aria-live="polite">{{ statusAnnouncement() }}</span>
      <qits-terminal-screen
        #screen
        layout="fill"
        [autoFocus]="true"
        [frames]="frames()"
        [attached]="link() === 'open'"
        [acceptImagePaste]="true"
        [label]="title() + ' terminal'"
        (data)="onTerminalData($event)"
        (resized)="onTerminalResized($event)"
        (openLink)="onOpenLink($event)"
        (activeAgentChange)="onActiveAgentChange($event)"
        (imagePaste)="onImagePaste($event)"
      />
      <button
        type="button"
        class="qits-terminal-close"
        aria-label="Close terminal"
        title="Close terminal"
        (click)="onCloseClick()"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            d="M6 6l12 12M18 6L6 18"
          />
        </svg>
      </button>
    </div>
  `,
  styles: `
    :host {
      display: contents;
    }
    .qits-terminal-dialog {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      height: 100dvh;
      z-index: 2147483647;
      background: #0f172a;
      color: #f8fafc;
      overscroll-behavior: contain;
      box-sizing: border-box;
      overflow: hidden;
    }
    .qits-terminal-close {
      position: absolute;
      top: calc(10px + env(safe-area-inset-top, 0px));
      right: calc(10px + env(safe-area-inset-right, 0px));
      z-index: 1;
      width: 34px;
      height: 34px;
      padding: 0;
      border: 1px solid rgba(148, 163, 184, 0.35);
      border-radius: 8px;
      background: rgba(15, 23, 42, 0.78);
      color: #f8fafc;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      backdrop-filter: blur(4px);
    }
    .qits-terminal-close:hover {
      background: rgba(30, 41, 59, 0.95);
      border-color: rgba(203, 213, 225, 0.6);
    }
    .qits-terminal-close:focus-visible {
      outline: 2px solid #60a5fa;
      outline-offset: 2px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
  `,
})
export class QitsAgentTerminalDialog {
  readonly workspacesOrigin = input.required<string>();
  readonly agentId = input.required<string>();
  readonly title = input<string>('Agent');
  readonly closeDialog = input<() => void>();

  private readonly openWebSocket = inject(QITS_WEB_SOCKET);
  private readonly bearerFetch = inject(QitsBearerFetch, { optional: true });
  private readonly tokens = inject(QitsTokens, { optional: true });
  private readonly signInSettings = inject(QITS_SIGN_IN, { optional: true });
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  private readonly screen = viewChild<QitsTerminalScreen>('screen');
  private readonly socket = signal<TerminalSocket | null>(null);
  private readonly reportedAgentId = signal<string | null>(null);
  private socketKey: string | null = null;
  private destroyed = false;

  protected readonly frames = computed(() => this.socket()?.frames() ?? EMPTY_TERMINAL_FRAMES);
  protected readonly link = computed<TerminalLink>(() => this.socket()?.status() ?? 'connecting');
  protected readonly statusAnnouncement = computed(() => LINK_ANNOUNCEMENTS[this.link()]);
  private readonly activeAgentId = computed(() => this.reportedAgentId() || this.agentId().trim());

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.detach();
    });

    if (!this.isBrowser) {
      return;
    }

    effect(() => {
      const origin = this.workspacesOrigin().trim();
      const id = this.agentId().trim();
      const key = origin && id ? `${origin}\0${id}` : null;
      untracked(() => this.attach(origin, id, key));
    });

    effect(() => {
      if (this.link() === 'open') {
        untracked(() => queueMicrotask(() => this.screen()?.focus()));
      }
    });

    this.setupTokenRenewalForwarding();
  }

  protected onDialogKeyDown(event: KeyboardEvent): void {
    // Never dismiss the terminal dialog on Escape and stop Escape from bubbling out to host-page
    // listeners while allowing xterm's target-phase handler to forward `\x1b` to the PTY.
    if (event.key === 'Escape') {
      event.stopPropagation();
    }
  }

  protected onCloseClick(): void {
    this.closeDialog()?.();
  }

  protected onTerminalData(value: string): void {
    this.socket()?.send(value);
  }

  protected onTerminalResized(size: ScreenSize): void {
    this.socket()?.resize(size.cols, size.rows);
  }

  protected onActiveAgentChange(agentId: string): void {
    const trimmed = agentId.trim();
    if (trimmed) {
      this.reportedAgentId.set(trimmed);
    }
  }

  protected onOpenLink(url: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return;
    }
    const base = this.document.location?.href || this.workspacesOrigin();
    const platformDomain = this.resolvePlatformDomain();
    if (!isPlatformUrl(url, base, platformDomain)) {
      return;
    }
    this.document.defaultView?.open(url, '_blank', 'noopener,noreferrer');
  }

  protected async onImagePaste(files: readonly File[]): Promise<void> {
    if (!files.length || !this.bearerFetch) {
      return;
    }
    const currentSocket = untracked(() => this.socket());
    const origin = untracked(() => this.workspacesOrigin().trim().replace(/\/+$/, ''));
    const targetAgentId = untracked(() => this.activeAgentId());
    if (
      !currentSocket ||
      !origin ||
      !targetAgentId ||
      untracked(() => currentSocket.status()) !== 'open'
    ) {
      return;
    }

    const uploadUrl = `${origin}/workspaces/agent/${encodeURIComponent(targetAgentId)}/images`;
    for (const file of files) {
      try {
        const { blob, contentType } = await normalizePastedImage(file);
        const response = await this.bearerFetch.fetch(uploadUrl, {
          method: 'POST',
          credentials: 'omit',
          headers: {
            accept: 'application/json',
            'content-type': contentType,
          },
          body: blob,
        });
        if (this.destroyed || untracked(() => this.socket()) !== currentSocket) {
          return;
        }
        if (!response.ok) {
          continue;
        }
        const answer = (await response.json()) as { path?: unknown } | null;
        const path = typeof answer?.path === 'string' ? answer.path.trim() : '';
        if (path) {
          currentSocket.send(bracketedPaste(path));
        }
      } catch {
        // Ignore individual image upload errors inside the chrome-free full-screen terminal.
      }
    }
  }

  private attach(origin: string, agentId: string, key: string | null): void {
    if (key === this.socketKey) {
      return;
    }
    this.detach();
    this.reportedAgentId.set(null);
    if (!key || !origin || !agentId) {
      return;
    }
    const next = new TerminalSocket(
      agentTerminalSocketUrl(origin, agentId),
      this.openWebSocket,
      this.document,
    );
    this.socketKey = key;
    this.socket.set(next);
    next.connect();
  }

  private detach(): void {
    this.socket()?.close();
    this.socket.set(null);
    this.socketKey = null;
  }

  private resolvePlatformDomain(): string {
    const configured = this.signInSettings?.platformDomain?.trim();
    if (configured) {
      return configured;
    }
    try {
      const originHost = new URL(this.workspacesOrigin()).hostname;
      if (originHost) {
        return platformDomainOf(originHost);
      }
    } catch {
      // Ignore malformed origin.
    }
    const pageHost = this.document.location?.hostname ?? '';
    return pageHost ? platformDomainOf(pageHost) : '';
  }

  private setupTokenRenewalForwarding(): void {
    const tokens = this.tokens;
    if (!tokens || typeof tokens.renewals !== 'function') {
      return;
    }
    let seenRenewal = untracked(() => tokens.renewals());
    let forwardedRenewal = seenRenewal;
    let generation = 0;

    effect((onCleanup) => {
      const count = tokens.renewals();
      const currentSocket = this.socket();
      const status = currentSocket?.status();
      if (count > seenRenewal) {
        seenRenewal = count;
      }
      if (!currentSocket || status !== 'open' || forwardedRenewal >= seenRenewal) {
        return;
      }
      const targetRenewal = seenRenewal;
      const current = ++generation;
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      void tokens.accessToken().then(
        (token) => {
          if (
            !cancelled &&
            !this.destroyed &&
            current === generation &&
            token &&
            untracked(() => this.socket()) === currentSocket &&
            untracked(() => currentSocket.status()) === 'open'
          ) {
            currentSocket.sendToken(token);
            forwardedRenewal = targetRenewal;
          }
        },
        () => undefined,
      );
    });
  }
}

function bracketedPaste(text: string): string {
  return `\x1b[200~${stripControlChars(text)}\x1b[201~`;
}

async function normalizePastedImage(
  file: Blob,
): Promise<{ readonly blob: Blob; readonly contentType: 'image/png' | 'image/jpeg' }> {
  if (file.type === 'image/png') return { blob: file, contentType: 'image/png' };
  if (file.type === 'image/jpeg') return { blob: file, contentType: 'image/jpeg' };
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new Error('Only PNG and JPEG images can be pasted.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not convert the image to PNG.');
    }
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) {
      throw new Error('Could not convert the image to PNG.');
    }
    return { blob: png, contentType: 'image/png' };
  } finally {
    bitmap.close();
  }
}

export default QitsAgentTerminalDialog;
