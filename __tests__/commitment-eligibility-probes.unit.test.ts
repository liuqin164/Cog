import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/index.js';
import { parseCommitmentDue } from '../src/commitment/CommitmentRecognition.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'commitment-probes';
const AGENT = 'companion';
const NOW = Date.UTC(2026, 11, 11, 3);
const kernels: MemoryKernel[] = [];

function fresh(): { kernel: MemoryKernel; backend: KernelAgentMemoryBackend } {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo', receiptsEnabled: true });
  kernels.push(kernel);
  return { kernel, backend: new KernelAgentMemoryBackend(kernel, { agentId: AGENT }) };
}
async function say(backend: KernelAgentMemoryBackend, text: string, at = NOW, suffix = '0') {
  return backend.rememberTurnWithResult({
    agentId: AGENT, projectId: PROJECT, sessionId: `s-${PROJECT}`, turnId: `${PROJECT}:${suffix}`,
    userText: text, assistantText: '好。', timestamp: at, timeZone: 'Asia/Tokyo',
  });
}
function commitmentId(projectId: string, eventId: string, slot: number): string {
  return `commitment-${createHash('sha256').update(`${projectId}\u0000${eventId}\u0000${slot}`).digest('hex').slice(0, 20)}`;
}
function recordId(projectId: string, value: string, evidence: string[]): string {
  const normalized = value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const ids = [...new Set(evidence)].sort();
  return `promise-${createHash('sha256').update(`${projectId}\u0000${normalized}\u0000${ids.join(',')}`).digest('hex').slice(0, 24)}`;
}
function payload(promises: unknown[]) {
  return JSON.stringify({ schemaVersion: 'memory_extraction.v1', entities: [], locations: [], aliases: [], corrections: [], promises });
}
function promiseItem(owner: string | undefined, content: string, evidence: string[], confidence = 0.95, extra: Record<string, unknown> = {}) {
  return { owner, content, dueText: '', dueCondition: '', confidence, evidenceEventIds: evidence, ...extra };
}
function seedOpened(kernel: MemoryKernel, id: string, eventId: string, content: string, extra: Record<string, unknown> = {}) {
  kernel.eventStore.append({
    streamId: `commitment:${id}`, streamType: 'system', eventType: 'COMMITMENT_OPENED', projectId: PROJECT, sourceId: 'commitment', occurredAt: NOW + 1_000,
    payload: { commitmentId: id, owner: 'user', content, confidence: 'explicit', sourceRefs: [{ eventId }], openedAt: NOW + 1_000, projectId: PROJECT, version: 1, ...extra },
  });
}
function closeOld(kernel: MemoryKernel, id: string) {
  kernel.eventStore.append({
    streamId: `commitment:${id}`, streamType: 'system', eventType: 'COMMITMENT_CLOSED', projectId: PROJECT, sourceId: 'commitment', occurredAt: NOW + 2_000,
    payload: { commitmentId: id, projectId: PROJECT, status: 'completed', closedAt: NOW + 2_000, sourceRefs: [], version: 2 },
  });
}
function promiseRows(kernel: MemoryKernel): Array<{ id: string; evidence: string[] }> {
  return kernel.structuredExtractionRecords(PROJECT).filter((record) => record.kind === 'promise').map((record) => ({ id: record.id, evidence: [...record.evidenceEventIds].sort() }));
}
async function seedStructured(kernel: MemoryKernel, eventId: string, content: string) {
  await kernel.extractStructuredMemories({
    projectId: PROJECT, now: NOW + 3_000, eventIds: [eventId],
    generateText: async () => payload([promiseItem('user', content, [eventId])]),
  });
}

afterAll(() => {
  for (const kernel of kernels) kernel.close();
});

