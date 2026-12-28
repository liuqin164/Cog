import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'recipient-isolation';
const T = Date.parse('2028-06-05T02:00:00Z');
const OPEN = ['我答应方老师，下周四前把珍本清单发过去。', '我答应唐叔，下周四前把珍本清单发过去。'];
const PREFIX_OPEN = ['我答应陈思远，下周四前把珍本清单发过去。', '我答应陈思，下周四前把珍本清单发过去。'];

function append(k: MemoryKernel, text: string, occurredAt: number) {
  return k.recordRawEvent({
    projectId: PROJECT,
    workspaceId: PROJECT,
    threadId: 't',
    sessionId: 's',
    role: 'user',
    content: text,
    occurredAt,
    sourceId: 'test',
  });
}

function openBook(texts = OPEN) {
  const k = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Shanghai' });
  const ids = texts.map((text, index) => append(k, text, T + index * 1000).eventId);
  expect(k.commitments.compile({ projectId: PROJECT, now: T + 10_000 }).opened).toBe(texts.length);
  return { k, ids };
}

function snapshot(k: MemoryKernel, now: number) {
  return Object.fromEntries(k.commitments.list({ projectId: PROJECT, now, limit: 20 }).map((entry) => [
    entry.recipient ?? '',
    { status: entry.status, refs: entry.sourceRefs.map((ref) => ref.eventId) },
  ]));
}

