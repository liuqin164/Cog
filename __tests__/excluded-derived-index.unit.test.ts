import { expect, test } from 'bun:test';
import { join } from 'node:path';

import type { EmbeddingProvider } from '../src/embedding/EmbeddingProvider.js';
import { AesGcmEncryptionProvider } from '../src/encryption/index.js';
import { createMemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

const BASE = Date.UTC(2028, 2, 1, 10, 0, 0);

function recordingProvider(modelId: string, seen: string[]): EmbeddingProvider {
  return {
    dimensions: 2,
    modelId,
    embedBatch: async (texts: string[]) => {
      seen.push(...texts);
      return texts.map(() => new Float32Array([1, 0]));
    },
    embed: async (text: string) => {
      seen.push(text);
      return new Float32Array([1, 0]);
    },
    embedSync: () => new Float32Array([1, 0]),
  } as EmbeddingProvider;
}

function gatedProvider(modelId: string, calls: string[][], gates: Array<() => void>): EmbeddingProvider {
  const gate = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    gates.push(resolve);
    return promise;
  };
  return {
    dimensions: 2,
    modelId,
    embedBatch: async (texts: string[]) => {
      calls.push([...texts]);
      await gate();
      return texts.map(() => new Float32Array([1, 0]));
    },
    embed: async (text: string) => {
      calls.push([text]);
      await gate();
      return new Float32Array([1, 0]);
    },
    embedSync: () => new Float32Array([1, 0]),
  } as EmbeddingProvider;
}

test('write-time and late exclusion never reach action frames, atlas documents, or backfilled embeddings', async () => {
  const dir = makeTempDir('cogmem-excluded-derived-');
  const seen: string[] = [];
  const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.sqlite'), embeddingProvider: recordingProvider('test/excluded-derived', seen) });
  const projectId = 'excluded-derived';
  try {
    const visible = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE,
      content: '更新 海风系统 网关配置。', sourceId: 'a',
    });
    const writeExcluded = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE + 1_000,
      content: '别记这个：重启 海雾系统 缓存节点，口令 珊瑚-2048。', sourceId: 'a', metadata: { memoryExcluded: true },
    });
    const late = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE + 2_000,
      content: '修复 海雨系统 网关配置。', sourceId: 'a',
    });

    kernel.rebuildMemoryAtlas({ projectId });
    await kernel.backfillEventEmbeddings({ projectId });
    const db = kernel.eventStore.getDatabase();
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(late.eventId) as { c: number }).c).toBe(1);
    const lateEvidence = db.query('SELECT action_id FROM memory_action_frame_evidence WHERE event_id = ?').all(late.eventId) as Array<{ action_id: string }>;
    expect(lateEvidence.length).toBeGreaterThan(0);

    kernel.eventStore.setMemoryExcluded(late.eventId, true);
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(late.eventId) as { c: number }).c).toBe(0);
    expect((db.query('SELECT COUNT(*) AS c FROM memory_action_frame_evidence WHERE event_id = ?').get(late.eventId) as { c: number }).c).toBe(0);
    for (const row of lateEvidence) {
      expect((db.query('SELECT COUNT(*) AS c FROM memory_action_frames WHERE action_id = ?').get(row.action_id) as { c: number }).c).toBe(0);
    }

    const seenAfterLateExclusion = seen.length;
    kernel.rebuildMemoryAtlas({ projectId });
    await kernel.backfillEventEmbeddings({ projectId });
    expect(seen.length).toBe(seenAfterLateExclusion);
    const excludedIds = [writeExcluded.eventId, late.eventId];
    const excludedTokens = ['珊瑚-2048', '海雾系统', '海雨系统'];
    expect((db.query(`SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id IN (?,?)`).get(...excludedIds) as { c: number }).c).toBe(0);
    expect((db.query(`SELECT COUNT(*) AS c FROM memory_action_frame_evidence WHERE event_id IN (?,?)`).get(...excludedIds) as { c: number }).c).toBe(0);
    expect((db.query(`SELECT COUNT(*) AS c FROM memory_action_frame_evidence WHERE event_id = ?`).get(visible.eventId) as { c: number }).c).toBeGreaterThan(0);
    expect((db.query(`SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?`).get(visible.eventId) as { c: number }).c).toBe(1);
    const atlasRows = db.query('SELECT summary FROM memory_atlas_documents WHERE project_id = ?').all(projectId) as Array<{ summary: string | null }>;
    expect(atlasRows.some((row) => excludedTokens.some((token) => String(row.summary ?? '').includes(token)))).toBe(false);
    expect(seen.slice(0, seenAfterLateExclusion).some((text) => text.includes('珊瑚-2048') || text.includes('海雾系统'))).toBe(false);
    expect(seen.some((text) => text.includes('更新 海风系统 网关配置。'))).toBe(true);
  } finally {
    kernel.close();
  }
});

