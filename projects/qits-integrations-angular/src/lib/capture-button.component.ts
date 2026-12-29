import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { type CaptureSnapshot, prepareCaptureSnapshot, submitCaptureSnapshot } from './capture-now';
import { pickElement } from './element-picker';
import { QitsBearerFetch } from './sign-in/bearer-fetch';

/**
 * The floaty capture button: press → pick an element → snapshot undisturbed page (PNG screenshot +
 * picked-element-first frozen HTML) → note dialog → spinner → POST (with the bearer, when the app
 * provides the sign-in) → a "Filed qits-N" toast naming the created ticket; nothing navigates.
 * Bottom-LEFT, to avoid colliding with qits' own bottom-right floaties when the app runs framed in
 * the web view. Styles are self-contained — no dependency on the host app's CSS framework. On
 * failure a retry-able toast, the app undisturbed.
 *
 * The press arms an in-app element picker (see pickElement): the user clicks the element to submit,
 * and its owning `app-*` component is frozen alongside the whole page. Escape or a right-click
 * cancels back to idle. Cancelling the note dialog (Cancel button or Escape) discards the snapshot
 * and sends nothing.
 *
 * The host (and the note dialog) carries data-qits-pick-overlay so the frozen snapshot excludes the
 * button and dialog — and, reusing the picker's convention, both this button's own picker and qits'
 * element picker skip them too.
 */
@Component({
  selector: 'qits-capture-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-qits-pick-overlay': '',
    '(document:keydown.escape)': 'onEscape($event)',
  },
  template: `
    @if (state() === 'annotating') {
      <div
        class="qits-capture-backdrop"
        data-qits-pick-overlay=""
        role="dialog"
        aria-modal="true"
        aria-labelledby="qits-capture-dialog-title"
      >
        <form class="qits-capture-dialog" (submit)="submitNote($event)">
          <h2 id="qits-capture-dialog-title" class="qits-capture-dialog-title">Capture note</h2>
          <label for="qits-capture-note-input" class="qits-capture-dialog-label">
            What would you like to say about this capture?
          </label>
          <textarea
            #noteInput
            id="qits-capture-note-input"
            class="qits-capture-note"
            rows="4"
            placeholder="Describe what looks wrong or what should change (optional)"
            [value]="note()"
            (input)="onNoteInput($event)"
            (keydown)="onNoteKeydown($event)"
          ></textarea>
          <div class="qits-capture-dialog-actions">
            <button type="button" class="qits-capture-cancel" (click)="cancelNote()">Cancel</button>
            <button type="submit" class="qits-capture-submit">Submit</button>
          </div>
        </form>
      </div>
    }
    @if (state() === 'error') {
      <div class="qits-capture-toast" role="alert">Capture failed — press to retry</div>
    }
    @if (state() === 'filed') {
      <div class="qits-capture-toast qits-capture-filed" role="status">Filed {{ filed() }}</div>
    }
    <button
      type="button"
      class="qits-capture-button"
      [class.qits-capture-busy]="state() === 'busy' || state() === 'capturing'"
      [class.qits-capture-picking]="state() === 'picking'"
      [disabled]="
        state() === 'busy' ||
        state() === 'picking' ||
        state() === 'capturing' ||
        state() === 'annotating'
      "
      (click)="capture()"
      aria-label="Capture this page into qits"
      title="Capture this page into qits"
    >
      @if (state() === 'busy' || state() === 'capturing') {
        <span class="qits-capture-spinner" aria-hidden="true"></span>
      } @else {
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <path
            fill="currentColor"
            d="M9.4 4l-1.8 2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0
               0 0-2-2h-3.6l-1.8-2H9.4zM12 9a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zm0 2a2.5
               2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z"
          />
        </svg>
      }
    </button>
  `,
  styles: `
    :host {
      position: fixed;
      bottom: 16px;
      left: 16px;
      z-index: 2147483000;
      display: flex;
      align-items: center;
      gap: 8px;
      font-family: system-ui, sans-serif;
    }
    .qits-capture-button {
      width: 44px;
      height: 44px;
      border: none;
      border-radius: 50%;
      background: #1f2937;
      color: #f9fafb;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
    }
    .qits-capture-button:hover:not(:disabled) {
      background: #374151;
    }
    .qits-capture-busy {
      cursor: wait;
    }
    .qits-capture-picking {
      background: #2563eb;
      cursor: crosshair;
    }
    .qits-capture-spinner {
      width: 18px;
      height: 18px;
      border: 2px solid rgba(249, 250, 251, 0.3);
      border-top-color: #f9fafb;
      border-radius: 50%;
      animation: qits-capture-spin 0.8s linear infinite;
    }
    @keyframes qits-capture-spin {
      to {
        transform: rotate(360deg);
      }
    }
    .qits-capture-toast {
      order: 1;
      background: #7f1d1d;
      color: #fef2f2;
      padding: 6px 10px;
      border-radius: 6px;
      font-size: 13px;
      max-width: 260px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
    }
    .qits-capture-toast.qits-capture-filed {
      background: #14532d;
      color: #f0fdf4;
    }
    .qits-capture-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      background: rgba(15, 23, 42, 0.55);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .qits-capture-dialog {
      background: #1f2937;
      color: #f9fafb;
      border-radius: 10px;
      padding: 16px;
      width: min(440px, 100%);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      display: flex;
      flex-direction: column;
      gap: 10px;
      box-sizing: border-box;
    }
    .qits-capture-dialog-title {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
    }
    .qits-capture-dialog-label {
      font-size: 13px;
      color: #d1d5db;
    }
    .qits-capture-note {
      width: 100%;
      box-sizing: border-box;
      border: 1px solid #4b5563;
      border-radius: 6px;
      background: #111827;
      color: #f9fafb;
      padding: 8px 10px;
      font:
        14px/1.4 system-ui,
        sans-serif;
      resize: vertical;
    }
    .qits-capture-note:focus {
      outline: 2px solid #3b82f6;
      outline-offset: 1px;
    }
    .qits-capture-dialog-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 4px;
    }
    .qits-capture-cancel,
    .qits-capture-submit {
      border: none;
      border-radius: 6px;
      padding: 7px 14px;
      font:
        13px/1.2 system-ui,
        sans-serif;
      font-weight: 500;
      cursor: pointer;
    }
    .qits-capture-cancel {
      background: #374151;
      color: #f9fafb;
    }
    .qits-capture-cancel:hover {
      background: #4b5563;
    }
    .qits-capture-submit {
      background: #2563eb;
      color: #ffffff;
    }
    .qits-capture-submit:hover {
      background: #1d4ed8;
    }
  `,
})
export class QitsCaptureButton {
  private readonly bearerFetch = inject(QitsBearerFetch, { optional: true });
  private readonly noteInput = viewChild<ElementRef<HTMLTextAreaElement>>('noteInput');
  private pendingSnapshot: CaptureSnapshot | undefined;

