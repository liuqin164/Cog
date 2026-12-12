/**
 * The commitment book (F16 of #193): the promises said out loud, tracked until they close.
 *
 * The fourth compiled book. Its state is the ledger: an `OPENED` row is the promise, a `CLOSED` row
 * is its completion or cancellation, and `SURFACED` / `ASKED` / `DISMISSED` rows are the discipline
 * marks that make "announce once" and "ask once" survive a restart. No table, no column, no
 * migration.
 *
 * Recognition and completion are deterministic (`CommitmentRecognition.ts`); nothing on this path
 * calls a model. `compile` is incremental: it re-derives from the raw turns and appends only the
 * rows that are new, so running it at a turn boundary and again at the DREAMING boundary is safe.
 *
 * The state machine is derived, not written: `dueAt` decides `pending` / `due_soon` / `overdue`
 * against the read's `now`, and a closed row decides `completed` / `cancelled`. That is why a clock
 * alone never appends a row.
 *
 * The written contract is `docs/commitments.md`, held by
 * `__tests__/commitment-book.contract.test.ts`.
 */
import { createHash } from 'node:crypto';

import type { EventStore } from '../store/EventStore.js';
import { localDateFor, resolveTimeZone, zonedTime } from '../utils/LocalDateContext.js';
import type { MemoryEvent, MemorySourceRef } from '../types/index.js';
import {
  COMMITMENT_OWNERS,
  cancellationEvidence,
  completionEvidence,
  recognizeCommitments,
  sharesCommitmentContent,
  type CommitmentConfidence,
  type CommitmentOwner,
} from './CommitmentRecognition.js';

export const COMMITMENT_CONTRACT_VERSION = 1;

/** The life cycle the book exposes. Frozen; `due_soon` and `overdue` are derived from the clock. */
export const COMMITMENT_STATUSES = ['pending', 'due_soon', 'overdue', 'completed', 'cancelled'] as const;
export type CommitmentStatus = (typeof COMMITMENT_STATUSES)[number];

/** The ledger event types this face writes. Frozen. */
export const COMMITMENT_EVENT_TYPES = [
  'COMMITMENT_OPENED',
  'COMMITMENT_CLOSED',
  'COMMITMENT_SURFACED',
  'COMMITMENT_ASKED',
  'COMMITMENT_DISMISSED',
  'COMMITMENT_SNOOZED',
  'COMMITMENT_RESCHEDULED',
  'COMMITMENT_UPDATED',
  'COMMITMENT_SKIPPED',
] as const;
export type CommitmentEventType = (typeof COMMITMENT_EVENT_TYPES)[number];

/** The face's methods. Frozen; adding one is additive, removing or renaming one is not. */
export const COMMITMENT_API_METHODS = [
  'compile',
  'list',
  'surfaceDue',
  'dueForAgent',
  'askOnce',
  'dismiss',
  'snooze',
  'reschedule',
  'complete',
  'cancel',
  'correctContent',
  'correctContentFromText',
  'skipOccurrence',
  'changeRecurrenceFromText',
  'cancelMinuteFromText',
  'completeBatchFromText',
  'cancelBatchFromText',
  'audit',
] as const;

/** `CommitmentEntry`'s field set, frozen by the contract document. */
export const COMMITMENT_ENTRY_FIELDS = [
  'commitmentId',
  'owner',
  'agentId',
  'content',
  'dueAt',
  'dueCondition',
  'status',
  'confidence',
  'sourceRefs',
  'openedAt',
  'surfacedAt',
  'resumeAt',
  'snoozeCount',
  'askedAt',
  'closedAt',
  'version',
] as const;

/** The refusals this face names, frozen. */
export const COMMITMENT_ERROR_CODES = [
  'project_id_required',
  'commitment_id_required',
  'commitment_unknown',
  'commitment_not_surfaced',
  'commitment_snooze_limit',
  'invalid_commitment_evidence',
  'invalid_commitment_resume',
  'invalid_commitment_due',
  'invalid_limit',
] as const;
export type CommitmentErrorCode = (typeof COMMITMENT_ERROR_CODES)[number];

/** How long before a due instant the book calls it `due_soon`. Frozen. */
export const COMMITMENT_DUE_SOON_MS = 24 * 60 * 60 * 1000;
export const COMMITMENT_DEFAULT_LIMIT = 20;
export const COMMITMENT_MAX_LIMIT = 100;
/** Snoozes allowed per promise per original due instant. Frozen by the document. */
export const COMMITMENT_MAX_SNOOZES = 3;

export interface CommitmentEntry {
  commitmentId: string;
  owner: CommitmentOwner;
  /** The agent whose turn made an `agent` promise; absent when the ledger did not name one. */
  agentId?: string;
  content: string;
  dueAt?: number;
  dueCondition?: string;
  status: CommitmentStatus;
  confidence: CommitmentConfidence;
  sourceRefs: MemorySourceRef[];
  openedAt: number;
  surfacedAt?: number;
  /** The instant a snoozed promise may be announced again; absent when it is not snoozed. */
  resumeAt?: number;
  /** Snoozes recorded against this promise's original due instant. */
  snoozeCount: number;
  askedAt?: number;
  closedAt?: number;
  version: number;
}

export interface CommitmentCompileInput {
  projectId: string;
  now?: number;
}

export interface CommitmentCompileResult {
  projectId: string;
  /** Rows appended this pass: a promise opened, a promise closed. */
  opened: number;
  closed: number;
  entries: number;
  compiledAt: number;
}

export interface CommitmentListInput {
  projectId: string;
  owner?: CommitmentOwner;
  statuses?: CommitmentStatus[];
  limit?: number;
  now?: number;
}

export interface CommitmentSurfacing {
  commitmentId: string;
  owner: CommitmentOwner;
  content: string;
  status: 'due_soon' | 'overdue';
  dueAt: number;
  reason: string;
  sourceRefs: MemorySourceRef[];
}

export interface CommitmentQuestion {
  commitmentId: string;
  question: string;
  sourceRefs: MemorySourceRef[];
}

export interface CommitmentAuditEntry {
  commitmentId: string;
  eventType: CommitmentEventType;
  payload: Record<string, unknown>;
  occurredAt: number;
}

export interface CommitmentBookPorts {
  events: EventStore;
}

