import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  pastedImages,
  QitsTerminalScreen,
  scrollPane,
  type QitsTerminalScreenLayout,
  type ScreenFrames,
} from './public-api';

@Component({
  imports: [QitsTerminalScreen],
  template: `<qits-terminal-screen
    [frames]="frames()"
    [attached]="attached()"
    [layout]="layout()"
    [screenClass]="screenClass()"
    [acceptImagePaste]="acceptImagePaste()"
    label="Agent terminal"
    (imagePaste)="pasted.push($event)"
  />`,
})
class Host {
  readonly screen = viewChild.required(QitsTerminalScreen);
  readonly frames = signal<ScreenFrames>({ generation: 1, chunks: ['$ ls\r\n', 'README.md'] });
  readonly attached = signal(true);
  readonly layout = signal<QitsTerminalScreenLayout>('pane');
  readonly screenClass = signal('');
  readonly acceptImagePaste = signal(false);
  readonly pasted: (readonly File[])[] = [];
}

function pngFile(name = 'paste.png'): File {
  return new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
}

describe('QitsTerminalScreen (unit / jsdom)', () => {
  it('shows frames as plain text when matchMedia is absent, under its accessible label', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('[aria-label="Agent terminal"]')).not.toBeNull();
    expect(element.querySelector('pre')?.textContent).toContain('README.md');
    expect(element.querySelector('.xterm')).toBeNull();

    fixture.componentInstance.frames.set({ generation: 2, chunks: ['again'] });
    fixture.detectChanges();
    expect(element.querySelector('pre')?.textContent?.trim()).toBe('again');
  });

  it('resolves drawn() cleanly without mounting xterm.js in jsdom', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    await fixture.componentInstance.screen().drawn();
    expect((fixture.nativeElement as HTMLElement).querySelector('.xterm')).toBeNull();
  });

  it('toggles pane and fill layout classes and forwards custom screenClass', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    await fixture.whenStable();
    const hostEl = (fixture.nativeElement as HTMLElement).querySelector('qits-terminal-screen')!;
    const box = hostEl.querySelector('[role="group"]')!;

    expect(box.classList.contains('qits-terminal-screen-box-pane')).toBe(true);
    expect(box.classList.contains('qits-terminal-screen-box-fill')).toBe(false);
    expect(hostEl.classList.contains('qits-terminal-screen-host-fill')).toBe(false);

    fixture.componentInstance.layout.set('fill');
    fixture.componentInstance.screenClass.set('custom-pane-class');
    fixture.detectChanges();
    expect(box.classList.contains('qits-terminal-screen-box-fill')).toBe(true);
    expect(box.classList.contains('qits-terminal-screen-box-pane')).toBe(false);
    expect(box.classList.contains('custom-pane-class')).toBe(true);
    expect(hostEl.classList.contains('qits-terminal-screen-host-fill')).toBe(true);
  });

  it('intercepts image pastes only when attached and acceptImagePaste is enabled', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    await fixture.whenStable();
    const group = (fixture.nativeElement as HTMLElement).querySelector('[role="group"]')!;
    const dispatchPaste = (files: readonly File[]) => {
      const event = new Event('paste', { cancelable: true, bubbles: true }) as ClipboardEvent;
      Object.defineProperty(event, 'clipboardData', { value: { files, items: [] } });
      group.dispatchEvent(event);
      return event;
    };

    const image = pngFile();
    expect(dispatchPaste([image]).defaultPrevented).toBe(false);
    expect(fixture.componentInstance.pasted).toEqual([]);

    fixture.componentInstance.acceptImagePaste.set(true);
    fixture.componentInstance.attached.set(false);
    fixture.detectChanges();
    expect(dispatchPaste([image]).defaultPrevented).toBe(false);
    expect(fixture.componentInstance.pasted).toEqual([]);

    fixture.componentInstance.attached.set(true);
    fixture.detectChanges();
    expect(dispatchPaste([image]).defaultPrevented).toBe(true);
    expect(fixture.componentInstance.pasted).toEqual([[image]]);

    expect(dispatchPaste([]).defaultPrevented).toBe(false);
    expect(fixture.componentInstance.pasted).toHaveLength(1);
  });
});

describe('pastedImages and scrollPane', () => {
  it('filters only image/* files from clipboard files or items', () => {
    const png = pngFile('a.png');
    const txt = new File(['hello'], 'a.txt', { type: 'text/plain' });
    expect(pastedImages(null)).toEqual([]);
    expect(pastedImages({ files: [png, txt], items: [] } as unknown as DataTransfer)).toEqual([
      png,
    ]);
    expect(
      pastedImages({
        files: [],
        items: [
          { kind: 'file', getAsFile: () => png },
          { kind: 'file', getAsFile: () => txt },
          { kind: 'string', getAsFile: () => null },
        ],
      } as unknown as DataTransfer),
    ).toEqual([png]);
  });

  it('finds nearest vertically scrollable ancestor or falls back to documentElement', () => {
    const outer = document.createElement('div');
    outer.style.overflowY = 'auto';
    const inner = document.createElement('div');
    outer.appendChild(inner);
    document.body.appendChild(outer);
    try {
      expect(scrollPane(inner)).toBe(outer);
      outer.style.overflowY = 'visible';
      expect(scrollPane(inner)).toBe(document.documentElement);
    } finally {
      outer.remove();
    }
  });
});
