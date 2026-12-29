import type Database from 'bun:sqlite';
import { sedimentTextRelated } from '../store/SedimentStore.js';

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
export interface ValueCorrectionEvent {
  occurredAt?: number;
  turnId?: string;
}
export interface ValueCorrectionTarget {
  id: string;
  text: string;
  sourceAnchor?: { eventId?: string; occurredAt?: number };
  sourceContext?: {
    event?: { occurredAt?: number };
    parent?: { eventId?: string };
    children?: ReadonlyArray<{ eventId?: string }>;
    before?: ReadonlyArray<{ eventId?: string }>;
    after?: ReadonlyArray<{ eventId?: string }>;
  };
  pairedEvidence?: ReadonlyArray<{ eventId?: string; text?: string; occurredAt?: number }>;
  evidenceEventIds?: string[];
}
const VALUE_CORRECTION_CACHE = new WeakMap<object, Map<string, { watermark: string; corrections: ValueCorrection[] }>>();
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
function correctionPartMatches(text: string, correction: ValueCorrection): boolean {
  if (correction.quantity) return correction.oldTokens.some((token) => text.includes(token));
  const tokenMatches = (part: string): boolean => {
    const token = correction.oldTokens.find((candidate) => part.includes(candidate));
    return Boolean(token && correctionScopeMatches(correction.scope, part, token));
  };
  const withoutConnectives = (part: string): string => part.replace(/^(?:\s*(?:而且|并且|同时|另外|此外|还有|不过|但是|但|所以|因此|其实|对了|顺便|然后|再说|再者)\s*[，,：:]?\s*)+/u, '');
  const sentences = text.match(/[^。！？；;!\n]+[。！？；;!\n]*/gu) ?? [text];
  for (const sentence of sentences) {
    const trimmedSentence = withoutConnectives(sentence);
    if (tokenMatches(sentence) || tokenMatches(trimmedSentence)) return true;
    const clauses = sentence.match(/[^，,。！？；;!\n]+[，,。！？；;!\n]*/gu) ?? [sentence];
    for (const clause of clauses) {
      const trimmedClause = withoutConnectives(clause);
      if (tokenMatches(clause) || tokenMatches(trimmedClause)) return true;
    }
  }
  return false;
}
function correctionScopeMatches(scope: ValueCorrection['scope'], text: string, oldToken: string): boolean {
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
    if (!beforeOk || !afterOk) { from = index + 1; continue; }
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
export function readValueCorrections(db: Database, projectId: string): ValueCorrection[] {
  const meta = db.query("SELECT COALESCE(MAX(global_seq),0) AS seq, COUNT(*) AS count FROM memory_events WHERE project_id=?").get(projectId) as { seq?: number; count?: number } | null;
  const watermark = `${Number(meta?.seq ?? 0)}:${Number(meta?.count ?? 0)}`;
  let cache = VALUE_CORRECTION_CACHE.get(db);
  if (!cache) { cache = new Map(); VALUE_CORRECTION_CACHE.set(db, cache); }
  const cached = cache.get(projectId);
  if (cached?.watermark === watermark) return cached.corrections;
  const rows = db.query("SELECT event_id, occurred_at, json_extract(payload_json,'$.text') AS text, turn_id FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND role='user' AND json_valid(payload_json) AND COALESCE(json_extract(payload_json,'$.metadata.memoryExcluded'),0)!=1 ORDER BY occurred_at ASC, global_seq ASC").all(projectId) as Array<{ event_id: string; occurred_at: number; text: string | null; turn_id: string | null }>;
  const userRows = rows.filter((row) => typeof row.text === 'string' && row.text.trim() !== '' && !/[?？]/u.test(row.text) && !/(?:吗|么|呢)\s*[。.!！]?$/u.test(row.text));
  const corrections: ValueCorrection[] = [];
  for (let index = 0; index < userRows.length; index += 1) {
    const row = userRows[index]!;
    const text = row.text!.trim();
    const cue = /(?:不对|错了|说错|记错|纠正|更正)/u.test(text);
    const pair = /不是\s*([^，,。；;！!？?\s]{1,24}?)\s*(?:[，,]\s*)?(?:而是|是)\s*([^，,。；;！!？?\s]{1,24})/u.exec(text);
    if (!cue && !pair) continue;
    let oldToken = pair?.[1]?.trim();
    let newValue = pair?.[2]?.trim();
    if (!newValue) {
      const implicit = /(?:不对|错了|说错|记错|纠正|更正)[^。！？；\n]{0,20}?是\s*([^，,。；;！!？?\s]{1,24})/u.exec(text);
      if (!implicit) continue;
      newValue = implicit[1]!.trim();
    }
    const quantity = QUANTITY_VALUE_RE.test(newValue) && (!oldToken || QUANTITY_VALUE_RE.test(oldToken));
    const scope = quantity ? undefined : pair ? correctionScopeOf(text, pair.index) : undefined;
    if (!quantity && !scope) continue;
    const oldTokens = oldToken ? [...new Set([oldToken, oldToken.replace(/(?:店|馆)$/u, '')].filter((token) => token.length >= 2))] : [];
    const targetEventIds = new Set<string>();
    const targetTurnIds = new Set<string>();
    if (oldTokens.length > 0) {
      for (let prior = index - 1; prior >= 0; prior -= 1) {
        const previous = userRows[prior]!;
        if (row.occurred_at - previous.occurred_at > 7 * 86_400_000) continue;
        if (!oldTokens.some((token) => previous.text!.includes(token))) continue;
        targetEventIds.add(previous.event_id);
        if (previous.turn_id) targetTurnIds.add(previous.turn_id);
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
          break;
        }
      }
    }
    if (oldTokens.length === 0 && targetEventIds.size === 0) continue;
    corrections.push({ eventId: row.event_id, occurredAt: row.occurred_at, newValue, oldTokens, targetEventIds, targetTurnIds, quantity, scope });
  }
  cache.set(projectId, { watermark, corrections });
  return corrections;
}
export function applyValueCorrections<T extends ValueCorrectionTarget>(input: {
  items: readonly T[];
  corrections: readonly ValueCorrection[];
  eventById: (eventId: string) => ValueCorrectionEvent | null;
  startTime?: number;
  endTime?: number;
  now?: number;
}): { items: readonly T[]; dropped: string[]; matchedEventIds: string[]; touched: boolean } {
  if (input.corrections.length === 0) return { items: input.items, dropped: [], matchedEventIds: [], touched: false };
  const lower = input.startTime ?? Number.NEGATIVE_INFINITY;
  const outOfView = new Set(input.corrections.filter((correction) => correction.occurredAt < lower
    || (input.endTime !== undefined && correction.occurredAt >= input.endTime)
    || (input.now !== undefined && correction.occurredAt > input.now)).map((correction) => correction.eventId));
  const corrections = input.corrections.filter((correction) => !outOfView.has(correction.eventId));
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
  const matched = new Set<string>();
  const dropped: string[] = [];
  let rewritten = false;
  let stripped = false;
  let excluded = false;
  const items: T[] = [];
  for (const item of input.items) {
    const anchor = item.sourceAnchor?.eventId;
    if (!anchor) { items.push(item); continue; }
    if (outOfView.has(anchor)) { excluded = true; continue; }
    const event = input.eventById(anchor);
    if (!event) { items.push(item); continue; }
    const occurredAt = event.occurredAt ?? item.sourceAnchor?.occurredAt ?? item.sourceContext?.event?.occurredAt;
    if (occurredAt === undefined) { items.push(item); continue; }
    if (occurredAt < lower
      || (input.endTime !== undefined && occurredAt >= input.endTime)
      || (input.now !== undefined && occurredAt > input.now)) { excluded = true; continue; }
    const pairedParts = (item.pairedEvidence ?? []).map((paired) => {
      const pairedEvent = paired.eventId ? input.eventById(paired.eventId) : null;
      return {
        eventId: paired.eventId,
        text: paired.text ?? '',
        event: pairedEvent,
        occurredAt: pairedEvent?.occurredAt ?? paired.occurredAt,
      };
    });
    const stalePairedIndexes = new Set<number>();
    for (let pairedIndex = 0; pairedIndex < pairedParts.length; pairedIndex += 1) {
      const part = pairedParts[pairedIndex]!;
      for (const correction of corrections) {
        if (part.occurredAt === undefined || part.occurredAt >= correction.occurredAt) continue;
        if (part.occurredAt < lower
          || (input.endTime !== undefined && part.occurredAt >= input.endTime)
          || (input.now !== undefined && part.occurredAt > input.now)) continue;
        if (correction.quantity) {
          const oldHit = correction.oldTokens.some((token) => part.text.includes(token));
          const target = (part.eventId !== undefined && correction.targetEventIds.has(part.eventId))
            || (part.event?.turnId !== undefined && correction.targetTurnIds.has(part.event.turnId));
          if (!oldHit && !target) continue;
        } else if (!correctionPartMatches(part.text, correction)) continue;
        matched.add(effective.get(correction.eventId) ?? correction.eventId);
        stalePairedIndexes.add(pairedIndex);
        break;
      }
    }
    let baseItem = item;
    if (stalePairedIndexes.size > 0) {
      const strippedIds = new Set(pairedParts.filter((_, index) => stalePairedIndexes.has(index)).map((part) => part.eventId).filter((eventId): eventId is string => Boolean(eventId)));
      const pairedEvidence = (item.pairedEvidence ?? []).filter((_, index) => !stalePairedIndexes.has(index));
      const evidenceEventIds = item.evidenceEventIds?.filter((eventId) => !strippedIds.has(eventId));
      const context = item.sourceContext;
      const filteredContext = context
        ? {
            ...context,
            ...('parent' in context && context.parent && strippedIds.has(context.parent.eventId ?? '') ? { parent: undefined } : {}),
            ...('children' in context && context.children ? { children: context.children.filter((entry) => !strippedIds.has(entry.eventId ?? '')) } : {}),
            ...('before' in context && context.before ? { before: context.before.filter((entry) => !strippedIds.has(entry.eventId ?? '')) } : {}),
            ...('after' in context && context.after ? { after: context.after.filter((entry) => !strippedIds.has(entry.eventId ?? '')) } : {}),
          }
        : undefined;
      baseItem = {
        ...item,
        ...(item.pairedEvidence ? { pairedEvidence } : {}),
        ...(evidenceEventIds ? { evidenceEventIds } : {}),
        ...(context && filteredContext ? { sourceContext: filteredContext } : {}),
      };
      stripped = true;
    }
    let text = item.text;
    let changed = false;
    let removed = false;
    for (const correction of corrections) {
      if (occurredAt >= correction.occurredAt) continue;
      const target = correction.targetEventIds.has(anchor)
        || (event.turnId !== undefined && correction.targetTurnIds.has(event.turnId));
      let predicate: (part: string) => boolean;
      if (correction.quantity) {
        if (!correction.oldTokens.some((token) => text.includes(token))) {
          if (!target) continue;
          matched.add(effective.get(correction.eventId) ?? correction.eventId);
          dropped.push(item.id);
          removed = true;
          break;
        }
        predicate = (part) => correction.oldTokens.some((token) => part.includes(token));
      } else {
        predicate = (part) => correctionPartMatches(part, correction);
        if (!predicate(text)) continue;
      }
      const sentences = text.match(/[^。！？；;!\n]+[。！？；;!\n]*/gu) ?? [text];
      const keptParts: string[] = [];
      for (const sentence of sentences) {
        if (!predicate(sentence)) { keptParts.push(sentence); continue; }
        const clauses = sentence.match(/[^，,。！？；;!\n]+[，,。！？；;!\n]*/gu) ?? [sentence];
        const fresh = clauses.length > 1 ? clauses.filter((clause) => !predicate(clause)) : [];
        if (clauses.length > 1 && fresh.length > 0 && fresh.length < clauses.length) keptParts.push(...fresh);
      }
      const keptText = keptParts.join('').trim();
      matched.add(effective.get(correction.eventId) ?? correction.eventId);
      if (!keptText) {
        dropped.push(item.id);
        removed = true;
        break;
      }
      text = keptText;
      changed = true;
    }
    if (removed) continue;
    if (changed) {
      rewritten = true;
      items.push({ ...baseItem, text });
    } else {
      items.push(baseItem);
    }
  }
  if (dropped.length === 0 && !rewritten && !stripped && !excluded) return { items: input.items, dropped: [], matchedEventIds: [], touched: false };
  return { items, dropped, matchedEventIds: [...matched], touched: true };
}
