import { createHash } from 'node:crypto';
import type { EventStore } from '../store/EventStore.js';
import { readStructuredRecords } from '../engine/StructuredExtractionStore.js';
import { localDateFor, resolveTimeZone, zonedTime } from '../utils/LocalDateContext.js';
import type { MemoryEvent, MemorySourceRef } from '../types/index.js';
import { COMMITMENT_OWNERS, cancellationEvidence, commitmentContentCues, commitmentEvidenceKey, commitmentSignalSlot, commitmentSignalWithIndependentDue, completionEvidence, namedPeopleInText, parseCommitmentDue, recognizeCommitments, sharesCommitmentContent, sourceBackedCommitments, type CommitmentConfidence, type CommitmentOwner, } from './CommitmentRecognition.js';
export const COMMITMENT_CONTRACT_VERSION = 1;
export const COMMITMENT_STATUSES = ['pending', 'due_soon', 'overdue', 'completed', 'cancelled'] as const;
export type CommitmentStatus = (typeof COMMITMENT_STATUSES)[number];
export const COMMITMENT_EVENT_TYPES = [ 'COMMITMENT_OPENED', 'COMMITMENT_CLOSED', 'COMMITMENT_SURFACED', 'COMMITMENT_ASKED', 'COMMITMENT_DISMISSED', 'COMMITMENT_SNOOZED', 'COMMITMENT_RESCHEDULED', 'COMMITMENT_UPDATED', 'COMMITMENT_SKIPPED', ] as const;
export type CommitmentEventType = (typeof COMMITMENT_EVENT_TYPES)[number];
export const COMMITMENT_API_METHODS = [ 'compile', 'list', 'surfaceDue', 'dueForAgent', 'askOnce', 'dismiss', 'snooze', 'reschedule', 'complete', 'cancel', 'correctContent', 'correctContentFromText', 'skipOccurrence', 'changeRecurrenceFromText', 'rescheduleFromText', 'cancelMinuteFromText', 'changeLead', 'resetDue', 'completeBatchFromText', 'cancelBatchFromText', 'audit', ] as const;
export const COMMITMENT_ENTRY_FIELDS = [ 'commitmentId', 'owner', 'agentId', 'content', 'recipient', 'dueAt', 'dueCondition', 'status', 'confidence', 'sourceRefs', 'openedAt', 'surfacedAt', 'resumeAt', 'snoozeCount', 'askedAt', 'closedAt', 'version', ] as const;
export const COMMITMENT_ERROR_CODES = [ 'project_id_required', 'commitment_id_required', 'commitment_unknown', 'commitment_not_surfaced', 'commitment_snooze_limit', 'invalid_commitment_evidence', 'invalid_commitment_resume', 'invalid_commitment_due', 'invalid_limit', ] as const;
export type CommitmentErrorCode = (typeof COMMITMENT_ERROR_CODES)[number];
export const COMMITMENT_DUE_SOON_MS = 24 * 60 * 60 * 1000; export const COMMITMENT_DEFAULT_LIMIT = 20; export const COMMITMENT_MAX_LIMIT = 100; export const COMMITMENT_MAX_SNOOZES = 3;
export interface CommitmentEntry { commitmentId: string;
  owner: CommitmentOwner; agentId?: string; content: string; recipient?: string; dueAt?: number;
  dueCondition?: string; status: CommitmentStatus; confidence: CommitmentConfidence; sourceRefs: MemorySourceRef[]; openedAt: number; surfacedAt?: number; resumeAt?: number;
  snoozeCount: number; askedAt?: number; closedAt?: number; version: number;
}
export interface CommitmentCompileInput { projectId: string;
  now?: number;
}
export interface CommitmentCompileResult { projectId: string;
  opened: number;
  closed: number;
  entries: number;
  compiledAt: number;
}
export interface CommitmentListInput { projectId: string;
  owner?: CommitmentOwner;
  statuses?: CommitmentStatus[];
  limit?: number;
  now?: number;
}
export interface CommitmentSurfacing { commitmentId: string;
  owner: CommitmentOwner;
  content: string;
  recipient?: string;
  status: 'due_soon' | 'overdue';
  dueAt: number;
  reason: string;
  sourceRefs: MemorySourceRef[];
}
export interface CommitmentQuestion { commitmentId: string;
  question: string;
  sourceRefs: MemorySourceRef[];
}
export interface CommitmentAuditEntry { commitmentId: string;
  eventType: CommitmentEventType;
  payload: Record<string, unknown>;
  occurredAt: number;
}
export interface CommitmentBookPorts { events: EventStore;
}
interface BasePromise { commitmentId: string;
  owner: CommitmentOwner;
  agentId?: string;
  content: string;
  recipient?: string;
  dueAt?: number;
  dueCondition?: string;
  recurrenceDays?: number;
  recurrenceMonths?: number;
  recurrenceYears?: number; recurrenceMonth?: number;
  recurrenceDay?: number;
  parentCommitmentId?: string;
  leadMs?: number;
  relativeMinutes?: boolean;
  confidence: CommitmentConfidence;
  sourceRefs: MemorySourceRef[];
  openedAt: number;
}
interface StoredCommitment { base?: BasePromise;
  closed?: { status: 'completed' | 'cancelled'; at: number; sourceRefs: MemorySourceRef[] };
  dueOverride?: number; oneOffDue?: number;
  contentOverride?: string; leadOverride?: number; dueConditionOverride?: string | null; conditionResolved?: boolean;
  lastCompletionAt?: number; surfacedDueKey?: number;
  surfacedAt?: number; resumeAt?: number;
  snoozeCount: number;
  askedAt?: number;
  dismissedDueKey?: number;
  version: number;
}
interface DerivedCommitment extends BasePromise { closed?: { status: 'completed' | 'cancelled'; at: number; sourceRefs: MemorySourceRef[] }; ambiguousEvidenceEventId?: string; conditionSatisfiedAt?: number; conditionOverturnedAt?: number; conditionEvidenceEventId?: string; conditionParts?: Set<string>; rescheduledDueAt?: number; rescheduleEvidenceEventId?: string; rescheduleAt?: number; rescheduledContent?: string; }
function conditionFulfilled(clause: string, dueCondition?: string): boolean { return conditionMatch(clause, dueCondition) && !conditionWithdrawn(clause, dueCondition); } function conditionComponents(dueCondition?: string): string[] { if (!dueCondition) return []; const normalized = dueCondition.replace(/(?:之?后|以后|的话)\s*$/u, '').replace(/^(?:等|如果|要是|等到|你|我)/u, '').trim(); return normalized.split(/(?:而且|并且|同时|以及|且|和|并|、)/u).map((part) => part.replace(/^(?:你|我)/u, '').trim()).filter((part) => part.length >= 2); }
function conditionMatch(clause: string, dueCondition?: string): boolean { if (!dueCondition) return false; const normalized = dueCondition.replace(/(?:之?后|以后|的话)\s*$/u, '').replace(/^(?:等|如果|要是|等到|你|我)/u, '').trim(); const compound = normalized.split(/(?:而且|并且|同时|以及|且|和|并|、)/u).map((part) => part.replace(/^(?:你|我)/u, '').trim()).filter((part) => part.length >= 2); if (compound.length > 1 && !/(?:没|未|不)/u.test(normalized)) return compound.every((part) => conditionMatch(clause, `${part}的话`)); const condition = normalized; if (clause.includes(dueCondition.trim())) return false; if (condition.length < 2 || /[？?]|(?:吗|呢)[。.!！]?\s*$/u.test(clause) || cancellationEvidence(clause) || /(?:不是|并非|错了|说错|误报)/u.test(clause)) return false; if (/(?:没|未|不)/u.test(condition)) return /(?:没|未|不)/u.test(clause) && clause.replace(/\s+/gu, '').includes(condition.replace(/\s+/gu, '')); if (/(?:没|未|不|还没|没有|没到|没通过|没收到|黄了|失败|取消了|算了)/u.test(clause)) return false; if (/(?:明天|后天|大后天|待会|一会儿|马上|快|将要|即将|预计|可能|会|要)[^。！？]{0,6}(?:下雨|下雪|天晴|放晴|刮风|降温|升温|变冷|变热|到货|到账|到家|回来|有空|方便)?了/u.test(clause)) return false; if (!/(?:到了|到账|收到|通过|好了|成功|完成|可以了|搞定|过了|批了|已到|已收到|已通过|有空)/u.test(clause) && !clause.includes(`${condition}了`)) return false; const core = condition.replace(/^(?:收到|到货|发货|收货|确认|签约|完成|结束|有空|方便|来得及|有时间|忙完|回来|到家|下雨|不下雨|成功|批准|批下来)/u, '').replace(/(?:通过|到了|到账|好了|完成|结束)$/u, ''); return clause.includes(core.length >= 2 ? core : condition); }
function conditionWithdrawn(clause: string, dueCondition?: string, allowEllipsis = false): boolean { if (!dueCondition) return false; const condition = dueCondition.replace(/(?:之?后|以后|的话)\s*$/u, '').replace(/^(?:等|如果|要是|等到|你|我)/u, '').trim(); if (/(?:没|未|不)/u.test(condition)) { const positive = condition.replace(/[没未不]/gu, '').trim(); return positive.length >= 2 && /(?:误报|说错|弄错|记错|搞错|不对|不是|并非|其实|并没有|撤回|收回)/u.test(clause) && conditionMatch(clause, `${positive}的话`); } if (condition.length < 2) return false; const cue = /(?:误报|说错|弄错|记错|搞错|不对|不是|并非|并没有|其实.{0,4}没|还没|没有|没到|没收到|没通过|没(?!到|收到|通过)|未(?!到)|撤回|取消|收回了)/u; const core = condition.replace(/^(?:收到|到货|发货|收货|确认|签约|完成|结束|有空|方便|来得及|有时间|忙完|回来|到家|下雨|不下雨|成功|批准|批下来)/u, '').replace(/(?:通过|到了|到账|好了|完成|结束)$/u, ''); if (clause.includes(core.length >= 2 ? core : condition)) return cue.test(clause); return allowEllipsis && /(?:误报|其实.{0,4}(?:没|未|错|假|误))/u.test(clause) && !/(?:不是|并非)[^，。；;]{1,20}[，,]\s*(?:而是|是)/u.test(clause); }
const BARE_COMPLETION = /^(?:我\s*)?(?:已经|早就|刚刚|终于)?\s*(?:做完了|搞定了|完成了|弄完了|好了|交了|发了|办好了)\s*[。.!！]?$|^I(?:'m| am|'ve| have)?\s*(?:done|finished)\s*[.!]?$/iu;
const MAX_TIME = 8_640_000_000_000_000; const LEDGER_PAGE_SIZE = 500; const RAW_EVENT_WINDOW = 4000;
function normalizedPromise(text: string): string { return text.replace(/(?:大后天|后天|明天|今天|今晚|下周|下个月|这周|本周|月底|上午|下午|晚上|\d{1,2}[:：]\d{2}|\d+\s*点|记得|啊|吧|呢|我|你|他|她|给|把|要|前|之前)/gu, '').replace(/[^\p{L}\p{N}]/gu, ''); }
function longestCommonSubstring(left: string, right: string): number { let best = 0;
  const previous = new Array<number>(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i += 1) { let diagonal = 0;
    for (let j = 1; j <= right.length; j += 1) { const saved = previous[j]!;
      if (left[i - 1] === right[j - 1]) { previous[j] = diagonal + 1;
        if (previous[j]! > best) best = previous[j]!;
      } else previous[j] = 0;
      diagonal = saved;
    } }
  return best;
}
function samePromiseContent(left: string, right: string): boolean { const a = normalizedPromise(left);
  const b = normalizedPromise(right);
  if (a === '' || b === '') return false;
  return a === b || longestCommonSubstring(a, b) >= Math.min(a.length, b.length) - 1;
}
function promiseActionTokens(value: string): Set<string> { return new Set(value.match(/[寄发送交还付转做写整理提交处理完成]/gu) ?? []); }
function commitmentError(code: CommitmentErrorCode, detail?: string): Error { return new Error(detail ? `${code}: ${detail}` : code);
}
function requiredText(value: string | undefined, code: CommitmentErrorCode): string { const trimmed = value?.trim() ?? '';
  if (!trimmed) throw commitmentError(code);
  return trimmed;
}
function commitmentIdOf(projectId: string, eventId: string, index: number): string { const digest = createHash('sha256').update(`${projectId}\u0000${eventId}\u0000${index}`).digest('hex').slice(0, 20);
  return `commitment-${digest}`;
}
function structuredPromiseId(projectId: string, owner: CommitmentOwner, agentId: string | undefined, fact: string, evidence: readonly string[], dueAt: number | undefined, dueCondition: string, recipient: string): string {
  const digest = createHash('sha256').update([
    'structured-promise', projectId, owner, agentId ?? '', commitmentEvidenceKey(fact), [...new Set(evidence)].sort().join(','), dueAt ?? '', dueCondition, recipient,
  ].join('\u0000')).digest('hex').slice(0, 20);
  return `commitment-${digest}`;
}
function refOf(event: MemoryEvent): MemorySourceRef { return { eventId: event.eventId, eventType: event.rawEventType || event.eventType, sourceId: event.sourceId, role: event.role, threadId: event.threadId, sessionId: event.sessionId, turnId: event.turnId, threadSeq: event.threadSeq, turnSeq: event.turnSeq, eventOrdinal: event.eventOrdinal, };
}
const structuredDerivedPromises = new WeakSet<DerivedCommitment>();
function uniqRefs(refs: MemorySourceRef[]): MemorySourceRef[] { const seen = new Set<string>();
  const out: MemorySourceRef[] = [];
  for (const ref of refs) { if (!ref.eventId || seen.has(ref.eventId)) continue;
    seen.add(ref.eventId);
    out.push(ref);
    if (out.length >= 16) break;
  }
  return out;
}
function textOf(event: MemoryEvent): string { const text = (event.payload as { text?: unknown } | undefined)?.text;
  return typeof text === 'string' ? text : '';
}
function metadataOf(event: MemoryEvent): Record<string, unknown> { const metadata = (event.payload as { metadata?: unknown } | undefined)?.metadata;
  return metadata && typeof metadata === 'object' ? metadata as Record<string, unknown> : {};
}
function agentIdOf(event: MemoryEvent): string | undefined { const named = metadataOf(event).sourceAgent;
  if (typeof named === 'string' && named.trim()) return named.trim();
  const sourceId = event.sourceId ?? '';
  const match = /^([A-Za-z][\w-]*):/.exec(sourceId);
  return match?.[1];
}
function isOwner(value: unknown): value is CommitmentOwner { return (COMMITMENT_OWNERS as readonly string[]).includes(String(value));
}
function isOpenStatus(status: CommitmentStatus): status is 'pending' | 'due_soon' | 'overdue' { return status === 'pending' || status === 'due_soon' || status === 'overdue';
}
function addMonthsClamped(timestamp: number, months: number, anchor: number | undefined, zone: string): number { const [year, month, day] = localDateFor(timestamp, zone).split('-').map(Number) as [number, number, number];
  const monthIndex = month - 1 + months;
  const nextYear = year + Math.floor(monthIndex / 12);
  const nextMonth = ((monthIndex % 12) + 12) % 12;
  const last = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  const timeOfDayMs = timestamp - zonedTime(year, month, day, 0, 0, zone);
  return zonedTime(nextYear, nextMonth + 1, Math.min(anchor ?? day, last), 0, 0, zone) + timeOfDayMs;
}
function addYearsClamped(timestamp: number, years: number, anchorMonth: number | undefined, anchorDay: number | undefined, zone: string): number { const [year, month, day] = localDateFor(timestamp, zone).split('-').map(Number) as [number, number, number];
  const nextYear = year + years;
  const nextMonth = anchorMonth ?? month;
  const last = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const timeOfDayMs = timestamp - zonedTime(year, month, day, 0, 0, zone);
  return zonedTime(nextYear, nextMonth, Math.min(anchorDay ?? day, last), 0, 0, zone) + timeOfDayMs;
}
function nextRecurrence(timestamp: number, days: number | undefined, months: number | undefined, years: number | undefined, anchorMonth: number | undefined, anchorDay: number | undefined, now: number, zone: string): number { if (years && years > 0) { let next = timestamp;
    do { next = addYearsClamped(next, years, anchorMonth, anchorDay, zone); } while (next <= now);
    return next;
  }
  if (months && months > 0) { let next = timestamp;
    do { next = addMonthsClamped(next, months, anchorDay, zone); } while (next <= now);
    return next;
  }
  let next = timestamp; const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(timestamp)); const hour = Number(clock.find((part) => part.type === 'hour')?.value ?? 0); const minute = Number(clock.find((part) => part.type === 'minute')?.value ?? 0); do { const [year, month, day] = localDateFor(next, zone).split('-').map(Number) as [number, number, number]; const target = new Date(Date.UTC(year, month - 1, day + (days ?? 1)));
    next = zonedTime(target.getUTCFullYear(), target.getUTCMonth() + 1, target.getUTCDate(), hour, minute, zone); } while (next <= now); return next;
}
function occurrenceKeyOf(state: StoredCommitment, dueAt: number | undefined): number { return state.resumeAt ?? dueAt ?? 0;
}
function dueAtOf(state: StoredCommitment): number | undefined { return state.oneOffDue ?? state.dueOverride ?? state.base?.dueAt;
}
function statusOf(state: StoredCommitment, now: number): CommitmentStatus | null { const base = state.base;
  if (!base) return null;
  if (state.closed) return state.closed.status;
  const dueAt = dueAtOf(state);
  if (dueAt === undefined) return 'pending';
  if (now > dueAt) return 'overdue';
  if (now >= dueAt - COMMITMENT_DUE_SOON_MS) return 'due_soon';
  return 'pending';
}
function toEntry(state: StoredCommitment, now: number): CommitmentEntry | null { const base = state.base;
  const status = statusOf(state, now);
  if (!base || !status) return null;
  return { commitmentId: base.commitmentId, owner: base.owner, agentId: base.agentId, content: state.contentOverride ?? base.content, recipient: base.recipient, dueAt: dueAtOf(state), dueCondition: state.dueConditionOverride === null ? undefined : state.dueConditionOverride ?? base.dueCondition, status, confidence: base.confidence, sourceRefs: [...(state.closed?.sourceRefs ?? base.sourceRefs)], openedAt: base.openedAt, surfacedAt: state.surfacedAt, resumeAt: state.resumeAt, snoozeCount: state.snoozeCount, askedAt: state.askedAt, closedAt: state.closed?.at, version: state.version, };
}
function ownerMatches(owner: CommitmentOwner, event: MemoryEvent): boolean { const role = event.role;
  if (owner === 'user') return role === 'user';
  if (owner === 'agent') return role === 'assistant' || role === 'agent';
  return role === 'other' || role === 'user' || role === 'assistant';
}
function sameCloseTask(left: BasePromise, right: BasePromise): boolean { if (samePromiseContent(left.content, right.content)) return true;
  return samePromiseContent(left.recipient ? left.content.split(left.recipient).join('') : left.content, right.recipient ? right.content.split(right.recipient).join('') : right.content);
}
function recipientAllowsClose(promise: BasePromise, text: string, open: BasePromise[]): boolean { const candidates = new Set(namedPeopleInText(text)); const named = new Set<string>(); const spans: [number, number][] = [];
  for (const other of open) if (other.recipient && text.includes(other.recipient)) candidates.add(other.recipient);
  for (const name of [...candidates].sort((a, b) => b.length - a.length)) for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) if (!spans.some(([from, to]) => i >= from && i + name.length <= to)) { spans.push([i, i + name.length]); named.add(name); }
  const competing = open.some((other) => other !== promise && sameCloseTask(other, promise));
  if (named.size > 0) {
    if (promise.recipient) return named.has(promise.recipient);
    if ([...named].some((name) => promise.content.includes(name))) return true;
    if (competing) return false;
    return !open.some((other) => other !== promise && other.recipient && named.has(other.recipient));
  }
  return !competing;
}
export class CommitmentBook { private readonly events: EventStore;
  constructor(ports: CommitmentBookPorts) { this.events = ports.events;
  }
  compile(input: CommitmentCompileInput): CommitmentCompileResult { const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const stored = this.states(projectId);
    const derived = this.derive(projectId, stored);
    let opened = 0;
    let closed = 0;
    const openPromises = [...stored.values()]
      .filter((state) => state.base && !state.closed)
      .map((state) => state.base!);
    for (const promise of derived) { let state = stored.get(promise.commitmentId);
      if (!state?.base) { const duplicate = !structuredDerivedPromises.has(promise) && promise.owner === 'user' && promise.dueAt !== undefined && openPromises.some((existing) => existing.owner === 'user'
          && (existing.dueAt === promise.dueAt || (typeof promise.dueAt === 'number' && typeof existing.dueAt === 'number' && promise.dueAt < existing.dueAt && !/(?:改到|改成|改期|推迟|延后|挪到|推后|延至|调整到|提前到)/u.test(promise.content) && sharesCommitmentContent(existing.content, promise.content) && [...promiseActionTokens(existing.content)].some((action) => promiseActionTokens(promise.content).has(action))))
          && existing.parentCommitmentId === promise.parentCommitmentId && existing.recipient === promise.recipient
          && samePromiseContent(existing.content, promise.content));
        if (duplicate) continue;
        this.appendOpened(projectId, promise, now);
        state = { base: promise, version: 1, snoozeCount: 0 };
        stored.set(promise.commitmentId, state);
        openPromises.push(promise);
        opened += 1;
      }
      if (state?.base && !state.closed && promise.rescheduledDueAt !== undefined && state.dueOverride !== promise.rescheduledDueAt) { const version = state.version + 1; this.appendMark(projectId, promise.commitmentId, 'COMMITMENT_RESCHEDULED', { dueAt: promise.rescheduledDueAt, dueCondition: null, ...(promise.rescheduleEvidenceEventId ? { evidenceEventId: promise.rescheduleEvidenceEventId } : {}), at: promise.rescheduleAt ?? now, version }, now); state.dueOverride = promise.rescheduledDueAt; state.dueConditionOverride = null; state.resumeAt = undefined; state.surfacedDueKey = undefined; state.dismissedDueKey = undefined; state.version = version; } if (state?.base && !state.closed && promise.rescheduledContent && state.contentOverride !== promise.rescheduledContent) { const version = state.version + 1; this.appendMark(projectId, promise.commitmentId, 'COMMITMENT_UPDATED', { content: promise.rescheduledContent, ...(promise.rescheduleEvidenceEventId ? { evidenceEventId: promise.rescheduleEvidenceEventId } : {}), at: promise.rescheduleAt ?? now, version }, now); state.contentOverride = promise.rescheduledContent; state.version = version; }
      if (state?.base && !state.closed && state.dueConditionOverride !== null && promise.dueCondition && promise.conditionSatisfiedAt !== undefined && !promise.conditionOverturnedAt) { const version = state.version + 1; this.appendMark(projectId, promise.commitmentId, 'COMMITMENT_RESCHEDULED', { dueAt: promise.conditionSatisfiedAt, dueCondition: null, conditionResolved: true, evidenceEventId: promise.conditionEvidenceEventId, at: now, version }, now); state.dueOverride = promise.conditionSatisfiedAt; state.dueConditionOverride = null; state.conditionResolved = true; state.resumeAt = undefined; state.surfacedDueKey = undefined; state.dismissedDueKey = undefined; state.version = version; }
      if (state?.base && !state.closed && state.dueConditionOverride === null && state.conditionResolved === true && promise.dueCondition && promise.conditionSatisfiedAt === undefined && promise.conditionOverturnedAt !== undefined) { const version = state.version + 1; this.appendMark(projectId, promise.commitmentId, 'COMMITMENT_UPDATED', { dueAt: null, dueCondition: promise.dueCondition, evidenceEventId: promise.conditionEvidenceEventId, at: now, version }, now); state.dueOverride = undefined; state.oneOffDue = undefined; state.dueConditionOverride = promise.dueCondition; state.conditionResolved = false; state.resumeAt = undefined; state.surfacedDueKey = undefined; state.dismissedDueKey = undefined; state.version = version; }
      if (promise.closed && !state?.closed) { const months = promise.recurrenceMonths;
        const days = promise.recurrenceDays;
        if (promise.closed.status === 'completed' && ((days && days > 0) || (months && months > 0) || (promise.recurrenceYears && promise.recurrenceYears > 0)) && promise.owner === 'user' && state?.base) { if (state.lastCompletionAt === promise.closed.at) continue;
          const next = nextRecurrence(state.dueOverride ?? promise.dueAt ?? now, days, months, promise.recurrenceYears, promise.recurrenceMonth, promise.recurrenceDay, now, resolveTimeZone(this.events.getProjectTimeZone()));
          this.appendMark(projectId, promise.commitmentId, 'COMMITMENT_UPDATED', { dueAt: next, occurrenceCompleted: true, completionAt: promise.closed.at, evidenceEventId: promise.closed.sourceRefs[promise.closed.sourceRefs.length - 1]?.eventId, at: now }, now);
          state.dueOverride = next;
          state.lastCompletionAt = promise.closed.at;
          state.resumeAt = undefined;
          state.surfacedDueKey = undefined;
          state.dismissedDueKey = undefined;
          state.version += 1;
        } else { this.appendClosed(projectId, promise, promise.closed, now);
          closed += 1;
        } } }
    return { projectId, opened, closed, entries: derived.length, compiledAt: now };
  }
  listPage(input: { projectId: string; offset: number; limit: number; now?: number }): CommitmentEntry[] { const projectId = requiredText(input.projectId, 'project_id_required'); const now = input.now ?? Date.now(); const offset = Math.max(0, Math.floor(input.offset)); return this.entries(projectId, now).slice(offset, offset + Math.max(0, Math.floor(input.limit))); } countOpen(input: { projectId: string; now?: number }): number { const projectId = requiredText(input.projectId, 'project_id_required'); const now = input.now ?? Date.now(); return [...this.states(projectId).values()].filter((state) => { const entry = toEntry(state, now); return entry !== null && isOpenStatus(entry.status); }).length; }
  list(input: CommitmentListInput): CommitmentEntry[] { const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const limit = this.limitOf(input.limit);
    const wanted = input.statuses ? new Set(input.statuses) : null;
    return this.entries(projectId, now)
      .filter((entry) => input.owner === undefined || entry.owner === input.owner)
      .filter((entry) => wanted === null || wanted.has(entry.status))
      .slice(0, limit);
  }
  findReceiptMatches(input: { projectId: string; sourceEventId: string; owner: CommitmentOwner; agentId?: string; content: string; dueAt?: number; dueCondition?: string; recipient?: string; now?: number }): CommitmentEntry[] { const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const fact = commitmentEvidenceKey(input.content);
    const condition = (input.dueCondition ?? '').trim();
    const recipient = (input.recipient ?? '').trim();
    const matches: CommitmentEntry[] = [];
    for (const state of this.states(projectId).values()) { const base = state.base;
      if (!base) continue;
      if (!base.sourceRefs.some((ref) => ref.eventId === input.sourceEventId)) continue;
      if (base.owner !== input.owner || (base.agentId ?? '') !== (input.agentId ?? '')) continue;
      if (commitmentEvidenceKey(base.content) !== fact) continue;
      if ((base.dueAt ?? undefined) !== (input.dueAt ?? undefined)) continue;
      if ((base.dueCondition ?? '').trim() !== condition || (base.recipient ?? '').trim() !== recipient) continue;
      const entry = toEntry(state, now);
      if (entry) matches.push(entry);
    }
    return matches;
  }
  surfaceDue(input: { projectId: string; owner?: CommitmentOwner; now?: number; limit?: number }): CommitmentSurfacing[] { const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const limit = this.limitOf(input.limit);
    const out: CommitmentSurfacing[] = [];
    const candidates: Array<{ commitmentId: string; state: StoredCommitment; entry: CommitmentEntry & { status: 'due_soon' | 'overdue' }; dueKey: number }> = [];
    for (const [commitmentId, state] of this.states(projectId)) { const entry = toEntry(state, now);
      if (!entry || !isOpenStatus(entry.status)) continue;
      if (entry.status !== 'due_soon' && entry.status !== 'overdue') continue; const hasLead = [...this.states(projectId).values()].some((child) => child.base?.parentCommitmentId === commitmentId && !child.closed); if (hasLead && now < entry.dueAt!) continue;
      if (input.owner !== undefined && entry.owner !== input.owner) continue;
      if (state.resumeAt !== undefined && now < state.resumeAt) continue;
      if (state.base?.relativeMinutes && now < entry.dueAt!) continue;
      const dueKey = occurrenceKeyOf(state, entry.dueAt);
      if (state.surfacedDueKey === dueKey || state.dismissedDueKey === dueKey) continue;
      candidates.push({ commitmentId, state, entry: entry as CommitmentEntry & { status: 'due_soon' | 'overdue' }, dueKey });
    }
    candidates.sort((left, right) => (left.entry.dueAt ?? 0) - (right.entry.dueAt ?? 0));
    for (const { commitmentId, state, entry, dueKey } of candidates) { this.appendMark(projectId, commitmentId, 'COMMITMENT_SURFACED', { dueKey, at: now }, now);
      state.surfacedDueKey = dueKey;
      state.surfacedAt = now;
      out.push({ commitmentId, owner: entry.owner, content: entry.content, recipient: entry.recipient, status: entry.status, dueAt: entry.dueAt!, reason: `due:${entry.status}:${entry.dueAt}`, sourceRefs: entry.sourceRefs, });
      if (out.length >= limit) break;
    }
    return out;
  }
  dueForAgent(input: { projectId: string; agentId?: string; owner?: CommitmentOwner; now?: number; limit?: number }): CommitmentEntry[] { const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const owner = input.owner ?? 'agent';
    const limit = this.limitOf(input.limit);
    const states = this.states(projectId);
    return this.entries(projectId, now)
      .filter((entry) => entry.owner === owner && isOpenStatus(entry.status) && entry.dueAt !== undefined)
      .filter((entry) => !input.agentId || !entry.agentId || entry.agentId === input.agentId)
      .filter((entry) => { const state = states.get(entry.commitmentId);
        if (!state) return true;
        if (state.resumeAt !== undefined && now < state.resumeAt) return false;
        if (state.base?.relativeMinutes && entry.dueAt !== undefined && now < entry.dueAt) return false;
        return state.dismissedDueKey !== occurrenceKeyOf(state, entry.dueAt);
      })
      .slice(0, limit);
  }
  askOnce(input: { projectId: string; now?: number; limit?: number }): CommitmentQuestion[] { const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const limit = this.limitOf(input.limit);
    const states = this.states(projectId);
    const out: CommitmentQuestion[] = [];
    for (const promise of this.derive(projectId)) { if (!promise.ambiguousEvidenceEventId || promise.closed) continue;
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
  dismiss(input: { projectId: string; commitmentId: string; now?: number }): CommitmentEntry { const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', commitmentId);
    this.appendMark(projectId, commitmentId, 'COMMITMENT_DISMISSED', { dueKey: occurrenceKeyOf(state, entry.dueAt), at: now, }, now);
    return entry;
  }
  snooze(input: { projectId: string;
    commitmentId: string;
    resumeAt: number;
    reason?: string;
    now?: number;
  }): CommitmentEntry { const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', commitmentId);
    if (state.closed) return entry;
    if (state.surfacedAt === undefined) throw commitmentError('commitment_not_surfaced', commitmentId);
    if (state.snoozeCount >= COMMITMENT_MAX_SNOOZES) { throw commitmentError('commitment_snooze_limit', commitmentId);
    }
    if (!Number.isFinite(input.resumeAt) || input.resumeAt <= now) { throw commitmentError('invalid_commitment_resume', String(input.resumeAt));
    }
    const resumeAt = input.resumeAt;
    this.appendMark(projectId, commitmentId, 'COMMITMENT_SNOOZED', { dueKey: entry.dueAt ?? 0, resumeAt, ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}), at: now, }, now);
    state.resumeAt = resumeAt;
    state.snoozeCount += 1;
    return toEntry(state, now)!;
  }
  correctContent(input: { projectId: string; commitmentId: string; content: string; evidenceEventId: string; now?: number }): CommitmentEntry { const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const content = requiredText(input.content, 'invalid_commitment_evidence');
    const evidence = this.events.getEvent(input.evidenceEventId);
    if (!evidence || (evidence.projectId ?? '') !== projectId) throw commitmentError('invalid_commitment_evidence', input.evidenceEventId);
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', commitmentId);
    const effective = state.contentOverride ?? state.base?.content ?? ''; const weekday = (text: string): string | undefined => /每(?:周|星期|礼拜)([一二三四五六日天])/u.exec(text)?.[1]; const nextWeekday = weekday(content); const shifted = (state.base?.recurrenceDays ?? 0) > 0 && nextWeekday !== undefined && nextWeekday !== weekday(effective) ? recognizeCommitments({ text: (content.split(/[，,。；;]/u).find((part) => /每(?:周|星期|礼拜)/u.test(part)) ?? content).replace(/^(?:以后|从今以后|往后)[，,]?/u, ''), role: 'user', occurredAt: now, timeZone: resolveTimeZone(this.events.getProjectTimeZone()) }).find((signal) => (signal.recurrenceDays ?? 0) > 0)?.dueAt : undefined;
    this.appendMark(projectId, commitmentId, 'COMMITMENT_UPDATED', { content, evidenceEventId: evidence.eventId, ...(shifted !== undefined ? { dueAt: shifted } : {}), at: now }, now);
    state.contentOverride = content; if (shifted !== undefined) { state.dueOverride = shifted; state.surfacedDueKey = undefined; state.dismissedDueKey = undefined; } state.version += 1;
    return toEntry(state, now)!;
  }
  correctContentFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'corrected' | 'ambiguous' | 'none'; entry?: CommitmentEntry; from?: string; to?: string } { const projectId = requiredText(input.projectId, 'project_id_required');
    const add = /([\p{Script=Han}]{2,3})也一起/u.exec(input.text); if (add) { const open = [...this.states(projectId).values()].filter((state) => state.base && !state.closed && state.base.parentCommitmentId === undefined && !(state.contentOverride ?? state.base.content).includes(add[1]!)); if (open.length === 1) { const next = (open[0]!.contentOverride ?? open[0]!.base!.content).replace(/我(?:一个人)?/u, `我和${add[1]}`).replace(/(交|做|参加)/u, '一起$1'); return { status: 'corrected', entry: this.correctContent({ projectId, commitmentId: open[0]!.base!.commitmentId, content: next, evidenceEventId: input.evidenceEventId, now: input.now }) }; } }
    const partial = /([\p{Script=Han}]{2,3}?)(?:也)?不做了(?![^。！？]*(?:取消|不用做|别做))/u.exec(input.text); if (partial) { const open = [...this.states(projectId).values()].filter((state) => state.base && !state.closed && (state.contentOverride ?? state.base.content).includes(partial[1]!)); if (open.length === 1) { const next = (open[0]!.contentOverride ?? open[0]!.base!.content).replace(new RegExp(`(?:和|跟|与)?${partial[1]}`), '').replace(/一起/gu, '').replace(/[、，]\s*(?=交|做|参加)/u, ''); return { status: 'corrected', entry: this.correctContent({ projectId, commitmentId: open[0]!.base!.commitmentId, content: next, evidenceEventId: input.evidenceEventId, now: input.now }) }; } }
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
  completeBatchFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'completed' | 'ambiguous' | 'none' } { const projectId = requiredText(input.projectId, 'project_id_required');
    if (/[？?]/u.test(input.text) || /(?:吗|呢|么)\s*[。.!！]?\s*$/u.test(input.text)) return { status: 'none' };
    if (/(?:明天|后天|下周|下个月|今晚|待会|稍后|会|要|将).*(?:做|交|完成|办|搞定)/u.test(input.text)) return { status: 'none' };
    if (!/(?:这两件|两件|三件|全部|都).*(?:做完|完成|办完|搞定|交了)|(?:做完|完成|办完|搞定).*(?:两件|都|全部)/u.test(input.text)) return { status: 'none' };
    const open = [...this.states(projectId).values()].filter((state) => state.base && !state.closed);
    if (open.length === 0) return { status: 'none' };
    if (open.length > 2) return { status: 'ambiguous' };
    const bases = open.map((state) => state.base!);
    const targets = open.filter((state) => recipientAllowsClose(state.base!, input.text, bases));
    if (targets.length === 0) return { status: 'ambiguous' };
    const now = input.now ?? Date.now();
    for (const state of targets) this.complete({ projectId, commitmentId: state.base!.commitmentId, evidenceEventId: input.evidenceEventId, now });
    return { status: 'completed' };
  }
  cancelBatchFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'cancelled' | 'ambiguous' | 'none' } { const projectId = requiredText(input.projectId, 'project_id_required');
    if (/[？?]/u.test(input.text) || /(?:吗|呢|么)\s*[。.!！]?\s*$/u.test(input.text)) return { status: 'none' };
    if (/(?:如果|要是|假如|万一|倘若|明天|后天|下周|下个月|今晚|待会|稍后|会|要|将)/u.test(input.text)) return { status: 'none' };
    if (!/(?:这两件|两件|三件|全部|都).*(?:不用做|不用了|取消|别做|不做了)/u.test(input.text)) return { status: 'none' };
    const open = [...this.states(projectId).values()].filter((state) => state.base && !state.closed);
    if (open.length === 0) return { status: 'none' };
    if (open.length > 2) return { status: 'ambiguous' };
    const bases = open.map((state) => state.base!);
    const targets = open.filter((state) => recipientAllowsClose(state.base!, input.text, bases));
    if (targets.length === 0) return { status: 'ambiguous' };
    const now = input.now ?? Date.now();
    for (const state of targets) this.cancel({ projectId, commitmentId: state.base!.commitmentId, evidenceEventId: input.evidenceEventId, now });
    return { status: 'cancelled' };
  }
  resetDue(input: { projectId: string; commitmentId: string; evidenceEventId: string; now?: number }): CommitmentEntry { const projectId = requiredText(input.projectId, 'project_id_required'); const commitmentId = requiredText(input.commitmentId, 'commitment_id_required'); const evidence = this.events.getEvent(requiredText(input.evidenceEventId, 'invalid_commitment_evidence')); if (!evidence || (evidence.projectId ?? '') !== projectId) throw commitmentError('invalid_commitment_evidence', input.evidenceEventId); const state = this.states(projectId).get(commitmentId); if (!state?.base) throw commitmentError('commitment_unknown', commitmentId); const now = input.now ?? Date.now(); this.appendMark(projectId, commitmentId, 'COMMITMENT_UPDATED', { dueAt: null, dueCondition: 'holiday-relative', evidenceEventId: evidence.eventId, at: now }, now); state.dueOverride = undefined; state.oneOffDue = undefined; state.dueConditionOverride = 'holiday-relative'; state.surfacedDueKey = undefined; state.dismissedDueKey = undefined; state.version += 1; for (const child of this.states(projectId).values()) { if (!child.base || child.closed || child.base.parentCommitmentId !== commitmentId) continue; this.appendMark(projectId, child.base.commitmentId, 'COMMITMENT_UPDATED', { dueAt: null, at: now }, now); child.dueOverride = undefined; child.oneOffDue = undefined; child.surfacedDueKey = undefined; child.dismissedDueKey = undefined; child.version += 1; } return toEntry(state, now)!; }
  rescheduleFromText(input: { projectId: string; text: string; evidenceEventId: string; commitmentId?: string; now?: number }): CommitmentEntry | undefined { if (!input.commitmentId && !/(?:改到|改成|改期|推迟|延后|挪到|推后|延至|调整到|提前到|改在|改为|调到)/u.test(input.text) && !(/^\s*(?:那就|就|确认|定)?\s*(?:(?:明天|后天|今天|下周|这周|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]|\d{1,2}号)\s*(?:凌晨|早上|上午|中午|下午|晚上)?\s*(?:\d{1,2}[:：]\d{2}|[一二三四五六七八九十两\d]{1,3}点(?:半|\d{1,2}分)?)?|\s*(?:凌晨|早上|上午|中午|下午|晚上)\s*(?:\d{1,2}[:：]\d{2}|[一二三四五六七八九十两\d]{1,3}点(?:半|\d{1,2}分)?))\s*(?:吧|啊|好了|就行|可以)?[。.!！]?\s*$/u.test(input.text) && /(?:月|号|点|周|星期|明天|今天|后天|[:：])/u.test(input.text))) return undefined; const projectId = requiredText(input.projectId, 'project_id_required'); const now = input.now ?? Date.now(); const zone = this.events.getProjectTimeZone(); const due = parseCommitmentDue(input.text, now, zone); if (due.dueAt === undefined) return undefined; const md = /(\d{1,2})月(\d{1,2})[日号]/u.exec(input.text); const hm = /(上午|中午|下午|晚上|深夜|凌晨)?\s*(\d{1,2})点(?:(半)|(\d{1,2})分)?/u.exec(input.text); let dueAt = due.dueAt; if (md && hm) { const dateOnly = parseCommitmentDue(`${md[1]}月${md[2]}号`, now, zone).dueAt; if (dateOnly !== undefined) { const [year, month, day] = localDateFor(dateOnly, zone).split('-').map(Number) as [number, number, number]; let hour = Number(hm[2]); let extraDay = 0; if ((hm[1] === '下午' || hm[1] === '晚上' || hm[1] === '深夜') && hour < 12) hour += 12; if (hm[1] === '凌晨' && hour === 12) hour = 0; if (hm[1] === '晚上' && hour === 12) { hour = 0; extraDay = 1; } if (hm[1] === '中午' && hour < 11) hour += 12; dueAt = zonedTime(year, month, day + extraDay, hour, hm[3] === '半' ? 30 : Number(hm[4] ?? 0), zone); } } if (md && dueAt !== undefined && !(hm && hm[1] === '晚上' && Number(hm[2]) === 12)) { const [, month, day] = localDateFor(dueAt, zone).split('-').map(Number) as [number, number, number]; if (month !== Number(md[1]) || day !== Number(md[2])) return undefined; } const states = [...this.states(projectId).values()]; const forced = input.commitmentId === undefined ? undefined : states.find((state) => state.base?.commitmentId === input.commitmentId && !state.closed); const candidates = forced === undefined ? states.filter((state) => state.base && !state.closed && state.base.parentCommitmentId === undefined && dueAtOf(state) === undefined) : [forced]; if (candidates.length !== 1) return undefined; const target = candidates[0]!.base!; const moved = this.reschedule({ projectId, commitmentId: target.commitmentId, dueAt, evidenceEventId: input.evidenceEventId, now }); if (target.owner === 'third-party' && /(?:改到|改成|改期|推迟|延后|挪到|推后|延至)/u.test(input.text)) { const signal = recognizeCommitments({ text: input.text, role: 'user', occurredAt: now, timeZone: zone }).find((item) => item.owner === 'third-party' && item.content); let next = signal?.content.replace(/^([\p{Script=Han}]{1,6}?)(?:又)?(?:说|称)?(?:改到|改成|改期到|推迟到|延后到|挪到|推后到|延至)/u, '$1答应'); if (!next) { const newTime = /(?:下下(?:周|星期|礼拜)[一二三四五六日天]|下周[一二三四五六日天]?|这周[一二三四五六日天]?|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]|明天|今天|后天|月底)(?:前|之前)?/u.exec(input.text)?.[0]; const oldTime = /(?:下下(?:周|星期|礼拜)[一二三四五六日天]|下周[一二三四五六日天]?|这周[一二三四五六日天]?|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]|明天|今天|后天|月底)(?:前|之前)?/u.exec(target.content)?.[0]; if (newTime) next = oldTime ? target.content.replace(oldTime, oldTime.endsWith('前') && !newTime.endsWith('前') ? `${newTime}前` : newTime) : `${target.content}（改到${newTime}）`; } if (next) { try { return this.correctContent({ projectId, commitmentId: target.commitmentId, content: next, evidenceEventId: input.evidenceEventId, now }); } catch {} } } return moved; }
  changeLead(input: { projectId: string; parentCommitmentId: string; leadMs: number; content?: string; evidenceEventId: string; now?: number }): CommitmentEntry[] { const projectId = requiredText(input.projectId, 'project_id_required'); const parentId = requiredText(input.parentCommitmentId, 'commitment_id_required'); const evidence = this.events.getEvent(requiredText(input.evidenceEventId, 'invalid_commitment_evidence')); if (!evidence || (evidence.projectId ?? '') !== projectId) throw commitmentError('invalid_commitment_evidence', input.evidenceEventId); const parent = this.states(projectId).get(parentId); if (!parent?.base) throw commitmentError('commitment_unknown', parentId); const now = input.now ?? Date.now(); const due = dueAtOf(parent); const updated: CommitmentEntry[] = []; for (const child of this.states(projectId).values()) { if (!child.base || child.closed || child.base.parentCommitmentId !== parentId) continue; const childDue = due === undefined ? undefined : due - input.leadMs; this.appendMark(projectId, child.base.commitmentId, 'COMMITMENT_UPDATED', { ...(childDue === undefined ? {} : { dueAt: childDue }), leadMs: input.leadMs, ...(input.content === undefined ? {} : { content: input.content }), evidenceEventId: evidence.eventId, at: now }, now); child.leadOverride = input.leadMs; if (input.content !== undefined) child.contentOverride = input.content; if (childDue !== undefined) { child.dueOverride = childDue; child.oneOffDue = undefined; child.surfacedDueKey = undefined; child.dismissedDueKey = undefined; } child.version += 1; updated.push(toEntry(child, now)!); } return updated; }
  skipOccurrence(input: { projectId: string; commitmentId: string; evidenceEventId: string; now?: number }): CommitmentEntry { const projectId = requiredText(input.projectId, 'project_id_required');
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
    const next = nextRecurrence((state.oneOffDue !== undefined ? (state.dueOverride ?? state.base?.dueAt) : entry.dueAt) ?? now, days, months, state.base?.recurrenceYears, state.base?.recurrenceMonth, state.base?.recurrenceDay, now, resolveTimeZone(this.events.getProjectTimeZone()));
    this.appendMark(projectId, commitmentId, 'COMMITMENT_SKIPPED', { dueKey, dueAt: next, evidenceEventId: evidence.eventId, at: now }, now);
    state.dueOverride = next; state.oneOffDue = undefined;
    for (const child of this.states(projectId).values()) { const leadMs = child.leadOverride ?? child.base?.leadMs; if (!child.base || child.closed || child.base.parentCommitmentId !== commitmentId || leadMs === undefined) continue; const childDue = next - leadMs; this.appendMark(projectId, child.base.commitmentId, 'COMMITMENT_UPDATED', { dueAt: childDue, at: now }, now); child.dueOverride = childDue; child.surfacedDueKey = undefined; child.dismissedDueKey = undefined; child.version += 1; }
    state.resumeAt = undefined;
    state.surfacedDueKey = undefined;
    state.dismissedDueKey = undefined;
    state.version += 1;
    return toEntry(state, now)!;
  }
  changeRecurrenceFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'skipped' | 'rescheduled' | 'cancelled' | 'ambiguous' | 'none' } { const projectId = requiredText(input.projectId, 'project_id_required');
    const single = /(?:改到|挪到|移到)(?:下周|下星期|下礼拜)?(?:周|星期|礼拜)?([一二三四五六日天]).*(?:只这一次|就这一次|那一次|那次)/u.exec(input.text);
    if (single) { const states = this.states(projectId); const recurring = [...states.values()].filter((state) => state.base && !state.closed && ((state.base.recurrenceDays ?? 0) > 0 || (state.base.recurrenceMonths ?? 0) > 0 || (state.base.recurrenceYears ?? 0) > 0)); const matches = recurring.filter((state) => sharesCommitmentContent(state.base!.content, input.text)); if (matches.length === 0 && recurring.length === 1) matches.push(recurring[0]!); if (matches.length === 1) { const state = matches[0]!; const due = dueAtOf(state) ?? input.now ?? Date.now(); const zone = resolveTimeZone(this.events.getProjectTimeZone()); const [year, month, day] = localDateFor(due, zone).split('-').map(Number) as [number, number, number]; const targetWeekday = ({ 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 } as Record<string, number>)[single[1]!]!; const currentWeekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7; const delta = (targetWeekday - currentWeekday + 7) % 7 || 7; const oneOffDue = zonedTime(year, month, day + delta, 0, 0, zone) + (due - zonedTime(year, month, day, 0, 0, zone)); const at = input.now ?? Date.now(); this.appendMark(projectId, state.base!.commitmentId, 'COMMITMENT_UPDATED', { oneOffDue, evidenceEventId: input.evidenceEventId, at }, at); state.oneOffDue = oneOffDue; state.surfacedDueKey = undefined; state.dismissedDueKey = undefined; for (const child of states.values()) { const leadMs = child.leadOverride ?? child.base?.leadMs; if (!child.base || child.closed || child.base.parentCommitmentId !== state.base!.commitmentId || leadMs === undefined) continue; const childDue = oneOffDue - leadMs; this.appendMark(projectId, child.base.commitmentId, 'COMMITMENT_UPDATED', { dueAt: childDue, at }, at); child.dueOverride = childDue; child.surfacedDueKey = undefined; child.dismissedDueKey = undefined; child.version += 1; } state.version += 1; return { status: 'rescheduled' }; } }
    if (!/(取消|不开了|不进行|停办|停掉|别开了|不交了|不付了|不再交|不再付|不续了)/u.test(input.text)) return { status: 'none' };
    const states = this.states(projectId);
    const recurring = [...states.values()].filter((state) => state.base && !state.closed && ((state.base.recurrenceDays ?? 0) > 0 || (state.base.recurrenceMonths ?? 0) > 0 || (state.base.recurrenceYears ?? 0) > 0));
    const openBases = [...states.values()].filter((state) => state.base && !state.closed).map((state) => state.base!);
    let matches = recurring.filter((state) => sharesCommitmentContent(state.base!.content, input.text));
    if (matches.length === 0 && /(那次|只这一次|之后照常)/u.test(input.text) && recurring.length === 1) matches.push(recurring[0]!);
    if (matches.length === 0) return { status: 'none' };
    matches = matches.filter((state) => recipientAllowsClose(state.base!, input.text, openBases));
    if (matches.length !== 1) return { status: 'ambiguous' };
    const commitmentId = matches[0]!.base!.commitmentId;
    const now = input.now ?? Date.now();
    if (/(以后都不|以后不|再也不|全部取消|以后都别|永久取消|彻底取消|系列取消)/u.test(input.text)) { this.cancel({ projectId, commitmentId, evidenceEventId: input.evidenceEventId, now });
      return { status: 'cancelled' };
    }
    this.skipOccurrence({ projectId, commitmentId, evidenceEventId: input.evidenceEventId, now });
    return { status: 'skipped' };
  }
  cancelMinuteFromText(input: { projectId: string; text: string; evidenceEventId: string; now?: number }): { status: 'cancelled' | 'ambiguous' | 'none' } { const projectId = requiredText(input.projectId, 'project_id_required');
    if (!/(?:不用|不要|别|无需)(?:再)?提醒/u.test(input.text)) return { status: 'none' };
    const target = (/(?:不用|不要|别|无需)(?:再)?提醒(?:我)?\s*([^，,。！!；;\s]*)/u.exec(input.text)?.[1] ?? '').replace(/[了。！!\s]/gu, '').trim();
    const open = [...this.states(projectId).values()].filter((state) => state.base && !state.closed);
    let matches = open.filter((state) => state.base!.relativeMinutes === true);
    if (target) matches = matches.filter((state) => state.base!.content.includes(target));
    if (matches.length === 0) return { status: 'none' };
    const bases = open.map((state) => state.base!);
    matches = matches.filter((state) => recipientAllowsClose(state.base!, input.text, bases));
    if (matches.length !== 1) return { status: 'ambiguous' };
    this.cancel({ projectId, commitmentId: matches[0]!.base!.commitmentId, evidenceEventId: input.evidenceEventId, now: input.now });
    return { status: 'cancelled' };
  }
  reschedule(input: { projectId: string;
    commitmentId: string;
    dueAt: number;
    reason?: string;
    evidenceEventId?: string;
    now?: number;
  }): CommitmentEntry { const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', commitmentId);
    if (state.closed) return entry;
    if (!Number.isFinite(input.dueAt) || input.dueAt <= 0) { throw commitmentError('invalid_commitment_due', String(input.dueAt));
    }
    const version = state.version + 1;
    this.appendMark(projectId, commitmentId, 'COMMITMENT_RESCHEDULED', { dueAt: input.dueAt, dueCondition: null, ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}), ...(input.evidenceEventId ? { evidenceEventId: input.evidenceEventId } : {}), at: now, version, }, now);
    state.dueOverride = input.dueAt; state.dueConditionOverride = null;
    state.resumeAt = undefined;
    state.surfacedDueKey = undefined;
    state.dismissedDueKey = undefined;
    state.version = version;
    for (const child of this.states(projectId).values()) { const leadMs = child.leadOverride ?? child.base?.leadMs;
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
  complete(input: { projectId: string; commitmentId: string; evidenceEventId: string; now?: number }): CommitmentEntry { const projectId = requiredText(input.projectId, 'project_id_required');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(requiredText(input.commitmentId, 'commitment_id_required'));
    const entry = state ? toEntry(state, now) : null;
    if (!state || !entry) throw commitmentError('commitment_unknown', input.commitmentId);
    if (state.closed) return entry;
    const days = state.base?.recurrenceDays;
    const months = state.base?.recurrenceMonths;
    const years = state.base?.recurrenceYears;
    if ((days && days > 0) || (months && months > 0) || (years && years > 0)) { const evidence = this.events.getEvent(input.evidenceEventId);
      if (!evidence || (evidence.projectId ?? '') !== projectId) throw commitmentError('invalid_commitment_evidence', input.evidenceEventId);
      const next = nextRecurrence((state.oneOffDue !== undefined ? (state.dueOverride ?? state.base?.dueAt) : dueAtOf(state)) ?? now, days, months, state.base?.recurrenceYears, state.base?.recurrenceMonth, state.base?.recurrenceDay, now, resolveTimeZone(this.events.getProjectTimeZone()));
      this.appendMark(projectId, state.base!.commitmentId, 'COMMITMENT_UPDATED', { dueAt: next, occurrenceCompleted: true, completionAt: evidence.occurredAt, evidenceEventId: evidence.eventId, at: now }, now);
      state.lastCompletionAt = evidence.occurredAt;
      state.dueOverride = next; state.oneOffDue = undefined;
      for (const child of this.states(projectId).values()) { const leadMs = child.leadOverride ?? child.base?.leadMs; if (!child.base || child.closed || child.base.parentCommitmentId !== state.base!.commitmentId || leadMs === undefined) continue; const childDue = next - leadMs; this.appendMark(projectId, child.base.commitmentId, 'COMMITMENT_UPDATED', { dueAt: childDue, at: now }, now); child.dueOverride = childDue; child.surfacedDueKey = undefined; child.dismissedDueKey = undefined; child.version += 1; }
      state.resumeAt = undefined;
      state.surfacedDueKey = undefined;
      state.dismissedDueKey = undefined;
      state.version += 1;
      return toEntry(state, now)!;
    }
    return this.close(input, 'completed');
  }
  cancel(input: { projectId: string; commitmentId: string; evidenceEventId: string; now?: number }): CommitmentEntry { return this.close(input, 'cancelled');
  }
  audit(input: { projectId: string; commitmentId?: string }): CommitmentAuditEntry[] { const projectId = requiredText(input.projectId, 'project_id_required');
    return this.loadProjectRows(projectId)
      .filter((row) => input.commitmentId === undefined || row.payload.commitmentId === input.commitmentId)
      .map((row) => ({ commitmentId: String(row.payload.commitmentId ?? ''), eventType: row.event.eventType as CommitmentEventType, payload: row.payload, occurredAt: row.event.occurredAt, }));
  }
  private close( input: { projectId: string; commitmentId: string; evidenceEventId: string; now?: number }, status: 'completed' | 'cancelled', ): CommitmentEntry { const projectId = requiredText(input.projectId, 'project_id_required');
    const commitmentId = requiredText(input.commitmentId, 'commitment_id_required');
    const evidenceEventId = requiredText(input.evidenceEventId, 'invalid_commitment_evidence');
    const now = input.now ?? Date.now();
    const state = this.states(projectId).get(commitmentId);
    if (!state?.base) throw commitmentError('commitment_unknown', commitmentId);
    const evidence = this.events.getEvent(evidenceEventId);
    if (!evidence || (evidence.projectId ?? '') !== projectId) { throw commitmentError('invalid_commitment_evidence', evidenceEventId);
    }
    if (state.closed) return toEntry(state, now)!;
    this.appendClosed(projectId, state.base, { status, at: now, sourceRefs: uniqRefs([...state.base.sourceRefs, refOf(evidence)]), }, now);
    state.closed = { status, at: now, sourceRefs: uniqRefs([...state.base.sourceRefs, refOf(evidence)]) };
    for (const child of this.states(projectId).values()) { if (!child.base || child.closed || child.base.parentCommitmentId !== commitmentId) continue; const closed = { status, at: now, sourceRefs: uniqRefs([...child.base.sourceRefs, refOf(evidence)]) }; this.appendClosed(projectId, child.base, closed, now); child.closed = closed; child.version += 1; }
    state.version += 1;
    return toEntry(state, now)!;
  }
  private entries(projectId: string, now: number): CommitmentEntry[] { const out: CommitmentEntry[] = [];
    for (const state of this.states(projectId).values()) { const entry = toEntry(state, now);
      if (entry) out.push(entry);
    }
    return out.sort((a, b) => (a.dueAt ?? MAX_TIME) - (b.dueAt ?? MAX_TIME) || b.openedAt - a.openedAt);
  }
  private derive(projectId: string, stored: Map<string, StoredCommitment> = new Map()): DerivedCommitment[] { const derived: DerivedCommitment[] = [];
    const byId = new Map<string, DerivedCommitment>();
    for (const state of stored.values()) { if (!state.base || state.closed) continue;
      derived.push(state.base);
      byId.set(state.base.commitmentId, state.base);
    }
    for (const event of this.messageEvents(projectId)) { const text = textOf(event).trim();
      if (!text || (event.role === 'assistant' && (/^(?:已更正承诺|已关闭承诺|已完成承诺|没找到承诺|已把「|我会提醒|已帮你|已记下|我记下|请给我|你指的是|请问|需要我|要不要|你要|请确认|我已经|我会告诉你|我会跟你|我会把|我这边只记了|之前聊过的|我这边没有|等你明天|我也可以|我可以|要不要我|需要我|要我|让我|我来帮你|我主动|或者把.{0,30}给我|把.{0,30}(?:给我|发我|告诉我)|你说说|能跟我说说)/u.test(text) || /我会把[^。！？]{0,16}(?:提给你|给你确认)/u.test(text) || /(?:让我|我来帮你|我主动|我也可以|我可以|要不要我|需要我)[^，,。！？]{0,20}(?:提醒|问|帮|盯|来|看|查)/u.test(text) || /(?:或者|还是)?把[^，,。！？]{0,30}给我/u.test(text) || /[？?]\s*$/u.test(text)))) continue;
      let matchedCompletion = false;
      const clauses = text.split(/[，,。;；！!\n]+/u).map((part) => part.trim()).filter(Boolean); for (let clauseIndex = 0; clauseIndex < clauses.length; clauseIndex += 1) { const clause = clauses[clauseIndex]!; if (/[？?]|(?:吗|呢)[。.!！]?\s*$/u.test(clause.replace(/https?:\/\/[!-~]+/giu, ''))) continue; const completion = completionEvidence(clause);
        const cancellation = cancellationEvidence(clause); const conditionCandidate = !completion && !cancellation && derived.some((promise) => !promise.closed && promise.dueCondition && ownerMatches(promise.owner, event));
        if (!completion && !cancellation && !conditionCandidate) continue;
        const closingOpen = derived.filter((other) => !other.closed && ownerMatches(other.owner, event));
        for (const promise of derived) { if (event.role !== 'user' && promise.owner !== 'agent') continue; const firstPerson = /^\s*(?:今天|明天|昨天|刚才|刚刚)?\s*(?:我|我们|咱们)/u.test(clause) && !/(?:听说|据说)/u.test(clause); const nonOwnerReport = !firstPerson && /^\s*(?:今天|明天|昨天|刚才|刚刚)?\s*[\p{Script=Han}]{1,4}(?:说|讲|称)/u.test(clause); const thirdPersonReport = /^\s*(?:今天|明天|昨天|前天|刚才|刚刚|晚上|上午|下午|早上)?\s*(?:他们|她们|它们|他|她|它|别人|人家|对方|有人)/u.test(clause); const hypothetical = /如果|假如|万一|倘若|假设(?!检验)|(?<![主只不])要是/u.test(clause); if ((promise.owner === 'user' && (nonOwnerReport || thirdPersonReport) && !/(?:替|帮|代)我/u.test(clause)) || (promise.owner !== 'agent' && hypothetical)) continue; const recurring = (promise.recurrenceDays ?? 0) > 0 || (promise.recurrenceMonths ?? 0) > 0 || (promise.recurrenceYears ?? 0) > 0;
          if ((promise.closed && !recurring) || !ownerMatches(promise.owner, event)) continue;
          if (promise.owner === 'third-party' && event.role === 'user') { const stripped = promise.content.replace(/^(?:大后天|后天|明天|今天|今晚|这周|本周|下周|下个月|月底|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上|早上)\s*/u, ''); const actor = /^([\p{Script=Han}]{2,4}?)(?:答应|承诺|说好|表示|会|将|称|说)/u.exec(stripped)?.[1] ?? /^([\p{Script=Han}]{2,3})(?=交|发|送|给|还|退|付|寄|来|去|做|完成|处理|确认|联系|通知|安排|准备)/u.exec(stripped)?.[1]; const actorIndex = actor ? clause.indexOf(actor) : -1; if (actor && (actorIndex < 0 || /(?:给|向|找|跟|和|与|替|帮|代|(?<![因认以])为|提醒|问|告诉|联系|通知|发|送|寄|交|转)(?:了|过|给|到)?\s*$/.test(clause.slice(0, actorIndex)))) continue; }
          const named = /(?:和|跟|给|与|提醒)(?!我|你|您|他|她|它|咱们)([\p{Script=Han}]{2,3})(?=[，,。；;]|交|开|吃|送|打|确认|预算|表|报告|文件|会)/u.exec(promise.content)?.[1]; if (named && !clause.includes(named)) continue;
          const ownSource = promise.sourceRefs.some((ref) => ref.eventId === event.eventId); const conditionParts = ownSource ? [] : conditionComponents(promise.dueCondition); const conditionSeen = conditionParts.length > 1 ? (promise.conditionParts ?? (promise.conditionParts = new Set<string>())) : undefined; if (conditionSeen) for (const part of conditionParts) { if (conditionMatch(clause, `${part}的话`)) conditionSeen.add(part); else if (conditionSeen.has(part) && conditionWithdrawn(clause, `${part}的话`, promise.conditionSatisfiedAt !== undefined)) { conditionSeen.clear(); if (promise.conditionSatisfiedAt !== undefined) { promise.conditionSatisfiedAt = undefined; promise.conditionOverturnedAt = event.occurredAt; promise.conditionEvidenceEventId = event.eventId; } } } const conditionHit = !ownSource && ((conditionSeen !== undefined && conditionParts.every((part) => conditionSeen.has(part))) || conditionFulfilled(clause, promise.dueCondition)); const conditionWithdrawnNow = !ownSource && Boolean(promise.dueCondition && conditionWithdrawn(clause, promise.dueCondition, promise.conditionSatisfiedAt !== undefined)); if (conditionHit && !conditionWithdrawnNow) { if (promise.conditionSatisfiedAt === undefined) { promise.conditionSatisfiedAt = event.occurredAt; promise.conditionOverturnedAt = undefined; promise.conditionEvidenceEventId = event.eventId; } continue; } if (promise.dueCondition && promise.conditionSatisfiedAt !== undefined && conditionWithdrawnNow) { promise.conditionSatisfiedAt = undefined; promise.conditionOverturnedAt = event.occurredAt; promise.conditionEvidenceEventId = event.eventId; promise.conditionParts?.clear(); continue; } const shared = sharesCommitmentContent(promise.content, clause) || (/会议/u.test(clause) && /开会/u.test(promise.content)) || (/开会/u.test(clause) && /会议/u.test(promise.content)); if (!shared) continue;
          const seriesCancel = /(?:以后都不|以后不|再也不|全部取消|以后都别|永久取消|彻底取消|系列取消)/u.test(clause); const failureText = /(?:被退回|退回|被拒|驳回|没通过|未通过|失败|没成功|没办成|没交上|退回了|被退|没批|白跑|没成|不成功)/u; const nextClause = clauses[clauseIndex + 1]; const clauseFailed = completion === 'completed' && (failureText.test(clause) || Boolean(nextClause && failureText.test(nextClause) && !derived.some((other) => other !== promise && sharesCommitmentContent(other.content, nextClause)))); if (clauseFailed) continue;
          if (completion === 'completed') { const actionGroups: Record<string, string> = { 送: '发', 寄: '发', 转: '发', 回复: '回', 答复: '回', 提交: '交', 上传: '发' }; const actionTokens = (value: string) => new Set(Array.from(value.matchAll(/(?:发|回|交|提交|送|寄|转|做|弄|处理|安排|确认|联系|上传|准备|续|签|订|约|问|查|修|改|写|跑|打|完成|跟进|催|提醒|通知|告诉|更新|还|补|整理|放|接|看|取|拿|见|复查|体检|陪|带|盘|列|收)/gu), (match) => actionGroups[match[0]] ?? match[0])); const promiseActions = actionTokens(promise.content); const evidenceActions = actionTokens(clause); if (promiseActions.size > 0 && evidenceActions.size > 0 && ![...promiseActions].some((action) => evidenceActions.has(action))) continue; }
          if (cancellation && !/(?:我(?:一个人|自己|来)|由我来|还是我)/u.test(text) && !/我(?:也|自己)?不做了/u.test(text) && !(/(?:[\p{Script=Han}]{2,3})(?:也)?不做了/u.test(text) && !/(?:取消|整条|不用做|别做)/u.test(text)) && (!recurring || seriesCancel)) { if (!recipientAllowsClose(promise, clause, closingOpen)) continue; promise.closed = { status: 'cancelled', at: event.occurredAt, sourceRefs: uniqRefs([...promise.sourceRefs, refOf(event)]), };
          } else if (completion === 'completed') { if (!recipientAllowsClose(promise, clause, closingOpen)) continue; const zone = resolveTimeZone(this.events.getProjectTimeZone()); const dayOf = (value: number) => { const [y, m, d] = localDateFor(value, zone).split('-').map(Number); return Date.UTC(y!, m! - 1, d!); }; const pastClaim = /(?:昨天|昨日|前天|上周|上星期|上礼拜)/u.exec(clause); if (pastClaim && dayOf(promise.openedAt) > dayOf(event.occurredAt) - (pastClaim[0] === '前天' ? 2 : pastClaim[0] === '上周' || pastClaim[0] === '上星期' || pastClaim[0] === '上礼拜' ? 7 : 1) * 86400000) { promise.ambiguousEvidenceEventId = event.eventId; continue; } const evidenceCues = commitmentContentCues(clause); const score = (content: string) => { const wanted = new Set(commitmentContentCues(content)); let count = 0; for (const cue of evidenceCues) if (wanted.has(cue)) count += 1; return count; }; const myScore = score(promise.content); const namedOk = (content: string) => { const name = /(?:和|跟|给|与|提醒)([\p{Script=Han}]{2,3})(?=[，,。；;]|交|开|吃|送|打|确认|预算|表|报告|文件|会)/u.exec(content)?.[1]; return !name || clause.includes(name); }; const better = derived.some((other) => other !== promise && (!other.closed || other.closed.at === event.occurredAt) && !(other.owner === 'user' && nonOwnerReport) && !(other.owner !== 'agent' && hypothetical) && ownerMatches(other.owner, event) && namedOk(other.content) && sharesCommitmentContent(other.content, clause) && score(other.content) > myScore);
            if (!better) { promise.closed = { status: 'completed', at: event.occurredAt, sourceRefs: uniqRefs([...promise.sourceRefs, refOf(event)]), };
            matchedCompletion = true; }
          } else if (!promise.closed) { promise.ambiguousEvidenceEventId = event.eventId;
          } } }
      if (!matchedCompletion && BARE_COMPLETION.test(text.trim())) { const bareOwned = event.role === 'user' ? derived.filter((promise) => !promise.closed && promise.parentCommitmentId === undefined && ownerMatches(promise.owner, event)) : []; const candidates = bareOwned.filter((promise) => { const surfacedAt = stored.get(promise.commitmentId)?.surfacedAt; return surfacedAt !== undefined && event.occurredAt >= surfacedAt && event.occurredAt - surfacedAt <= 24 * 60 * 60 * 1000; }); if (candidates.length === 0 && bareOwned.length === 1) candidates.push(bareOwned[0]!);
        if (candidates.length === 1) { candidates[0]!.closed = { status: 'completed', at: event.occurredAt, sourceRefs: uniqRefs([...candidates[0]!.sourceRefs, refOf(event)]), }; for (const child of derived) if (!child.closed && (candidates[0]!.recurrenceDays ?? 0) === 0 && (candidates[0]!.recurrenceMonths ?? 0) === 0 && (candidates[0]!.recurrenceYears ?? 0) === 0 && child.parentCommitmentId === candidates[0]!.commitmentId) child.closed = { status: 'completed', at: event.occurredAt, sourceRefs: uniqRefs([...child.sourceRefs, refOf(event)]) };
        } }
      const completes = metadataOf(event).completesCommitment;
      if (typeof completes === 'string') { const target = byId.get(completes);
        if (target && !target.closed) { target.closed = { status: 'completed', at: event.occurredAt, sourceRefs: uniqRefs([...target.sourceRefs, refOf(event)]), };
        } }
      const eventTimeZone = this.events.getProjectTimeZone();
      const signals = event.role === 'system' || event.rawEventType === 'task_event' ? [] : recognizeCommitments({ text, role: event.role ?? 'user', occurredAt: event.occurredAt, timeZone: eventTimeZone }).map((signal) => commitmentSignalWithIndependentDue(signal, event.occurredAt, eventTimeZone));
      signals.forEach((signal, index) => { if (signal.owner === 'third-party' && /(?:改到|改成|改期|推迟|延后|挪到|推后|延至)/u.test(text)) { const moved = derived.find((promise) => promise.owner === 'third-party' && !promise.closed && sharesCommitmentContent(promise.content, signal.content)); if (moved) { if (signal.dueAt !== undefined) { moved.dueAt = signal.dueAt; moved.rescheduledDueAt = signal.dueAt; moved.rescheduleEvidenceEventId = event.eventId; moved.rescheduleAt = event.occurredAt; } const nextContent = signal.content.replace(/^([\p{Script=Han}]{1,6}?)(?:又)?(?:说|称)?(?:改到|改成|改期到|推迟到|延后到|挪到|推后到|延至)/u, '$1答应'); if (nextContent && nextContent !== moved.content) moved.rescheduledContent = nextContent; return; } } const commitmentId = commitmentIdOf(projectId, event.eventId, commitmentSignalSlot(signal) ?? index);
        if (byId.has(commitmentId)) return;
        const promise: DerivedCommitment = { commitmentId, owner: signal.owner, agentId: signal.owner === 'agent' ? agentIdOf(event) : undefined, content: signal.content, recipient: signal.recipient, dueAt: signal.dueAt, dueCondition: signal.dueCondition, recurrenceDays: signal.recurrenceDays, recurrenceMonths: signal.recurrenceMonths, recurrenceYears: signal.recurrenceYears, recurrenceMonth: signal.recurrenceMonth, recurrenceDay: signal.recurrenceDay, relativeMinutes: signal.relativeMinutes, parentCommitmentId: typeof signal.leadFor === 'number' ? commitmentIdOf(projectId, event.eventId, signal.leadFor) : undefined, leadMs: signal.leadMs, confidence: signal.confidence, sourceRefs: [refOf(event)], openedAt: event.occurredAt, };
        derived.push(promise);
        byId.set(commitmentId, promise);
      });
    }
    const structuredPromises = readStructuredRecords(this.events.getDatabase(), projectId, 'promise');
    const timeZone = this.events.getProjectTimeZone();
    const provenanceOf = (sourceRefs: MemorySourceRef[], content: string, owner: CommitmentOwner): { recipient: string; dueAt: number | undefined } | undefined => {
      const eventIds = [...new Set(sourceRefs.map((ref) => ref.eventId).filter((eventId): eventId is string => typeof eventId === 'string' && eventId.length > 0))].sort();
      if (eventIds.length === 0) return undefined;
      const sourceEvents = eventIds.map((eventId) => this.events.getEvent(eventId));
      if (sourceEvents.some((event) => !event || (event.projectId ?? '') !== projectId || metadataOf(event).memoryExcluded === true)) return undefined;
      const signals = sourceEvents.map((event) => sourceBackedCommitments({ text: textOf(event!), role: event!.role ?? 'user', occurredAt: event!.occurredAt, timeZone, owner, content }));
      if (signals.some((entries) => entries.length !== 1)) return undefined;
      const first = signals[0]![0]!;
      const recipient = (first.recipient ?? '').trim();
      const dueAt = first.dueAt ?? undefined;
      for (const entries of signals) { const signal = entries[0]!;
        if ((signal.recipient ?? '').trim() !== recipient || (signal.dueAt ?? undefined) !== dueAt) return undefined;
      }
      return { recipient, dueAt };
    };
    for (const record of structuredPromises) {
      if (!record.attached || !record.owner || !record.value.trim() || record.evidenceEventIds.length === 0) continue;
      const evidenceIds = [...new Set(record.evidenceEventIds)].sort();
      const events = evidenceIds.map((eventId) => this.events.getEvent(eventId));
      if (events.some((event) => !event || (event.projectId ?? '') !== projectId || metadataOf(event).memoryExcluded === true)) continue;
      const presentEvents = events.filter((event): event is MemoryEvent => Boolean(event));
      const backed = presentEvents.map((event) => {
        const signals = sourceBackedCommitments({ text: textOf(event), role: event.role ?? 'user', occurredAt: event.occurredAt, timeZone, owner: record.owner, content: record.value });
        return signals.length === 1 ? signals[0]! : null;
      });
      if (backed.some((signal) => signal === null)) continue;
      const backing = backed[0]!;
      const agentIds = backing.owner === 'agent' ? new Set(presentEvents.map((event) => agentIdOf(event))) : new Set<string | undefined>([undefined]);
      if (backing.owner === 'agent' && (agentIds.size !== 1 || ![...agentIds][0])) continue;
      const agentId = backing.owner === 'agent' ? [...agentIds][0]! : undefined;
      const signatures = new Set(backed.map((signal) => JSON.stringify({ owner: signal!.owner, dueAt: signal!.dueAt ?? null, dueCondition: signal!.dueCondition ?? null, recipient: signal!.recipient ?? null, confidence: signal!.confidence, agentId })));
      if (signatures.size !== 1) continue;
      const exactFact = commitmentEvidenceKey(record.value.trim());
      const slotReuse = presentEvents.some((event, index) => {
        const slot = commitmentSignalSlot(backed[index]!);
        if (slot === undefined) return false;
        const rawId = commitmentIdOf(projectId, event.eventId, slot);
        const derivedMatch = derived.some((promise) => promise.commitmentId === rawId
          && promise.owner === backing.owner
          && (promise.agentId ?? '') === (agentId ?? '')
          && promise.sourceRefs.some((ref) => ref.eventId === event.eventId));
        const base = stored.get(rawId)?.base;
        const storedMatch = Boolean(base
          && base.owner === backing.owner
          && (base.agentId ?? '') === (agentId ?? '')
          && base.sourceRefs.some((ref) => ref.eventId === event.eventId));
        return derivedMatch || storedMatch;
      });
      if (slotReuse) continue;
      const factContent = record.value.trim();
      const dueCondition = backing.dueCondition ?? '';
      const recipient = backing.recipient ?? '';
      const effectiveDerived = derived.filter((promise) => {
        const collision = stored.get(promise.commitmentId);
        if (!collision?.base || !collision.closed) return true;
        const base = collision.base;
        const sameAccount = base.owner === backing.owner && (base.agentId ?? '') === (agentId ?? '');
        const sameFact = commitmentEvidenceKey(base.content) === exactFact;
        return sameAccount && sameFact;
      });
      const sameFactCandidates = [
        ...effectiveDerived,
        ...[...stored.values()].map((state) => state.base).filter((base): base is BasePromise => Boolean(base)),
      ];
      const conflicts = sameFactCandidates.some((candidate) => {
        if (candidate.owner !== backing.owner || (candidate.agentId ?? '') !== (agentId ?? '')) return false;
        const candidateEvents = new Set(candidate.sourceRefs.map((ref) => ref.eventId).filter((eventId): eventId is string => Boolean(eventId)));
        const sharedSource = evidenceIds.some((eventId) => candidateEvents.has(eventId));
        if (!sharedSource && commitmentEvidenceKey(candidate.content) !== exactFact) return false;
        const candidateProvenance = provenanceOf(candidate.sourceRefs, candidate.content, candidate.owner);
        if (!candidateProvenance) return true;
        const recipient = (backing.recipient ?? '').trim();
        const dueAt = backing.dueAt ?? undefined;
        if (sharedSource) {
          if (recipient && recipient !== candidateProvenance.recipient) return false;
          if (dueAt !== undefined && dueAt !== candidateProvenance.dueAt) return false;
          return true;
        }
        const differentRecipient = Boolean(candidateProvenance.recipient && recipient && candidateProvenance.recipient !== recipient);
        const differentDue = typeof candidateProvenance.dueAt === 'number' && typeof dueAt === 'number' && candidateProvenance.dueAt !== dueAt;
        return !(differentRecipient || differentDue);
      });
      if (conflicts) continue;
      const commitmentId = structuredPromiseId(projectId, backing.owner, agentId, factContent, evidenceIds, backing.dueAt, dueCondition, recipient);
      if (byId.has(commitmentId)) continue;
      const promise: DerivedCommitment = {
        commitmentId,
        owner: backing.owner,
        ...(backing.owner === 'agent' && agentId ? { agentId } : {}),
        content: factContent,
        ...(backing.dueAt !== undefined ? { dueAt: backing.dueAt } : {}),
        ...(backing.dueCondition ? { dueCondition: backing.dueCondition } : {}),
        confidence: backing.confidence,
        ...(backing.recipient ? { recipient: backing.recipient } : {}),
        sourceRefs: uniqRefs([...presentEvents].sort((left, right) => left.eventId.localeCompare(right.eventId)).map(refOf)),
        openedAt: Math.min(...presentEvents.map((event) => event.occurredAt)),
      };
      structuredDerivedPromises.add(promise);
      derived.push(promise);
      byId.set(commitmentId, promise);
    }
    return derived;
  }
  private messageEvents(projectId: string): MemoryEvent[] { const out: MemoryEvent[] = [];
    const filters = { projectId: [projectId], eventType: ['RAW_EVENT_RECORDED' as const], order: 'desc' as const };
    for (let page = 1; out.length < RAW_EVENT_WINDOW; page += 1) { const result = this.events.queryEvents(page, LEDGER_PAGE_SIZE, filters);
      if (result.records.length === 0) break;
      out.push(...result.records);
      if (out.length >= result.total) break;
    }
    return out.reverse().filter((event) => (event.rawEventType === undefined || event.rawEventType === 'message' || event.rawEventType === 'task_event' || typeof metadataOf(event).completesCommitment === 'string') && metadataOf(event).memoryExcluded !== true);
  }
  private states(projectId: string): Map<string, StoredCommitment> { const states = new Map<string, StoredCommitment>();
    for (const row of this.loadProjectRows(projectId)) { const commitmentId = typeof row.payload.commitmentId === 'string' ? row.payload.commitmentId : '';
      if (!commitmentId) continue;
      const state = states.get(commitmentId) ?? { version: 0, snoozeCount: 0 };
      const eventType = row.event.eventType as CommitmentEventType;
      if (eventType === 'COMMITMENT_OPENED') { state.base = baseFromPayload(row.payload);
        state.version = Number(row.payload.version ?? state.version + 1);
      } else if (eventType === 'COMMITMENT_CLOSED') { state.closed = { status: row.payload.status === 'cancelled' ? 'cancelled' : 'completed', at: Number(row.payload.closedAt ?? row.event.occurredAt), sourceRefs: Array.isArray(row.payload.sourceRefs) ? row.payload.sourceRefs as MemorySourceRef[] : [], };
        state.version = Number(row.payload.version ?? state.version + 1);
      } else if (eventType === 'COMMITMENT_SURFACED') { state.surfacedDueKey = Number(row.payload.dueKey ?? 0);
        state.surfacedAt = Number(row.payload.at ?? row.event.occurredAt);
      } else if (eventType === 'COMMITMENT_ASKED') { state.askedAt = Number(row.payload.at ?? row.event.occurredAt);
      } else if (eventType === 'COMMITMENT_DISMISSED') { state.dismissedDueKey = Number(row.payload.dueKey ?? 0);
      } else if (eventType === 'COMMITMENT_SNOOZED') { state.resumeAt = Number(row.payload.resumeAt ?? row.event.occurredAt);
        state.snoozeCount += 1;
      } else if (eventType === 'COMMITMENT_SKIPPED') { state.dueOverride = Number(row.payload.dueAt); state.oneOffDue = undefined;
        state.resumeAt = undefined;
        state.surfacedDueKey = undefined;
        state.dismissedDueKey = undefined;
        state.version = Number(row.payload.version ?? state.version + 1);
      } else if (eventType === 'COMMITMENT_UPDATED') { if (typeof row.payload.content === 'string') state.contentOverride = row.payload.content;
        if (row.payload.oneOffDue !== undefined) state.oneOffDue = Number(row.payload.oneOffDue);
        if (row.payload.dueAt === null) { state.dueOverride = undefined; state.oneOffDue = undefined; if (typeof row.payload.dueCondition === 'string') state.dueConditionOverride = row.payload.dueCondition; } else if (row.payload.dueAt !== undefined) { state.dueOverride = Number(row.payload.dueAt); state.oneOffDue = undefined; }
        if (row.payload.completionAt !== undefined) state.lastCompletionAt = Number(row.payload.completionAt);
        if (row.payload.leadMs !== undefined) state.leadOverride = Number(row.payload.leadMs);
        if (row.payload.dueAt !== undefined) { state.resumeAt = undefined; state.surfacedDueKey = undefined; state.dismissedDueKey = undefined; }
        state.version = Number(row.payload.version ?? state.version + 1);
      } else if (eventType === 'COMMITMENT_RESCHEDULED') { state.dueOverride = Number(row.payload.dueAt); if (row.payload.dueCondition === null) state.dueConditionOverride = null; state.conditionResolved = row.payload.conditionResolved === true;
        state.resumeAt = undefined;
        state.surfacedDueKey = undefined;
        state.dismissedDueKey = undefined;
        state.version = Number(row.payload.version ?? state.version + 1);
      }
      states.set(commitmentId, state);
    }
    const excluded = this.events.excludedEventIds(projectId); for (const [id, state] of states) if (state.base?.sourceRefs.some((ref) => ref.eventId && excluded.has(ref.eventId))) states.delete(id);
    return states;
  }
  private appendOpened(projectId: string, promise: DerivedCommitment, now: number): void { this.events.append({ streamId: `commitment:${promise.commitmentId}`, streamType: 'system', eventType: 'COMMITMENT_OPENED', projectId, sourceId: 'commitment', occurredAt: now, payload: { ...promise, projectId, version: 1 }, });
  }
  private appendClosed( projectId: string, promise: BasePromise, closed: { status: 'completed' | 'cancelled'; at: number; sourceRefs: MemorySourceRef[] }, now: number, ): void { const version = (this.states(projectId).get(promise.commitmentId)?.version ?? 1) + 1;
    this.events.append({ streamId: `commitment:${promise.commitmentId}`, streamType: 'system', eventType: 'COMMITMENT_CLOSED', projectId, sourceId: 'commitment', occurredAt: now, payload: { commitmentId: promise.commitmentId, projectId, status: closed.status, closedAt: closed.at, sourceRefs: closed.sourceRefs, version, }, });
  }
  private appendMark( projectId: string, commitmentId: string, eventType: 'COMMITMENT_SURFACED' | 'COMMITMENT_ASKED' | 'COMMITMENT_DISMISSED' | 'COMMITMENT_SNOOZED' | 'COMMITMENT_RESCHEDULED' | 'COMMITMENT_UPDATED' | 'COMMITMENT_SKIPPED', payload: Record<string, unknown>, now: number, ): void { this.events.append({ streamId: `commitment:${commitmentId}`, streamType: 'system', eventType, projectId, sourceId: 'commitment', occurredAt: now, payload: { commitmentId, projectId, ...payload }, });
  }
  private limitOf(value: number | undefined): number { const limit = value ?? COMMITMENT_DEFAULT_LIMIT;
    if (!Number.isInteger(limit) || limit <= 0) throw commitmentError('invalid_limit', String(value));
    return Math.min(limit, COMMITMENT_MAX_LIMIT);
  }
  private loadProjectRows(projectId: string): Array<{ event: MemoryEvent; payload: Record<string, unknown> }> { const rows: Array<{ event: MemoryEvent; payload: Record<string, unknown> }> = [];
    const filters = { projectId: [projectId], eventType: [...COMMITMENT_EVENT_TYPES], order: 'asc' as const };
    for (let page = 1; ; page += 1) { const result = this.events.queryEvents(page, LEDGER_PAGE_SIZE, filters);
      if (result.records.length === 0) break;
      for (const event of result.records) rows.push({ event, payload: (event.payload ?? {}) as Record<string, unknown> });
      if (rows.length >= result.total) break;
    }
    return rows;
  } }
