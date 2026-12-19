import { afterAll, describe, expect, test } from 'bun:test';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/index.js';
import { lifeSensitivityMetadata } from '../src/security/LifeSensitivity.js';

const NOW = Date.UTC(2026, 11, 10, 3, 0);
const PROJECT = 'topic-anchor';
const AGENT = 'companion';
const HOUR = 3_600_000;
const kernels: MemoryKernel[] = [];

function setup(): { kernel: MemoryKernel; backend: KernelAgentMemoryBackend } {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo' });
  kernels.push(kernel);
  return { kernel, backend: new KernelAgentMemoryBackend(kernel, { agentId: AGENT }) };
}

async function say(backend: KernelAgentMemoryBackend, text: string, at: number, turn: string): Promise<string[]> {
  const result = await backend.rememberTurnWithResult({
    agentId: AGENT,
    projectId: PROJECT,
    sessionId: 'topic-session',
    turnId: turn,
    userText: text,
    assistantText: '好。',
    timestamp: at,
  });
  return result.rawEventIds;
}

afterAll(() => {
  for (const kernel of kernels) kernel.close();
});

describe('a generic "后来怎么样了" follow-up (#535 5.1)', () => {
  test('two live topics produce a gated menu instead of a guess', async () => {
    const { kernel, backend } = setup();
    await say(backend, '我下周一之前把海象协议上线报告发你。', NOW, 'a');
    await say(backend, '我下周三之前把鲸鱼协议上线报告发你。', NOW + 1_000, 'b');
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });

    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now: NOW + 3_000 });
    const menu = result.items[0];
    expect(menu?.tags).toContain('topic_anchor_menu');
    expect(menu?.text).toContain('海象协议');
    expect(menu?.text).toContain('鲸鱼协议');
    expect(menu?.text).toContain('mem:');
    expect(result.decisionTrace?.reason).toBe('back_reference_menu');
  });

  test('one topic anchors the query after its time, so the later event is what comes back', async () => {
    const { kernel, backend } = setup();
    await say(backend, '我下周一之前把海象协议上线报告发你。', NOW, 'one');
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 1_000 });
    await say(backend, '海象协议上线报告我已经发了。', NOW + HOUR, 'later');

    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now: NOW + 2 * HOUR });
    expect(result.items.some((item) => item.text.includes('我已经发了'))).toBe(true);
    expect(result.items[0]?.tags ?? []).not.toContain('topic_anchor_menu');
  });

  test('a life-sensitive topic is not used as an anchor or shown', async () => {
    const { kernel, backend } = setup();
    await backend.rememberTurnWithResult({
      agentId: AGENT,
      projectId: PROJECT,
      sessionId: 'topic-session',
      turnId: 'sensitive',
      userText: '我下周三之前把体检报告发你。',
      assistantText: '好。',
      timestamp: NOW,
      metadata: lifeSensitivityMetadata('我下周三之前把体检报告发你。'),
    });
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 1_000 });
    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now: NOW + 2_000 });
    expect(result.items.every((item) => !item.text.includes('体检'))).toBe(true);
    expect(result.items.every((item) => !item.text.includes('topic_anchor_menu'))).toBe(true);
  });

  test('a later state change on the topic is ordered before the raw evidence', async () => {
    const { kernel, backend } = setup();
    await say(backend, '我下周一之前把海象协议上线报告发你。', NOW, 'anchor');
    const changed = await say(backend, '我把海象协议上线报告改到周五。', NOW + HOUR, 'changed');
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + HOUR + 1_000 });
    const commits = kernel.commitments.list({ projectId: PROJECT, now: NOW + HOUR + 1_000 });
    const changedCommitment = commits.find((entry) => entry.content.includes('周五'));
    expect(changedCommitment).toBeDefined();
    kernel.commitments.cancel({
      projectId: PROJECT,
      commitmentId: changedCommitment!.commitmentId,
      evidenceEventId: changed[0]!,
      now: NOW + HOUR + 2_000,
    });

    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now: NOW + 2 * HOUR });
    const first = result.items[0];
    expect(first?.tags).toContain('state_changes');
    expect(first?.text).toContain('仍待办');
    expect(first?.text).toContain('已取消');
    expect(first?.text).toContain('海象协议上线报告');
  });

  test('a long promise keeps a person name whole at the 100-character cut', async () => {
    const { kernel, backend } = setup();
    const content = `我下周四前把${'海象报'.repeat(30)}发给方老师`;
    await say(backend, `${content}。`, NOW, 'clip');
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 1_000 });
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 1_000 })[0]!.recipient).toBe('方老师');
    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now: NOW + 2_000 });
    const changes = result.items.find((item) => item.tags.includes('state_changes'));
    const line = changes?.text.split('\n').find((row) => row.includes('海象报'));
    expect(line).toContain('发给方老师');
    expect(line).not.toMatch(/方老(?!师)/u);
  });

  test('a kinship term stays whole at the 100-character cut', async () => {
    for (const term of ['妈妈', '姐姐', '哥哥']) {
      const { kernel, backend } = setup();
      const content = `我下周四前把${'海象报'.repeat(30)}海发给${term}`;
      await say(backend, `${content}。`, NOW, `kin-${term}`);
      kernel.commitments.compile({ projectId: PROJECT, now: NOW + 1_000 });
      expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 1_000 })[0]!.recipient).toBe(term);
      const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now: NOW + 2_000 });
      const changes = result.items.find((item) => item.tags.includes('state_changes'));
      const line = changes?.text.split('\n').find((row) => row.includes('海象报'));
      expect(line).toContain(`发给${term}`);
    }
  });
});
