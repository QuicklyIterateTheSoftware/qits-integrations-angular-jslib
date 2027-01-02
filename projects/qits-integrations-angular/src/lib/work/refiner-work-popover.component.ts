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
import {
  formatAssignToast,
  formatReleaseToast,
  formatWorkKind,
  formatWorkStatus,
  parseLatestActiveWorker,
  parseRefinerWorkDetail,
  parseRefinerWorkList,
  readWorkResponseError,
  REFINER_ASSIGNEE,
  type QitsActiveWorker,
  type QitsRefinerWorkDetail,
  type QitsRefinerWorkSummary,
} from './refiner-work';

/**
 * Lazy-loaded Refiner Work popover and strictly read-only item dialog (qits-6152). Loaded via
 * dynamic `import()` by `<qits-capture-button>` on first click of the Work icon so it never lands
 * in the host app's eager entry bundle.
 */
@Component({
  selector: 'qits-refiner-work-popover',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-qits-pick-overlay': '',
  },
  template: `
    <div class="qits-work-popover" data-qits-pick-overlay="" role="region" aria-label="Work">
      <div class="qits-work-popover-header">
        <span class="qits-work-popover-title">Work</span>
        <div class="qits-work-popover-actions">
          <button
            type="button"
            class="qits-work-icon-action qits-work-refresh"
            aria-label="Refresh work items"
            title="Refresh work items"
            [disabled]="loading()"
            (click)="loadWorkItems()"
          >
            &#x21bb;
          </button>
          <button
            type="button"
            class="qits-work-icon-action qits-work-close"
            aria-label="Close work menu"
            title="Close"
            (click)="closeMenu()"
          >
            &times;
          </button>
        </div>
      </div>
      <div class="qits-work-popover-body">
        @if (loading() && !loaded()) {
          <p class="qits-work-status" role="status">Loading work items…</p>
        } @else if (listError(); as err) {
          <div class="qits-work-error" role="alert">
            <span>{{ err }}</span>
            <button type="button" class="qits-work-retry" (click)="loadWorkItems()">Retry</button>
          </div>
        } @else if (items().length === 0) {
          <p class="qits-work-empty" role="status">No work items assigned to Refiner</p>
        } @else {
          <ul class="qits-work-list">
            @for (item of items(); track item.qualifiedId) {
              <li>
                <button type="button" class="qits-work-item" (click)="openItem(item)">
                  <span class="qits-work-item-id">{{ item.qualifiedId }}</span>
                  <span class="qits-work-item-title">{{ item.title }}</span>
                </button>
              </li>
            }
          </ul>
        }
      </div>
    </div>

    @if (selectedSummary(); as summary) {
      <div
        class="qits-work-dialog-backdrop"
        data-qits-pick-overlay=""
        role="dialog"
        aria-modal="true"
        aria-labelledby="qits-work-dialog-title"
      >
        <div class="qits-work-dialog">
          <div class="qits-work-dialog-header">
            <div class="qits-work-dialog-meta">
              <span class="qits-work-meta-pill qits-work-meta-id">
                {{ detail()?.qualifiedId ?? summary.qualifiedId }}
              </span>
              <span class="qits-work-meta-pill qits-work-meta-kind">
                {{
                  formatKind(
                    detail()?.archetype ?? summary.archetype,
                    detail()?.ticketType ?? summary.ticketType
                  )
                }}
              </span>
              <span class="qits-work-meta-pill qits-work-meta-status">
                {{ formatStatus(detail()?.status ?? summary.status) }}
              </span>
              <span class="qits-work-meta-pill qits-work-meta-assignee">
                {{ detail()?.assignee ?? summary.assignee ?? defaultAssignee }}
              </span>
            </div>
            <h2 id="qits-work-dialog-title" class="qits-work-dialog-title">
              {{ detail()?.title ?? summary.title }}
            </h2>
          </div>

          <div class="qits-work-dialog-body">
            @if (detailLoading()) {
              <p class="qits-work-dialog-status" role="status">Loading work item details…</p>
            } @else if (detailError(); as err) {
              <div class="qits-work-error" role="alert">
                <span>{{ err }}</span>
                <button type="button" class="qits-work-retry" (click)="reloadSelectedDetail()">
                  Retry
                </button>
              </div>
            } @else if (detail(); as item) {
              @if (item.impetus) {
                <section class="qits-work-dialog-section">
                  <h3 class="qits-work-dialog-heading">Impetus</h3>
                  <p class="qits-work-dialog-text qits-work-dialog-impetus">{{ item.impetus }}</p>
                </section>
              }
              <section class="qits-work-dialog-section">
                <h3 class="qits-work-dialog-heading">Description</h3>
                @if (item.description) {
                  <p class="qits-work-dialog-text qits-work-dialog-description">
                    {{ item.description }}
                  </p>
                } @else {
                  <p class="qits-work-dialog-muted">No description.</p>
                }
              </section>
              <section class="qits-work-dialog-section">
                <h3 class="qits-work-dialog-heading">Acceptance criteria</h3>
                @if (item.acceptanceCriteria.length > 0) {
                  <ul class="qits-work-dialog-criteria">
                    @for (criterion of item.acceptanceCriteria; track $index) {
                      <li>{{ criterion }}</li>
                    }
                  </ul>
                } @else {
                  <p class="qits-work-dialog-muted">None</p>
                }
              </section>
            }
          </div>

          @if (actionError(); as alertMsg) {
            <div class="qits-work-dialog-alert" role="alert">{{ alertMsg }}</div>
          }

          <div class="qits-work-dialog-actions">
            <button
              type="button"
              class="qits-work-dialog-close"
              [disabled]="submitting()"
              (click)="closeDialog()"
            >
              Close
            </button>
            @if (latestWorker(); as worker) {
              <button
                type="button"
                class="qits-work-dialog-assign"
                [disabled]="submitting() || detailLoading() || detailError() !== null"
                (click)="assignToLatestWorker()"
              >
                {{ submittingAction() === 'assign' ? 'Assigning…' : 'Assign to ' + worker.name }}
              </button>
            }
            <button
              type="button"
              class="qits-work-dialog-unassign"
              [disabled]="submitting() || detailLoading() || detailError() !== null"
              (click)="unassignRefiner()"
            >
              {{ submittingAction() === 'unassign' ? 'Unassigning…' : 'Unassign Refiner' }}
            </button>
          </div>
        </div>
      </div>
    }
  `,
  styles: `
    :host {
      display: contents;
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
    .qits-work-icon-action:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .qits-work-popover-body {
      overflow-y: auto;
      padding: 6px;
      min-height: 0;
    }
    .qits-work-status,
    .qits-work-empty,
    .qits-work-dialog-status {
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
    .qits-work-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .qits-work-item {
      width: 100%;
      border: 1px solid transparent;
      border-radius: 7px;
      background: transparent;
      color: #f9fafb;
      padding: 8px 10px;
      text-align: left;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 2px;
      box-sizing: border-box;
      font:
        13px/1.35 system-ui,
        sans-serif;
    }
    .qits-work-item:hover {
      background: #374151;
    }
    .qits-work-item:focus-visible {
      outline: 2px solid #60a5fa;
      outline-offset: -2px;
    }
    .qits-work-item-id {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      font-weight: 600;
      color: #93c5fd;
    }
    .qits-work-item-title {
      font-weight: 500;
      color: #f9fafb;
      overflow-wrap: anywhere;
    }
    .qits-work-dialog-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      background: rgba(15, 23, 42, 0.58);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      box-sizing: border-box;
    }
    .qits-work-dialog {
      background: #1f2937;
      color: #f9fafb;
      border: 1px solid #374151;
      border-radius: 10px;
      padding: 16px;
      width: min(560px, 100%);
      max-height: calc(100vh - 32px);
      display: flex;
      flex-direction: column;
      gap: 12px;
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
      box-sizing: border-box;
    }
    .qits-work-dialog-header {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .qits-work-dialog-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .qits-work-meta-pill {
      display: inline-flex;
      align-items: center;
      border-radius: 999px;
      padding: 2px 8px;
      font-size: 11px;
      font-weight: 600;
      line-height: 1.35;
      background: #111827;
      border: 1px solid #374151;
      color: #d1d5db;
    }
    .qits-work-meta-id {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: #93c5fd;
      border-color: rgba(59, 130, 246, 0.45);
      background: rgba(37, 99, 235, 0.16);
    }
    .qits-work-meta-assignee {
      color: #fde68a;
      border-color: rgba(245, 158, 11, 0.45);
      background: rgba(180, 83, 9, 0.2);
    }
    .qits-work-dialog-title {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }
    .qits-work-dialog-body {
      overflow-y: auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding-right: 2px;
    }
    .qits-work-dialog-section {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .qits-work-dialog-heading {
      margin: 0;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #9ca3af;
    }
    .qits-work-dialog-text {
      margin: 0;
      font-size: 13px;
      line-height: 1.5;
      color: #e5e7eb;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .qits-work-dialog-muted {
      margin: 0;
      font-size: 13px;
      color: #9ca3af;
      font-style: italic;
    }
    .qits-work-dialog-criteria {
      margin: 0;
      padding-left: 18px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 13px;
      line-height: 1.45;
      color: #e5e7eb;
    }
    .qits-work-dialog-alert {
      background: #7f1d1d;
      border: 1px solid #991b1b;
      color: #fef2f2;
      padding: 8px 10px;
      border-radius: 6px;
      font-size: 13px;
      line-height: 1.4;
    }
    .qits-work-dialog-actions {
      display: flex;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 8px;
      padding-top: 4px;
      border-top: 1px solid #374151;
    }
    .qits-work-dialog-close,
    .qits-work-dialog-assign,
    .qits-work-dialog-unassign {
      border: none;
      border-radius: 6px;
      padding: 7px 11px;
      font:
        13px/1.2 system-ui,
        sans-serif;
      font-weight: 500;
      cursor: pointer;
    }
    .qits-work-dialog-close:disabled,
    .qits-work-dialog-assign:disabled,
    .qits-work-dialog-unassign:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .qits-work-dialog-close {
      background: #374151;
      color: #f9fafb;
    }
    .qits-work-dialog-close:hover:not(:disabled) {
      background: #4b5563;
    }
    .qits-work-dialog-assign {
      background: #047857;
      color: #ffffff;
    }
    .qits-work-dialog-assign:hover:not(:disabled) {
      background: #065f46;
    }
    .qits-work-dialog-unassign {
      background: #2563eb;
      color: #ffffff;
    }
    .qits-work-dialog-unassign:hover:not(:disabled) {
      background: #1d4ed8;
    }
  `,
})
export class QitsRefinerWorkPopover implements OnInit {
  readonly projectsOrigin = input.required<string>();
  readonly projectSlug = input<string>('qits');
  readonly closePopover = input<() => void>();
  readonly registerEscapeHandler = input<((handler: (() => boolean) | null) => void) | undefined>();
  readonly notifyReleased = input<((message: string) => void) | undefined>();

