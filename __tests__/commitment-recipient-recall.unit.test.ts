import { describe, expect, test } from 'bun:test';
import { createMemoryKernel, KernelAgentMemoryBackend } from '../src/public.js';
import type { MemoryKernel } from '../src/factory.js';
import type { AgentRecallResult } from '../src/agent/AgentMemoryTypes.js';
import { recognizeCommitments } from '../src/commitment/CommitmentRecognition.js';

const PROJECT = 'recipient-recall';
const AGENT = 'companion';
const T = Date.parse('2028-06-01T02:00:00Z');

function setup(): { kernel: MemoryKernel; backend: KernelAgentMemoryBackend } {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Shanghai' });
  return { kernel, backend: new KernelAgentMemoryBackend(kernel, { agentId: AGENT }) };
}

async function say(backend: KernelAgentMemoryBackend, text: string, at: number, turn: string): Promise<string[]> {
  const result = await backend.rememberTurnWithResult({ agentId: AGENT, projectId: PROJECT, sessionId: 's', turnId: turn, userText: text, assistantText: '好。', timestamp: at });
  return result.rawEventIds;
}

function commitmentItems(result: AgentRecallResult) {
  return result.items.filter((item) => item.tags.includes('commitment'));
}

describe('commitment recipient recall (#608)', () => {
  test('three-character names survive extraction as recipients', () => {
    const rec = (text: string) => recognizeCommitments({ text, role: 'user', occurredAt: T, timeZone: 'Asia/Shanghai' })[0];
    expect(rec('我答应陈思远，下周五前把样书寄过去。')?.recipient).toBe('陈思远');
    expect(rec('陈思远答应我下周三前把合同发给我。')?.recipient).toBe('陈思远');
    expect(rec('明天给林晓梅送花。')?.recipient).toBe('林晓梅');
    expect(rec('明天给李雷打电话。')?.recipient).toBe('李雷');
    expect(rec('明天给老师打电话。')?.recipient).toBeUndefined();
    expect(rec('明天给王医生打电话。')?.recipient).toBe('王医生');
  });

  test('positive probes recall content, due, recipient and source together', async () => {
    const cases = [
      { recipient: '方老师', content: '珍本清单', due: '2028/06/08 18:00', turn: '方老师答应我下周四前把珍本清单发给我。', question: '方老师答应我的珍本清单，后来给我了吗？', completion: '方老师把珍本清单发给我了，上面有几本我找了好久。' },
      { recipient: '陈思远', content: '样书', due: '2028/06/09 18:00', turn: '我答应陈思远，下周五前把样书寄过去。', question: '我答应陈思远什么时候把样书寄过去？' },
      { recipient: '外婆', content: '把药送过去', due: '2028/06/07 18:00', turn: '我答应外婆，下周三前把药送过去。', question: '我答应外婆什么时候把药送过去？' },
    ];
    for (const entry of cases) {
      const { kernel, backend } = setup();
      try {
        const ids = await say(backend, entry.turn, T, `open-${entry.recipient}`);
        kernel.commitments.compile({ projectId: PROJECT, now: T + 1000 });
        if (entry.completion) {
          await say(backend, entry.completion, T + 19 * 86_400_000, `done-${entry.recipient}`);
          kernel.commitments.compile({ projectId: PROJECT, now: T + 19 * 86_400_000 + 1000 });
        }
        const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: entry.question, limit: 8, now: T + 20 * 86_400_000 });
        const items = commitmentItems(result);
        expect(items.length).toBeGreaterThan(0);
        const item = items[0]!;
        expect(item.text).toContain(entry.content);
        expect(item.text).toContain(entry.due);
        expect(item.text).toContain(entry.recipient);
        expect(item.text).toContain(`mem:${ids[0]}`);
        expect(item.sourceAnchor?.eventId).toBe(ids[0]);
        expect(item.source).toBe(ids[0]);
        if (entry.completion) expect(result.items.some((candidate) => candidate.text.includes(entry.completion))).toBe(true);
      } finally {
        kernel.close();
      }
    }
  });

  test('different-recipient and same-name non-commitment negatives stay out', async () => {
    const { kernel, backend } = setup();
    try {
      await say(backend, '我答应方老师，下周四前把珍本清单发过去。', T, 'a');
      await say(backend, '我答应陈思远，下周五前把样书寄过去。', T + 1000, 'b');
      kernel.commitments.compile({ projectId: PROJECT, now: T + 2000 });
      const chen = commitmentItems(backend.recall({ agentId: AGENT, projectId: PROJECT, query: '陈思远什么时候把样书寄过去？', limit: 8, now: T + 3000 }));
      expect(chen.length).toBe(1);
      expect(chen[0]!.text).toContain('陈思远');
      expect(chen[0]!.text).toContain('样书');
      expect(chen[0]!.text).not.toContain('方老师');
      expect(chen[0]!.text).not.toContain('珍本清单');
      const fang = commitmentItems(backend.recall({ agentId: AGENT, projectId: PROJECT, query: '方老师什么时候把珍本清单发过去？', limit: 8, now: T + 3000 }));
      expect(fang.length).toBe(1);
      expect(fang[0]!.text).toContain('方老师');
      expect(fang[0]!.text).not.toContain('陈思远');
      expect(commitmentItems(backend.recall({ agentId: AGENT, projectId: PROJECT, query: '王医生答应我什么了？', limit: 8, now: T + 3000 }))).toHaveLength(0);
      expect(commitmentItems(backend.recall({ agentId: AGENT, projectId: PROJECT, query: '方老师的生日是哪天？', limit: 8, now: T + 3000 }))).toHaveLength(0);
    } finally {
      kernel.close();
    }
    const plain = setup();
    try {
      await say(plain.backend, '方老师来店里喝茶，聊了很久以前教书的事。', T, 'c');
      await say(plain.backend, '方老师走的时候还挑了两本旧诗集。', T + 1000, 'd');
      plain.kernel.commitments.compile({ projectId: PROJECT, now: T + 2000 });
      expect(plain.kernel.commitments.list({ projectId: PROJECT, now: T + 3000 })).toHaveLength(0);
      expect(commitmentItems(plain.backend.recall({ agentId: AGENT, projectId: PROJECT, query: '方老师答应我什么时候把珍本清单发给我？', limit: 8, now: T + 3000 }))).toHaveLength(0);
    } finally {
      plain.kernel.close();
    }
  });
});
