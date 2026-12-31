import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/index.js';
import { parseCommitmentDue } from '../src/commitment/CommitmentRecognition.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'commitment-final';
const AGENT = 'companion';
const NOW = Date.UTC(2026, 11, 11, 3);
const kernels: MemoryKernel[] = [];

function fresh(dbPath = ':memory:'): { kernel: MemoryKernel; backend: KernelAgentMemoryBackend } {
  const kernel = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Tokyo', receiptsEnabled: true });
  kernels.push(kernel);
  return { kernel, backend: new KernelAgentMemoryBackend(kernel, { agentId: AGENT }) };
}

async function say(backend: KernelAgentMemoryBackend, text: string, at = NOW, suffix = '0') {
  return backend.rememberTurnWithResult({
    agentId: AGENT,
    projectId: PROJECT,
    sessionId: `s-${PROJECT}`,
    turnId: `${PROJECT}:${at}:${suffix}`,
    userText: text,
    assistantText: '好。',
    timestamp: at,
    timeZone: 'Asia/Tokyo',
  });
}

async function sayAssistant(backend: KernelAgentMemoryBackend, userText: string, assistantText: string, at = NOW, suffix = '0') {
  return backend.rememberTurnWithResult({
    agentId: AGENT,
    projectId: PROJECT,
    sessionId: `s-${PROJECT}`,
    turnId: `${PROJECT}:${at}:${suffix}`,
    userText,
    assistantText,
    timestamp: at,
    timeZone: 'Asia/Tokyo',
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

function payload(promises: Array<{ owner?: string; content: string; evidenceEventIds: string[]; confidence?: number }>) {
  return JSON.stringify({
    schemaVersion: 'memory_extraction.v1',
    entities: [],
    locations: [],
    aliases: [],
    corrections: [],
    promises: promises.map((item) => ({
      owner: item.owner ?? 'user',
      content: item.content,
      dueText: '',
      dueCondition: '',
      confidence: item.confidence ?? 0.95,
      evidenceEventIds: item.evidenceEventIds,
    })),
  });
}

function promiseRows(kernel: MemoryKernel): number {
  return (kernel.factStore.getDatabase().query(
    "SELECT COUNT(*) AS n FROM memory_structured_extractions WHERE project_id=? AND kind='promise'",
  ).get(PROJECT) as { n: number }).n;
}

function seedOldOpened(kernel: MemoryKernel, id: string, eventId: string, content: string, extra: Record<string, unknown> = {}) {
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

function closeOld(kernel: MemoryKernel, id: string, status: 'completed' | 'cancelled' = 'completed') {
  kernel.eventStore.append({
    streamId: `commitment:${id}`,
    streamType: 'system',
    eventType: 'COMMITMENT_CLOSED',
    projectId: PROJECT,
    sourceId: 'commitment',
    occurredAt: NOW + 2_000,
    payload: {
      commitmentId: id,
      projectId: PROJECT,
      status,
      closedAt: NOW + 2_000,
      sourceRefs: [],
      version: 2,
    },
  });
}

afterAll(() => {
  for (const kernel of kernels) kernel.close();
});

describe('route 2 structured promises and stable state', () => {
  test('rejected model promise writes no placeholder row and stats stay zero', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '明天是否提交仍未知。');
    const eventId = turn.rawEventIds[0]!;
    const result = await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 1_000,
      eventIds: [eventId],
      generateText: async () => payload([{ content: '明天是否提交仍未知', evidenceEventIds: [eventId] }]),
    });
    expect(result.promises).toBe(0);
    expect(result.records).toBe(0);
    expect(promiseRows(kernel)).toBe(0);
    expect(kernel.structuredExtractionRecords(PROJECT).filter((record) => record.kind === 'promise')).toEqual([]);
  });

  test('successful empty re-extraction clears only processed promises; failed or malformed extraction preserves multi-source promise', async () => {
    const { kernel, backend } = fresh();
    const first = await say(backend, '我答应给方老师把报告发出去。', NOW + 1_000, 'a');
    const second = await say(backend, '我答应给方老师把报告发出去。', NOW + 1_500, 'b');
    const e1 = first.rawEventIds[0]!;
    const e2 = second.rawEventIds[0]!;
    const content = '我答应给方老师把报告发出去';
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: [e1, e2],
      generateText: async () => payload([{ content, evidenceEventIds: [e2, e1, e2] }]),
    });
    let record = kernel.structuredExtractionRecords(PROJECT).find((item) => item.kind === 'promise');
    expect(record?.evidenceEventIds.slice().sort()).toEqual([e1, e2].sort());
    expect(record?.id).toBe(recordId(PROJECT, `user:${content}`, [e1, e2]));
    const originalId = record!.id;

    for (const bad of [
      async () => { throw new Error('provider timeout'); },
      async () => 'not json',
      async () => '{"schemaVersion":"memory_extraction.v1","entities":[],"locations":[],"aliases":[],"corrections":[],"promises":[]',
      async () => '{"schemaVersion":"memory_extraction.v1","entities":[],"locations":[],"aliases":[],"corrections":[]}',
    ]) {
      const result = await kernel.extractStructuredMemories({
        projectId: PROJECT,
        now: NOW + 3_000,
        eventIds: [e1],
        generateText: bad,
      });
      expect(result.promises).toBe(0);
      record = kernel.structuredExtractionRecords(PROJECT).find((item) => item.kind === 'promise');
      expect(record?.id).toBe(originalId);
      expect(record?.evidenceEventIds.slice().sort()).toEqual([e1, e2].sort());
    }

    const empty = await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 4_000,
      eventIds: [e1],
      generateText: async () => payload([]),
    });
    expect(empty.promises).toBe(0);
    record = kernel.structuredExtractionRecords(PROJECT).find((item) => item.kind === 'promise');
    expect(record?.id).toBe(originalId);
    expect(record?.evidenceEventIds.slice().sort()).toEqual([e1, e2].sort());

    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 5_000,
      eventIds: [e1, e2],
      generateText: async () => payload([]),
    });
    expect(promiseRows(kernel)).toBe(0);
  });

  test('successful empty re-extraction of a single-source promise leaves no structured residue', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应帮方老师整理资料。');
    const eventId = turn.rawEventIds[0]!;
    const content = '我答应帮方老师整理资料';
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 1_000,
      eventIds: [eventId],
      generateText: async () => payload([{ content, evidenceEventIds: [eventId] }]),
    });
    expect(promiseRows(kernel)).toBe(1);
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: [eventId],
      generateText: async () => payload([]),
    });
    expect(promiseRows(kernel)).toBe(0);
    expect(kernel.structuredExtractionRecords(PROJECT).filter((record) => record.kind === 'promise')).toEqual([]);
  });

  test('same-fact promise merge uses sorted deduped evidence, exact metadata, and recomputes promise recordId only', async () => {
    const { kernel, backend } = fresh();
    const first = await say(backend, '明天我答应给方老师把报告发出去。', NOW + 1_000, 'same-a');
    const second = await say(backend, '明天我答应给方老师把报告发出去。', NOW + 1_500, 'same-b');
    const third = await say(backend, '月底我答应给方老师把报告发出去。', NOW + 2_000, 'same-c');
    const e1 = first.rawEventIds[0]!;
    const e2 = second.rawEventIds[0]!;
    const e3 = third.rawEventIds[0]!;
    const content = '我答应给方老师把报告发出去';
    const result = await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 3_000,
      eventIds: [e1, e2],
      generateText: async () => payload([
        { content, evidenceEventIds: [e2, e1, e2] },
        { content, evidenceEventIds: [e1, e2], confidence: 0.9 },
      ]),
    });
    expect(result.promises).toBe(1);
    let records = kernel.structuredExtractionRecords(PROJECT).filter((record) => record.kind === 'promise');
    expect(records).toHaveLength(1);
    expect(records[0]!.evidenceEventIds.slice().sort()).toEqual([e1, e2].sort());
    expect(records[0]!.id).toBe(recordId(PROJECT, `user:${content}`, [e1, e2]));

    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 4_000,
      eventIds: [e3],
      generateText: async () => payload([{ content, evidenceEventIds: [e3] }]),
    });
    records = kernel.structuredExtractionRecords(PROJECT).filter((record) => record.kind === 'promise');
    expect(records).toHaveLength(2);
    expect(records.some((record) => record.evidenceEventIds.includes(e1) && record.evidenceEventIds.includes(e2))).toBe(true);
    expect(records.some((record) => record.evidenceEventIds.length === 1 && record.evidenceEventIds[0] === e3)).toBe(true);
    expect(records.filter((record) => record.evidenceEventIds.length === 1)[0]!.id)
      .toBe(recordId(PROJECT, `user:${content}`, [e3]));
  });

  test('disjoint batched evidence for one promise stays separate in structured records without duplicate auto-open', async () => {
    const { kernel, backend } = fresh();
    const content = '我答应帮方老师整理资料';
    const eventIds: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const turn = await say(backend, '我答应帮方老师整理资料。', NOW + 1_000 + index, `batch-${index}`);
      eventIds.push(turn.rawEventIds[0]!);
    }
    const result = await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds,
      batchSize: 4,
      generateText: async (_system, user) => {
        const parsed = JSON.parse(user) as { rawLedgerEvents: Array<{ eventId: string }> };
        return payload([{ content, evidenceEventIds: parsed.rawLedgerEvents.map((event) => event.eventId).reverse() }]);
      },
    });
    expect(result.promises).toBe(2);
    const records = kernel.structuredExtractionRecords(PROJECT).filter((record) => record.kind === 'promise');
    expect(records).toHaveLength(2);
    const evidenceSets = records.map((record) => record.evidenceEventIds.slice().sort()).sort((a, b) => a[0]!.localeCompare(b[0]!));
    expect(evidenceSets).toEqual([eventIds.slice(0, 4).sort(), eventIds.slice(4)].sort((a, b) => a[0]!.localeCompare(b[0]!)));
    for (const record of records) {
      expect(record.id).toBe(recordId(PROJECT, `user:${content}`, record.evidenceEventIds));
    }
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const pending = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === content && row.status === 'pending');
    expect(pending).toHaveLength(1);
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 });
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 }).filter((row) => row.content === content && row.status === 'pending').map((row) => row.commitmentId))
      .toEqual([pending[0]!.commitmentId]);
  });

  test('same-event real raw promise keeps its old unique slot ID when structured extraction observes it', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应明天把报告发你。', NOW + 1_000, 'same-event');
    const eventId = turn.rawEventIds[0]!;
    const oldId = commitmentId(PROJECT, eventId, 0);
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 1_500,
      eventIds: [eventId],
      generateText: async () => payload([{ content: '我答应明天把报告发你', evidenceEventIds: [eventId] }]),
    });
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 }).filter((row) => row.content.includes('报告'));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(oldId);
  });

  test('pre-seeded old-101 closed state is reused across extraction, reorder, delete, restart, and smarter stable IDs never reopen it', async () => {
    const dir = makeTempDir('cogmem-commitment-final-');
    const dbPath = join(dir, 'memory.sqlite');
    try {
      const first = fresh(dbPath);
      const turn = await say(first.backend, '我答应给方老师把报告发出去。', NOW + 1_000, 'old101');
      const eventId = turn.rawEventIds[0]!;
      const content = '我答应给方老师把报告发出去';
      const oldId = commitmentId(PROJECT, eventId, 101);
      seedOldOpened(first.kernel, oldId, eventId, content);
      closeOld(first.kernel, oldId);
      await first.kernel.extractStructuredMemories({
        projectId: PROJECT,
        now: NOW + 2_000,
        eventIds: [eventId],
        generateText: async () => payload([{ content, evidenceEventIds: [eventId] }]),
      });
      const compiled = first.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
      expect(compiled.opened).toBe(0);
      expect(compiled.closed).toBe(0);
      let rows = first.kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === content);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.commitmentId).toBe(oldId);
      expect(rows[0]!.status).toBe('completed');
      expect(first.kernel.commitments.audit({ projectId: PROJECT, commitmentId: oldId }).map((audit) => audit.eventType))
        .toEqual(['COMMITMENT_OPENED', 'COMMITMENT_CLOSED']);

      const other = await say(first.backend, '我答应明天给周老师把预算表发出去。', NOW, 'other');
      await first.kernel.extractStructuredMemories({
        projectId: PROJECT,
        now: NOW + 4_000,
        eventIds: [other.rawEventIds[0]!],
        generateText: async () => payload([{ content: '我答应明天给周老师把预算表发出去', evidenceEventIds: [other.rawEventIds[0]!], confidence: 0.99 }]),
      });
      first.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 5_000 });
      rows = first.kernel.commitments.list({ projectId: PROJECT, now: NOW + 5_000 });
      expect(rows.find((row) => row.commitmentId === oldId)?.status).toBe('completed');
      const otherRow = rows.find((row) => row.content.includes('预算表'));
      expect(otherRow?.status).toBe('pending');
      const otherId = otherRow!.commitmentId;
      expect(otherId).not.toBe(oldId);
      expect(otherId).not.toBe(commitmentId(PROJECT, other.rawEventIds[0]!, 100));
      expect(otherId).not.toBe(commitmentId(PROJECT, other.rawEventIds[0]!, 101));

      await first.kernel.extractStructuredMemories({
        projectId: PROJECT,
        now: NOW + 6_000,
        eventIds: [other.rawEventIds[0]!],
        generateText: async () => payload([]),
      });
      await first.kernel.extractStructuredMemories({
        projectId: PROJECT,
        now: NOW + 7_000,
        eventIds: [eventId],
        generateText: async () => payload([{ content, evidenceEventIds: [eventId], confidence: 0.7 }]),
      });
      first.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 8_000 });
      rows = first.kernel.commitments.list({ projectId: PROJECT, now: NOW + 8_000 }).filter((row) => row.content === content);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.commitmentId).toBe(oldId);
      expect(rows[0]!.status).toBe('completed');
      first.kernel.close();
      const restarted = fresh(dbPath);
      restarted.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 9_000 });
      rows = restarted.kernel.commitments.list({ projectId: PROJECT, now: NOW + 9_000 }).filter((row) => row.content === content);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.commitmentId).toBe(oldId);
      expect(rows[0]!.status).toBe('completed');
    } finally {
      for (const kernel of kernels) kernel.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reminded and snoozed old state stays attached to the same ID without drift', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应给方老师把报告发出去。', NOW + 1_000, 'snooze');
    const eventId = turn.rawEventIds[0]!;
    const content = '我答应给方老师把报告发出去';
    const oldId = commitmentId(PROJECT, eventId, 102);
    seedOldOpened(kernel, oldId, eventId, content);
    kernel.eventStore.append({
      streamId: `commitment:${oldId}`, streamType: 'system', eventType: 'COMMITMENT_SURFACED', projectId: PROJECT, sourceId: 'commitment', occurredAt: NOW + 1_500,
      payload: { commitmentId: oldId, projectId: PROJECT, dueKey: 0, at: NOW + 1_500 },
    });
    kernel.eventStore.append({
      streamId: `commitment:${oldId}`, streamType: 'system', eventType: 'COMMITMENT_SNOOZED', projectId: PROJECT, sourceId: 'commitment', occurredAt: NOW + 1_600,
      payload: { commitmentId: oldId, projectId: PROJECT, dueKey: 0, resumeAt: NOW + 9_000, at: NOW + 1_600 },
    });
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: [eventId],
      generateText: async () => payload([{ content, evidenceEventIds: [eventId] }]),
    });
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === content);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(oldId);
    expect(rows[0]!.snoozeCount).toBe(1);
    expect(rows[0]!.resumeAt).toBe(NOW + 9_000);
    expect(rows[0]!.surfacedAt).toBe(NOW + 1_500);
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 });
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 }).find((row) => row.content === content))
      .toMatchObject({ commitmentId: oldId, snoozeCount: 1, resumeAt: NOW + 9_000, surfacedAt: NOW + 1_500 });
  });

  test('multi-evidence shuffled input reuses old single-evidence ID; changed evidence never merges, and ambiguous states block new conflicts without crossing accounts', async () => {
    const { kernel, backend } = fresh();
    const first = await say(backend, '我答应给方老师把报告发出去。', NOW + 1_000, 'm1');
    const second = await say(backend, '我答应给方老师把报告发出去。', NOW + 1_500, 'm2');
    const e1 = first.rawEventIds[0]!;
    const e2 = second.rawEventIds[0]!;
    const content = '我答应给方老师把报告发出去';
    const oldId = commitmentId(PROJECT, e1, 103);
    seedOldOpened(kernel, oldId, e1, content);
    closeOld(kernel, oldId);
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: [e1, e2],
      generateText: async () => payload([{ content, evidenceEventIds: [e2, e1, e2] }]),
    });
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    let rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === content);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(oldId);
    expect(rows[0]!.status).toBe('completed');

    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 4_000,
      eventIds: [e1, e2],
      generateText: async () => payload([]),
    });
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 5_000,
      eventIds: [e2],
      generateText: async () => payload([{ content, evidenceEventIds: [e2] }]),
    });
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 6_000 });
    rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 6_000 }).filter((row) => row.content === content);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.commitmentId).toBe(oldId);
    expect(rows[0]!.status).toBe('completed');

    const ambiguous = fresh();
    const turn = await say(ambiguous.backend, '我答应给方老师把报告发出去。', NOW + 1_000, 'amb');
    const eventId = turn.rawEventIds[0]!;
    const otherContent = '我答应给方老师把报告发出去';
    const oldA = commitmentId(PROJECT, eventId, 104);
    const oldB = commitmentId(PROJECT, eventId, 105);
    seedOldOpened(ambiguous.kernel, oldA, eventId, otherContent);
    closeOld(ambiguous.kernel, oldA);
    seedOldOpened(ambiguous.kernel, oldB, eventId, otherContent);
    closeOld(ambiguous.kernel, oldB);
    await ambiguous.kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: [eventId],
      generateText: async () => payload([{ content: otherContent, evidenceEventIds: [eventId] }]),
    });
    const compiled = ambiguous.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    expect(compiled.opened).toBe(0);
    rows = ambiguous.kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === otherContent);
    expect(rows.map((row) => row.commitmentId).sort()).toEqual([oldA, oldB].sort());
    expect(rows.every((row) => row.status === 'completed')).toBe(true);

    const account = fresh();
    const assistantTurn = await sayAssistant(account.backend, '好。', '我答应给方老师把报告发出去。', NOW + 1_000, 'acct');
    const assistantEventId = assistantTurn.rawEventIds[1]!;
    const userId = commitmentId(PROJECT, assistantEventId, 106);
    seedOldOpened(account.kernel, userId, assistantEventId, otherContent, { owner: 'user' });
    closeOld(account.kernel, userId);
    await account.kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: [assistantEventId],
      generateText: async () => payload([{ owner: 'agent', content: otherContent, evidenceEventIds: [assistantEventId] }]),
    });
    account.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const accountRows = account.kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content === otherContent);
    expect(accountRows.find((row) => row.commitmentId === userId)?.status).toBe('completed');
    const newRow = accountRows.find((row) => row.commitmentId !== userId);
    expect(newRow?.owner).toBe('agent');
    expect(newRow?.agentId).toBe(AGENT);
    expect(newRow?.status).toBe('pending');
  });
});

