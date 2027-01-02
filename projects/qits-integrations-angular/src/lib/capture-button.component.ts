import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  DOCUMENT,
  ElementRef,
  inject,
  InjectionToken,
  signal,
  viewChild,
  type Type,
} from '@angular/core';
import { captureRelay } from './capture-config';
import { type CaptureSnapshot, prepareCaptureSnapshot, submitCaptureSnapshot } from './capture-now';
import { pickElement } from './element-picker';
import {
  QITS_ELEMENT_SHARE,
  type QitsElementScreenshot,
  type QitsElementShareTarget,
} from './element-share';
import { captureElementScreenshot } from './screenshot-capture';
import { QitsBearerFetch } from './sign-in/bearer-fetch';
import { QitsTokens } from './sign-in/qits-tokens';
import {
  QITS_SIGN_IN,
  resolveCurrentProjectSlug,
  resolveTrustedProjectsOrigin,
  resolveTrustedWorkspacesOrigin,
} from './sign-in/sign-in-settings';
import { QitsAgentVoiceService } from './voice/agent-voice.service';
import type { QitsAgentTerminalDialog } from './voice/agent-terminal-dialog.component';
import type { QitsAgentsVoicePopover } from './voice/agents-voice-popover.component';
import type { QitsRefinerWorkPopover } from './work/refiner-work-popover.component';

type AgentsVoicePopoverModule = typeof import('./voice/agents-voice-popover.component');
type AgentTerminalDialogModule = typeof import('./voice/agent-terminal-dialog.component');
type RefinerWorkPopoverModule = typeof import('./work/refiner-work-popover.component');

// The one place the Agents Voice Live popover UI is imported. Dynamic on purpose: ng-packagr
// splits it into a lazy FESM chunk loaded on first click of the Agents icon (qits-6144).
const defaultAgentsVoicePopoverLoader = (): Promise<AgentsVoicePopoverModule> =>
  import('./voice/agents-voice-popover.component');
let agentsVoicePopoverLoader: () => Promise<AgentsVoicePopoverModule> =
  defaultAgentsVoicePopoverLoader;

/** Test seam: replace the lazy popover loader to count calls or simulate chunk failures. */
export function setAgentsVoicePopoverLoaderForTesting(
  loader: () => Promise<AgentsVoicePopoverModule>,
): void {
  agentsVoicePopoverLoader = loader;
}

/** Test seam: restore the default dynamic import() loader for the agents voice popover chunk. */
export function resetAgentsVoicePopoverLoaderForTesting(): void {
  agentsVoicePopoverLoader = defaultAgentsVoicePopoverLoader;
}

// The one place the full-screen agent terminal dialog is imported. Dynamic on purpose: ng-packagr
// splits it into a lazy FESM chunk loaded strictly on first click of a terminal icon (qits-6201).
const defaultAgentTerminalDialogLoader = (): Promise<AgentTerminalDialogModule> =>
  import('./voice/agent-terminal-dialog.component');
let agentTerminalDialogLoader: () => Promise<AgentTerminalDialogModule> =
  defaultAgentTerminalDialogLoader;

/** Test seam: replace the lazy terminal dialog loader to count calls or simulate chunk failures. */
export function setAgentTerminalDialogLoaderForTesting(
  loader: () => Promise<AgentTerminalDialogModule>,
): void {
  agentTerminalDialogLoader = loader;
}

/** Test seam: restore the default dynamic import() loader for the agent terminal dialog chunk. */
export function resetAgentTerminalDialogLoaderForTesting(): void {
  agentTerminalDialogLoader = defaultAgentTerminalDialogLoader;
}

// The one place the Refiner Work popover UI is imported. Dynamic on purpose: ng-packagr splits it
// into a lazy FESM chunk loaded on first click of the Work icon (qits-6152).
const defaultRefinerWorkPopoverLoader = (): Promise<RefinerWorkPopoverModule> =>
  import('./work/refiner-work-popover.component');
let refinerWorkPopoverLoader: () => Promise<RefinerWorkPopoverModule> =
  defaultRefinerWorkPopoverLoader;

/** Test seam: replace the lazy work popover loader to count calls or simulate chunk failures. */
export function setRefinerWorkPopoverLoaderForTesting(
  loader: () => Promise<RefinerWorkPopoverModule>,
): void {
  refinerWorkPopoverLoader = loader;
}

/** Test seam: restore the default dynamic import() loader for the refiner work popover chunk. */
export function resetRefinerWorkPopoverLoaderForTesting(): void {
  refinerWorkPopoverLoader = defaultRefinerWorkPopoverLoader;
}

export const CAPTURE_TOAST_AUTO_DISMISS_MS = 5_000;

export const CAPTURE_TOAST_TIMEOUT_MS = new InjectionToken<number>('CAPTURE_TOAST_TIMEOUT_MS', {
  factory: () => CAPTURE_TOAST_AUTO_DISMISS_MS,
});

interface CaptureToast {
  readonly message: string;
  readonly kind: 'success' | 'error';
}

interface ActiveTerminalSession {
  readonly agentId: string;
  readonly title: string;
}

type CaptureButtonState =
  | 'idle'
  | 'picking'
  | 'capturing'
  | 'annotating'
  | 'busy'
  | 'filed'
  | 'error'
  | 'share-picking'
  | 'share-capturing'
  | 'share-preview'
  | 'share-sending'
  | 'share-sent'
  | 'share-error'
  | 'work-released';

/**
 * The floaty capture button: press → pick an element → snapshot undisturbed page (PNG screenshot +
 * picked-element-first frozen HTML) → note dialog → spinner → POST (with the bearer, when the app
 * provides the sign-in) → a "Filed qits-N" toast naming the created ticket; nothing navigates.
 * Bottom-LEFT, to avoid colliding with qits' own bottom-right floaties when the app runs framed in
 * the web view. Styles are self-contained — no dependency on the host app's CSS framework. On
 * failure a retry-able toast, the app undisturbed.
 *
 * When the host app opts in by providing {@link QITS_ELEMENT_SHARE}, a second floating button
 * appears beside the camera button: press → pick a single element → render an element-only PNG →
 * preview confirmation dialog with target agent selector, optional note, Re-pick, Cancel, and Send
 * → confirmation toast without navigating.
 *
 * The host (and both dialogs) carries data-qits-pick-overlay so frozen snapshots exclude them —
 * and, reusing the picker's convention, both this component's picker and qits' element picker skip
 * them too.
 */
