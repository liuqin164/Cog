import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

describe('deterministic value corrections in raw recall', () => {
  test('explicit numeric correction supersedes the old value and surfaces the correction', async () => {
    const dir = makeTempDir('recall-value-correction-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-value-correction';
      const base = 1_700_000_000_000;
      await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's', threadId: 's', userText: '这个月我们店卖出43本旧书。', assistantText: '这个月卖出了四十三本。', timestamp: base, ingestMode: 'raw_archive_only' });
      await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's', threadId: 's', userText: '不对，我刚才记错了，不是43本，是38本。', assistantText: '好，按三十八本记。', timestamp: base + 120_000, ingestMode: 'raw_archive_only' });
      const recall = backend.recall({ agentId: 'a', projectId, query: '六月我们店卖出多少本旧书？', limit: 5, now: base + 14 * 86_400_000 });
      expect(recall.items[0]?.text).toContain('不是43本，是38本');
      expect(recall.items.some((item) => item.text.includes('卖出43本旧书'))).toBe(false);
      expect(recall.items.some((item) => item.text.includes('卖出了四十三本'))).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('implicit correction with the same unit finds the prior turn', async () => {
    const dir = makeTempDir('recall-value-correction-implicit-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-value-correction-implicit';
      const base = 1_700_000_000_000;
      await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's', threadId: 's', userText: '七月读书会报名了18个人。', assistantText: '十八个人。', timestamp: base, ingestMode: 'raw_archive_only' });
      await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's', threadId: 's', userText: '不对，我说错了，是16个人。', assistantText: '好，十六个人。', timestamp: base + 3_600_000, ingestMode: 'raw_archive_only' });
      const recall = backend.recall({ agentId: 'a', projectId, query: '七月读书会报名多少人？', limit: 5, now: base + 86_400_000 });
      expect(recall.items[0]?.text).toContain('是16个人');
      expect(recall.items.some((item) => item.text.includes('报名了18个人'))).toBe(false);
    } finally {
      kernel.close();
    }
  });
});

