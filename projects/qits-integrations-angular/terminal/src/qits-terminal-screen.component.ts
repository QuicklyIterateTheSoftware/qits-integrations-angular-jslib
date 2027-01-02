import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import type { FitAddon } from '@xterm/addon-fit';
import type { IDisposable, Terminal } from '@xterm/xterm';
import { pastedImages } from './pasted-images';
import { scrollPane } from './scroll-pane';

/** Private OSC code emitted by `qits agents open --web` (qits-6045, qits-6094): `open;<url>`, `agent;<id>`, `images;<id>`. */
export const QITS_WEB_OSC = 5113;

/**
 * Keys that xterm.js 6.0 skips cancelling when `screenReaderMode: true` and neither `Ctrl` nor
 * `Alt` is held, letting browser defaults (F5 reload, F7 caret browsing, F10 context menu, F11
 * fullscreen, F12 DevTools, F1/F3/F6) or native `<dialog>` `Escape` close hijack them instead of
 * reaching the TUI (qits-6045, qits-6094, qits-6108).
 */
const CAPTURED_KEYS: ReadonlySet<string> = new Set([
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  'Escape',
]);

/** Raw terminal frames: a new generation clears the screen, then its chunks are written in order. */
export interface ScreenFrames {
  readonly generation: number;
  readonly chunks: readonly string[];
}

/** The terminal's size in cells. */
export interface ScreenSize {
  readonly cols: number;
  readonly rows: number;
}

/** Sizing mode for {@link QitsTerminalScreen}: embedded scroll-pane sizing or edge-to-edge fill. */
export type QitsTerminalScreenLayout = 'pane' | 'fill';

/**
 * Shared terminal screen (xterm.js) over a stream of raw frames (epic qits-1230, promoted to
 * `@qits/angular/terminal` in qits-6201). It knows nothing about sockets: `frames` in, keystrokes
 * (`data`) and its size in cells (`resized`) out.
 *
 * xterm.js and its FitAddon are loaded lazily in the browser only (`afterNextRender`), and only
 * where `matchMedia` exists (xterm needs it): on the server and in DOM-only test renderers the
 * frames are shown as plain text instead. Its stylesheet bundles `@xterm/xterm/css/xterm.css` plus
 * low-specificity `:where(...)` dark defaults (`ViewEncapsulation.None`), so xterm CSS is injected
 * lazily when a terminal mounts and works without Tailwind or global stylesheet changes while still
 * letting consumers override via `[screenClass]`.
 *
 * Two layout modes:
 * - `'pane'` (default): sizes to the room down to the foot of its scrolling pane (`scrollPane()`).
 * - `'fill'`: fills 100% of its container edge-to-edge without `scrollPane()` clamping (for
 *   full-screen overlays on desktop and phone, including viewport/keyboard resize).
 */
@Component({
  selector: 'qits-terminal-screen',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styleUrl: './qits-terminal-screen.css',
  host: {
    class: 'qits-terminal-screen-host',
    '[class.qits-terminal-screen-host-fill]': "layout() === 'fill'",
  },
  template: `
    <div
      #screen
      class="qits-terminal-screen-box"
      [class]="screenClass()"
      [class.qits-terminal-screen-box-pane]="layout() !== 'fill'"
      [class.qits-terminal-screen-box-fill]="layout() === 'fill'"
      role="group"
      [attr.aria-label]="label()"
    >
      @if (!ready()) {
        <pre class="qits-terminal-screen-pending" role="log">{{ pendingText() }}</pre>
      }
    </div>
  `,
})
export class QitsTerminalScreen {
  readonly frames = input.required<ScreenFrames>();
  readonly label = input('Terminal');
  readonly attached = input(false);
  /** Sizing mode: `'pane'` uses `scrollPane()`, `'fill'` fills 100% of its container. */
  readonly layout = input<QitsTerminalScreenLayout>('pane');
  /** Optional consumer classes applied to the terminal screen box (overrides `:where(...)` defaults). */
  readonly screenClass = input('');
  /** When true, focuses xterm's helper textarea once mounted. */
  readonly autoFocus = input(false);
  /** When true, intercepts image clipboard pastes on the terminal and emits them via `imagePaste`. */
  readonly acceptImagePaste = input(false);
  readonly data = output<string>();
  readonly resized = output<ScreenSize>();
  /** Emitted on private `OSC 5113;open;<url>` from `qits agents open --web`. */
  readonly openLink = output<string>();
  /** Emitted on private `OSC 5113;agent;<agentId>` from `qits agents open --web`. */
  readonly activeAgentChange = output<string>();
  /** Emitted on private `OSC 5113;images;<agentId>` from `qits agents open --web`. */
  readonly openImages = output<string>();
  /** Emitted on a DOM `paste` carrying image files while `attached` and `acceptImagePaste` are true. */
  readonly imagePaste = output<readonly File[]>();

