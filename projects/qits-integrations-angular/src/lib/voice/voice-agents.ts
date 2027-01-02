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

export type QitsAdhocAgentStatus = 'available' | 'unsupported' | 'offline';

export interface QitsDockAdhocAgent {
  readonly agentId: string;
  readonly status: QitsAdhocAgentStatus;
  readonly harness: VoiceLiveHarness | null;
  readonly title: string;
  readonly detail?: string;
  readonly voiceAgent: QitsVoiceAgent | null;
  readonly raw: QitsListedVoiceAgent;
}

export type QitsProjectAgentStatus = 'running' | 'unsupported' | 'starting' | 'stopped';

export type QitsDeliveryDeskStatus = QitsProjectAgentStatus;

export type QitsRefinerStatus = QitsProjectAgentStatus;

export interface QitsDockProjectAgent {
  readonly status: QitsProjectAgentStatus;
  readonly title: string;
  readonly detail?: string;
  readonly agentId: string | null;
  readonly voiceAgent: QitsVoiceAgent | null;
  readonly raw: QitsListedVoiceAgent | null;
}

export type QitsDockDeliveryDesk = QitsDockProjectAgent;

export type QitsDockRefiner = QitsDockProjectAgent;

/** Any reachable running, non-asleep agent shown in the `All agents` submenu (qits-6201). */
export interface QitsDockRunningAgent {
  readonly agentId: string;
  readonly title: string;
  readonly detail?: string;
  readonly voiceSupported: boolean;
  readonly voiceAgent: QitsVoiceAgent | null;
  readonly raw: QitsListedVoiceAgent;
}

export interface QitsDockAgentsPartition {
  readonly adhocAgents: readonly QitsDockAdhocAgent[];
  readonly hasAvailableAdhoc: boolean;
  readonly deliveryDesk: QitsDockDeliveryDesk;
  readonly refiner: QitsDockRefiner;
  readonly allActiveAgents: readonly QitsVoiceAgent[];
  readonly allRunningAgents: readonly QitsDockRunningAgent[];
}

const WORKSPACE_STARTING_PHASES = new Set(['QUEUED', 'PROVISIONING']);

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
 * (qits-6151, qits-6181, qits-6195):
 * 1. `adhocAgents`: active Ad Hoc agents (`kind === 'ADHOC' || adhoc === true`), classified as
 *    `available` (green bubble + Voice), `unsupported` (yellow bubble + Unsupported for running
 *    agents without Voice Live support), or `offline` (gray bubble + Offline for stopped/unreachable
 *    agents), sorted available -> unsupported -> offline while preserving API order within each
 *    group.
 * 2. `deliveryDesk`: always-present singular Delivery Desk entry (`running`, `unsupported`,
 *    `starting`, or `stopped`).
 * 3. `refiner`: always-present singular Refiner entry (`running`, `unsupported`, `starting`, or
 *    `stopped`).
 * 4. `allActiveAgents`: full active running voice-capable list (`filterVoiceLiveAgents`) for the
 *    `All agents` submenu.
 */
