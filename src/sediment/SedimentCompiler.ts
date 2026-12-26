import { eventMemoryExcluded } from '../agent/MemoryExclusion.js';
import { redactSecretText, countSecretFindings } from '../security/SecretPatterns.js';
import { eventTextForMemory } from '../episode/CogmemBlockStripper.js';
import { randomUUID } from 'node:crypto';
import type { EventStore } from '../store/EventStore.js';
import { sedimentTextKey, sedimentTextRelated } from '../store/SedimentStore.js';
import type { SedimentAnchor, SedimentKind, SedimentLayer, SedimentRecord, SedimentStore } from '../store/SedimentStore.js';
import type { MemoryEvent } from '../types/index.js';
import type { TextGenerateFn } from '../models/ModelRole.js';

export interface SedimentCompileInput {
  projectId: string;
  now?: number;
  eventIds?: string[];
  mode?: 'model' | 'rules';
}

export interface SedimentCompileResult {
  projectId: string;
  processedEvents: number;
  created: number;
  superseded: number;
  dirtyMarked: number;
  mode: 'model' | 'rules';
  distilled: number;
  rejected: number;
  fallbackReason?: string;
}

export interface SedimentCompilerDeps {
  distillationEnabled?: boolean;
  generateText?: () => TextGenerateFn | undefined;
}

export function isCorrection(text: string): boolean {
  return /(?:不对|错了|纠正|更正|改口|改成|改为|改到|改在|改至|搬到|搬去|搬至|改用|换成|换到|换为)/u.test(text) ||
    /不是[^。！？；\n]{0,40}(?:而是|，是|,是)/u.test(text);
}

const DISTILL_BATCH_SIZE = 40;
const DISTILL_MAX_BATCHES = 20;
const DISTILL_MAX_EVENTS = DISTILL_BATCH_SIZE * DISTILL_MAX_BATCHES;
const DISTILL_BUDGET_MS = 10 * 60 * 1000;
const DISTILL_EVENT_CHARS = 800;
const DISTILL_SYSTEM_PROMPT = [
  'You distill raw conversation events into durable sediments. Return strict JSON only, no markdown.',
  'Schema: {"entries":[{"kind":"conclusion|decision|residual","text":"...","quote":"...","anchors":["eventId"]}]}.',
  'kind: conclusion = an established fact about people, projects, places, dates, or values; decision = a settled choice; residual = an open todo or unfinished matter.',
  'text is one concise self-contained Chinese sentence stating the sediment as current truth. Keep names, numbers, dates, and recipients exact. Never restate a superseded value as current; when a later event corrects an earlier one, state only the corrected value.',
  'quote is a verbatim span copied character for character from one anchored event, and it must directly support text.',
  'anchors lists only eventId values supplied in rawLedgerEvents, at least one, and must include the event the quote comes from.',
  'Skip assistant small talk, greetings, tool output, secrets, passwords, keys, and hypotheticals. Emit at most 12 entries.',
].join('\n');
const evidenceKey = (text: string): string => text.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const SEDIMENT_KINDS: SedimentKind[] = ['decision', 'residual', 'conclusion'];
interface DistilledEntry { kind: SedimentKind; text: string; quote: string; anchors: string[] }

function mergeSedimentText(newText: string, oldText: string): string {
  if (!oldText) return newText;
  if (!newText) return oldText;
  const sentencesOf = (text: string) => text.split(/(?<=[。！？；!?;\n])|\s+/u).map((part) => part.trim()).filter(Boolean);
  const dedupe = (text: string) => {
    const out: string[] = [];
    for (const part of sentencesOf(text)) {
      const index = out.findIndex((kept) => sedimentTextRelated(kept, part));
      if (index < 0) out.push(part);
      else if (part.length > out[index]!.length) out[index] = part;
    }
    return out.join(' ');
  };
  const left = dedupe(newText);
  const right = dedupe(oldText);
  if (sedimentTextRelated(left, right)) return left.length >= right.length ? left : right;
  const out: string[] = [];
  const keep = (part: string) => {
    const index = out.findIndex((kept) => sedimentTextRelated(kept, part));
    if (index < 0) out.push(part);
    else if (part.length > out[index]!.length) out[index] = part;
  };
  for (const part of sentencesOf(left)) keep(part);
  for (const part of sentencesOf(right)) keep(part);
  return out.join(' ');
}

