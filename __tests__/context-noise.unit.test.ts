import { expect, test } from 'bun:test';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import type { EmbeddingProvider } from '../src/embedding/EmbeddingProvider.js';
import { createMemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2028, 5, 1, 2, 0, 0);

test('a recorded current question does not let near duplicates crowd out the answer', () => {
  const kernel = createMemoryKernel({ dbPath: join(makeTempDir('cogmem-noise-recall-'), 'memory.db'), projectTimeZone: 'Asia/Shanghai' });
  const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'cog-noise' });
  try {
    for (let index = 0; index < 40; index += 1) {
      kernel.recordRawEvent({
        projectId: 'p',
        threadId: `dup-${index}`,
        sessionId: `dup-${index}`,
        role: 'user',
        rawEventType: 'message',
        content: `项目周会改到周五下午三点，这是第 ${index + 1} 次通知，报名统计找行政，地点不变。`,
        occurredAt: NOW - (6 - index / 8) * DAY,
        sourceId: `cog-noise:dup-${index}`,
      });
    }
    const gold = kernel.recordRawEvent({
      projectId: 'p',
      threadId: 'gold',
      sessionId: 'gold',
      role: 'user',
      rawEventType: 'message',
      content: '项目周会地点在三楼会议室，门口贴着蓝色指引。',
      occurredAt: NOW - 30 * DAY,
      sourceId: 'cog-noise:gold',
    });
    const query = '项目周会地点在哪？';
    kernel.recordRawEvent({
      projectId: 'p',
      threadId: 'current',
      sessionId: 'current',
      role: 'user',
      rawEventType: 'message',
      content: query,
      occurredAt: NOW,
      sourceId: 'cog-noise:current',
    });
    const recalled = backend.recall({
      agentId: 'cog-noise',
      projectId: 'p',
      query,
      excludeSessionId: 'current',
      excludeSessionTailTurns: 8,
      limit: 3,
      now: NOW,
      localDateNow: '2028-06-01',
      timeZone: 'Asia/Shanghai',
    });
    expect(recalled.items.map((item) => item.sourceAnchor?.eventId)).toContain(gold.eventId);
    expect(recalled.items[0]?.sourceAnchor?.eventId).toBe(gold.eventId);
  } finally {
    kernel.close();
  }
});

test('procedure semantic recall drops an unrelated practice below the cue or relevance floor', () => {
  const vector = (text: string): Float32Array => (/发布|npm/u.test(text) ? new Float32Array([1, 0]) : new Float32Array([0, 1]));
  const provider: EmbeddingProvider & { embedSync(text: string): Float32Array; embedSyncDocument(text: string): Float32Array } = {
    dimensions: 2,
    modelId: 'test/procedure-floor',
    embed: async (text) => vector(text),
    embedBatch: async (texts) => texts.map(vector),
    embedSync: vector,
    embedSyncDocument: vector,
  };
  const kernel = createMemoryKernel({ dbPath: join(makeTempDir('cogmem-noise-procedure-'), 'memory.db'), embeddingProvider: provider });
  try {
    kernel.recordTaskEvent({
      projectId: 'p',
      threadId: 'publish',
      sessionId: 'publish',
      role: 'system',
      content: 'task completed',
      occurredAt: NOW - 2 * DAY,
      metadata: { procedure: { domain: '发布', key: 'npm-publish', title: '发布 npm 包', steps: ['先跑冒烟测试'], tools: ['bun'], outcome: 'succeeded' } },
    });
    kernel.recordTaskEvent({
      projectId: 'p',
      threadId: 'notes',
      sessionId: 'notes',
      role: 'system',
      content: 'task completed',
      occurredAt: NOW - DAY,
      metadata: { procedure: { domain: '笔记', key: 'notes', title: '整理读书笔记', steps: ['先贴分类标签'], tools: ['read'], outcome: 'succeeded' } },
    });
    kernel.procedures.compile({ projectId: 'p', now: NOW });

    expect(kernel.procedures.recall({ projectId: 'p', task: '帮我发布 npm 包', now: NOW }).map((entry) => entry.key)).toEqual(['npm-publish']);
    expect(kernel.procedures.recall({ projectId: 'p', task: '整理读书笔记', now: NOW }).map((entry) => entry.key)).toEqual(['notes']);
  } finally {
    kernel.close();
  }
});
