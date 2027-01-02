import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  DOCUMENT,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
  type OnInit,
} from '@angular/core';
import { QitsBearerFetch } from '../sign-in/bearer-fetch';
import { QitsAgentVoiceService } from './agent-voice.service';
import { parseHarnessQuotas, type QitsHarnessQuota } from './harness-quotas';
import {
  isNodeAwayDetail,
  partitionDockAgents,
  type QitsDeliveryDeskStatus,
  type QitsDockAgentsPartition,
  type QitsListedVoiceAgent,
  type QitsRefinerStatus,
  type QitsVoiceAgent,
} from './voice-agents';
import { QITS_AGENTS_POLL_INTERVAL_MS } from './voice-tokens';

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const POLL_TIMEOUT_MS = 120_000;
const SUBMENU_HOVER_CLOSE_DELAY_MS = 180;
const DESKTOP_SUBMENU_MIN_WIDTH_PX = 640;

type AdhocCreatePhase = 'idle' | 'creating' | 'starting';

/**
 * Lazy-loaded Agents Voice Live popover (qits-6144, qits-6151, qits-6181, qits-6192, qits-6195, qits-6199).
 * Loaded via dynamic `import()` by `<qits-capture-button>` on first click of the Agents icon, in
 * parallel with `QitsAgentVoiceService.ensureLoaded()`, so the popover UI, harness quota header,
 * agent-list partitioning, and start/create flows never land in the host app's initial bundle.
 */