@Component({
  selector: 'qits-capture-button',
  imports: [NgComponentOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-qits-pick-overlay': '',
    '(document:pointerdown)': 'onDocumentPointerDown($event)',
    '(pointerdown)': 'onHostEvent($event)',
    '(pointerup)': 'onHostEvent($event)',
    '(mousedown)': 'onHostMouseDown($event)',
    '(mouseup)': 'onHostEvent($event)',
    '(click)': 'onHostEvent($event)',
    '(auxclick)': 'onHostEvent($event)',
    '(contextmenu)': 'onHostEvent($event)',
    '(touchstart)': 'onHostEvent($event)',
    '(touchend)': 'onHostEvent($event)',
  },
  template: `
    @if (terminalSession(); as session) {
      @if (terminalDialogComponent(); as terminalComp) {
        <ng-container
          [ngComponentOutlet]="terminalComp"
          [ngComponentOutletInputs]="terminalDialogInputs()"
        />
      } @else {
        <div
          class="qits-terminal-dialog qits-terminal-dialog-shell"
          role="dialog"
          aria-modal="true"
          [attr.aria-label]="session.title + ' terminal'"
          data-qits-pick-overlay=""
          (keydown)="onTerminalShellKeyDown($event)"
        >
          <button
            type="button"
            class="qits-terminal-close"
            aria-label="Close terminal"
            title="Close terminal"
            (click)="closeAgentTerminal()"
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
          <div class="qits-terminal-shell-body">
            @if (terminalDialogLoadError(); as loadError) {
              <div class="qits-terminal-shell-error" role="alert">
                <span>{{ loadError }}</span>
                <button
                  type="button"
                  class="qits-terminal-shell-retry"
                  (click)="retryAgentTerminalLoad()"
                >
                  Retry
                </button>
              </div>
            } @else {
              <p class="qits-terminal-shell-status" role="status">Loading terminal…</p>
            }
          </div>
        </div>
      }
    }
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
    @if (state() === 'share-preview' || state() === 'share-sending') {
      <div
        class="qits-capture-backdrop"
        data-qits-pick-overlay=""
        role="dialog"
        aria-modal="true"
        aria-labelledby="qits-element-share-dialog-title"
      >
        <form
          class="qits-capture-dialog qits-element-share-dialog"
          (submit)="sendElementShare($event)"
        >
          <h2 id="qits-element-share-dialog-title" class="qits-capture-dialog-title">
            Send element screenshot
          </h2>
          @if (pendingShareScreenshot(); as shot) {
            <div class="qits-element-share-preview-frame">
              @if (previewUrl(); as url) {
                <img
                  class="qits-element-share-preview-img"
                  [src]="url"
                  [alt]="'Preview of ' + shot.tag + ' element'"
                />
              }
            </div>
            <div class="qits-element-share-meta">
              <span class="qits-element-share-selector">
                &lt;{{ shot.tag }}&gt; {{ shot.selector }}
              </span>
              <span class="qits-element-share-dims">
                {{ shot.width }} &times; {{ shot.height }} px
              </span>
            </div>
          }
          <div class="qits-element-share-target-header">
            <label for="qits-element-share-target" class="qits-capture-dialog-label">
              Target agent
            </label>
            @if (canPersistTarget && persistedTargetId()) {
              <div class="qits-element-share-saved-controls">
                <span class="qits-element-share-saved">{{ savedTargetLabel() }}</span>
                <button
                  type="button"
                  class="qits-element-share-clear"
                  [disabled]="state() === 'share-sending'"
                  (click)="clearPersistedTarget()"
                >
                  Clear saved
                </button>
              </div>
            }
          </div>
          @if (shareTargets().length > 0) {
            <select
              id="qits-element-share-target"
              class="qits-element-share-select"
              [disabled]="state() === 'share-sending'"
              [value]="selectedTargetId()"
              (change)="onShareTargetChange($event)"
            >
              @for (target of shareTargets(); track target.id) {
                <option [value]="target.id" [selected]="target.id === selectedTargetId()">
                  {{ target.detail ? target.label + ' — ' + target.detail : target.label }}
                </option>
              }
            </select>
          } @else {
            <p class="qits-element-share-empty" role="status">No active running agents available</p>
          }
          @if (staleTargetNotice()) {
            <p class="qits-element-share-notice" role="status">{{ staleTargetNotice() }}</p>
          }
          <label for="qits-element-share-note" class="qits-capture-dialog-label">
            Note (optional)
          </label>
          <textarea
            id="qits-element-share-note"
            class="qits-capture-note"
            rows="3"
            placeholder="Add a note for the agent (optional)"
            [disabled]="state() === 'share-sending'"
            [value]="shareNote()"
            (input)="onShareNoteInput($event)"
            (keydown)="onShareNoteKeydown($event)"
          ></textarea>
          @if (shareDialogError()) {
            <div class="qits-element-share-error" role="alert">{{ shareDialogError() }}</div>
          }
          <div class="qits-capture-dialog-actions">
            <button
              type="button"
              class="qits-capture-cancel qits-element-share-repick"
              [disabled]="state() === 'share-sending'"
              (click)="repickElementShare()"
            >
              Re-pick
            </button>
            <button
              type="button"
              class="qits-capture-cancel qits-element-share-cancel"
              [disabled]="state() === 'share-sending'"
              (click)="cancelElementShare()"
            >
              Cancel
            </button>
            <button
              type="submit"
              class="qits-capture-submit qits-element-share-send"
              [disabled]="!canSendShare()"
            >
              {{ state() === 'share-sending' ? 'Sending…' : 'Send' }}
            </button>
          </div>
        </form>
      </div>
    }
    @if (hasAgentsVoice || hasRefinerWork) {
      <div class="qits-dock-top-row">
        @if (hasAgentsVoice) {
          <div class="qits-agents-dock">
            @if (agentsOpen()) {
              @if (popoverComponent(); as popoverComp) {
                <ng-container
                  [ngComponentOutlet]="popoverComp"
                  [ngComponentOutletInputs]="popoverInputs"
                />
              } @else {
                <div
                  class="qits-agents-popover"
                  data-qits-pickable=""
                  role="region"
                  aria-label="Voice Live agents"
                >
                  <div class="qits-agents-popover-header">
                    <span class="qits-agents-popover-title">Agents</span>
                    <div class="qits-agents-popover-actions">
                      <button
                        type="button"
                        class="qits-agents-icon-action qits-agents-close"
                        aria-label="Close agents menu"
                        title="Close"
                        (click)="closeAgentsMenu()"
                      >
                        &times;
                      </button>
                    </div>
                  </div>
                  <div class="qits-agents-popover-body">
                    @if (popoverLoadError(); as loadError) {
                      <div class="qits-agents-error" role="alert">
                        <span>{{ loadError }}</span>
                        <button type="button" class="qits-agents-retry" (click)="retryAgentsLoad()">
                          Retry
                        </button>
                      </div>
                    } @else {
                      <p class="qits-agents-status" role="status">Loading agents…</p>
                    }
                  </div>
                </div>
              }
            }
            <button
              type="button"
              class="qits-agents-button"
              [class.qits-agents-open]="agentsOpen()"
              [class.qits-agents-live]="voice.active()"
              [class.qits-agents-muted]="voice.active() && voice.muted()"
              [disabled]="isFlowActive()"
              [attr.aria-expanded]="agentsOpen()"
              aria-haspopup="true"
              [attr.aria-label]="agentsButtonLabel()"
              [attr.title]="agentsButtonLabel()"
              (click)="toggleAgentsMenu()"
            >
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M12 3a7 7 0 0 0-7 7v4a3 3 0 0 0 3 3h1v-6H7v-1a5 5 0 0 1 10 0v1h-2v6h1a3 3 0 0 0 3-3v-4a7 7 0 0 0-7-7zm-1 15h2v2h-2v-2z"
                />
              </svg>
              @if (voice.active()) {
                <span
                  class="qits-agents-badge"
                  [class.qits-agents-badge-muted]="voice.muted()"
                  aria-hidden="true"
                ></span>
              }
            </button>
          </div>
        }
        @if (hasRefinerWork) {
          <div class="qits-work-dock">
            @if (workOpen()) {
              @if (workPopoverComponent(); as workComp) {
                <ng-container
                  [ngComponentOutlet]="workComp"
                  [ngComponentOutletInputs]="workPopoverInputs"
                />
              } @else {
                <div
                  class="qits-work-popover"
                  data-qits-pickable=""
                  role="region"
                  aria-label="Work"
                >
                  <div class="qits-work-popover-header">
                    <span class="qits-work-popover-title">Work</span>
                    <div class="qits-work-popover-actions">
                      <button
                        type="button"
                        class="qits-work-icon-action qits-work-close"
                        aria-label="Close work menu"
                        title="Close"
                        (click)="closeWorkMenu()"
                      >
                        &times;
                      </button>
                    </div>
                  </div>
                  <div class="qits-work-popover-body">
                    @if (workPopoverLoadError(); as loadError) {
                      <div class="qits-work-error" role="alert">
                        <span>{{ loadError }}</span>
                        <button type="button" class="qits-work-retry" (click)="retryWorkLoad()">
                          Retry
                        </button>
                      </div>
                    } @else {
                      <p class="qits-work-status" role="status">Loading work items…</p>
                    }
                  </div>
                </div>
              }
            }
            <button
              type="button"
              class="qits-work-button"
              [class.qits-work-open]="workOpen()"
              [disabled]="isFlowActive()"
              [attr.aria-expanded]="workOpen()"
              aria-haspopup="true"
              aria-label="Work"
              title="Work"
              (click)="toggleWorkMenu()"
            >
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M9 3a2 2 0 0 0-2 2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2a2 2 0 0 0-2-2H9zm0 2h6v2H9V5zm-1 6h8v2H8v-2zm0 4h6v2H8v-2z"
                />
              </svg>
            </button>
          </div>
        }
      </div>
    }
    <div class="qits-capture-row">
      @if (toast(); as currentToast) {
        <div
          class="qits-capture-toast"
          [class.qits-capture-filed]="currentToast.kind === 'success'"
          [attr.role]="currentToast.kind === 'success' ? 'status' : 'alert'"
        >
          <span class="qits-capture-toast-message">{{ currentToast.message }}</span>
          <button
            type="button"
            class="qits-capture-toast-close"
            aria-label="Dismiss notification"
            title="Dismiss"
            (click)="dismissToast()"
          >
            &times;
          </button>
        </div>
      }
      <button
        type="button"
        class="qits-capture-button"
        [class.qits-capture-busy]="state() === 'busy' || state() === 'capturing'"
        [class.qits-capture-picking]="state() === 'picking'"
        [disabled]="isFlowActive()"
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
      @if (hasElementShare) {
        <button
          type="button"
          class="qits-capture-button qits-element-share-button"
          [class.qits-capture-busy]="state() === 'share-capturing' || state() === 'share-sending'"
          [class.qits-capture-picking]="state() === 'share-picking'"
          [disabled]="isFlowActive()"
          (click)="shareElement()"
          aria-label="Send element screenshot to an agent"
          title="Send element screenshot to an agent"
        >
          @if (state() === 'share-capturing' || state() === 'share-sending') {
            <span class="qits-capture-spinner" aria-hidden="true"></span>
          } @else {
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
              <path
                fill="currentColor"
                d="M4 4h5v2H6v3H4V4zm11 0h5v5h-2V6h-3V4zM4 15h2v3h3v2H4v-5zm7.5-3.5L21 15l-4.2
                   1.4L15.4 21l-3.9-9.5z"
              />
            </svg>
          }
        </button>
      }
    </div>
  `,
  styles: `
    :host {
      position: fixed;
      bottom: 16px;
      left: 16px;
      z-index: 2147483000;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 8px;
      font-family: system-ui, sans-serif;
    }
    .qits-dock-top-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .qits-capture-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .qits-agents-dock,
    .qits-work-dock {
      position: relative;
      display: flex;
      align-items: center;
    }
    .qits-work-button {
      position: relative;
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
    .qits-work-button:hover:not(:disabled) {
      background: #374151;
    }
    .qits-work-button:disabled {
      opacity: 0.7;
    }
    .qits-work-button.qits-work-open {
      background: #374151;
    }
    .qits-work-popover {
      position: absolute;
      left: calc(100% + 8px);
      bottom: 0;
      width: min(320px, calc(100vw - 136px));
      max-height: min(440px, calc(100vh - 140px));
      background: #1f2937;
      color: #f9fafb;
      border: 1px solid #374151;
      border-radius: 10px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-sizing: border-box;
    }
    @media (max-width: 419.98px) {
      .qits-work-popover {
        position: fixed;
        left: 16px;
        bottom: 120px;
        width: min(320px, calc(100vw - 32px));
      }
    }
    .qits-work-popover-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid #374151;
    }
    .qits-work-popover-title {
      font-size: 14px;
      font-weight: 600;
    }
    .qits-work-popover-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .qits-work-icon-action {
      width: 24px;
      height: 24px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: #d1d5db;
      font:
        15px/1 system-ui,
        sans-serif;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .qits-work-icon-action:hover:not(:disabled) {
      background: #374151;
      color: #f9fafb;
    }
    .qits-work-popover-body {
      overflow-y: auto;
      padding: 6px;
    }
    .qits-work-status {
      margin: 0;
      padding: 12px 8px;
      font-size: 13px;
      color: #d1d5db;
      text-align: center;
    }
    .qits-work-error {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 6px;
      background: #7f1d1d;
      color: #fef2f2;
      font-size: 12px;
    }
    .qits-work-retry {
      border: 1px solid rgba(254, 242, 242, 0.35);
      border-radius: 5px;
      background: transparent;
      color: inherit;
      padding: 3px 8px;
      font:
        12px/1.2 system-ui,
        sans-serif;
      cursor: pointer;
      flex-shrink: 0;
    }
    .qits-work-retry:hover {
      background: rgba(255, 255, 255, 0.12);
    }
    .qits-agents-button {
      position: relative;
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
    .qits-agents-button:hover:not(:disabled) {
      background: #374151;
    }
    .qits-agents-button:disabled {
      opacity: 0.7;
    }
    .qits-agents-button.qits-agents-open {
      background: #374151;
    }
    .qits-agents-button.qits-agents-live {
      background: #991b1b;
    }
    .qits-agents-button.qits-agents-live:hover:not(:disabled) {
      background: #b91c1c;
    }
    .qits-agents-button.qits-agents-muted {
      background: #92400e;
    }
    .qits-agents-button.qits-agents-muted:hover:not(:disabled) {
      background: #b45309;
    }
    .qits-agents-badge {
      position: absolute;
      top: 2px;
      right: 2px;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #ef4444;
      border: 2px solid #f9fafb;
      box-sizing: border-box;
    }
    .qits-agents-badge-muted {
      background: #f59e0b;
    }
    .qits-agents-popover {
      position: absolute;
      bottom: calc(100% + 8px);
      left: 0;
      width: min(320px, calc(100vw - 32px));
      max-height: min(420px, calc(100vh - 140px));
      background: #1f2937;
      color: #f9fafb;
      border: 1px solid #374151;
      border-radius: 10px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-sizing: border-box;
    }
    .qits-agents-popover-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid #374151;
    }
    .qits-agents-popover-title {
      font-size: 14px;
      font-weight: 600;
    }
    .qits-agents-popover-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .qits-agents-icon-action {
      width: 24px;
      height: 24px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: #d1d5db;
      font:
        15px/1 system-ui,
        sans-serif;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .qits-agents-icon-action:hover:not(:disabled) {
      background: #374151;
      color: #f9fafb;
    }
    .qits-agents-popover-body {
      overflow-y: auto;
      padding: 6px;
    }
    .qits-agents-status {
      margin: 0;
      padding: 12px 8px;
      font-size: 13px;
      color: #d1d5db;
      text-align: center;
    }
    .qits-agents-error {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 6px;
      background: #7f1d1d;
      color: #fef2f2;
      font-size: 12px;
    }
    .qits-agents-retry {
      border: 1px solid rgba(254, 242, 242, 0.35);
      border-radius: 5px;
      background: transparent;
      color: inherit;
      padding: 3px 8px;
      font:
        12px/1.2 system-ui,
        sans-serif;
      cursor: pointer;
      flex-shrink: 0;
    }
    .qits-agents-retry:hover {
      background: rgba(255, 255, 255, 0.12);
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
    .qits-capture-button:disabled {
      opacity: 0.7;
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
      display: flex;
      align-items: flex-start;
      gap: 8px;
      background: #7f1d1d;
      color: #fef2f2;
      padding: 6px 6px 6px 10px;
      border-radius: 6px;
      font-size: 13px;
      line-height: 1.35;
      max-width: 280px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
    }
    .qits-capture-toast.qits-capture-filed {
      background: #14532d;
      color: #f0fdf4;
    }
    .qits-capture-toast-message {
      flex: 1 1 auto;
      min-width: 0;
      padding-top: 1px;
    }
    .qits-capture-toast-close {
      flex: 0 0 auto;
      align-self: flex-start;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      padding: 0;
      margin: -2px -2px 0 0;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: inherit;
      font:
        16px/1 system-ui,
        sans-serif;
      opacity: 0.85;
      cursor: pointer;
    }
    .qits-capture-toast-close:hover {
      opacity: 1;
      background: rgba(255, 255, 255, 0.16);
    }
    .qits-capture-toast-close:focus-visible {
      opacity: 1;
      outline: 2px solid currentColor;
      outline-offset: 1px;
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
      box-sizing: border-box;
    }
    .qits-capture-dialog {
      background: #1f2937;
      color: #f9fafb;
      border-radius: 10px;
      padding: 16px;
      width: min(440px, 100%);
      max-height: calc(100vh - 32px);
      overflow-y: auto;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      display: flex;
      flex-direction: column;
      gap: 10px;
      box-sizing: border-box;
    }
    .qits-element-share-dialog {
      width: min(480px, 100%);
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
    .qits-element-share-preview-frame {
      background: #0f172a;
      border: 1px solid #374151;
      border-radius: 8px;
      padding: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 64px;
      overflow: hidden;
    }
    .qits-element-share-preview-img {
      display: block;
      max-width: 100%;
      max-height: 40vh;
      object-fit: contain;
      border-radius: 4px;
    }
    .qits-element-share-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: #9ca3af;
    }
    .qits-element-share-selector {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .qits-element-share-dims {
      flex-shrink: 0;
    }
    .qits-element-share-target-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .qits-element-share-saved-controls {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .qits-element-share-saved {
      font-size: 12px;
      color: #bfdbfe;
      background: rgba(37, 99, 235, 0.22);
      border: 1px solid rgba(59, 130, 246, 0.45);
      border-radius: 999px;
      padding: 1px 8px;
      max-width: 220px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .qits-element-share-clear {
      border: 1px solid #4b5563;
      border-radius: 5px;
      background: transparent;
      color: #d1d5db;
      padding: 2px 8px;
      font:
        12px/1.3 system-ui,
        sans-serif;
      cursor: pointer;
    }
    .qits-element-share-clear:hover:not(:disabled) {
      background: #374151;
      color: #f9fafb;
    }
    .qits-element-share-clear:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .qits-element-share-notice {
      margin: 0;
      font-size: 12px;
      color: #fde68a;
    }
    .qits-element-share-select {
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
    }
    .qits-element-share-select:focus {
      outline: 2px solid #3b82f6;
      outline-offset: 1px;
    }
    .qits-element-share-empty {
      margin: 0;
      padding: 8px 10px;
      border-radius: 6px;
      background: #111827;
      border: 1px solid #374151;
      color: #d1d5db;
      font-size: 13px;
    }
    .qits-element-share-error {
      background: #7f1d1d;
      color: #fef2f2;
      padding: 8px 10px;
      border-radius: 6px;
      font-size: 13px;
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
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 4px;
    }
    .qits-element-share-repick {
      margin-right: auto;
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
    .qits-capture-cancel:disabled,
    .qits-capture-submit:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .qits-capture-cancel {
      background: #374151;
      color: #f9fafb;
    }
    .qits-capture-cancel:hover:not(:disabled) {
      background: #4b5563;
    }
    .qits-capture-submit {
      background: #2563eb;
      color: #ffffff;
    }
    .qits-capture-submit:hover:not(:disabled) {
      background: #1d4ed8;
    }
    .qits-terminal-dialog-shell {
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
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .qits-terminal-dialog-shell .qits-terminal-close {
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
    }
    .qits-terminal-dialog-shell .qits-terminal-close:hover {
      background: rgba(30, 41, 59, 0.95);
    }
    .qits-terminal-shell-body {
      padding: 16px;
      max-width: min(360px, calc(100vw - 32px));
    }
    .qits-terminal-shell-status {
      margin: 0;
      font-size: 13px;
      color: #cbd5e1;
      text-align: center;
    }
    .qits-terminal-shell-error {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      border-radius: 8px;
      background: #7f1d1d;
      color: #fef2f2;
      font-size: 13px;
    }
    .qits-terminal-shell-retry {
      border: 1px solid rgba(254, 242, 242, 0.35);
      border-radius: 5px;
      background: transparent;
      color: inherit;
      padding: 4px 10px;
      font:
        12px/1.2 system-ui,
        sans-serif;
      cursor: pointer;
      flex-shrink: 0;
    }
    .qits-terminal-shell-retry:hover {
      background: rgba(255, 255, 255, 0.12);
    }
  `,
})
export class QitsCaptureButton {
  private readonly bearerFetch = inject(QitsBearerFetch, { optional: true });
  private readonly tokens = inject(QitsTokens, { optional: true });
  private readonly signInSettings = inject(QITS_SIGN_IN, { optional: true });
  private readonly document = inject(DOCUMENT);
  private readonly hostRef = inject(ElementRef<HTMLElement>);
  private readonly elementShare = inject(QITS_ELEMENT_SHARE, { optional: true });
  private readonly toastAutoDismissMs = inject(CAPTURE_TOAST_TIMEOUT_MS);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly voice = inject(QitsAgentVoiceService);
  private readonly noteInput = viewChild<ElementRef<HTMLTextAreaElement>>('noteInput');
  private pendingSnapshot: CaptureSnapshot | undefined;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedPopoverClass: Type<QitsAgentsVoicePopover> | null = null;
  private popoverLoadPromise: Promise<void> | null = null;
  private popoverLoadSeq = 0;
  private popoverEscapeHandler: (() => boolean) | null = null;
  private cachedTerminalDialogClass: Type<QitsAgentTerminalDialog> | null = null;
  private terminalDialogLoadPromise: Promise<void> | null = null;
  private terminalDialogLoadSeq = 0;
  private terminalPreviousFocus: HTMLElement | null = null;
  private cachedWorkPopoverClass: Type<QitsRefinerWorkPopover> | null = null;
  private workPopoverLoadPromise: Promise<void> | null = null;
  private workPopoverLoadSeq = 0;
  private workEscapeHandler: (() => boolean) | null = null;
  private clearedInDialog = false;
  private destroyed = false;

