import type { EventStore } from '../store/EventStore.js';
import type { MemoryEvent, MemorySourceRef } from '../types/index.js';
import type { SurfacingSource } from './SurfacingCandidates.js';

export const SURFACING_FEEDBACK_CONTRACT_VERSION = 1;

export const SURFACING_FEEDBACK_TYPES = ['wake-intention', 'prospective-memory', 'profile', 'procedure', 'commitment', 'ledger', 'proactivity-summary'] as const;

export const SURFACING_FEEDBACK_OUTCOMES = ['engaged', 'ignored', 'stopped', 'snoozed'] as const;
export type SurfacingFeedbackOutcome = (typeof SURFACING_FEEDBACK_OUTCOMES)[number];

export const SURFACING_FEEDBACK_EVENT_TYPES = ['SURFACING_DELIVERED', 'SURFACING_FEEDBACK_RECORDED', 'SURFACING_TYPE_RESUMED'] as const;
export type SurfacingFeedbackEventType = (typeof SURFACING_FEEDBACK_EVENT_TYPES)[number];

export const SURFACING_FEEDBACK_API_METHODS = ['record', 'state', 'resume', 'audit', 'deliver', 'pending'] as const;

export const SURFACING_FEEDBACK_RULES = {
  ignoredThreshold: 3,
  maxLevel: 3,
  baseCooldownMs: 6 * 60 * 60 * 1000,
  ignoreAfterMs: 24 * 60 * 60 * 1000,
} as const;

export const SURFACING_FEEDBACK_RULE_FIELDS = ['ignoredThreshold', 'maxLevel', 'baseCooldownMs', 'ignoreAfterMs'] as const;
export const SURFACING_FEEDBACK_EVENT_FIELDS = [
  'eventId',
  'projectId',
  'candidateId',
  'type',
  'outcome',
  'sourceRefs',
  'occurredAt',
] as const;
export const SURFACING_FEEDBACK_RESUME_FIELDS = ['eventId', 'projectId', 'type', 'occurredAt'] as const;
export const SURFACING_FEEDBACK_AUDIT_FIELDS = [
  'eventId',
  'eventType',
  'type',
  'candidateId',
  'outcome',
  'sourceRefs',
  'occurredAt',
] as const;
export const SURFACING_FEEDBACK_STATE_FIELDS = ['projectId', 'now', 'rules', 'types', 'stoppedTypes'] as const;
export const SURFACING_FEEDBACK_TYPE_FIELDS = [
  'type',
  'consecutiveIgnored',
  'level',
  'ignoredCount',
  'engagedCount',
  'stopped',
  'stoppedAt',
  'lastIgnoredAt',
  'cooldownUntil',
] as const;

export const SURFACING_FEEDBACK_ERROR_CODES = [
  'project_id_required',
  'surfacing_candidate_id_required',
  'invalid_surfacing_feedback_type',
  'invalid_surfacing_feedback_outcome',
  'invalid_surfacing_feedback_now',
  'invalid_surfacing_feedback_source_refs',
] as const;
export type SurfacingFeedbackErrorCode = (typeof SURFACING_FEEDBACK_ERROR_CODES)[number];

export interface RecordSurfacingFeedbackInput {
  projectId: string;
  candidateId: string;
  outcome: SurfacingFeedbackOutcome;
  sourceRefs?: MemorySourceRef[];
  now?: number;
}

export interface DeliverSurfacingInput {
  projectId: string;
  candidateId: string;
  content: string;
  sourceRefs?: MemorySourceRef[];
  now?: number;
}

export interface SurfacingFeedbackRecord {
  eventId: string;
  projectId: string;
  candidateId: string;
  type: SurfacingSource;
  outcome: SurfacingFeedbackOutcome;
  sourceRefs: MemorySourceRef[];
  occurredAt: number;
}

export interface SurfacingPendingEntry {
  candidateId: string;
  type: SurfacingSource;
  content: string;
  sourceRefs: MemorySourceRef[];
  deliveredAt: number;
}