describe('same-scope explicit value corrections', () => {
  const DAY = 86_400_000;
  const BASE = 1_700_000_000_000;
  const OWNER_QUERIES = ['云栖计划现在谁负责？', '云计划谁在负责？'];

  async function remember(backend: KernelAgentMemoryBackend, projectId: string, text: string, timestamp: number, sessionId = 's') {
    return backend.rememberTurnWithResult({
      agentId: 'a',
      projectId,
      sessionId,
      threadId: sessionId,
      userText: text,
      assistantText: '嗯。',
      timestamp,
      ingestMode: 'raw_archive_only',
    });
  }

  async function seedOwnerHistory(backend: KernelAgentMemoryBackend, projectId: string) {
    await remember(backend, projectId, '我们做的项目叫云栖计划，别名云计划。', BASE);
    await remember(backend, projectId, '云栖计划目前由周予安负责推进。', BASE + DAY);
    await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', BASE + 2 * DAY);
    await remember(backend, projectId, '苏晚晴负责云栖计划的整体排期。', BASE + 3 * DAY);
  }

  function recall(backend: KernelAgentMemoryBackend, projectId: string, query: string, now = BASE + 10 * DAY, extra: Record<string, unknown> = {}) {
    return backend.recall({ agentId: 'a', projectId, query, limit: 8, now, ...extra });
  }

  function sedimentLane(backend: KernelAgentMemoryBackend, projectId: string, query: string): string {
    const items = backend.sediments({ projectId, query, limit: 8 });
    return backend.assembleSessionContext({
      projectId,
      agentId: 'a',
      sessionId: 'sediment-arm',
      targetTokens: 5000,
      tailTurns: 0,
      recall: [],
      sediment: items,
    }).lanes.find((lane) => lane.lane === 'sediment')?.text ?? '';
  }

  test('q09/q10 current-owner questions drop the stale sentence on raw-only and rules-sediment arms', async () => {
    const dir = makeTempDir('recall-value-correction-scope-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-owner-scope';
      await seedOwnerHistory(backend, projectId);
      for (const query of OWNER_QUERIES) {
        const context = recall(backend, projectId, query).items.map((item) => item.text).join('\n');
        expect(context).not.toContain('云栖计划目前由周予安负责推进');
        expect(context).toContain('云栖计划的负责人不是周予安，是苏晚晴');
        expect(context).toContain('苏晚晴负责云栖计划的整体排期');
      }
      await kernel.sedimentCompiler.run({ projectId, now: BASE + 10 * DAY, mode: 'rules' });
      for (const query of OWNER_QUERIES) {
        const rawContext = recall(backend, projectId, query).items.map((item) => item.text).join('\n');
        const context = `${rawContext}\n${sedimentLane(backend, projectId, query)}`;
        expect(context).not.toContain('云栖计划目前由周予安负责推进');
        expect(context).toContain('云栖计划的负责人不是周予安，是苏晚晴');
        expect(context).toContain('苏晚晴负责云栖计划的整体排期');
      }
    } finally {
      kernel.close();
    }
  });

  test('same-name facts in other scopes survive an owner correction', async () => {
    const dir = makeTempDir('recall-value-correction-cross-scope-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-cross-scope';
      await remember(backend, projectId, '云栖计划目前由周予安负责推进。', BASE);
      await remember(backend, projectId, '青禾计划目前由周予安负责推进。', BASE + 60_000);
      await remember(backend, projectId, '周予安负责后端研发，大家叫他阿周。', BASE + 120_000);
      await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', BASE + 2 * DAY);
      const backendContext = recall(backend, projectId, '周予安负责什么？').items.map((item) => item.text).join('\n');
      expect(backendContext).toContain('周予安负责后端研发');
      const qingheContext = recall(backend, projectId, '青禾计划现在谁负责？').items.map((item) => item.text).join('\n');
      expect(qingheContext).toContain('青禾计划目前由周予安负责推进');
      const yunqiContext = recall(backend, projectId, '云栖计划现在谁负责？').items.map((item) => item.text).join('\n');
      expect(yunqiContext).not.toContain('云栖计划目前由周予安负责推进');
      expect(yunqiContext).toContain('云栖计划的负责人不是周予安，是苏晚晴');
    } finally {
      kernel.close();
    }
  });

  test('historical and forensic queries still recall the original stale text', async () => {
    const dir = makeTempDir('recall-value-correction-history-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-history';
      await seedOwnerHistory(backend, projectId);
      const historical = recall(backend, projectId, '当时云栖计划谁负责？', BASE + 10 * DAY, { intent: 'historical_discussion' });
      expect(historical.items.map((item) => item.text).join('\n')).toContain('云栖计划目前由周予安负责推进');
      const forensic = recall(backend, projectId, '当时云栖计划谁负责？原话', BASE + 10 * DAY, { intent: 'forensic_quote' });
      expect(forensic.items.map((item) => item.text).join('\n')).toContain('云栖计划目前由周予安负责推进');
    } finally {
      kernel.close();
    }
  });

  test('correction supersession survives a kernel restart', async () => {
    const dir = makeTempDir('recall-value-correction-restart-');
    const projectId = 'p-restart';
    const dbPath = join(dir, 'brain.db');
    const first = createMemoryKernel({ dbPath });
    try {
      const backend = new KernelAgentMemoryBackend(first, { agentId: 'a' });
      await seedOwnerHistory(backend, projectId);
    } finally {
      first.close();
    }
    const second = createMemoryKernel({ dbPath });
    try {
      const backend = new KernelAgentMemoryBackend(second, { agentId: 'a' });
      const context = recall(backend, projectId, '云栖计划现在谁负责？').items.map((item) => item.text).join('\n');
      expect(context).not.toContain('云栖计划目前由周予安负责推进');
      expect(context).toContain('云栖计划的负责人不是周予安，是苏晚晴');
      expect(context).toContain('苏晚晴负责云栖计划的整体排期');
    } finally {
      second.close();
    }
  });

  test('a multi-fact source keeps its independent fact and drops only the stale sentence', async () => {
    const dir = makeTempDir('recall-value-correction-multifact-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-multifact';
      const combined = await remember(backend, projectId, '云栖计划目前由周予安负责推进。周予安负责后端研发。', BASE);
      await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', BASE + DAY);
      const result = recall(backend, projectId, '云栖计划现在谁负责？');
      const context = result.items.map((item) => item.text).join('\n');
      expect(context).not.toContain('云栖计划目前由周予安负责推进');
      expect(context).toContain('周予安负责后端研发');
      expect(result.items.some((item) => item.text.includes('周予安负责后端研发') && item.sourceAnchor?.eventId === combined.rawEventIds[0])).toBe(true);
    } finally {
      kernel.close();
    }
  });

  test('ambiguous correction scope keeps the stale item and its provenance', async () => {
    const dir = makeTempDir('recall-value-correction-ambiguous-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-ambiguous';
      const old = await remember(backend, projectId, '云栖计划目前由周予安负责推进。', BASE);
      await remember(backend, projectId, '不对，不是周予安，是苏晚晴。', BASE + DAY);
      const result = recall(backend, projectId, '云栖计划现在谁负责？');
      const stale = result.items.find((item) => item.text.includes('云栖计划目前由周予安负责推进'));
      expect(stale).toBeDefined();
      expect(stale?.sourceAnchor?.eventId).toBe(old.rawEventIds[0]);
      expect(stale?.sourceContext?.event?.eventId).toBe(old.rawEventIds[0]);
    } finally {
      kernel.close();
    }
  });

  test('a future correction does not supersede an earlier-time view', async () => {
    const dir = makeTempDir('recall-value-correction-future-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-future';
      const old = await remember(backend, projectId, '云栖计划目前由周予安负责推进。', BASE);
      const correctionAt = BASE + 2 * DAY;
      const correction = await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', correctionAt);
      await remember(backend, projectId, '苏晚晴负责云栖计划的整体排期。', correctionAt + DAY);
      const result = recall(backend, projectId, '云栖计划现在谁负责？', correctionAt, { endTime: correctionAt });
      const context = result.items.map((item) => item.text).join('\n');
      expect(context).toContain('云栖计划目前由周予安负责推进');
      expect(context).not.toContain('云栖计划的负责人不是周予安，是苏晚晴');
      expect(result.items.some((item) => item.sourceAnchor?.eventId === old.rawEventIds[0])).toBe(true);
      expect(result.items.some((item) => item.sourceAnchor?.eventId === correction.rawEventIds[0])).toBe(false);
      const earlierContext = recall(backend, projectId, '云栖计划现在谁负责？', correctionAt - DAY).items.map((item) => item.text).join('\n');
      expect(earlierContext).toContain('云栖计划目前由周予安负责推进');
      expect(earlierContext).not.toContain('苏晚晴');
    } finally {
      kernel.close();
    }
  });

  test('similar-prefix project keeps its item and provenance', async () => {
    const dir = makeTempDir('recall-value-correction-similar-prefix-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-similar-prefix';
      const canonical = await remember(backend, projectId, '云栖计划目前由周予安负责推进。', BASE);
      const similar = await remember(backend, projectId, '云栖计划二期目前由周予安负责推进。', BASE + 60_000);
      await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', BASE + DAY);
      await remember(backend, projectId, '苏晚晴负责云栖计划的整体排期。', BASE + 2 * DAY);
      const result = recall(backend, projectId, '云栖计划现在谁负责？');
      const context = result.items.map((item) => item.text).join('\n');
      expect(context).not.toContain('云栖计划目前由周予安负责推进');
      expect(context).toContain('云栖计划的负责人不是周予安，是苏晚晴');
      expect(context).toContain('苏晚晴负责云栖计划的整体排期');
      const kept = result.items.find((item) => item.text.includes('云栖计划二期目前由周予安负责推进'));
      expect(kept).toBeDefined();
      expect(kept?.sourceAnchor?.eventId).toBe(similar.rawEventIds[0]);
      expect(kept?.sourceContext?.event?.eventId).toBe(similar.rawEventIds[0]);
      expect(result.items.some((item) => item.sourceAnchor?.eventId === canonical.rawEventIds[0])).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('same project different role keeps its item and provenance', async () => {
    const dir = makeTempDir('recall-value-correction-different-role-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-different-role';
      const owner = await remember(backend, projectId, '云栖计划目前由周予安负责推进。', BASE);
      const purchase = await remember(backend, projectId, '云栖计划的采购由周予安负责。', BASE + 60_000);
      await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', BASE + DAY);
      const result = recall(backend, projectId, '云栖计划现在谁负责？');
      const context = result.items.map((item) => item.text).join('\n');
      expect(context).not.toContain('云栖计划目前由周予安负责推进');
      expect(context).toContain('云栖计划的负责人不是周予安，是苏晚晴');
      const kept = result.items.find((item) => item.text.includes('云栖计划的采购由周予安负责'));
      expect(kept).toBeDefined();
      expect(kept?.sourceAnchor?.eventId).toBe(purchase.rawEventIds[0]);
      expect(kept?.sourceContext?.event?.eventId).toBe(purchase.rawEventIds[0]);
      expect(result.items.some((item) => item.sourceAnchor?.eventId === owner.rawEventIds[0])).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('missing relation anchor does not supersede and keeps provenance', async () => {
    const dir = makeTempDir('recall-value-correction-missing-relation-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-missing-relation';
      const old = await remember(backend, projectId, '云栖计划目前由周予安负责推进。', BASE);
      await remember(backend, projectId, '云栖计划不是周予安，是苏晚晴。', BASE + DAY);
      const result = recall(backend, projectId, '云栖计划现在谁负责？');
      const stale = result.items.find((item) => item.text.includes('云栖计划目前由周予安负责推进'));
      expect(stale).toBeDefined();
      expect(stale?.sourceAnchor?.eventId).toBe(old.rawEventIds[0]);
      expect(stale?.sourceContext?.event?.eventId).toBe(old.rawEventIds[0]);
    } finally {
      kernel.close();
    }
  });

  test('consecutive same-scope corrections expose only the latest value currently', async () => {
    const dir = makeTempDir('recall-value-correction-chain-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-chain';
      const first = await remember(backend, projectId, '云栖计划目前由周予安负责推进。', BASE);
      const second = await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', BASE + DAY);
      const third = await remember(backend, projectId, '云栖计划的负责人不是苏晚晴，是林知夏。', BASE + 2 * DAY);
      await remember(backend, projectId, '林知夏负责云栖计划的整体排期。', BASE + 3 * DAY);
      const current = recall(backend, projectId, '云栖计划现在谁负责？');
      const currentContext = current.items.map((item) => item.text).join('\n');
      expect(currentContext).toContain('云栖计划的负责人不是苏晚晴，是林知夏');
      expect(currentContext).toContain('林知夏负责云栖计划的整体排期');
      expect(currentContext).not.toContain('云栖计划目前由周予安负责推进');
      expect(currentContext).not.toContain('云栖计划的负责人不是周予安，是苏晚晴');
      expect(current.items.some((item) => item.sourceAnchor?.eventId === first.rawEventIds[0])).toBe(false);
      expect(current.items.some((item) => item.sourceAnchor?.eventId === second.rawEventIds[0])).toBe(false);
      expect(current.items.some((item) => item.sourceAnchor?.eventId === third.rawEventIds[0])).toBe(true);
      const historical = recall(backend, projectId, '当时云栖计划谁负责？', BASE + 10 * DAY, { intent: 'historical_discussion' });
      const historicalContext = historical.items.map((item) => item.text).join('\n');
      expect(historicalContext).toContain('云栖计划目前由周予安负责推进');
      expect(historicalContext).toContain('云栖计划的负责人不是周予安，是苏晚晴');
      expect(historicalContext).toContain('云栖计划的负责人不是苏晚晴，是林知夏');
      const earlier = recall(backend, projectId, '云栖计划现在谁负责？', BASE + 2 * DAY, { endTime: BASE + 2 * DAY });
      const earlierContext = earlier.items.map((item) => item.text).join('\n');
      expect(earlierContext).toContain('云栖计划的负责人不是周予安，是苏晚晴');
      expect(earlierContext).not.toContain('云栖计划的负责人不是苏晚晴，是林知夏');
      expect(earlierContext).not.toContain('林知夏负责云栖计划的整体排期');
      expect(kernel.eventStore.getEvent(first.rawEventIds[0])).toBeTruthy();
      expect(kernel.eventStore.getEvent(second.rawEventIds[0])).toBeTruthy();
      expect(kernel.eventStore.getEvent(third.rawEventIds[0])).toBeTruthy();
    } finally {
      kernel.close();
    }
  });

  test('genuinely same-scope correction still supersedes and surfaces new fact', async () => {
    const dir = makeTempDir('recall-value-correction-positive-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-positive-scope';
      const old = await remember(backend, projectId, '云栖计划目前由周予安负责推进。', BASE);
      const correction = await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', BASE + DAY);
      await remember(backend, projectId, '苏晚晴负责云栖计划的整体排期。', BASE + 2 * DAY);
      const result = recall(backend, projectId, '云栖计划现在谁负责？');
      const context = result.items.map((item) => item.text).join('\n');
      expect(context).not.toContain('云栖计划目前由周予安负责推进');
      expect(context).toContain('云栖计划的负责人不是周予安，是苏晚晴');
      expect(context).toContain('苏晚晴负责云栖计划的整体排期');
      expect(result.items.some((item) => item.sourceAnchor?.eventId === old.rawEventIds[0])).toBe(false);
      expect(result.items.some((item) => item.sourceAnchor?.eventId === correction.rawEventIds[0])).toBe(true);
    } finally {
      kernel.close();
    }
  });

  test('uncertain owner equivalents keep all three items and their provenance', async () => {
    const dir = makeTempDir('recall-value-correction-equivalent-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-equivalent-boundary';
      const purchaseAction = await remember(backend, projectId, '云栖计划目前由周予安负责采购。', BASE + 60_000);
      const purchaseRole = await remember(backend, projectId, '云栖计划目前的采购由周予安负责。', BASE + 120_000);
      const ownerAssistant = await remember(backend, projectId, '云栖计划的负责人助理是周予安。', BASE + 180_000);
      await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', BASE + DAY);
      const result = recall(backend, projectId, '云栖计划现在谁负责？', BASE + 10 * DAY, { limit: 12 });
      const context = result.items.map((item) => item.text).join('\n');
      expect(context).toContain('云栖计划的负责人不是周予安，是苏晚晴');
      for (const [variant, expectedId] of [
        ['云栖计划目前由周予安负责采购', purchaseAction.rawEventIds[0]],
        ['云栖计划目前的采购由周予安负责', purchaseRole.rawEventIds[0]],
        ['云栖计划的负责人助理是周予安', ownerAssistant.rawEventIds[0]],
      ] as const) {
        const kept = result.items.find((item) => item.text.includes(variant));
        expect(kept).toBeDefined();
        expect(kept?.sourceAnchor?.eventId).toBe(expectedId);
        expect(kept?.sourceContext?.event?.eventId).toBe(expectedId);
      }
    } finally {
      kernel.close();
    }
  });

  test('explicit role corrections bind only the value, not modifiers or embedded agents', async () => {
    const dir = makeTempDir('recall-value-correction-value-binding-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-value-binding';
      const stale = await remember(backend, projectId, '云栖计划的负责人是周予安。', BASE);
      const assistant = await remember(backend, projectId, '云栖计划的负责人是周予安的助理。', BASE + 60_000);
      const referrer = await remember(backend, projectId, '云栖计划的负责人是周予安推荐的林知夏。', BASE + 120_000);
      await remember(backend, projectId, '云栖计划的负责人不是周予安，是苏晚晴。', BASE + DAY);
      for (const query of ['云栖计划现在谁负责？', '周予安在云栖计划里做什么？']) {
        const result = recall(backend, projectId, query, BASE + 10 * DAY, { limit: 12 });
        const context = result.items.map((item) => item.text).join('\n');
        expect(context).not.toContain('云栖计划的负责人是周予安。');
        expect(result.items.some((item) => item.sourceAnchor?.eventId === stale.rawEventIds[0])).toBe(false);
        expect(context).toContain('云栖计划的负责人不是周予安，是苏晚晴');
        for (const [variant, expectedId] of [
          ['云栖计划的负责人是周予安的助理', assistant.rawEventIds[0]],
          ['云栖计划的负责人是周予安推荐的林知夏', referrer.rawEventIds[0]],
        ] as const) {
          const kept = result.items.find((item) => item.text.includes(variant));
          expect(kept).toBeDefined();
          expect(kept?.sourceAnchor?.eventId).toBe(expectedId);
          expect(kept?.sourceContext?.event?.eventId).toBe(expectedId);
        }
      }
    } finally {
      kernel.close();
    }
  });
});

describe('value correction isolation and read-time consumption', () => {
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  const BASE = 1_700_000_000_000;

  async function remember(backend: KernelAgentMemoryBackend, projectId: string, text: string, timestamp: number, extra: Record<string, unknown> = {}) {
    return backend.rememberTurnWithResult({
      agentId: 'a',
      projectId,
      sessionId: 's',
      threadId: 's',
      userText: text,
      assistantText: '嗯。',
      timestamp,
      ingestMode: 'raw_archive_only',
      ...extra,
    });
  }

  function recall(backend: KernelAgentMemoryBackend, projectId: string, query: string, extra: Record<string, unknown> = {}) {
    return backend.recall({ agentId: 'a', projectId, query, limit: 8, now: BASE + 10 * DAY, readOnly: true, ...extra });
  }

  test('metadata exclusion invalidates warm corrections immediately and keeps them out of recall', async () => {
    const dir = makeTempDir('recall-value-correction-cache-exclude-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db'), projectTimeZone: 'UTC' });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-cache-exclude';
      await remember(backend, projectId, '蓝湾项目的负责人是顾行舟。', BASE);
      const correction = await remember(backend, projectId, '蓝湾项目的负责人不是顾行舟，是叶知秋。', BASE + HOUR);
      const warm = recall(backend, projectId, '蓝湾项目 负责人');
      expect(warm.items.some((item) => item.text.includes('叶知秋'))).toBe(true);
      expect(warm.items.some((item) => item.text.includes('蓝湾项目的负责人是顾行舟'))).toBe(false);
      kernel.eventStore.setMemoryExcluded(correction.rawEventIds[0]!, true);
      const after = recall(backend, projectId, '蓝湾项目 负责人');
      expect(after.items.some((item) => item.text.includes('叶知秋'))).toBe(false);
      expect(after.items.some((item) => item.sourceAnchor?.eventId === correction.rawEventIds[0])).toBe(false);
      expect(after.items.some((item) => item.text.includes('蓝湾项目的负责人是顾行舟'))).toBe(true);
    } finally {
      kernel.close();
    }
  });

  test('workspace scope isolates correction application and correction backfill', async () => {
    const dir = makeTempDir('recall-value-correction-workspace-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db'), projectTimeZone: 'UTC' });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-workspace-scope';
      await remember(backend, projectId, '青岚项目的负责人是顾北。', BASE, { workspaceId: 'ws-A', sessionId: 'sess-A' });
      const correction = await remember(backend, projectId, '青岚项目的负责人不是顾北，是沈南。', BASE + HOUR, { workspaceId: 'ws-A', sessionId: 'sess-A' });
      await remember(backend, projectId, '青岚项目的负责人是顾北。青岚项目的负责人办公区在东楼二层。', BASE + 60_000, { workspaceId: 'ws-B', sessionId: 'sess-B' });
      const wsA = recall(backend, projectId, '青岚项目 负责人', { workspaceId: 'ws-A' });
      expect(wsA.items.some((item) => item.text.includes('沈南'))).toBe(true);
      expect(wsA.items.some((item) => item.text.includes('青岚项目的负责人是顾北。'))).toBe(false);
      const wsB = recall(backend, projectId, '青岚项目 负责人', { workspaceId: 'ws-B' });
      expect(wsB.items.some((item) => item.sourceAnchor?.eventId === correction.rawEventIds[0])).toBe(false);
      expect(wsB.items.some((item) => item.text.includes('沈南'))).toBe(false);
      expect(wsB.items.some((item) => item.text.includes('青岚项目的负责人是顾北。'))).toBe(true);
      expect(wsB.items.some((item) => item.text.includes('办公区在东楼二层'))).toBe(true);
      const wholeProject = recall(backend, projectId, '青岚项目 负责人');
      expect(wholeProject.items.some((item) => item.text.includes('青岚项目的负责人是顾北。'))).toBe(true);
    } finally {
      kernel.close();
    }
  });

  test('explicitly excluded session correction never applies or backfills across sessions', async () => {
    const dir = makeTempDir('recall-value-correction-session-scope-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db'), projectTimeZone: 'UTC' });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-session-scope';
      await remember(backend, projectId, '松柏项目的负责人是钱东。松柏项目的负责人前台在西门。', BASE, { workspaceId: 'ws', sessionId: 'sess-other' });
      const correction = await remember(backend, projectId, '松柏项目的负责人不是钱东，是孙西。', BASE + HOUR, { workspaceId: 'ws', sessionId: 'sess-excluded' });
      const excluded = recall(backend, projectId, '松柏项目 负责人', { workspaceId: 'ws', excludeSessionId: 'sess-excluded' });
      expect(excluded.items.some((item) => item.sourceAnchor?.eventId === correction.rawEventIds[0])).toBe(false);
      expect(excluded.items.some((item) => item.text.includes('孙西'))).toBe(false);
      expect(excluded.items.some((item) => item.text.includes('松柏项目的负责人是钱东。'))).toBe(true);
      expect(excluded.items.some((item) => item.text.includes('前台在西门'))).toBe(true);
      const visible = recall(backend, projectId, '松柏项目 负责人', { workspaceId: 'ws' });
      expect(visible.items.some((item) => item.text.includes('孙西'))).toBe(true);
      expect(visible.items.some((item) => item.text.includes('松柏项目的负责人是钱东。'))).toBe(false);
      expect(visible.items.some((item) => item.text.includes('前台在西门'))).toBe(true);
    } finally {
      kernel.close();
    }
  });

  test('secret and other-collection corrections do not apply', async () => {
    const dir = makeTempDir('recall-value-correction-guards-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db'), projectTimeZone: 'UTC' });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-guard-scope';
      await remember(backend, projectId, '翠微项目的负责人是周北。', BASE, { collection: 'alpha' });
      await remember(backend, projectId, '翠微项目的负责人不是周北，是林南。', BASE + HOUR, { collection: 'beta' });
      const collection = recall(backend, projectId, '翠微项目 负责人', { collection: 'alpha' });
      expect(collection.items.some((item) => item.text.includes('林南'))).toBe(false);
      expect(collection.items.some((item) => item.text.includes('翠微项目的负责人是周北。'))).toBe(true);
      const secretProject = 'p-secret-correction';
      await remember(backend, secretProject, '丹枫项目的负责人是许东。', BASE);
      await remember(backend, secretProject, '丹枫项目的负责人不是许东，是苏西。', BASE + HOUR, { metadata: { secretFindings: { total: 1, byKind: { token: 1 } } } });
      const secret = recall(backend, secretProject, '丹枫项目 负责人');
      expect(secret.items.some((item) => item.text.includes('苏西'))).toBe(false);
      expect(secret.items.some((item) => item.text.includes('丹枫项目的负责人是许东。'))).toBe(true);
    } finally {
      kernel.close();
    }
  });

  test('ambiguous correction targets abstain and preserve both independent items', async () => {
    const dir = makeTempDir('recall-value-correction-ambiguous-target-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db'), projectTimeZone: 'UTC' });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-ambiguous-target';
      const first = await remember(backend, projectId, '一号工位：工具箱的颜色是深灰色。', BASE);
      const second = await remember(backend, projectId, '二号工位：工具箱的颜色也是深灰色。', BASE + 60_000);
      await remember(backend, projectId, '工具箱的颜色不是深灰色，是浅蓝色。', BASE + HOUR);
      const firstRecall = recall(backend, projectId, '一号工位 工具箱 颜色');
      const secondRecall = recall(backend, projectId, '二号工位 工具箱 颜色');
      const firstItem = firstRecall.items.find((item) => item.sourceAnchor?.eventId === first.rawEventIds[0]);
      const secondItem = secondRecall.items.find((item) => item.sourceAnchor?.eventId === second.rawEventIds[0]);
      expect(firstItem?.text).toContain('一号工位：工具箱的颜色是深灰色。');
      expect(secondItem?.text).toContain('二号工位：工具箱的颜色也是深灰色。');
    } finally {
      kernel.close();
    }
  });

  test('read-time correction removes only the stale clause and keeps verbatim provenance', async () => {
    const dir = makeTempDir('recall-value-correction-clause-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db'), projectTimeZone: 'UTC' });
    try {
      const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
      const projectId = 'p-clause-scope';
      const target = await remember(backend, projectId, '我同事青禾在成都做设计，她的生日是九月三日。', BASE);
      const correction = await remember(backend, projectId, '同事青禾的生日不是九月三日，是九月五日。', BASE + HOUR);
      const result = recall(backend, projectId, '同事青禾 生日');
      const item = result.items.find((candidate) => candidate.sourceAnchor?.eventId === target.rawEventIds[0]);
      expect(item).toBeDefined();
      expect(item!.text).toContain('在成都做设计');
      expect(item!.text).not.toContain('九月三日');
      expect(item!.correctionSuperseded).toBe(true);
      expect(item!.sourceContext?.event?.text).toBe('我同事青禾在成都做设计，她的生日是九月三日。');
      expect(item!.sourceAnchor?.role).toBe('user');
      expect(item!.sourceAnchor?.eventId).toBe(target.rawEventIds[0]);
      expect(result.items.some((candidate) => candidate.sourceAnchor?.eventId === correction.rawEventIds[0])).toBe(true);
      const adjacent = await remember(backend, projectId, '北区书店的会员卡放在收银台抽屉里。东区花店的会员卡放在员工柜顶层。', BASE + 2 * HOUR);
      await remember(backend, projectId, '东区花店的会员卡不是放在员工柜顶层，是放在仓库铁盒里。', BASE + 3 * HOUR);
      const adjacentResult = recall(backend, projectId, '东区花店 会员卡 放在哪里');
      const adjacentItem = adjacentResult.items.find((candidate) => candidate.sourceAnchor?.eventId === adjacent.rawEventIds[0]);
      expect(adjacentItem?.text).toContain('收银台抽屉');
      expect(adjacentItem?.text).not.toContain('员工柜顶层');
      expect(adjacentItem?.correctionSuperseded).toBe(true);
    } finally {
      kernel.close();
    }
  });

  test('workspace isolation survives a kernel restart', async () => {
    const dir = makeTempDir('recall-value-correction-restart-scope-');
    const dbPath = join(dir, 'brain.db');
    const projectId = 'p-restart-scope';
    const first = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
    let correctionId = '';
    try {
      const backend = new KernelAgentMemoryBackend(first, { agentId: 'a' });
      await remember(backend, projectId, '青岚项目的负责人是顾北。', BASE, { workspaceId: 'ws-A', sessionId: 'sess-A' });
      const correction = await remember(backend, projectId, '青岚项目的负责人不是顾北，是沈南。', BASE + HOUR, { workspaceId: 'ws-A', sessionId: 'sess-A' });
      correctionId = correction.rawEventIds[0]!;
      await remember(backend, projectId, '青岚项目的负责人是顾北。青岚项目的负责人办公区在东楼二层。', BASE + 60_000, { workspaceId: 'ws-B', sessionId: 'sess-B' });
    } finally {
      first.close();
    }
    const second = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
    try {
      const backend = new KernelAgentMemoryBackend(second, { agentId: 'a' });
      const wsB = recall(backend, projectId, '青岚项目 负责人', { workspaceId: 'ws-B' });
      expect(wsB.items.some((item) => item.sourceAnchor?.eventId === correctionId)).toBe(false);
      expect(wsB.items.some((item) => item.text.includes('沈南'))).toBe(false);
      expect(wsB.items.some((item) => item.text.includes('青岚项目的负责人是顾北。'))).toBe(true);
      const wsA = recall(backend, projectId, '青岚项目 负责人', { workspaceId: 'ws-A' });
      expect(wsA.items.some((item) => item.text.includes('沈南'))).toBe(true);
    } finally {
      second.close();
    }
  });
});
