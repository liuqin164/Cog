import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/index.js';

const PROJECT = 'project-sharedsource-boundary';
const NOW = Date.UTC(2026, 11, 11, 3);
const kernels: MemoryKernel[] = [];

function fresh(): { kernel: MemoryKernel; backend: KernelAgentMemoryBackend } {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo', receiptsEnabled: true });
  kernels.push(kernel);
  return { kernel, backend: new KernelAgentMemoryBackend(kernel, { agentId: 'companion' }) };
}

function commitmentId(projectId: string, eventId: string, slot: number): string {
  return `commitment-${createHash('sha256').update(`${projectId}\u0000${eventId}\u0000${slot}`).digest('hex').slice(0, 20)}`;
}
function seedOpened(kernel: MemoryKernel, id: string, eventId: string, content: string, extra: Record<string, unknown> = {}) {
  kernel.eventStore.append({
    streamId: `commitment:${id}`,
    streamType: 'system',
    eventType: 'COMMITMENT_OPENED',
    projectId: PROJECT,
    sourceId: 'commitment',
    occurredAt: NOW + 1_000,
    payload: {
      commitmentId: id,
      owner: 'user',
      content,
      confidence: 'explicit',
      sourceRefs: [{ eventId }],
      openedAt: NOW + 1_000,
      projectId: PROJECT,
      version: 1,
      ...extra,
    },
  });
}
function payload(items: Array<{ content: string; evidenceEventIds: string[] }>) {
  return JSON.stringify({
    schemaVersion: 'memory_extraction.v1',
    entities: [],
    locations: [],
    aliases: [],
    corrections: [],
    promises: items.map((item) => ({
      owner: 'user',
      content: item.content,
      dueText: '',
      dueCondition: '',
      confidence: 0.94,
      evidenceEventIds: item.evidenceEventIds,
    })),
  });
}

async function say(backend: KernelAgentMemoryBackend, text: string, index: number) {
  return backend.rememberTurnWithResult({
    agentId: 'companion',
    projectId: PROJECT,
    sessionId: 's-sharedsource-boundary',
    turnId: `turn-${index}`,
    userText: text,
    assistantText: '收到。',
    timestamp: NOW + index * 1_000,
    timeZone: 'Asia/Tokyo',
  });
}

async function extract(kernel: MemoryKernel, eventId: string, content: string, now: number) {
  return kernel.extractStructuredMemories({
    projectId: PROJECT,
    now,
    eventIds: [eventId],
    generateText: async () => payload([{ content, evidenceEventIds: [eventId] }]),
  });
}

function promiseValues(kernel: MemoryKernel): string[] {
  return kernel.structuredExtractionRecords(PROJECT).filter((record) => record.kind === 'promise').map((record) => record.value);
}

afterAll(() => { for (const kernel of kernels) kernel.close(); });

describe('shared-source missing-value boundary', () => {
  test('same-sentence short->full missing recipient does not open a second commitment', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应把报告发给方老师。', 1);
    const eventId = turn.rawEventIds[0]!;
    const short = '我答应把报告发给';
    const full = '我答应把报告发给方老师';
    await extract(kernel, eventId, short, NOW + 2_000);
    const first = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(first.opened).toBe(1);
    const original = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).find((row) => row.content === short)!;
    expect(original.status).toBe('pending');
    await extract(kernel, eventId, full, NOW + 4_000);
    const second = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 5_000 });
    expect(second.opened).toBe(0);
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 5_000 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(original.commitmentId);
    expect(rows[0]!.content).toBe(short);
    expect(rows[0]!.status).toBe('pending');
    expect(promiseValues(kernel).sort()).toEqual([short, full].sort());
  });

  test('lead recipient short->full missing recipient does not open a second commitment', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '给方老师那边说好了，我答应把报告发出去。', 1);
    const eventId = turn.rawEventIds[0]!;
    const short = '答应把报告发出去';
    const full = '我答应把报告发出去';
    await extract(kernel, eventId, short, NOW + 2_000);
    const first = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(first.opened).toBe(1);
    const original = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).find((row) => row.content === short)!;
    await extract(kernel, eventId, full, NOW + 4_000);
    const second = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 5_000 });
    expect(second.opened).toBe(0);
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 5_000 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(original.commitmentId);
    expect(rows[0]!.content).toBe(short);
    expect(promiseValues(kernel).sort()).toEqual([short, full].sort());
  });

  test('same-sentence full->short present-to-missing recipient does not open or remove old state', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应把报告发给方老师。', 1);
    const eventId = turn.rawEventIds[0]!;
    const full = '我答应把报告发给方老师';
    const short = '我答应把报告发给';
    await extract(kernel, eventId, full, NOW + 2_000);
    const first = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(first.opened).toBe(1);
    const original = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).find((row) => row.content === full)!;
    await extract(kernel, eventId, short, NOW + 4_000);
    const second = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 5_000 });
    expect(second.opened).toBe(0);
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 5_000 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(original.commitmentId);
    expect(rows[0]!.content).toBe(full);
  });

  test('lead recipient full->short present-to-missing recipient does not open or remove old state', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '给方老师那边说好了，我答应把报告发出去。', 1);
    const eventId = turn.rawEventIds[0]!;
    const full = '我答应把报告发出去';
    const short = '答应把报告发出去';
    await extract(kernel, eventId, full, NOW + 2_000);
    const first = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(first.opened).toBe(1);
    const original = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).find((row) => row.content === full)!;
    await extract(kernel, eventId, short, NOW + 4_000);
    const second = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 5_000 });
    expect(second.opened).toBe(0);
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 5_000 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(original.commitmentId);
    expect(rows[0]!.content).toBe(full);
  });

  test('same-source due missing->present does not open a second commitment', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '明天我答应交报告。我答应整理报告。', 1);
    const eventId = turn.rawEventIds[0]!;
    const missing = '我答应整理报告';
    const present = '我答应交报告';
    const rawId = commitmentId(PROJECT, eventId, 0);
    seedOpened(kernel, rawId, eventId, '明天我答应交报告', { owner: 'agent', agentId: 'companion', dueAt: NOW + 86_400_000 });
    const originalId = commitmentId(PROJECT, eventId, 101);
    seedOpened(kernel, originalId, eventId, missing);
    await extract(kernel, eventId, present, NOW + 2_000);
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(compiled.opened).toBe(0);
    const userRows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.owner === 'user');
    expect(userRows).toHaveLength(1);
    expect(userRows[0]!.commitmentId).toBe(originalId);
    expect(userRows[0]!.content).toBe(missing);
    expect(userRows[0]!.dueAt).toBeUndefined();
  });

  test('same-source due present->missing does not open or remove old state', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '明天我答应交报告。我答应整理报告。', 1);
    const eventId = turn.rawEventIds[0]!;
    const present = '我答应交报告';
    const missing = '我答应整理报告';
    const rawId = commitmentId(PROJECT, eventId, 0);
    seedOpened(kernel, rawId, eventId, '明天我答应交报告', { owner: 'agent', agentId: 'companion', dueAt: NOW + 86_400_000 });
    const originalId = commitmentId(PROJECT, eventId, 102);
    seedOpened(kernel, originalId, eventId, present, { dueAt: NOW + 86_400_000 });
    await extract(kernel, eventId, missing, NOW + 2_000);
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(compiled.opened).toBe(0);
    const userRows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.owner === 'user');
    expect(userRows).toHaveLength(1);
    expect(userRows[0]!.commitmentId).toBe(originalId);
    expect(userRows[0]!.content).toBe(present);
    expect(userRows[0]!.dueAt).toBe(NOW + 86_400_000);
  });
});
