import { describe, expect, test } from 'bun:test';
import { createMemoryKernel } from '../src/factory.js';

const PROJECT = 'owner-paths';
const NOW = Date.UTC(2026, 11, 12, 0, 0);

function kernel() {
  return createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo' });
}

function record(k: ReturnType<typeof kernel>, text: string, occurredAt: number) {
  return k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt, sourceId: 'test' });
}

describe('owner commitment paths', () => {
  test('a weekly promise advances one occurrence on completion and never twice for the same evidence', () => {
    const k = kernel();
    record(k, '每周一上午九点开周会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW })[0]!.dueAt).toBe(Date.UTC(2026, 11, 14, 0, 0));
    record(k, '这周的周会开完了', NOW + 8 * 86_400_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 8 * 86_400_000 });
    const first = k.commitments.list({ projectId: PROJECT, now: NOW + 8 * 86_400_000 })[0]!;
    expect(first.dueAt).toBe(Date.UTC(2026, 11, 21, 0, 0));
    expect(first.status).not.toBe('completed');
    k.commitments.compile({ projectId: PROJECT, now: NOW + 8 * 86_400_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 8 * 86_400_000 })[0]!.dueAt).toBe(Date.UTC(2026, 11, 21, 0, 0));
    k.close();
  });

  test('a minute reminder waits for its instant and surfaces once', () => {
    const k = kernel();
    record(k, '5分钟后提醒我喝水', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW })[0]!.dueAt).toBe(NOW + 5 * 60_000);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: NOW + 60_000 })).toEqual([]);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: NOW + 5 * 60_000 })[0]!.content).toBe('5分钟后提醒我喝水');
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: NOW + 5 * 60_000 })).toEqual([]);
    k.close();
  });

  test('a weekly promise seen first together with its completion advances once', () => {
    const k = kernel();
    record(k, '每周一上午九点开周会', NOW);
    record(k, '这周的周会开完了', NOW + 86_400_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 86_400_000 });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW + 86_400_000 })[0]!;
    expect(entry.status).not.toBe('completed');
    expect(entry.dueAt).toBe(Date.UTC(2026, 11, 21, 0, 0));
    k.close();
  });

  test('explicit completion of a weekly promise advances once and refuses foreign evidence', () => {
    const k = kernel();
    record(k, '每周一上午九点开周会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    const evidence = record(k, '这周的周会开完了', NOW + 8 * 86_400_000);
    k.commitments.complete({ projectId: PROJECT, commitmentId: entry.commitmentId, evidenceEventId: evidence.eventId, now: NOW + 8 * 86_400_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 8 * 86_400_000 })[0]!.dueAt).toBe(Date.UTC(2026, 11, 21, 0, 0));
    k.commitments.compile({ projectId: PROJECT, now: NOW + 8 * 86_400_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 8 * 86_400_000 })[0]!.dueAt).toBe(Date.UTC(2026, 11, 21, 0, 0));
    expect(() => k.commitments.complete({ projectId: PROJECT, commitmentId: entry.commitmentId, evidenceEventId: 'evt-missing', now: NOW })).toThrow();
    k.close();
  });

  test('a Chinese-numeral minute reminder also waits and surfaces once', () => {
    const k = kernel();
    record(k, '十分钟后提醒我喝水', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: NOW + 1_000 })).toEqual([]);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: NOW + 10 * 60_000 })).toHaveLength(1);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: NOW + 10 * 60_000 })).toEqual([]);
    k.close();
  });

  test('correcting a commitment content keeps the opening row as evidence', () => {
    const k = kernel();
    const event = record(k, '明天去医元复查', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    const corrected = k.commitments.correctContent({ projectId: PROJECT, commitmentId: entry.commitmentId, content: '明天去医院复查', evidenceEventId: event.eventId, now: NOW });
    expect(corrected.content).toBe('明天去医院复查');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW })[0]!.content).toBe('明天去医院复查');
    const audit = k.commitments.audit({ projectId: PROJECT, commitmentId: entry.commitmentId });
    expect(audit.some((row) => row.eventType === 'COMMITMENT_OPENED' && row.payload.content === '明天去医元复查')).toBe(true);
    expect(audit.some((row) => row.eventType === 'COMMITMENT_UPDATED' && row.payload.content === '明天去医院复查')).toBe(true);
    const foreign = k.recordRawEvent({ projectId: 'other', workspaceId: 'other', threadId: 't', sessionId: 's', role: 'user', content: '别的项目', occurredAt: NOW, sourceId: 'test' });
    expect(() => k.commitments.correctContent({ projectId: PROJECT, commitmentId: entry.commitmentId, content: '别的项目', evidenceEventId: foreign.eventId, now: NOW })).toThrow();
    k.close();
  });
});