describe('probe group 1: stable identity and source-exact facts', () => {
  test('different provable date under old closed slot opens an independent stable commitment', async () => {
    const { kernel, backend } = fresh();
    const oldTurn = await say(backend, '我明天把报告发给许宁。', NOW + 1_000, 'date-old');
    const turn = await say(backend, '我后天把报告发给许宁。', NOW + 1_500, 'date');
    const oldEventId = oldTurn.rawEventIds[0]!;
    const eventId = turn.rawEventIds[0]!;
    const oldContent = '我明天把报告发给许宁';
    const content = '我后天把报告发给许宁';
    const newDue = parseCommitmentDue('后天', NOW + 1_500, 'Asia/Tokyo').dueAt!;
    const oldDue = parseCommitmentDue('明天', NOW + 1_000, 'Asia/Tokyo').dueAt!;
    const oldId = commitmentId(PROJECT, oldEventId, 0);
    seedOpened(kernel, oldId, oldEventId, oldContent, { dueAt: oldDue, recipient: '许宁' });
    closeOld(kernel, oldId);
    await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 2_000, eventIds: [eventId],
      generateText: async () => payload([promiseItem('user', content, [eventId])]),
    });
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === content || row.commitmentId === oldId);
    expect(compiled.opened).toBe(1);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.commitmentId === oldId)?.status).toBe('completed');
    const freshRow = rows.find((row) => row.commitmentId !== oldId);
    expect(freshRow?.status).toBe('pending');
    expect(freshRow?.dueAt).toBe(newDue);
    expect(freshRow?.dueAt).not.toBe(oldDue);
    expect(freshRow?.recipient).toBe('许宁');
  });

  test('old metadata-only date difference on an old closed slot reuses the old state', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我明天把报告发给许宁。', NOW + 1_000, 'date-metadata');
    const eventId = turn.rawEventIds[0]!;
    const content = '我明天把报告发给许宁';
    const oldDue = parseCommitmentDue('月底', NOW + 1_000, 'Asia/Tokyo').dueAt!;
    const oldId = commitmentId(PROJECT, eventId, 0);
    seedOpened(kernel, oldId, eventId, content, { dueAt: oldDue, recipient: '许宁' });
    closeOld(kernel, oldId);
    await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 2_000, eventIds: [eventId],
      generateText: async () => payload([promiseItem('user', content, [eventId])]),
    });
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === content);
    expect(compiled.opened).toBe(0);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(oldId);
    expect(rows[0]!.status).toBe('completed');
  });

  test('explicit different recipient under old closed fact opens an independent stable commitment', async () => {
    const { kernel, backend } = fresh();
    const oldTurn = await say(backend, '我答应把报告发给唐叔。', NOW + 1_000, 'recipient-old');
    const turn = await say(backend, '我答应把报告发给许宁。', NOW + 1_500, 'recipient');
    const oldEventId = oldTurn.rawEventIds[0]!;
    const eventId = turn.rawEventIds[0]!;
    const oldContent = '我答应把报告发给唐叔';
    const content = '我答应把报告发给许宁';
    const oldId = commitmentId(PROJECT, oldEventId, 101);
    seedOpened(kernel, oldId, oldEventId, oldContent, { recipient: '唐叔' });
    closeOld(kernel, oldId);
    await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 2_000, eventIds: [eventId],
      generateText: async () => payload([promiseItem('user', content, [eventId])]),
    });
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === content || row.commitmentId === oldId);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.commitmentId === oldId)?.status).toBe('completed');
    const freshRow = rows.find((row) => row.commitmentId !== oldId);
    expect(freshRow?.status).toBe('pending');
    expect(freshRow?.recipient).toBe('许宁');
  });

  test('same fact with differing old recipient metadata keeps the old closed state without auto-open', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应把报告发给许宁。', NOW + 1_000, 'recipient-metadata');
    const eventId = turn.rawEventIds[0]!;
    const content = '我答应把报告发给许宁';
    const oldId = commitmentId(PROJECT, eventId, 101);
    seedOpened(kernel, oldId, eventId, content, { recipient: '唐叔' });
    closeOld(kernel, oldId);
    await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 2_000, eventIds: [eventId],
      generateText: async () => payload([promiseItem('user', content, [eventId])]),
    });
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === content);
    expect(compiled.opened).toBe(0);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(oldId);
    expect(rows[0]!.status).toBe('completed');
  });

  test('same-source fact with both explicit different recipients is not swallowed by old closed state', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应交报告给唐叔。我答应交报告给许宁。', NOW + 1_000, 'substring');
    const eventId = turn.rawEventIds[0]!;
    const oldContent = '我答应交报告给唐叔';
    const newContent = '我答应交报告给许宁';
    const oldId = commitmentId(PROJECT, eventId, 102);
    seedOpened(kernel, oldId, eventId, oldContent, { recipient: '唐叔' });
    closeOld(kernel, oldId);
    await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 2_000, eventIds: [eventId],
      generateText: async () => payload([promiseItem('user', newContent, [eventId])]),
    });
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 });
    expect(rows.find((row) => row.commitmentId === oldId)?.status).toBe('completed');
    const freshRow = rows.find((row) => row.commitmentId !== oldId);
    expect(freshRow?.status).toBe('pending');
    expect(freshRow?.content).toBe(newContent);
    expect(freshRow?.recipient).toBe('许宁');
  });

  test('shorter sentence over an old open raw slot reuses the old state without duplicate opening', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我明天把报告发给许宁。', NOW + 1_000, 'substring-open');
    const eventId = turn.rawEventIds[0]!;
    const oldContent = '我明天把报告发给许宁';
    const newContent = '明天把报告发给许宁';
    const oldDue = parseCommitmentDue('明天', NOW + 1_000, 'Asia/Tokyo').dueAt!;
    const oldId = commitmentId(PROJECT, eventId, 0);
    seedOpened(kernel, oldId, eventId, oldContent, { dueAt: oldDue, recipient: '许宁' });
    await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 2_000, eventIds: [eventId],
      generateText: async () => payload([promiseItem('user', newContent, [eventId])]),
    });
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(compiled.opened).toBe(0);
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.status === 'pending');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(oldId);
    expect(rows[0]!.content).toBe(oldContent);
  });

  test('disjoint same-text same-date evidence stays separate in structured records and does not duplicate open commitments', async () => {
    const { kernel, backend } = fresh();
    const first = await say(backend, '我答应帮方老师整理资料。', NOW + 1_000, 'disjoint-a');
    const second = await say(backend, '我答应帮方老师整理资料。', NOW + 1_500, 'disjoint-b');
    const e1 = first.rawEventIds[0]!;
    const e2 = second.rawEventIds[0]!;
    const content = '我答应帮方老师整理资料';
    const result = await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 2_000, eventIds: [e1, e2],
      generateText: async () => payload([
        promiseItem('user', content, [e1]),
        promiseItem('user', content, [e2]),
      ]),
    });
    expect(result.promises).toBe(2);
    const rows = promiseRows(kernel);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.evidence).sort()).toEqual([[e1], [e2]].sort((a, b) => String(a).localeCompare(String(b))));
    expect(rows.some((row) => row.id === recordId(PROJECT, `user:${content}`, [e1]))).toBe(true);
    expect(rows.some((row) => row.id === recordId(PROJECT, `user:${content}`, [e2]))).toBe(true);
    await kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === content && row.status === 'pending'))
      .toHaveLength(1);
  });

  test('unprovable same fact with disjoint old closed state does not duplicate auto-open', async () => {
    const { kernel, backend } = fresh();
    const first = await say(backend, '我答应帮方老师整理资料。', NOW + 1_000, 'samefact-a');
    const second = await say(backend, '我答应帮方老师整理资料。', NOW + 1_500, 'samefact-b');
    const e1 = first.rawEventIds[0]!;
    const e2 = second.rawEventIds[0]!;
    const content = '我答应帮方老师整理资料';
    const oldId = commitmentId(PROJECT, e1, 103);
    seedOpened(kernel, oldId, e1, content);
    closeOld(kernel, oldId);
    await seedStructured(kernel, e2, content);
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 }).filter((row) => row.content === content);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(oldId);
    expect(rows[0]!.status).toBe('completed');
    expect(promiseRows(kernel)).toHaveLength(1);
    expect(promiseRows(kernel)[0]!.evidence).toEqual([e2]);
  });
});

