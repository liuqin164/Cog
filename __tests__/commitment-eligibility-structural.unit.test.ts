import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/index.js';
import { recognizeCommitments } from '../src/commitment/CommitmentRecognition.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'commitment-structural';
const AGENT = 'companion';
const NOW = Date.UTC(2026, 11, 11, 3);

const kernels: MemoryKernel[] = [];

function fresh(dbPath = ':memory:'): { kernel: MemoryKernel; backend: KernelAgentMemoryBackend } {
  const kernel = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Tokyo', receiptsEnabled: true });
  kernels.push(kernel);
  return { kernel, backend: new KernelAgentMemoryBackend(kernel, { agentId: AGENT }) };
}

async function say(backend: KernelAgentMemoryBackend, userText: string, at = NOW, turnSuffix = '0') {
  return backend.rememberTurnWithResult({
    agentId: AGENT,
    projectId: PROJECT,
    sessionId: `s-${PROJECT}`,
    turnId: `${PROJECT}:${at}:${turnSuffix}`,
    userText,
    assistantText: '好。',
    timestamp: at,
    timeZone: 'Asia/Tokyo',
  });
}

function commitmentId(projectId: string, eventId: string, slot: number): string {
  return `commitment-${createHash('sha256').update(`${projectId}\u0000${eventId}\u0000${slot}`).digest('hex').slice(0, 20)}`;
}

function recordId(projectId: string, value: string, evidence: string[]): string {
  const normalized = value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return `promise-${createHash('sha256').update(`${projectId}\u0000${normalized}\u0000${evidence.slice().sort().join(',')}`).digest('hex').slice(0, 24)}`;
}

function extractionPayload(promise: { owner: string; content: string; evidenceEventIds: string[] }) {
  return JSON.stringify({
    schemaVersion: 'memory_extraction.v1',
    entities: [],
    locations: [],
    aliases: [],
    corrections: [],
    promises: [{ owner: promise.owner, content: promise.content, dueText: '', dueCondition: '', confidence: 0.95, evidenceEventIds: promise.evidenceEventIds }],
  });
}

afterAll(() => {
  for (const kernel of kernels) kernel.close();
});