export function partitionDockAgents(
  rawAgents: readonly QitsListedVoiceAgent[] | null | undefined,
): QitsDockAgentsPartition {
  const rows = Array.isArray(rawAgents) ? rawAgents : [];
  const availableAdhoc: QitsDockAdhocAgent[] = [];
  const unsupportedAdhoc: QitsDockAdhocAgent[] = [];
  const offlineAdhoc: QitsDockAdhocAgent[] = [];
  const deliveryDeskCandidates: QitsListedVoiceAgent[] = [];
  const refinerCandidates: QitsListedVoiceAgent[] = [];

  for (const agent of rows) {
    if (!agent || typeof agent !== 'object') continue;
    if (agent.state === 'REMOVED') continue;

    if (isAdhocRow(agent)) {
      const agentId = nonEmptyString(agent.agentId);
      if (!agentId) continue;
      const available = isAvailableVoiceAgent(agent);
      const unsupported = !available && isReachableRunningAgent(agent);
      const status: QitsAdhocAgentStatus = available
        ? 'available'
        : unsupported
          ? 'unsupported'
          : 'offline';
      const harness = isSupportedVoiceHarness(agent.harness) ? agent.harness : null;
      const title =
        firstNonEmpty(agent.sessionName, agent.displayName, agent.entityId, agent.name) ?? agentId;
      const voiceAgent =
        available && harness ? buildVoiceAgent(agent, agentId, harness, title) : null;
      const detail =
        status === 'offline' ? buildAdhocOfflineDetail(agent) : buildAdhocRunningDetail(agent);
      const entry: QitsDockAdhocAgent = {
        agentId,
        status,
        harness,
        title,
        ...(detail ? { detail } : {}),
        voiceAgent,
        raw: agent,
      };
      if (status === 'available') {
        availableAdhoc.push(entry);
      } else if (status === 'unsupported') {
        unsupportedAdhoc.push(entry);
      } else {
        offlineAdhoc.push(entry);
      }
      continue;
    }

    if (isDeliveryDeskRow(agent)) {
      deliveryDeskCandidates.push(agent);
      continue;
    }

    if (isRefinerRow(agent)) {
      refinerCandidates.push(agent);
    }
  }

  return {
    adhocAgents: [...availableAdhoc, ...unsupportedAdhoc, ...offlineAdhoc],
    hasAvailableAdhoc: availableAdhoc.length > 0,
    deliveryDesk: resolveNamedProjectAgent(deliveryDeskCandidates, 'Delivery Desk'),
    refiner: resolveNamedProjectAgent(refinerCandidates, 'Refiner'),
    allActiveAgents: filterVoiceLiveAgents(rows),
    allRunningAgents: filterRunningAgents(rows),
  };
}

function filterRunningAgents(rows: readonly QitsListedVoiceAgent[]): QitsDockRunningAgent[] {
  const result: QitsDockRunningAgent[] = [];
  for (const agent of rows) {
    if (!agent || typeof agent !== 'object') continue;
    const agentId = nonEmptyString(agent.agentId);
    if (!agentId) continue;
    if (!isReachableRunningAgent(agent)) continue;
    if (agent.adhoc === true && agent.phase === 'QUEUED') continue;

    const voiceSupported = isAvailableVoiceAgent(agent) && isSupportedVoiceHarness(agent.harness);
    const voiceAgent =
      voiceSupported && isSupportedVoiceHarness(agent.harness)
        ? buildVoiceAgent(agent, agentId, agent.harness)
        : null;
    const title =
      voiceAgent?.title ??
      firstNonEmpty(agent.sessionName, agent.entityId, agent.displayName, agent.name) ??
      agentId;
    const detail = voiceAgent?.detail ?? buildRunningAgentDetail(agent);
    result.push({
      agentId,
      title,
      ...(detail ? { detail } : {}),
      voiceSupported,
      voiceAgent,
      raw: agent,
    });
  }
  return result;
}

