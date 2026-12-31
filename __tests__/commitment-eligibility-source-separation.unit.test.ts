import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/index.js';

const PROJECT = 'commitment-source-separation';
const AGENT = 'companion';
const NOW = Date.UTC(2026, 11, 11, 3);
const DAY = 24 * 60 * 60 * 1000;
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
function payload(promises: unknown[]) {
  return JSON.stringify({ schemaVersion: 'memory_extraction.v1', entities: [], locations: [], aliases: [], corrections: [], promises });
}
function promiseItem(content: string, evidence: string[]) {
  return { owner: 'user', content, dueText: '', dueCondition: '', confidence: 0.95, evidenceEventIds: evidence };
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
async function extract(kernel: MemoryKernel, eventId: string, content: string, now = NOW + 3_000) {
  return kernel.extractStructuredMemories({
    projectId: PROJECT, now, eventIds: [eventId],
    generateText: async () => payload([promiseItem(content, [eventId])]),
  });
}

afterAll(() => {
  for (const kernel of kernels) kernel.close();
});

describe('same-source vs disjoint-source provenance separation', () => {
  test('same structured text across disjoint sources opens independent commitment when original provenance proves different recipient', async () => {
    const { kernel, backend } = fresh();
    const oldTurn = await say(backend, '给方老师那边说好了，我答应把报告发出去。', NOW + 1_000, 'teacher-old');
    const oldEventId = oldTurn.rawEventIds[0]!;
    const content = '我答应把报告发出去';
    const oldId = commitmentId(PROJECT, oldEventId, 0);
    seedOpened(kernel, oldId, oldEventId, content, { recipient: '方老师' });
    closeOld(kernel, oldId);
    const newTurn = await say(backend, '给周老师那边说好了，我答应把报告发出去。', NOW + 1_000 + 30 * DAY, 'teacher-new');
    const eventId = newTurn.rawEventIds[0]!;
    const result = await extract(kernel, eventId, content);
    expect(result.promises).toBe(1);
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 + 30 * DAY });
    expect(compiled.opened).toBe(1);
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 + 30 * DAY });
    expect(rows.find((row) => row.commitmentId === oldId)?.status).toBe('completed');
    const freshRow = rows.find((row) => row.commitmentId !== oldId);
    expect(freshRow?.status).toBe('pending');
    expect(freshRow?.content).toBe(content);
    expect(freshRow?.recipient).toBe('周老师');
  });

  test('disjoint provenance does not trust stored old recipient fields', async () => {
    const { kernel, backend } = fresh();
    const content = '我答应把报告发出去';
    const oldTurn = await say(backend, '给方老师那边说好了，我答应把报告发出去。', NOW + 1_000, 'stored-old-recipient');
    const oldEventId = oldTurn.rawEventIds[0]!;
    const oldId = commitmentId(PROJECT, oldEventId, 0);
    seedOpened(kernel, oldId, oldEventId, content, { recipient: '周老师' });
    closeOld(kernel, oldId);
    const newTurn = await say(backend, '给周老师那边说好了，我答应把报告发出去。', NOW + 1_000 + 30 * DAY, 'stored-new-recipient');
    await extract(kernel, newTurn.rawEventIds[0]!, content);
    const opened = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 + 30 * DAY }).opened;
    expect(opened).toBe(1);
    const freshRow = kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 + 30 * DAY }).find((row) => row.commitmentId !== oldId);
    expect(freshRow?.status).toBe('pending');
    expect(freshRow?.recipient).toBe('周老师');
  });

  test('disjoint same original provenance does not auto-open despite differing stored old metadata', async () => {
    const { kernel, backend } = fresh();
    const content = '我答应把报告发出去';
    const oldTurn = await say(backend, '给方老师那边说好了，我答应把报告发出去。', NOW + 1_000, 'same-origin-old');
    const oldEventId = oldTurn.rawEventIds[0]!;
    const oldId = commitmentId(PROJECT, oldEventId, 0);
    seedOpened(kernel, oldId, oldEventId, content, { recipient: '周老师' });
    closeOld(kernel, oldId);
    const newTurn = await say(backend, '给方老师那边说好了，我答应把报告发出去。', NOW + 1_000 + 30 * DAY, 'same-origin-new');
    await extract(kernel, newTurn.rawEventIds[0]!, content);
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 + 30 * DAY });
    expect(compiled.opened).toBe(0);
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 + 30 * DAY }).map((row) => row.commitmentId)).toEqual([oldId]);
  });

  test('disjoint source with missing or ambiguous original provenance does not auto-open', async () => {
    const { kernel, backend } = fresh();
    const content = '我答应把报告发出去';
    const oldTurn = await say(backend, '我答应把报告发出去。我答应把报告发出去。', NOW + 1_000, 'ambiguous-old');
    const oldEventId = oldTurn.rawEventIds[0]!;
    const oldId = commitmentId(PROJECT, oldEventId, 0);
    seedOpened(kernel, oldId, oldEventId, content, { recipient: '周老师' });
    closeOld(kernel, oldId);
    const newTurn = await say(backend, '给周老师那边说好了，我答应把报告发出去。', NOW + 1_000 + 30 * DAY, 'ambiguous-new');
    await extract(kernel, newTurn.rawEventIds[0]!, content);
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 + 30 * DAY });
    expect(compiled.opened).toBe(0);
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 + 30 * DAY }).map((row) => row.commitmentId)).toEqual([oldId]);
  });

  test('no-slot same-source short text does not auto-open a second commitment', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应帮方老师整理资料。', NOW + 1_000, 'same-source-short');
    const eventId = turn.rawEventIds[0]!;
    const full = '我答应帮方老师整理资料';
    const short = '答应帮方老师整理资料';
    await extract(kernel, eventId, full, NOW + 2_000);
    const first = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(first.opened).toBe(1);
    const before = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 });
    expect(before).toHaveLength(1);
    const original = before[0]!;
    expect(original.content).toBe(full);
    await extract(kernel, eventId, short, NOW + 4_000);
    const second = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 5_000 });
    expect(second.opened).toBe(0);
    const after = kernel.commitments.list({ projectId: PROJECT, now: NOW + 5_000 });
    expect(after).toHaveLength(1);
    expect(after[0]).toEqual(original);
    const structuredValues = kernel.structuredExtractionRecords(PROJECT)
      .filter((record) => record.kind === 'promise').map((record) => record.value).sort();
    expect(structuredValues).toEqual([full, short].sort());
  });
});