  private readonly screen = viewChild.required<ElementRef<HTMLElement>>('screen');
  private readonly root = inject<ElementRef<HTMLElement>>(ElementRef);
  /** Whether xterm.js is mounted. */
  protected readonly ready = signal(false);
  protected readonly pendingText = computed(() => this.frames().chunks.join(''));

  private terminal: Terminal | null = null;
  private fitAddon: FitAddon | null = null;
  private observer: ResizeObserver | null = null;
  private disposables: IDisposable[] = [];
  private generation = -1;
  private written = 0;
  private destroyed = false;
  private markMounted!: () => void;
  /** Settles when `mount` ends: xterm.js mounted, or not mounted at all (no `matchMedia`, destroyed). */
  private readonly mounted = new Promise<void>((resolve) => (this.markMounted = resolve));

  constructor() {
    afterNextRender(() => void this.mount().finally(() => this.markMounted()));

    effect(() => {
      const frames = this.frames();
      if (this.ready()) this.writeFrames(frames);
    });

    effect(() => {
      const attached = this.attached();
      if (this.ready() && this.terminal) this.terminal.options.disableStdin = !attached;
    });

    effect(() => {
      const label = this.label();
      if (this.ready() && this.terminal?.textarea) {
        this.terminal.textarea.setAttribute('aria-label', `${label} input`);
      }
    });

    effect(() => {
      void this.layout();
      if (this.ready()) {
        this.relayout();
        this.fit();
      }
    });

    inject(DestroyRef).onDestroy(() => this.destroy());
  }

  /** Focuses xterm's helper textarea when mounted. */
  focus(): void {
    if (this.terminal) {
      this.terminal.focus();
      return;
    }
    this.screen()
      .nativeElement.querySelector<HTMLTextAreaElement>('textarea.xterm-helper-textarea')
      ?.focus();
  }