interface BasePromise {
  commitmentId: string;
  owner: CommitmentOwner;
  agentId?: string;
  content: string;
  dueAt?: number;
  dueCondition?: string;
  recurrenceDays?: number;
  recurrenceMonths?: number;
  recurrenceYears?: number;
  recurrenceMonth?: number;
  recurrenceDay?: number;
  parentCommitmentId?: string;
  leadMs?: number;
  relativeMinutes?: boolean;
  confidence: CommitmentConfidence;
  sourceRefs: MemorySourceRef[];
  openedAt: number;
}

interface StoredCommitment {
  base?: BasePromise;
  closed?: { status: 'completed' | 'cancelled'; at: number; sourceRefs: MemorySourceRef[] };
  /** A later owner-confirmed due instant that overrides the opening turn's due. */
  dueOverride?: number;
  contentOverride?: string;
  lastCompletionAt?: number;
  surfacedDueKey?: number;
  surfacedAt?: number;
  resumeAt?: number;
  snoozeCount: number;
  askedAt?: number;
  dismissedDueKey?: number;
  version: number;
}

interface DerivedCommitment extends BasePromise {
  closed?: { status: 'completed' | 'cancelled'; at: number; sourceRefs: MemorySourceRef[] };
  ambiguousEvidenceEventId?: string;
}

const BARE_COMPLETION = /^(?:我\s*)?(?:已经|早就|刚刚|终于)?\s*(?:做完了|搞定了|完成了|弄完了|好了|交了|发了|办好了)\s*[。.!！]?$|^I(?:'m| am|'ve| have)?\s*(?:done|finished)\s*[.!]?$/iu;
const MAX_TIME = 8_640_000_000_000_000;
const LEDGER_PAGE_SIZE = 500;
const RAW_EVENT_WINDOW = 4000;

function normalizedPromise(text: string): string {
  return text
    .replace(/(?:大后天|后天|明天|今天|今晚|下周|下个月|这周|本周|月底|上午|下午|晚上|\d{1,2}[:：]\d{2}|\d+\s*点|记得|啊|吧|呢|我|你|他|她|给|把|要|前|之前)/gu, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function longestCommonSubstring(left: string, right: string): number {
  let best = 0;
  const previous = new Array<number>(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = 0;
    for (let j = 1; j <= right.length; j += 1) {
      const saved = previous[j]!;
      if (left[i - 1] === right[j - 1]) {
        previous[j] = diagonal + 1;
        if (previous[j]! > best) best = previous[j]!;
      } else previous[j] = 0;
      diagonal = saved;
    }
  }
  return best;
}

function samePromiseContent(left: string, right: string): boolean {
  const a = normalizedPromise(left);
  const b = normalizedPromise(right);
  if (a === '' || b === '') return false;
  return a === b || longestCommonSubstring(a, b) >= Math.min(a.length, b.length) - 1;
}

function commitmentError(code: CommitmentErrorCode, detail?: string): Error {
  return new Error(detail ? `${code}: ${detail}` : code);
}

function requiredText(value: string | undefined, code: CommitmentErrorCode): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) throw commitmentError(code);
  return trimmed;
}

function commitmentIdOf(projectId: string, eventId: string, index: number): string {
  const digest = createHash('sha256').update(`${projectId}\u0000${eventId}\u0000${index}`).digest('hex').slice(0, 20);
  return `commitment-${digest}`;
}

function refOf(event: MemoryEvent): MemorySourceRef {
  return {
    eventId: event.eventId,
    eventType: event.rawEventType || event.eventType,
    sourceId: event.sourceId,
    role: event.role,
    threadId: event.threadId,
    sessionId: event.sessionId,
    turnId: event.turnId,
    threadSeq: event.threadSeq,
    turnSeq: event.turnSeq,
    eventOrdinal: event.eventOrdinal,
  };
}

function uniqRefs(refs: MemorySourceRef[]): MemorySourceRef[] {
  const seen = new Set<string>();
  const out: MemorySourceRef[] = [];
  for (const ref of refs) {
    if (!ref.eventId || seen.has(ref.eventId)) continue;
    seen.add(ref.eventId);
    out.push(ref);
    if (out.length >= 16) break;
  }
  return out;
}

function textOf(event: MemoryEvent): string {
  const text = (event.payload as { text?: unknown } | undefined)?.text;
  return typeof text === 'string' ? text : '';
}

function metadataOf(event: MemoryEvent): Record<string, unknown> {
  const metadata = (event.payload as { metadata?: unknown } | undefined)?.metadata;
  return metadata && typeof metadata === 'object' ? metadata as Record<string, unknown> : {};
}

/** The agent a turn belongs to, when the ledger named one. */
function agentIdOf(event: MemoryEvent): string | undefined {
  const named = metadataOf(event).sourceAgent;
  if (typeof named === 'string' && named.trim()) return named.trim();
  const sourceId = event.sourceId ?? '';
  const match = /^([A-Za-z][\w-]*):/.exec(sourceId);
  return match?.[1];
}

function isOwner(value: unknown): value is CommitmentOwner {
  return (COMMITMENT_OWNERS as readonly string[]).includes(String(value));
}

function isOpenStatus(status: CommitmentStatus): status is 'pending' | 'due_soon' | 'overdue' {
  return status === 'pending' || status === 'due_soon' || status === 'overdue';
}

/** The occurrence a mark applies to: the original due instant, or the latest snooze resume. */
function addMonthsClamped(timestamp: number, months: number, anchor: number | undefined, zone: string): number {
  const [year, month, day] = localDateFor(timestamp, zone).split('-').map(Number) as [number, number, number];
  const monthIndex = month - 1 + months;
  const nextYear = year + Math.floor(monthIndex / 12);
  const nextMonth = ((monthIndex % 12) + 12) % 12;
  const last = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  const timeOfDayMs = timestamp - zonedTime(year, month, day, 0, 0, zone);
  return zonedTime(nextYear, nextMonth + 1, Math.min(anchor ?? day, last), 0, 0, zone) + timeOfDayMs;
}

function addYearsClamped(timestamp: number, years: number, anchorMonth: number | undefined, anchorDay: number | undefined, zone: string): number {
  const [year, month, day] = localDateFor(timestamp, zone).split('-').map(Number) as [number, number, number];
  const nextYear = year + years;
  const nextMonth = anchorMonth ?? month;
  const last = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const timeOfDayMs = timestamp - zonedTime(year, month, day, 0, 0, zone);
  return zonedTime(nextYear, nextMonth, Math.min(anchorDay ?? day, last), 0, 0, zone) + timeOfDayMs;
}