describe('route 2 receipt targeting and source dates', () => {
  test('two promises on one event are located exactly for confirm, forget, and intention; no first-sourceEvent guess', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应明天把报告发你。我答应后天把预算表交给许宁。', NOW + 1_000, 'two');
    const eventId = turn.rawEventIds[0]!;
    const firstContent = '我答应明天把报告发你';
    const secondContent = '我答应后天把预算表交给许宁';
    const confirmed = kernel.reviewCommitmentReceipt({
      projectId: PROJECT,
      sourceEventId: eventId,
      action: 'confirm',
      actor: 'tester',
      content: secondContent,
      now: NOW + 2_000,
    });
    expect(confirmed.review.action).toBe('approve');
    expect(confirmed.commitment?.commitmentId).toBe(commitmentId(PROJECT, eventId, 1));
    expect(confirmed.commitment?.content).toBe(secondContent);

    const forgetting = fresh();
    const turn2 = await say(forgetting.backend, '我答应明天把报告发你。我答应后天把预算表交给许宁。', NOW + 1_000, 'two-forget');
    const eventId2 = turn2.rawEventIds[0]!;
    forgetting.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    const forgot = forgetting.kernel.reviewCommitmentReceipt({
      projectId: PROJECT,
      sourceEventId: eventId2,
      action: 'forget',
      actor: 'tester',
      content: secondContent,
      now: NOW + 2_000,
    });
    expect(forgot.review.action).toBe('reject');
    const forgetRows = forgetting.kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 }).filter((row) => row.status !== 'cancelled');
    expect(forgetRows).toHaveLength(1);
    expect(forgetRows[0]!.content).toBe(firstContent);

    const intentionKernel = fresh();
    const turn3 = await say(intentionKernel.backend, '我答应明天把报告发你。我答应后天把预算表交给许宁。', NOW + 1_000, 'two-intent');
    const eventId3 = turn3.rawEventIds[0]!;
    const firstIntention = intentionKernel.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: eventId3, action: 'intention', actor: 'tester', content: firstContent, now: NOW + 2_000,
    });
    const secondIntention = intentionKernel.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: eventId3, action: 'intention', actor: 'tester', content: secondContent, now: NOW + 2_100,
    });
    expect(firstIntention.intention?.title).toBe(firstContent);
    expect(secondIntention.intention?.title).toBe(secondContent);
    expect(firstIntention.intention?.candidateId).not.toBe(secondIntention.intention?.candidateId);
  });

  test('cross-sentence inherited date is dropped in source-backed extraction and raw commitment, while same-sentence omission remains', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我明天交报告。我马上答应交预算表。', NOW + 1_000, 'cross');
    const eventId = turn.rawEventIds[0]!;
    const secondContent = '我马上答应交预算表';
    const ownDue = parseCommitmentDue(secondContent, NOW + 1_000, 'Asia/Tokyo').dueAt;
    const neighborDue = parseCommitmentDue('我明天交报告', NOW + 1_000, 'Asia/Tokyo').dueAt;
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: [eventId],
      generateText: async () => payload([{ content: secondContent, evidenceEventIds: [eventId] }]),
    });
    const record = kernel.structuredExtractionRecords(PROJECT).find((item) => item.kind === 'promise' && item.value === secondContent);
    expect(record?.dueAt).toBe(ownDue);
    expect(record?.dueAt).not.toBe(neighborDue);
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const secondRow = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).find((row) => row.content === secondContent);
    expect(secondRow?.dueAt).toBe(ownDue);
    expect(secondRow?.dueAt).not.toBe(neighborDue);
    const confirmed = kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: eventId, action: 'confirm', actor: 'tester', content: secondContent, now: NOW + 4_000,
    });
    expect(confirmed.commitment?.content).toBe(secondContent);
    expect(confirmed.commitment?.dueAt).toBe(ownDue);
    expect(confirmed.commitment?.dueAt).not.toBe(neighborDue);

    const same = fresh();
    const sameSentence = await say(same.backend, '明天我马上交预算表。', NOW + 1_000, 'same-sentence');
    const sameEventId = sameSentence.rawEventIds[0]!;
    same.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    const sameRow = same.kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 }).find((row) => row.content === '明天我马上交预算表');
    expect(sameRow?.dueAt).toBe(parseCommitmentDue('明天我马上交预算表', NOW + 1_000, 'Asia/Tokyo').dueAt);
    void sameEventId;
  });

  test('receipt ignores arbitrary dueAt, empty evidence changes nothing, tentative IDs do not collide, and evidenced reschedule stays the only date change', async () => {
    const { kernel, backend } = fresh();
    const arbitrary = Date.UTC(2030, 0, 1, 0);
    const assistantTurn = await sayAssistant(backend, '好。', '我准备重构解析模块。我准备整理报告。', NOW + 1_000, 'intentions');
    const assistantEventId = assistantTurn.rawEventIds[1]!;
    const first = kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: assistantEventId, action: 'confirm', actor: 'tester', content: '我准备重构解析模块', dueAt: arbitrary, now: NOW + 2_000,
    });
    const second = kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: assistantEventId, action: 'confirm', actor: 'tester', content: '我准备整理报告', dueAt: arbitrary, now: NOW + 2_100,
    });
    expect(first.commitment?.dueAt).toBeUndefined();
    expect(second.commitment?.dueAt).toBeUndefined();
    expect(first.commitment?.commitmentId).toBeDefined();
    expect(second.commitment?.commitmentId).toBeDefined();
    expect(first.commitment?.commitmentId).not.toBe(second.commitment?.commitmentId);
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.confidence === 'tentative')).toHaveLength(2);

    const intention = kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: assistantEventId, action: 'intention', actor: 'tester', content: '我准备整理报告', dueAt: arbitrary, now: NOW + 2_200,
    });
    expect(intention.intention?.dueAt).toBeUndefined();
    expect(intention.intention?.title).toBe('我准备整理报告');

    const unknown = fresh();
    const unknownTurn = await say(unknown.backend, '明天是否提交仍未知。', NOW + 1_000, 'unknown');
    const unknownId = unknownTurn.rawEventIds[0]!;
    const unknownReview = unknown.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: unknownId, action: 'confirm', actor: 'tester', now: NOW + 2_000,
    });
    expect(unknownReview.review.action).toBe('approve');
    expect(unknownReview.commitment).toBeUndefined();
    expect(unknown.kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 })).toEqual([]);
    expect(unknown.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: unknownId, action: 'forget', actor: 'tester', now: NOW + 2_100,
    }).commitment).toBeUndefined();

    const real = fresh();
    const realTurn = await say(real.backend, '我答应帮方老师整理资料。', NOW + 1_000, 'real');
    const realId = realTurn.rawEventIds[0]!;
    const before = real.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: realId, action: 'confirm', actor: 'tester', content: '我答应帮方老师整理资料', dueAt: arbitrary, now: NOW + 2_000,
    });
    expect(before.commitment?.dueAt).toBeUndefined();
    const beforeId = before.commitment!.commitmentId;
    const arbitraryConfirm = real.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: realId, action: 'confirm', actor: 'tester', content: '我答应帮方老师整理资料', dueAt: arbitrary, now: NOW + 2_100,
    });
    expect(arbitraryConfirm.commitment?.commitmentId).toBe(beforeId);
    expect(arbitraryConfirm.commitment?.dueAt).toBeUndefined();
    const rescheduleEvent = real.kernel.recordRawEvent({
      projectId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '改到后天下午三点提醒我整理资料。', occurredAt: NOW + 3_000,
    });
    const moved = real.kernel.commitments.rescheduleFromText({
      projectId: PROJECT, text: '改到后天下午三点提醒我整理资料。', evidenceEventId: rescheduleEvent.eventId, now: NOW + 4_000,
    });
    expect(typeof moved?.dueAt).toBe('number');
    expect(moved?.commitmentId).toBe(beforeId);
    const after = real.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: realId, action: 'confirm', actor: 'tester', content: '我答应帮方老师整理资料', dueAt: arbitrary, now: NOW + 5_000,
    });
    expect(after.commitment?.dueAt).toBe(moved?.dueAt);
  });

  test('cross-sentence inherited condition is removed while same-sentence condition omission is preserved', async () => {
    const cross = fresh();
    const crossTurn = await say(cross.backend, '收到货款后。我马上发货。', NOW + 1_000, 'cond-cross');
    const crossId = crossTurn.rawEventIds[0]!;
    cross.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    let row = cross.kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 }).find((entry) => entry.content === '我马上发货');
    expect(row?.dueCondition).toBeUndefined();
    const crossConfirm = cross.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: crossId, action: 'confirm', actor: 'tester', content: '我马上发货', now: NOW + 2_100,
    });
    expect(crossConfirm.commitment?.dueCondition).toBeUndefined();

    const same = fresh();
    const sameTurn = await say(same.backend, '收到货款后，我马上发货。', NOW + 1_000, 'cond-same');
    const sameId = sameTurn.rawEventIds[0]!;
    same.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    row = same.kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 }).find((entry) => entry.content === '我马上发货');
    expect(row?.dueCondition).toContain('收到货款后');
    const sameConfirm = same.kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: sameId, action: 'confirm', actor: 'tester', content: '我马上发货', now: NOW + 2_100,
    });
    expect(sameConfirm.commitment?.dueCondition).toContain('收到货款后');
  });

  test('receipt without matching evidence cannot reopen/close an unrelated same-event promise and keeps its audit row', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应明天把报告发你。', NOW + 1_000, 'unrelated');
    const eventId = turn.rawEventIds[0]!;
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    const before = kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 })[0]!;
    const confirm = kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: eventId, action: 'confirm', actor: 'tester', content: '任意不在原文的承诺', now: NOW + 2_100,
    });
    expect(confirm.commitment).toBeUndefined();
    const forget = kernel.reviewCommitmentReceipt({
      projectId: PROJECT, sourceEventId: eventId, action: 'forget', actor: 'tester', content: '任意不在原文的承诺', now: NOW + 2_200,
    });
    expect(forget.commitment).toBeUndefined();
    const after = kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_200 });
    expect(after).toHaveLength(1);
    expect(after[0]!.commitmentId).toBe(before.commitmentId);
    expect(after[0]!.status).not.toBe('cancelled');
    const reviews = kernel.listDreamCandidateReviews({ projectId: PROJECT, limit: 10 });
    expect(reviews.some((row) => row.reason === 'commitment_receipt_confirm')).toBe(true);
    expect(reviews.some((row) => row.reason === 'commitment_receipt_forget')).toBe(true);
  });
});
