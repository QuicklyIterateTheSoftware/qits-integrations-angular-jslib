import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  signal,
  type OnInit,
} from '@angular/core';
import { QitsBearerFetch } from '../sign-in/bearer-fetch';
import { QitsAgentVoiceService } from './agent-voice.service';
import {
  filterVoiceLiveAgents,
  type QitsListedVoiceAgent,
  type QitsVoiceAgent,
} from './voice-agents';

/**
 * Lazy-loaded Agents Voice Live popover (qits-6144). Loaded via dynamic `import()` by
 * `<qits-capture-button>` on first click of the Agents icon, in parallel with
 * `QitsAgentVoiceService.ensureLoaded()`, so the popover UI and agent-list filtering never land in
 * the host app's initial bundle.
 */
@Component({
  selector: 'qits-agents-voice-popover',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-qits-pick-overlay': '',
  },
  template: `
    <div
      class="qits-agents-popover"
      data-qits-pick-overlay=""
      role="region"
      aria-label="Voice Live agents"
    >
      <div class="qits-agents-popover-header">
        <span class="qits-agents-popover-title">Agents</span>
        <div class="qits-agents-popover-actions">
          <button
            type="button"
            class="qits-agents-icon-action qits-agents-refresh"
            aria-label="Refresh agents"
            title="Refresh agents"
            [disabled]="agentsLoading()"
            (click)="loadVoiceAgents()"
          >
            &#x21bb;
          </button>
          <button
            type="button"
            class="qits-agents-icon-action qits-agents-close"
            aria-label="Close agents menu"
            title="Close"
            (click)="closeMenu()"
          >
            &times;
          </button>
        </div>
      </div>
      @if (voice.active()) {
        <div class="qits-agents-active" role="status">
          <div class="qits-agents-active-info">
            <span
              class="qits-agents-status-dot"
              [class.qits-agents-status-dot-live]="voice.live() && !voice.muted()"
              [class.qits-agents-status-dot-muted]="voice.muted()"
              aria-hidden="true"
            ></span>
            <div class="qits-agents-active-text">
              <span class="qits-agents-active-name">{{ voice.activeAgentLabel() }}</span>
              <span class="qits-agents-active-meta">
                {{ voiceStatusLabel() }}
                @if (voice.activeHarness(); as harness) {
                  &middot; {{ harness }}
                }
              </span>
            </div>
          </div>
          <div class="qits-agents-active-controls">
            <button
              type="button"
              class="qits-agents-control qits-agents-mute"
              [class.qits-agents-control-muted]="voice.muted()"
              [attr.aria-pressed]="voice.muted()"
              (click)="toggleVoiceMute()"
            >
              {{ voice.muted() ? 'Unmute' : 'Mute' }}
            </button>
            <button
              type="button"
              class="qits-agents-control qits-agents-stop"
              (click)="stopVoice()"
            >
              Stop
            </button>
          </div>
        </div>
      }
      @if (voice.error(); as voiceErr) {
        <div class="qits-agents-voice-error" role="alert">{{ voiceErr }}</div>
      }
      @if (voice.hint(); as voiceHint) {
        <div class="qits-agents-voice-hint" role="status">{{ voiceHint }}</div>
      }
      <div class="qits-agents-popover-body">
        @if (agentsLoading() && voiceAgents().length === 0) {
          <p class="qits-agents-status" role="status">Loading agents…</p>
        } @else if (agentsError(); as loadError) {
          <div class="qits-agents-error" role="alert">
            <span>{{ loadError }}</span>
            <button type="button" class="qits-agents-retry" (click)="loadVoiceAgents()">
              Retry
            </button>
          </div>
        } @else if (voiceAgents().length === 0) {
          <p class="qits-agents-empty" role="status">No running AGY or CLAUDE agents</p>
        } @else {
          <ul class="qits-agents-list">
            @for (agent of voiceAgents(); track agent.agentId) {
              <li>
                <button
                  type="button"
                  class="qits-agent-item"
                  [class.qits-agent-item-active]="voice.activeAgentId() === agent.agentId"
                  [attr.aria-current]="voice.activeAgentId() === agent.agentId ? 'true' : null"
                  (click)="startVoiceForAgent(agent)"
                >
                  <span class="qits-agent-item-main">
                    <span class="qits-agent-title">{{ agent.title }}</span>
                    @if (agent.detail) {
                      <span class="qits-agent-detail">{{ agent.detail }}</span>
                    }
                  </span>
                  <span class="qits-agent-action">
                    @if (voice.activeAgentId() === agent.agentId) {
                      {{ voiceStatusLabel() }}
                    } @else {
                      Voice
                    }
                  </span>
                </button>
              </li>
            }
          </ul>
        }
      </div>
    </div>
  `,
  styles: `
    :host {
      display: contents;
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
    .qits-agents-icon-action:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .qits-agents-active {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      background: #111827;
      border-bottom: 1px solid #374151;
    }
    .qits-agents-active-info {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .qits-agents-status-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
      background: #9ca3af;
    }
    .qits-agents-status-dot-live {
      background: #ef4444;
    }
    .qits-agents-status-dot-muted {
      background: #f59e0b;
    }
    .qits-agents-active-text {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .qits-agents-active-name {
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .qits-agents-active-meta {
      font-size: 11px;
      color: #9ca3af;
    }
    .qits-agents-active-controls {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .qits-agents-control {
      border: 1px solid #4b5563;
      border-radius: 6px;
      background: #1f2937;
      color: #f9fafb;
      padding: 4px 9px;
      font:
        12px/1.2 system-ui,
        sans-serif;
      font-weight: 500;
      cursor: pointer;
    }
    .qits-agents-control:hover {
      background: #374151;
    }
    .qits-agents-control-muted {
      border-color: #d97706;
      background: #78350f;
      color: #fef3c7;
    }
    .qits-agents-control-muted:hover {
      background: #92400e;
    }
    .qits-agents-stop {
      border-color: #dc2626;
      background: #991b1b;
      color: #fef2f2;
    }
    .qits-agents-stop:hover {
      background: #b91c1c;
    }
    .qits-agents-voice-error {
      padding: 8px 12px;
      background: #7f1d1d;
      color: #fef2f2;
      font-size: 12px;
      line-height: 1.35;
      border-bottom: 1px solid #991b1b;
    }
    .qits-agents-voice-hint {
      padding: 8px 12px;
      background: #111827;
      color: #fde68a;
      font-size: 12px;
      line-height: 1.35;
      border-bottom: 1px solid #374151;
    }
    .qits-agents-popover-body {
      overflow-y: auto;
      padding: 6px;
    }
    .qits-agents-status,
    .qits-agents-empty {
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
    .qits-agents-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .qits-agent-item {
      width: 100%;
      border: 1px solid transparent;
      border-radius: 7px;
      background: transparent;
      color: #f9fafb;
      padding: 8px 10px;
      text-align: left;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      box-sizing: border-box;
      font:
        13px/1.3 system-ui,
        sans-serif;
    }
    .qits-agent-item:hover {
      background: #374151;
    }
    .qits-agent-item-active {
      background: rgba(153, 27, 27, 0.25);
      border-color: rgba(239, 68, 68, 0.5);
    }
    .qits-agent-item-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .qits-agent-title {
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .qits-agent-detail {
      font-size: 11px;
      color: #9ca3af;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .qits-agent-action {
      font-size: 11px;
      font-weight: 600;
      color: #bfdbfe;
      flex-shrink: 0;
    }
    .qits-agent-item-active .qits-agent-action {
      color: #fca5a5;
    }
  `,
})
export class QitsAgentsVoicePopover implements OnInit {
  readonly workspacesOrigin = input.required<string>();
  readonly closePopover = input<() => void>();