  protected readonly workspacesOrigin = this.resolveWorkspacesOrigin();
  protected readonly projectsOrigin = resolveTrustedProjectsOrigin(this.workspacesOrigin);
  protected readonly projectSlug = this.resolveProjectSlug();
  protected readonly hasAgentsVoice = this.workspacesOrigin !== null;
  protected readonly hasRefinerWork =
    this.bearerFetch !== null &&
    this.tokens !== null &&
    this.projectsOrigin !== null &&
    this.projectSlug.trim().length > 0;
  protected readonly hasElementShare = this.elementShare !== null;
  protected readonly canPersistTarget =
    typeof this.elementShare?.setPersistedTargetId === 'function';

  protected readonly agentsOpen = signal(false);
  protected readonly popoverComponent = signal<Type<QitsAgentsVoicePopover> | null>(null);
  protected readonly popoverLoadError = signal<string | null>(null);
  protected readonly popoverInputs: Record<string, unknown> = {
    workspacesOrigin: this.workspacesOrigin ?? '',
    projectsOrigin: this.projectsOrigin,
    projectSlug: this.projectSlug,
    closePopover: () => this.closeAgentsMenu(),
    openAgentTerminal: (agentId: string, title: string) => this.openAgentTerminal(agentId, title),
    registerEscapeHandler: (handler: (() => boolean) | null) => {
      this.popoverEscapeHandler = handler;
    },
    isCapturing: () => this.state() === 'capturing' || this.state() === 'share-capturing',
  };

