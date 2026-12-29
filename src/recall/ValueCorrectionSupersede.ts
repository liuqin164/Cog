import type Database from 'bun:sqlite';
import { eventMemoryExcluded, memoryAppendRevision, memoryScopeStamp } from '../agent/MemoryExclusion.js';
import { eventHoldsLifeSensitivityMark } from '../security/LifeSensitivity.js';
import { eventHoldsSecretMark } from '../security/SecretMarks.js';
import { sedimentTextRelated } from '../store/SedimentStore.js';
import type { MemoryEvent } from '../types/index.js';

interface ValueCorrection {
  eventId: string;
  occurredAt: number;
  newValue: string;
  oldTokens: string[];
  targetEventIds: Set<string>;
  targetTurnIds: Set<string>;
  quantity: boolean;
  scope: { subject: string; relation?: string } | undefined;
}
export interface ValueCorrectionTarget {
  id: string;
  text: string;
  displayTitle?: string;
  correctionSuperseded?: boolean;
  sourceAnchor?: { eventId?: string; occurredAt?: number };
  sourceContext?: {
    event?: { eventId?: string; occurredAt?: number };
    parent?: { eventId?: string };
    children?: ReadonlyArray<{ eventId?: string }>;
    before?: ReadonlyArray<{ eventId?: string }>;
    after?: ReadonlyArray<{ eventId?: string }>;
  };
  pairedEvidence?: ReadonlyArray<{ eventId?: string; text?: string; occurredAt?: number }>;
  evidenceEventIds?: string[];
}
const VALUE_CORRECTION_CACHE = new WeakMap<object, Map<string, { scope: string; append: number; maxSeq: number; maxOccurredAt: number; corrections: ValueCorrection[] }>>();
const CORRECTION_TARGETS = new WeakMap<ValueCorrection, Set<string>>();
const QUANTITY_VALUE_RE = /^[0-9一二三四五六七八九十百千万两]+(?:个人|本|个|人|元|块|岁|点|号|天|周|次|件|瓶|盒|张|条|页|位|%|折)$/u;
function correctionScopeOf(text: string, pairIndex: number): ValueCorrection['scope'] {
  const clause = text.slice(0, pairIndex).split(/[，,。！？；;!?\n]/u).pop() ?? '';
  const cleaned = clause.replace(/(?:不对|错了|说错|记错|纠正|更正|其实|刚才|呃|嗯|那个|关于)/gu, '').trim();
  const lastDe = cleaned.lastIndexOf('的');
  if (lastDe <= 0) return undefined;
  const subject = cleaned.slice(0, lastDe).replace(/^(?:我的|我们的|你的|你们的|这个|那个)/u, '').replace(/(?:目前|现在|之前|以前|刚才)$/u, '').trim();
  const relation = cleaned.slice(lastDe + 1).replace(/(?:目前|现在)$/u, '').trim();
  if (subject.length < 2 || relation.length < 2) return undefined;
  return { subject, relation };
}
function correctionPartMatches(text: string, correction: ValueCorrection, looseBoundary = false): boolean {
  if (correction.quantity) return correction.oldTokens.some((token) => text.includes(token));
  const tokenMatches = (part: string): boolean => {
    const token = correction.oldTokens.find((candidate) => part.includes(candidate));
    return Boolean(token && correctionScopeMatches(correction.scope, part, token, looseBoundary));
  };
  const sentences = text.match(/[^。！？；;!\n]+[。！？；;!\n]*/gu) ?? [text];
  for (const sentence of sentences) {
    if (tokenMatches(sentence)) return true;
    const clauses = sentence.match(/[^，,。！？；;!\n]+[，,。！？；;!\n]*/gu) ?? [sentence];
    for (const clause of clauses) {
      if (tokenMatches(clause)) return true;
    }
  }
  return false;
}
function correctionScopeMatches(scope: ValueCorrection['scope'], text: string, oldToken: string, looseBoundary = false): boolean {
  if (!scope?.relation) return false;
  const normalized = text.normalize('NFKC').toLowerCase();
  const subject = scope.subject.normalize('NFKC').toLowerCase();
  const relation = scope.relation.normalize('NFKC').toLowerCase();
  const token = oldToken.normalize('NFKC').toLowerCase();
  let from = 0;
  while (true) {
    const index = normalized.indexOf(subject, from);
    if (index < 0) return false;
    const before = index === 0 ? '' : normalized[index - 1]!;
    const after = normalized.slice(index + subject.length);
    const beforeOk = before === '' || /[\s\p{P}和与及在对给把是在为有跟同让由]/u.test(before);
    const afterOk = after === '' || /^[\s\p{P}]/u.test(after) || /^(?:的|目前|现在|当前|已经|已|正在|正|将|由|是|在|于|为|有|没|不|未|可以|可|要|会|也|都|还|就|则|对|跟|向|给|把|和|与|及|或|而|其|负责|担任|使用|属于|位于|包括|支持|提供)/u.test(after);
    if ((!looseBoundary && !beforeOk) || !afterOk) { from = index + 1; continue; }
    const roleStart = after.indexOf('的');
    const predicateStart = after.search(/不是|由|是|为|在|负责|担任/u);
    if (roleStart >= 0 && (predicateStart < 0 || roleStart <= predicateStart)) {
      const roleText = after.slice(roleStart + 1);
      const role = roleText.split(/[，,。！？；;!\n]|不是|由|是|为|在|目前|现在|已经|正在|将/u)[0]?.trim() ?? '';
      if (role && sedimentTextRelated(role, relation)) {
        const remainder = roleText.slice(roleText.indexOf(role) + role.length);
        const tokenAt = remainder.indexOf(token);
        if (tokenAt >= 0 && /(?:是|为|不是|由|叫)\s*$/u.test(remainder.slice(0, tokenAt)) && /^(?:$|[\s，,。.!！？?；;!\n]|[了啊呢吧呀嘛哦啦])/u.test(remainder.slice(tokenAt + token.length))) return true;
      }
      from = index + 1;
      continue;
    }
    const tokenIndex = after.indexOf(token);
    if (tokenIndex >= 0 && /由|是|为|担任/u.test(after.slice(0, tokenIndex))) {
      const tail = after.slice(tokenIndex + token.length).replace(/^[\s\p{P}]+/u, '');
      const stems = /[人者员]$/u.test(relation) && relation.length > 2 ? [relation, relation.slice(0, -1)] : [relation];
      if (stems.some((stem) => tail.startsWith(stem) && sedimentTextRelated(stem, tail))) return true;
    }
    from = index + 1;
  }
}
interface CorrectionUserRow {
  event_id: string;
  occurred_at: number;
  global_seq?: number;
  text: string | null;
  turn_id: string | null;
}
function parseCorrectionRow(userRows: readonly CorrectionUserRow[], index: number): ValueCorrection | null {
  const row = userRows[index]!;
  const text = row.text!.trim();
  const cue = /(?:不对|错了|说错|记错|纠正|更正)/u.test(text);
  const pair = /不是\s*([^，,。；;！!？?\s]{1,24}?)\s*(?:[，,]\s*)?(?:而是|是)\s*([^，,。；;！!？?\s]{1,24})/u.exec(text);
  if (!cue && !pair) return null;
  let oldToken = pair?.[1]?.trim();
  let newValue = pair?.[2]?.trim();
  if (!newValue) {
    const implicit = /(?:不对|错了|说错|记错|纠正|更正)[^。！？；\n]{0,20}?是\s*([^，,。；;！!？?\s]{1,24})/u.exec(text);
    if (!implicit) return null;
    newValue = implicit[1]!.trim();
  }
  const quantity = QUANTITY_VALUE_RE.test(newValue) && (!oldToken || QUANTITY_VALUE_RE.test(oldToken));
  const scope = quantity ? undefined : pair ? correctionScopeOf(text, pair.index) : undefined;
  if (!quantity && !scope) return null;
  const oldTokens = oldToken ? [...new Set([oldToken, oldToken.replace(/(?:店|馆)$/u, '')].filter((token) => token.length >= 2))] : [];
  const targetEventIds = new Set<string>();
  const targetTurnIds = new Set<string>();
  const matchedTargetIds = new Set<string>();
  const correction: ValueCorrection = { eventId: row.event_id, occurredAt: row.occurred_at, newValue, oldTokens, targetEventIds, targetTurnIds, quantity, scope };
  if (oldTokens.length > 0) {
    for (let prior = index - 1; prior >= 0; prior -= 1) {
      const previous = userRows[prior]!;
      if (row.occurred_at - previous.occurred_at > 7 * 86_400_000) continue;
      if (!oldTokens.some((token) => previous.text!.includes(token))) continue;
      targetEventIds.add(previous.event_id);
      if (previous.turn_id) targetTurnIds.add(previous.turn_id);
      if (correctionTargetMatches(previous.text!, correction)) matchedTargetIds.add(previous.event_id);
    }
  } else {
    const parts = /^([0-9一二三四五六七八九十百千万两]+)\s*(.+)$/u.exec(newValue);
    const unit = parts?.[2]?.trim();
    if (unit) {
      const pattern = new RegExp(`[0-9一二三四五六七八九十百千万两]+\\s*${unit.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u');
      for (let prior = index - 1; prior >= 0; prior -= 1) {
        const previous = userRows[prior]!;
        if (row.occurred_at - previous.occurred_at > 6 * 3_600_000) break;
        if (/(?:不对|错了|说错|记错|纠正|更正)/u.test(previous.text!)) continue;
        const match = pattern.exec(previous.text!);
        if (!match) continue;
        oldToken = match[0];
        oldTokens.push(oldToken);
        targetEventIds.add(previous.event_id);
        if (previous.turn_id) targetTurnIds.add(previous.turn_id);
        matchedTargetIds.add(previous.event_id);
        break;
      }
    }
  }
  if (oldTokens.length === 0 && targetEventIds.size === 0) return null;
  CORRECTION_TARGETS.set(correction, matchedTargetIds);
  return correction;
}
function correctionRowsFilter(row: CorrectionUserRow): boolean {
  return typeof row.text === 'string' && row.text.trim() !== '' && !/[?？]/u.test(row.text) && !/(?:吗|么|呢)\s*[。.!！]?$/u.test(row.text);
}
export function readValueCorrections(db: Database, projectId: string): ValueCorrection[] {
  const scope = memoryScopeStamp(db);
  const append = memoryAppendRevision(db);
  let cache = VALUE_CORRECTION_CACHE.get(db);
  if (!cache) { cache = new Map(); VALUE_CORRECTION_CACHE.set(db, cache); }
  const cached = cache.get(projectId);
  if (cached && cached.scope === scope) {
    if (cached.append === append) return cached.corrections;
    const maxSeqRow = db.query("SELECT COALESCE(MAX(global_seq),0) AS seq FROM memory_events").get() as { seq?: number } | null;
    const maxSeq = Number(maxSeqRow?.seq ?? 0);
    if (maxSeq >= cached.maxSeq) {
      const newRows = db.query("SELECT event_id, global_seq, occurred_at, role, turn_id, payload_json FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND global_seq > ? ORDER BY global_seq ASC").all(projectId, cached.maxSeq) as Array<{ event_id: string; global_seq: number; occurred_at: number; role: string | null; turn_id: string | null; payload_json: string }>;
      let backdated = false;
      let maxOccurredAt = cached.maxOccurredAt;
      const newCorrections: ValueCorrection[] = [];
      for (const raw of newRows) {
        if (raw.role !== 'user') continue;
        if (raw.occurred_at < cached.maxOccurredAt) { backdated = true; break; }
        let text: string | null = null;
        try {
          const payload = JSON.parse(raw.payload_json) as { text?: unknown; metadata?: { memoryExcluded?: unknown } };
          if (payload.metadata?.memoryExcluded === true || payload.metadata?.memoryExcluded === 1) continue;
          if (typeof payload.text === 'string') text = payload.text;
        } catch {}
        maxOccurredAt = Math.max(maxOccurredAt, raw.occurred_at);
        if (text === null) continue;
        const row: CorrectionUserRow = { event_id: raw.event_id, occurred_at: raw.occurred_at, global_seq: raw.global_seq, text, turn_id: raw.turn_id };
        if (!correctionRowsFilter(row)) continue;
        const windowRows = db.query("SELECT event_id, occurred_at, global_seq, turn_id, json_extract(payload_json,'$.text') AS text FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND role='user' AND json_valid(payload_json) AND COALESCE(json_extract(payload_json,'$.metadata.memoryExcluded'),0)!=1 AND occurred_at >= ? AND occurred_at <= ? AND global_seq < ? ORDER BY occurred_at ASC, global_seq ASC").all(projectId, raw.occurred_at - 7 * 86_400_000, raw.occurred_at, raw.global_seq) as CorrectionUserRow[];
        const prior = windowRows.filter(correctionRowsFilter);
        const parsed = parseCorrectionRow([...prior, row], prior.length);
        if (parsed) newCorrections.push(parsed);
      }
      if (!backdated) {
        const corrections = newCorrections.length > 0 ? [...cached.corrections, ...newCorrections] : cached.corrections;
        cache.set(projectId, { scope, append, maxSeq, maxOccurredAt, corrections });
        return corrections;
      }
    }
  }
  const rows = db.query("SELECT event_id, occurred_at, global_seq, json_extract(payload_json,'$.text') AS text, turn_id FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND role='user' AND json_valid(payload_json) AND COALESCE(json_extract(payload_json,'$.metadata.memoryExcluded'),0)!=1 ORDER BY occurred_at ASC, global_seq ASC").all(projectId) as CorrectionUserRow[];
  const userRows = rows.filter(correctionRowsFilter);
  const corrections: ValueCorrection[] = [];
  for (let index = 0; index < userRows.length; index += 1) {
    const correction = parseCorrectionRow(userRows, index);
    if (correction) corrections.push(correction);
  }
  const maxSeq = Number((db.query("SELECT COALESCE(MAX(global_seq),0) AS seq FROM memory_events").get() as { seq?: number } | null)?.seq ?? 0);
  const maxOccurredAt = userRows.reduce((max, row) => Math.max(max, row.occurred_at), 0);
  cache.set(projectId, { scope, append, maxSeq, maxOccurredAt, corrections });
  return corrections;
}
function eventTextOf(event: MemoryEvent): string {
  const payload = event.payload as { text?: unknown; content?: unknown };
  return typeof payload.text === 'string' ? payload.text : typeof payload.content === 'string' ? payload.content : '';
}
function sentenceList(text: string): string[] {
  return text.match(/[^。！？；;!\n]+[。！？；;!\n]*/gu) ?? (text ? [text] : []);
}
function clauseList(sentence: string): string[] {
  return sentence.match(/[^，,。！？；;!\n]+[，,。！？；;!\n]*/gu) ?? [sentence];
}
function fallbackPartMatches(text: string, correction: ValueCorrection): boolean {
  const scope = correction.scope;
  if (!scope?.subject || !scope.relation || correction.oldTokens.length === 0) return false;
  for (const sentence of sentenceList(text)) {
    if (!sentence.includes(scope.subject) || !correction.oldTokens.some((token) => sentence.includes(token))) continue;
    let from = 0;
    while (from < sentence.length) {
      const subjectIndex = sentence.indexOf(scope.subject, from);
      if (subjectIndex < 0) break;
      from = subjectIndex + 1;
      const before = subjectIndex === 0 ? '' : sentence[subjectIndex - 1]!;
      const afterSubject = sentence.slice(subjectIndex + scope.subject.length);
      const beforeOk = before === '' || /[\s\p{P}和与及在对给把是在为有跟同让由我]/u.test(before);
      const afterOk = afterSubject === '' || /^[\s\p{P}]/u.test(afterSubject) || /^(?:的|目前|现在|当前|已经|已|正在|正|将|由|是|在|于|为|有|没|不|未|可以|可|要|会|也|都|还|就|则|对|跟|向|给|把|和|与|及|或|而|其|负责|担任|使用|属于|位于|包括|支持|提供)/u.test(afterSubject);
      if (!beforeOk || !afterOk) continue;
      let relationFrom = 0;
      while (relationFrom < afterSubject.length) {
        const relationIndex = afterSubject.indexOf(scope.relation, relationFrom);
        if (relationIndex < 0) break;
        relationFrom = relationIndex + 1;
        const beforeRelation = relationIndex === 0 ? '' : afterSubject[relationIndex - 1]!;
        if (beforeRelation !== '' && !/[\s\p{P}的在于由是:：]/u.test(beforeRelation)) continue;
        const afterRelation = afterSubject.slice(relationIndex + scope.relation.length);
        for (const token of correction.oldTokens) {
          const tokenIndex = afterRelation.indexOf(token);
          if (tokenIndex < 0) continue;
          if (!/^[的也都还是为叫放位于在：:\s\p{P}]*$/u.test(afterRelation.slice(0, tokenIndex))) continue;
          const tail = afterRelation.slice(tokenIndex + token.length);
          if (/^[\s\p{P}]*$/u.test(tail) || /^(?:了|啊|呢|吧|呀|嘛|哦|啦)[\s\p{P}]*$/u.test(tail)) return true;
        }
      }
    }
  }
  return false;
}
function correctionTargetMatches(text: string, correction: ValueCorrection): boolean {
  if (correction.quantity) return correction.oldTokens.some((token) => text.includes(token));
  return correctionPartMatches(text, correction, false) || fallbackPartMatches(text, correction);
}
function sentenceMatchesCorrection(sentence: string, correction: ValueCorrection): boolean {
  if (correction.quantity) return correction.oldTokens.some((token) => sentence.includes(token));
  return correctionPartMatches(sentence, correction, false) || fallbackPartMatches(sentence, correction);
}
function removeStaleText(text: string, correction: ValueCorrection): string | null {
  const sentences = sentenceList(text);
  const matching = sentences.filter((sentence) => sentenceMatchesCorrection(sentence, correction));
  if (matching.length !== 1) return null;
  const targetSentence = matching[0]!;
  let replacement = '';
  if (!correction.quantity && !/(?:不是|不对|错了|说错|记错|纠正|更正|而是)/u.test(targetSentence)) {
    const clauses = clauseList(targetSentence);
    if (clauses.length > 1) {
      const kept = clauses.filter((clause) => !correction.oldTokens.some((token) => clause.includes(token)));
      if (kept.length > 0 && kept.length < clauses.length) {
        replacement = kept.join('').trim();
        if (/[，,]\s*$/u.test(replacement)) replacement = replacement.replace(/[，,]\s*$/u, '。');
      }
    }
  }
  const next = sentences.map((sentence) => sentence === targetSentence ? replacement : sentence).join('').trim();
  return next === text.trim() ? null : next;
}
export function applyValueCorrections<T extends ValueCorrectionTarget>(input: {
  items: readonly T[];
  corrections: readonly ValueCorrection[];
  eventById: (eventId: string) => MemoryEvent | null;
  isVisible?: (event: MemoryEvent) => boolean;
  startTime?: number;
  endTime?: number;
  now?: number;
}): { items: readonly T[]; dropped: string[]; matchedEventIds: string[]; touched: boolean } {
  if (input.corrections.length === 0) return { items: input.items, dropped: [], matchedEventIds: [], touched: false };
  const lower = input.startTime ?? Number.NEGATIVE_INFINITY;
  const inView = (at: number): boolean => at >= lower
    && (input.endTime === undefined || at < input.endTime)
    && (input.now === undefined || at <= input.now);
  const outOfView = new Set(input.corrections.filter((correction) => !inView(correction.occurredAt)).map((correction) => correction.eventId));
  const visibleEvent = input.isVisible ?? ((event: MemoryEvent) => !eventMemoryExcluded(event) && !eventHoldsSecretMark(event) && !eventHoldsLifeSensitivityMark(event));
  const eventCache = new Map<string, MemoryEvent | null>();
  const getEvent = (eventId: string): MemoryEvent | null => {
    if (eventCache.has(eventId)) return eventCache.get(eventId) ?? null;
    const event = input.eventById(eventId);
    eventCache.set(eventId, event);
    return event;
  };
  const visibleById = (eventId: string): MemoryEvent | null => {
    const event = getEvent(eventId);
    return event && visibleEvent(event) ? event : null;
  };
  const corrections = input.corrections.filter((correction) => !outOfView.has(correction.eventId) && visibleById(correction.eventId) !== null);
  const effective = new Map<string, string>();
  for (const correction of corrections) {
    let current = correction;
    while (true) {
      const next = corrections.find((other) => other.occurredAt > current.occurredAt
        && other.quantity === current.quantity
        && other.oldTokens.includes(current.newValue)
        && (other.quantity || (!!other.scope && !!current.scope && other.scope.subject === current.scope.subject && other.scope.relation === current.scope.relation)));
      if (!next) break;
      current = next;
    }
    effective.set(correction.eventId, current.eventId);
  }
  const targetCache = new Map<string, string | null>();
  const uniqueTargetFor = (correction: ValueCorrection): string | null => {
    if (targetCache.has(correction.eventId)) return targetCache.get(correction.eventId) ?? null;
    let unique: string | null = null;
    let count = 0;
    for (const eventId of CORRECTION_TARGETS.get(correction) ?? correction.targetEventIds) {
      const event = visibleById(eventId);
      if (!event) continue;
      if (event.occurredAt === undefined || !inView(event.occurredAt) || event.occurredAt >= correction.occurredAt) continue;
      if (!correctionTargetMatches(eventTextOf(event), correction)) continue;
      count += 1;
      if (count > 1) break;
      unique = eventId;
    }
    const target = count === 1 ? unique : null;
    targetCache.set(correction.eventId, target);
    return target;
  };
  const matched = new Set<string>();
  const dropped: string[] = [];
  let rewritten = false;
  let stripped = false;
  let excluded = false;
  const items: T[] = [];
  for (const item of input.items) {
    const anchor = item.sourceAnchor?.eventId;
    if (anchor && (outOfView.has(anchor) || (getEvent(anchor) !== null && visibleById(anchor) === null))) { excluded = true; continue; }
    const event = anchor ? getEvent(anchor) : null;
    const occurredAt = event?.occurredAt ?? item.sourceAnchor?.occurredAt ?? item.sourceContext?.event?.occurredAt;
    if (occurredAt !== undefined && !inView(occurredAt)) { excluded = true; continue; }
    const removedIds = new Set<string>();
    let pairedChanged = false;
    let pairedEvidence = item.pairedEvidence;
    if (pairedEvidence && pairedEvidence.length > 0) {
      const keptPairs: NonNullable<T['pairedEvidence']>[number][] = [];
      for (const part of pairedEvidence) {
        if (part.eventId && visibleById(part.eventId) === null) {
          removedIds.add(part.eventId);
          pairedChanged = true;
          continue;
        }
        let stale = false;
        if (part.eventId || part.text) {
          const partEvent = part.eventId ? getEvent(part.eventId) : null;
          const partAt = partEvent?.occurredAt ?? part.occurredAt;
          for (const correction of corrections) {
            if (partAt === undefined || partAt >= correction.occurredAt || !inView(partAt)) continue;
            const partText = part.text ?? '';
            const byText = correction.quantity
              ? correction.oldTokens.some((token) => partText.includes(token))
              : correctionPartMatches(partText, correction, true);
            if (!byText) {
              const target = correction.quantity
                ? (part.eventId !== undefined && (correction.targetEventIds.has(part.eventId)
                    || (partEvent?.turnId !== undefined && correction.targetTurnIds.has(partEvent.turnId))))
                : Boolean(part.eventId && uniqueTargetFor(correction) === part.eventId);
              if (!target) continue;
            }
            matched.add(effective.get(correction.eventId) ?? correction.eventId);
            stale = true;
            break;
          }
        }
        if (stale) {
          if (part.eventId) removedIds.add(part.eventId);
          pairedChanged = true;
          stripped = true;
          continue;
        }
        keptPairs.push(part);
      }
      if (pairedChanged) pairedEvidence = keptPairs.length > 0 ? keptPairs : undefined;
    }
    const sourceContext = item.sourceContext;
    let nextContext = sourceContext;
    let contextChanged = false;
    if (sourceContext) {
      const sourceEventId = sourceContext.event?.eventId;
      if (sourceEventId && visibleById(sourceEventId) === null) { excluded = true; continue; }
      const keep = (entry: { eventId?: string }): boolean => !entry.eventId || (!removedIds.has(entry.eventId) && visibleById(entry.eventId) !== null);
      const parent = sourceContext.parent && keep(sourceContext.parent) ? sourceContext.parent : undefined;
      const children = (sourceContext.children ?? []).filter(keep);
      const before = (sourceContext.before ?? []).filter(keep);
      const after = (sourceContext.after ?? []).filter(keep);
      const changed = (sourceContext.parent !== undefined && parent === undefined)
        || children.length !== (sourceContext.children ?? []).length
        || before.length !== (sourceContext.before ?? []).length
        || after.length !== (sourceContext.after ?? []).length;
      if (changed) {
        nextContext = {
          ...sourceContext,
          ...(parent ? { parent } : { parent: undefined }),
          children,
          before,
          after,
        };
        contextChanged = true;
      }
    }
    let evidenceEventIds = item.evidenceEventIds;
    if (evidenceEventIds) {
      const filtered = evidenceEventIds.filter((eventId) => {
        if (removedIds.has(eventId)) return false;
        const evidenceEvent = getEvent(eventId);
        if (!evidenceEvent) return false;
        if (eventHoldsSecretMark(evidenceEvent) || eventHoldsLifeSensitivityMark(evidenceEvent)) return true;
        return visibleEvent(evidenceEvent);
      });
      if (filtered.length !== evidenceEventIds.length) {
        evidenceEventIds = filtered;
        stripped = true;
      }
    }
    if (contextChanged) stripped = true;
    if (pairedChanged) stripped = true;
    let text = item.text;
    let displayTitle = item.displayTitle;
    let mainChanged = false;
    let droppedItem = false;
    let superseded = item.correctionSuperseded === true;
    if (anchor && event) {
      const anchorText = eventTextOf(event);
      for (const correction of corrections) {
        if (!correction.targetEventIds.has(anchor)) continue;
        if (!correctionTargetMatches(anchorText, correction)) continue;
        if (uniqueTargetFor(correction) !== anchor) continue;
        if (event.occurredAt === undefined || event.occurredAt >= correction.occurredAt) continue;
        matched.add(effective.get(correction.eventId) ?? correction.eventId);
        if (!superseded) {
          superseded = true;
          mainChanged = true;
        }
        if (correction.quantity) {
          if (!correction.oldTokens.some((token) => text.includes(token))) {
            matched.add(effective.get(correction.eventId) ?? correction.eventId);
            dropped.push(item.id);
            droppedItem = true;
            break;
          }
          const next = removeStaleText(text, correction);
          if (next === null) continue;
          matched.add(effective.get(correction.eventId) ?? correction.eventId);
          if (next === '') {
            dropped.push(item.id);
            droppedItem = true;
            break;
          }
          text = next;
          mainChanged = true;
          continue;
        }
        const next = removeStaleText(text, correction);
        if (next === null) {
          if (displayTitle !== undefined && correction.oldTokens.some((token) => displayTitle!.includes(token))) {
            displayTitle = text;
            superseded = true;
            mainChanged = true;
            matched.add(effective.get(correction.eventId) ?? correction.eventId);
          }
          continue;
        }
        matched.add(effective.get(correction.eventId) ?? correction.eventId);
        if (next === '') {
          dropped.push(item.id);
          droppedItem = true;
          break;
        }
        text = next;
        mainChanged = true;
        superseded = true;
        if (displayTitle !== undefined) displayTitle = text;
      }
    }
    if (droppedItem) continue;
    const changed = mainChanged || pairedChanged || contextChanged
      || (evidenceEventIds !== item.evidenceEventIds)
      || (superseded !== (item.correctionSuperseded === true));
    if (!changed) { items.push(item); continue; }
    if (mainChanged) rewritten = true;
    items.push({
      ...item,
      ...(text !== item.text ? { text } : {}),
      ...(displayTitle !== item.displayTitle ? { displayTitle } : {}),
      ...(pairedChanged ? { pairedEvidence } : {}),
      ...(nextContext !== sourceContext ? { sourceContext: nextContext } : {}),
      ...(evidenceEventIds !== item.evidenceEventIds ? { evidenceEventIds } : {}),
      ...(superseded !== (item.correctionSuperseded === true) ? { correctionSuperseded: superseded } : {}),
    });
  }
  if (dropped.length === 0 && !rewritten && !stripped && !excluded) return { items: input.items, dropped: [], matchedEventIds: [], touched: false };
  return { items, dropped, matchedEventIds: [...matched], touched: true };
}
