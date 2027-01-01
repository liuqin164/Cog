import { expect, test } from 'bun:test';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { EventStore } from '../src/store/EventStore.js';
import { makeTempDir } from './helpers/tmp.js';

function patchAtlasFixture(text = '今天天气不错。', label = '海象协议上线窗口', summary = '海象协议在十一月二十日上线') {
  const dir = makeTempDir('cogmem-atlas-heat-');
  const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.db'), vectorBackend: 'sqlite-vec' });
  const event = kernel.appendEpisodeMessage({
    projectId: 'p', sessionId: 's1', sourceAgent: 'a', role: 'user', text, timestamp: Date.now() - 7_200_000,
  });
  kernel.memoryAtlasStore.upsertDocument({
    id: 'episode:atlas-only', projectId: 'p', nodeType: 'episode', sourceId: 'atlas-only',
    label, summary, confidence: 0.9, supportCount: 1, status: 'active', evidenceEventIds: [event.eventId],
  });
  kernel.memoryAtlasStore.markProjectionClean('p');
  return { kernel, memory: new KernelAgentMemoryBackend(kernel) };
}

function heatRows(kernel: MemoryKernel) {
  const activation = kernel.memoryAtlasStore.db.prepare('SELECT node_id, activation, usage_count FROM memory_atlas_activation WHERE project_id=? ORDER BY node_id').all('p');
  const access = kernel.memoryAtlasStore.db.prepare('SELECT node_id, access_kind FROM memory_atlas_access WHERE project_id=? ORDER BY node_id').all('p');
  return { activation, access };
}

test('deferAtlasHeat skips only automatic Atlas heating while keeping recall trace; explicit recall still heats', () => {
  const deferred = patchAtlasFixture();
  try {
    const recall = deferred.memory.recall({
      query: '海象协议上线窗口', projectId: 'p', agentId: 'a', limit: 4, now: Date.now(),
      deferAtlasHeat: true, recordBackReferenceAnchor: true,
    });
    expect(recall.items.find((item) => item.canonicalId === 'episode:atlas-only')).toBeDefined();
    expect(heatRows(deferred.kernel)).toEqual({ activation: [], access: [] });
    expect(deferred.memory.recentRecallDecision({ projectId: 'p', agentId: 'a' }).state).toBe('found');
  } finally {
    deferred.kernel.close();
  }
  const explicit = patchAtlasFixture();
  try {
    const recall = explicit.memory.recall({ query: '海象协议上线窗口', projectId: 'p', agentId: 'a', limit: 4, now: Date.now() });
    expect(recall.items.find((item) => item.canonicalId === 'episode:atlas-only')).toBeDefined();
    const rows = heatRows(explicit.kernel);
    expect(rows.activation).toEqual([{ node_id: 'episode:atlas-only', activation: 1, usage_count: 1 }]);
    expect(rows.access).toEqual([{ node_id: 'episode:atlas-only', access_kind: 'recall_hit' }]);
  } finally {
    explicit.kernel.close();
  }
});

test('deferAtlasHeat keeps readOnly semantics and privacy withholding without heating', () => {
  const dir = makeTempDir('cogmem-atlas-heat-privacy-');
  const dbPath = join(dir, 'memory.db');
  const kernel = createMemoryKernel({ dbPath, vectorBackend: 'sqlite-vec' });
  const store = new EventStore(dbPath);
  store.append({
    streamType: 'thread', streamId: 't', eventType: 'RAW_EVENT_RECORDED', projectId: 'p', threadId: 't',
    sessionId: 's', threadSeq: 1, eventOrdinal: 1, role: 'user', sourceId: 'a', occurredAt: 1_700_000_000_000,
    payload: { text: '海象协议窗口令牌要轮换', metadata: { secretFindings: { total: 1, byKind: { github_token: 1 } } } },
  });
  const clean = store.append({
    streamType: 'thread', streamId: 't', eventType: 'RAW_EVENT_RECORDED', projectId: 'p', threadId: 't',
    sessionId: 's', threadSeq: 2, eventOrdinal: 2, role: 'user', sourceId: 'a', occurredAt: 1_700_000_000_001,
    payload: { text: '海象协议上线窗口是十一月二十日' },
  });
  kernel.memoryAtlasStore.upsertDocument({
    id: 'event:secret-atlas', projectId: 'p', nodeType: 'event', sourceId: 'secret-atlas',
    label: '海象协议窗口', summary: '海象协议窗口令牌轮换', confidence: 0.9, supportCount: 1, status: 'active',
    evidenceEventIds: [clean.eventId],
  });
  kernel.memoryAtlasStore.markProjectionClean('p');
  const memory = new KernelAgentMemoryBackend(kernel, {
    binding: kernel.occasionScope.register({ channelId: 'atlas-heat-privacy', occasion: 'private' }),
  });
  try {
    const recall = memory.recall({ query: '海象协议窗口', projectId: 'p', agentId: 'a', limit: 4, now: Date.now(), deferAtlasHeat: true });
    expect(recall.items.some((item) => item.text.includes('令牌要轮换'))).toBe(false);
    expect(recall.items.some((item) => item.canonicalId === 'event:secret-atlas')).toBe(true);
    expect(heatRows(kernel).activation).toEqual([]);
    const readOnly = memory.recall({ query: '海象协议窗口', projectId: 'p', agentId: 'a', limit: 4, now: Date.now(), readOnly: true, deferAtlasHeat: true });
    expect(readOnly.items.some((item) => item.canonicalId === 'event:secret-atlas')).toBe(true);
    expect(heatRows(kernel).access).toEqual([]);
    expect(memory.recentRecallDecision({ projectId: 'p', agentId: 'a' }).state).toBe('found');
  } finally {
    kernel.close();
  }
});