function buildRunningAgentDetail(agent: QitsListedVoiceAgent): string | undefined {
  const project = firstNonEmpty(agent.projectSlug, agent.repositoryProjectSlug);
  const activity = formatEnumLabel(agent.activity);
  const parts = [nonEmptyString(agent.harness), project, activity].filter((part): part is string =>
    Boolean(part),
  );
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function isAdhocRow(agent: QitsListedVoiceAgent): boolean {
  return agent.kind === 'ADHOC' || agent.adhoc === true;
}

function isDeliveryDeskRow(agent: QitsListedVoiceAgent): boolean {
  const kindMatches = agent.kind === 'PROJECT' || agent.kind == null;
  if (!kindMatches) return false;
  return agent.name === 'desk' || agent.surface === 'project.work';
}

function isRefinerRow(agent: QitsListedVoiceAgent): boolean {
  const kindMatches = agent.kind === 'PROJECT' || agent.kind == null;
  if (!kindMatches) return false;
  return agent.name === 'refiner' || agent.surface === 'project.refiner';
}

function isQitsProjectRow(agent: QitsListedVoiceAgent): boolean {
  return (
    nonEmptyString(agent.projectSlug) === 'qits' ||
    nonEmptyString(agent.repositoryProjectSlug) === 'qits'
  );
}

function isReachableRunningAgent(agent: QitsListedVoiceAgent): boolean {
  return (
    agent.state !== 'REMOVED' &&
    agent.workspaceRowId != null &&
    agent.runState === 'RUNNING' &&
    !isNodeAwayDetail(agent.phaseDetail) &&
    (agent.phase == null || !WORKSPACE_STARTING_PHASES.has(agent.phase))
  );
}

function isAvailableVoiceAgent(agent: QitsListedVoiceAgent): boolean {
  return (
    isReachableRunningAgent(agent) &&
    isSupportedVoiceHarness(agent.harness) &&
    (agent.phase === 'READY' || agent.phase === 'STARTING' || agent.phase == null)
  );
}

function isStartingAgent(agent: QitsListedVoiceAgent): boolean {
  if (agent.state === 'REMOVED' || isNodeAwayDetail(agent.phaseDetail)) return false;
  if (agent.runState === 'QUEUED') {
    return true;
  }
  return (
    agent.runState === 'RUNNING' &&
    typeof agent.phase === 'string' &&
    WORKSPACE_STARTING_PHASES.has(agent.phase)
  );
}

function resolveNamedProjectAgent(
  candidates: readonly QitsListedVoiceAgent[],
  title: string,
): QitsDockProjectAgent {
  let best: {
    rank: number;
    isQits: boolean;
    status: QitsProjectAgentStatus;
    agent: QitsListedVoiceAgent;
  } | null = null;

  for (const agent of candidates) {
    let status: QitsProjectAgentStatus = 'stopped';
    let rank = 1;
    if (isAvailableVoiceAgent(agent) && nonEmptyString(agent.agentId)) {
      status = 'running';
      rank = 4;
    } else if (isReachableRunningAgent(agent)) {
      status = 'unsupported';
      rank = 3;
    } else if (isStartingAgent(agent)) {
      status = 'starting';
      rank = 2;
    }
    const isQits = isQitsProjectRow(agent);
    if (!best || rank > best.rank || (rank === best.rank && isQits && !best.isQits)) {
      best = { rank, isQits, status, agent };
    }
  }

  if (!best) {
    return {
      status: 'stopped',
      title,
      detail: 'Desk workspace',
      agentId: null,
      voiceAgent: null,
      raw: null,
    };
  }

  const { status, agent } = best;
  const agentId = nonEmptyString(agent.agentId);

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

  if (status === 'unsupported') {
    return {
      status: 'unsupported',
      title,
      detail: buildProjectAgentUnsupportedDetail(agent),
      agentId,
      voiceAgent: null,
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

function buildAdhocRunningDetail(agent: QitsListedVoiceAgent): string | undefined {
  const project = firstNonEmpty(agent.projectSlug, agent.repositoryProjectSlug);
  const host = nonEmptyString(agent.host);
  const activity = formatEnumLabel(agent.activity);
  const parts = [nonEmptyString(agent.harness), project, host, activity].filter(
    (part): part is string => Boolean(part),
  );
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function buildProjectAgentUnsupportedDetail(agent: QitsListedVoiceAgent): string {
  const project = firstNonEmpty(agent.projectSlug, agent.repositoryProjectSlug);
  const activity = formatEnumLabel(agent.activity);
  const parts = [nonEmptyString(agent.harness), project, activity].filter((part): part is string =>
    Boolean(part),
  );
  return parts.length > 0 ? parts.join(' · ') : 'Desk workspace';
}

function buildAdhocOfflineDetail(agent: QitsListedVoiceAgent): string | undefined {
  const phaseDetail = nonEmptyString(agent.phaseDetail);
  const host = nonEmptyString(agent.host);
  const project = firstNonEmpty(agent.projectSlug, agent.repositoryProjectSlug);
  if (phaseDetail) {
    const parts = [project, phaseDetail].filter((part): part is string => Boolean(part));
    return parts.join(' · ');
  }
  const phaseLabel =
    agent.runState === 'RUNNING' && agent.phase === 'STARTING'
      ? null
      : formatEnumLabel(agent.phase);
  const stateLabel = phaseLabel ?? formatEnumLabel(agent.runState);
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