  protected readonly terminalSession = signal<ActiveTerminalSession | null>(null);
  protected readonly terminalDialogComponent = signal<Type<QitsAgentTerminalDialog> | null>(null);
  protected readonly terminalDialogLoadError = signal<string | null>(null);
  protected readonly terminalDialogInputs = computed<Record<string, unknown>>(() => {
    const session = this.terminalSession();
    return {
      workspacesOrigin: this.workspacesOrigin ?? '',
      agentId: session?.agentId ?? '',
      title: session?.title ?? 'Agent',
      closeDialog: () => this.closeAgentTerminal(),
    };
  });

  protected readonly workOpen = signal(false);
  protected readonly workPopoverComponent = signal<Type<QitsRefinerWorkPopover> | null>(null);
  protected readonly workPopoverLoadError = signal<string | null>(null);
  protected readonly workPopoverInputs: Record<string, unknown> = {
    projectsOrigin: this.projectsOrigin ?? '',
    projectSlug: this.projectSlug,
    closePopover: () => this.closeWorkMenu(),
    registerEscapeHandler: (handler: (() => boolean) | null) => {
      this.workEscapeHandler = handler;
    },
    notifyReleased: (message: string) => this.showWorkReleasedToast(message),
  };

  protected readonly state = signal<CaptureButtonState>('idle');
  protected readonly filed = signal('');
  protected readonly note = signal('');
  protected readonly workToastMessage = signal('');