describe('commitment recipient isolation (#635)', () => {
  test('explicit completion for one recipient leaves the other open with provenance intact', () => {
    const { k, ids } = openBook();
    const done = append(k, '珍本清单已经发给方老师了。', T + 60_000);
    expect(k.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(1);
    const after = snapshot(k, T + 60_000);
    expect(after['方老师']!.status).toBe('completed');
    expect(after['方老师']!.refs).toContain(done.eventId);
    expect(after['唐叔']).toEqual({ status: 'pending', refs: [ids[1]!] });
    expect(k.commitments.compile({ projectId: PROJECT, now: T + 61_000 }).closed).toBe(0);
    expect(snapshot(k, T + 61_000)['唐叔']).toEqual({ status: 'pending', refs: [ids[1]!] });
    k.close();
  });

  test('explicit cancellation for one recipient leaves the other open with provenance intact', () => {
    const { k, ids } = openBook();
    const cancel = append(k, '唐叔的珍本清单不用做了。', T + 60_000);
    expect(k.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(1);
    const after = snapshot(k, T + 60_000);
    expect(after['唐叔']!.status).toBe('cancelled');
    expect(after['唐叔']!.refs).toContain(cancel.eventId);
    expect(after['方老师']).toEqual({ status: 'pending', refs: [ids[0]!] });
    expect(k.commitments.compile({ projectId: PROJECT, now: T + 61_000 }).closed).toBe(0);
    k.close();
  });

  test('same-task completion or cancellation with no named recipient closes neither', () => {
    for (const evidence of ['珍本清单已经发出去了。', '珍本清单不用做了。']) {
      const { k, ids } = openBook();
      append(k, evidence, T + 60_000);
      expect(k.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(0);
      expect(snapshot(k, T + 60_000)).toEqual({
        '方老师': { status: 'pending', refs: [ids[0]!] },
        '唐叔': { status: 'pending', refs: [ids[1]!] },
      });
      expect(k.commitments.compile({ projectId: PROJECT, now: T + 61_000 }).closed).toBe(0);
      k.close();
    }
  });

  test('single unambiguous completion and cancellation still close', () => {
    for (const [evidence, status] of [['珍本清单已经发出去了。', 'completed'], ['珍本清单不用做了。', 'cancelled']] as const) {
      const k = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Shanghai' });
      append(k, '下周四前把珍本清单发过去。', T);
      expect(k.commitments.compile({ projectId: PROJECT, now: T + 1000 }).opened).toBe(1);
      const ev = append(k, evidence, T + 60_000);
      expect(k.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(1);
      const entry = k.commitments.list({ projectId: PROJECT, now: T + 60_000, limit: 20 })[0]!;
      expect(entry.status).toBe(status);
      expect(entry.sourceRefs.map((ref) => ref.eventId)).toContain(ev.eventId);
      k.close();
    }
  });

  test('batch text entries isolate named recipients and refuse same-task ambiguity', () => {
    const named = openBook();
    const namedEvidence = append(named.k, '方老师那份都做完了', T + 60_000);
    expect(named.k.commitments.completeBatchFromText({ projectId: PROJECT, text: '方老师那份都做完了', evidenceEventId: namedEvidence.eventId, now: T + 60_000 }).status).toBe('completed');
    expect(snapshot(named.k, T + 60_000)['方老师']!.status).toBe('completed');
    expect(snapshot(named.k, T + 60_000)['唐叔']).toEqual({ status: 'pending', refs: [named.ids[1]!] });
    named.k.close();

    for (const [method, text] of [['complete', '这两件都做完了'], ['cancel', '刚才那两件都不用做了']] as const) {
      const ambiguous = openBook();
      const evidence = append(ambiguous.k, text, T + 60_000);
      const result = method === 'complete'
        ? ambiguous.k.commitments.completeBatchFromText({ projectId: PROJECT, text, evidenceEventId: evidence.eventId, now: T + 60_000 })
        : ambiguous.k.commitments.cancelBatchFromText({ projectId: PROJECT, text, evidenceEventId: evidence.eventId, now: T + 60_000 });
      expect(result.status).toBe('ambiguous');
      expect(snapshot(ambiguous.k, T + 60_000)).toEqual({
        '方老师': { status: 'pending', refs: [ambiguous.ids[0]!] },
        '唐叔': { status: 'pending', refs: [ambiguous.ids[1]!] },
      });
      ambiguous.k.close();
    }
  });

  test('recurring cancellation from text isolates the named recipient', () => {
    const k = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Shanghai' });
    append(k, '每周一上午九点给方老师发周报。', T);
    append(k, '每周一上午九点给唐叔发周报。', T + 1000);
    expect(k.commitments.compile({ projectId: PROJECT, now: T + 10_000 }).opened).toBe(2);
    const ev = append(k, '方老师的周报以后都不交了。', T + 60_000);
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '方老师的周报以后都不交了。', evidenceEventId: ev.eventId, now: T + 60_000 }).status).toBe('cancelled');
    const after = snapshot(k, T + 60_000);
    expect(after['方老师']!.status).toBe('cancelled');
    expect(after['方老师']!.refs).toContain(ev.eventId);
    expect(after['唐叔']!.status).not.toBe('cancelled');
    k.close();
  });

  test('prefix-similar recipient names isolate completion and cancellation', () => {
    for (const [evidence, status] of [['珍本清单已经发给陈思远了。', 'completed'], ['陈思远的珍本清单不用做了。', 'cancelled']] as const) {
      const { k, ids } = openBook(PREFIX_OPEN);
      const ev = append(k, evidence, T + 60_000);
      expect(k.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(1);
      const after = snapshot(k, T + 60_000);
      expect(after['陈思远']!.status).toBe(status);
      expect(after['陈思远']!.refs).toContain(ids[0]!);
      expect(after['陈思远']!.refs).toContain(ev.eventId);
      expect(after['陈思']).toEqual({ status: 'pending', refs: [ids[1]!] });
      expect(k.commitments.compile({ projectId: PROJECT, now: T + 61_000 }).closed).toBe(0);
      expect(snapshot(k, T + 61_000)['陈思']).toEqual({ status: 'pending', refs: [ids[1]!] });
      k.close();
    }
  });

  test('prefix-similar recipient names isolate batch text close', () => {
    const completed = openBook(PREFIX_OPEN);
    const done = append(completed.k, '陈思远那份都做完了', T + 60_000);
    expect(completed.k.commitments.completeBatchFromText({ projectId: PROJECT, text: '陈思远那份都做完了', evidenceEventId: done.eventId, now: T + 60_000 }).status).toBe('completed');
    expect(snapshot(completed.k, T + 60_000)['陈思远']!.status).toBe('completed');
    expect(snapshot(completed.k, T + 60_000)['陈思远']!.refs).toContain(done.eventId);
    expect(snapshot(completed.k, T + 60_000)['陈思']).toEqual({ status: 'pending', refs: [completed.ids[1]!] });
    completed.k.close();

    const cancelled = openBook(PREFIX_OPEN);
    const cancel = append(cancelled.k, '陈思远那两件都不用做了', T + 60_000);
    expect(cancelled.k.commitments.cancelBatchFromText({ projectId: PROJECT, text: '陈思远那两件都不用做了', evidenceEventId: cancel.eventId, now: T + 60_000 }).status).toBe('cancelled');
    expect(snapshot(cancelled.k, T + 60_000)['陈思远']!.status).toBe('cancelled');
    expect(snapshot(cancelled.k, T + 60_000)['陈思远']!.refs).toContain(cancel.eventId);
    expect(snapshot(cancelled.k, T + 60_000)['陈思']).toEqual({ status: 'pending', refs: [cancelled.ids[1]!] });
    cancelled.k.close();
  });

  test('prefix-similar recipient names isolate recurring series cancellation', () => {
    const k = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Shanghai' });
    append(k, '每周一上午九点给陈思远发周报。', T);
    append(k, '每周一上午九点给陈思发周报。', T + 1000);
    expect(k.commitments.compile({ projectId: PROJECT, now: T + 10_000 }).opened).toBe(2);
    const ev = append(k, '陈思远的周报以后都不交了。', T + 60_000);
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '陈思远的周报以后都不交了。', evidenceEventId: ev.eventId, now: T + 60_000 }).status).toBe('cancelled');
    const after = snapshot(k, T + 60_000);
    expect(after['陈思远']!.status).toBe('cancelled');
    expect(after['陈思远']!.refs).toContain(ev.eventId);
    expect(after['陈思']!.status).not.toBe('cancelled');
    k.close();
  });

  test('two explicitly named prefix-similar recipients both close normally', () => {
    const { k, ids } = openBook(PREFIX_OPEN);
    const done = append(k, '珍本清单已经发给陈思和陈思远了。', T + 60_000);
    expect(k.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(2);
    const after = snapshot(k, T + 60_000);
    for (const [recipient, id] of [['陈思远', ids[0]!], ['陈思', ids[1]!]] as const) {
      expect(after[recipient]!.status).toBe('completed');
      expect(after[recipient]!.refs).toContain(id);
      expect(after[recipient]!.refs).toContain(done.eventId);
    }
    k.close();
  });

  test('short-name completion and cancellation isolate the short-named recipient with real SQLite', () => {
    for (const [evidence, status] of [['珍本清单已经发给陈思了。', 'completed'], ['陈思的珍本清单不用做了。', 'cancelled']] as const) {
      const dbPath = join(makeTempDir('cogmem-recipient-isolation-'), 'memory.sqlite');
      const first = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Shanghai' });
      const ids = PREFIX_OPEN.map((text, index) => append(first, text, T + index * 1000).eventId);
      expect(first.commitments.compile({ projectId: PROJECT, now: T + 10_000 }).opened).toBe(2);
      const ev = append(first, evidence, T + 60_000);
      expect(first.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(1);
      first.close();
      const second = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Shanghai' });
      expect(second.commitments.compile({ projectId: PROJECT, now: T + 61_000 }).closed).toBe(0);
      const after = snapshot(second, T + 61_000);
      expect(after['陈思']!.status).toBe(status);
      expect(after['陈思']!.refs).toContain(ids[1]!);
      expect(after['陈思']!.refs).toContain(ev.eventId);
      expect(after['陈思远']).toEqual({ status: 'pending', refs: [ids[0]!] });
      second.close();
    }
  });

  test('short-name alone completion and cancellation close with real SQLite', () => {
    for (const [evidence, status] of [['珍本清单已经发给陈思了。', 'completed'], ['陈思的珍本清单不用做了。', 'cancelled']] as const) {
      const dbPath = join(makeTempDir('cogmem-recipient-isolation-'), 'memory.sqlite');
      const k = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Shanghai' });
      append(k, PREFIX_OPEN[1]!, T);
      expect(k.commitments.compile({ projectId: PROJECT, now: T + 10_000 }).opened).toBe(1);
      const ev = append(k, evidence, T + 60_000);
      expect(k.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(1);
      const after = snapshot(k, T + 60_000);
      expect(after['陈思']!.status).toBe(status);
      expect(after['陈思']!.refs).toContain(ev.eventId);
      expect(k.commitments.compile({ projectId: PROJECT, now: T + 61_000 }).closed).toBe(0);
      k.close();
    }
  });

  test('unknown longer name does not close the short-named commitment with real SQLite', () => {
    const dbPath = join(makeTempDir('cogmem-recipient-isolation-'), 'memory.sqlite');
    const k = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Shanghai' });
    const id = append(k, PREFIX_OPEN[1]!, T).eventId;
    expect(k.commitments.compile({ projectId: PROJECT, now: T + 10_000 }).opened).toBe(1);
    append(k, '珍本清单已经发给陈思远了。', T + 60_000);
    expect(k.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(0);
    expect(snapshot(k, T + 60_000)['陈思']).toEqual({ status: 'pending', refs: [id] });
    k.close();
  });

  test('recipient isolation persists across restart with real SQLite', () => {
    for (const [texts, evidence] of [[OPEN, '珍本清单已经发给方老师了。'], [PREFIX_OPEN, '珍本清单已经发给陈思远了。']] as const) {
      const dbPath = join(makeTempDir('cogmem-recipient-isolation-'), 'memory.sqlite');
      const first = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Shanghai' });
      const ids = texts.map((text, index) => append(first, text, T + index * 1000).eventId);
      expect(first.commitments.compile({ projectId: PROJECT, now: T + 10_000 }).opened).toBe(2);
      const ev = append(first, evidence, T + 60_000);
      expect(first.commitments.compile({ projectId: PROJECT, now: T + 60_000 }).closed).toBe(1);
      first.close();
      const second = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Shanghai' });
      expect(second.commitments.compile({ projectId: PROJECT, now: T + 61_000 }).closed).toBe(0);
      const after = snapshot(second, T + 61_000);
      expect(after[texts === OPEN ? '方老师' : '陈思远']!.status).toBe('completed');
      expect(after[texts === OPEN ? '方老师' : '陈思远']!.refs).toContain(ev.eventId);
      expect(after[texts === OPEN ? '唐叔' : '陈思']).toEqual({ status: 'pending', refs: [ids[1]!] });
      second.close();
    }
  });
});