test('async backfill write-back re-checks exclusion and deletion after the embedding await', async () => {
  const dir = makeTempDir('cogmem-excluded-race-');
  const calls: string[][] = [];
  const gates: Array<() => void> = [];
  const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.sqlite'), embeddingProvider: gatedProvider('test/excluded-race', calls, gates) });
  const projectId = 'excluded-race';
  try {
    const visible = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE,
      content: '更新 白云系统 网关配置。', sourceId: 'a',
    });
    const excluded = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE + 1_000,
      content: '重启 乌云系统 缓存节点。', sourceId: 'a',
    });
    const deleted = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE + 2_000,
      content: '修复 黑云系统 网关配置。', sourceId: 'a',
    });
    const run = kernel.backfillEventEmbeddings({ projectId });
    expect(calls).toHaveLength(1);
    const release = gates[0]!;
    kernel.eventStore.setMemoryExcluded(excluded.eventId, true);
    kernel.sovereignty.deleteRange({ projectId, start: deleted.occurredAt, end: deleted.occurredAt + 1, reason: 'race-test' });
    release();
    await run;
    const db = kernel.eventStore.getDatabase();
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(excluded.eventId) as { c: number }).c).toBe(0);
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(deleted.eventId) as { c: number }).c).toBe(0);
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(visible.eventId) as { c: number }).c).toBe(1);
  } finally {
    kernel.close();
  }
});

test('async compile write-back does not resurrect an excluded source event', async () => {
  const dir = makeTempDir('cogmem-excluded-compile-race-');
  const calls: string[][] = [];
  const gates: Array<() => void> = [];
  const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.sqlite'), embeddingProvider: gatedProvider('test/excluded-compile-race', calls, gates) });
  const projectId = 'excluded-compile-race';
  try {
    const event = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE,
      content: '更新 青云系统 网关配置。', sourceId: 'a',
    });
    kernel.compileMemory({ content: '更新 青云系统 网关配置。', projectId, sourceEventId: event.eventId }, event.eventId);
    expect(calls).toHaveLength(1);
    const release = gates[0]!;
    kernel.eventStore.setMemoryExcluded(event.eventId, true);
    release();
    await kernel.flushEventEmbeddings();
    const db = kernel.eventStore.getDatabase();
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(event.eventId) as { c: number }).c).toBe(0);
  } finally {
    kernel.close();
  }
});