function baseFromPayload(payload: Record<string, unknown>): BasePromise | undefined { const commitmentId = typeof payload.commitmentId === 'string' ? payload.commitmentId : '';
  const content = typeof payload.content === 'string' ? payload.content : '';
  if (!commitmentId || !content || !isOwner(payload.owner)) return undefined;
  return { commitmentId, owner: payload.owner, agentId: typeof payload.agentId === 'string' ? payload.agentId : undefined, content, recipient: typeof payload.recipient === 'string' ? payload.recipient : undefined, dueAt: typeof payload.dueAt === 'number' ? payload.dueAt : undefined, dueCondition: typeof payload.dueCondition === 'string' ? payload.dueCondition : undefined, recurrenceDays: typeof payload.recurrenceDays === 'number' ? payload.recurrenceDays : undefined, recurrenceMonths: typeof payload.recurrenceMonths === 'number' ? payload.recurrenceMonths : undefined, recurrenceYears: typeof payload.recurrenceYears === 'number' ? payload.recurrenceYears : undefined, recurrenceMonth: typeof payload.recurrenceMonth === 'number' ? payload.recurrenceMonth : undefined, recurrenceDay: typeof payload.recurrenceDay === 'number' ? payload.recurrenceDay : undefined, relativeMinutes: payload.relativeMinutes === true, parentCommitmentId: typeof payload.parentCommitmentId === 'string' ? payload.parentCommitmentId : undefined, leadMs: typeof payload.leadMs === 'number' ? payload.leadMs : undefined, confidence: payload.confidence === 'tentative' ? 'tentative' : 'explicit', sourceRefs: Array.isArray(payload.sourceRefs) ? payload.sourceRefs as MemorySourceRef[] : [], openedAt: Number(payload.openedAt ?? 0), };
}
