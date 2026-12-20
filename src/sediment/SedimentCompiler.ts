import { eventMemoryExcluded } from '../agent/MemoryExclusion.js';
import { redactSecretText, countSecretFindings } from '../security/SecretPatterns.js';
import { eventTextForMemory } from '../episode/CogmemBlockStripper.js';
import { randomUUID } from 'node:crypto';
import type { EventStore } from '../store/EventStore.js';
import type { SedimentStore } from '../store/SedimentStore.js';
import type { MemoryEvent } from '../types/index.js';

export interface SedimentCompileInput {
  projectId: string;
  now?: number;
  eventIds?: string[];
}

export interface SedimentCompileResult {
  projectId: string;
  processedEvents: number;
  created: number;
  superseded: number;
  dirtyMarked: number;
}

export function isCorrection(text: string): boolean {
  return /(?:不对|错了|纠正|更正|改口|改成|改为|改到|改在|改至|搬到|搬去|搬至|改用|换成|换到|换为)/u.test(text) ||
    /不是[^。！？；\n]{0,40}(?:而是|，是|,是)/u.test(text);
}

export class SedimentCompiler {
  constructor(private readonly eventStore: EventStore, private readonly sedimentStore: SedimentStore) {}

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
      return { projectId, processedEvents: 0, created, superseded, dirtyMarked };
    }
    const textOf = (e: MemoryEvent) => redactSecretText(eventTextForMemory(e)).text.trim();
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
    const topicScanEvents = correction ? [...correctionEvents.filter(keepCorrectionEvent), ...topicEvents.filter((e) => !(e.role === 'user' && isCorrection(textOf(e))))] : topicEvents;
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
    const mergeText = (newText: string, oldText: string) => {
      if (!oldText) return newText;
      if (!newText) return oldText;
      if (newText.includes(oldText)) return newText;
      if (oldText.includes(newText)) return oldText;
      const sentencesOf = (text: string) => text.split(/(?<=[。！？；!?;\n])|\s+/u).map((part) => part.trim()).filter(Boolean);
      const canonical = (sentence: string) => sentence.replace(/[。！？；!?;，,\s]+$/u, '');
      const seen = new Set<string>();
      const out: string[] = [];
      for (const part of sentencesOf(newText)) {
        const key = canonical(part);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(part);
      }
      const newKeys = [...seen];
      for (const part of sentencesOf(oldText)) {
        const key = canonical(part);
        if (!key || newKeys.some((kept) => kept.includes(key))) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(part);
      }
      return out.join(' ');
    };
    const joinRecent = (sourceEvents: MemoryEvent[], cap: number) => {
      const sorted = [...sourceEvents].sort((a, b) => b.occurredAt - a.occurredAt);
      const parts: string[] = [];
      let length = 0;
      for (const event of sorted) {
        const text = textOf(event);
        if (!text) continue;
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

    const kinds: Array<'decision'|'residual'|'conclusion'> = ['decision','residual','conclusion'];
    const globalEvents = nodeGlobalEvents.filter((e) => /(?:我是|我叫|我的(?:目标|习惯|偏好|原则|底线|规矩|规则)|长期目标|目标|原则|规矩|铁律|习惯|偏好|喜欢|不喜欢|不要|必须|禁止|底线|以后都|永远)/u.test(textOf(e)));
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
    for (const kind of kinds) {
      scopes.push({ layer: 'node', scopeKey: projectId, cap: 1200, kind, sourceEvents: nodeGlobalEvents });
      if (globalEvents.length > 0) scopes.push({ layer: 'global', scopeKey: 'global', cap: 300, kind, sourceEvents: globalEvents });
      for (const topic of topics) scopes.push({ layer: 'topic', scopeKey: topic, cap: 800, kind, sourceEvents: topicSources.get(topic) ?? [] });
    }

    for (const sc of scopes) {
      const existing = this.sedimentStore.listByScope(sc.layer, sc.scopeKey, { includeDirty: true, kind: sc.kind, projectId })
        .filter((record) => record.status === 'active' || record.status === 'dirty');
      if (correction && sc.layer === 'topic' && !correctionTopics.has(sc.scopeKey) && existing.length > 0) continue;
      const activeExisting = existing.filter((record) => record.status === 'active');
      const kindEvents = sc.sourceEvents.filter((e) => classify(textOf(e)) === sc.kind);
      const correctionKindEvents = correction ? correctionEvents.filter((e) => classify(textOf(e)) === sc.kind && keepCorrectionEvent(e)) : [];
      if (kindEvents.length === 0 && !(correction && existing.length > 0)) continue;
      const textEvents = kindEvents.length > 0 ? kindEvents : correction && existing.length > 0 ? correctionKindEvents.length > 0 ? correctionKindEvents : correctionEvents.filter(keepCorrectionEvent) : [];
      if (textEvents.length === 0) continue;
      const newText = joinRecent(textEvents, sc.cap);
      const oldText = correction ? '' : activeExisting.map((o) => o.text).filter(Boolean).join(' ');
      const mergedText = correction ? newText : mergeText(newText, oldText);
      const finalText = mergedText.trim().slice(0, sc.cap);
      if (!finalText) continue;
      const newId = `${sc.layer}-${sc.scopeKey}-${sc.kind}-${randomUUID()}`;
      const anchorMap = new Map<string, { eventId: string; at: number }>();
      for (const old of activeExisting) for (const anchor of old.anchors) anchorMap.set(anchor.eventId, anchor);
      for (const event of textEvents) anchorMap.set(event.eventId, { eventId: event.eventId, at: event.occurredAt });
      const mergedAnchors = [...anchorMap.values()];
      for (const old of existing) {
        if (old.status === 'dirty') dirtyMarked++;
        this.sedimentStore.supersede(old.sedimentId, newId);
        superseded++;
      }
      this.sedimentStore.insert({
        sedimentId: newId,
        layer: sc.layer,
        kind: sc.kind,
        scopeKey: sc.scopeKey,
        projectId,
        text: finalText,
        confidence: 0.8,
        anchors: mergedAnchors,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
      created++;
    }
    rejectDanglingDirty();
    this.sedimentStore.decay(now);
    return { projectId, processedEvents: events.length, created, superseded, dirtyMarked };
  }
}