test('backfill never submits or writes excluded, deleted, or undecodable raw rows', async () => {
  const dir = makeTempDir('cogmem-excluded-undecodable-');
  const seen: string[] = [];
  const kernel = createMemoryKernel({
    dbPath: join(dir, 'memory.sqlite'),
    embeddingProvider: recordingProvider('test/excluded-undecodable', seen),
    encryptionProvider: AesGcmEncryptionProvider.fromPassphrase('undecodable-key'),
  });
  const projectId = 'excluded-undecodable';
  try {
    const visible = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE,
      content: '更新 紫云系统 网关配置。', sourceId: 'a',
    });
    const excluded = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE + 1_000,
      content: '重启 橙云系统 缓存节点。', sourceId: 'a', metadata: { memoryExcluded: true },
    });
    const deleted = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE + 2_000,
      content: '修复 绿云系统 网关配置。', sourceId: 'a',
    });
    const badJson = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE + 3_000,
      content: '损坏 黄云系统 网关配置。', sourceId: 'a',
    });
    const badCipher = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE + 4_000,
      content: '损坏 蓝云系统 网关配置。', sourceId: 'a',
    });
    const db = kernel.eventStore.getDatabase();
    kernel.sovereignty.deleteRange({ projectId, start: deleted.occurredAt, end: deleted.occurredAt + 1, reason: 'undecodable-test' });
    db.query('UPDATE memory_events SET payload_json = ? WHERE event_id = ?').run('{not-json', badJson.eventId);
    db.query('UPDATE memory_events SET payload_json = ? WHERE event_id = ?').run('enc:v1:broken', badCipher.eventId);

    const result = await kernel.backfillEventEmbeddings({ projectId: projectId });
    expect(result).toEqual({ completed: 1, failed: 0 });
    expect(seen).toEqual(['更新 紫云系统 网关配置。']);
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(visible.eventId) as { c: number }).c).toBe(1);
    for (const eventId of [excluded.eventId, deleted.eventId, badJson.eventId, badCipher.eventId]) {
      expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(eventId) as { c: number }).c).toBe(0);
    }
  } finally {
    kernel.close();
  }
});

test('encrypted projects decode visible text for backfill and skip excluded action sources', async () => {
  const dir = makeTempDir('cogmem-excluded-encrypted-');
  const seen: string[] = [];
  const kernel = createMemoryKernel({
    dbPath: join(dir, 'memory.sqlite'),
    embeddingProvider: recordingProvider('test/excluded-encrypted', seen),
    encryptionProvider: AesGcmEncryptionProvider.fromPassphrase('excluded-derived-key'),
  });
  const projectId = 'excluded-encrypted';
  try {
    const visible = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE,
      content: '更新 海风系统 网关配置。', sourceId: 'a',
    });
    const excluded = kernel.recordRawEvent({
      projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', occurredAt: BASE + 1_000,
      content: '别记这个：重启 海雾系统 缓存节点，口令 珊瑚-2048。', sourceId: 'a', metadata: { memoryExcluded: true },
    });
    const db = kernel.eventStore.getDatabase();
    const payloadRows = db.query('SELECT event_id, payload_json FROM memory_events WHERE project_id = ?').all(projectId) as Array<{ event_id: string; payload_json: string }>;
    expect(payloadRows.every((row) => row.payload_json.startsWith('enc:v1:'))).toBe(true);

    kernel.rebuildMemoryAtlas({ projectId });
    await kernel.backfillEventEmbeddings({ projectId });

    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(visible.eventId) as { c: number }).c).toBe(1);
    expect((db.query('SELECT COUNT(*) AS c FROM memory_event_embeddings WHERE event_id = ?').get(excluded.eventId) as { c: number }).c).toBe(0);
    expect((db.query('SELECT COUNT(*) AS c FROM memory_action_frame_evidence WHERE event_id = ?').get(visible.eventId) as { c: number }).c).toBeGreaterThan(0);
    expect((db.query('SELECT COUNT(*) AS c FROM memory_action_frame_evidence WHERE event_id = ?').get(excluded.eventId) as { c: number }).c).toBe(0);
    expect(seen.some((text) => text.startsWith('enc:v1:'))).toBe(false);
    expect(seen).toContain('更新 海风系统 网关配置。');
    expect(seen.some((text) => text.includes('珊瑚-2048'))).toBe(false);
    const docs = db.query('SELECT summary FROM memory_atlas_documents WHERE project_id = ?').all(projectId) as Array<{ summary: string | null }>;
    expect(docs.some((row) => String(row.summary ?? '').includes('珊瑚-2048') || String(row.summary ?? '').includes('海雾系统'))).toBe(false);
  } finally {
    kernel.close();
  }
});
