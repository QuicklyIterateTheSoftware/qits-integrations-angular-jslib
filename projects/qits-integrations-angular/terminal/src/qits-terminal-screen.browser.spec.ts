import { Component, signal, viewChild, ViewEncapsulation } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  QitsTerminalScreen,
  type QitsTerminalScreenLayout,
  type ScreenFrames,
  type ScreenSize,
} from './public-api';

@Component({
  imports: [QitsTerminalScreen],
  encapsulation: ViewEncapsulation.None,
  host: {
    '[style.display]': "'block'",
    '[style.width.px]': 'width()',
    '[style.height.px]': 'height()',
    '[style.overflow]': "layout() === 'fill' ? 'hidden' : 'auto'",
  },
  styles: `
    .custom-dark-override {
      background-color: rgb(30, 41, 59);
      color: rgb(226, 232, 240);
    }
    [data-theme='dark'] .custom-dark-override {
      color: rgb(148, 163, 184);
    }
  `,
  template: `<qits-terminal-screen
    [frames]="frames()"
    [attached]="attached()"
    [layout]="layout()"
    [screenClass]="screenClass()"
    [autoFocus]="autoFocus()"
    [acceptImagePaste]="acceptImagePaste()"
    label="Agent terminal"
    (data)="typed.push($event)"
    (resized)="sizes.push($event)"
    (openLink)="links.push($event)"
    (activeAgentChange)="agents.push($event)"
    (openImages)="images.push($event)"
    (imagePaste)="pasted.push($event)"
  />`,
})
class TerminalHost {
  readonly screen = viewChild.required(QitsTerminalScreen);
  readonly width = signal(576);
  readonly height = signal(320);
  readonly attached = signal(true);
  readonly layout = signal<QitsTerminalScreenLayout>('pane');
  readonly screenClass = signal('');
  readonly autoFocus = signal(false);
  readonly acceptImagePaste = signal(false);
  readonly sizes: ScreenSize[] = [];
  readonly typed: string[] = [];
  readonly links: string[] = [];
  readonly agents: string[] = [];
  readonly images: string[] = [];
  readonly pasted: (readonly File[])[] = [];
  readonly frames = signal<ScreenFrames>({
    generation: 1,
    chunks: [
      '\x1b[1;32magent@workspace\x1b[0m$ git status\r\n',
      'nothing to commit, working tree clean\r\n',
    ],
  });
}