function nextRecurrence(timestamp: number, days: number | undefined, months: number | undefined, years: number | undefined, anchorMonth: number | undefined, anchorDay: number | undefined, now: number, zone: string): number {
  if (years && years > 0) {
    let next = timestamp;
    do { next = addYearsClamped(next, years, anchorMonth, anchorDay, zone); } while (next <= now);
    return next;
  }
  if (months && months > 0) {
    let next = timestamp;
    do { next = addMonthsClamped(next, months, anchorDay, zone); } while (next <= now);
    return next;
  }
  let next = timestamp + (days ?? 1) * 86_400_000;
  while (next <= now) next += (days ?? 1) * 86_400_000;
  return next;
}

function occurrenceKeyOf(state: StoredCommitment, dueAt: number | undefined): number {
  return state.resumeAt ?? dueAt ?? 0;
}

function dueAtOf(state: StoredCommitment): number | undefined {
  return state.dueOverride ?? state.base?.dueAt;
}

function statusOf(state: StoredCommitment, now: number): CommitmentStatus | null {
  const base = state.base;
  if (!base) return null;
  if (state.closed) return state.closed.status;
  const dueAt = dueAtOf(state);
  if (dueAt === undefined) return 'pending';
  if (now > dueAt) return 'overdue';
  if (now >= dueAt - COMMITMENT_DUE_SOON_MS) return 'due_soon';
  return 'pending';
}

function toEntry(state: StoredCommitment, now: number): CommitmentEntry | null {
  const base = state.base;
  const status = statusOf(state, now);
  if (!base || !status) return null;
  return {
    commitmentId: base.commitmentId,
    owner: base.owner,
    agentId: base.agentId,
    content: state.contentOverride ?? base.content,
    dueAt: dueAtOf(state),
    dueCondition: base.dueCondition,
    status,
    confidence: base.confidence,
    // A closed entry carries the evidence that closed it, not only the turn that opened it.
    sourceRefs: [...(state.closed?.sourceRefs ?? base.sourceRefs)],
    openedAt: base.openedAt,
    surfacedAt: state.surfacedAt,
    resumeAt: state.resumeAt,
    snoozeCount: state.snoozeCount,
    askedAt: state.askedAt,
    closedAt: state.closed?.at,
    version: state.version,
  };
}

/** A promise is completed by its own speaker, or by a report naming the third party. */
function ownerMatches(owner: CommitmentOwner, event: MemoryEvent): boolean {
  const role = event.role;
  if (owner === 'user') return role === 'user';
  if (owner === 'agent') return role === 'assistant' || role === 'agent';
  return role === 'other' || role === 'user' || role === 'assistant';
}

export class CommitmentBook {
  private readonly events: EventStore;

  constructor(ports: CommitmentBookPorts) {
    this.events = ports.events;
  }

  /**
   * Incremental maintenance: re-derive from the raw turns and append only what is new. Called at a
   * turn boundary and at the DREAMING boundary alike; the second call with no new evidence is a
   * no-op.
   */
  compile(input: CommitmentCompileInput): CommitmentCompileResult {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const stored = this.states(projectId);
    const derived = this.derive(projectId, stored);
    let opened = 0;
    let closed = 0;
    const openPromises = [...stored.values()]
      .filter((state) => state.base && !state.closed)
      .map((state) => state.base!);
    for (const promise of derived) {
      let state = stored.get(promise.commitmentId);
      if (!state?.base) {
        const duplicate = promise.owner === 'user' && promise.dueAt !== undefined && openPromises.some((existing) => existing.owner === 'user'
          && existing.dueAt === promise.dueAt
          && samePromiseContent(existing.content, promise.content));
        if (duplicate) continue;
        this.appendOpened(projectId, promise, now);
        state = { base: promise, version: 1, snoozeCount: 0 };
        stored.set(promise.commitmentId, state);
        openPromises.push(promise);
        opened += 1;
      }
      if (promise.closed && !state?.closed) {
        const months = promise.recurrenceMonths;
        const days = promise.recurrenceDays;
        if (promise.closed.status === 'completed' && ((days && days > 0) || (months && months > 0) || (promise.recurrenceYears && promise.recurrenceYears > 0)) && promise.owner === 'user' && state?.base) {
          if (state.lastCompletionAt === promise.closed.at) continue;
          const next = nextRecurrence(state.dueOverride ?? promise.dueAt ?? now, days, months, promise.recurrenceYears, promise.recurrenceMonth, promise.recurrenceDay, now, resolveTimeZone(this.events.getProjectTimeZone()));
          this.appendMark(projectId, promise.commitmentId, 'COMMITMENT_UPDATED', { dueAt: next, occurrenceCompleted: true, completionAt: promise.closed.at, evidenceEventId: promise.closed.sourceRefs[promise.closed.sourceRefs.length - 1]?.eventId, at: now }, now);
          state.dueOverride = next;
          state.lastCompletionAt = promise.closed.at;
          state.resumeAt = undefined;
          state.surfacedDueKey = undefined;
          state.dismissedDueKey = undefined;
          state.version += 1;
        } else {
          this.appendClosed(projectId, promise, promise.closed, now);
          closed += 1;
        }
      }
    }
    return { projectId, opened, closed, entries: derived.length, compiledAt: now };
  }

  /** The visible book. `statuses` filters the derived status, not a stored one. */
  list(input: CommitmentListInput): CommitmentEntry[] {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const limit = this.limitOf(input.limit);
    const wanted = input.statuses ? new Set(input.statuses) : null;
    return this.entries(projectId, now)
      .filter((entry) => input.owner === undefined || entry.owner === input.owner)
      .filter((entry) => wanted === null || wanted.has(entry.status))
      .slice(0, limit);
  }