  private async mount(): Promise<void> {
    const host = this.screen().nativeElement;
    // Capture-phase listener runs before xterm's bubbling `handlePasteEvent` (which calls
    // `stopPropagation()`), and also works in DOM-only test renderers where xterm does not mount.
    const onPaste = (event: ClipboardEvent) => {
      if (!this.attached() || !this.acceptImagePaste()) return;
      const images = pastedImages(event.clipboardData);
      if (!images.length) return;
      event.preventDefault();
      event.stopPropagation();
      this.imagePaste.emit(images);
    };
    host.addEventListener('paste', onPaste, true);
    this.disposables.push({ dispose: () => host.removeEventListener('paste', onPaste, true) });

    if (!host.ownerDocument.defaultView?.matchMedia) return;
    const [{ Terminal }, { FitAddon }] = await Promise.all([
      import('@xterm/xterm'),
      import('@xterm/addon-fit'),
    ]);
    if (this.destroyed) return;

    const view = host.ownerDocument.defaultView;
    const box = view.getComputedStyle(host);
    const terminal = new Terminal({
      cursorBlink: true,
      disableStdin: !this.attached(),
      fontFamily: box.fontFamily,
      fontSize: 13,
      screenReaderMode: true,
      scrollback: 6000,
      // The box paints the background (its classes, so it switches with the scheme in CSS alone).
      allowTransparency: true,
      theme: this.colours(),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(host);
    terminal.textarea?.setAttribute('aria-label', `${this.label()} input`);
    // In xterm.js 6.0 with `screenReaderMode: true`, bare and Shift-modified F-keys and Escape
    // skip `this.cancel(e, true)` in `_keyDown`; cancel them here while returning `true` so xterm
    // still sends them to the PTY (including Shift+F1..F12 for qits-6108). Return `false` for
    // Alt/Meta/Ctrl+Shift chords on those keys so xterm's own `_keyDown` does not cancel browser
    // or OS shortcuts such as Alt+F4, Meta+F12, or Ctrl+Shift+F12.
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type === 'keydown' && this.attached() && CAPTURED_KEYS.has(event.key)) {
        if (event.metaKey || event.altKey || (event.ctrlKey && event.shiftKey)) {
          return false;
        }
        event.preventDefault();
        event.stopPropagation();
      }
      return true;
    });
    this.disposables.push(
      terminal.onData((value) => {
        if (this.attached()) this.data.emit(value);
      }),
      terminal.onResize(({ cols, rows }) => this.resized.emit({ cols, rows })),
      terminal.parser.registerOscHandler(QITS_WEB_OSC, (payload) => {
        const sep = payload.indexOf(';');
        if (sep > 0) {
          const verb = payload.slice(0, sep);
          const value = payload.slice(sep + 1);
          if (verb === 'open' && value) this.openLink.emit(value);
          else if (verb === 'agent' && value) this.activeAgentChange.emit(value);
          else if (verb === 'images' && value) this.openImages.emit(value);
        }
        return true;
      }),
    );
    this.terminal = terminal;
    this.fitAddon = fitAddon;

    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => {
        this.relayout();
        this.fit();
      });
      this.observer.observe(host);
    }
    const onViewportResize = () => {
      this.relayout();
      this.fit();
    };
    view.addEventListener('resize', onViewportResize);
    this.disposables.push({
      dispose: () => view.removeEventListener('resize', onViewportResize),
    });
    const visualViewport = view.visualViewport;
    if (visualViewport) {
      visualViewport.addEventListener('resize', onViewportResize);
      this.disposables.push({
        dispose: () => visualViewport.removeEventListener('resize', onViewportResize),
      });
    }
    this.followScheme(view);
    this.relayout();
    this.fit();
    this.ready.set(true);
    if (this.autoFocus()) {
      terminal.focus();
    }
    // Tell the PTY the fitted size even when fitting changed nothing (xterm then fires no resize).
    this.resized.emit({ cols: terminal.cols, rows: terminal.rows });
  }

  /**
   * Resolves once every frame given so far is on the screen: xterm.js is mounted, has parsed every
   * chunk and has painted the frame after. It waits on xterm.js's own steps, never on a clock, so a
   * busy machine only makes it slower (qits-3981). Without xterm.js (no `matchMedia`) it resolves
   * as soon as mounting gives up.
   */
  async drawn(): Promise<void> {
    await this.mounted;
    const terminal = this.terminal;
    if (!terminal) return;
    this.writeFrames(this.frames());
    await new Promise<void>((resolve) => terminal.write('', resolve));
    const view = this.screen().nativeElement.ownerDocument.defaultView!;
    await new Promise((resolve) => view.requestAnimationFrame(resolve));
  }

  /** Writes the chunks of `frames` not written yet, resetting the screen for a new generation. */
  private writeFrames(frames: ScreenFrames): void {
    if (!this.terminal) return;
    if (frames.generation !== this.generation) {
      this.terminal.reset();
      this.generation = frames.generation;
      this.written = 0;
    }
    for (const chunk of frames.chunks.slice(this.written)) this.terminal.write(chunk);
    this.written = frames.chunks.length;
  }

  /**
   * xterm.js's theme: a transparent background, so the box's own shows through, and the box's text
   * colour for the text and cursor.
   */
  private colours(): { background: string; foreground: string; cursor: string } {
    const host = this.screen().nativeElement;
    const box = host.ownerDocument.defaultView!.getComputedStyle(host);
    return { background: 'rgba(0, 0, 0, 0)', foreground: box.color, cursor: box.color };
  }

  /**
   * Repaints the terminal in the box's colours whenever the scheme may have changed: `data-theme`
   * on `<html>` set or removed, or the OS's scheme switched.
   */
  private followScheme(view: Window): void {
    const repaint = () => {
      if (this.terminal) this.terminal.options.theme = this.colours();
    };
    if (typeof MutationObserver !== 'undefined') {
      const themes = new MutationObserver(repaint);
      themes.observe(view.document.documentElement, { attributeFilter: ['data-theme'] });
      this.disposables.push({ dispose: () => themes.disconnect() });
    }
    const scheme = view.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', repaint);
    this.disposables.push({ dispose: () => scheme.removeEventListener('change', repaint) });
  }

  /**
   * In `'pane'` mode, sizes the screen to the room between its top and the foot of the pane that
   * scrolls it. In `'fill'` mode, clears any inline pixel height so CSS fills 100% of the container
   * edge-to-edge on desktop and phone.
   */
  private relayout(): void {
    const host = this.screen().nativeElement;
    if (this.layout() === 'fill') {
      host.style.height = '';
      return;
    }
    const view = host.ownerDocument.defaultView;
    if (!view || host.getClientRects().length === 0) return;
    const pane = scrollPane(host);
    if (pane === host.ownerDocument.documentElement) {
      host.style.height = '';
      return;
    }
    const paneTop = pane.getBoundingClientRect().top;
    const top = host.getBoundingClientRect().top - paneTop + pane.scrollTop;
    const below =
      this.root.nativeElement.getBoundingClientRect().bottom - host.getBoundingClientRect().bottom;
    const foot = parseFloat(view.getComputedStyle(pane).paddingBottom) || 0;
    host.style.height = `${Math.max(0, Math.floor(pane.clientHeight - top - below - foot))}px`;
  }

  private fit(): void {
    try {
      this.fitAddon?.fit();
    } catch {
      // A hidden screen has no cell geometry; the ResizeObserver tries again when it shows.
    }
  }

  private destroy(): void {
    this.destroyed = true;
    this.observer?.disconnect();
    this.disposables.forEach((disposable) => disposable.dispose());
    this.terminal?.dispose();
    this.terminal = null;
    this.fitAddon = null;
  }
}
