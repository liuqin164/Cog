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