  /**
   * The commitments whose instant has arrived, announced once per due occurrence. This is a pull
   * query with one write: the `SURFACED` row is what makes a second query silent, so the once-only
   * rule survives a restart. Dismissing a reminder silences that occurrence too (F7's feedback
   * loop, read here as a book mark until F7 lands); a snooze moves the occurrence to its resume
   * instant, so nothing is handed out before it.
   */
  surfaceDue(input: { projectId: string; owner?: CommitmentOwner; now?: number; limit?: number }): CommitmentSurfacing[] {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const limit = this.limitOf(input.limit);
    const out: CommitmentSurfacing[] = [];
    const candidates: Array<{ commitmentId: string; state: StoredCommitment; entry: CommitmentEntry & { status: 'due_soon' | 'overdue' }; dueKey: number }> = [];
    for (const [commitmentId, state] of this.states(projectId)) {
      const entry = toEntry(state, now);
      if (!entry || !isOpenStatus(entry.status)) continue;
      if (entry.status !== 'due_soon' && entry.status !== 'overdue') continue;
      if (input.owner !== undefined && entry.owner !== input.owner) continue;
      // A snooze moves the occurrence to its resume instant; nothing is handed out before it.
      if (state.resumeAt !== undefined && now < state.resumeAt) continue;
      if (state.base?.relativeMinutes && now < entry.dueAt!) continue;
      const dueKey = occurrenceKeyOf(state, entry.dueAt);
      if (state.surfacedDueKey === dueKey || state.dismissedDueKey === dueKey) continue;
      candidates.push({ commitmentId, state, entry: entry as CommitmentEntry & { status: 'due_soon' | 'overdue' }, dueKey });
    }
    candidates.sort((left, right) => (left.entry.dueAt ?? 0) - (right.entry.dueAt ?? 0));
    for (const { commitmentId, state, entry, dueKey } of candidates) {
      this.appendMark(projectId, commitmentId, 'COMMITMENT_SURFACED', { dueKey, at: now }, now);
      state.surfacedDueKey = dueKey;
      state.surfacedAt = now;
      out.push({
        commitmentId,
        owner: entry.owner,
        content: entry.content,
        status: entry.status,
        dueAt: entry.dueAt!,
        reason: `due:${entry.status}:${entry.dueAt}`,
        sourceRefs: entry.sourceRefs,
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * The agent's own due promises, for its wake assembly. A pure read: the session face consumes it
   * through F14's open-loop port, and reading the wake context must not consume the announce-once
   * mark. A snoozed promise stays out of the assembly until its resume instant.
   */
  dueForAgent(input: { projectId: string; agentId?: string; owner?: CommitmentOwner; now?: number; limit?: number }): CommitmentEntry[] {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const owner = input.owner ?? 'agent';
    const limit = this.limitOf(input.limit);
    const states = this.states(projectId);
    return this.entries(projectId, now)
      .filter((entry) => entry.owner === owner && isOpenStatus(entry.status) && entry.dueAt !== undefined)
      // A promise whose ledger names no agent is the single-agent case and stays visible; a named
      // one wakes only the agent that made it.
      .filter((entry) => !input.agentId || !entry.agentId || entry.agentId === input.agentId)
      .filter((entry) => {
        const state = states.get(entry.commitmentId);
        if (!state) return true;
        if (state.resumeAt !== undefined && now < state.resumeAt) return false;
        if (state.base?.relativeMinutes && entry.dueAt !== undefined && now < entry.dueAt) return false;
        return state.dismissedDueKey !== occurrenceKeyOf(state, entry.dueAt);
      })
      .slice(0, limit);
  }

  /**
   * Ambiguous completion evidence gets exactly one question, ever. The `ASKED` row is the mark;
   * a second call returns nothing for that promise.
   */
  askOnce(input: { projectId: string; now?: number; limit?: number }): CommitmentQuestion[] {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const limit = this.limitOf(input.limit);
    const states = this.states(projectId);
    const out: CommitmentQuestion[] = [];
    for (const promise of this.derive(projectId)) {
      if (!promise.ambiguousEvidenceEventId || promise.closed) continue;
      const state = states.get(promise.commitmentId);
      if (!state?.base || state.closed || state.askedAt !== undefined) continue;
      const question = `「${promise.content}」这件事完成了吗？`;
      this.appendMark(projectId, promise.commitmentId, 'COMMITMENT_ASKED', { question, at: now }, now);
      state.askedAt = now;
      out.push({ commitmentId: promise.commitmentId, question, sourceRefs: promise.sourceRefs });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Silence one reminder for its current due instant. It stays in the book. */
  dismiss(input: { projectId: string; commitmentId: string; now?: number }): CommitmentEntry {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', commitmentId);
    this.appendMark(projectId, commitmentId, 'COMMITMENT_DISMISSED', {
      dueKey: occurrenceKeyOf(state, entry.dueAt),
      at: now,
    }, now);
    return entry;
  }

  /**
   * Defer an announced promise to the caller's `resumeAt`. The caller (the companion model, after
   * reading the conversation) chooses the instant; the book does not parse deferral language and
   * does not choose a default. The promise stays open; the snooze mark only moves the occurrence.
   * A fourth snooze against the same original due instant is refused.
   */
  snooze(input: {
    projectId: string;
    commitmentId: string;
    resumeAt: number;
    reason?: string;
    now?: number;
  }): CommitmentEntry {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', commitmentId);
    if (state.closed) return entry;
    if (state.surfacedAt === undefined) throw commitmentError('commitment_not_surfaced', commitmentId);
    if (state.snoozeCount >= COMMITMENT_MAX_SNOOZES) {
      throw commitmentError('commitment_snooze_limit', commitmentId);
    }
    if (!Number.isFinite(input.resumeAt) || input.resumeAt <= now) {
      throw commitmentError('invalid_commitment_resume', String(input.resumeAt));
    }
    const resumeAt = input.resumeAt;
    this.appendMark(projectId, commitmentId, 'COMMITMENT_SNOOZED', {
      dueKey: entry.dueAt ?? 0,
      resumeAt,
      ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
      at: now,
    }, now);
    state.resumeAt = resumeAt;
    state.snoozeCount += 1;
    return toEntry(state, now)!;
  }

  correctContent(input: { projectId: string; commitmentId: string; content: string; evidenceEventId: string; now?: number }): CommitmentEntry {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const content = requiredText(input.content, 'invalid_commitment_evidence');
    const evidence = this.events.getEvent(input.evidenceEventId);
    if (!evidence || (evidence.projectId ?? '') !== projectId) throw commitmentError('invalid_commitment_evidence', input.evidenceEventId);
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', commitmentId);
    this.appendMark(projectId, commitmentId, 'COMMITMENT_UPDATED', { content, evidenceEventId: evidence.eventId, at: now }, now);
    state.contentOverride = content;
    state.version += 1;
    return toEntry(state, now)!;
  }

  correctContentFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'corrected' | 'ambiguous' | 'none'; entry?: CommitmentEntry; from?: string; to?: string } {
    const projectId = requiredText(input.projectId, 'project_id_required');
    if (/(?:时间|日期).{0,10}(?:改成|改为|改到)/u.test(input.text)) return { status: 'none' };
    const match = /([^\s，。！？]{1,20}?)(?:改成|改为|改到)([^\s，。！？]{1,40})/u.exec(input.text);
    if (!match) return { status: 'none' };
    const parts = match[1]!.split(/[里的]/u);
    const from = (parts[parts.length - 1] ?? '').replace(/^(?:把|将)/u, '').replace(/^(?:刚才|刚刚|上一条|那条|这条|这个|那个|承诺|记录|条目)+/u, '').trim();
    const to = match[2]!.trim();
    if (!from || !to) return { status: 'none' };
    if (/^(?:大后天|后天|明天|今天|今晚|下周|下个?月|这周|本周|月底|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|中午|晚上|凌晨|早上|\d{1,2}[:：]\d{2}|[\d一二三四五六七八九十两]{1,3}\s*点)/u.test(to)) return { status: 'none' };
    const now = input.now ?? Date.now();
    const matches = this.entries(projectId, now).filter((entry) => isOpenStatus(entry.status) && entry.content.includes(from));
    if (matches.length === 0) return { status: 'none' };
    if (matches.length > 1) return { status: 'ambiguous', from, to };
    const content = matches[0]!.content.replace(from, to);
    return { status: 'corrected', entry: this.correctContent({ projectId, commitmentId: matches[0]!.commitmentId, content, evidenceEventId: input.evidenceEventId, now }) };
  }

  completeBatchFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'completed' | 'ambiguous' | 'none' } {
    const projectId = requiredText(input.projectId, 'project_id_required');
    if (/[？?]/u.test(input.text) || /(?:吗|呢|么)\s*[。.!！]?\s*$/u.test(input.text)) return { status: 'none' };
    if (/(?:明天|后天|下周|下个月|今晚|待会|稍后|会|要|将).*(?:做|交|完成|办|搞定)/u.test(input.text)) return { status: 'none' };
    if (!/(?:这两件|两件|三件|全部|都).*(?:做完|完成|办完|搞定|交了)|(?:做完|完成|办完|搞定).*(?:两件|都|全部)/u.test(input.text)) return { status: 'none' };
    const open = [...this.states(projectId).values()].filter((state) => state.base && !state.closed);
    if (open.length === 0) return { status: 'none' };
    if (open.length > 2) return { status: 'ambiguous' };
    const now = input.now ?? Date.now();
    for (const state of open) this.complete({ projectId, commitmentId: state.base!.commitmentId, evidenceEventId: input.evidenceEventId, now });
    return { status: 'completed' };
  }

  cancelBatchFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'cancelled' | 'ambiguous' | 'none' } {
    const projectId = requiredText(input.projectId, 'project_id_required');
    if (/[？?]/u.test(input.text) || /(?:吗|呢|么)\s*[。.!！]?\s*$/u.test(input.text)) return { status: 'none' };
    if (/(?:如果|要是|假如|万一|倘若|明天|后天|下周|下个月|今晚|待会|稍后|会|要|将)/u.test(input.text)) return { status: 'none' };
    if (!/(?:这两件|两件|三件|全部|都).*(?:不用做|不用了|取消|别做|不做了)/u.test(input.text)) return { status: 'none' };
    const open = [...this.states(projectId).values()].filter((state) => state.base && !state.closed);
    if (open.length === 0) return { status: 'none' };
    if (open.length > 2) return { status: 'ambiguous' };
    const now = input.now ?? Date.now();
    for (const state of open) this.cancel({ projectId, commitmentId: state.base!.commitmentId, evidenceEventId: input.evidenceEventId, now });
    return { status: 'cancelled' };
  }

  skipOccurrence(input: { projectId: string; commitmentId: string; evidenceEventId: string; now?: number }): CommitmentEntry {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const now = input.now ?? Date.now();
    const evidence = this.events.getEvent(input.evidenceEventId);
    if (!evidence || (evidence.projectId ?? '') !== projectId) throw commitmentError('invalid_commitment_evidence', input.evidenceEventId);
    const state = this.states(projectId).get(commitmentId);
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', commitmentId);
    if (state.closed) return entry;
    const days = state.base?.recurrenceDays;
    const months = state.base?.recurrenceMonths;
    const years = state.base?.recurrenceYears;
    if (!days && !months && !years) return entry;
    const dueKey = occurrenceKeyOf(state, entry.dueAt);
    const next = nextRecurrence(entry.dueAt ?? now, days, months, state.base?.recurrenceYears, state.base?.recurrenceMonth, state.base?.recurrenceDay, now, resolveTimeZone(this.events.getProjectTimeZone()));
    this.appendMark(projectId, commitmentId, 'COMMITMENT_SKIPPED', { dueKey, dueAt: next, evidenceEventId: evidence.eventId, at: now }, now);
    state.dueOverride = next;
    state.resumeAt = undefined;
    state.surfacedDueKey = undefined;
    state.dismissedDueKey = undefined;
    state.version += 1;
    return toEntry(state, now)!;
  }

  changeRecurrenceFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'skipped' | 'cancelled' | 'ambiguous' | 'none' } {
    const projectId = requiredText(input.projectId, 'project_id_required');
    if (!/(取消|不开了|不进行|停办|停掉|别开了|不交了|不付了|不再交|不再付|不续了)/u.test(input.text)) return { status: 'none' };
    const states = this.states(projectId);
    const matches = [...states.values()].filter((state) => state.base && !state.closed && ((state.base.recurrenceDays ?? 0) > 0 || (state.base.recurrenceMonths ?? 0) > 0 || (state.base.recurrenceYears ?? 0) > 0) && sharesCommitmentContent(state.base.content, input.text));
    if (matches.length === 0) return { status: 'none' };
    if (matches.length > 1) return { status: 'ambiguous' };
    const commitmentId = matches[0]!.base!.commitmentId;
    const now = input.now ?? Date.now();
    if (/(以后都不|以后不|再也不|全部取消|以后都别|永久取消|彻底取消|系列取消)/u.test(input.text)) {
      this.cancel({ projectId, commitmentId, evidenceEventId: input.evidenceEventId, now });
      return { status: 'cancelled' };
    }
    this.skipOccurrence({ projectId, commitmentId, evidenceEventId: input.evidenceEventId, now });
    return { status: 'skipped' };
  }

  cancelMinuteFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'cancelled' | 'ambiguous' | 'none' } {
    const projectId = requiredText(input.projectId, 'project_id_required');
    if (!/(?:不用|不要|别|无需)(?:再)?提醒/u.test(input.text)) return { status: 'none' };
    const target = (/(?:不用|不要|别|无需)(?:再)?提醒(?:我)?\s*([^，,。！!；;\s]*)/u.exec(input.text)?.[1] ?? '').replace(/[了。！!\s]/gu, '').trim();
    let matches = [...this.states(projectId).values()].filter((state) => state.base && !state.closed && state.base.relativeMinutes === true);
    if (target) matches = matches.filter((state) => state.base!.content.includes(target));
    if (matches.length === 0) return { status: 'none' };
    if (matches.length > 1) return { status: 'ambiguous' };
    this.cancel({ projectId, commitmentId: matches[0]!.base!.commitmentId, evidenceEventId: input.evidenceEventId, now: input.now });
    return { status: 'cancelled' };
  }

  /**
   * Change a promise's due instant on the owner's explicit instruction. This is not a snooze: the
   * occurrence itself moves, so status and every later reminder use the new instant. The correction
   * is an appended row, the opening row is untouched, and the change survives restart.
   */
  reschedule(input: {
    projectId: string;
    commitmentId: string;
    dueAt: number;
    reason?: string;
    now?: number;
  }): CommitmentEntry {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', commitmentId);
    if (state.closed) return entry;
    if (!Number.isFinite(input.dueAt) || input.dueAt <= 0) {
      throw commitmentError('invalid_commitment_due', String(input.dueAt));
    }
    const version = state.version + 1;
    this.appendMark(projectId, commitmentId, 'COMMITMENT_RESCHEDULED', {
      dueAt: input.dueAt,
      ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
      at: now,
      version,
    }, now);
    state.dueOverride = input.dueAt;
    state.resumeAt = undefined;
    state.surfacedDueKey = undefined;
    state.dismissedDueKey = undefined;
    state.version = version;
    for (const child of this.states(projectId).values()) {
      const leadMs = child.base?.leadMs;
      if (!child.base || child.closed || child.base.parentCommitmentId !== commitmentId || leadMs === undefined) continue;
      const childDue = input.dueAt - leadMs;
      this.appendMark(projectId, child.base.commitmentId, 'COMMITMENT_UPDATED', { dueAt: childDue, at: now }, now);
      child.dueOverride = childDue;
      child.resumeAt = undefined;
      child.surfacedDueKey = undefined;
      child.dismissedDueKey = undefined;
      child.version += 1;
    }
    return toEntry(state, now)!;
  }

  /** Completion by the owner's word or by a recorded artifact. The evidence must be a real event. */
  complete(input: { projectId: string; commitmentId: string; evidenceEventId: string; now?: number }): CommitmentEntry {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(requiredText(input.commitmentId, 'commitment_id_required'));
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', input.commitmentId);
    if (state.closed) return entry;
    const days = state.base?.recurrenceDays;
    const months = state.base?.recurrenceMonths;
    const years = state.base?.recurrenceYears;
    if ((days && days > 0) || (months && months > 0) || (years && years > 0)) {
      const evidence = this.events.getEvent(input.evidenceEventId);
      if (!evidence || (evidence.projectId ?? '') !== projectId) throw commitmentError('invalid_commitment_evidence', input.evidenceEventId);
      const next = nextRecurrence(dueAtOf(state) ?? now, days, months, state.base?.recurrenceYears, state.base?.recurrenceMonth, state.base?.recurrenceDay, now, resolveTimeZone(this.events.getProjectTimeZone()));
      this.appendMark(projectId, state.base!.commitmentId, 'COMMITMENT_UPDATED', { dueAt: next, occurrenceCompleted: true, completionAt: evidence.occurredAt, evidenceEventId: evidence.eventId, at: now }, now);
      state.lastCompletionAt = evidence.occurredAt;
      state.dueOverride = next;
      state.resumeAt = undefined;
      state.surfacedDueKey = undefined;
      state.dismissedDueKey = undefined;
      state.version += 1;
      return toEntry(state, now)!;
    }
    return this.close(input, 'completed');
  }

  /** Cancellation by the owner. Goes through the same closed state as completion. */
  cancel(input: { projectId: string; commitmentId: string; evidenceEventId: string; now?: number }): CommitmentEntry {
    return this.close(input, 'cancelled');
  }

  /** Every commitment row for the project, oldest first. */
  audit(input: { projectId: string; commitmentId?: string }): CommitmentAuditEntry[] {
    const projectId = requiredText(input.projectId, 'project_id_required');
    return this.loadProjectRows(projectId)
      .filter((row) => input.commitmentId === undefined || row.payload.commitmentId === input.commitmentId)
      .map((row) => ({
        commitmentId: String(row.payload.commitmentId ?? ''),
        eventType: row.event.eventType as CommitmentEventType,
        payload: row.payload,
        occurredAt: row.event.occurredAt,
      }));
  }

  private close(
    input: { projectId: string; commitmentId: string; evidenceEventId: string; now?: number },
    status: 'completed' | 'cancelled',
  ): CommitmentEntry {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const evidenceEventId = requiredText(input.evidenceEventId, 'invalid_commitment_evidence');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    if (!state?.base) throw commitmentError('commitment_unknown', commitmentId);
    const evidence = this.events.getEvent(evidenceEventId);
    if (!evidence || (evidence.projectId ?? '') !== projectId) {
      throw commitmentError('invalid_commitment_evidence', evidenceEventId);
    }
    if (state.closed) return toEntry(state, now)!;
    this.appendClosed(projectId, state.base, {
      status,
      at: now,
      sourceRefs: uniqRefs([...state.base.sourceRefs, refOf(evidence)]),
    }, now);
    state.closed = { status, at: now, sourceRefs: uniqRefs([...state.base.sourceRefs, refOf(evidence)]) };
    state.version += 1;
    return toEntry(state, now)!;
  }

  private entries(projectId: string, now: number): CommitmentEntry[] {
    const out: CommitmentEntry[] = [];
    for (const state of this.states(projectId).values()) {
      const entry = toEntry(state, now);
      if (entry) out.push(entry);
    }
    return out.sort((a, b) => (a.dueAt ?? MAX_TIME) - (b.dueAt ?? MAX_TIME) || b.openedAt - a.openedAt);
  }

  /**
   * Re-derive the book from the raw turns, in order. Closing is evaluated before opening, so a turn
   * that reports a finished promise cannot also be read as its opening.
   */
  private derive(projectId: string, stored: Map<string, StoredCommitment> = new Map()): DerivedCommitment[] {
    const derived: DerivedCommitment[] = [];
    const byId = new Map<string, DerivedCommitment>();
    for (const state of stored.values()) {
      if (!state.base || state.closed) continue;
      derived.push(state.base);
      byId.set(state.base.commitmentId, state.base);
    }
    for (const event of this.messageEvents(projectId)) {
      const text = textOf(event).trim();
      if (!text) continue;
      let matchedCompletion = false;
      for (const clause of text.split(/[，,。;；]/u).map((part) => part.trim()).filter(Boolean)) {
        const completion = completionEvidence(clause);
        const cancellation = cancellationEvidence(clause);
        if (!completion && !cancellation) continue;
        for (const promise of derived) {
          const recurring = (promise.recurrenceDays ?? 0) > 0 || (promise.recurrenceMonths ?? 0) > 0 || (promise.recurrenceYears ?? 0) > 0;
          if ((promise.closed && !recurring) || !ownerMatches(promise.owner, event)) continue;
          const shared = sharesCommitmentContent(promise.content, clause) || (/会议/u.test(clause) && /开会/u.test(promise.content)) || (/开会/u.test(clause) && /会议/u.test(promise.content));
          if (!shared) continue;
          const seriesCancel = /(?:以后都不|以后不|再也不|全部取消|以后都别|永久取消|彻底取消|系列取消)/u.test(clause);
          if (cancellation && (!recurring || seriesCancel)) {
            promise.closed = {
              status: 'cancelled',
              at: event.occurredAt,
              sourceRefs: uniqRefs([...promise.sourceRefs, refOf(event)]),
            };
          } else if (completion === 'completed') {
            promise.closed = {
              status: 'completed',
              at: event.occurredAt,
              sourceRefs: uniqRefs([...promise.sourceRefs, refOf(event)]),
            };
            matchedCompletion = true;
          } else if (!promise.closed) {
            promise.ambiguousEvidenceEventId = event.eventId;
          }
        }
      }
      if (!matchedCompletion && BARE_COMPLETION.test(text.trim())) {
        const candidates = derived.filter((promise) => !promise.closed
          && ownerMatches(promise.owner, event)
          && stored.get(promise.commitmentId)?.surfacedAt !== undefined
          && event.occurredAt - stored.get(promise.commitmentId)!.surfacedAt! >= 0
          && event.occurredAt - stored.get(promise.commitmentId)!.surfacedAt! <= 24 * 60 * 60 * 1000);
        if (candidates.length === 1) {
          candidates[0]!.closed = {
            status: 'completed',
            at: event.occurredAt,
            sourceRefs: uniqRefs([...candidates[0]!.sourceRefs, refOf(event)]),
          };
        }
      }
      const completes = metadataOf(event).completesCommitment;
      if (typeof completes === 'string') {
        const target = byId.get(completes);
        if (target && !target.closed) {
          target.closed = {
            status: 'completed',
            at: event.occurredAt,
            sourceRefs: uniqRefs([...target.sourceRefs, refOf(event)]),
          };
        }
      }
      const signals = recognizeCommitments({ text, role: event.role ?? 'user', occurredAt: event.occurredAt, timeZone: this.events.getProjectTimeZone() });
      signals.forEach((signal, index) => {
        const commitmentId = commitmentIdOf(projectId, event.eventId, index);
        if (byId.has(commitmentId)) return;
        const promise: DerivedCommitment = {
          commitmentId,
          owner: signal.owner,
          agentId: signal.owner === 'agent' ? agentIdOf(event) : undefined,
          content: signal.content,
          dueAt: signal.dueAt,
          dueCondition: signal.dueCondition,
          recurrenceDays: signal.recurrenceDays,
          recurrenceMonths: signal.recurrenceMonths,
          recurrenceYears: signal.recurrenceYears,
          recurrenceMonth: signal.recurrenceMonth,
          recurrenceDay: signal.recurrenceDay,
          relativeMinutes: signal.relativeMinutes,
          parentCommitmentId: typeof signal.leadFor === 'number' ? commitmentIdOf(projectId, event.eventId, signal.leadFor) : undefined,
          leadMs: signal.leadMs,
          confidence: signal.confidence,
          sourceRefs: [refOf(event)],
          openedAt: event.occurredAt,
        };
        derived.push(promise);
        byId.set(commitmentId, promise);
      });
    }
    return derived;
  }

  private messageEvents(projectId: string): MemoryEvent[] {
    const out: MemoryEvent[] = [];
    const filters = { projectId: [projectId], eventType: ['RAW_EVENT_RECORDED' as const], order: 'desc' as const };
    for (let page = 1; out.length < RAW_EVENT_WINDOW; page += 1) {
      const result = this.events.queryEvents(page, LEDGER_PAGE_SIZE, filters);
      if (result.records.length === 0) break;
      out.push(...result.records);
      if (out.length >= result.total) break;
    }
    return out.reverse().filter((event) => event.rawEventType === undefined
        || event.rawEventType === 'message'
        || event.rawEventType === 'task_event'
        // An artifact row may close a promise by naming it, and that rule must see the row.
        || typeof metadataOf(event).completesCommitment === 'string');
  }

  private states(projectId: string): Map<string, StoredCommitment> {
    const states = new Map<string, StoredCommitment>();
    for (const row of this.loadProjectRows(projectId)) {
      const commitmentId = typeof row.payload.commitmentId === 'string' ? row.payload.commitmentId : '';
      if (!commitmentId) continue;
      const state = states.get(commitmentId) ?? { version: 0, snoozeCount: 0 };
      const eventType = row.event.eventType as CommitmentEventType;
      if (eventType === 'COMMITMENT_OPENED') {
        state.base = baseFromPayload(row.payload);
        state.version = Number(row.payload.version ?? state.version + 1);
      } else if (eventType === 'COMMITMENT_CLOSED') {
        state.closed = {
          status: row.payload.status === 'cancelled' ? 'cancelled' : 'completed',
          at: Number(row.payload.closedAt ?? row.event.occurredAt),
          sourceRefs: Array.isArray(row.payload.sourceRefs) ? row.payload.sourceRefs as MemorySourceRef[] : [],
        };
        state.version = Number(row.payload.version ?? state.version + 1);
      } else if (eventType === 'COMMITMENT_SURFACED') {
        state.surfacedDueKey = Number(row.payload.dueKey ?? 0);
        state.surfacedAt = Number(row.payload.at ?? row.event.occurredAt);
      } else if (eventType === 'COMMITMENT_ASKED') {
        state.askedAt = Number(row.payload.at ?? row.event.occurredAt);
      } else if (eventType === 'COMMITMENT_DISMISSED') {
        state.dismissedDueKey = Number(row.payload.dueKey ?? 0);
      } else if (eventType === 'COMMITMENT_SNOOZED') {
        state.resumeAt = Number(row.payload.resumeAt ?? row.event.occurredAt);
        state.snoozeCount += 1;
      } else if (eventType === 'COMMITMENT_SKIPPED') {
        state.dueOverride = Number(row.payload.dueAt);
        state.resumeAt = undefined;
        state.surfacedDueKey = undefined;
        state.dismissedDueKey = undefined;
        state.version = Number(row.payload.version ?? state.version + 1);
      } else if (eventType === 'COMMITMENT_UPDATED') {
        if (typeof row.payload.content === 'string') state.contentOverride = row.payload.content;
        if (row.payload.dueAt !== undefined) state.dueOverride = Number(row.payload.dueAt);
        if (row.payload.completionAt !== undefined) state.lastCompletionAt = Number(row.payload.completionAt);
        if (row.payload.dueAt !== undefined) { state.resumeAt = undefined; state.surfacedDueKey = undefined; state.dismissedDueKey = undefined; }
        state.version = Number(row.payload.version ?? state.version + 1);
      } else if (eventType === 'COMMITMENT_RESCHEDULED') {
        state.dueOverride = Number(row.payload.dueAt);
        state.resumeAt = undefined;
        state.surfacedDueKey = undefined;
        state.dismissedDueKey = undefined;
        state.version = Number(row.payload.version ?? state.version + 1);
      }
      states.set(commitmentId, state);
    }
    return states;
  }

  private appendOpened(projectId: string, promise: DerivedCommitment, now: number): void {
    this.events.append({
      streamId: `commitment:${promise.commitmentId}`,
      streamType: 'system',
      eventType: 'COMMITMENT_OPENED',
      projectId,
      sourceId: 'commitment',
      occurredAt: now,
      payload: { ...promise, projectId, version: 1 },
    });
  }

  private appendClosed(
    projectId: string,
    promise: BasePromise,
    closed: { status: 'completed' | 'cancelled'; at: number; sourceRefs: MemorySourceRef[] },
    now: number,
  ): void {
    const version = (this.states(projectId).get(promise.commitmentId)?.version ?? 1) + 1;
    this.events.append({
      streamId: `commitment:${promise.commitmentId}`,
      streamType: 'system',
      eventType: 'COMMITMENT_CLOSED',
      projectId,
      sourceId: 'commitment',
      occurredAt: now,
      payload: {
        commitmentId: promise.commitmentId,
        projectId,
        status: closed.status,
        closedAt: closed.at,
        sourceRefs: closed.sourceRefs,
        version,
      },
    });
  }

  private appendMark(
    projectId: string,
    commitmentId: string,
    eventType: 'COMMITMENT_SURFACED' | 'COMMITMENT_ASKED' | 'COMMITMENT_DISMISSED' | 'COMMITMENT_SNOOZED' | 'COMMITMENT_RESCHEDULED' | 'COMMITMENT_UPDATED' | 'COMMITMENT_SKIPPED',
    payload: Record<string, unknown>,
    now: number,
  ): void {
    this.events.append({
      streamId: `commitment:${commitmentId}`,
      streamType: 'system',
      eventType,
      projectId,
      sourceId: 'commitment',
      occurredAt: now,
      payload: { commitmentId, projectId, ...payload },
    });
  }

  private limitOf(value: number | undefined): number {
    const limit = value ?? COMMITMENT_DEFAULT_LIMIT;
    if (!Number.isInteger(limit) || limit <= 0) throw commitmentError('invalid_limit', String(value));
    return Math.min(limit, COMMITMENT_MAX_LIMIT);
  }

  private loadProjectRows(projectId: string): Array<{ event: MemoryEvent; payload: Record<string, unknown> }> {
    const rows: Array<{ event: MemoryEvent; payload: Record<string, unknown> }> = [];
    const filters = { projectId: [projectId], eventType: [...COMMITMENT_EVENT_TYPES], order: 'asc' as const };
    for (let page = 1; ; page += 1) {
      const result = this.events.queryEvents(page, LEDGER_PAGE_SIZE, filters);
      if (result.records.length === 0) break;
      for (const event of result.records) rows.push({ event, payload: (event.payload ?? {}) as Record<string, unknown> });
      if (rows.length >= result.total) break;
    }
    return rows;
  }
}

function baseFromPayload(payload: Record<string, unknown>): BasePromise | undefined {
  const commitmentId = typeof payload.commitmentId === 'string' ? payload.commitmentId : '';
  const content = typeof payload.content === 'string' ? payload.content : '';
  if (!commitmentId || !content || !isOwner(payload.owner)) return undefined;
  return {
    commitmentId,
    owner: payload.owner,
    agentId: typeof payload.agentId === 'string' ? payload.agentId : undefined,
    content,
    dueAt: typeof payload.dueAt === 'number' ? payload.dueAt : undefined,
    dueCondition: typeof payload.dueCondition === 'string' ? payload.dueCondition : undefined,
    recurrenceDays: typeof payload.recurrenceDays === 'number' ? payload.recurrenceDays : undefined,
    recurrenceMonths: typeof payload.recurrenceMonths === 'number' ? payload.recurrenceMonths : undefined,
    recurrenceYears: typeof payload.recurrenceYears === 'number' ? payload.recurrenceYears : undefined,
    recurrenceMonth: typeof payload.recurrenceMonth === 'number' ? payload.recurrenceMonth : undefined,
    recurrenceDay: typeof payload.recurrenceDay === 'number' ? payload.recurrenceDay : undefined,
    relativeMinutes: payload.relativeMinutes === true,
    parentCommitmentId: typeof payload.parentCommitmentId === 'string' ? payload.parentCommitmentId : undefined,
    leadMs: typeof payload.leadMs === 'number' ? payload.leadMs : undefined,
    confidence: payload.confidence === 'tentative' ? 'tentative' : 'explicit',
    sourceRefs: Array.isArray(payload.sourceRefs) ? payload.sourceRefs as MemorySourceRef[] : [],
    openedAt: Number(payload.openedAt ?? 0),
  };
}
