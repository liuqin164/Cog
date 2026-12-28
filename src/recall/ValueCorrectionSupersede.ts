import type Database from 'bun:sqlite';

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
  sourceContext?: { event?: { occurredAt?: number } };
}
const VALUE_CORRECTION_CACHE = new WeakMap<object, Map<string, { watermark: string; corrections: ValueCorrection[] }>>();
const QUANTITY_VALUE_RE = /^[0-9一二三四五六七八九十百千万两]+(?:个人|本|个|人|元|块|岁|点|号|天|周|次|件|瓶|盒|张|条|页|位|%|折)$/u;
function correctionScopeOf(text: string, pairIndex: number): ValueCorrection['scope'] {
  const clause = text.slice(0, pairIndex).split(/[，,。！？；;!?\n]/u).pop() ?? '';
  const cleaned = clause.replace(/(?:不对|错了|说错|记错|纠正|更正|其实|刚才|呃|嗯|那个|关于)/gu, '').trim();
  if (!cleaned) return undefined;
  const lastDe = cleaned.lastIndexOf('的');
  const subject = (lastDe > 0 ? cleaned.slice(0, lastDe) : cleaned)
    .replace(/^(?:我的|我们的|你的|你们的|这个|那个)/u, '')
    .replace(/(?:目前|现在|之前|以前|刚才)$/u, '')
    .trim();
  const relation = lastDe > 0 ? cleaned.slice(lastDe + 1).replace(/(?:目前|现在)$/u, '').trim() : '';
  if (subject.length < 2) return undefined;
  return { subject, ...(relation.length >= 2 ? { relation } : {}) };
}
function correctionScopeMatches(scope: ValueCorrection['scope'], text: string): boolean {
  if (!scope) return false;
  const normalized = text.normalize('NFKC').toLowerCase();
  if (!normalized.includes(scope.subject.normalize('NFKC').toLowerCase())) return false;
  if (!scope.relation) return true;
  const relation = scope.relation.normalize('NFKC').toLowerCase();
  if (relation.length < 2) return normalized.includes(relation);
  for (let index = 0; index + 2 <= relation.length; index += 1) {
    if (normalized.includes(relation.slice(index, index + 2))) return true;
  }
  return false;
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
  const matched = new Set<string>();
  const dropped: string[] = [];
  let rewritten = false;
  let excluded = false;
  const items: T[] = [];
  for (const item of input.items) {
    const anchor = item.sourceAnchor?.eventId;
    if (!anchor) { items.push(item); continue; }
    if (outOfView.has(anchor)) { excluded = true; continue; }
    const event = input.eventById(anchor);
    if (!event) { items.push(item); continue; }
    if (corrections.some((correction) => correction.eventId === anchor)) { items.push(item); continue; }
    const occurredAt = event.occurredAt ?? item.sourceAnchor?.occurredAt ?? item.sourceContext?.event?.occurredAt;
    if (occurredAt === undefined) { items.push(item); continue; }
    if (occurredAt < lower
      || (input.endTime !== undefined && occurredAt >= input.endTime)
      || (input.now !== undefined && occurredAt > input.now)) { excluded = true; continue; }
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
          matched.add(correction.eventId);
          dropped.push(item.id);
          removed = true;
          break;
        }
        predicate = (part) => correction.oldTokens.some((token) => part.includes(token));
      } else {
        predicate = (part) => correction.oldTokens.some((token) => part.includes(token)) && correctionScopeMatches(correction.scope, part);
        if (!predicate(text)) continue;
      }
      const parts = text.match(/[^。！？；;!?\n，,]+[。！？；;!?\n，,]*/gu) ?? [text];
      const keptParts = parts.length > 1 ? parts.filter((part) => !predicate(part)) : [];
      const keptText = keptParts.join('').trim();
      matched.add(correction.eventId);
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
      items.push({ ...item, text });
    } else {
      items.push(item);
    }
  }
  if (dropped.length === 0 && !rewritten && !excluded) return { items: input.items, dropped: [], matchedEventIds: [], touched: false };
  return { items, dropped, matchedEventIds: [...matched], touched: true };
}
