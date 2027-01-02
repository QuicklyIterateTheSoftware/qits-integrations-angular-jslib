export const REFINER_ASSIGNEE = 'refiner';

const CLOSED_STATUSES = new Set(['DONE', 'DROPPED', 'RESOLVED']);
const ACTIVE_WORKER_STATES = new Set(['STARTED', 'WORKING']);
const ACTIVE_WORKER_RUN_STATES = new Set(['RUNNING', 'QUEUED']);

export interface QitsActiveWorker {
  readonly id: string | null;
  readonly name: string;
  readonly createdAt: string | null;
}

export interface QitsRefinerWorkSummary {
  readonly qualifiedId: string;
  readonly title: string;
  readonly archetype: string | null;
  readonly ticketType: string | null;
  readonly status: string | null;
  readonly assignee: string | null;
  readonly assigneeType: string | null;
  readonly projectSlug: string | null;
}

export interface QitsRefinerWorkDetail extends QitsRefinerWorkSummary {
  readonly impetus: string | null;
  readonly description: string | null;
  readonly acceptanceCriteria: readonly string[];
}

interface RawWorkEntity {
  readonly qualifiedId?: unknown;
  readonly title?: unknown;
  readonly archetype?: unknown;
  readonly ticketType?: unknown;
  readonly status?: unknown;
  readonly assignee?: unknown;
  readonly assigneeType?: unknown;
  readonly projectSlug?: unknown;
  readonly impetus?: unknown;
  readonly description?: unknown;
  readonly acceptanceCriteria?: unknown;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeTextBlock(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  return value.trim().length > 0 ? value.trim() : null;
}

function parseSummary(raw: RawWorkEntity | null | undefined): QitsRefinerWorkSummary | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const qualifiedId = nonEmptyString(raw.qualifiedId);
  if (!qualifiedId) {
    return null;
  }
  const title = nonEmptyString(raw.title) ?? qualifiedId;
  const archetype = nonEmptyString(raw.archetype)?.toUpperCase() ?? null;
  const ticketType = nonEmptyString(raw.ticketType)?.toUpperCase() ?? null;
  const status = nonEmptyString(raw.status)?.toUpperCase() ?? null;
  const assignee = nonEmptyString(raw.assignee);
  const assigneeType = nonEmptyString(raw.assigneeType)?.toUpperCase() ?? null;
  const projectSlug = nonEmptyString(raw.projectSlug);

  return {
    qualifiedId,
    title,
    archetype,
    ticketType,
    status,
    assignee,
    assigneeType,
    projectSlug,
  };
}

/**
 * Parses `GET /projects/api/projects/{project}/work?assignee=refiner&active=true` responses into
 * open non-issue work summaries assigned to Refiner.
 */
export function parseRefinerWorkList(body: unknown): readonly QitsRefinerWorkSummary[] {
  const entities =
    body && typeof body === 'object' && Array.isArray((body as { entities?: unknown }).entities)
      ? ((body as { entities: readonly RawWorkEntity[] }).entities ?? [])
      : [];

  const result: QitsRefinerWorkSummary[] = [];
  for (const entry of entities) {
    const summary = parseSummary(entry);
    if (!summary) {
      continue;
    }
    if (summary.archetype === 'ISSUE') {
      continue;
    }
    if (summary.status !== null && CLOSED_STATUSES.has(summary.status)) {
      continue;
    }
    if (summary.assigneeType === 'USER') {
      continue;
    }
    result.push(summary);
  }
  return result;
}

/** Parses `GET /projects/api/work/{qualifiedId}` into a read-only detail view model. */
export function parseRefinerWorkDetail(
  body: unknown,
  fallback?: QitsRefinerWorkSummary | null,
): QitsRefinerWorkDetail {
  const raw = body && typeof body === 'object' ? (body as RawWorkEntity) : null;
  const parsed = parseSummary(raw);
  const criteriaRaw = Array.isArray(raw?.acceptanceCriteria) ? raw.acceptanceCriteria : [];
  const acceptanceCriteria = criteriaRaw
    .map((item) => nonEmptyString(item))
    .filter((item): item is string => item !== null);

  return {
    qualifiedId: parsed?.qualifiedId ?? fallback?.qualifiedId ?? '',
    title: parsed?.title ?? fallback?.title ?? '',
    archetype: parsed?.archetype ?? fallback?.archetype ?? null,
    ticketType: parsed?.ticketType ?? fallback?.ticketType ?? null,
    status: parsed?.status ?? fallback?.status ?? null,
    assignee: parsed?.assignee ?? fallback?.assignee ?? REFINER_ASSIGNEE,
    assigneeType: parsed?.assigneeType ?? fallback?.assigneeType ?? null,
    projectSlug: parsed?.projectSlug ?? fallback?.projectSlug ?? null,
    impetus: normalizeTextBlock(raw?.impetus),
    description: normalizeTextBlock(raw?.description),
    acceptanceCriteria,
  };
}

