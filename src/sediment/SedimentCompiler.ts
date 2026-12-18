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
    const isCorrection = (text: string) => /(?:不是|错了|纠正|更正|改成|改为|应该是)/u.test(text);
    const newAnchors = events.map((e) => ({ eventId: e.eventId, at: e.occurredAt }));
    const joined = events.map(textOf).filter(Boolean).join(' ');
    const topics = Array.from(new Set(events.flatMap((e) => {
      const t = textOf(e);
      const m = t.match(/[\u4e00-\u9fff]{2,}/g);
      return m ?? [];
    }))).slice(0, 6);

    const correction = events.some((e) => isCorrection(textOf(e)));
    const kinds: Array<'decision'|'residual'|'conclusion'> = ['decision','residual','conclusion'];
    const scopes: Array<{ layer: 'global' | 'node' | 'topic'; scopeKey: string; text: string; cap: number; kind: 'decision'|'residual'|'conclusion' }> = [];
    for (const kind of kinds) {
      scopes.push({ layer: 'node', scopeKey: projectId, text: joined, cap: 1200, kind });
      scopes.push({ layer: 'global', scopeKey: 'global', text: joined, cap: 300, kind });
      for (const topic of topics) scopes.push({ layer: 'topic', scopeKey: topic, text: joined, cap: 800, kind });
    }

    for (const sc of scopes) {
      const existing = this.sedimentStore.listByScope(sc.layer, sc.scopeKey, { includeDirty: true, kind: sc.kind as any });
      const kindEvents = events.filter((e) => classify(textOf(e)) === sc.kind);
      if (kindEvents.length === 0 && existing.length === 0) continue;
      const newText = kindEvents.map(textOf).join(' ') || (existing.length ? '' : '');
      if (!newText && existing.length === 0) continue;
      const oldText = correction ? '' : existing.map((o) => o.text).filter(Boolean).join(' ');
      const mergedText = (oldText ? oldText + ' ' : '') + (newText || sc.text);
      const finalText = mergedText.trim().slice(0, sc.cap);
      if (!finalText) continue;
      const newId = `${sc.layer}-${sc.scopeKey}-${sc.kind}-${randomUUID()}`;
      const mergedAnchors = [...new Set([...existing.flatMap((o) => o.anchors.map((a) => a.eventId)), ...newAnchors.map((a) => a.eventId)])]
        .map((id) => newAnchors.find((a) => a.eventId === id) ?? existing.flatMap((o) => o.anchors).find((a) => a.eventId === id)!);
      for (const old of existing) {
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