  protected readonly voice = inject(QitsAgentVoiceService);
  private readonly bearerFetch = inject(QitsBearerFetch, { optional: true });
  private readonly destroyRef = inject(DestroyRef);

  protected readonly agentsLoading = signal(false);
  protected readonly agentsError = signal<string | null>(null);
  protected readonly voiceAgents = signal<readonly QitsVoiceAgent[]>([]);

  private agentsFetchSeq = 0;
  private destroyed = false;

  protected readonly voiceStatusLabel = computed(() => {
    switch (this.voice.state()) {
      case 'requesting-mic':
        return 'Starting mic…';
      case 'connecting':
        return 'Connecting…';
      case 'live':
        return this.voice.muted() ? 'Muted' : 'Live';
      default:
        return '';
    }
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
    });
  }

  ngOnInit(): void {
    void this.loadVoiceAgents();
  }

  protected closeMenu(): void {
    this.closePopover()?.();
  }

  protected async loadVoiceAgents(): Promise<void> {
    const origin = this.workspacesOrigin();
    if (!origin || !this.bearerFetch) {
      return;
    }
    const seq = ++this.agentsFetchSeq;
    this.agentsLoading.set(true);
    this.agentsError.set(null);
    try {
      const response = await this.bearerFetch.fetch(
        `${origin}/workspaces/api/agents?state=ACTIVE`,
        {
          credentials: 'omit',
          headers: { accept: 'application/json' },
        },
      );
      if (this.destroyed || seq !== this.agentsFetchSeq) {
        return;
      }
      if (!response.ok) {
        throw new Error(`Could not load agents (HTTP ${response.status}).`);
      }
      const body = (await response.json()) as { agents?: readonly QitsListedVoiceAgent[] } | null;
      if (this.destroyed || seq !== this.agentsFetchSeq) {
        return;
      }
      this.voiceAgents.set(filterVoiceLiveAgents(body?.agents));
    } catch (err) {
      if (this.destroyed || seq !== this.agentsFetchSeq) {
        return;
      }
      this.agentsError.set(formatError(err, 'Could not load active agents.'));
    } finally {
      if (!this.destroyed && seq === this.agentsFetchSeq) {
        this.agentsLoading.set(false);
      }
    }
  }

  protected startVoiceForAgent(agent: QitsVoiceAgent): void {
    const origin = this.workspacesOrigin();
    if (!origin) {
      return;
    }
    if (this.voice.active() && this.voice.activeAgentId() === agent.agentId) {
      return;
    }
    // Voice runtime is already loaded from click #1, so this unlocks AudioContext synchronously.
    void this.voice.start({
      workspacesOrigin: origin,
      agentId: agent.agentId,
      agentLabel: agent.title,
      harness: agent.harness,
      sessionOrigin: 'dock',
    });
  }

  protected toggleVoiceMute(): void {
    this.voice.toggleMute();
  }

  protected stopVoice(): void {
    this.voice.stop({ sendStopCommand: true });
  }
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