describe('probe group 2: receipt lookup beyond display pagination and ambiguity', () => {
  function seedMany(kernel: MemoryKernel, eventId: string, targetContent: string, count: number): { targetId: string } {
    for (let index = 0; index < count; index += 1) {
      const id = commitmentId(PROJECT, eventId, 200 + index);
      seedOpened(kernel, id, eventId, `批量任务${index}`);
    }
    const targetId = commitmentId(PROJECT, eventId, 999);
    seedOpened(kernel, targetId, eventId, targetContent, { recipient: '方老师' });
    return { targetId };
  }

  test('exact target beyond 100 display rows is found for confirm and forget without tentative append or wrong close', async () => {
    const confirmKernel = fresh();
    const turn = await say(confirmKernel.backend, '我答应帮方老师整理资料。', NOW + 1_000, 'many-confirm');
    const eventId = turn.rawEventIds[0]!;
    const content = '我答应帮方老师整理资料';
    const { targetId } = seedMany(confirmKernel.kernel, eventId, content, 110);
    const beforeOpen = confirmKernel.kernel.commitments.audit({ projectId: PROJECT }).filter((row) => row.eventType === 'COMMITMENT_OPENED').length;
    const confirmed = confirmKernel.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: eventId, action: 'confirm', actor: 'tester', content, now: NOW + 2_000,
    });
    expect(confirmed.commitment?.commitmentId).toBe(targetId);
    expect(confirmKernel.kernel.commitments.audit({ projectId: PROJECT }).filter((row) => row.eventType === 'COMMITMENT_OPENED').length).toBe(beforeOpen);

    const forgetKernel = fresh();
    const turn2 = await say(forgetKernel.backend, '我答应帮方老师整理资料。', NOW + 1_000, 'many-forget');
    const eventId2 = turn2.rawEventIds[0]!;
    const target2 = seedMany(forgetKernel.kernel, eventId2, content, 110).targetId;
    const forgot = forgetKernel.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: eventId2, action: 'forget', actor: 'tester', content, now: NOW + 2_000,
    });
    expect(forgot.commitment).toBeUndefined();
    const closed = forgetKernel.kernel.commitments.audit({ projectId: PROJECT }).filter((row) => row.eventType === 'COMMITMENT_CLOSED');
    expect(closed).toHaveLength(1);
    expect(closed[0]!.commitmentId).toBe(target2);
    expect(forgetKernel.kernel.commitments.countOpen({ projectId: PROJECT, now: NOW + 2_000 })).toBe(110);
  });

  test('two-way exact ambiguity leaves both existing targets intact for confirm and forget', async () => {
    for (const action of ['confirm', 'forget'] as const) {
      const { kernel, backend } = fresh();
      const turn = await say(backend, '我答应帮方老师整理资料。', NOW + 1_000, `amb-${action}`);
      const eventId = turn.rawEventIds[0]!;
      const content = '我答应帮方老师整理资料';
      const oldA = commitmentId(PROJECT, eventId, 300);
      const oldB = commitmentId(PROJECT, eventId, 301);
      seedOpened(kernel, oldA, eventId, content, { recipient: '方老师' });
      seedOpened(kernel, oldB, eventId, content, { recipient: '方老师' });
      const result = kernel.reviewCommitmentReceipt({
        projectId: PROJECT, sourceEventId: eventId, action, actor: 'tester', content, now: NOW + 2_000,
      });
      expect(result.commitment).toBeUndefined();
      const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 }).filter((row) => row.content === content);
      expect(rows.map((row) => row.commitmentId).sort()).toEqual([oldA, oldB].sort());
      expect(rows.every((row) => row.status !== 'cancelled' && row.status !== 'completed')).toBe(true);
      expect(kernel.commitments.audit({ projectId: PROJECT }).filter((row) => row.eventType === 'COMMITMENT_OPENED').length).toBe(2);
      expect(kernel.commitments.audit({ projectId: PROJECT }).filter((row) => row.eventType === 'COMMITMENT_CLOSED').length).toBe(0);
    }
  });
});