function parseDistilledEntries(raw: string): Array<Record<string, unknown>> | undefined {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, '');
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    if (!('entries' in parsed)) return undefined;
    const entries = parsed.entries;
    return Array.isArray(entries)
      ? entries.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      : undefined;
  } catch {
    return undefined;
  }
}

export class SedimentCompiler {
  constructor(
    private readonly eventStore: EventStore,
    private readonly sedimentStore: SedimentStore,
    private readonly deps: SedimentCompilerDeps = {},
  ) {}

  private targetEvents(projectId: string, eventIds?: string[], now = Number.POSITIVE_INFINITY): MemoryEvent[] {
    const events = eventIds
      ? this.eventStore.getEventsByIds(eventIds)
      : this.eventStore.listRawEventsAfterGlobalSeq({ projectId, afterGlobalSeq: -1, limit: 50_000 });
    return events
      .filter((e) => e.projectId === projectId)
      .filter((e) => e.occurredAt <= now)
      .filter((e) => !eventMemoryExcluded(e))
      .filter((e) => countSecretFindings(eventTextForMemory(e)).total === 0)
      .sort((a, b) => a.occurredAt - b.occurredAt);
  }

  private async distill(events: MemoryEvent[], textOf: (event: MemoryEvent) => string, generate: TextGenerateFn): Promise<{ entries: DistilledEntry[]; rejected: number; failures: number }> {
    const startedAt = Date.now();
    const entries: DistilledEntry[] = [];
    let rejected = 0;
    let failures = 0;
    for (let start = 0; start < events.length; start += DISTILL_BATCH_SIZE) {
      if (Date.now() - startedAt > DISTILL_BUDGET_MS) {
        failures += 1;
        break;
      }
      const batch = events.slice(start, start + DISTILL_BATCH_SIZE);
      const rows = batch.map((event) => ({
        eventId: event.eventId,
        role: event.role,
        occurredAt: event.occurredAt,
        text: textOf(event).slice(0, DISTILL_EVENT_CHARS),
      })).filter((row) => row.text.length > 0);
      if (rows.length === 0) continue;
      const batchById = new Map(batch.map((event) => [event.eventId, event]));
      let raw = '';
      try {
        raw = await generate(DISTILL_SYSTEM_PROMPT, JSON.stringify({ rawLedgerEvents: rows }));
      } catch {
        failures += 1;
        continue;
      }
      const parsed = parseDistilledEntries(raw);
      if (!parsed) {
        failures += 1;
        continue;
      }
      for (const item of parsed) {
        const kind = item.kind;
        const text = typeof item.text === 'string' ? item.text.trim() : '';
        const quote = typeof item.quote === 'string' ? item.quote.trim() : '';
        const anchorIds = Array.isArray(item.anchors) ? item.anchors.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
        if (!SEDIMENT_KINDS.includes(kind as SedimentKind) || !text || !quote || anchorIds.length === 0) {
          rejected += 1;
          continue;
        }
        const anchored = [...new Set(anchorIds)].map((id) => batchById.get(id));
        if (anchored.some((event) => !event) || !anchored.some((event) => event && evidenceKey(textOf(event)).includes(evidenceKey(quote)))) {
          rejected += 1;
          continue;
        }
        if (evidenceKey(quote).length < 8 || text.length > 2000 || countSecretFindings(text).total > 0) {
          rejected += 1;
          continue;
        }
        entries.push({ kind: kind as SedimentKind, text, quote, anchors: anchored.filter((event): event is MemoryEvent => Boolean(event)).map((event) => event.eventId) });
      }
    }
    if (Date.now() - startedAt > DISTILL_BUDGET_MS) failures += 1;
    return { entries, rejected, failures };
  }
  private writeSediment(input: {
    layer: SedimentLayer;
    kind: SedimentKind;
    scopeKey: string;
    projectId: string;
    now: number;
    text: string;
    cap: number;
    anchors: SedimentAnchor[];
    existing: SedimentRecord[];
    mergeOld: boolean;
  }): { created: number; superseded: number; dirtyMarked: number } {
    const activeExisting = input.existing.filter((record) => record.status === 'active');
    const oldText = input.mergeOld ? activeExisting.map((record) => record.text).filter(Boolean).join(' ') : '';
    const finalText = mergeSedimentText(input.text, oldText).trim().slice(0, input.cap);
    if (!finalText) return { created: 0, superseded: 0, dirtyMarked: 0 };
    const relatedTopics = input.layer === 'topic'
      ? this.sedimentStore.listAll({ projectId: input.projectId, layer: 'topic', status: 'active', limit: 10000 })
        .filter((record) => record.kind === input.kind && sedimentTextRelated(record.scopeKey, input.scopeKey) && sedimentTextRelated(record.text, finalText))
      : [];
    const sameScope = activeExisting.find((record) => record.kind === input.kind && (
      sedimentTextKey(record.text) === sedimentTextKey(finalText) ||
      (input.layer === 'topic' && input.mergeOld && sedimentTextRelated(record.text, finalText))
    ));
    const duplicate = sameScope ?? (input.layer === 'topic' && activeExisting.length === 0 ? relatedTopics[0] : undefined);
    const anchorMap = new Map<string, SedimentAnchor>();
    for (const record of input.existing) if (record.status === 'active') for (const anchor of record.anchors) anchorMap.set(anchor.eventId, anchor);
    if (duplicate) {
      for (const record of [duplicate, ...relatedTopics]) if (record.status === 'active') for (const anchor of record.anchors) anchorMap.set(anchor.eventId, anchor);
    }
    for (const anchor of input.anchors) anchorMap.set(anchor.eventId, anchor);
    let dirtyMarked = 0;
    let superseded = 0;
    const supersededIds = new Set<string>();
    if (duplicate) {
      const mergedText = [finalText, duplicate.text, ...relatedTopics.map((record) => record.text)].filter(Boolean).sort((a, b) => b.length - a.length)[0]!.slice(0, input.cap);
      for (const record of input.existing) {
        if (record.status === 'dirty') dirtyMarked += 1;
        if (record.sedimentId === duplicate.sedimentId || supersededIds.has(record.sedimentId)) continue;
        supersededIds.add(record.sedimentId);
        this.sedimentStore.supersede(record.sedimentId, duplicate.sedimentId);
        superseded += 1;
      }
      for (const record of relatedTopics) {
        if (record.sedimentId === duplicate.sedimentId || supersededIds.has(record.sedimentId)) continue;
        supersededIds.add(record.sedimentId);
        this.sedimentStore.supersede(record.sedimentId, duplicate.sedimentId);
        superseded += 1;
      }
      this.sedimentStore.updateContent(duplicate.sedimentId, mergedText, [...anchorMap.values()], input.now);
      return { created: 1, superseded, dirtyMarked };
    }
    const newId = `${input.layer}-${input.scopeKey}-${input.kind}-${randomUUID()}`;
    for (const record of input.existing) {
      if (record.status === 'dirty') dirtyMarked += 1;
      this.sedimentStore.supersede(record.sedimentId, newId);
    }
    this.sedimentStore.insert({
      sedimentId: newId,
      layer: input.layer,
      kind: input.kind,
      scopeKey: input.scopeKey,
      projectId: input.projectId,
      text: finalText,
      confidence: 0.8,
      anchors: [...anchorMap.values()],
      status: 'active',
      createdAt: input.now,
      updatedAt: input.now,
    });
    if (input.layer === 'topic') {
      const peers = this.sedimentStore.listAll({ projectId: input.projectId, layer: 'topic', status: 'active', limit: 10000 })
        .filter((record) => record.sedimentId !== newId && record.kind === input.kind && sedimentTextRelated(record.scopeKey, input.scopeKey) && sedimentTextRelated(record.text, finalText));
      for (const record of peers) {
        for (const anchor of record.anchors) anchorMap.set(anchor.eventId, anchor);
        this.sedimentStore.supersede(record.sedimentId, newId);
      }
      if (peers.length > 0) {
        this.sedimentStore.updateContent(newId, finalText, [...anchorMap.values()], input.now);
        superseded += peers.length;
      }
    }
    return { created: 1, superseded: superseded + input.existing.length, dirtyMarked };
  }
  async run(input: SedimentCompileInput): Promise<SedimentCompileResult> {
    const projectId = input.projectId;
    const now = input.now ?? Date.now();
    const events = this.targetEvents(projectId, input.eventIds, now);
    let created = 0;
    let superseded = 0;
    let dirtyMarked = 0;
    const rejectDanglingDirty = () => {
      const dirtyRecords = this.sedimentStore.listAll({ projectId, status: 'dirty', limit: 1000 });
      if (dirtyRecords.length === 0) return;
      const anchorIds = [...new Set(dirtyRecords.flatMap((record) => record.anchors.map((anchor) => anchor.eventId)))];
      const known = new Map(this.eventStore.getEventsByIds(anchorIds).map((event) => [event.eventId, event]));
      for (const record of dirtyRecords) {
        const dangling = record.anchors.every((anchor) => {
          const event = known.get(anchor.eventId);
          return !event || eventMemoryExcluded(event);
        });
        if (dangling) this.sedimentStore.reject(record.sedimentId);
      }
    };
    if (events.length === 0) {
      rejectDanglingDirty();
      this.sedimentStore.decay(now);
      return { projectId, processedEvents: 0, created, superseded, dirtyMarked, mode: 'rules', distilled: 0, rejected: 0 };
    }
    const textOf = (e: MemoryEvent) => redactSecretText(eventTextForMemory(e)).text.trim();
    const generate = input.mode === 'rules' || (!this.deps.distillationEnabled && input.mode !== 'model')
      ? undefined
      : this.deps.generateText?.();
    let distillation: { entries: DistilledEntry[]; rejected: number; failures: number } | undefined;
    let rejected = 0;
    let fallbackReason: string | undefined = undefined;
    if (generate) {
      if (events.length > DISTILL_MAX_EVENTS) {
        fallbackReason = 'event_limit_exceeded';
      } else {
        try {
          distillation = await this.distill(events, textOf, generate);
          rejected = distillation.rejected;
        } catch {
          fallbackReason = 'model_call_failed';
        }
        if (distillation?.failures) {
          fallbackReason = 'model_output_unavailable';
          distillation = undefined;
        } else if (distillation?.entries.length === 0) {
          fallbackReason = 'no_anchored_entries';
          distillation = undefined;
        }
      }
    }
    const classify = (text: string): 'decision' | 'residual' | 'conclusion' => {
      if (/(?:决定|采用|确定|拍板|敲定|选定)/u.test(text)) return 'decision';
      if (/(?:待办|还要|剩下|未完成|残留|TODO|todo|遗留)/u.test(text)) return 'residual';
      return 'conclusion';
    };
    const gramsOf = (text: string) => {
      const grams = new Set<string>();
      for (const run of text.match(/[\u4e00-\u9fff]{3,}/g) ?? []) {
        for (let i = 0; i + 2 < run.length; i += 1) grams.add(run.slice(i, i + 3));
      }
      return grams;
    };
    const correctionEvents = events.filter((e) => e.role === 'user' && isCorrection(textOf(e)));
    const correction = correctionEvents.length > 0;
    const historyEvents = correction ? this.targetEvents(projectId, undefined, now) : events;
    const correctionSourceEvents = correction
      ? [...new Map([...historyEvents.filter((e) => e.role === 'user' && isCorrection(textOf(e))), ...correctionEvents].map((e) => [e.eventId, e])).values()]
      : [];
    const normalizeValue = (value: string) => value
      .replace(/[\s，,。！？；;、]/gu, '')
      .replace(/(?:在)?(?:负责|工作|任职|左右|上下|附近|多|等)+$/u, '')
      .replace(/(?:元|块)$/u, '');
    const attributeGroups: Record<string, string> = { 预算: '预算', 金额: '预算', 地点: '地点', 地址: '地点', 场地: '地点', 位置: '地点', 日期: '日期', 时间: '日期' };
    const attributeOf = (text: string) => {
      const clause = text.split(/[，,。！？；;\n]/u).find((part) => part.includes('不是')) ?? '';
      const before = clause.slice(0, clause.indexOf('不是'));
      const match = before.match(/.*(负责人|联系人|预算|费用|金额|价格|成本|押金|地点|地址|场地|位置|日期|时间|人数|电话)/u);
      const name = match?.[1] ?? '';
      const at = match ? match[0].length - name.length : 0;
      return { attribute: attributeGroups[name] ?? name, subject: at > 0 ? before.slice(0, at).replace(/的$/u, '').trim() : '' };
    };
    const correctionMatchers = [...correctionSourceEvents]
      .sort((a, b) => a.occurredAt - b.occurredAt || (a.globalSeq ?? 0) - (b.globalSeq ?? 0))
      .map((e) => {
        const t = textOf(e);
        const tokens = new Set<string>();
        for (const match of t.matchAll(/不是\s*([^，,。！？；;、\s]+?)(?=而是|是|[，,。！？；;、\s]|$)/gu)) {
          const token = match[1]!.trim();
          if (token.length >= 2 || /^[A-Za-z0-9]$/u.test(token)) tokens.add(token);
          const core = token.replace(/(?:公司|工作室|书店|茶馆|店|馆)$/u, '').trim();
          if (core.length >= 2) tokens.add(core);
        }
        const introduced = new Set<string>();
        for (const match of t.matchAll(/不是[^，,。！？；\n]{1,30}?[，,]?\s*(?:而是|是)\s*([^，,。！？；;、\s]+)/gu)) {
          const value = match[1]!.trim();
          if (value.length >= 2 || /^[A-Za-z0-9]$/u.test(value)) introduced.add(normalizeValue(value));
          const core = value.replace(/(?:公司|工作室|书店|茶馆|店|馆)$/u, '').trim();
          if (core.length >= 2) introduced.add(normalizeValue(core));
        }
        return { eventId: e.eventId, text: t, grams: gramsOf(t), tokens, oldValues: new Set([...tokens].map(normalizeValue)), introduced, ...attributeOf(t) };
      });
    const matchesCorrection = (matcher: { grams: Set<string>; tokens: Set<string> }, text: string) => {
      const grams = gramsOf(text);
      let shared = 0;
      for (const gram of grams) {
        if (!matcher.grams.has(gram)) continue;
        shared += 1;
        if (shared >= 3) return true;
      }
      for (const token of matcher.tokens) if (text.includes(token)) return true;
      return false;
    };
    const correctsEvent = (text: string) => correctionMatchers.some((matcher) => matchesCorrection(matcher, text));
    const supersededCorrections = new Set(correctionMatchers.flatMap((matcher, index) =>
      correctionMatchers.slice(index + 1).some((later) =>
        !!matcher.subject && matcher.subject === later.subject &&
        !!matcher.attribute && matcher.attribute === later.attribute &&
        [...later.oldValues].some((value) => matcher.introduced.has(value))) ? [matcher.eventId] : []));
    const keepCorrectionEvent = (event: MemoryEvent) => !supersededCorrections.has(event.eventId);
    const batchKeptEvents = correction ? events.filter((e) => (e.role === 'user' && isCorrection(textOf(e)) && keepCorrectionEvent(e)) || !correctsEvent(textOf(e))) : events;
    const topicEvents = batchKeptEvents;
    const nodeGlobalEvents = correction ? historyEvents.filter((e) => (e.role === 'user' && isCorrection(textOf(e)) && keepCorrectionEvent(e)) || !correctsEvent(textOf(e))) : events;
    const topicScanEvents = topicEvents.filter((e) => !(e.role === 'user' && isCorrection(textOf(e))));
    const topics = Array.from(new Set(topicScanEvents.flatMap((e) => {
      const t = textOf(e);
      const m = t.match(/[\u4e00-\u9fff]{2,}/g);
      return m ?? [];
    }))).slice(0, 24);
    const correctionTopics = new Set<string>();
    if (correction) {
      for (const e of correctionEvents) {
        for (const m of textOf(e).match(/[\u4e00-\u9fff]{2,}/g) ?? []) correctionTopics.add(m);
      }
      for (const record of this.sedimentStore.listAll({ projectId, layer: 'topic', status: 'active', limit: 10000 })) {
        if (!correctsEvent(record.scopeKey) && !correctsEvent(record.text)) continue;
        correctionTopics.add(record.scopeKey);
        if (!topics.includes(record.scopeKey)) topics.push(record.scopeKey);
      }
    }
    const joinRecent = (sourceEvents: MemoryEvent[], cap: number) => {
      const sorted = [...sourceEvents].sort((a, b) => {
        const aCorrection = a.role === 'user' && isCorrection(textOf(a)) && keepCorrectionEvent(a) ? 1 : 0;
        const bCorrection = b.role === 'user' && isCorrection(textOf(b)) && keepCorrectionEvent(b) ? 1 : 0;
        return bCorrection - aCorrection || b.occurredAt - a.occurredAt;
      });
      const parts: string[] = [];
      let length = 0;
      for (const event of sorted) {
        const text = textOf(event);
        if (!text) continue;
        if (parts.some((part) => sedimentTextKey(part) === sedimentTextKey(text))) continue;
        const separator = parts.length > 0 ? 1 : 0;
        const room = cap - length - separator;
        if (room <= 0) break;
        if (text.length <= room) {
          parts.push(text);
          length += separator + text.length;
        } else {
          parts.push(text.slice(0, room));
          break;
        }
      }
      return parts.join(' ');
    };

    const globalEvents = nodeGlobalEvents.filter((e) => /(?:我是|我叫|我的(?:目标|习惯|偏好|原则|底线|规矩|规则)|长期目标|目标|原则|规矩|铁律|习惯|偏好|喜欢|不喜欢|不要|必须|禁止|底线|以后都|永远)/u.test(textOf(e)));
    if (distillation) {
      const eventById = new Map(events.map((event) => [event.eventId, event]));
      const globalIds = new Set(globalEvents.map((event) => event.eventId));
      const ordered = distillation.entries.map((entry) => ({
        entry,
        at: Math.max(...entry.anchors.map((id) => eventById.get(id)?.occurredAt ?? 0)),
        correction: entry.anchors.some((id) => {
          const event = eventById.get(id);
          return Boolean(event && event.role === 'user' && isCorrection(textOf(event)) && keepCorrectionEvent(event));
        }),
      })).sort((a, b) => Number(b.correction) - Number(a.correction) || b.at - a.at);
      const distilledScopes = new Map<string, { layer: SedimentLayer; scopeKey: string; cap: number; kind: SedimentKind; text: string; anchors: SedimentAnchor[]; hasHistory: boolean }>();
      const collect = (entry: DistilledEntry, anchorEvents: MemoryEvent[], layer: SedimentLayer, scopeKey: string, cap: number) => {
        const key = `${layer}\u0000${scopeKey}\u0000${entry.kind}`;
        const scope = distilledScopes.get(key) ?? { layer, scopeKey, cap, kind: entry.kind, text: '', anchors: [], hasHistory: false };
        if (anchorEvents.some((event) => event.role === 'user' && !isCorrection(textOf(event)))) scope.hasHistory = true;
        scope.text = mergeSedimentText(scope.text, entry.text);
        let quoted = false;
        for (const event of anchorEvents) {
          const quote = !quoted && evidenceKey(textOf(event)).includes(evidenceKey(entry.quote)) ? entry.quote : undefined;
          if (quote) quoted = true;
          scope.anchors.push({ eventId: event.eventId, at: event.occurredAt, ...(quote ? { quote } : {}) });
        }
        distilledScopes.set(key, scope);
      };
      for (const { entry } of ordered) {
        const anchorEvents = entry.anchors.map((id) => eventById.get(id)).filter((event): event is MemoryEvent => Boolean(event));
        if (anchorEvents.length === 0) continue;
        if (correction && !anchorEvents.some((event) => (event.role === 'user' && isCorrection(textOf(event)) && keepCorrectionEvent(event)) || !correctsEvent(textOf(event)))) continue;
        if (correction && correctionMatchers.some((matcher) => {
          const stale = [...matcher.tokens, ...matcher.oldValues].filter((value) => value.length >= 2);
          const introduced = [...matcher.introduced].filter((value) => value.length >= 2);
          return stale.some((value) => entry.text.includes(value)) && !introduced.some((value) => entry.text.includes(value));
        })) continue;
        collect(entry, anchorEvents, 'node', projectId, 1200);
        if (anchorEvents.some((event) => globalIds.has(event.eventId))) collect(entry, anchorEvents, 'global', 'global', 300);
        for (const topic of topics) {
          if (anchorEvents.some((event) => textOf(event).includes(topic))) collect(entry, anchorEvents, 'topic', topic, 800);
        }
      }
      for (const scope of distilledScopes.values()) {
        const existing = this.sedimentStore.listByScope(scope.layer, scope.scopeKey, { includeDirty: true, kind: scope.kind, projectId })
          .filter((record) => record.status === 'active' || record.status === 'dirty');
        if (correction && scope.layer === 'topic' && existing.length === 0 && !scope.hasHistory) continue;
        const written = this.writeSediment({ ...scope, projectId, now, existing, mergeOld: !correction });
        created += written.created;
        superseded += written.superseded;
        dirtyMarked += written.dirtyMarked;
      }
    } else {
      const topicSources = new Map<string, MemoryEvent[]>();
      for (const topic of topics) {
        const literal = topicEvents.filter((e) => textOf(e).includes(topic));
        topicSources.set(topic, literal.length > 0 ? literal : correctionTopics.has(topic) ? correctionEvents.filter(keepCorrectionEvent) : []);
      }
      const scopes: Array<{
        layer: 'global' | 'node' | 'topic';
        scopeKey: string;
        cap: number;
        kind: 'decision' | 'residual' | 'conclusion';
        sourceEvents: MemoryEvent[];
      }> = [];
      for (const kind of SEDIMENT_KINDS) {
        scopes.push({ layer: 'node', scopeKey: projectId, cap: 1200, kind, sourceEvents: nodeGlobalEvents });
        if (globalEvents.length > 0) scopes.push({ layer: 'global', scopeKey: 'global', cap: 300, kind, sourceEvents: globalEvents });
        for (const topic of topics) scopes.push({ layer: 'topic', scopeKey: topic, cap: 800, kind, sourceEvents: topicSources.get(topic) ?? [] });
      }

      for (const sc of scopes) {
        const existing = this.sedimentStore.listByScope(sc.layer, sc.scopeKey, { includeDirty: true, kind: sc.kind, projectId })
          .filter((record) => record.status === 'active' || record.status === 'dirty');
        if (correction && sc.layer === 'topic' && existing.length === 0 && !sc.sourceEvents.some((e) => e.role === 'user' && !isCorrection(textOf(e)))) continue;
        if (correction && sc.layer === 'topic' && !correctionTopics.has(sc.scopeKey) && existing.length > 0) continue;
        const kindEvents = sc.sourceEvents.filter((e) => classify(textOf(e)) === sc.kind);
        const correctionKindEvents = correction ? correctionEvents.filter((e) => classify(textOf(e)) === sc.kind && keepCorrectionEvent(e)) : [];
        if (kindEvents.length === 0 && !(correction && existing.length > 0)) continue;
        const textEvents = kindEvents.length > 0 ? kindEvents : correction && existing.length > 0 ? correctionKindEvents.length > 0 ? correctionKindEvents : correctionEvents.filter(keepCorrectionEvent) : [];
        if (textEvents.length === 0) continue;
        const written = this.writeSediment({
          layer: sc.layer,
          kind: sc.kind,
          scopeKey: sc.scopeKey,
          projectId,
          now,
          cap: sc.cap,
          text: joinRecent(textEvents, sc.cap),
          anchors: textEvents.map((event) => ({ eventId: event.eventId, at: event.occurredAt })),
          existing,
          mergeOld: !correction,
        });
        created += written.created;
        superseded += written.superseded;
        dirtyMarked += written.dirtyMarked;
      }
    }
    rejectDanglingDirty();
    this.sedimentStore.decay(now);
    return {
      projectId,
      processedEvents: events.length,
      created,
      superseded,
      dirtyMarked,
      mode: distillation ? 'model' : 'rules',
      distilled: distillation?.entries.length ?? 0,
      rejected,
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  }
}
