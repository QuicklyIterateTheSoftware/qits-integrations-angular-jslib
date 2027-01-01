import type { VoiceLiveHarness } from './voice-tokens';

/** Minimal shape consumed from `GET /workspaces/api/agents?state=ACTIVE`. */
export interface QitsListedVoiceAgent {
  readonly agentId?: string | null;
  readonly workspaceRowId?: number | string | null;
  readonly state?: string | null;
  readonly runState?: string | null;
  readonly kind?: string | null;
  readonly admin?: boolean | null;
  readonly harness?: string | null;
  readonly adhoc?: boolean | null;
  readonly phase?: string | null;
  readonly phaseDetail?: string | null;
  readonly slot?: string | null;
  readonly host?: string | null;
  readonly surface?: string | null;
  readonly startRefusal?: string | null;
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

export type QitsAdhocAgentStatus = 'available' | 'offline';

export interface QitsDockAdhocAgent {
  readonly agentId: string;
  readonly status: QitsAdhocAgentStatus;
  readonly harness: VoiceLiveHarness | null;
  readonly title: string;
  readonly detail?: string;
  readonly voiceAgent: QitsVoiceAgent | null;
  readonly raw: QitsListedVoiceAgent;
}

export type QitsUiBuilderStatus = 'running' | 'starting' | 'stopped';

export interface QitsDockUiBuilder {
  readonly status: QitsUiBuilderStatus;
  readonly title: string;
  readonly detail?: string;
  readonly agentId: string | null;
  readonly voiceAgent: QitsVoiceAgent | null;
  readonly raw: QitsListedVoiceAgent | null;
}

export interface QitsDockAgentsPartition {
  readonly adhocAgents: readonly QitsDockAdhocAgent[];
  readonly hasAvailableAdhoc: boolean;
  readonly uiBuilder: QitsDockUiBuilder;
  readonly allActiveAgents: readonly QitsVoiceAgent[];
}

const STARTING_PHASES = new Set(['QUEUED', 'PROVISIONING', 'STARTING']);

/** True when `phaseDetail` reports that the agent's host/node is currently away or offline. */
export function isNodeAwayDetail(phaseDetail: string | null | undefined): boolean {
  const trimmed = nonEmptyString(phaseDetail);
  return trimmed !== null && trimmed.toLowerCase().startsWith('node away');
}

/**
 * Filters raw `GET /workspaces/api/agents?state=ACTIVE` rows to running voice-capable `AGY` and
 * `CLAUDE` agents (excluding removed rows, asleep ad-hoc agents `adhoc === true && phase === 'QUEUED'`,
 * and node-away agents) and derives each row's readable title and concise metadata.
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
    if (agent.state === 'REMOVED') continue;
    if (agent.workspaceRowId == null) continue;
    if (agent.runState !== 'RUNNING') continue;
    if (!isSupportedVoiceHarness(agent.harness)) continue;
    if (agent.adhoc === true && agent.phase === 'QUEUED') continue;
    if (isNodeAwayDetail(agent.phaseDetail)) continue;

    result.push(buildVoiceAgent(agent, agentId, agent.harness));
  }
  return result;
}

/**
 * Partitions raw `GET /workspaces/api/agents?state=ACTIVE` rows for the Capture dock Agents menu
 * (qits-6151):
 * 1. `adhocAgents`: active Ad Hoc agents (`kind === 'ADHOC' || adhoc === true`), classified as
 *    `available` (green bubble + Voice) or `offline` (gray bubble + Offline), sorted available
 *    first while preserving API order within each group.
 * 2. `uiBuilder`: always-present singular UI Builder entry (`running`, `starting`, or `stopped`).
 * 3. `allActiveAgents`: full active running voice-capable list (`filterVoiceLiveAgents`) for the
 *    `All agents` submenu.
 */
export function partitionDockAgents(
  rawAgents: readonly QitsListedVoiceAgent[] | null | undefined,
): QitsDockAgentsPartition {
  const rows = Array.isArray(rawAgents) ? rawAgents : [];
  const availableAdhoc: QitsDockAdhocAgent[] = [];
  const offlineAdhoc: QitsDockAdhocAgent[] = [];
  const uiBuilderCandidates: QitsListedVoiceAgent[] = [];

  for (const agent of rows) {
    if (!agent || typeof agent !== 'object') continue;
    if (agent.state === 'REMOVED') continue;

    if (isAdhocRow(agent)) {
      const agentId = nonEmptyString(agent.agentId);
      if (!agentId) continue;
      const available = isAvailableVoiceAgent(agent);
      const harness = isSupportedVoiceHarness(agent.harness) ? agent.harness : null;
      const title =
        firstNonEmpty(agent.sessionName, agent.displayName, agent.entityId, agent.name) ?? agentId;
      const voiceAgent =
        available && harness ? buildVoiceAgent(agent, agentId, harness, title) : null;
      const detail = available ? buildAdhocAvailableDetail(agent) : buildAdhocOfflineDetail(agent);
      const entry: QitsDockAdhocAgent = {
        agentId,
        status: available ? 'available' : 'offline',
        harness,
        title,
        ...(detail ? { detail } : {}),
        voiceAgent,
        raw: agent,
      };
      if (available) {
        availableAdhoc.push(entry);
      } else {
        offlineAdhoc.push(entry);
      }
      continue;
    }

    if (isUiBuilderRow(agent)) {
      uiBuilderCandidates.push(agent);
    }
  }

  return {
    adhocAgents: [...availableAdhoc, ...offlineAdhoc],
    hasAvailableAdhoc: availableAdhoc.length > 0,
    uiBuilder: resolveUiBuilder(uiBuilderCandidates),
    allActiveAgents: filterVoiceLiveAgents(rows),
  };
}

function isAdhocRow(agent: QitsListedVoiceAgent): boolean {
  return agent.kind === 'ADHOC' || agent.adhoc === true;
}

function isUiBuilderRow(agent: QitsListedVoiceAgent): boolean {
  const kindMatches = agent.kind === 'PROJECT' || agent.kind == null;
  if (!kindMatches) return false;
  return agent.name === 'ui-builder' || agent.surface === 'project.ui-builder';
}

function isAvailableVoiceAgent(agent: QitsListedVoiceAgent): boolean {
  return (
    agent.state !== 'REMOVED' &&
    agent.workspaceRowId != null &&
    agent.runState === 'RUNNING' &&
    isSupportedVoiceHarness(agent.harness) &&
    (agent.phase === 'READY' || agent.phase == null) &&
    !isNodeAwayDetail(agent.phaseDetail)
  );
}

function isStartingAgent(agent: QitsListedVoiceAgent): boolean {
  if (agent.state === 'REMOVED' || isNodeAwayDetail(agent.phaseDetail)) return false;
  const startingRunState = agent.runState === 'RUNNING' || agent.runState === 'QUEUED';
  return startingRunState && typeof agent.phase === 'string' && STARTING_PHASES.has(agent.phase);
}

function resolveUiBuilder(candidates: readonly QitsListedVoiceAgent[]): QitsDockUiBuilder {
  let best: { rank: number; status: QitsUiBuilderStatus; agent: QitsListedVoiceAgent } | null =
    null;

  for (const agent of candidates) {
    let status: QitsUiBuilderStatus = 'stopped';
    let rank = 1;
    if (isAvailableVoiceAgent(agent) && nonEmptyString(agent.agentId)) {
      status = 'running';
      rank = 3;
    } else if (isStartingAgent(agent)) {
      status = 'starting';
      rank = 2;
    }
    if (!best || rank > best.rank) {
      best = { rank, status, agent };
    }
  }

  if (!best) {
    return {
      status: 'stopped',
      title: 'UI Builder',
      detail: 'Desk workspace',
      agentId: null,
      voiceAgent: null,
      raw: null,
    };
  }

  const { status, agent } = best;
  const agentId = nonEmptyString(agent.agentId);
  const title = 'UI Builder';

  if (status === 'running' && agentId && isSupportedVoiceHarness(agent.harness)) {
    const voiceAgent = buildVoiceAgent(agent, agentId, agent.harness, title);
    return {
      status: 'running',
      title,
      ...(voiceAgent.detail ? { detail: voiceAgent.detail } : {}),
      agentId,
      voiceAgent,
      raw: agent,
    };
  }

  if (status === 'starting') {
    const phaseLabel = formatEnumLabel(agent.phase) ?? 'Starting';
    return {
      status: 'starting',
      title,
      detail: `Desk workspace · ${phaseLabel}`,
      agentId,
      voiceAgent: null,
      raw: agent,
    };
  }

  const awayDetail = isNodeAwayDetail(agent.phaseDetail) ? nonEmptyString(agent.phaseDetail) : null;
  return {
    status: 'stopped',
    title,
    detail: awayDetail ?? 'Desk workspace',
    agentId,
    voiceAgent: null,
    raw: agent,
  };
}

function buildVoiceAgent(
  agent: QitsListedVoiceAgent,
  agentId: string,
  harness: VoiceLiveHarness,
  overrideTitle?: string,
): QitsVoiceAgent {
  const title =
    overrideTitle ??
    firstNonEmpty(agent.sessionName, agent.entityId, agent.displayName, agent.name) ??
    agentId;
  const project = firstNonEmpty(agent.projectSlug, agent.repositoryProjectSlug);
  const activity = formatEnumLabel(agent.activity);
  const parts = [harness, project, activity].filter((part): part is string => Boolean(part));
  return {
    agentId,
    harness,
    title,
    ...(parts.length > 0 ? { detail: parts.join(' · ') } : {}),
  };
}

function buildAdhocAvailableDetail(agent: QitsListedVoiceAgent): string | undefined {
  const project = firstNonEmpty(agent.projectSlug, agent.repositoryProjectSlug);
  const host = nonEmptyString(agent.host);
  const activity = formatEnumLabel(agent.activity);
  const parts = [nonEmptyString(agent.harness), project, host, activity].filter(
    (part): part is string => Boolean(part),
  );
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function buildAdhocOfflineDetail(agent: QitsListedVoiceAgent): string | undefined {
  const phaseDetail = nonEmptyString(agent.phaseDetail);
  const host = nonEmptyString(agent.host);
  const project = firstNonEmpty(agent.projectSlug, agent.repositoryProjectSlug);
  if (phaseDetail) {
    const parts = [project, phaseDetail].filter((part): part is string => Boolean(part));
    return parts.join(' · ');
  }
  const stateLabel = formatEnumLabel(agent.phase) ?? formatEnumLabel(agent.runState);
  const parts = [nonEmptyString(agent.harness), project, host, stateLabel].filter(
    (part): part is string => Boolean(part),
  );
  return parts.length > 0 ? parts.join(' · ') : undefined;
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

function formatEnumLabel(value: unknown): string | null {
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