describe('probe group 3: structured extraction batch validation before clearing old records', () => {
  test('malformed promise elements and fields keep old valid promise records', async () => {
    const variants: Array<Record<string, unknown>> = [
      { owner: 'user' },
      promiseItem('system', '我答应帮方老师整理资料', ['__E__']),
      promiseItem('user', '我答应帮方老师整理资料', ['missing-event']),
      promiseItem('user', '我答应帮方老师整理资料', []),
      promiseItem('user', '我答应帮方老师整理资料', ['__E__'], undefined as unknown as number, { confidence: undefined }),
      promiseItem('user', '我答应帮方老师整理资料', ['__E__'], '0.95' as unknown as number),
      { owner: 'user', content: '我答应帮方老师整理资料', confidence: 0.95, evidenceEventIds: ['__E__'] },
      null as unknown as Record<string, unknown>,
    ];
    for (const [index, variant] of variants.entries()) {
      const { kernel, backend } = fresh();
      const turn = await say(backend, '我答应帮方老师整理资料。', NOW + 1_000, `malformed-${index}`);
      const eventId = turn.rawEventIds[0]!;
      const content = '我答应帮方老师整理资料';
      await seedStructured(kernel, eventId, content);
      const original = promiseRows(kernel)[0]!;
      const raw = JSON.parse(payload([variant]).replaceAll('__E__', eventId)) as { promises: unknown[] };
      const result = await kernel.extractStructuredMemories({
        projectId: PROJECT, now: NOW + 4_000, eventIds: [eventId], generateText: async () => JSON.stringify(raw),
      });
      expect(result.promises).toBe(0);
      expect(promiseRows(kernel)).toEqual([original]);
    }
  });

  test('ambiguous source-backed promise keeps the old valid promise record', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应帮方老师整理资料。我答应明天交报告。我明天交报告。', NOW + 1_000, 'ambiguous-source');
    const eventId = turn.rawEventIds[0]!;
    await seedStructured(kernel, eventId, '我答应帮方老师整理资料');
    const original = promiseRows(kernel)[0]!;
    const result = await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 4_000, eventIds: [eventId],
      generateText: async () => payload([promiseItem('user', '明天交报告', [eventId])]),
    });
    expect(result.promises).toBe(0);
    expect(promiseRows(kernel)).toEqual([original]);
  });

  test('valid backed new result merges without clearing an old valid promise record', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应帮方老师整理资料。我答应明天给周老师把预算表发出去。', NOW + 1_000, 'backed-new');
    const eventId = turn.rawEventIds[0]!;
    const oldContent = '我答应帮方老师整理资料';
    const newContent = '我答应明天给周老师把预算表发出去';
    await seedStructured(kernel, eventId, oldContent);
    const original = promiseRows(kernel)[0]!;
    const result = await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 4_000, eventIds: [eventId],
      generateText: async () => payload([promiseItem('user', newContent, [eventId])]),
    });
    expect(result.promises).toBe(1);
    const rows = promiseRows(kernel);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === original.id)).toEqual(original);
    const values = kernel.structuredExtractionRecords(PROJECT).filter((record) => record.kind === 'promise').map((record) => record.value);
    expect(values).toContain(newContent);
  });

  test('unbacked guess skips without a slot and keeps the old valid promise record', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应帮方老师整理资料。', NOW + 1_000, 'unbacked');
    const eventId = turn.rawEventIds[0]!;
    const content = '我答应帮方老师整理资料';
    await seedStructured(kernel, eventId, content);
    const original = promiseRows(kernel)[0]!;
    const result = await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 4_000, eventIds: [eventId],
      generateText: async () => payload([promiseItem('user', '明天是否提交仍未知', [eventId])]),
    });
    expect(result.promises).toBe(0);
    expect(promiseRows(kernel)).toEqual([original]);
  });

  test('multi-batch malformed output preserves its scope while a valid empty batch clears only its processed scope', async () => {
    const { kernel, backend } = fresh();
    const e1Turn = await say(backend, '我答应帮方老师整理资料。', NOW + 1_000, 'batch-a');
    const e5Turn = await say(backend, '我答应明天给周老师把预算表发出去。', NOW + 5_000, 'batch-b');
    const e1 = e1Turn.rawEventIds[0]!;
    const e5 = e5Turn.rawEventIds[0]!;
    const filler: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const event = await say(backend, `普通记录 ${index} 用于批量窗口。`, NOW + 2_000 + index, `fill-${index}`);
      filler.push(event.rawEventIds[0]!);
    }
    const content1 = '我答应帮方老师整理资料';
    const content5 = '我答应明天给周老师把预算表发出去';
    await seedStructured(kernel, e1, content1);
    await seedStructured(kernel, e5, content5);
    const before = promiseRows(kernel);
    expect(before).toHaveLength(2);
    const result = await kernel.extractStructuredMemories({
      projectId: PROJECT, now: NOW + 10_000, eventIds: [e1, ...filler, e5], batchSize: 4,
      generateText: async (_system, user) => {
        const prompt = JSON.parse(user) as { rawLedgerEvents: Array<{ eventId: string }> };
        const ids = prompt.rawLedgerEvents.map((event) => event.eventId);
        if (ids.includes(e1)) return payload([{ owner: 'user', content: '', dueText: '', dueCondition: '', confidence: 0.95, evidenceEventIds: [e1] }]);
        return payload([]);
      },
    });
    expect(result.promises).toBe(0);
    const after = promiseRows(kernel);
    expect(after).toEqual(before.filter((row) => row.evidence.includes(e1)));
  });
});