export interface ResumeSurfacingTypeInput {
  projectId: string;
  type: SurfacingSource;
  now?: number;
}

export interface SurfacingResumeRecord {
  eventId: string;
  projectId: string;
  type: SurfacingSource;
  occurredAt: number;
}

export interface SurfacingTypeState {
  type: SurfacingSource;
  consecutiveIgnored: number;
  level: number;
  ignoredCount: number;
  engagedCount: number;
  stopped: boolean;
  stoppedAt: number | null;
  lastIgnoredAt: number | null;
  cooldownUntil: number | null;
}

export interface SurfacingFeedbackState {
  projectId: string;
  now: number;
  rules: typeof SURFACING_FEEDBACK_RULES;
  types: SurfacingTypeState[];
  stoppedTypes: SurfacingSource[];
}

export interface SurfacingFeedbackAuditEntry {
  eventId: string;
  eventType: SurfacingFeedbackEventType;
  type: SurfacingSource;
  candidateId?: string;
  outcome?: SurfacingFeedbackOutcome;
  sourceRefs: MemorySourceRef[];
  occurredAt: number;
}

export type SurfacingModulationOutcome = 'none' | 'throttled' | 'stopped' | 'not-applicable';

export interface SurfacingFeedbackPorts {
  events: EventStore;
}

const LEDGER_PAGE_SIZE = 500;

function feedbackError(code: SurfacingFeedbackErrorCode, detail?: string): Error {
  return new Error(detail ? `${code}: ${detail}` : code);
}

function requireText(value: unknown, code: SurfacingFeedbackErrorCode): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw feedbackError(code);
  return text;
}

function isType(value: unknown): value is SurfacingSource {
  return (SURFACING_FEEDBACK_TYPES as readonly string[]).includes(String(value));
}

function typeOfCandidate(candidateId: string): SurfacingSource {
  const [prefix, type, ...rest] = candidateId.split(':');
  if (prefix !== 'surfacing' || !isType(type) || rest.join(':').length === 0) {
    throw feedbackError('invalid_surfacing_feedback_type', candidateId);
  }
  return type;
}

function requireNow(value: unknown): number {
  const now = value ?? Date.now();
  if (typeof now !== 'number' || !Number.isFinite(now)) throw feedbackError('invalid_surfacing_feedback_now');
  return now;
}

function emptyTypeState(type: SurfacingSource): SurfacingTypeState {
  return {
    type,
    consecutiveIgnored: 0,
    level: 0,
    ignoredCount: 0,
    engagedCount: 0,
    stopped: false,
    stoppedAt: null,
    lastIgnoredAt: null,
    cooldownUntil: null,
  };
}

export function surfacingModulationOutcome(typeState: SurfacingTypeState, now: number): SurfacingModulationOutcome {
  if (typeState.stopped) return 'stopped';
  if (typeState.cooldownUntil !== null && now < typeState.cooldownUntil) return 'throttled';
  return 'none';
}

export class SurfacingFeedback {
  private readonly events: EventStore;

  constructor(ports: SurfacingFeedbackPorts) {
    this.events = ports.events;
  }

  record(input: RecordSurfacingFeedbackInput): SurfacingFeedbackRecord {
    const projectId = requireText(input.projectId, 'project_id_required');
    const candidateId = requireText(input.candidateId, 'surfacing_candidate_id_required');
    const type = typeOfCandidate(candidateId);
    if (!(SURFACING_FEEDBACK_OUTCOMES as readonly unknown[]).includes(input.outcome)) {
      throw feedbackError('invalid_surfacing_feedback_outcome', String(input.outcome));
    }
    if (input.sourceRefs !== undefined && !Array.isArray(input.sourceRefs)) {
      throw feedbackError('invalid_surfacing_feedback_source_refs');
    }
    const now = requireNow(input.now);
    const sourceRefs = input.sourceRefs ?? [];
    const event = this.events.append({
      streamId: `surfacing-feedback:${projectId}`,
      streamType: 'system',
      eventType: 'SURFACING_FEEDBACK_RECORDED',
      projectId,
      sourceId: 'surfacing-feedback',
      occurredAt: now,
      payload: { projectId, candidateId, type, outcome: input.outcome, sourceRefs, occurredAt: now },
    });
    return { eventId: event.eventId, projectId, candidateId, type, outcome: input.outcome, sourceRefs, occurredAt: now };
  }