describe('commitment structural evidence binding', () => {
  test('an explicit commitment can contain an embedded how-to question in its object', () => {
    const signals = recognizeCommitments({ text: '我承诺明天研究如何修复接口。', role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' });
    expect(signals).toHaveLength(1);
    expect(signals[0]!.owner).toBe('user');
    const updated = recognizeCommitments({ text: '我承诺明天研究是否需要修复接口。', role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' });
    expect(updated).toHaveLength(1);
    expect(updated[0]!.owner).toBe('user');
  });

  test('a two-sentence false promise does not borrow the true sentence signal or due date', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应周五前把报告发你。明天是否提交仍未知。', NOW + 1_000);
    const eventId = turn.rawEventIds[0]!;
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: [eventId],
      generateText: async () => extractionPayload({ owner: 'user', content: '明天是否提交仍未知', evidenceEventIds: [eventId] }),
    });
    expect(kernel.structuredExtractionRecords(PROJECT).some((record) => record.kind === 'promise')).toBe(false);
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 });
    expect(rows.some((row) => row.content.includes('明天是否提交'))).toBe(false);
    expect(rows.some((row) => row.content.includes('周五前把报告'))).toBe(true);
  });

  test('two commitments with different due dates bind to the matching clause date and owner', async () => {
    const { kernel, backend } = fresh();
    const text = '我答应周五前把报告发你。我答应月底前交预算表。';
    const turn = await say(backend, text, NOW + 1_000);
    const eventId = turn.rawEventIds[0]!;
    const friday = recognizeCommitments({ text: '我答应周五前把报告发你。', role: 'user', occurredAt: NOW + 1_000, timeZone: 'Asia/Tokyo' })[0]!;
    const monthEnd = recognizeCommitments({ text: '我答应月底前交预算表。', role: 'user', occurredAt: NOW + 1_000, timeZone: 'Asia/Tokyo' })[0]!;
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: [eventId],
      generateText: async () => extractionPayload({ owner: 'user', content: '我答应月底前交预算表', evidenceEventIds: [eventId] }),
    });
    const record = kernel.structuredExtractionRecords(PROJECT).find((entry) => entry.kind === 'promise' && entry.value.includes('预算表'));
    expect(record?.dueAt).toBe(monthEnd.dueAt);
    expect(record?.dueAt).not.toBe(friday.dueAt);
  });

  test('a receipt cannot attach arbitrary content to a cross-sentence intention, while a matching intention still confirms', async () => {
    const { kernel, backend } = fresh();
    const turn = await backend.rememberTurnWithResult({
      agentId: AGENT,
      projectId: PROJECT,
      sessionId: `s-${PROJECT}`,
      turnId: `${PROJECT}:assistant`,
      userText: '请记录。',
      assistantText: '我准备重构解析模块。今天天气不错。',
      timestamp: NOW + 1_000,
      timeZone: 'Asia/Tokyo',
    });
    const assistantEventId = turn.rawEventIds[1]!;
    const arbitrary = kernel.reviewCommitmentReceipt({
      projectId: PROJECT,
      sourceEventId: assistantEventId,
      action: 'confirm',
      actor: 'tester',
      content: '任意承诺内容不在意图句',
      now: NOW + 2_000,
    });
    expect(arbitrary.commitment).toBeUndefined();
    const matched = kernel.reviewCommitmentReceipt({
      projectId: PROJECT,
      sourceEventId: assistantEventId,
      action: 'confirm',
      actor: 'tester',
      content: '我准备重构解析模块',
      now: NOW + 2_100,
    });
    expect(matched.commitment?.confidence).toBe('tentative');
    expect(matched.commitment?.content).toContain('重构解析模块');
  });

  test('genuinely same-source multi-evidence attached promises keep all evidence IDs and original ID evidence rule', async () => {
    const { kernel, backend } = fresh();
    const text = '我答应帮方老师整理资料。';
    const content = '我答应帮方老师整理资料';
    const first = await say(backend, text, NOW + 1_000, 'multi-1');
    const second = await say(backend, text, NOW + 1_000, 'multi-2');
    const evidence = [first.rawEventIds[0]!, second.rawEventIds[0]!];
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 2_000,
      eventIds: evidence,
      generateText: async () => extractionPayload({ owner: 'user', content, evidenceEventIds: evidence }),
    });
    const record = kernel.structuredExtractionRecords(PROJECT).find((entry) => entry.kind === 'promise' && entry.value.includes('方老师'));
    expect(record?.evidenceEventIds.slice().sort()).toEqual(evidence.slice().sort());
    expect(record?.evidenceEventIds).toHaveLength(2);
    expect(record?.id).toBe(recordId(PROJECT, `user:${content}`, evidence));
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content.includes('方老师'));
    expect(rows).toHaveLength(1);
    const stableId = rows[0]!.commitmentId;
    expect(stableId).not.toBe(commitmentId(PROJECT, evidence[0]!, 100));
    expect(stableId).not.toBe(commitmentId(PROJECT, evidence[0]!, 101));
    expect(rows[0]!.sourceRefs.map((ref) => ref.eventId).sort()).toEqual(evidence.slice().sort());
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 });
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 }).filter((row) => row.content.includes('方老师')).map((row) => row.commitmentId))
      .toEqual([stableId]);
  });

  test('a rejected model promise is skipped without creating a placeholder slot', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, '我答应帮方老师整理资料。', NOW + 1_000);
    const eventId = turn.rawEventIds[0]!;
    const payload = JSON.stringify({
      schemaVersion: 'memory_extraction.v1',
      entities: [],
      locations: [],
      aliases: [],
      corrections: [],
      promises: [
        { owner: 'user', content: '明天是否提交仍未知', dueText: '', dueCondition: '', confidence: 0.95, evidenceEventIds: [eventId] },
        { owner: 'user', content: '我答应帮方老师整理资料', dueText: '', dueCondition: '', confidence: 0.9, evidenceEventIds: [eventId] },
      ],
    });
    const result = await kernel.extractStructuredMemories({ projectId: PROJECT, now: NOW + 2_000, eventIds: [eventId], generateText: async () => payload });
    expect(result.promises).toBe(1);
    const publicPromises = kernel.structuredExtractionRecords(PROJECT).filter((record) => record.kind === 'promise');
    expect(publicPromises).toHaveLength(1);
    expect(publicPromises[0]!.value).toBe('我答应帮方老师整理资料');
    expect(publicPromises[0]!.attached).toBe(true);
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).filter((row) => row.content.includes('方老师'));
    expect(rows).toHaveLength(1);
    const stableId = rows[0]!.commitmentId;
    expect(stableId).not.toBe(commitmentId(PROJECT, eventId, 100));
    expect(stableId).not.toBe(commitmentId(PROJECT, eventId, 101));
    await kernel.extractStructuredMemories({ projectId: PROJECT, now: NOW + 4_000, eventIds: [eventId], generateText: async () => payload });
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 5_000 });
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 5_000 }).filter((row) => row.content.includes('方老师')).map((row) => row.commitmentId))
      .toEqual([stableId]);
  });
});