@Component({
  selector: 'qits-agents-voice-popover',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="qits-agents-popover"
      data-qits-pickable=""
      role="region"
      aria-label="Voice Live agents"
    >
      <div class="qits-agents-popover-header">
        <div class="qits-agents-popover-header-top">
          <span class="qits-agents-popover-title">Agents</span>
          <div class="qits-agents-popover-actions">
            <button
              type="button"
              class="qits-agents-icon-action qits-agents-refresh"
              aria-label="Refresh agents"
              title="Refresh agents"
              [disabled]="agentsLoading()"
              (click)="refreshPopover()"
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
        @if (harnessQuotas().length > 0) {
          <div class="qits-agents-quotas" aria-label="Harness quota left">
            @for (harness of harnessQuotas(); track harness.harness) {
              <div class="qits-agents-quota-harness" [attr.data-harness]="harness.harness">
                <div class="qits-agents-quota-harness-name">{{ harness.name }}</div>
                @if (harness.limits.length > 0) {
                  <ul
                    class="qits-agents-quota-limits"
                    [attr.aria-label]="harness.name + ' quota limits'"
                  >
                    @for (limit of harness.limits; track limit.key) {
                      <li
                        class="qits-agents-quota-limit"
                        [class.qits-agents-quota-limit-low]="limit.held || limit.leftPercent <= 10"
                        [attr.data-window]="limit.window"
                      >
                        <span class="qits-agents-quota-window">{{ limit.label }}</span>
                        <span class="qits-agents-quota-value">{{ limit.leftPercent }}% left</span>
                        @if (limit.resetAtText) {
                          <span class="qits-agents-quota-reset">
                            {{ limit.resetPassed ? 'reset' : 'resets' }} {{ limit.resetAtText }}
                          </span>
                        }
                      </li>
                    }
                  </ul>
                } @else {
                  <div class="qits-agents-quota-unknown">Not known</div>
                }
              </div>
            }
          </div>
        }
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
      @if (actionError(); as err) {
        <div class="qits-agents-action-error" role="alert">{{ err }}</div>
      }
      @if (voice.hint(); as voiceHint) {
        <div class="qits-agents-voice-hint" role="status">{{ voiceHint }}</div>
      }
      <div class="qits-agents-popover-body">
        @if (agentsLoading() && !agentsLoaded()) {
          <p class="qits-agents-status" role="status">Loading agents…</p>
        } @else if (agentsError(); as loadError) {
          <div class="qits-agents-error" role="alert">
            <span>{{ loadError }}</span>
            <button type="button" class="qits-agents-retry" (click)="loadVoiceAgents()">
              Retry
            </button>
          </div>
        } @else {
          <ul class="qits-agents-list qits-agents-primary-list">
            @for (adhoc of visibleAdhocAgents(); track adhoc.agentId) {
              <li>
                @if (adhoc.status === 'available' && adhoc.voiceAgent) {
                  <div
                    class="qits-agent-item qits-agent-item-adhoc"
                    [class.qits-agent-item-active]="isVoiceActiveFor(adhoc.agentId)"
                    [attr.data-agent-id]="adhoc.agentId"
                  >
                    <span class="qits-agent-item-leading">
                      <span
                        class="qits-status-bubble qits-status-bubble-green"
                        data-status="green"
                        aria-hidden="true"
                      ></span>
                      <span class="qits-agent-item-main">
                        <span class="qits-agent-title">{{ adhoc.title }}</span>
                        @if (adhoc.detail) {
                          <span class="qits-agent-detail">{{ adhoc.detail }}</span>
                        }
                      </span>
                    </span>
                    <span class="qits-agent-item-actions">
                      <button
                        type="button"
                        class="qits-agent-icon-btn qits-agent-terminal-btn"
                        [attr.aria-label]="'Open terminal for ' + adhoc.title"
                        title="Open terminal"
                        (click)="openTerminalForAgent(adhoc.agentId, adhoc.title)"
                      >
                        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                          <rect
                            x="3"
                            y="4"
                            width="18"
                            height="16"
                            rx="2.5"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                          />
                          <path
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            d="M7.5 9.5L10.5 12l-3 2.5M12.5 14.5h4"
                          />
                        </svg>
                      </button>
                      <button
                        type="button"
                        class="qits-agent-icon-btn qits-agent-mic-btn"
                        [class.qits-agent-mic-btn-live]="isVoiceLiveFor(adhoc.agentId)"
                        [class.qits-agent-mic-btn-muted]="isVoiceMutedFor(adhoc.agentId)"
                        [class.qits-agent-mic-btn-connecting]="isVoiceConnectingFor(adhoc.agentId)"
                        [attr.aria-pressed]="isVoiceActiveFor(adhoc.agentId)"
                        [attr.aria-label]="micButtonAriaLabel(adhoc.agentId, adhoc.title)"
                        [attr.title]="micButtonTitle(adhoc.agentId)"
                        (click)="startVoiceForAgent(adhoc.voiceAgent)"
                      >
                        @if (isVoiceMutedFor(adhoc.agentId)) {
                          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                            <path
                              fill="currentColor"
                              d="M15 11V6a3 3 0 0 0-5.12-2.12l5.12 5.12V11zm-3 3a3 3 0 0 1-3-3v-.59l3.59 3.59c-.19.01-.39 0-.59 0zm5-3a1 1 0 1 0-2 0c0 .44-.09.85-.26 1.23l1.48 1.48c.5-.79.78-1.72.78-2.71zM4.27 3L3 4.27l4 4V11a5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1c.64-.13 1.24-.38 1.77-.73l3.96 3.96L20 17.86 4.27 3z"
                            />
                          </svg>
                        } @else {
                          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                            <path
                              fill="currentColor"
                              d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3zm5-3a1 1 0 1 0-2 0 3 3 0 1 1-6 0 1 1 0 1 0-2 0 5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1A5 5 0 0 0 17 11z"
                            />
                          </svg>
                        }
                      </button>
                    </span>
                  </div>
                } @else if (adhoc.status === 'unsupported') {
                  <div
                    class="qits-agent-item qits-agent-item-adhoc qits-agent-item-unsupported"
                    [attr.data-agent-id]="adhoc.agentId"
                  >
                    <span class="qits-agent-item-leading">
                      <span
                        class="qits-status-bubble qits-status-bubble-yellow"
                        data-status="yellow"
                        aria-hidden="true"
                      ></span>
                      <span class="qits-agent-item-main">
                        <span class="qits-agent-title">{{ adhoc.title }}</span>
                        @if (adhoc.detail) {
                          <span class="qits-agent-detail">{{ adhoc.detail }}</span>
                        }
                      </span>
                    </span>
                    <span class="qits-agent-item-actions">
                      <button
                        type="button"
                        class="qits-agent-icon-btn qits-agent-terminal-btn"
                        [attr.aria-label]="'Open terminal for ' + adhoc.title"
                        title="Open terminal"
                        (click)="openTerminalForAgent(adhoc.agentId, adhoc.title)"
                      >
                        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                          <rect
                            x="3"
                            y="4"
                            width="18"
                            height="16"
                            rx="2.5"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                          />
                          <path
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            d="M7.5 9.5L10.5 12l-3 2.5M12.5 14.5h4"
                          />
                        </svg>
                      </button>
                      <span class="qits-agent-icon-spacer" aria-hidden="true"></span>
                    </span>
                  </div>
                } @else {
                  <div
                    class="qits-agent-item qits-agent-item-adhoc qits-agent-item-offline"
                    [attr.data-agent-id]="adhoc.agentId"
                  >
                    <span class="qits-agent-item-leading">
                      <span
                        class="qits-status-bubble qits-status-bubble-gray"
                        data-status="gray"
                        aria-hidden="true"
                      ></span>
                      <span class="qits-agent-item-main">
                        <span class="qits-agent-title">{{ adhoc.title }}</span>
                        @if (adhoc.detail) {
                          <span class="qits-agent-detail">{{ adhoc.detail }}</span>
                        }
                      </span>
                    </span>
                    <span class="qits-agent-action qits-agent-action-offline">Offline</span>
                  </div>
                }
              </li>
            }
            @if (!partition().hasAvailableAdhoc) {
              <li>
                <button
                  type="button"
                  class="qits-agent-item qits-agent-item-adhoc-create"
                  [disabled]="adhocCreatePhase() !== 'idle'"
                  [attr.aria-busy]="adhocCreatePhase() !== 'idle' ? 'true' : null"
                  [attr.aria-label]="adhocCreateAriaLabel()"
                  (click)="createAdhocAgent()"
                >
                  <span class="qits-agent-item-leading">
                    <span
                      class="qits-status-bubble"
                      [class.qits-status-bubble-red]="adhocCreatePhase() === 'idle'"
                      [class.qits-status-bubble-starting]="adhocCreatePhase() !== 'idle'"
                      [attr.data-status]="adhocCreatePhase() === 'idle' ? 'red' : 'starting'"
                      aria-hidden="true"
                    ></span>
                    <span class="qits-agent-item-main">
                      <span class="qits-agent-title">Ad Hoc agent</span>
                      <span class="qits-agent-detail">{{ adhocCreateDetail() }}</span>
                    </span>
                  </span>
                  <span
                    class="qits-agent-action"
                    [class.qits-agent-action-start]="adhocCreatePhase() === 'idle'"
                    [class.qits-agent-action-starting]="adhocCreatePhase() !== 'idle'"
                  >
                    {{ adhocCreateActionLabel() }}
                  </span>
                </button>
              </li>
            }
            @let deliveryDesk = partition().deliveryDesk;
            @let deliveryDeskStatus = deliveryDeskEffectiveStatus();
            <li>
              @if (deliveryDeskStatus === 'running' || deliveryDeskStatus === 'unsupported') {
                <div
                  class="qits-agent-item qits-agent-item-delivery-desk"
                  [class.qits-agent-item-unsupported]="deliveryDeskStatus === 'unsupported'"
                  [class.qits-agent-item-active]="
                    deliveryDeskStatus === 'running' &&
                    deliveryDesk.agentId !== null &&
                    isVoiceActiveFor(deliveryDesk.agentId)
                  "
                  [attr.data-agent-id]="deliveryDesk.agentId"
                >
                  <span class="qits-agent-item-leading">
                    <span
                      class="qits-status-bubble"
                      [class.qits-status-bubble-green]="deliveryDeskStatus === 'running'"
                      [class.qits-status-bubble-yellow]="deliveryDeskStatus === 'unsupported'"
                      [attr.data-status]="deliveryDeskStatus === 'running' ? 'green' : 'yellow'"
                      aria-hidden="true"
                    ></span>
                    <span class="qits-agent-item-main">
                      <span class="qits-agent-title">{{ deliveryDesk.title }}</span>
                      @if (deliveryDesk.detail) {
                        <span class="qits-agent-detail">{{ deliveryDesk.detail }}</span>
                      }
                    </span>
                  </span>
                  <span class="qits-agent-item-actions">
                    @if (deliveryDesk.agentId; as deskAgentId) {
                      <button
                        type="button"
                        class="qits-agent-icon-btn qits-agent-terminal-btn"
                        [attr.aria-label]="'Open terminal for ' + deliveryDesk.title"
                        title="Open terminal"
                        (click)="openTerminalForAgent(deskAgentId, deliveryDesk.title)"
                      >
                        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                          <rect
                            x="3"
                            y="4"
                            width="18"
                            height="16"
                            rx="2.5"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                          />
                          <path
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            d="M7.5 9.5L10.5 12l-3 2.5M12.5 14.5h4"
                          />
                        </svg>
                      </button>
                    }
                    @if (
                      deliveryDeskStatus === 'running' &&
                      deliveryDesk.agentId !== null &&
                      deliveryDesk.voiceAgent
                    ) {
                      <button
                        type="button"
                        class="qits-agent-icon-btn qits-agent-mic-btn"
                        [class.qits-agent-mic-btn-live]="isVoiceLiveFor(deliveryDesk.agentId)"
                        [class.qits-agent-mic-btn-muted]="isVoiceMutedFor(deliveryDesk.agentId)"
                        [class.qits-agent-mic-btn-connecting]="
                          isVoiceConnectingFor(deliveryDesk.agentId)
                        "
                        [attr.aria-pressed]="isVoiceActiveFor(deliveryDesk.agentId)"
                        [attr.aria-label]="
                          micButtonAriaLabel(deliveryDesk.agentId, deliveryDesk.title)
                        "
                        [attr.title]="micButtonTitle(deliveryDesk.agentId)"
                        (click)="startVoiceForAgent(deliveryDesk.voiceAgent)"
                      >
                        @if (isVoiceMutedFor(deliveryDesk.agentId)) {
                          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                            <path
                              fill="currentColor"
                              d="M15 11V6a3 3 0 0 0-5.12-2.12l5.12 5.12V11zm-3 3a3 3 0 0 1-3-3v-.59l3.59 3.59c-.19.01-.39 0-.59 0zm5-3a1 1 0 1 0-2 0c0 .44-.09.85-.26 1.23l1.48 1.48c.5-.79.78-1.72.78-2.71zM4.27 3L3 4.27l4 4V11a5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1c.64-.13 1.24-.38 1.77-.73l3.96 3.96L20 17.86 4.27 3z"
                            />
                          </svg>
                        } @else {
                          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                            <path
                              fill="currentColor"
                              d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3zm5-3a1 1 0 1 0-2 0 3 3 0 1 1-6 0 1 1 0 1 0-2 0 5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1A5 5 0 0 0 17 11z"
                            />
                          </svg>
                        }
                      </button>
                    } @else {
                      <span class="qits-agent-icon-spacer" aria-hidden="true"></span>
                    }
                  </span>
                </div>
              } @else {
                <button
                  type="button"
                  class="qits-agent-item qits-agent-item-delivery-desk"
                  [disabled]="deliveryDeskStatus === 'starting'"
                  [attr.aria-busy]="deliveryDeskStatus === 'starting' ? 'true' : null"
                  [attr.aria-label]="deliveryDeskAriaLabel()"
                  (click)="startDeliveryDesk()"
                >
                  <span class="qits-agent-item-leading">
                    <span
                      class="qits-status-bubble"
                      [class.qits-status-bubble-red]="deliveryDeskStatus === 'stopped'"
                      [class.qits-status-bubble-starting]="deliveryDeskStatus === 'starting'"
                      [attr.data-status]="deliveryDeskStatus === 'starting' ? 'starting' : 'red'"
                      aria-hidden="true"
                    ></span>
                    <span class="qits-agent-item-main">
                      <span class="qits-agent-title">{{ deliveryDesk.title }}</span>
                      @if (deliveryDesk.detail) {
                        <span class="qits-agent-detail">{{ deliveryDesk.detail }}</span>
                      }
                    </span>
                  </span>
                  <span
                    class="qits-agent-action"
                    [class.qits-agent-action-start]="deliveryDeskStatus === 'stopped'"
                    [class.qits-agent-action-starting]="deliveryDeskStatus === 'starting'"
                  >
                    {{ deliveryDeskActionLabel() }}
                  </span>
                </button>
              }
            </li>
            @let refiner = partition().refiner;
            @let refinerStatus = refinerEffectiveStatus();
            <li>
              @if (refinerStatus === 'running' || refinerStatus === 'unsupported') {
                <div
                  class="qits-agent-item qits-agent-item-refiner"
                  [class.qits-agent-item-unsupported]="refinerStatus === 'unsupported'"
                  [class.qits-agent-item-active]="
                    refinerStatus === 'running' &&
                    refiner.agentId !== null &&
                    isVoiceActiveFor(refiner.agentId)
                  "
                  [attr.data-agent-id]="refiner.agentId"
                >
                  <span class="qits-agent-item-leading">
                    <span
                      class="qits-status-bubble"
                      [class.qits-status-bubble-green]="refinerStatus === 'running'"
                      [class.qits-status-bubble-yellow]="refinerStatus === 'unsupported'"
                      [attr.data-status]="refinerStatus === 'running' ? 'green' : 'yellow'"
                      aria-hidden="true"
                    ></span>
                    <span class="qits-agent-item-main">
                      <span class="qits-agent-title">{{ refiner.title }}</span>
                      @if (refiner.detail) {
                        <span class="qits-agent-detail">{{ refiner.detail }}</span>
                      }
                    </span>
                  </span>
                  <span class="qits-agent-item-actions">
                    @if (refiner.agentId; as refinerAgentId) {
                      <button
                        type="button"
                        class="qits-agent-icon-btn qits-agent-terminal-btn"
                        [attr.aria-label]="'Open terminal for ' + refiner.title"
                        title="Open terminal"
                        (click)="openTerminalForAgent(refinerAgentId, refiner.title)"
                      >
                        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                          <rect
                            x="3"
                            y="4"
                            width="18"
                            height="16"
                            rx="2.5"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                          />
                          <path
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            d="M7.5 9.5L10.5 12l-3 2.5M12.5 14.5h4"
                          />
                        </svg>
                      </button>
                    }
                    @if (
                      refinerStatus === 'running' && refiner.agentId !== null && refiner.voiceAgent
                    ) {
                      <button
                        type="button"
                        class="qits-agent-icon-btn qits-agent-mic-btn"
                        [class.qits-agent-mic-btn-live]="isVoiceLiveFor(refiner.agentId)"
                        [class.qits-agent-mic-btn-muted]="isVoiceMutedFor(refiner.agentId)"
                        [class.qits-agent-mic-btn-connecting]="
                          isVoiceConnectingFor(refiner.agentId)
                        "
                        [attr.aria-pressed]="isVoiceActiveFor(refiner.agentId)"
                        [attr.aria-label]="micButtonAriaLabel(refiner.agentId, refiner.title)"
                        [attr.title]="micButtonTitle(refiner.agentId)"
                        (click)="startVoiceForAgent(refiner.voiceAgent)"
                      >
                        @if (isVoiceMutedFor(refiner.agentId)) {
                          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                            <path
                              fill="currentColor"
                              d="M15 11V6a3 3 0 0 0-5.12-2.12l5.12 5.12V11zm-3 3a3 3 0 0 1-3-3v-.59l3.59 3.59c-.19.01-.39 0-.59 0zm5-3a1 1 0 1 0-2 0c0 .44-.09.85-.26 1.23l1.48 1.48c.5-.79.78-1.72.78-2.71zM4.27 3L3 4.27l4 4V11a5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1c.64-.13 1.24-.38 1.77-.73l3.96 3.96L20 17.86 4.27 3z"
                            />
                          </svg>
                        } @else {
                          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                            <path
                              fill="currentColor"
                              d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3zm5-3a1 1 0 1 0-2 0 3 3 0 1 1-6 0 1 1 0 1 0-2 0 5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1A5 5 0 0 0 17 11z"
                            />
                          </svg>
                        }
                      </button>
                    } @else {
                      <span class="qits-agent-icon-spacer" aria-hidden="true"></span>
                    }
                  </span>
                </div>
              } @else {
                <button
                  type="button"
                  class="qits-agent-item qits-agent-item-refiner"
                  [disabled]="refinerStatus === 'starting'"
                  [attr.aria-busy]="refinerStatus === 'starting' ? 'true' : null"
                  [attr.aria-label]="refinerAriaLabel()"
                  (click)="startRefiner()"
                >
                  <span class="qits-agent-item-leading">
                    <span
                      class="qits-status-bubble"
                      [class.qits-status-bubble-red]="refinerStatus === 'stopped'"
                      [class.qits-status-bubble-starting]="refinerStatus === 'starting'"
                      [attr.data-status]="refinerStatus === 'starting' ? 'starting' : 'red'"
                      aria-hidden="true"
                    ></span>
                    <span class="qits-agent-item-main">
                      <span class="qits-agent-title">{{ refiner.title }}</span>
                      @if (refiner.detail) {
                        <span class="qits-agent-detail">{{ refiner.detail }}</span>
                      }
                    </span>
                  </span>
                  <span
                    class="qits-agent-action"
                    [class.qits-agent-action-start]="refinerStatus === 'stopped'"
                    [class.qits-agent-action-starting]="refinerStatus === 'starting'"
                  >
                    {{ refinerActionLabel() }}
                  </span>
                </button>
              }
            </li>
          </ul>
        }
      </div>
      @if (agentsLoaded() && !agentsError()) {
        <div class="qits-agents-divider" role="separator"></div>
        <div
          class="qits-all-agents-group"
          (touchstart)="onSubmenuTouchStart()"
          (mouseenter)="onSubmenuMouseEnter()"
          (mouseleave)="onSubmenuMouseLeave()"
        >
          <button
            #allAgentsTrigger
            type="button"
            class="qits-all-agents-trigger"
            [class.qits-all-agents-trigger-open]="allAgentsOpen()"
            aria-haspopup="true"
            [attr.aria-expanded]="allAgentsOpen()"
            aria-controls="qits-all-agents-submenu"
            (click)="toggleAllAgentsSubmenu()"
            (keydown)="onAllAgentsTriggerKeydown($event)"
          >
            <span class="qits-all-agents-label">All agents</span>
            <span class="qits-all-agents-meta">
              <span class="qits-all-agents-count">{{ partition().allRunningAgents.length }}</span>
              <span class="qits-all-agents-chevron" aria-hidden="true">&#x203a;</span>
            </span>
          </button>
          @if (allAgentsOpen()) {
            <div
              #allAgentsSubmenu
              id="qits-all-agents-submenu"
              class="qits-all-agents-submenu"
              role="region"
              aria-label="All active agents"
              (keydown)="onAllAgentsSubmenuKeydown($event)"
            >
              @if (partition().allRunningAgents.length === 0) {
                <p class="qits-agents-empty" role="status">No active running agents</p>
              } @else {
                <ul class="qits-agents-list qits-all-agents-list">
                  @for (agent of partition().allRunningAgents; track agent.agentId) {
                    <li>
                      <div
                        class="qits-agent-item qits-all-agent-item"
                        [class.qits-agent-item-unsupported]="!agent.voiceSupported"
                        [class.qits-agent-item-active]="
                          agent.voiceSupported && isVoiceActiveFor(agent.agentId)
                        "
                        [attr.data-agent-id]="agent.agentId"
                      >
                        <span class="qits-agent-item-leading">
                          <span
                            class="qits-status-bubble"
                            [class.qits-status-bubble-green]="agent.voiceSupported"
                            [class.qits-status-bubble-yellow]="!agent.voiceSupported"
                            [attr.data-status]="agent.voiceSupported ? 'green' : 'yellow'"
                            aria-hidden="true"
                          ></span>
                          <span class="qits-agent-item-main">
                            <span class="qits-agent-title">{{ agent.title }}</span>
                            @if (agent.detail) {
                              <span class="qits-agent-detail">{{ agent.detail }}</span>
                            }
                          </span>
                        </span>
                        <span class="qits-agent-item-actions">
                          <button
                            type="button"
                            class="qits-agent-icon-btn qits-agent-terminal-btn"
                            [attr.aria-label]="'Open terminal for ' + agent.title"
                            title="Open terminal"
                            (click)="openTerminalForAgent(agent.agentId, agent.title)"
                          >
                            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                              <rect
                                x="3"
                                y="4"
                                width="18"
                                height="16"
                                rx="2.5"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="1.8"
                              />
                              <path
                                fill="none"
                                stroke="currentColor"
                                stroke-width="1.8"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                d="M7.5 9.5L10.5 12l-3 2.5M12.5 14.5h4"
                              />
                            </svg>
                          </button>
                          @if (agent.voiceSupported && agent.voiceAgent) {
                            <button
                              type="button"
                              class="qits-agent-icon-btn qits-agent-mic-btn"
                              [class.qits-agent-mic-btn-live]="isVoiceLiveFor(agent.agentId)"
                              [class.qits-agent-mic-btn-muted]="isVoiceMutedFor(agent.agentId)"
                              [class.qits-agent-mic-btn-connecting]="
                                isVoiceConnectingFor(agent.agentId)
                              "
                              [attr.aria-pressed]="isVoiceActiveFor(agent.agentId)"
                              [attr.aria-label]="micButtonAriaLabel(agent.agentId, agent.title)"
                              [attr.title]="micButtonTitle(agent.agentId)"
                              (click)="startVoiceForAgent(agent.voiceAgent)"
                            >
                              @if (isVoiceMutedFor(agent.agentId)) {
                                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                  <path
                                    fill="currentColor"
                                    d="M15 11V6a3 3 0 0 0-5.12-2.12l5.12 5.12V11zm-3 3a3 3 0 0 1-3-3v-.59l3.59 3.59c-.19.01-.39 0-.59 0zm5-3a1 1 0 1 0-2 0c0 .44-.09.85-.26 1.23l1.48 1.48c.5-.79.78-1.72.78-2.71zM4.27 3L3 4.27l4 4V11a5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1c.64-.13 1.24-.38 1.77-.73l3.96 3.96L20 17.86 4.27 3z"
                                  />
                                </svg>
                              } @else {
                                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                  <path
                                    fill="currentColor"
                                    d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3zm5-3a1 1 0 1 0-2 0 3 3 0 1 1-6 0 1 1 0 1 0-2 0 5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1A5 5 0 0 0 17 11z"
                                  />
                                </svg>
                              }
                            </button>
                          } @else {
                            <span class="qits-agent-icon-spacer" aria-hidden="true"></span>
                          }
                        </span>
                      </div>
                    </li>
                  }
                </ul>
              }
            </div>
          }
        </div>
      }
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
      max-height: min(440px, calc(100vh - 140px));
      background: #1f2937;
      color: #f9fafb;
      border: 1px solid #374151;
      border-radius: 10px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      display: flex;
      flex-direction: column;
      overflow: visible;
      box-sizing: border-box;
    }
    .qits-agents-popover-header {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 10px 12px;
      border-bottom: 1px solid #374151;
      border-radius: 10px 10px 0 0;
      box-sizing: border-box;
      min-width: 0;
      flex-shrink: 0;
    }
    .qits-agents-popover-header-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
    }
    .qits-agents-popover-title {
      font-size: 14px;
      font-weight: 600;
    }
    .qits-agents-quotas {
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
    }
    .qits-agents-quota-harness {
      background: rgba(17, 24, 39, 0.72);
      border: 1px solid #374151;
      border-radius: 7px;
      padding: 5px 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      box-sizing: border-box;
    }
    .qits-agents-quota-harness-name {
      font-size: 11px;
      font-weight: 600;
      color: #e5e7eb;
      line-height: 1.3;
      overflow-wrap: anywhere;
    }
    .qits-agents-quota-limits {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .qits-agents-quota-limit {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      column-gap: 6px;
      row-gap: 1px;
      font-size: 11px;
      line-height: 1.35;
      font-variant-numeric: tabular-nums;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .qits-agents-quota-window {
      color: #9ca3af;
      font-weight: 500;
      min-width: 38px;
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    .qits-agents-quota-value {
      color: #f9fafb;
      font-weight: 600;
      flex-shrink: 0;
    }
    .qits-agents-quota-reset {
      color: #9ca3af;
      font-size: 10.5px;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .qits-agents-quota-limit-low .qits-agents-quota-value {
      color: #fde68a;
    }
    .qits-agents-quota-limit-low .qits-agents-quota-window,
    .qits-agents-quota-limit-low .qits-agents-quota-reset {
      color: #fcd34d;
    }
    .qits-agents-quota-unknown {
      font-size: 11px;
      line-height: 1.35;
      color: #9ca3af;
      font-style: italic;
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
    .qits-agents-voice-error,
    .qits-agents-action-error {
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
      min-height: 0;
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
      padding: 6px 8px 6px 10px;
      text-align: left;
      cursor: default;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      box-sizing: border-box;
      font:
        13px/1.3 system-ui,
        sans-serif;
    }
    button.qits-agent-item {
      padding: 8px 10px;
      cursor: pointer;
    }
    button.qits-agent-item:hover:not(:disabled) {
      background: #374151;
    }
    div.qits-agent-item:not(.qits-agent-item-offline):hover {
      background: rgba(55, 65, 81, 0.55);
    }
    .qits-agent-item:focus-visible,
    .qits-agent-icon-btn:focus-visible,
    .qits-all-agents-trigger:focus-visible {
      outline: 2px solid #60a5fa;
      outline-offset: -2px;
    }
    button.qits-agent-item:disabled {
      cursor: default;
    }
    .qits-agent-item-unsupported .qits-agent-item-leading {
      opacity: 0.88;
    }
    .qits-agent-item-offline {
      opacity: 0.7;
    }
    .qits-agent-item-active {
      background: rgba(153, 27, 27, 0.25);
      border-color: rgba(239, 68, 68, 0.5);
    }
    .qits-agent-item-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .qits-agent-icon-btn {
      width: 28px;
      height: 28px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: #d1d5db;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .qits-agent-icon-btn:hover {
      background: #374151;
      color: #f9fafb;
    }
    .qits-agent-icon-spacer {
      display: inline-block;
      width: 28px;
      height: 28px;
      flex-shrink: 0;
    }
    .qits-agent-mic-btn-live {
      background: rgba(185, 28, 28, 0.35);
      border-color: rgba(239, 68, 68, 0.65);
      color: #fca5a5;
    }
    .qits-agent-mic-btn-live:hover {
      background: rgba(185, 28, 28, 0.5);
      color: #fef2f2;
    }
    .qits-agent-mic-btn-muted {
      background: rgba(146, 64, 14, 0.45);
      border-color: rgba(245, 158, 11, 0.7);
      color: #fde68a;
    }
    .qits-agent-mic-btn-muted:hover {
      background: rgba(180, 83, 9, 0.6);
      color: #fef3c7;
    }
    .qits-agent-mic-btn-connecting {
      background: rgba(37, 99, 235, 0.3);
      border-color: rgba(96, 165, 250, 0.65);
      color: #bfdbfe;
    }
    .qits-agent-mic-btn-connecting:hover {
      background: rgba(37, 99, 235, 0.45);
      color: #eff6ff;
    }
    .qits-agent-item-leading {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
      flex: 1 1 auto;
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
    .qits-agent-action-unsupported {
      color: #fde047;
    }
    .qits-agent-action-offline {
      color: #9ca3af;
    }
    .qits-agent-action-start {
      color: #fca5a5;
    }
    .qits-agent-action-starting {
      color: #fde68a;
    }
    .qits-agent-item-active .qits-agent-action {
      color: #fca5a5;
    }
    .qits-status-bubble {
      position: relative;
      width: 11px;
      height: 11px;
      border-radius: 50%;
      flex-shrink: 0;
      box-sizing: border-box;
      border: 1px solid rgba(255, 255, 255, 0.38);
      backdrop-filter: blur(4px);
      display: inline-block;
    }
    .qits-status-bubble::after {
      content: '';
      position: absolute;
      top: 1.5px;
      left: 2px;
      width: 4px;
      height: 3px;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.72);
      transform: rotate(-20deg);
      pointer-events: none;
    }
    .qits-status-bubble-green {
      background: radial-gradient(
        circle at 35% 30%,
        rgba(134, 239, 172, 0.96),
        rgba(34, 197, 94, 0.85) 55%,
        rgba(21, 128, 61, 0.92)
      );
      border-color: rgba(187, 247, 208, 0.65);
      box-shadow:
        0 0 8px rgba(34, 197, 94, 0.65),
        inset 0 -2px 3px rgba(5, 46, 22, 0.45);
    }
    .qits-status-bubble-yellow {
      background: radial-gradient(
        circle at 35% 30%,
        rgba(254, 249, 195, 0.96),
        rgba(234, 179, 8, 0.88) 55%,
        rgba(161, 98, 7, 0.92)
      );
      border-color: rgba(254, 240, 138, 0.72);
      box-shadow:
        0 0 8px rgba(234, 179, 8, 0.6),
        inset 0 -2px 3px rgba(66, 32, 6, 0.45);
    }
    .qits-status-bubble-red {
      background: radial-gradient(
        circle at 35% 30%,
        rgba(252, 165, 165, 0.96),
        rgba(239, 68, 68, 0.85) 55%,
        rgba(185, 28, 28, 0.92)
      );
      border-color: rgba(254, 202, 202, 0.65);
      box-shadow:
        0 0 8px rgba(239, 68, 68, 0.65),
        inset 0 -2px 3px rgba(69, 10, 10, 0.45);
    }
    .qits-status-bubble-gray {
      background: radial-gradient(
        circle at 35% 30%,
        rgba(209, 213, 219, 0.85),
        rgba(107, 114, 128, 0.78) 55%,
        rgba(55, 65, 81, 0.9)
      );
      border-color: rgba(229, 231, 235, 0.45);
      box-shadow:
        0 0 5px rgba(156, 163, 175, 0.35),
        inset 0 -2px 3px rgba(17, 24, 39, 0.5);
    }
    .qits-status-bubble-starting {
      background: radial-gradient(
        circle at 35% 30%,
        rgba(253, 230, 138, 0.96),
        rgba(245, 158, 11, 0.85) 55%,
        rgba(180, 83, 9, 0.92)
      );
      border-color: rgba(254, 243, 199, 0.65);
      box-shadow:
        0 0 8px rgba(245, 158, 11, 0.65),
        inset 0 -2px 3px rgba(69, 26, 3, 0.45);
      animation: qits-status-bubble-pulse 1.2s ease-in-out infinite;
    }
    @keyframes qits-status-bubble-pulse {
      0%,
      100% {
        transform: scale(1);
        opacity: 1;
      }
      50% {
        transform: scale(1.16);
        opacity: 0.72;
      }
    }
    .qits-agents-divider {
      height: 1px;
      background: #374151;
      margin: 0;
    }
    .qits-all-agents-group {
      position: relative;
      padding: 6px;
      border-radius: 0 0 10px 10px;
    }
    .qits-all-agents-trigger {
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
      font-weight: 500;
    }
    .qits-all-agents-trigger:hover,
    .qits-all-agents-trigger-open {
      background: #374151;
    }
    .qits-all-agents-meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .qits-all-agents-count {
      font-size: 11px;
      font-weight: 600;
      color: #d1d5db;
      background: #111827;
      border: 1px solid #4b5563;
      border-radius: 999px;
      padding: 1px 7px;
      line-height: 1.3;
    }
    .qits-all-agents-chevron {
      font-size: 16px;
      line-height: 1;
      color: #9ca3af;
    }
    .qits-all-agents-submenu {
      margin-top: 6px;
      padding: 6px;
      background: #111827;
      border: 1px solid #374151;
      border-radius: 8px;
      max-height: 200px;
      overflow-y: auto;
      box-sizing: border-box;
    }
    @media (min-width: 640px) {
      .qits-all-agents-submenu {
        position: absolute;
        left: calc(100% + 6px);
        bottom: 0;
        margin-top: 0;
        width: min(300px, calc(100vw - 360px));
        max-height: min(380px, calc(100vh - 140px));
        background: #1f2937;
        border: 1px solid #374151;
        border-radius: 10px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      }
      .qits-all-agents-submenu::before {
        content: '';
        position: absolute;
        top: 0;
        bottom: 0;
        left: -10px;
        width: 10px;
      }
    }
  `,
})
export class QitsAgentsVoicePopover implements OnInit {
  readonly workspacesOrigin = input.required<string>();
  readonly projectsOrigin = input<string | null>(null);
  readonly projectSlug = input<string>('qits');
  readonly closePopover = input<() => void>();
  readonly openAgentTerminal = input<((agentId: string, title: string) => void) | undefined>();
  readonly registerEscapeHandler = input<((handler: (() => boolean) | null) => void) | undefined>();
  readonly isCapturing = input<(() => boolean) | undefined>();

  protected readonly voice = inject(QitsAgentVoiceService);
  private readonly bearerFetch = inject(QitsBearerFetch, { optional: true });
  private readonly document = inject(DOCUMENT);
  private readonly pollIntervalMs =
    inject(QITS_AGENTS_POLL_INTERVAL_MS, { optional: true }) ?? DEFAULT_POLL_INTERVAL_MS;
  private readonly destroyRef = inject(DestroyRef);

  private readonly allAgentsTrigger = viewChild<ElementRef<HTMLButtonElement>>('allAgentsTrigger');
  private readonly allAgentsSubmenu = viewChild<ElementRef<HTMLElement>>('allAgentsSubmenu');

  protected readonly agentsLoading = signal(false);
  protected readonly agentsLoaded = signal(false);
  protected readonly agentsError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly harnessQuotas = signal<readonly QitsHarnessQuota[]>([]);
  protected readonly rawAgents = signal<readonly QitsListedVoiceAgent[]>([]);
  protected readonly adhocCreatePhase = signal<AdhocCreatePhase>('idle');
  protected readonly deliveryDeskStarting = signal(false);
  protected readonly refinerStarting = signal(false);
  protected readonly allAgentsOpen = signal(false);

  private readonly pendingAdhocAgentId = signal<string | null>(null);
  private readonly createdAdhocNode = signal<string | null>(null);

  protected readonly partition = computed<QitsDockAgentsPartition>(() =>
    partitionDockAgents(this.rawAgents()),
  );

  protected readonly pendingAdhocNodeName = computed<string | null>(() => {
    if (this.adhocCreatePhase() !== 'starting') {
      return null;
    }
    const pendingId = this.pendingAdhocAgentId();
    if (pendingId) {
      const matched = this.rawAgents().find((agent) => agent?.agentId?.trim() === pendingId);
      const polledNode = readListedAgentNodeName(matched);
      if (polledNode) {
        return polledNode;
      }
    }
    return this.createdAdhocNode();
  });

  protected readonly visibleAdhocAgents = computed(() => {
    const pendingId = this.pendingAdhocAgentId();
    const startingNew = this.adhocCreatePhase() === 'starting' && pendingId !== null;
    return this.partition().adhocAgents.filter(
      (agent) => !(startingNew && agent.agentId === pendingId && agent.status === 'offline'),
    );
  });

  protected readonly deliveryDeskEffectiveStatus = computed<QitsDeliveryDeskStatus>(() => {
    const current = this.partition().deliveryDesk.status;
    if (current === 'running' || current === 'unsupported') {
      return current;
    }
    if (this.deliveryDeskStarting() || current === 'starting') {
      return 'starting';
    }
    return 'stopped';
  });

  protected readonly refinerEffectiveStatus = computed<QitsRefinerStatus>(() => {
    const current = this.partition().refiner.status;
    if (current === 'running' || current === 'unsupported') {
      return current;
    }
    if (this.refinerStarting() || current === 'starting') {
      return 'starting';
    }
    return 'stopped';
  });

  protected readonly adhocCreateActionLabel = computed(() => {
    switch (this.adhocCreatePhase()) {
      case 'creating':
        return 'Creating…';
      case 'starting':
        return 'Starting…';
      default:
        return 'Start';
    }
  });

  protected readonly adhocCreateDetail = computed(() => {
    switch (this.adhocCreatePhase()) {
      case 'creating':
        return 'Creating workspace…';
      case 'starting': {
        const node = this.pendingAdhocNodeName();
        return node ? `Starting on ${node}…` : 'Starting on cluster node…';
      }
      default:
        return 'No available Ad Hoc agent';
    }
  });

  protected readonly adhocCreateAriaLabel = computed(() => {
    switch (this.adhocCreatePhase()) {
      case 'creating':
        return 'Ad Hoc agent — creating';
      case 'starting': {
        const node = this.pendingAdhocNodeName();
        return node ? `Ad Hoc agent — starting on ${node}` : 'Ad Hoc agent — starting';
      }
      default:
        return 'Start new Ad Hoc agent';
    }
  });

  protected readonly deliveryDeskActionLabel = computed(() =>
    this.deliveryDeskEffectiveStatus() === 'starting' ? 'Starting…' : 'Start',
  );

  protected readonly deliveryDeskAriaLabel = computed(() =>
    this.deliveryDeskEffectiveStatus() === 'starting'
      ? 'Delivery Desk — starting'
      : 'Start Delivery Desk',
  );

  protected readonly refinerActionLabel = computed(() =>
    this.refinerEffectiveStatus() === 'starting' ? 'Starting…' : 'Start',
  );

  protected readonly refinerAriaLabel = computed(() =>
    this.refinerEffectiveStatus() === 'starting' ? 'Refiner — starting' : 'Start Refiner',
  );

  protected readonly voiceStatusLabel = computed(() => {
    switch (this.voice.state()) {
      case 'requesting-mic':
        return 'Starting mic…';
      case 'connecting':
        return 'Connecting…';
      case 'reconnecting':
        return 'Reconnecting…';
      case 'live':
        return this.voice.muted() ? 'Muted' : 'Live';
      default:
        return '';
    }
  });

  private agentsFetchSeq = 0;
  private quotasFetchSeq = 0;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private submenuCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private submenuOpenedByClick = false;
  private lastTouchTimestamp = 0;
  private adhocStartRequestedAt = 0;
  private deliveryDeskStartRequestedAt = 0;
  private deliveryDeskSawStarting = false;
  private refinerStartRequestedAt = 0;
  private refinerSawStarting = false;
  private destroyed = false;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.clearPollTimer();
      this.clearSubmenuCloseTimer();
      this.registerEscapeHandler()?.(null);
    });
  }

  ngOnInit(): void {
    this.registerEscapeHandler()?.(() => this.handleEscape());
    void this.loadVoiceAgents();
    void this.loadHarnessQuotas();
  }

  protected refreshPopover(): void {
    void this.loadVoiceAgents();
    void this.loadHarnessQuotas();
  }

  protected async loadHarnessQuotas(): Promise<void> {
    const origin = this.projectsOrigin();
    if (!origin || !this.bearerFetch) {
      return;
    }
    const seq = ++this.quotasFetchSeq;
    try {
      const response = await this.bearerFetch.fetch(`${origin}/projects/api/work/queue`, {
        credentials: 'omit',
        headers: { accept: 'application/json' },
      });
      if (this.destroyed || seq !== this.quotasFetchSeq || !response.ok) {
        return;
      }
      const body: unknown = await response.json();
      if (this.destroyed || seq !== this.quotasFetchSeq) {
        return;
      }
      this.harnessQuotas.set(parseHarnessQuotas(body));
    } catch {
      // Work queue quota is informational; fail silently so the popover stays functional.
    }
  }

  protected closeMenu(): void {
    this.closePopover()?.();
  }

  protected async loadVoiceAgents(options?: { background?: boolean }): Promise<void> {
    const origin = this.workspacesOrigin();
    if (!origin || !this.bearerFetch) {
      return;
    }
    const background = options?.background === true;
    const seq = ++this.agentsFetchSeq;
    if (!background) {
      this.agentsLoading.set(true);
      this.agentsError.set(null);
    }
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
      const agents = Array.isArray(body?.agents) ? body.agents : [];
      this.rawAgents.set(agents);
      this.agentsLoaded.set(true);
      this.agentsError.set(null);
      this.reconcilePendingStarts(agents, this.partition());
    } catch (err) {
      if (this.destroyed || seq !== this.agentsFetchSeq) {
        return;
      }
      if (!background || !this.agentsLoaded()) {
        this.agentsError.set(formatError(err, 'Could not load active agents.'));
      }
    } finally {
      if (!this.destroyed && seq === this.agentsFetchSeq && !background) {
        this.agentsLoading.set(false);
      }
      if (!this.destroyed) {
        this.syncPollingSchedule();
      }
    }
  }

  protected async createAdhocAgent(): Promise<void> {
    if (this.adhocCreatePhase() !== 'idle') {
      return;
    }
    const origin = this.workspacesOrigin();
    if (!origin || !this.bearerFetch) {
      this.actionError.set('Cannot create Ad Hoc agent right now.');
      return;
    }

    this.actionError.set(null);
    this.adhocCreatePhase.set('creating');
    this.pendingAdhocAgentId.set(null);
    this.createdAdhocNode.set(null);
    const projectId = this.projectSlug().trim() || 'qits';

    try {
      const response = await this.bearerFetch.fetch(`${origin}/workspaces/api/adhoc/agents`, {
        method: 'POST',
        credentials: 'omit',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          projectId,
          home: 'nodes',
          admin: false,
        }),
      });
      if (this.destroyed) {
        return;
      }
      if (!response.ok) {
        const message = await readResponseError(response, 'Could not create Ad Hoc agent');
        if (this.destroyed) {
          return;
        }
        this.clearPendingAdhocStart();
        this.actionError.set(message);
        return;
      }
      const created = await readCreatedAdhocAgent(response);
      if (this.destroyed) {
        return;
      }
      this.pendingAdhocAgentId.set(created.agentId);
      this.createdAdhocNode.set(created.nodeName);
      this.adhocStartRequestedAt = Date.now();
      this.adhocCreatePhase.set('starting');
      void this.loadVoiceAgents({ background: true });
    } catch (err) {
      if (this.destroyed) {
        return;
      }
      this.clearPendingAdhocStart();
      this.actionError.set(formatError(err, 'Could not create Ad Hoc agent.'));
    }
  }

  protected async startDeliveryDesk(): Promise<void> {
    if (this.deliveryDeskStarting() || this.deliveryDeskEffectiveStatus() !== 'stopped') {
      return;
    }
    const projectsOrigin = this.projectsOrigin();
    if (!projectsOrigin || !this.bearerFetch) {
      this.actionError.set('Cannot start Delivery Desk: projects origin is unavailable.');
      return;
    }

    this.actionError.set(null);
    this.deliveryDeskStarting.set(true);
    this.deliveryDeskSawStarting = false;
    this.deliveryDeskStartRequestedAt = Date.now();

    try {
      const response = await this.bearerFetch.fetch(
        `${projectsOrigin}/projects/api/projects/qits/agents/desk/start`,
        {
          method: 'POST',
          credentials: 'omit',
          headers: { accept: 'application/json' },
        },
      );
      if (this.destroyed) {
        return;
      }
      if (!response.ok) {
        const message = await readResponseError(response, 'Could not start Delivery Desk');
        if (this.destroyed) {
          return;
        }
        this.deliveryDeskStarting.set(false);
        this.actionError.set(message);
        return;
      }
      void this.loadVoiceAgents({ background: true });
    } catch (err) {
      if (this.destroyed) {
        return;
      }
      this.deliveryDeskStarting.set(false);
      this.actionError.set(formatError(err, 'Could not start Delivery Desk.'));
    }
  }

  protected async startRefiner(): Promise<void> {
    if (this.refinerStarting() || this.refinerEffectiveStatus() !== 'stopped') {
      return;
    }
    const projectsOrigin = this.projectsOrigin();
    if (!projectsOrigin || !this.bearerFetch) {
      this.actionError.set('Cannot start Refiner: projects origin is unavailable.');
      return;
    }

    this.actionError.set(null);
    this.refinerStarting.set(true);
    this.refinerSawStarting = false;
    this.refinerStartRequestedAt = Date.now();

    try {
      const response = await this.bearerFetch.fetch(
        `${projectsOrigin}/projects/api/projects/qits/agents/refiner/start`,
        {
          method: 'POST',
          credentials: 'omit',
          headers: { accept: 'application/json' },
        },
      );
      if (this.destroyed) {
        return;
      }
      if (!response.ok) {
        const message = await readResponseError(response, 'Could not start Refiner');
        if (this.destroyed) {
          return;
        }
        this.refinerStarting.set(false);
        this.actionError.set(message);
        return;
      }
      void this.loadVoiceAgents({ background: true });
    } catch (err) {
      if (this.destroyed) {
        return;
      }
      this.refinerStarting.set(false);
      this.actionError.set(formatError(err, 'Could not start Refiner.'));
    }
  }

  protected openTerminalForAgent(agentId: string, title: string): void {
    this.openAgentTerminal()?.(agentId, title);
  }

  protected isVoiceActiveFor(agentId: string): boolean {
    return this.voice.active() && this.voice.activeAgentId() === agentId;
  }

  protected isVoiceLiveFor(agentId: string): boolean {
    return this.isVoiceActiveFor(agentId) && this.voice.live() && !this.voice.muted();
  }

  protected isVoiceMutedFor(agentId: string): boolean {
    return this.isVoiceActiveFor(agentId) && this.voice.muted();
  }

  protected isVoiceConnectingFor(agentId: string): boolean {
    const state = this.voice.state();
    return (
      this.isVoiceActiveFor(agentId) &&
      (state === 'requesting-mic' || state === 'connecting' || state === 'reconnecting')
    );
  }

  protected micButtonAriaLabel(agentId: string, title: string): string {
    if (this.isVoiceActiveFor(agentId)) {
      const status = this.voiceStatusLabel() || 'Active';
      return `${title} — ${status}`;
    }
    return `Start voice call with ${title}`;
  }

  protected micButtonTitle(agentId: string): string {
    if (this.isVoiceActiveFor(agentId)) {
      return this.voiceStatusLabel() || 'Voice active';
    }
    return 'Start voice call';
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

  protected toggleAllAgentsSubmenu(): void {
    this.clearSubmenuCloseTimer();
    if (this.allAgentsOpen() && this.submenuOpenedByClick) {
      this.closeAllAgentsSubmenu(false);
      return;
    }
    this.submenuOpenedByClick = true;
    this.allAgentsOpen.set(true);
  }

  protected onSubmenuTouchStart(): void {
    this.lastTouchTimestamp = Date.now();
  }

  protected onSubmenuMouseEnter(): void {
    this.clearSubmenuCloseTimer();
    if (Date.now() - this.lastTouchTimestamp < 500) {
      return;
    }
    if (!this.isDesktopViewport()) {
      return;
    }
    if (!this.allAgentsOpen()) {
      this.submenuOpenedByClick = false;
      this.allAgentsOpen.set(true);
    }
  }

  protected onSubmenuMouseLeave(): void {
    if (!this.allAgentsOpen() || this.submenuOpenedByClick || this.isCapturing()?.()) {
      return;
    }
    this.clearSubmenuCloseTimer();
    this.submenuCloseTimer = setTimeout(() => {
      this.submenuCloseTimer = null;
      if (this.destroyed || this.submenuOpenedByClick || this.isCapturing()?.()) {
        return;
      }
      this.allAgentsOpen.set(false);
    }, SUBMENU_HOVER_CLOSE_DELAY_MS);
  }

  protected onAllAgentsTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.clearSubmenuCloseTimer();
      this.submenuOpenedByClick = true;
      this.allAgentsOpen.set(true);
      queueMicrotask(() => this.focusFirstSubmenuItem());
      return;
    }
    if (event.key === 'ArrowLeft' && this.allAgentsOpen()) {
      event.preventDefault();
      this.closeAllAgentsSubmenu(true);
    }
  }

  protected onAllAgentsSubmenuKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      this.closeAllAgentsSubmenu(true);
      return;
    }
    if (event.key === 'Escape' && !this.registerEscapeHandler()) {
      event.preventDefault();
      event.stopPropagation();
      this.closeAllAgentsSubmenu(true);
    }
  }

  private handleEscape(): boolean {
    if (!this.allAgentsOpen()) {
      return false;
    }
    this.closeAllAgentsSubmenu(true);
    return true;
  }

  private closeAllAgentsSubmenu(restoreFocus: boolean): void {
    this.clearSubmenuCloseTimer();
    this.submenuOpenedByClick = false;
    this.allAgentsOpen.set(false);
    if (restoreFocus) {
      this.allAgentsTrigger()?.nativeElement.focus();
    }
  }

  private focusFirstSubmenuItem(): void {
    if (this.destroyed || !this.allAgentsOpen()) {
      return;
    }
    const submenuEl = this.allAgentsSubmenu()?.nativeElement;
    const firstButton = submenuEl?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    firstButton?.focus();
  }

  private isDesktopViewport(): boolean {
    const win = this.document.defaultView;
    if (!win) {
      return true;
    }
    return win.innerWidth >= DESKTOP_SUBMENU_MIN_WIDTH_PX;
  }

  private reconcilePendingStarts(
    rawAgents: readonly QitsListedVoiceAgent[],
    partition: QitsDockAgentsPartition,
  ): void {
    if (this.adhocCreatePhase() === 'starting') {
      const pendingId = this.pendingAdhocAgentId();
      if (pendingId) {
        const matchedDock = partition.adhocAgents.find((a) => a.agentId === pendingId);
        if (matchedDock?.status === 'available' || matchedDock?.status === 'unsupported') {
          this.clearPendingAdhocStart();
        } else {
          const matchedRaw = rawAgents.find((a) => a?.agentId?.trim() === pendingId);
          if (matchedRaw) {
            const refusal = matchedRaw.startRefusal?.trim();
            const failed =
              matchedRaw.state === 'REMOVED' ||
              matchedRaw.runState === 'STOPPED' ||
              matchedRaw.runState === 'FAILED' ||
              isNodeAwayDetail(matchedRaw.phaseDetail) ||
              Boolean(refusal);
            if (failed) {
              this.clearPendingAdhocStart();
              this.actionError.set(
                refusal ||
                  matchedRaw.phaseDetail?.trim() ||
                  'Ad Hoc agent stopped before becoming ready.',
              );
            }
          }
        }
      } else if (partition.hasAvailableAdhoc) {
        this.clearPendingAdhocStart();
      }

      if (
        this.adhocCreatePhase() === 'starting' &&
        Date.now() - this.adhocStartRequestedAt > POLL_TIMEOUT_MS
      ) {
        this.clearPendingAdhocStart();
        this.actionError.set('Timed out waiting for Ad Hoc agent to start.');
      }
    }

    if (this.deliveryDeskStarting()) {
      const deliveryDesk = partition.deliveryDesk;
      if (deliveryDesk.status === 'running' || deliveryDesk.status === 'unsupported') {
        this.deliveryDeskStarting.set(false);
        this.deliveryDeskSawStarting = false;
      } else if (deliveryDesk.status === 'starting') {
        this.deliveryDeskSawStarting = true;
      } else {
        const refusal = deliveryDesk.raw?.startRefusal?.trim();
        const stoppedAfterStart =
          this.deliveryDeskSawStarting &&
          deliveryDesk.raw !== null &&
          (deliveryDesk.raw.runState === 'STOPPED' ||
            deliveryDesk.raw.runState === 'FAILED' ||
            isNodeAwayDetail(deliveryDesk.raw.phaseDetail));
        if (refusal || stoppedAfterStart) {
          this.deliveryDeskStarting.set(false);
          this.deliveryDeskSawStarting = false;
          this.actionError.set(
            refusal ||
              deliveryDesk.raw?.phaseDetail?.trim() ||
              'Delivery Desk stopped before becoming ready.',
          );
        } else if (Date.now() - this.deliveryDeskStartRequestedAt > POLL_TIMEOUT_MS) {
          this.deliveryDeskStarting.set(false);
          this.deliveryDeskSawStarting = false;
          this.actionError.set('Timed out waiting for Delivery Desk to start.');
        }
      }
    }

    if (this.refinerStarting()) {
      const refiner = partition.refiner;
      if (refiner.status === 'running' || refiner.status === 'unsupported') {
        this.refinerStarting.set(false);
        this.refinerSawStarting = false;
      } else if (refiner.status === 'starting') {
        this.refinerSawStarting = true;
      } else {
        const refusal = refiner.raw?.startRefusal?.trim();
        const stoppedAfterStart =
          this.refinerSawStarting &&
          refiner.raw !== null &&
          (refiner.raw.runState === 'STOPPED' ||
            refiner.raw.runState === 'FAILED' ||
            isNodeAwayDetail(refiner.raw.phaseDetail));
        if (refusal || stoppedAfterStart) {
          this.refinerStarting.set(false);
          this.refinerSawStarting = false;
          this.actionError.set(
            refusal || refiner.raw?.phaseDetail?.trim() || 'Refiner stopped before becoming ready.',
          );
        } else if (Date.now() - this.refinerStartRequestedAt > POLL_TIMEOUT_MS) {
          this.refinerStarting.set(false);
          this.refinerSawStarting = false;
          this.actionError.set('Timed out waiting for Refiner to start.');
        }
      }
    }
  }

  private needsPolling(): boolean {
    return (
      this.adhocCreatePhase() === 'starting' ||
      this.deliveryDeskStarting() ||
      this.partition().deliveryDesk.status === 'starting' ||
      this.refinerStarting() ||
      this.partition().refiner.status === 'starting'
    );
  }

  private syncPollingSchedule(): void {
    this.clearPollTimer();
    if (this.destroyed || !this.needsPolling()) {
      return;
    }
    const interval = Math.max(10, this.pollIntervalMs);
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (this.destroyed || !this.needsPolling()) {
        return;
      }
      void this.loadVoiceAgents({ background: true });
    }, interval);
  }

  private clearPendingAdhocStart(): void {
    this.adhocCreatePhase.set('idle');
    this.pendingAdhocAgentId.set(null);
    this.createdAdhocNode.set(null);
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private clearSubmenuCloseTimer(): void {
    if (this.submenuCloseTimer !== null) {
      clearTimeout(this.submenuCloseTimer);
      this.submenuCloseTimer = null;
    }
  }
}

async function readResponseError(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as {
      message?: unknown;
      error?: unknown;
      detail?: unknown;
    } | null;
    const msg = [body?.message, body?.error, body?.detail].find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0,
    );
    if (msg) {
      return msg.trim();
    }
  } catch {
    // Non-JSON error body; fall back to HTTP status.
  }
  return `${fallback} (HTTP ${response.status}).`;
}

interface CreatedAdhocAgentInfo {
  readonly agentId: string | null;
  readonly nodeName: string | null;
}

function nonEmptyTrimmed(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readListedAgentNodeName(agent: QitsListedVoiceAgent | undefined): string | null {
  if (!agent) {
    return null;
  }
  const record = agent as Readonly<Record<string, unknown>>;
  return (
    nonEmptyTrimmed(agent.host) ??
    nonEmptyTrimmed(record['node']) ??
    nonEmptyTrimmed(record['targetName'])
  );
}

async function readCreatedAdhocAgent(response: Response): Promise<CreatedAdhocAgentInfo> {
  try {
    const body = (await response.json()) as {
      agentId?: unknown;
      host?: unknown;
      node?: unknown;
      targetName?: unknown;
      agent?: { agentId?: unknown; host?: unknown; node?: unknown; targetName?: unknown } | null;
      workspace?: { host?: unknown; node?: unknown; targetName?: unknown } | null;
    } | null;
    const agentId = nonEmptyTrimmed(body?.agentId) ?? nonEmptyTrimmed(body?.agent?.agentId);
    const nodeName =
      nonEmptyTrimmed(body?.host) ??
      nonEmptyTrimmed(body?.workspace?.host) ??
      nonEmptyTrimmed(body?.agent?.host) ??
      nonEmptyTrimmed(body?.node) ??
      nonEmptyTrimmed(body?.workspace?.node) ??
      nonEmptyTrimmed(body?.agent?.node) ??
      nonEmptyTrimmed(body?.targetName) ??
      nonEmptyTrimmed(body?.workspace?.targetName) ??
      nonEmptyTrimmed(body?.agent?.targetName);
    return { agentId, nodeName };
  } catch {
    // Optional JSON body.
  }
  return { agentId: null, nodeName: null };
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