  protected readonly state = signal<
    'idle' | 'picking' | 'capturing' | 'annotating' | 'busy' | 'filed' | 'error'
  >('idle');
  protected readonly filed = signal('');
  protected readonly note = signal('');

  protected async capture(): Promise<void> {
    if (
      this.state() === 'busy' ||
      this.state() === 'picking' ||
      this.state() === 'capturing' ||
      this.state() === 'annotating'
    ) {
      return;
    }
    this.filed.set('');
    this.note.set('');
    this.pendingSnapshot = undefined;
    this.state.set('picking');
    const target = await pickElement(document);
    if (!target) {
      this.state.set('idle'); // Escape / right-click cancelled the pick — no capture
      return;
    }
    this.state.set('capturing');
    try {
      // Snapshot immediately after the picker overlay is removed, before opening the note dialog.
      this.pendingSnapshot = await prepareCaptureSnapshot(target);
      this.state.set('annotating');
      queueMicrotask(() => this.noteInput()?.nativeElement.focus());
    } catch {
      this.pendingSnapshot = undefined;
      this.state.set('error');
    }
  }

  protected onNoteInput(event: Event): void {
    this.note.set((event.target as HTMLTextAreaElement).value);
  }

  protected onNoteKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void this.submitNote(event);
    }
  }

  protected onEscape(event: Event): void {
    if (this.state() !== 'annotating') {
      return;
    }
    event.preventDefault();
    this.cancelNote();
  }

  protected cancelNote(): void {
    this.pendingSnapshot = undefined;
    this.note.set('');
    this.state.set('idle');
  }

  protected async submitNote(event: Event): Promise<void> {
    event.preventDefault();
    const snapshot = this.pendingSnapshot;
    if (!snapshot || this.state() !== 'annotating') {
      return;
    }
    const note = this.note();
    this.pendingSnapshot = undefined;
    this.note.set('');
    this.state.set('busy');
    try {
      const result = await submitCaptureSnapshot(
        snapshot,
        note,
        this.bearerFetch ? (u, i) => this.bearerFetch!.fetch(u, i) : undefined,
      );
      this.filed.set(result.qualifiedId);
      this.state.set('filed'); // the button stays pressable — a new capture clears the toast
    } catch {
      this.state.set('error'); // the button stays pressable — the toast says retry
    }
  }
}
