import { describe, expect, test } from 'bun:test';
import { createMemoryKernel, KernelAgentMemoryBackend } from '../src/public.js';
import type { MemoryKernel } from '../src/factory.js';
import type { AgentRecallResult } from '../src/agent/AgentMemoryTypes.js';
import type { MemorySourceRef } from '../src/types/index.js';
import { lifeSensitivityMetadata } from '../src/security/LifeSensitivity.js';
import { namedPeopleInText, recognizeCommitments } from '../src/commitment/CommitmentRecognition.js';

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

function appendRawEvent(kernel: MemoryKernel, text: string, options: { projectId?: string; workspaceId?: string; sourceId?: string; metadata?: Record<string, unknown> } = {}): string {
  return kernel.eventStore.append({
    streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: options.projectId ?? PROJECT,
    workspaceId: options.workspaceId ?? 'ws1', sourceId: options.sourceId ?? AGENT, role: 'user', occurredAt: T,
    payload: { text, ...(options.metadata ? { metadata: options.metadata } : {}) },
  }).eventId;
}

function emitCommitment(kernel: MemoryKernel, id: string, content: string, sourceRefs: MemorySourceRef[], recipient?: string): void {
  kernel.eventStore.append({
    streamId: `commitment:${id}`, streamType: 'system', eventType: 'COMMITMENT_OPENED', projectId: PROJECT, sourceId: 'commitment', occurredAt: T,
    payload: { commitmentId: id, owner: 'user', content, ...(recipient ? { recipient } : {}), dueAt: T + 7 * 86_400_000, confidence: 'explicit', sourceRefs, openedAt: T, version: 1 },
  });
}

