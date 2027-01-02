/** Raw quota row consumed from `GET /projects/api/work/queue`. */
export interface QitsRawWorkQueueQuota {
  readonly harness?: string | null;
  readonly group?: string | null;
  readonly counts?: boolean | null;
  readonly window?: string | null;
  readonly usedPercent?: number | null;
  readonly resetsAt?: string | null;
  readonly reportedAt?: string | null;
  readonly heldUntil?: string | null;
  readonly heldBecause?: string | null;
}

/** Minimal shape consumed from `GET /projects/api/work/queue`. */
export interface QitsRawWorkQueueResponse {
  readonly settings?: {
    readonly harnesses?: readonly unknown[] | null;
  } | null;
  readonly quotas?: readonly unknown[] | null;
}

/** One reported counting quota window, formatted as quota left for the Agents popover header. */
export interface QitsHarnessQuotaLimit {
  readonly key: string;
  readonly window: string;
  readonly label: string;
  readonly leftPercent: number;
  readonly resetPassed: boolean;
  readonly resetAtText: string;
  readonly held: boolean;
}

/** Quota summary for one configured harness (`limits` is empty when quota is not known). */
export interface QitsHarnessQuota {
  readonly harness: string;
  readonly name: string;
  readonly limits: readonly QitsHarnessQuotaLimit[];
}

const HARNESS_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  AGY: 'Antigravity',
  CLAUDE: 'Claude Code',
};

const WINDOW_LABELS: Readonly<Record<string, string>> = {
  FIVE_HOUR: '5h',
  WEEKLY: 'Weekly',
};

const WINDOW_ORDER: Readonly<Record<string, number>> = {
  FIVE_HOUR: 0,
  WEEKLY: 1,
};

/**
 * Formats an ISO timestamp as `YYYY-MM-DD HH:MM UTC` (matching `/agents/workers`); returns `''`
 * when missing or invalid.
 */
export function utcMinute(instant: string | null | undefined): string {
  if (typeof instant !== 'string') return '';
  const trimmed = instant.trim();
  if (!trimmed) return '';
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Display name for a harness wire code (`AGY` -> `Antigravity`, `CLAUDE` -> `Claude Code`,
 * unknown codes -> trimmed raw string).
 */
export function harnessDisplayName(harness: string | null | undefined): string {
  if (typeof harness !== 'string') return '';
  const trimmed = harness.trim();
  if (!trimmed) return '';
  return HARNESS_DISPLAY_NAMES[trimmed.toUpperCase()] ?? trimmed;
}

interface ParsedLimitEntry {
  readonly harnessCode: string;
  readonly rawHarness: string;
  readonly rank: number;
  readonly order: number;
  readonly limit: QitsHarnessQuotaLimit;
}

/**
 * Parses `GET /projects/api/work/queue` into per-harness quota-left summaries (qits-6199).
 *
 * - Excludes unused model groups (`counts: false`) and non-finite `usedPercent` entries.
 * - Uses deduplicated configured harnesses from `settings.harnesses` in order; falls back to
 *   distinct harnesses present in counting `quotas[]` when `settings.harnesses` is absent/empty.
 * - Orders `FIVE_HOUR` (`5h`) before `WEEKLY` (`Weekly`), followed by unrecognized windows as-is,
 *   never fabricating missing windows.
 * - Computes `leftPercent = 100 - used` where `used = passed ? 0 : clamp(floor(usedPercent), 0, 100)`.
 * - Returns `limits: []` for any configured harness with zero counting limits so the UI renders
 *   `Not known` instead of a fabricated number.
 */
export function parseHarnessQuotas(
  body: unknown,
  nowMs: number = Date.now(),
): readonly QitsHarnessQuota[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return [];
  }
  const record = body as QitsRawWorkQueueResponse;
  if (!Array.isArray(record.quotas)) {
    return [];
  }

  const limitsByHarness = new Map<string, ParsedLimitEntry[]>();
  const fallbackHarnesses: { code: string; raw: string }[] = [];
  const seenFallback = new Set<string>();

  for (let index = 0; index < record.quotas.length; index++) {
    const raw = record.quotas[index];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as QitsRawWorkQueueQuota;
    if (entry.counts === false) continue;

    const rawHarness = nonEmptyTrimmed(entry.harness);
    const rawWindow = nonEmptyTrimmed(entry.window);
    if (!rawHarness || !rawWindow) continue;
    if (typeof entry.usedPercent !== 'number' || !Number.isFinite(entry.usedPercent)) continue;

    const harnessCode = rawHarness.toUpperCase();
    const windowCode = rawWindow.toUpperCase();
    const group = nonEmptyTrimmed(entry.group) ?? '';

    const resetsAtRaw = nonEmptyTrimmed(entry.resetsAt);
    const resetsAtMs = resetsAtRaw ? Date.parse(resetsAtRaw) : Number.NaN;
    const resetPassed = !Number.isNaN(resetsAtMs) && resetsAtMs <= nowMs;
    const used = resetPassed ? 0 : Math.min(100, Math.max(0, Math.floor(entry.usedPercent)));
    const leftPercent = 100 - used;
    const resetAtText = utcMinute(resetsAtRaw);

    const heldUntilRaw = nonEmptyTrimmed(entry.heldUntil);
    const heldUntilMs = heldUntilRaw ? Date.parse(heldUntilRaw) : Number.NaN;
    const held = !resetPassed && !Number.isNaN(heldUntilMs) && heldUntilMs > nowMs;

    const parsed: ParsedLimitEntry = {
      harnessCode,
      rawHarness,
      rank: WINDOW_ORDER[windowCode] ?? 2,
      order: index,
      limit: {
        key: `${harnessCode}:${group}:${windowCode}:${index}`,
        window: windowCode,
        label: WINDOW_LABELS[windowCode] ?? rawWindow,
        leftPercent,
        resetPassed,
        resetAtText,
        held,
      },
    };

    const existing = limitsByHarness.get(harnessCode);
    if (existing) {
      existing.push(parsed);
    } else {
      limitsByHarness.set(harnessCode, [parsed]);
    }

    if (!seenFallback.has(harnessCode)) {
      seenFallback.add(harnessCode);
      fallbackHarnesses.push({ code: harnessCode, raw: rawHarness });
    }
  }

  const configuredHarnesses = readConfiguredHarnesses(record.settings?.harnesses);
  const targetHarnesses = configuredHarnesses.length > 0 ? configuredHarnesses : fallbackHarnesses;

  return targetHarnesses.map(({ code, raw }) => {
    const entries = limitsByHarness.get(code) ?? [];
    const sorted = [...entries].sort((a, b) => a.rank - b.rank || a.order - b.order);
    return {
      harness: code,
      name: harnessDisplayName(raw),
      limits: sorted.map((item) => item.limit),
    };
  });
}

function readConfiguredHarnesses(
  rawHarnesses: readonly unknown[] | null | undefined,
): { code: string; raw: string }[] {
  if (!Array.isArray(rawHarnesses)) {
    return [];
  }
  const result: { code: string; raw: string }[] = [];
  const seen = new Set<string>();
  for (const item of rawHarnesses) {
    const raw = nonEmptyTrimmed(item);
    if (!raw) continue;
    const code = raw.toUpperCase();
    if (seen.has(code)) continue;
    seen.add(code);
    result.push({ code, raw });
  }
  return result;
}

function nonEmptyTrimmed(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