  protected readonly pendingShareScreenshot = signal<QitsElementScreenshot | null>(null);
  protected readonly previewUrl = signal<string | null>(null);
  protected readonly shareTargets = signal<readonly QitsElementShareTarget[]>([]);
  protected readonly selectedTargetId = signal('');
  protected readonly persistedTargetId = signal<string | null>(null);
  protected readonly staleTargetNotice = signal('');
  protected readonly shareNote = signal('');
  protected readonly shareDialogError = signal('');
  protected readonly shareSummary = signal('');
  protected readonly shareError = signal('');

  protected readonly toast = computed<CaptureToast | null>(() => {
    switch (this.state()) {
      case 'filed':
        return { message: `Filed ${this.filed()}`, kind: 'success' };
      case 'share-sent':
        return { message: this.shareSummary(), kind: 'success' };
      case 'work-released':
        return { message: this.workToastMessage(), kind: 'success' };
      case 'error':
        return { message: 'Capture failed — press to retry', kind: 'error' };
      case 'share-error':
        return { message: this.shareError(), kind: 'error' };
      default:
        return null;
    }
  });

  protected readonly savedTargetLabel = computed(() => {
    const savedId = this.persistedTargetId();
    if (!savedId) {
      return '';
    }
    if (savedId === this.selectedTargetId()) {
      return 'Saved';
    }
    const target = this.shareTargets().find((t) => t.id === savedId);
    return `Saved: ${target?.label ?? savedId}`;
  });