  deliver(input: DeliverSurfacingInput): SurfacingPendingEntry {
    const projectId = requireText(input.projectId, 'project_id_required');
    const candidateId = requireText(input.candidateId, 'surfacing_candidate_id_required');
    const type = typeOfCandidate(candidateId);
    if (input.sourceRefs !== undefined && !Array.isArray(input.sourceRefs)) {
      throw feedbackError('invalid_surfacing_feedback_source_refs');
    }
    const now = requireNow(input.now);
    const sourceRefs = input.sourceRefs ?? [];
    const content = typeof input.content === 'string' ? input.content : String(input.content ?? '');
    this.events.append({
      streamId: `surfacing-feedback:${projectId}`,
      streamType: 'system',
      eventType: 'SURFACING_DELIVERED',
      projectId,
      sourceId: 'surfacing-feedback',
      occurredAt: now,
      payload: { projectId, candidateId, type, content, sourceRefs, occurredAt: now },
    });
    return { candidateId, type, content, sourceRefs, deliveredAt: now };
  }

  pending(input: { projectId: string }): SurfacingPendingEntry[] {
    const projectId = requireText(input.projectId, 'project_id_required');
    const entries = new Map<string, SurfacingPendingEntry>();
    for (const row of this.loadRows(projectId)) {
      if (row.eventType === 'SURFACING_DELIVERED') {
        if (row.type && row.candidateId !== undefined) {
          entries.set(row.candidateId, {
            candidateId: row.candidateId,
            type: row.type,
            content: row.content ?? '',
            sourceRefs: row.sourceRefs,
            deliveredAt: row.occurredAt,
          });
        }
      } else if (row.eventType === 'SURFACING_FEEDBACK_RECORDED' && row.candidateId !== undefined) {
        entries.delete(row.candidateId);
      }
    }
    return [...entries.values()];
  }

  resume(input: ResumeSurfacingTypeInput): SurfacingResumeRecord {
    const projectId = requireText(input.projectId, 'project_id_required');
    if (!isType(input.type)) throw feedbackError('invalid_surfacing_feedback_type', String(input.type));
    const now = requireNow(input.now);
    const event = this.events.append({
      streamId: `surfacing-feedback:${projectId}`,
      streamType: 'system',
      eventType: 'SURFACING_TYPE_RESUMED',
      projectId,
      sourceId: 'surfacing-feedback',
      occurredAt: now,
      payload: { projectId, type: input.type, occurredAt: now },
    });
    return { eventId: event.eventId, projectId, type: input.type, occurredAt: now };
  }

