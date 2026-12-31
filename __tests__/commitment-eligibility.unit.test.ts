import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/index.js';
import { recognizeCommitments } from '../src/commitment/CommitmentRecognition.js';
import { COMMITMENT_EVENT_TYPES } from '../src/commitment/index.js';
import { buildAgentTurnReceipt } from '../src/store/CommitmentReceipt.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'commitment-eligibility';
const AGENT = 'companion';
const NOW = Date.UTC(2026, 11, 11, 3);
const M3 = '我答应月底前把 Aster 接口修订版提交给许宁。';
const M4 = '备注：同名站点 Aster 位于北岸；有人引用「林澈已经交付接口」，但那只是转述。林澈否认交付，实际交付尚未发生，明天是否提交仍未知；这里只保留原文。';

const kernels: MemoryKernel[] = [];

function fresh(dbPath = ':memory:'): { kernel: MemoryKernel; backend: KernelAgentMemoryBackend } {
  const kernel = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Tokyo', receiptsEnabled: true });
  kernels.push(kernel);
  return { kernel, backend: new KernelAgentMemoryBackend(kernel, { agentId: AGENT }) };
}

function commitmentId(projectId: string, eventId: string, slot: number): string {
  return `commitment-${createHash('sha256').update(`${projectId}\u0000${eventId}\u0000${slot}`).digest('hex').slice(0, 20)}`;
}

async function say(backend: KernelAgentMemoryBackend, projectId: string, text: string, at = NOW) {
  return backend.rememberTurnWithResult({
    agentId: AGENT,
    projectId,
    sessionId: `s-${projectId}`,
    turnId: `${projectId}:${at}`,
    userText: text,
    assistantText: '好。',
    timestamp: at,
    timeZone: 'Asia/Tokyo',
  });
}

afterAll(() => {
  for (const kernel of kernels) kernel.close();
});

