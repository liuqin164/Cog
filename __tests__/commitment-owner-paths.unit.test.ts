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
  test('an early cancellation kills a minute reminder and it never surfaces', () => {
    const k = kernel();
    record(k, '十分钟后提醒我关火', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const evidence = record(k, '不用提醒了', NOW + 60_000);
    expect(k.commitments.cancelMinuteFromText({ projectId: PROJECT, text: '不用提醒了', evidenceEventId: evidence.eventId, now: NOW + 60_000 }).status).toBe('cancelled');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.status).toBe('cancelled');
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: NOW + 10 * 60_000 })).toEqual([]);
    k.close();
  });

  test('two nearby minute reminders surface once each in due order', () => {
    const k = kernel();
    record(k, '十分钟后提醒我喝水', NOW);
    record(k, '五分钟后提醒我关火', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const surfaced = k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: NOW + 11 * 60_000, limit: 10 });
    expect(surfaced.map((item) => item.content)).toEqual(['五分钟后提醒我关火', '十分钟后提醒我喝水']);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: NOW + 11 * 60_000, limit: 10 })).toEqual([]);
    k.close();
  });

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

  test('named other-person clauses become third-party rows while the owner clause stays the owner', () => {
    const k = kernel();
    record(k, '明天上午十点王芳送文件,十一点李明来取货,下午三点我开会。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entries = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 });
    expect(entries.map((entry) => entry.owner)).toEqual(['third-party', 'third-party', 'user']);
    expect(entries.map((entry) => entry.dueAt)).toEqual([Date.UTC(2026, 11, 13, 1), Date.UTC(2026, 11, 13, 2), Date.UTC(2026, 11, 13, 6)]);
    expect(entries[2]!.content).toBe('下午三点我开会');
    k.close();
  });

  test('skipping one week keeps the weekly series and cancelling the series closes it', () => {
    const k = kernel();
    record(k, '每周一上午九点开周会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const skipEvidence = record(k, '下周的周会取消，后面的照常', NOW + 60_000);
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '下周的周会取消，后面的照常', evidenceEventId: skipEvidence.eventId, now: NOW + 60_000 }).status).toBe('skipped');
    const open = k.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!;
    expect(open.dueAt).toBe(Date.UTC(2026, 11, 21, 0, 0));
    expect(open.status).not.toBe('cancelled');
    const cancelEvidence = record(k, '周会以后都不开了', NOW + 120_000);
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '周会以后都不开了', evidenceEventId: cancelEvidence.eventId, now: NOW + 120_000 }).status).toBe('cancelled');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 120_000 })[0]!.status).toBe('cancelled');
    k.commitments.compile({ projectId: PROJECT, now: NOW + 180_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 180_000 })[0]!.status).toBe('cancelled');
    k.close();
  });

  test('a daily promise advances by one day on completion', () => {
    const k = kernel();
    record(k, '每天上午九点开会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 9 * 3_600_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 9 * 3_600_000 })[0]!.dueAt).toBe(Date.UTC(2026, 11, 13, 0, 0));
    record(k, '上午九点的会开完了', NOW + 25 * 3_600_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 25 * 3_600_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 25 * 3_600_000 })[0]!.dueAt).toBe(Date.UTC(2026, 11, 14, 0, 0));
    k.close();
  });

  test('plain chat wording correction updates the unique matching promise', () => {
    const k = kernel();
    record(k, '明天去医元复查', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const evidence = record(k, '把刚才那条里的医元改成医院', NOW + 60_000);
    const result = k.commitments.correctContentFromText({ projectId: PROJECT, text: '把刚才那条里的医元改成医院', evidenceEventId: evidence.eventId, now: NOW + 60_000 });
    expect(result.status).toBe('corrected');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.content).toBe('明天去医院复查');
    k.close();
  });

  test('a time-only 改成 does not replace promise wording', () => {
    const k = kernel();
    record(k, '明天上午去医元复查', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const evidence = record(k, '明天上午的复查改成下午', NOW + 60_000);
    const result = k.commitments.correctContentFromText({ projectId: PROJECT, text: '明天上午的复查改成下午', evidenceEventId: evidence.eventId, now: NOW + 60_000 });
    expect(result.status).toBe('none');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.content).toBe('明天上午去医元复查');
    k.close();
  });

  test('a plain chat correction with two matching promises does not guess', () => {
    const k = kernel();
    record(k, '明天去医元复查', NOW);
    record(k, '后天去医元拿药', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const evidence = record(k, '把刚才那条里的医元改成医院', NOW + 60_000);
    const result = k.commitments.correctContentFromText({ projectId: PROJECT, text: '把刚才那条里的医元改成医院', evidenceEventId: evidence.eventId, now: NOW + 60_000 });
    expect(result.status).toBe('ambiguous');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000 }).every((entry) => entry.content.includes('医元'))).toBe(true);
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