describe('QitsTerminalScreen in Chromium (@qits/angular/terminal)', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-theme');
    TestBed.resetTestingModule();
  });

  it('mounts xterm.js with bundled lazy xterm CSS, dark defaults, and fits to pane', async () => {
    const fixture = TestBed.createComponent(TerminalHost);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    await fixture.componentInstance.screen().drawn();

    expect(element.querySelector('.xterm-rows')?.textContent).toContain('working tree clean');
    expect(fixture.componentInstance.sizes.length).toBeGreaterThan(0);

    // Bundled xterm.css sets `.xterm { position: relative }` and `.xterm-helper-textarea { opacity: 0 }`.
    const xtermEl = element.querySelector<HTMLElement>('.xterm')!;
    const helperTa = element.querySelector<HTMLTextAreaElement>('textarea.xterm-helper-textarea')!;
    expect(getComputedStyle(xtermEl).position).toBe('relative');
    expect(getComputedStyle(helperTa).opacity).toBe('0');

    // Low-specificity `:where(...)` dark defaults apply without any external stylesheet.
    const box = element.querySelector<HTMLElement>('.qits-terminal-screen-box')!;
    expect(getComputedStyle(box).backgroundColor).toBe('rgb(15, 23, 42)');
    expect(getComputedStyle(box).color).toBe('rgb(248, 250, 252)');
  });

  it('fills 100% of container in fill layout without scrollPane pixel clamping and supports autoFocus', async () => {
    const fixture = TestBed.createComponent(TerminalHost);
    fixture.componentInstance.layout.set('fill');
    fixture.componentInstance.autoFocus.set(true);
    fixture.componentInstance.width.set(640);
    fixture.componentInstance.height.set(420);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    await fixture.componentInstance.screen().drawn();

    const box = element.querySelector<HTMLElement>('.qits-terminal-screen-box')!;
    expect(box.style.height).toBe('');
    const rect = box.getBoundingClientRect();
    expect(Math.round(rect.width)).toBe(640);
    expect(Math.round(rect.height)).toBe(420);

    const textarea = element.querySelector<HTMLTextAreaElement>('textarea.xterm-helper-textarea')!;
    expect(document.activeElement).toBe(textarea);

    // Resizing the container updates box dimensions and triggers a refit.
    const sizesBefore = fixture.componentInstance.sizes.length;
    fixture.componentInstance.width.set(390);
    fixture.componentInstance.height.set(600);
    fixture.detectChanges();
    await vi.waitFor(() => {
      expect(fixture.componentInstance.sizes.length).toBeGreaterThan(sizesBefore);
    });
    expect(Math.round(box.getBoundingClientRect().width)).toBe(390);
    expect(Math.round(box.getBoundingClientRect().height)).toBe(600);
  });

  it('allows screenClass to override :where() defaults and repaints text on theme change', async () => {
    document.documentElement.setAttribute('data-theme', 'light');
    const fixture = TestBed.createComponent(TerminalHost);
    fixture.componentInstance.screenClass.set('custom-dark-override');
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    await fixture.componentInstance.screen().drawn();

    const box = element.querySelector<HTMLElement>('.qits-terminal-screen-box')!;
    expect(getComputedStyle(box).backgroundColor).toBe('rgb(30, 41, 59)');
    const textColor = () =>
      getComputedStyle(element.querySelector<HTMLElement>('.xterm-rows')!).color;
    const light = textColor();
    expect(light).toBe('rgb(226, 232, 240)');

    document.documentElement.setAttribute('data-theme', 'dark');
    await vi.waitFor(() => {
      expect(textColor()).toBe('rgb(148, 163, 184)');
    });
  });

  it('forwards Escape and F1-F12 to PTY while passing Alt/Meta/Ctrl+Shift shortcuts through', async () => {
    const fixture = TestBed.createComponent(TerminalHost);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    await fixture.componentInstance.screen().drawn();
    const textarea = element.querySelector<HTMLTextAreaElement>('textarea.xterm-helper-textarea')!;
    textarea.focus();

    const bubbled: string[] = [];
    const onParentKey = (event: KeyboardEvent) => bubbled.push(event.key);
    element.addEventListener('keydown', onParentKey);
    try {
      const bareExpected: readonly (readonly [string, number, string])[] = [
        ['Escape', 27, '\x1b'],
        ['F1', 112, '\x1bOP'],
        ['F5', 116, '\x1b[15~'],
        ['F12', 123, '\x1b[24~'],
      ];
      for (const [key, keyCode, seq] of bareExpected) {
        const before = fixture.componentInstance.typed.length;
        const event = new KeyboardEvent('keydown', {
          key,
          keyCode,
          which: keyCode,
          bubbles: true,
          cancelable: true,
        });
        textarea.dispatchEvent(event);
        expect(event.defaultPrevented, `${key} should be prevented`).toBe(true);
        expect(fixture.componentInstance.typed.slice(before)).toEqual([seq]);
      }
      expect(bubbled).toEqual([]);

      const passthrough = new KeyboardEvent('keydown', {
        key: 'F4',
        keyCode: 115,
        which: 115,
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      textarea.dispatchEvent(passthrough);
      expect(passthrough.defaultPrevented).toBe(false);
    } finally {
      element.removeEventListener('keydown', onParentKey);
    }
  });

  it('emits OSC 5113 events and captures image pastes before xterm stops propagation', async () => {
    const fixture = TestBed.createComponent(TerminalHost);
    fixture.componentInstance.acceptImagePaste.set(true);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    await fixture.componentInstance.screen().drawn();

    fixture.componentInstance.frames.set({
      generation: 1,
      chunks: [
        ...fixture.componentInstance.frames().chunks,
        '\x1b]5113;agent;agent-42\x1b\\',
        '\x1b]5113;open;https://qits.example/work/detail/qits-6201\x1b\\',
        '\x1b]5113;images;agent-42\x1b\\',
      ],
    });
    fixture.detectChanges();
    await fixture.componentInstance.screen().drawn();

    expect(fixture.componentInstance.agents).toEqual(['agent-42']);
    expect(fixture.componentInstance.links).toEqual(['https://qits.example/work/detail/qits-6201']);
    expect(fixture.componentInstance.images).toEqual(['agent-42']);

    const textarea = element.querySelector<HTMLTextAreaElement>('textarea.xterm-helper-textarea')!;
    textarea.focus();
    const image = new File([new Uint8Array([137, 80, 78, 71])], 'clip.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(image);
    const paste = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    textarea.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    expect(fixture.componentInstance.pasted).toHaveLength(1);
    expect(fixture.componentInstance.pasted[0][0].name).toBe('clip.png');
  });
});