  state(input: { projectId: string; now?: number }): SurfacingFeedbackState {
    const projectId = requireText(input.projectId, 'project_id_required');
    const now = requireNow(input.now);
    const types = new Map<SurfacingSource, SurfacingTypeState>(
      SURFACING_FEEDBACK_TYPES.map((type) => [type, emptyTypeState(type)]),
    );
    for (const row of this.loadRows(projectId)) {
      const type = row.type;
      if (!type) continue;
      const entry = types.get(type);
      if (!entry) continue;
      if (row.eventType === 'SURFACING_TYPE_RESUMED') {
        entry.stopped = false;
        entry.stoppedAt = null;
        entry.consecutiveIgnored = 0;
        entry.lastIgnoredAt = null;
        continue;
      }
      if (row.outcome === 'engaged') {
        entry.engagedCount += 1;
        entry.consecutiveIgnored = 0;
        entry.lastIgnoredAt = null;
      } else if (row.outcome === 'ignored') {
        entry.ignoredCount += 1;
        entry.consecutiveIgnored += 1;
        entry.lastIgnoredAt = row.occurredAt;
      } else if (row.outcome === 'stopped') {
        entry.stopped = true;
        entry.stoppedAt = row.occurredAt;
      }
    }
    const out: SurfacingTypeState[] = [];
    for (const entry of types.values()) {
      entry.level = Math.min(
        Math.floor(entry.consecutiveIgnored / SURFACING_FEEDBACK_RULES.ignoredThreshold),
        SURFACING_FEEDBACK_RULES.maxLevel,
      );
      entry.cooldownUntil = entry.level > 0 && entry.lastIgnoredAt !== null
        ? entry.lastIgnoredAt + SURFACING_FEEDBACK_RULES.baseCooldownMs * 2 ** (entry.level - 1)
        : null;
      out.push(entry);
    }
    return {
      projectId,
      now,
      rules: SURFACING_FEEDBACK_RULES,
      types: out,
      stoppedTypes: out.filter((entry) => entry.stopped).map((entry) => entry.type),
    };
  }

  audit(input: { projectId: string }): SurfacingFeedbackAuditEntry[] {
    const projectId = requireText(input.projectId, 'project_id_required');
    return this.loadRows(projectId).filter((row) => row.type !== null).map((row) => ({
      eventId: row.eventId,
      eventType: row.eventType,
      type: row.type!,
      ...(row.candidateId !== undefined ? { candidateId: row.candidateId } : {}),
      ...(row.outcome !== undefined ? { outcome: row.outcome } : {}),
      sourceRefs: row.sourceRefs,
      occurredAt: row.occurredAt,
    }));
  }

  private loadRows(projectId: string): Array<{
    eventId: string;
    eventType: SurfacingFeedbackEventType;
    type: SurfacingSource | null;
    candidateId?: string;
    outcome?: SurfacingFeedbackOutcome;
    content?: string;
    sourceRefs: MemorySourceRef[];
    occurredAt: number;
  }> {
    const rows: Array<{
      eventId: string;
      eventType: SurfacingFeedbackEventType;
      type: SurfacingSource | null;
      candidateId?: string;
      outcome?: SurfacingFeedbackOutcome;
      content?: string;
      sourceRefs: MemorySourceRef[];
      occurredAt: number;
    }> = [];
    const filters = {
      projectId: [projectId],
      eventType: [...SURFACING_FEEDBACK_EVENT_TYPES] as MemoryEvent['eventType'][],
      order: 'asc' as const,
    };
    for (let page = 1; ; page += 1) {
      const result = this.events.queryEvents(page, LEDGER_PAGE_SIZE, filters);
      if (result.records.length === 0) break;
      for (const event of result.records) rows.push(rowOf(event));
      if (rows.length >= result.total) break;
    }
    return rows;
  }
}

function rowOf(event: MemoryEvent): {
  eventId: string;
  eventType: SurfacingFeedbackEventType;
  type: SurfacingSource | null;
  candidateId?: string;
  outcome?: SurfacingFeedbackOutcome;
  content?: string;
  sourceRefs: MemorySourceRef[];
  occurredAt: number;
} {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const type = isType(payload.type) ? payload.type : null;
  const outcome = (SURFACING_FEEDBACK_OUTCOMES as readonly unknown[]).includes(payload.outcome)
    ? payload.outcome as SurfacingFeedbackOutcome
    : undefined;
  return {
    eventId: event.eventId,
    eventType: event.eventType as SurfacingFeedbackEventType,
    type,
    candidateId: typeof payload.candidateId === 'string' ? payload.candidateId : undefined,
    outcome,
    content: typeof payload.content === 'string' ? payload.content : undefined,
    sourceRefs: Array.isArray(payload.sourceRefs) ? payload.sourceRefs as MemorySourceRef[] : [],
    occurredAt: event.occurredAt,
  };
}
