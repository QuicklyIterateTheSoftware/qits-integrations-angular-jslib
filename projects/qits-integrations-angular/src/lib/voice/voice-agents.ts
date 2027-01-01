import type { VoiceLiveHarness } from './voice-tokens';

/** Minimal shape consumed from `GET /workspaces/api/agents?state=ACTIVE`. */
export interface QitsListedVoiceAgent {
  readonly agentId?: string | null;
  readonly workspaceRowId?: number | string | null;
  readonly runState?: string | null;
  readonly harness?: string | null;
  readonly adhoc?: boolean | null;
  readonly phase?: string | null;
  readonly sessionName?: string | null;
  readonly entityId?: string | null;
  readonly displayName?: string | null;
  readonly name?: string | null;
  readonly projectSlug?: string | null;
  readonly repositoryProjectSlug?: string | null;
  readonly activity?: string | null;
}

/** A selectable running `AGY` or `CLAUDE` agent displayed in the capture dock's Agents popover. */
export interface QitsVoiceAgent {
  readonly agentId: string;
  readonly harness: VoiceLiveHarness;
  readonly title: string;
  readonly detail?: string;
}

/**
 * Filters raw `GET /workspaces/api/agents?state=ACTIVE` rows to running voice-capable `AGY` and
 * `CLAUDE` agents (excluding asleep ad-hoc agents `adhoc === true && phase === 'QUEUED'`) and
 * derives each row's readable title and concise metadata.
 */
export function filterVoiceLiveAgents(
  rawAgents: readonly QitsListedVoiceAgent[] | null | undefined,
): QitsVoiceAgent[] {
  if (!Array.isArray(rawAgents)) return [];
  const result: QitsVoiceAgent[] = [];
  for (const agent of rawAgents) {
    if (!agent || typeof agent !== 'object') continue;
    const agentId = nonEmptyString(agent.agentId);
    if (!agentId) continue;
    if (agent.workspaceRowId == null) continue;
    if (agent.runState !== 'RUNNING') continue;
    if (!isSupportedVoiceHarness(agent.harness)) continue;
    if (agent.adhoc === true && agent.phase === 'QUEUED') continue;

    const title =
      firstNonEmpty(agent.sessionName, agent.entityId, agent.displayName, agent.name) ?? agentId;
    const project = firstNonEmpty(agent.projectSlug, agent.repositoryProjectSlug);
    const activity = formatActivity(agent.activity);
    const parts = [agent.harness, project, activity].filter((part): part is string =>
      Boolean(part),
    );
    result.push({
      agentId,
      harness: agent.harness,
      title,
      ...(parts.length > 0 ? { detail: parts.join(' · ') } : {}),
    });
  }
  return result;
}

function isSupportedVoiceHarness(harness: string | null | undefined): harness is VoiceLiveHarness {
  return harness === 'AGY' || harness === 'CLAUDE';
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function firstNonEmpty(...values: readonly unknown[]): string | null {
  for (const value of values) {
    const trimmed = nonEmptyString(value);
    if (trimmed) return trimmed;
  }
  return null;
}

function formatActivity(value: unknown): string | null {
  const raw = nonEmptyString(value);
  if (!raw) return null;
  if (/^[A-Z0-9_]+$/.test(raw)) {
    const words = raw
      .toLowerCase()
      .split('_')
      .filter(Boolean)
      .map((word, index) => (index === 0 ? word[0].toUpperCase() + word.slice(1) : word));
    return words.join(' ') || null;
  }
  return raw;
}
