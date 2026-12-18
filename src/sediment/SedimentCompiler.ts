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
    const newAnchors = events.map((e) => ({ eventId: e.eventId, at: e.occurredAt }));
    const textOf = (e: MemoryEvent) => redactSecretText(eventTextForMemory(e)).text.trim();
    const joined = events.map(textOf).filter(Boolean).join(' ');
    const topics = Array.from(new Set(events.flatMap((e) => {
      const t = textOf(e);
      const m = t.match(/[\u4e00-\u9fff]{2,}/g);
      return m ?? [];
    }))).slice(0, 6);

    const scopes: Array<{ layer: 'global' | 'node' | 'topic'; scopeKey: string; text: string; cap: number }> = [];
    scopes.push({ layer: 'node', scopeKey: projectId, text: joined, cap: 1200 });
    scopes.push({ layer: 'global', scopeKey: 'global', text: joined, cap: 300 });
    for (const topic of topics) scopes.push({ layer: 'topic', scopeKey: topic, text: joined, cap: 800 });

    for (const sc of scopes) {
      const existing = this.sedimentStore.listByScope(sc.layer, sc.scopeKey, { includeDirty: true });
      const oldText = existing.map((o) => o.text).filter(Boolean).join(' ');
      const mergedText = (oldText + ' ' + sc.text).trim().slice(0, sc.cap);
      const newId = `${sc.layer}-${sc.scopeKey}-${randomUUID()}`;
      const mergedAnchors = [...new Set([...existing.flatMap((o) => o.anchors.map((a) => a.eventId)), ...newAnchors.map((a) => a.eventId)])]
        .map((id) => newAnchors.find((a) => a.eventId === id) ?? existing.flatMap((o) => o.anchors).find((a) => a.eventId === id)!);
      for (const old of existing) {
        this.sedimentStore.supersede(old.sedimentId, newId);
        superseded++;
      }
      this.sedimentStore.insert({
        sedimentId: newId,
        layer: sc.layer,
        kind: 'conclusion',
        scopeKey: sc.scopeKey,
        projectId,
        text: mergedText,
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
