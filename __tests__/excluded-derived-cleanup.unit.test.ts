import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';

import type { EmbeddingProvider } from '../src/embedding/EmbeddingProvider.js';
import { createMemoryKernel } from '../src/factory.js';
import { EventStore } from '../src/store/EventStore.js';
import { makeTempDir } from './helpers/tmp.js';

const BASE = Date.UTC(2028, 2, 1, 10, 0, 0);

function exclusionFlag(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || !('metadata' in payload)) return undefined;
  const metadata = payload.metadata;
  if (!metadata || typeof metadata !== 'object' || !('memoryExcluded' in metadata)) return undefined;
  return metadata.memoryExcluded;
}

function recordingProvider(modelId: string): EmbeddingProvider {
  return {
    dimensions: 2,
    modelId,
    embedBatch: async (texts: string[]) => texts.map(() => new Float32Array([1, 0])),
    embed: async () => new Float32Array([1, 0]),
    embedSync: () => new Float32Array([1, 0]),
  } as EmbeddingProvider;
}

test('EventStore-only exclusion without memory_event_embeddings works normally', () => {
  const db = new Database(':memory:');
  const excluded: string[] = [];
  const store = new EventStore(db, undefined, undefined, (eventId) => excluded.push(eventId));
  try {
    expect(db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_event_embeddings'").get()).toBeNull();
    const first = store.append({
      streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message',
      projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: 'first exclusion' },
    });
    expect(store.setEventMetadata(first.eventId, { memoryExcluded: true })).toBe(true);
    expect(exclusionFlag(store.getEvent(first.eventId)?.payload)).toBe(true);
    expect(excluded).toEqual([first.eventId]);

    const second = store.append({
      streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message',
      projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: 'second exclusion' },
    });
    expect(store.setMemoryExcluded(second.eventId, true)).toBe(true);
    expect(exclusionFlag(store.getEvent(second.eventId)?.payload)).toBe(true);
    expect(excluded).toEqual([first.eventId, second.eventId]);
  } finally {
    db.close();
  }
});

test('full database with memory_event_embeddings still deletes excluded derived rows through setEventMetadata', async () => {
  const dir = makeTempDir('cogmem-excluded-table-');
  const kernel = createMemoryKernel({
    dbPath: join(dir, 'memory.sqlite'),
    embeddingProvider: recordingProvider('test/excluded-table'),
  });
  const projectId = 'excluded-table';
  try {
    const event = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE,
      content: '更新 海风系统 网关配置。', sourceId: 'a',
    });
    await kernel.backfillEventEmbeddings({ projectId });
    const db = kernel.eventStore.getDatabase();
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(event.eventId) as { c: number }).c).toBe(1);
    expect(kernel.eventStore.setEventMetadata(event.eventId, { memoryExcluded: true })).toBe(true);
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(event.eventId) as { c: number }).c).toBe(0);
    expect(exclusionFlag(kernel.eventStore.getEvent(event.eventId)?.payload)).toBe(true);
  } finally {
    kernel.close();
  }
});
