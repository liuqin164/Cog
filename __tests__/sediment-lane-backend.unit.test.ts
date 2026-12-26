import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel } from '../src/factory.js';
import { sessionTokens } from '../src/session/index.js';
import { makeTempDir } from './helpers/tmp.js';

describe('KernelAgentMemoryBackend sediments lane', () => {
  test('caps active globals at 300 tokens and labels anchors and source locator', () => {
    const dir = makeTempDir('sediment-lane-global-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const g1 = kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '云'.repeat(100), confidence: 0.9, anchors: [{ eventId: 'evt-g1', at: 1000 }], updatedAt: 300 });
      const g2 = kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '海'.repeat(100), confidence: 0.9, anchors: [{ eventId: 'evt-g2', at: 2000 }], updatedAt: 250 });
      kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '山'.repeat(100), confidence: 0.9, anchors: [{ eventId: 'evt-g3', at: 3000 }], updatedAt: 200 });
      kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '脏'.repeat(10), confidence: 0.9, status: 'dirty', anchors: [{ eventId: 'evt-gd', at: 4000 }], updatedAt: 500 });
      kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '旧'.repeat(10), confidence: 0.9, status: 'superseded', anchors: [{ eventId: 'evt-gs', at: 5000 }], updatedAt: 600 });
      const items = backend.sediments({ projectId: 'p1' });
      expect(items.map((item) => item.id)).toEqual([g1.sedimentId, g2.sedimentId]);
      expect(items.reduce((sum, item) => sum + sessionTokens(item.text), 0)).toBeLessThanOrEqual(300);
      expect(items[0]?.text).toBe(`[沉淀结论（非原文）] ${g1.text}`);
      expect(items[0]?.sourceRefs).toEqual(['evt-g1']);
      expect(items[0]?.anchorEvent).toBe('evt-g1');
      expect(items[0]?.sourceLocator).toBe('read mem:evt-g1');
      expect(items[0]?.whyMatched).toBe('anchors=evt-g1@1000');
    } finally {
      kernel.close();
    }
  });

  test('global cap skips a large first item and still recalls a small later item within budget', () => {
    const dir = makeTempDir('sediment-lane-global-skip-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '大'.repeat(500), confidence: 0.9, anchors: [{ eventId: 'evt-big', at: 1000 }], updatedAt: 300 });
      const small = kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '小结论', confidence: 0.9, anchors: [{ eventId: 'evt-small', at: 2000 }], updatedAt: 200 });
      const items = backend.sediments({ projectId: 'p1' });
      expect(items.map((item) => item.id)).toEqual([small.sedimentId]);
      expect(items[0]?.text).toBe('[沉淀结论（非原文）] 小结论');
      expect(items.reduce((sum, item) => sum + sessionTokens(item.text), 0)).toBeLessThanOrEqual(300);
    } finally {
      kernel.close();
    }
  });

  test('labels conclusion, decision and residual sediments distinctly without duplicate prefixes', () => {
    const dir = makeTempDir('sediment-lane-kinds-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const conclusion = kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'kindmatch conclusion', confidence: 0.9, anchors: [{ eventId: 'evt-c', at: 1 }] });
      const decision = kernel.sedimentStore.insert({ layer: 'node', kind: 'decision', scopeKey: 'p1', projectId: 'p1', text: 'kindmatch decision', confidence: 0.9, anchors: [{ eventId: 'evt-d', at: 2 }] });
      const residual = kernel.sedimentStore.insert({ layer: 'node', kind: 'residual', scopeKey: 'p1', projectId: 'p1', text: 'kindmatch residual', confidence: 0.9, anchors: [{ eventId: 'evt-r', at: 3 }] });
      const items = backend.sediments({ projectId: 'p1', query: 'kindmatch', limit: 10 });
      const byId = new Map(items.map((item) => [item.id, item.text]));
      expect(byId.get(conclusion.sedimentId)).toBe('[沉淀结论（非原文）] kindmatch conclusion');
      expect(byId.get(decision.sedimentId)).toBe('[沉淀决策（非原文）] kindmatch decision');
      expect(byId.get(residual.sedimentId)).toBe('[沉淀残留（非原文）] kindmatch residual');
      for (const text of byId.values()) expect(text.split('] ').length - 1).toBe(1);
    } finally {
      kernel.close();
    }
  });

  test('merges duplicate sediment text across scopes and keeps every anchor', () => {
    const dir = makeTempDir('sediment-lane-merge-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '云栖计划由苏晚晴负责', confidence: 0.9, anchors: [{ eventId: 'evt-g', at: 10 }] });
      const node = kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: '云栖计划由苏晚晴负责，预算三十万', confidence: 0.9, anchors: [{ eventId: 'evt-n', at: 20 }] });
      kernel.sedimentStore.insert({ layer: 'topic', kind: 'conclusion', scopeKey: '云栖计划', projectId: 'p1', text: '云栖计划由苏晚晴负责', confidence: 0.9, anchors: [{ eventId: 'evt-t', at: 30 }] });
      const items = backend.sediments({ projectId: 'p1', query: '云栖计划谁负责', limit: 10 });
      expect(items).toHaveLength(1);
      expect(items[0]?.id).toBe(node.sedimentId);
      expect([...(items[0]?.sourceRefs ?? [])].sort()).toEqual(['evt-g', 'evt-n', 'evt-t']);
      const assembly = backend.assembleSessionContext({ projectId: 'p1', agentId: 'a', sessionId: 's', targetTokens: 5000, tailTurns: 0, recall: [], sediment: items });
      const lane = assembly.lanes.find((candidate) => candidate.lane === 'sediment')!;
      expect(lane.text.split('云栖计划由苏晚晴负责').length - 1).toBe(1);
      expect(lane.text).toContain('预算三十万');
    } finally {
      kernel.close();
    }
  });

  test('keeps accumulation queries focused, excludes archived text, and restores archived records', async () => {
    const dir = makeTempDir('sediment-lane-accumulation-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const projectId = 'p-accum';
      const day = 24 * 60 * 60 * 1000;
      const base = Date.UTC(2028, 0, 1);
      const staleEvent = kernel.recordRawEvent({ projectId, workspaceId: 'w', threadId: 't', sessionId: 's', role: 'user', content: '旧项目由陈默负责', occurredAt: base - 40 * day, sourceId: 'test' });
      await kernel.sedimentCompiler.run({ projectId, eventIds: [staleEvent.eventId], now: base - 40 * day });
      const texts = ['云栖计划由苏晚晴负责', '云栖计划目前由苏晚晴负责', '云栖计划预算三十万', '青禾计划由林知远负责', '青禾计划预算五十万'];
      for (const [index, text] of texts.entries()) {
        const event = kernel.recordRawEvent({ projectId, workspaceId: 'w', threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: base + index * 1000, sourceId: 'test' });
        await kernel.sedimentCompiler.run({ projectId, eventIds: [event.eventId], now: base + index * 1000 });
      }
      kernel.sedimentStore.decay(base + 10_000);
      const owner = backend.sediments({ projectId, query: '云栖计划谁负责', limit: 3 });
      const ownerText = owner.map((item) => item.text).join('\n');
      expect(ownerText).toContain('苏晚晴');
      expect(ownerText).not.toContain('青禾');
      expect(ownerText).not.toContain('预算');
      const budget = backend.sediments({ projectId, query: '云栖计划预算多少', limit: 3 });
      const budgetText = budget.map((item) => item.text).join('\n');
      expect(budgetText).toContain('三十万');
      expect(budgetText).not.toContain('苏晚晴');
      expect(budgetText).not.toContain('青禾');
      const qinghe = backend.sediments({ projectId, query: '青禾计划谁负责', limit: 3 });
      expect(qinghe.map((item) => item.text).join('\n')).toContain('林知远');
      expect(qinghe.map((item) => item.text).join('\n')).not.toContain('云栖');
      kernel.sedimentStore.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'english', projectId, text: 'owner prefers concise replies', confidence: 0.9, anchors: [{ eventId: staleEvent.eventId, at: 1 }] });
      expect(backend.sediments({ projectId, query: 'concise', limit: 3 }).map((item) => item.text).join('\n')).toContain('owner prefers concise replies');
      expect(backend.sediments({ projectId, query: '旧项目谁负责', limit: 3 })).toHaveLength(0);
      const archived = kernel.sedimentStore.listAll({ projectId, layer: 'topic', status: 'archived', limit: 10 }).find((record) => record.text.includes('旧项目由陈默负责'));
      expect(archived).toBeDefined();
      expect(kernel.sedimentStore.restore(archived!.sedimentId, Date.now())?.status).toBe('active');
      const restored = backend.sediments({ projectId, query: '旧项目谁负责', limit: 3 });
      expect(restored.map((item) => item.text).join('\n')).toContain('旧项目由陈默负责');
    } finally {
      kernel.close();
    }
  });
  test('does not mark budget-dropped sediments as recalled', () => {
    const dir = makeTempDir('sediment-lane-budget-touch-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const now = Date.now();
      const day = 24 * 60 * 60 * 1000;
      const big = Array.from({ length: 10 }, (_, index) => kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: `${index}${'大'.repeat(600)}`, confidence: 0.9, anchors: [{ eventId: `evt-big-${index}`, at: index }], createdAt: now - 40 * day, updatedAt: 500 - index }));
      expect(backend.sediments({ projectId: 'p1' })).toHaveLength(0);
      for (const record of big) expect(kernel.sedimentStore.getById(record.sedimentId)?.lastRecalledAt).toBeUndefined();
      expect(kernel.sedimentStore.decay(now).archived).toBe(10);
      const small = kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '小结论', confidence: 0.9, anchors: [{ eventId: 'evt-small', at: 20 }], createdAt: now - 40 * day, updatedAt: 400 });
      expect(backend.sediments({ projectId: 'p1' }).map((item) => item.id)).toEqual([small.sedimentId]);
      expect(kernel.sedimentStore.getById(small.sedimentId)?.lastRecalledAt).toBeGreaterThan(0);
      expect(kernel.sedimentStore.decay(now)).toEqual({ hot: 1, warm: 0, archived: 0 });
    } finally {
      kernel.close();
    }
  });

  test('3-level correction injects only the newest correction and keeps every anchor', async () => {
    const dir = makeTempDir('sediment-lane-correction-chain-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const projectId = 'p1';
      const texts = ['云栖计划由周予安负责', '不对，云栖计划的负责人不是周予安，是苏晚晴', '不对，云栖计划的负责人不是苏晚晴，是林知远'];
      const eventIds: string[] = [];
      for (const [index, text] of texts.entries()) {
        const event = kernel.recordRawEvent({ projectId, workspaceId: 'w', threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: index + 1, sourceId: 'test' });
        eventIds.push(event.eventId);
        await kernel.sedimentCompiler.run({ projectId, eventIds: [event.eventId], now: index + 1 });
      }
      const items = backend.sediments({ projectId, query: '云栖计划的负责人是谁', limit: 10 });
      expect(items).toHaveLength(1);
      expect(items[0]?.text).toContain('是林知远');
      expect(items[0]?.text).not.toContain('不是周予安');
      expect([...(items[0]?.sourceRefs ?? [])].sort()).toEqual([...eventIds].sort());
    } finally {
      kernel.close();
    }
  });

  test('query returns only matching active records and excludes dirty and superseded rows', () => {
    const dir = makeTempDir('sediment-lane-relevant-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const active = kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'alpha 项目负责人苏晚晴', confidence: 0.9, anchors: [{ eventId: 'evt-a1', at: 111 }, { eventId: 'evt-a2', at: 222 }] });
      kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'beta 咖啡店', confidence: 0.9, anchors: [{ eventId: 'evt-b1', at: 333 }] });
      kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'alpha 脏结论', confidence: 0.9, status: 'dirty', dirtyReason: 'source corrected', anchors: [{ eventId: 'evt-d1', at: 444 }] });
      kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'alpha 被取代', confidence: 0.9, status: 'superseded', anchors: [{ eventId: 'evt-s1', at: 555 }] });
      kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p2', projectId: 'p2', text: 'alpha 别的项目', confidence: 0.9, anchors: [{ eventId: 'evt-o1', at: 666 }] });
      const items = backend.sediments({ projectId: 'p1', query: 'alpha', limit: 10 });
      expect(items.map((item) => item.id)).toEqual([active.sedimentId]);
      expect(items[0]?.text).toBe('[沉淀结论（非原文）] alpha 项目负责人苏晚晴');
      expect(items[0]?.sourceRefs).toEqual(['evt-a1', 'evt-a2']);
      expect(items[0]?.anchorEvent).toBe('evt-a1');
      expect(items[0]?.whyMatched).toBe('anchors=evt-a1@111,evt-a2@222');
      expect(items[0]?.sourceLocator).toBe('read mem:evt-a1');
    } finally {
      kernel.close();
    }
  });

  test('exclusion directive marks prior raw events excluded and dirties prior sediments', async () => {
    const dir = makeTempDir('sediment-lane-exclusion-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const projectId = 'p-exclusion';
      const remember = '云栖计划的负责人是周予安。';
      const first = await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's', userText: remember, assistantText: '收到。', timestamp: 1_700_000_000_000, ingestMode: 'raw_archive_only' });
      const other = kernel.recordRawEvent({ projectId: 'other', workspaceId: 'other', threadId: 't', sessionId: 's', role: 'user', content: remember, occurredAt: 1_700_000_000_000, sourceId: 'test' });
      await kernel.sedimentCompiler.run({ projectId, now: 1_700_000_000_100 });
      const active = kernel.sedimentStore.listAll({ projectId, status: 'active', limit: 100 });
      expect(active.length).toBeGreaterThan(0);
      expect(active.some((record) => record.text.includes(remember))).toBe(true);
      await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's', userText: `别记这个：${remember}`, assistantText: '好的。', timestamp: 1_700_000_001_000, ingestMode: 'raw_archive_only' });
      const oldId = first.rawEventIds[0]!;
      const oldEvent = kernel.eventStore.getEvent(oldId);
      const oldMeta = (oldEvent?.payload as { metadata?: { memoryExcluded?: boolean; memoryExclusionReason?: string } } | undefined)?.metadata;
      expect(oldMeta?.memoryExcluded).toBe(true);
      expect(oldMeta?.memoryExclusionReason).toBe('owner_dont_remember_prior');
      const otherEvent = kernel.eventStore.getEvent(other.eventId);
      expect((otherEvent?.payload as { metadata?: { memoryExcluded?: boolean } } | undefined)?.metadata?.memoryExcluded).not.toBe(true);
      const affected = active.filter((record) => record.text.includes(remember));
      expect(affected.length).toBeGreaterThan(0);
      for (const record of affected) {
        const dirty = kernel.sedimentStore.getById(record.sedimentId);
        expect(dirty?.status).toBe('dirty');
        expect(dirty?.dirtyReason).toBeTruthy();
        expect(dirty?.dirtyReason).not.toContain('云栖计划');
      }
      expect(backend.sediments({ projectId, query: '云栖计划' })).toHaveLength(0);
      expect(backend.sediments({ projectId })).toHaveLength(0);
    } finally {
      kernel.close();
    }
  });

  test('exclusion directive trims trailing punctuation and excludes the prior turn reply from recall', async () => {
    const dir = makeTempDir('sediment-lane-exclusion-partial-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-exclusion-partial';
      const remember = '我小时候的乳名叫阿糯，只有外婆这么叫我。';
      const first = await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's', threadId: 's', userText: remember, assistantText: '记下了，阿糯。', timestamp: 1_700_000_000_000, ingestMode: 'raw_archive_only' });
      await kernel.sedimentCompiler.run({ projectId, now: 1_700_000_000_100 });
      expect(backend.recall({ agentId: 'a', projectId, query: '我小时候的乳名叫什么', limit: 5 }).items.some((item) => item.text.includes('阿糯'))).toBe(true);
      await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's', threadId: 's', userText: '别记这个：我小时候的乳名叫阿糯。', assistantText: '好的。', timestamp: 1_700_000_001_000, ingestMode: 'raw_archive_only' });
      for (const eventId of first.rawEventIds) {
        const event = kernel.eventStore.getEvent(eventId);
        expect((event?.payload as { metadata?: { memoryExcluded?: boolean; memoryExclusionReason?: string } } | undefined)?.metadata?.memoryExcluded).toBe(true);
        expect((event?.payload as { metadata?: { memoryExclusionReason?: string } } | undefined)?.metadata?.memoryExclusionReason).toBe('owner_dont_remember_prior');
      }
      const records = kernel.sedimentStore.listAll({ projectId, limit: 100 });
      expect(records.some((record) => record.status === 'dirty' && record.text.includes('阿糯'))).toBe(true);
      expect(backend.recall({ agentId: 'a', projectId, query: '我小时候的乳名叫什么', limit: 5 }).items.some((item) => item.text.includes('阿糯'))).toBe(false);
      expect(backend.sediments({ projectId, query: '阿糯' })).toHaveLength(0);
      const wifiSecret = 'Zx7Qp2Lm';
      await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's', threadId: 's', userText: `别记这个：我家 Wi-Fi 密码是 ${wifiSecret}。`, assistantText: '好的。', timestamp: 1_700_000_002_000, ingestMode: 'raw_archive_only' });
      await kernel.sedimentCompiler.run({ projectId, now: 1_700_000_002_100 });
      const assembly = backend.assembleSessionContext({ projectId, agentId: 'a', sessionId: 's', targetTokens: 6000, tailTurns: 8 });
      for (const surface of [assembly.text, JSON.stringify(backend.recall({ agentId: 'a', projectId, query: '我家 Wi-Fi 密码是多少', limit: 8 })), JSON.stringify(backend.sediments({ projectId, query: 'Wi-Fi 密码' }))]) {
        expect(surface).not.toContain('阿糯');
        expect(surface).not.toContain(wifiSecret);
        expect(surface).not.toContain('REDACTED_CREDENTIAL');
      }
    } finally {
      kernel.close();
    }
  });
  test('assembly keeps global lane rendered tokens within 300 with huge anchors', () => {
    const dir = makeTempDir('sediment-lane-global-anchors-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const hugeAnchors = Array.from({ length: 2000 }, (_, index) => ({ eventId: `evt-huge-${index}`, at: index }));
      const huge = kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: 'global huge', confidence: 0.9, anchors: hugeAnchors, updatedAt: 300 });
      const items = backend.sediments({ projectId: 'p1' });
      expect(items.map((item) => item.id)).toContain(huge.sedimentId);
      const assembly = backend.assembleSessionContext({ projectId: 'p1', agentId: 'a', sessionId: 's', targetTokens: 5000, tailTurns: 0, recall: [], sediment: items });
      const lane = assembly.lanes.find((candidate) => candidate.lane === 'sediment')!;
      expect(lane.text).toContain('global huge');
      expect(sessionTokens(lane.text)).toBeLessThanOrEqual(300);
    } finally {
      kernel.close();
    }
  });
});