  protected readonly isFlowActive = computed(() => {
    const s = this.state();
    return (
      s === 'picking' ||
      s === 'capturing' ||
      s === 'annotating' ||
      s === 'busy' ||
      s === 'share-picking' ||
      s === 'share-capturing' ||
      s === 'share-preview' ||
      s === 'share-sending'
    );
  });

  protected readonly canSendShare = computed(
    () =>
      this.state() === 'share-preview' &&
      this.pendingShareScreenshot() !== null &&
      this.shareTargets().length > 0 &&
      this.selectedTargetId().length > 0,
  );

  protected readonly agentsButtonLabel = computed(() => {
    if (!this.voice.active()) {
      return 'Agents';
    }
    if (this.voice.state() === 'reconnecting') {
      return 'Agents — Voice Live reconnecting';
    }
    return this.voice.muted() ? 'Agents — Voice Live muted' : 'Agents — Voice Live active';
  });

  private readonly onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') {
      return;
    }
    // Never intercept Escape while the full-screen terminal dialog is open: xterm forwards
    // Escape (`\x1b`) straight to the PTY and the dialog closes only via its X button (qits-6201).
    if (this.terminalSession() !== null) {
      return;
    }
    const currentState = this.state();
    if (currentState === 'picking' || currentState === 'share-picking') {
      return;
    }
    if (currentState === 'capturing' || currentState === 'share-capturing') {
      stopEvent(event);
      return;
    }
    if (currentState === 'annotating') {
      stopEvent(event);
      this.cancelNote();
      return;
    }
    if (currentState === 'share-preview' || currentState === 'share-sending') {
      stopEvent(event);
      if (currentState === 'share-preview') {
        this.cancelElementShare();
      }
      return;
    }
    if (this.workOpen()) {
      stopEvent(event);
      if (this.workEscapeHandler?.()) {
        return;
      }
      this.closeWorkMenu();
      return;
    }
    if (this.agentsOpen()) {
      stopEvent(event);
      if (this.popoverEscapeHandler?.()) {
        return;
      }
      this.closeAgentsMenu();
    }
  };

  constructor() {
    this.document.addEventListener('keydown', this.onDocumentKeyDown, true);
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.document.removeEventListener('keydown', this.onDocumentKeyDown, true);
      this.clearToastTimer();
      this.revokePreviewUrl();
    });
  }

  protected onHostEvent(event: Event): void {
    event.stopPropagation();
  }

  protected onHostMouseDown(event: MouseEvent): void {
    event.stopPropagation();
    if (this.terminalSession() !== null || isInsideTerminalDialog(event.target)) {
      return;
    }
    if (!isFocusableControlTarget(event.target, this.hostRef.nativeElement)) {
      event.preventDefault();
    }
  }

  protected dismissToast(): void {
    this.clearToastTimer();
    const current = this.state();
    if (
      current !== 'filed' &&
      current !== 'error' &&
      current !== 'share-sent' &&
      current !== 'share-error' &&
      current !== 'work-released'
    ) {
      return;
    }
    this.filed.set('');
    this.shareSummary.set('');
    this.shareError.set('');
    this.workToastMessage.set('');
    this.state.set('idle');
  }

  protected showWorkReleasedToast(message: string): void {
    if (this.destroyed || this.isFlowActive()) {
      return;
    }
    this.clearToastTimer();
    this.filed.set('');
    this.shareSummary.set('');
    this.shareError.set('');
    this.workToastMessage.set(message);
    this.state.set('work-released');
    this.scheduleToastAutoDismiss();
  }

  protected async capture(): Promise<void> {
    if (this.isFlowActive()) {
      return;
    }
    this.clearToastTimer();
    this.filed.set('');
    this.note.set('');
    this.shareSummary.set('');
    this.shareError.set('');
    this.workToastMessage.set('');
    this.pendingSnapshot = undefined;
    this.state.set('picking');
    const target = await pickElement(this.document);
    if (this.destroyed) {
      return;
    }
    if (!target) {
      this.state.set('idle'); // Escape / Cancel / right-click cancelled the pick — no capture
      return;
    }
    this.state.set('capturing');
    try {
      // Snapshot immediately after the picker overlay is removed, before opening the note dialog.
      this.pendingSnapshot = await prepareCaptureSnapshot(target);
      if (this.destroyed) {
        return;
      }
      this.state.set('annotating');
      queueMicrotask(() => this.noteInput()?.nativeElement.focus());
    } catch {
      if (this.destroyed) {
        return;
      }
      this.pendingSnapshot = undefined;
      this.clearToastTimer();
      this.state.set('error');
    }
  }

  protected async shareElement(): Promise<void> {
    if (!this.elementShare || this.isFlowActive()) {
      return;
    }
    this.clearToastTimer();
    this.filed.set('');
    this.shareSummary.set('');
    this.shareError.set('');
    this.workToastMessage.set('');
    this.clearSharePreviewState();
    this.state.set('share-picking');
    const target = await pickElement(this.document, {
      hint: 'Tap or click an element to send to an agent',
    });
    if (this.destroyed) {
      return;
    }
    if (!target) {
      this.state.set('idle');
      return;
    }
    this.state.set('share-capturing');
    try {
      const screenshot = await captureElementScreenshot(target);
      if (this.destroyed) {
        return;
      }
      if (!screenshot) {
        this.clearToastTimer();
        this.shareError.set('Element screenshot failed — press to retry');
        this.state.set('share-error');
        return;
      }
      const targets = await this.elementShare.listTargets();
      if (this.destroyed) {
        return;
      }
      const savedBefore = this.readPersistedTargetId();
      let staleNotice = '';
      if (savedBefore && !targets.some((t) => t.id === savedBefore)) {
        this.elementShare.setPersistedTargetId?.(null);
        staleNotice = 'Previous saved target is no longer active.';
      }
      const preferred = this.elementShare.preferredTargetId?.(targets);
      const initialTarget =
        preferred && targets.some((t) => t.id === preferred) ? preferred : (targets[0]?.id ?? '');
      const savedAfter = this.readPersistedTargetId();
      const activePersisted =
        savedAfter && targets.some((t) => t.id === savedAfter) ? savedAfter : null;

      this.pendingShareScreenshot.set(screenshot);
      this.setPreviewUrl(URL.createObjectURL(screenshot.blob));
      this.shareTargets.set(targets);
      this.selectedTargetId.set(initialTarget);
      this.persistedTargetId.set(activePersisted);
      this.staleTargetNotice.set(staleNotice);
      this.clearedInDialog = false;
      this.shareNote.set('');
      this.shareDialogError.set('');
      this.state.set('share-preview');
    } catch (err) {
      if (this.destroyed) {
        return;
      }
      this.clearToastTimer();
      this.shareError.set(formatError(err, 'Element screenshot failed — press to retry'));
      this.state.set('share-error');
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

  protected onShareTargetChange(event: Event): void {
    if (this.state() === 'share-sending') {
      return;
    }
    const nextId = (event.target as HTMLSelectElement).value;
    this.selectedTargetId.set(nextId);
    this.clearedInDialog = false;
    this.staleTargetNotice.set('');
    if (this.elementShare?.setPersistedTargetId) {
      const normalized = nextId.trim() || null;
      this.elementShare.setPersistedTargetId(normalized);
      this.persistedTargetId.set(normalized);
    }
  }

  protected clearPersistedTarget(): void {
    if (!this.elementShare || this.state() === 'share-sending') {
      return;
    }
    this.elementShare.setPersistedTargetId?.(null);
    this.persistedTargetId.set(null);
    this.clearedInDialog = true;
    this.staleTargetNotice.set('');
    const targets = this.shareTargets();
    const preferred = this.elementShare.preferredTargetId?.(targets);
    const nextTarget =
      preferred && targets.some((t) => t.id === preferred) ? preferred : (targets[0]?.id ?? '');
    this.selectedTargetId.set(nextTarget);
  }

  protected onShareNoteInput(event: Event): void {
    this.shareNote.set((event.target as HTMLTextAreaElement).value);
  }

  protected onShareNoteKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (this.canSendShare()) {
        void this.sendElementShare(event);
      }
    }
  }

  protected toggleAgentsMenu(): void {
    if (!this.hasAgentsVoice || this.isFlowActive()) {
      return;
    }
    if (this.agentsOpen()) {
      this.closeAgentsMenu();
      return;
    }
    this.closeWorkMenu();
    this.agentsOpen.set(true);
    if (this.popoverComponent() && this.voice.isLoaded()) {
      return;
    }
    void this.loadAgentsPopoverChunks();
  }

  protected retryAgentsLoad(): void {
    void this.loadAgentsPopoverChunks();
  }

  protected closeAgentsMenu(): void {
    this.agentsOpen.set(false);
  }

  protected openAgentTerminal(agentId: string, title: string): void {
    const trimmedId = agentId.trim();
    if (!this.workspacesOrigin || !trimmedId) {
      return;
    }
    const activeEl = this.document.activeElement;
    this.terminalPreviousFocus = activeEl instanceof HTMLElement ? activeEl : null;
    this.closeAgentsMenu();
    this.closeWorkMenu();
    this.terminalSession.set({
      agentId: trimmedId,
      title: title.trim() || trimmedId,
    });
    if (this.terminalDialogComponent()) {
      return;
    }
    void this.loadAgentTerminalDialogChunk();
  }

  protected retryAgentTerminalLoad(): void {
    void this.loadAgentTerminalDialogChunk();
  }

  protected closeAgentTerminal(): void {
    if (this.terminalSession() === null) {
      return;
    }
    this.terminalDialogLoadSeq++;
    this.terminalSession.set(null);
    this.terminalDialogLoadError.set(null);
    const previous = this.terminalPreviousFocus;
    this.terminalPreviousFocus = null;
    queueMicrotask(() => {
      if (this.destroyed) {
        return;
      }
      if (previous?.isConnected) {
        previous.focus();
      } else {
        (this.hostRef.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('button.qits-agents-button')
          ?.focus();
      }
    });
  }

  protected onTerminalShellKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
    }
  }

  private loadAgentTerminalDialogChunk(): Promise<void> {
    if (this.terminalDialogLoadPromise) {
      return this.terminalDialogLoadPromise;
    }
    const seq = ++this.terminalDialogLoadSeq;
    this.terminalDialogLoadError.set(null);
    const loadDialog = this.cachedTerminalDialogClass
      ? Promise.resolve({ default: this.cachedTerminalDialogClass })
      : agentTerminalDialogLoader().then((mod) => {
          this.cachedTerminalDialogClass = mod.default;
          return mod;
        });
    const pending = loadDialog
      .then((dialogMod) => {
        this.terminalDialogLoadPromise = null;
        if (this.destroyed || seq !== this.terminalDialogLoadSeq) {
          return;
        }
        this.terminalDialogComponent.set(dialogMod.default);
      })
      .catch((err) => {
        this.terminalDialogLoadPromise = null;
        if (this.destroyed || seq !== this.terminalDialogLoadSeq) {
          return;
        }
        this.terminalDialogLoadError.set(formatError(err, 'Could not load terminal.'));
      });
    this.terminalDialogLoadPromise = pending;
    return pending;
  }

  protected toggleWorkMenu(): void {
    if (!this.hasRefinerWork || this.isFlowActive()) {
      return;
    }
    if (this.workOpen()) {
      this.closeWorkMenu();
      return;
    }
    this.closeAgentsMenu();
    this.workOpen.set(true);
    if (this.workPopoverComponent()) {
      return;
    }
    void this.loadWorkPopoverChunk();
  }

  protected retryWorkLoad(): void {
    void this.loadWorkPopoverChunk();
  }

  protected closeWorkMenu(): void {
    this.workOpen.set(false);
  }

  protected onDocumentPointerDown(event: Event): void {
    if (this.isFlowActive()) {
      return;
    }
    if (!this.agentsOpen() && !this.workOpen()) {
      return;
    }
    const target = event.target;
    if (target instanceof Node && this.hostRef.nativeElement.contains(target)) {
      return;
    }
    this.closeAgentsMenu();
    this.closeWorkMenu();
  }

  private loadWorkPopoverChunk(): Promise<void> {
    if (this.workPopoverLoadPromise) {
      return this.workPopoverLoadPromise;
    }
    const seq = ++this.workPopoverLoadSeq;
    this.workPopoverLoadError.set(null);
    const loadPopover = this.cachedWorkPopoverClass
      ? Promise.resolve({ QitsRefinerWorkPopover: this.cachedWorkPopoverClass })
      : refinerWorkPopoverLoader().then((mod) => {
          this.cachedWorkPopoverClass = mod.QitsRefinerWorkPopover;
          return mod;
        });
    const pending = loadPopover
      .then((popoverMod) => {
        this.workPopoverLoadPromise = null;
        if (this.destroyed || seq !== this.workPopoverLoadSeq) {
          return;
        }
        this.workPopoverComponent.set(popoverMod.QitsRefinerWorkPopover);
      })
      .catch((err) => {
        this.workPopoverLoadPromise = null;
        if (this.destroyed || seq !== this.workPopoverLoadSeq) {
          return;
        }
        this.workPopoverLoadError.set(formatError(err, 'Could not load work menu.'));
      });
    this.workPopoverLoadPromise = pending;
    return pending;
  }

  private loadAgentsPopoverChunks(): Promise<void> {
    if (this.popoverLoadPromise) {
      return this.popoverLoadPromise;
    }
    const seq = ++this.popoverLoadSeq;
    this.popoverLoadError.set(null);
    const loadPopover = this.cachedPopoverClass
      ? Promise.resolve({ QitsAgentsVoicePopover: this.cachedPopoverClass })
      : agentsVoicePopoverLoader().then((mod) => {
          this.cachedPopoverClass = mod.QitsAgentsVoicePopover;
          return mod;
        });
    const pending = Promise.all([loadPopover, this.voice.ensureLoaded()])
      .then(([popoverMod]) => {
        this.popoverLoadPromise = null;
        if (this.destroyed || seq !== this.popoverLoadSeq) {
          return;
        }
        if (this.voice.isLoaded()) {
          this.popoverComponent.set(popoverMod.QitsAgentsVoicePopover);
        }
      })
      .catch((err) => {
        this.popoverLoadPromise = null;
        if (this.destroyed || seq !== this.popoverLoadSeq) {
          return;
        }
        this.popoverLoadError.set(formatError(err, 'Could not load Voice Live agents.'));
      });
    this.popoverLoadPromise = pending;
    return pending;
  }

  protected cancelNote(): void {
    this.pendingSnapshot = undefined;
    this.note.set('');
    this.state.set('idle');
  }

  protected cancelElementShare(): void {
    if (this.state() === 'share-sending') {
      return;
    }
    this.clearSharePreviewState();
    this.state.set('idle');
  }

  protected repickElementShare(): void {
    if (this.state() === 'share-sending') {
      return;
    }
    this.clearSharePreviewState();
    this.state.set('idle');
    void this.shareElement();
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
      if (this.destroyed) {
        return;
      }
      this.filed.set(result.qualifiedId);
      this.state.set('filed'); // the button stays pressable — a new capture clears the toast
      this.scheduleToastAutoDismiss();
    } catch {
      if (this.destroyed) {
        return;
      }
      this.clearToastTimer();
      this.state.set('error'); // the button stays pressable — the toast says retry
    }
  }

  protected async sendElementShare(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.elementShare || !this.canSendShare()) {
      return;
    }
    const screenshot = this.pendingShareScreenshot()!;
    const targetId = this.selectedTargetId();
    const note = this.shareNote();
    this.shareDialogError.set('');
    this.state.set('share-sending');
    try {
      const result = await this.elementShare.send({ targetId, screenshot, note });
      if (this.destroyed) {
        return;
      }
      if (!this.clearedInDialog && !this.persistedTargetId()) {
        this.elementShare.setPersistedTargetId?.(targetId);
      }
      const summary = result?.summary?.trim() || 'Sent element screenshot';
      this.clearSharePreviewState();
      this.shareSummary.set(summary);
      this.state.set('share-sent');
      this.scheduleToastAutoDismiss();
    } catch (err) {
      if (this.destroyed) {
        return;
      }
      this.shareDialogError.set(formatError(err, 'Failed to send screenshot'));
      this.state.set('share-preview');
    }
  }

  private scheduleToastAutoDismiss(): void {
    this.clearToastTimer();
    if (this.destroyed || this.toastAutoDismissMs <= 0) {
      return;
    }
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      if (this.destroyed) {
        return;
      }
      const current = this.state();
      if (current === 'filed' || current === 'share-sent' || current === 'work-released') {
        this.dismissToast();
      }
    }, this.toastAutoDismissMs);
  }

  private clearToastTimer(): void {
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
  }

  private setPreviewUrl(url: string): void {
    this.revokePreviewUrl();
    this.previewUrl.set(url);
  }

  private revokePreviewUrl(): void {
    const current = this.previewUrl();
    if (current) {
      URL.revokeObjectURL(current);
      this.previewUrl.set(null);
    }
  }

  private readPersistedTargetId(): string | null {
    const id = this.elementShare?.persistedTargetId?.();
    if (typeof id !== 'string') {
      return null;
    }
    const trimmed = id.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private resolveWorkspacesOrigin(): string | null {
    if (!this.bearerFetch || !this.tokens) {
      return null;
    }
    const ingestUrl = captureRelay()?.ingestUrl;
    const pageHref = this.document.location?.href ?? '';
    return resolveTrustedWorkspacesOrigin(ingestUrl, pageHref, this.signInSettings);
  }

  private resolveProjectSlug(): string {
    const relay = captureRelay();
    const pageHref = this.document.location?.href ?? '';
    return resolveCurrentProjectSlug(relay?.ingestUrl, pageHref, relay?.resourceAttributes);
  }

  private clearSharePreviewState(): void {
    this.revokePreviewUrl();
    this.pendingShareScreenshot.set(null);
    this.shareTargets.set([]);
    this.selectedTargetId.set('');
    this.persistedTargetId.set(null);
    this.staleTargetNotice.set('');
    this.clearedInDialog = false;
    this.shareNote.set('');
    this.shareDialogError.set('');
  }
}

const FOCUSABLE_CONTROL_SELECTOR = 'input, textarea, select, label, [contenteditable]';

function isInsideTerminalDialog(target: EventTarget | null): boolean {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return element !== null && element.closest('.qits-terminal-dialog') !== null;
}

function isFocusableControlTarget(target: EventTarget | null, host: HTMLElement): boolean {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  if (!element) {
    return false;
  }
  const control = element.closest(FOCUSABLE_CONTROL_SELECTOR);
  return control !== null && host.contains(control);
}

function stopEvent(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function formatError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return fallback;
}

export default QitsCaptureButton;
