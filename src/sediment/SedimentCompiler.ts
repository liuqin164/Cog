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

export class SedimentCompiler {
  constructor(private readonly eventStore: EventStore, private readonly sedimentStore: SedimentStore) {}

  private targetEvents(projectId: string, eventIds?: string[]): MemoryEvent[] {
    const events = eventIds
      ? this.eventStore.getEventsByIds(eventIds)
      : this.eventStore.listRawEventsAfterGlobalSeq({ projectId, afterGlobalSeq: -1, limit: 5000 });
    return events
      .filter((e) => e.projectId === projectId)
      .filter((e) => !eventMemoryExcluded(e))
      .filter((e) => countSecretFindings(eventTextForMemory(e)).total === 0)
      .sort((a, b) => a.occurredAt - b.occurredAt);
  }

  async run(input: SedimentCompileInput): Promise<SedimentCompileResult> {
    const projectId = input.projectId;
    const now = input.now ?? Date.now();
    const events = this.targetEvents(projectId, input.eventIds);
    let created = 0;
    let superseded = 0;
    let dirtyMarked = 0;
    if (events.length === 0) return { projectId, processedEvents: 0, created, superseded, dirtyMarked };
    const textOf = (e: MemoryEvent) => redactSecretText(eventTextForMemory(e)).text.trim();
    const classify = (text: string): 'decision' | 'residual' | 'conclusion' => {
      if (/(?:决定|采用|确定|拍板|敲定|选定)/u.test(text)) return 'decision';
      if (/(?:待办|还要|剩下|未完成|残留|TODO|todo|遗留)/u.test(text)) return 'residual';
      return 'conclusion';
    };
    const isCorrection = (text: string) =>
      /(?:不对|错了|纠正|更正|改口|应该是|改成|改为)/u.test(text) ||
      /不是[^。！？；\n]{0,40}(?:而是|，是|,是)/u.test(text);
    const gramsOf = (text: string) => {
      const grams = new Set<string>();
      for (const run of text.match(/[\u4e00-\u9fff]{3,}/g) ?? []) {
        for (let i = 0; i + 2 < run.length; i += 1) grams.add(run.slice(i, i + 3));
      }
      return grams;
    };
    const correctionEvents = events.filter((e) => isCorrection(textOf(e)));
    const correction = correctionEvents.length > 0;
    const correctionText = correctionEvents.map(textOf).filter(Boolean).join(' ');
    const correctionGrams = gramsOf(correctionText);
    const sharesCorrection = (text: string) => {
      for (const gram of gramsOf(text)) if (correctionGrams.has(gram)) return true;
      return false;
    };
    const batchKeptEvents = correction ? events.filter((e) => isCorrection(textOf(e)) || !sharesCorrection(textOf(e))) : events;
    const topicEvents = batchKeptEvents;
    const nodeGlobalEvents = correction ? this.targetEvents(projectId).filter((e) => isCorrection(textOf(e)) || !sharesCorrection(textOf(e))) : events;
    const nodeGlobalText = nodeGlobalEvents.map(textOf).filter(Boolean).join(' ');
    const topicText = topicEvents.map(textOf).filter(Boolean).join(' ');
    const topicScanEvents = correction ? [...correctionEvents, ...topicEvents.filter((e) => !isCorrection(textOf(e)))] : topicEvents;
    const topics = Array.from(new Set(topicScanEvents.flatMap((e) => {
      const t = textOf(e);
      const m = t.match(/[\u4e00-\u9fff]{2,}/g);
      return m ?? [];
    }))).slice(0, 6);
    const correctionTopics = new Set<string>();
    if (correction) {
      for (const e of correctionEvents) {
        for (const m of textOf(e).match(/[\u4e00-\u9fff]{2,}/g) ?? []) correctionTopics.add(m);
      }
      if (correctionGrams.size > 0) {
        for (const record of this.sedimentStore.listAll({ projectId, layer: 'topic', status: 'active', limit: 1000 })) {
          if (!sharesCorrection(record.scopeKey)) continue;
          correctionTopics.add(record.scopeKey);
          if (!topics.includes(record.scopeKey)) topics.push(record.scopeKey);
        }
      }
    }
    const mergeText = (oldText: string, newText: string) => {
      if (!oldText) return newText;
      if (!newText) return oldText;
      if (oldText.includes(newText)) return oldText;
      if (newText.includes(oldText)) return newText;
      const seen = new Set<string>();
      const out: string[] = [];
      for (const part of `${oldText} ${newText}`.split(/\s+/u)) {
        if (!part || seen.has(part)) continue;
        seen.add(part);
        out.push(part);
      }
      return out.join(' ');
    };

    const kinds: Array<'decision'|'residual'|'conclusion'> = ['decision','residual','conclusion'];
    const globalEvents = nodeGlobalEvents.filter((e) => /(?:我是|我叫|我的(?:目标|习惯|偏好|原则|底线|规矩|规则)|长期目标|目标|原则|规矩|铁律|习惯|偏好|喜欢|不喜欢|不要|必须|禁止|底线|以后都|永远)/u.test(textOf(e)));
    const globalText = globalEvents.map(textOf).filter(Boolean).join(' ');
    const scopes: Array<{ layer: 'global' | 'node' | 'topic'; scopeKey: string; text: string; cap: number; kind: 'decision'|'residual'|'conclusion' }> = [];
    for (const kind of kinds) {
      scopes.push({ layer: 'node', scopeKey: projectId, text: nodeGlobalText, cap: 1200, kind });
      if (globalEvents.length > 0) scopes.push({ layer: 'global', scopeKey: 'global', text: globalText, cap: 300, kind });
      for (const topic of topics) scopes.push({ layer: 'topic', scopeKey: topic, text: topicText, cap: 800, kind });
    }

    for (const sc of scopes) {
      const scopeEvents = sc.layer === 'global' ? globalEvents : sc.layer === 'node' ? nodeGlobalEvents : topicEvents;
      const kindEvents = scopeEvents.filter((e) => classify(textOf(e)) === sc.kind);
      const existing = this.sedimentStore.listByScope(sc.layer, sc.scopeKey, { includeDirty: true, kind: sc.kind, projectId })
        .filter((record) => record.status === 'active' || record.status === 'dirty');
      if (correction && sc.layer === 'topic' && !correctionTopics.has(sc.scopeKey) && existing.length > 0) continue;
      const activeExisting = existing.filter((record) => record.status === 'active');
      if (kindEvents.length === 0 && !(correction && existing.length > 0)) continue;
      const textEvents = kindEvents.length > 0 ? kindEvents : scopeEvents;
      const newText = textEvents.map(textOf).filter(Boolean).join(' ');
      const oldText = correction ? '' : activeExisting.map((o) => o.text).filter(Boolean).join(' ');
      const mergedText = mergeText(oldText, newText || sc.text);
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
    return { projectId, processedEvents: events.length, created, superseded, dirtyMarked };
  }
}