function titleCaseEnum(value: string): string {
  return value
    .split('_')
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

export function formatWorkKind(
  archetype: string | null | undefined,
  ticketType: string | null | undefined,
): string {
  const arch = nonEmptyString(archetype)?.toUpperCase() ?? null;
  const kind = nonEmptyString(ticketType)?.toUpperCase() ?? null;
  if (arch === 'TICKET' && kind) {
    return `Ticket · ${titleCaseEnum(kind)}`;
  }
  if (arch) {
    return titleCaseEnum(arch);
  }
  if (kind) {
    return titleCaseEnum(kind);
  }
  return 'Work item';
}

export function formatWorkStatus(status: string | null | undefined): string {
  const normalized = nonEmptyString(status)?.toUpperCase();
  if (!normalized) {
    return 'Unknown';
  }
  switch (normalized) {
    case 'READY_FOR_DEV':
      return 'Ready for Dev';
    case 'REPORTED':
      return 'Reported';
    case 'REFINED':
      return 'Refined';
    case 'IMPLEMENTING':
      return 'Implementing';
    case 'IMPLEMENTED':
      return 'Implemented';
    case 'VERIFYING':
      return 'Verifying';
    case 'VERIFIED':
      return 'Verified';
    case 'DONE':
      return 'Done';
    case 'DROPPED':
      return 'Dropped';
    default:
      return titleCaseEnum(normalized);
  }
}

export function formatReleaseToast(qualifiedId: string, status?: string | null): string {
  const normalized = nonEmptyString(status)?.toUpperCase();
  if (!normalized || normalized === 'READY_FOR_DEV') {
    return `Released ${qualifiedId} to Ready for Dev`;
  }
  return `Unassigned Refiner from ${qualifiedId}`;
}

export function formatAssignToast(qualifiedId: string, workerName: string): string {
  return `Assigned ${qualifiedId} to ${workerName}`;
}

interface RawPlatformWorker {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly state?: unknown;
  readonly runState?: unknown;
  readonly createdAt?: unknown;
  readonly endingAt?: unknown;
  readonly startRefusal?: unknown;
}

interface CandidateWorker extends QitsActiveWorker {
  readonly createdAtMs: number | null;
}

function parseTimestampMs(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function compareWorkerNamesDesc(a: string, b: string): number {
  const matchA = /^worker-(\d+)$/i.exec(a);
  const matchB = /^worker-(\d+)$/i.exec(b);
  if (matchA && matchB) {
    const diff = Number(matchB[1]) - Number(matchA[1]);
    if (diff !== 0) {
      return diff;
    }
  }
  return b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' });
}

function compareCandidatesNewestFirst(a: CandidateWorker, b: CandidateWorker): number {
  if (a.createdAtMs !== null && b.createdAtMs !== null && a.createdAtMs !== b.createdAtMs) {
    return b.createdAtMs - a.createdAtMs;
  }
  return compareWorkerNamesDesc(a.name, b.name);
}

/**
 * Parses `GET /projects/api/workers` responses and selects the newest active non-ending worker
 * (state `STARTED` or `WORKING`, not `STOPPED`, no `endingAt`, no `startRefusal`), ordered by
 * `createdAt` descending with natural numeric worker-name tie-breaking.
 */
export function parseLatestActiveWorker(body: unknown): QitsActiveWorker | null {
  const rawWorkers =
    body && typeof body === 'object' && Array.isArray((body as { workers?: unknown }).workers)
      ? ((body as { workers: readonly RawPlatformWorker[] }).workers ?? [])
      : [];

  const candidates: CandidateWorker[] = [];
  for (const raw of rawWorkers) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const name = nonEmptyString(raw.name);
    if (!name) {
      continue;
    }
    const state = nonEmptyString(raw.state)?.toUpperCase() ?? null;
    if (!state || !ACTIVE_WORKER_STATES.has(state)) {
      continue;
    }
    if (nonEmptyString(raw.endingAt) !== null) {
      continue;
    }
    const runState = nonEmptyString(raw.runState)?.toUpperCase() ?? null;
    if (runState !== null && !ACTIVE_WORKER_RUN_STATES.has(runState)) {
      continue;
    }
    if (nonEmptyString(raw.startRefusal) !== null) {
      continue;
    }
    const createdAt = nonEmptyString(raw.createdAt);
    candidates.push({
      id: nonEmptyString(raw.id),
      name,
      createdAt,
      createdAtMs: parseTimestampMs(createdAt),
    });
  }

  if (candidates.length === 0) {
    return null;
  }
  candidates.sort(compareCandidatesNewestFirst);
  const newest = candidates[0];
  return {
    id: newest.id,
    name: newest.name,
    createdAt: newest.createdAt,
  };
}

export async function readWorkResponseError(response: Response, fallback: string): Promise<string> {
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