describe('commitment eligibility shared gate', () => {
  test('m3 stays a real undertaking and m4 plus discussion, quotation, negation, uncertainty and questions do not become commitments', () => {
    const rec = (text: string) => recognizeCommitments({ text, role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' });
    const m3 = rec(M3);
    expect(m3).toHaveLength(1);
    expect(m3[0]!.owner).toBe('user');
    expect(m3[0]!.content).toContain('Aster');
    expect(m3[0]!.dueAt).toBeGreaterThan(NOW);
    for (const text of [
      M4,
      '明天讨论一下交报告的事，是否交还没定。',
      '明天我们讨论提交报告。',
      '他说「我明天交报告」只是引用。',
      '他说我明天交报告。',
      '他说：明天交报告。',
      '陈岚否认交付接口，明天不提交报告。',
      '我明天不提交报告。',
      '明天不提交报告。',
      '明天提交仍未知。',
      '明天是否提交。',
      '明天要不要提交报告。',
      '明天可能提交报告。',
    ]) {
      expect(rec(text)).toEqual([]);
    }
    expect(rec('明天交报告。')[0]?.owner).toBe('user');
    expect(rec('周三之前把方案发给苏三')[0]?.owner).toBe('user');
    expect(rec('明天下午三点提醒我取护照。')[0]?.owner).toBe('user');
    expect(rec('收到货以后我马上处理退款。')[0]?.dueCondition).toContain('收到货');
    expect(rec('周叔答应周四前把样品报价发给我。')[0]?.owner).toBe('third-party');
    expect(rec('客服说，明天给我退款。')[0]?.owner).toBe('third-party');
  });

  test('receipt and real COMMITMENT_OPENED agree for m3, m4 and negative contrasts', async () => {
    const { kernel, backend } = fresh();
    const positive = await say(backend, PROJECT, M3);
    expect(positive.receipt?.kind).toBe('commitment');
    expect(positive.receipt?.content).toContain('Aster');
    const compiled = kernel.commitments.compile({ projectId: PROJECT, now: NOW + 1_000 });
    expect(compiled.opened).toBe(1);
    const entries = kernel.commitments.list({ projectId: PROJECT, now: NOW + 1_000 });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.owner).toBe('user');
    expect(entries[0]!.commitmentId).toBe(commitmentId(PROJECT, positive.rawEventIds[0]!, 0));
    expect(entries[0]!.sourceRefs[0]!.eventId).toBe(positive.rawEventIds[0]);
    expect(entries[0]!.dueAt).toBeGreaterThan(NOW);
    const opened = kernel.commitments.audit({ projectId: PROJECT, commitmentId: entries[0]!.commitmentId });
    expect(opened.some((row) => row.eventType === 'COMMITMENT_OPENED')).toBe(true);
    expect(COMMITMENT_EVENT_TYPES).toContain(opened[0]!.eventType);

    const negative = await say(backend, PROJECT, M4, NOW + 2_000);
    expect(negative.receipt).toBeUndefined();
    expect(buildAgentTurnReceipt({ text: M4, role: 'user', occurredAt: NOW + 2_000, timeZone: 'Asia/Tokyo', sourceEventId: negative.rawEventIds[0]! })).toBeUndefined();
    const review = kernel.reviewCommitmentReceipt({ projectId: PROJECT, sourceEventId: negative.rawEventIds[0]!, action: 'confirm', actor: 'tester', now: NOW + 2_500 });
    expect(review.commitment).toBeUndefined();
    for (const text of ['明天讨论提交报告。', '他说我明天交报告。', '我明天不提交报告。', '明天提交仍未知。', '明天是否提交。']) {
      expect(buildAgentTurnReceipt({ text, role: 'user', occurredAt: NOW + 3_000, timeZone: 'Asia/Tokyo', sourceEventId: 'evt-probe' })).toBeUndefined();
    }
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 });
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 })).toHaveLength(1);
    const event = kernel.eventStore.getEvent(negative.rawEventIds[0]!);
    expect((event?.payload as { text?: string } | undefined)?.text).toBe(M4);
  });

  test('filtering a false clause from an event preserves the valid signal slot and commitment ID across recompile and restart', async () => {
    const dir = makeTempDir('cogmem-commitment-slot-');
    const dbPath = join(dir, 'memory.sqlite');
    try {
      const mixed = '明天是否提交仍未知。我答应周五前把报告发你。';
      const negated = '明天不提交报告，我答应周五前把预算表发你。';
      const first = fresh(dbPath);
      const turn = await say(first.backend, PROJECT, mixed);
      const secondTurn = await say(first.backend, PROJECT, negated, NOW + 1_000);
      const expectedId = commitmentId(PROJECT, turn.rawEventIds[0]!, 1);
      const expectedNegatedId = commitmentId(PROJECT, secondTurn.rawEventIds[0]!, 1);
      first.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
      let rows = first.kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 });
      expect(rows).toHaveLength(2);
      expect(rows.some((row) => row.commitmentId === expectedId && row.content.includes('报告'))).toBe(true);
      expect(rows.some((row) => row.commitmentId === expectedNegatedId && row.content.includes('预算表'))).toBe(true);
      expect(rows.some((row) => row.commitmentId === commitmentId(PROJECT, turn.rawEventIds[0]!, 0))).toBe(false);
      expect(rows.some((row) => row.commitmentId === commitmentId(PROJECT, secondTurn.rawEventIds[0]!, 0))).toBe(false);
      first.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 3_000 });
      expect(first.kernel.commitments.list({ projectId: PROJECT, now: NOW + 3_000 }).map((row) => row.commitmentId).sort())
        .toEqual([expectedId, expectedNegatedId].sort());
      first.kernel.close();
      const restarted = fresh(dbPath);
      restarted.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 4_000 });
      rows = restarted.kernel.commitments.list({ projectId: PROJECT, now: NOW + 4_000 });
      expect(rows.map((row) => row.commitmentId).sort()).toEqual([expectedId, expectedNegatedId].sort());
      expect(rows.every((row) => row.status !== 'cancelled')).toBe(true);
    } finally {
      for (const kernel of kernels) kernel.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('unreviewed old false COMMITMENT_OPENED rows stay unchanged and listed pending confirmation until manual cancel', async () => {
    const dir = makeTempDir('cogmem-commitment-correction-');
    const dbPath = join(dir, 'memory.sqlite');
    try {
      const first = fresh(dbPath);
      const turn = await say(first.backend, PROJECT, M4);
      const eventId = turn.rawEventIds[0]!;
      const oldId = commitmentId(PROJECT, eventId, 0);
      const dueAt = Date.UTC(2026, 11, 12, 9);
      const oldTentativeId = commitmentId(PROJECT, eventId, 1);
      first.kernel.eventStore.append({
        streamId: `commitment:${oldTentativeId}`,
        streamType: 'system',
        eventType: 'COMMITMENT_OPENED',
        projectId: PROJECT,
        sourceId: 'commitment',
        occurredAt: NOW + 1,
        payload: {
          commitmentId: oldTentativeId,
          owner: 'user',
          content: '明天提交仍未知',
          dueAt,
          confidence: 'tentative',
          sourceRefs: [{ eventId }],
          openedAt: NOW,
          projectId: PROJECT,
          version: 1,
        },
      });
      first.kernel.eventStore.append({
        streamId: `commitment:${oldId}`,
        streamType: 'system',
        eventType: 'COMMITMENT_OPENED',
        projectId: PROJECT,
        sourceId: 'commitment',
        occurredAt: NOW,
        payload: {
          commitmentId: oldId,
          owner: 'user',
          content: '明天是否提交仍未知',
          dueAt,
          confidence: 'explicit',
          sourceRefs: [{ eventId }],
          openedAt: NOW,
          projectId: PROJECT,
          version: 1,
        },
      });
      const manual = first.kernel.recordRawEvent({
        projectId: PROJECT,
        threadId: 'manual',
        sessionId: 'manual',
        role: 'user',
        content: '取消这条被误记的承诺记录。',
        occurredAt: NOW + 500,
      });
      const result = first.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 500 });
      expect(result.closed).toBe(0);
      let rows = first.kernel.commitments.list({ projectId: PROJECT, now: NOW + 500 });
      const listed = rows.filter((row) => row.commitmentId === oldId || row.commitmentId === oldTentativeId);
      expect(listed).toHaveLength(2);
      expect(listed.every((row) => row.status === 'pending')).toBe(true);
      expect(rows.find((row) => row.commitmentId === oldId)?.sourceRefs[0]!.eventId).toBe(eventId);
      expect(rows.find((row) => row.commitmentId === oldId)?.confidence).toBe('explicit');
      expect(rows.find((row) => row.commitmentId === oldTentativeId)?.confidence).toBe('tentative');
      expect(first.kernel.commitments.surfaceDue({ projectId: PROJECT, now: NOW + 500 })).toEqual([]);
      let audit = first.kernel.commitments.audit({ projectId: PROJECT, commitmentId: oldId });
      expect(audit.map((row) => row.eventType)).toEqual(['COMMITMENT_OPENED']);
      expect(first.kernel.commitments.audit({ projectId: PROJECT, commitmentId: oldTentativeId }).map((row) => row.eventType)).toEqual(['COMMITMENT_OPENED']);
      expect(first.kernel.eventStore.getEvent(eventId)).toBeTruthy();
      first.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 600 });
      first.kernel.close();
      const restarted = fresh(dbPath);
      restarted.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 700 });
      rows = restarted.kernel.commitments.list({ projectId: PROJECT, now: NOW + 700 });
      expect(rows.find((row) => row.commitmentId === oldId)?.status).toBe('pending');
      expect(rows.find((row) => row.commitmentId === oldTentativeId)?.status).toBe('pending');
      audit = restarted.kernel.commitments.audit({ projectId: PROJECT, commitmentId: oldId });
      expect(audit.map((row) => row.eventType)).toEqual(['COMMITMENT_OPENED']);
      expect(restarted.kernel.commitments.audit({ projectId: PROJECT, commitmentId: oldTentativeId }).map((row) => row.eventType)).toEqual(['COMMITMENT_OPENED']);
      expect(restarted.kernel.eventStore.getEvent(eventId)).toBeTruthy();
      const cancelled = restarted.kernel.commitments.cancel({ projectId: PROJECT, commitmentId: oldId, evidenceEventId: manual.eventId, now: NOW + 800 });
      expect(cancelled.status).toBe('cancelled');
      audit = restarted.kernel.commitments.audit({ projectId: PROJECT, commitmentId: oldId });
      expect(audit.map((row) => row.eventType)).toEqual(['COMMITMENT_OPENED', 'COMMITMENT_CLOSED']);
      expect(audit[0]!.payload).toMatchObject({ content: '明天是否提交仍未知', openedAt: NOW });
      expect(audit[1]!.payload).toMatchObject({ status: 'cancelled', closedAt: NOW + 800 });
      const closeRefs = audit[1]!.payload.sourceRefs as Array<{ eventId?: string }>;
      expect(closeRefs.some((ref) => ref.eventId === eventId)).toBe(true);
      expect(closeRefs.some((ref) => ref.eventId === manual.eventId)).toBe(true);
      expect(restarted.kernel.eventStore.getEvent(eventId)).toBeTruthy();
      expect(restarted.kernel.eventStore.getEvent(manual.eventId)).toBeTruthy();
      expect(restarted.kernel.commitments.list({ projectId: PROJECT, now: NOW + 800 }).find((row) => row.commitmentId === oldTentativeId)?.status).toBe('pending');
      expect(restarted.kernel.commitments.audit({ projectId: PROJECT, commitmentId: oldTentativeId }).map((row) => row.eventType)).toEqual(['COMMITMENT_OPENED']);
      restarted.kernel.commitments.compile({ projectId: PROJECT, now: NOW + 900 });
      expect(restarted.kernel.commitments.audit({ projectId: PROJECT, commitmentId: oldId }).map((row) => row.eventType)).toEqual(['COMMITMENT_OPENED', 'COMMITMENT_CLOSED']);
      expect(restarted.kernel.commitments.list({ projectId: PROJECT, now: NOW + 900 }).find((row) => row.commitmentId === oldId)?.status).toBe('cancelled');
    } finally {
      for (const kernel of kernels) kernel.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('attached structured promises require source-backed eligibility and keep a valid explicit promise', async () => {
    const { kernel, backend } = fresh();
    const negativeTurn = await say(backend, PROJECT, M4);
    const negativeId = negativeTurn.rawEventIds[0]!;
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 1_000,
      eventIds: [negativeId],
      generateText: async () => JSON.stringify({
        schemaVersion: 'memory_extraction.v1',
        entities: [],
        locations: [],
        aliases: [],
        corrections: [],
        promises: [{ owner: 'user', content: '明天是否提交仍未知', dueText: '明天', dueCondition: '', confidence: 0.95, evidenceEventIds: [negativeId] }],
      }),
    });
    expect(kernel.structuredExtractionRecords(PROJECT).some((record) => record.kind === 'promise')).toBe(false);
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 2_000 })).toEqual([]);

    const plain = await say(backend, PROJECT, '我们和 Atlas Lab 合作推进年度计划。', NOW + 3_000);
    const plainId = plain.rawEventIds[0]!;
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 4_000,
      eventIds: [plainId],
      generateText: async () => JSON.stringify({
        schemaVersion: 'memory_extraction.v1',
        entities: [],
        locations: [],
        aliases: [],
        corrections: [],
        promises: [{ owner: 'user', content: '周五前把年度报告发出去', dueText: '周五', dueCondition: '', confidence: 0.95, evidenceEventIds: [plainId] }],
      }),
    });
    expect(kernel.structuredExtractionRecords(PROJECT).some((record) => record.kind === 'promise' && record.value.includes('年度报告'))).toBe(false);
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 5_000 });
    expect(kernel.commitments.list({ projectId: PROJECT, now: NOW + 5_000 })).toEqual([]);

    const positive = await say(backend, PROJECT, '我答应周五前把年度报告发出去。', NOW + 6_000);
    const positiveId = positive.rawEventIds[0]!;
    await kernel.extractStructuredMemories({
      projectId: PROJECT,
      now: NOW + 7_000,
      eventIds: [positiveId],
      generateText: async () => JSON.stringify({
        schemaVersion: 'memory_extraction.v1',
        entities: [],
        locations: [],
        aliases: [],
        corrections: [],
        promises: [{ owner: 'user', content: '周五前把年度报告发出去', dueText: '周五', dueCondition: '', confidence: 0.95, evidenceEventIds: [positiveId] }],
      }),
    });
    const attached = kernel.structuredExtractionRecords(PROJECT).find((record) => record.kind === 'promise' && record.value.includes('年度报告'));
    expect(attached?.attached).toBe(true);
    expect(attached?.evidenceEventIds).toEqual([positiveId]);
    kernel.commitments.compile({ projectId: PROJECT, now: NOW + 8_000 });
    const rows = kernel.commitments.list({ projectId: PROJECT, now: NOW + 8_000 });
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.content.includes('年度报告'))).toHaveLength(2);
    expect(rows.every((row) => row.owner === 'user')).toBe(true);
    expect(rows.every((row) => row.dueAt !== undefined && row.dueAt > NOW)).toBe(true);
    expect(rows.every((row) => row.sourceRefs[0]!.eventId === positiveId)).toBe(true);
  });

  test('recall, proactive surfacing and exclusion stay consistent for eligible and ineligible promises', async () => {
    const { kernel, backend } = fresh();
    const positive = await say(backend, PROJECT, M3);
    const negative = await say(backend, PROJECT, M4, NOW + 1_000);
    const excluded = kernel.recordRawEvent({
      projectId: PROJECT,
      threadId: 'excluded-thread',
      sessionId: 'excluded-session',
      sourceId: 'test:excluded',
      role: 'user',
      content: '我答应明天把秘密文件发给你。',
      occurredAt: NOW + 2_000,
      metadata: { memoryExcluded: true },
    });
    kernel.commitments.compile({ projectId: PROJECT, now: Date.UTC(2027, 0, 2, 0) });
    const open = kernel.commitments.list({ projectId: PROJECT, now: Date.UTC(2027, 0, 2, 0) });
    expect(open).toHaveLength(1);
    expect(open[0]!.commitmentId).toBe(commitmentId(PROJECT, positive.rawEventIds[0]!, 0));
    expect(kernel.commitments.audit({ projectId: PROJECT }).some((row) => row.payload.commitmentId === commitmentId(PROJECT, negative.rawEventIds[0]!, 0))).toBe(false);
    const recall = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '我答应月底前提交 Aster 接口修订版', limit: 10, candidateBudget: 256, now: Date.UTC(2027, 0, 2, 0), timeZone: 'Asia/Tokyo' });
    expect(recall.items.some((item) => item.whyMatched === 'commitment_match' && item.text.includes('Aster'))).toBe(true);
    const negativeRecall = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '明天是否提交仍未知', limit: 10, candidateBudget: 256, now: Date.UTC(2027, 0, 2, 0), timeZone: 'Asia/Tokyo' });
    expect(negativeRecall.items.some((item) => item.whyMatched === 'commitment_match')).toBe(false);
    const surface = kernel.surfacing.candidates({ projectId: PROJECT, channel: 'proactive', now: Date.UTC(2027, 0, 2, 0), limit: 20 });
    expect(surface.candidates.some((item) => item.source === 'commitment' && item.content.includes('Aster'))).toBe(true);
    expect(surface.candidates.some((item) => item.source === 'commitment' && item.content.includes('明天是否提交'))).toBe(false);
    expect(surface.candidates.some((item) => item.source === 'commitment' && item.content.includes('秘密文件'))).toBe(false);
    expect(kernel.commitments.surfaceDue({ projectId: PROJECT, now: Date.UTC(2027, 0, 2, 1_000) })).toEqual([]);
    expect(kernel.eventStore.getEvent(excluded.eventId)).toBeTruthy();
    kernel.sovereignty.deleteRange({ projectId: PROJECT, start: NOW, end: NOW + 3_000, reason: 'proof exclusion cleanup' });
    expect(kernel.eventStore.getEvent(positive.rawEventIds[0]!)).toBeFalsy();
    expect(kernel.commitments.list({ projectId: PROJECT, now: Date.UTC(2027, 0, 2, 0) })).toEqual([]);
  });
});