const unsafeRefs: Array<{ name: string; make: (kernel: MemoryKernel) => MemorySourceRef }> = [
  { name: 'missing second', make: () => ({ eventId: 'evt-missing' }) },
  { name: 'secret second', make: (kernel) => ({ eventId: appendRawEvent(kernel, '秘密记录', { metadata: { secretFindings: { total: 1, byKind: {} } } }) }) },
  { name: 'life second', make: (kernel) => ({ eventId: appendRawEvent(kernel, '体检报告', { metadata: lifeSensitivityMetadata('体检报告') }) }) },
  { name: 'memoryExcluded second', make: (kernel) => ({ eventId: appendRawEvent(kernel, '别记这个', { projectId: 'other-project', metadata: { memoryExcluded: true } }) }) },
  { name: 'other agent second', make: (kernel) => ({ eventId: appendRawEvent(kernel, '其他 agent 记录', { sourceId: 'other-agent' }) }) },
  { name: 'other project second', make: (kernel) => ({ eventId: appendRawEvent(kernel, '其他项目记录', { projectId: 'other-project' }) }) },
  { name: 'other workspace second', make: (kernel) => ({ eventId: appendRawEvent(kernel, '其他工作区记录', { workspaceId: 'ws2' }) }) },
];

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
      const otherRecipient = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '王医生答应我什么了？', limit: 8, now: T + 3000 });
      expect(commitmentItems(otherRecipient)).toHaveLength(0);
      expect(otherRecipient.items.some((item) => item.text.includes('方老师') || item.text.includes('珍本清单') || item.text.includes('样书'))).toBe(false);
      const birthday = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '方老师的生日是哪天？', limit: 8, now: T + 3000 });
      expect(commitmentItems(birthday)).toHaveLength(0);
      expect(birthday.items.some((item) => item.text.includes('珍本清单') || item.text.includes('下周四'))).toBe(false);
      const birthdayWhen = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '方老师的生日是什么时候？', limit: 8, now: T + 3000 });
      expect(commitmentItems(birthdayWhen)).toHaveLength(0);
      expect(birthdayWhen.items.some((item) => item.text.includes('珍本清单') || item.text.includes('下周四'))).toBe(false);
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

  test('commitment recall rejects missing, unverifiable and unsafe source references', async () => {
    const cases: Array<{ name: string; refs: (kernel: MemoryKernel, openingId: string) => MemorySourceRef[] }> = [
      { name: 'empty refs', refs: () => [] },
      { name: 'missing first', refs: () => [{ eventId: '' }] },
      ...unsafeRefs.map((variant) => ({ name: variant.name, refs: (kernel: MemoryKernel, openingId: string) => [{ eventId: openingId }, variant.make(kernel)] })),
    ];
    for (const entry of cases) {
      const { kernel, backend } = setup();
      try {
        const openingId = appendRawEvent(kernel, '我答应方老师，下周四前把珍本清单发过去。');
        emitCommitment(kernel, `commitment-${entry.name}`, '我答应方老师，下周四前把珍本清单发过去。', entry.refs(kernel, openingId), '方老师');
        const result = backend.recall({ agentId: AGENT, projectId: PROJECT, workspaceId: 'ws1', query: '我答应方老师什么时候把珍本清单发过去？', limit: 8, now: T + 1000 });
        expect(commitmentItems(result), entry.name).toHaveLength(0);
      } finally {
        kernel.close();
      }
    }
  });

  test('plain object queries fabricate no person names and keep their commitment sources', async () => {
    expect(namedPeopleInText('周报交了吗？')).toEqual([]);
    expect(namedPeopleInText('周末去哪？')).toEqual([]);
    expect(namedPeopleInText('周边有什么交通设施？')).toEqual([]);
    expect(namedPeopleInText('花箱搬进仓库了吗？')).toEqual([]);
    expect(namedPeopleInText('陈思远什么时候把样书寄过去？')).toEqual(['陈思远']);
    expect(namedPeopleInText('方老师的生日是哪天？')).toEqual(['方老师']);
    expect(namedPeopleInText('我答应什么时候给李雷发合同？')).toEqual(['李雷']);
    const { kernel, backend } = setup();
    try {
      await say(backend, '明天上午十点提醒我交周报。', T, 'weekly-open');
      await say(backend, '周报我已经交了。', T + 1000, 'weekly-done');
      await say(backend, '我答应方老师，下周四前把珍本清单发过去。', T + 2000, 'other-open');
      kernel.commitments.compile({ projectId: PROJECT, now: T + 3000 });
      const report = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '周报交了吗？', limit: 8, now: T + 4000 });
      expect(report.items.some((item) => item.text.includes('明天上午十点提醒我交周报'))).toBe(true);
      expect(report.items.some((item) => item.text.includes('周报我已经交了'))).toBe(true);
      const other = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '王医生答应我什么了？', limit: 8, now: T + 4000 });
      expect(commitmentItems(other)).toHaveLength(0);
      expect(other.items.some((item) => item.text.includes('方老师') || item.text.includes('珍本清单'))).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('explicit person names keep recall scoped across mixed recipients', async () => {
    expect(namedPeopleInText('李雷交周报了吗？')).toEqual(['李雷']);
    expect(namedPeopleInText('李雷发合同了吗？')).toEqual(['李雷']);
    expect(namedPeopleInText('陈思远交周报了吗？')).toEqual(['陈思远']);
    expect(namedPeopleInText('今天李雷答应我什么了？')).toEqual(['李雷']);
    expect(namedPeopleInText('小王发了吗？')).toEqual(['小王']);
    expect(namedPeopleInText('李雷在吗？')).toEqual(['李雷']);
    const { kernel, backend } = setup();
    try {
      await say(backend, '我答应李雷，明天下午三点交周报。', T, 'li-open');
      await say(backend, '我答应陈思远，后天下午三点交周报。', T + 1000, 'chen-open');
      kernel.commitments.compile({ projectId: PROJECT, now: T + 2000 });
      const li = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '李雷交周报了吗？', limit: 8, now: T + 3000, candidateBudget: 512 });
      expect(li.items.some((item) => item.text.includes('收件人：李雷') && item.text.includes('明天下午三点交周报'))).toBe(true);
      expect(li.items.some((item) => item.text.includes('陈思远') || item.text.includes('后天下午三点交周报'))).toBe(false);
      const chen = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '陈思远交周报了吗？', limit: 8, now: T + 3000, candidateBudget: 512 });
      expect(chen.items.some((item) => item.text.includes('收件人：陈思远') && item.text.includes('后天下午三点交周报'))).toBe(true);
      expect(chen.items.some((item) => item.text.includes('李雷') || item.text.includes('明天下午三点交周报'))).toBe(false);
      const ask = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '今天李雷答应我什么了？', limit: 8, now: T + 3000, candidateBudget: 512 });
      expect(ask.items.some((item) => item.text.includes('收件人：李雷'))).toBe(true);
      expect(ask.items.some((item) => item.text.includes('陈思远'))).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('follow-up state changes fail closed when any source reference is missing or unsafe', async () => {
    for (const variant of unsafeRefs) {
      const { kernel, backend } = setup();
      try {
        const openingId = appendRawEvent(kernel, '我下周一之前把海象协议上线报告发你。');
        emitCommitment(kernel, `valid-${variant.name}`, '我下周一之前把海象协议上线报告发你。', [{ eventId: openingId }]);
        emitCommitment(kernel, `unsafe-${variant.name}`, '我下周一之前把海象协议上线报告发你。', [{ eventId: openingId }, variant.make(kernel)], '王医生');
        const result = backend.recall({ agentId: AGENT, projectId: PROJECT, workspaceId: 'ws1', query: '那件事后来怎么样了？', limit: 5, now: T + 1000 });
        const changes = result.items.find((item) => item.tags.includes('state_changes'));
        expect(changes, variant.name).toBeDefined();
        expect(changes!.text).toContain('海象协议上线报告');
        expect(changes!.text, variant.name).not.toContain('王医生');
        expect(changes!.text.split('承诺「').length - 1, variant.name).toBe(1);
      } finally {
        kernel.close();
      }
    }
  });
});