  private readonly bearerFetch = inject(QitsBearerFetch, { optional: true });
  private readonly destroyRef = inject(DestroyRef);

  protected readonly defaultAssignee = REFINER_ASSIGNEE;
  protected readonly loading = signal(false);
  protected readonly loaded = signal(false);
  protected readonly listError = signal<string | null>(null);
  protected readonly items = signal<readonly QitsRefinerWorkSummary[]>([]);

  protected readonly selectedSummary = signal<QitsRefinerWorkSummary | null>(null);
  protected readonly detailLoading = signal(false);
  protected readonly detailError = signal<string | null>(null);
  protected readonly detail = signal<QitsRefinerWorkDetail | null>(null);
  protected readonly latestWorker = signal<QitsActiveWorker | null>(null);
  protected readonly submittingAction = signal<'unassign' | 'assign' | null>(null);
  protected readonly submitting = computed(() => this.submittingAction() !== null);
  protected readonly actionError = signal<string | null>(null);

  private listSeq = 0;
  private detailSeq = 0;
  private workerSeq = 0;
  private destroyed = false;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.registerEscapeHandler()?.(null);
    });
  }

  ngOnInit(): void {
    this.registerEscapeHandler()?.(() => this.handleEscape());
    void this.loadWorkItems();
  }

  protected formatKind(
    archetype: string | null | undefined,
    ticketType: string | null | undefined,
  ): string {
    return formatWorkKind(archetype, ticketType);
  }

  protected formatStatus(status: string | null | undefined): string {
    return formatWorkStatus(status);
  }

  protected closeMenu(): void {
    this.resetDialogState();
    this.closePopover()?.();
  }

  protected async loadWorkItems(options?: { background?: boolean }): Promise<void> {
    const origin = this.projectsOrigin();
    const slug = this.projectSlug().trim();
    if (!origin || !slug || !this.bearerFetch) {
      return;
    }
    const background = options?.background === true;
    const seq = ++this.listSeq;
    if (!background) {
      this.loading.set(true);
      this.listError.set(null);
    }
    try {
      const url = `${origin}/projects/api/projects/${encodeURIComponent(slug)}/work?assignee=${encodeURIComponent(REFINER_ASSIGNEE)}&active=true`;
      const response = await this.bearerFetch.fetch(url, {
        credentials: 'omit',
        headers: { accept: 'application/json' },
      });
      if (this.destroyed || seq !== this.listSeq) {
        return;
      }
      if (!response.ok) {
        const message = await readWorkResponseError(response, 'Could not load work items');
        if (this.destroyed || seq !== this.listSeq) {
          return;
        }
        throw new Error(message);
      }
      const body: unknown = await response.json();
      if (this.destroyed || seq !== this.listSeq) {
        return;
      }
      this.items.set(parseRefinerWorkList(body));
      this.loaded.set(true);
      this.listError.set(null);
    } catch (err) {
      if (this.destroyed || seq !== this.listSeq) {
        return;
      }
      if (!background || !this.loaded()) {
        this.listError.set(formatError(err, 'Could not load work items.'));
      }
    } finally {
      if (!this.destroyed && seq === this.listSeq && !background) {
        this.loading.set(false);
      }
    }
  }

  protected openItem(summary: QitsRefinerWorkSummary): void {
    this.selectedSummary.set(summary);
    this.detail.set(null);
    this.detailError.set(null);
    this.latestWorker.set(null);
    this.actionError.set(null);
    this.submittingAction.set(null);
    void this.loadItemDetail(summary);
    void this.loadLatestWorker();
  }

  protected reloadSelectedDetail(): void {
    const summary = this.selectedSummary();
    if (!summary) {
      return;
    }
    void this.loadItemDetail(summary);
    void this.loadLatestWorker();
  }

  protected closeDialog(): void {
    if (this.submitting()) {
      return;
    }
    this.resetDialogState();
  }

  protected async assignToLatestWorker(): Promise<void> {
    if (this.submitting() || this.detailLoading() || this.detailError() !== null) {
      return;
    }
    const worker = this.latestWorker();
    const entity = this.detail() ?? this.selectedSummary();
    const origin = this.projectsOrigin();
    if (!worker || !entity || !origin || !this.bearerFetch) {
      return;
    }

    const qualifiedId = entity.qualifiedId;
    const expectedAssignee = entity.assignee ?? REFINER_ASSIGNEE;
    this.submittingAction.set('assign');
    this.actionError.set(null);

    try {
      const response = await this.bearerFetch.fetch(
        `${origin}/projects/api/work/${encodeURIComponent(qualifiedId)}`,
        {
          method: 'PATCH',
          credentials: 'omit',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            assignee: worker.name,
            expectedAssignee,
          }),
        },
      );
      if (this.destroyed) {
        return;
      }
      if (!response.ok) {
        const message = await readWorkResponseError(response, `Could not assign to ${worker.name}`);
        if (this.destroyed) {
          return;
        }
        this.submittingAction.set(null);
        this.actionError.set(message);
        return;
      }

      this.resetDialogState();
      this.items.update((list) => list.filter((item) => item.qualifiedId !== qualifiedId));
      void this.loadWorkItems({ background: true });
      this.notifyReleased()?.(formatAssignToast(qualifiedId, worker.name));
    } catch (err) {
      if (this.destroyed) {
        return;
      }
      this.submittingAction.set(null);
      this.actionError.set(formatError(err, `Could not assign to ${worker.name}.`));
    }
  }

  protected async unassignRefiner(): Promise<void> {
    if (this.submitting() || this.detailLoading() || this.detailError() !== null) {
      return;
    }
    const entity = this.detail() ?? this.selectedSummary();
    const origin = this.projectsOrigin();
    if (!entity || !origin || !this.bearerFetch) {
      return;
    }

    const qualifiedId = entity.qualifiedId;
    const expectedAssignee = entity.assignee ?? REFINER_ASSIGNEE;
    this.submittingAction.set('unassign');
    this.actionError.set(null);

    try {
      const response = await this.bearerFetch.fetch(
        `${origin}/projects/api/work/${encodeURIComponent(qualifiedId)}`,
        {
          method: 'PATCH',
          credentials: 'omit',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            assignee: null,
            expectedAssignee,
          }),
        },
      );
      if (this.destroyed) {
        return;
      }
      if (!response.ok) {
        const message = await readWorkResponseError(response, 'Could not unassign Refiner');
        if (this.destroyed) {
          return;
        }
        this.submittingAction.set(null);
        this.actionError.set(message);
        return;
      }

      let updatedStatus: string | null = null;
      try {
        const updated = (await response.json()) as { status?: unknown } | null;
        if (typeof updated?.status === 'string') {
          updatedStatus = updated.status;
        }
      } catch {
        // Optional response body.
      }
      if (this.destroyed) {
        return;
      }

      this.resetDialogState();
      this.items.update((list) => list.filter((item) => item.qualifiedId !== qualifiedId));
      void this.loadWorkItems({ background: true });
      this.notifyReleased()?.(formatReleaseToast(qualifiedId, updatedStatus));
    } catch (err) {
      if (this.destroyed) {
        return;
      }
      this.submittingAction.set(null);
      this.actionError.set(formatError(err, 'Could not unassign Refiner.'));
    }
  }

  private async loadLatestWorker(): Promise<void> {
    const origin = this.projectsOrigin();
    if (!origin || !this.bearerFetch) {
      this.latestWorker.set(null);
      return;
    }
    const seq = ++this.workerSeq;
    try {
      const response = await this.bearerFetch.fetch(`${origin}/projects/api/workers`, {
        credentials: 'omit',
        headers: { accept: 'application/json' },
      });
      if (this.destroyed || seq !== this.workerSeq) {
        return;
      }
      if (!response.ok) {
        this.latestWorker.set(null);
        return;
      }
      const body: unknown = await response.json();
      if (this.destroyed || seq !== this.workerSeq) {
        return;
      }
      this.latestWorker.set(parseLatestActiveWorker(body));
    } catch {
      if (this.destroyed || seq !== this.workerSeq) {
        return;
      }
      this.latestWorker.set(null);
    }
  }

  private async loadItemDetail(summary: QitsRefinerWorkSummary): Promise<void> {
    const origin = this.projectsOrigin();
    if (!origin || !this.bearerFetch) {
      this.detailError.set('Cannot load work item details.');
      return;
    }
    const seq = ++this.detailSeq;
    this.detailLoading.set(true);
    this.detailError.set(null);

    try {
      const response = await this.bearerFetch.fetch(
        `${origin}/projects/api/work/${encodeURIComponent(summary.qualifiedId)}`,
        {
          credentials: 'omit',
          headers: { accept: 'application/json' },
        },
      );
      if (this.destroyed || seq !== this.detailSeq) {
        return;
      }
      if (!response.ok) {
        const message = await readWorkResponseError(response, 'Could not load work item details');
        if (this.destroyed || seq !== this.detailSeq) {
          return;
        }
        throw new Error(message);
      }
      const body: unknown = await response.json();
      if (this.destroyed || seq !== this.detailSeq) {
        return;
      }
      this.detail.set(parseRefinerWorkDetail(body, summary));
      this.detailError.set(null);
    } catch (err) {
      if (this.destroyed || seq !== this.detailSeq) {
        return;
      }
      this.detailError.set(formatError(err, 'Could not load work item details.'));
    } finally {
      if (!this.destroyed && seq === this.detailSeq) {
        this.detailLoading.set(false);
      }
    }
  }

  private handleEscape(): boolean {
    if (this.selectedSummary() === null) {
      return false;
    }
    if (!this.submitting()) {
      this.resetDialogState();
    }
    return true;
  }

  private resetDialogState(): void {
    this.detailSeq++;
    this.workerSeq++;
    this.selectedSummary.set(null);
    this.detail.set(null);
    this.detailLoading.set(false);
    this.detailError.set(null);
    this.latestWorker.set(null);
    this.submittingAction.set(null);
    this.actionError.set(null);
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
