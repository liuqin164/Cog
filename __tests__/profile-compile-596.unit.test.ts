import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { assembleSessionContext, type SessionDigest } from '../src/session/index.js';
import { makeTempDir } from './helpers/tmp.js';

const scratch = makeTempDir('cogmem-profile-compile-596-');
const kernels: MemoryKernel[] = [];

const makeKernel = (name: string): MemoryKernel => {
  const kernel = createMemoryKernel({ dbPath: join(scratch, `${name}.db`), projectTimeZone: 'UTC' });
  kernels.push(kernel);
  return kernel;
};

afterAll(() => {
  for (const kernel of kernels) kernel.close();
});

const EMPTY_DIGEST: SessionDigest = { sessionId: 's', entries: [], tail: [], truncated: false };

describe('profile compilation reads the owner, not the transcript (#596)', () => {
  test('echoed agent text and speaker wrappers never become a belief', () => {
    const kernel = makeKernel('echo');
    const projectId = 'echo';
    const event = kernel.recordRawEvent({
      threadId: 't', projectId, role: 'user', content: '另外，记住，你的名字是小虾', occurredAt: 1_000,
    });
    kernel.compileMemory({
      content: 'User: 另外，记住，你的名字是小虾\nAgent: 先把账本翻一下，再去翻账本。',
      projectId,
      type: 'chat',
      createdAt: 1_000,
      sourceEventId: event.eventId,
    }, event.eventId);

    expect(kernel.beliefStore.findByCanonicalKey('user|workflow.sequence.primary|project', projectId)).toHaveLength(0);
    expect(kernel.beliefStore.listByTimeRange(0, Number.MAX_SAFE_INTEGER, { projectId, limit: 20 })).toHaveLength(0);
  });

  test('a user directive reaches the preference ledger without the assistant sequence', async () => {
    const kernel = makeKernel('directive');
    const projectId = 'directive';
    const backend = new KernelAgentMemoryBackend(kernel);
    await backend.rememberTurnWithResult({
      agentId: 'a', projectId, sessionId: 's',
      userText: '以后不要回复我这种模板了',
      assistantText: '好。先把标题去掉，再直接回答。',
      ingestMode: 'immediate_compile',
      timestamp: 2_000,
    });
    await backend.rememberTurnWithResult({
      agentId: 'a', projectId, sessionId: 's',
      userText: '那以后回复我能简短一点吗？你现在回复的太啰嗦了',
      assistantText: '能。',
      ingestMode: 'immediate_compile',
      timestamp: 3_000,
    });
    kernel.profile.compile({ projectId });

    const entries = kernel.profile.entries({ projectId });
    expect(entries.find((entry) => entry.key === 'user.avoids')?.value).toBe('回复我这种模板');
    expect(entries.find((entry) => entry.key === 'user.prefers')?.value).toBe('简短回复');
    expect(entries.some((entry) => entry.value.includes('user:'))).toBe(false);
    expect(kernel.beliefStore.findByCanonicalKey('user|workflow.sequence.primary|project', projectId)).toHaveLength(0);

    const assembly = assembleSessionContext({
      projectId, agentId: 'a', sessionId: 's', targetTokens: 4_000,
      profile: entries.map((entry) => `${entry.ledger}/${entry.key}: ${entry.value}`),
    }, EMPTY_DIGEST);
    const lane = assembly.lanes.find((item) => item.lane === 'profile')!;
    expect(lane.items.map((item) => item.text)).toContain('preferences/user.avoids: 回复我这种模板');
    expect(lane.items.map((item) => item.text)).toContain('preferences/user.prefers: 简短回复');
  });

  test('same-key values supersede and the same value merges evidence', () => {
    const kernel = makeKernel('same-key');
    const projectId = 'same-key';
    const firstEvent = kernel.recordRawEvent({ threadId: 't', projectId, role: 'user', content: '先做 A 再做 B', occurredAt: 1_000 });
    const secondEvent = kernel.recordRawEvent({ threadId: 't', projectId, role: 'user', content: '先做 C 再做 D', occurredAt: 2_000 });
    const candidate = {
      projectId, scope: 'project' as const, subject: 'user',
      predicate: 'workflow.sequence.primary', confidence: 0.8,
      sourceType: 'user_input' as const, extractionReason: 'workflow_rule' as const,
      validityKind: 'open' as const,
    };
    const first = kernel.beliefStore.upsert({
      ...candidate,
      objectValue: { raw: 'A > B', type: 'string' },
      sourceEventId: firstEvent.eventId,
      validFrom: 1_000,
    }, 1_000);
    const second = kernel.beliefStore.upsert({
      ...candidate,
      objectValue: { raw: 'C > D', type: 'string' },
      sourceEventId: secondEvent.eventId,
      validFrom: 2_000,
    }, 2_000);

    expect(second.decision.action).toBe('supersede_existing');
    const history = kernel.beliefStore.findByCanonicalKey(first.belief!.canonicalKey, projectId);
    expect(history.filter((belief) => belief.status === 'active').map((belief) => belief.objectValue.normalized)).toEqual(['C > D']);
    expect(history.find((belief) => belief.objectValue.normalized === 'A > B')!.status).toBe('superseded');

    const repeat = kernel.beliefStore.upsert({
      ...candidate,
      objectValue: { raw: 'C > D', type: 'string' },
      sourceEventId: secondEvent.eventId,
      validFrom: 3_000,
    }, 3_000);
    expect(repeat.belief!.id).toBe(second.belief!.id);
    expect(kernel.beliefStore.findByCanonicalKey(first.belief!.canonicalKey, projectId)
      .filter((belief) => belief.status === 'active')).toHaveLength(1);
  });

  test('re-extracting a source event supersedes the fragment it no longer produces', () => {
    const kernel = makeKernel('repair');
    const projectId = 'repair';
    const event = kernel.recordRawEvent({
      threadId: 't', projectId, role: 'user', content: '以后不要回复我这种模板了', occurredAt: 4_000,
    });
    kernel.beliefStore.upsert({
      projectId, scope: 'project', subject: 'user',
      predicate: 'workflow.sequence.primary',
      objectValue: { raw: 'user: > 把', type: 'string' },
      confidence: 0.8, sourceType: 'user_input', extractionReason: 'workflow_rule',
      sourceEventId: event.eventId, validFrom: 4_000,
      metadata: { extractorRule: 'workflow_sequence' },
    }, 4_000);
    kernel.profile.compile({ projectId });
    expect(kernel.profile.entries({ projectId }).map((entry) => entry.value)).toContain('user: > 把');

    kernel.beliefStore.supersedeExtractedForSourceEvent(event.eventId, projectId, event.occurredAt);
    kernel.compileMemory({
      content: '以后不要回复我这种模板了',
      projectId,
      type: 'chat',
      createdAt: event.occurredAt,
      sourceEventId: event.eventId,
    }, event.eventId);
    kernel.profile.compile({ projectId });

    const entries = kernel.profile.entries({ projectId });
    expect(entries.map((entry) => entry.value)).not.toContain('user: > 把');
    expect(entries.find((entry) => entry.key === 'user.avoids')?.value).toBe('回复我这种模板');
  });
});
