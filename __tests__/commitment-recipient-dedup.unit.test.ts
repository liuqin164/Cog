import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'recipient-dedup';
const T = Date.parse('2028-06-05T02:00:00Z');

function openWith(texts: string[]) {
  const k = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Shanghai' });
  texts.forEach((text, i) => k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: T + i * 1000, sourceId: 'test' }));
  k.commitments.compile({ projectId: PROJECT, now: T + 10_000 });
  const entries = k.commitments.list({ projectId: PROJECT, now: T + 10_000, limit: 20 });
  k.close();
  return entries;
}

describe('commitment recipient dedup (#634)', () => {
  test('同 content 同 due 不同 recipient 两条都开', () => {
    const entries = openWith(['我答应方老师，下周四前把珍本清单发过去。', '我答应唐叔，下周四前把珍本清单发过去。']);
    expect(entries.map((entry) => entry.recipient).sort()).toEqual(['唐叔', '方老师']);
    expect(entries.every((entry) => entry.status === 'pending')).toBe(true);
  });

  test('同 content 同 due 一有一无 recipient 两条都开', () => {
    const entries = openWith(['我答应方老师，下周四前把珍本清单发过去。', '下周四前把珍本清单发过去。']);
    expect(entries).toHaveLength(2);
    expect(entries.filter((entry) => entry.recipient === undefined)).toHaveLength(1);
    expect(entries.filter((entry) => entry.recipient === '方老师')).toHaveLength(1);
  });

  test('同 content 同 due 同 recipient 仍只开一条', () => {
    expect(openWith(['我答应方老师，下周四前把珍本清单发过去。', '我答应方老师，下周四前把珍本清单发过去。'])).toHaveLength(1);
  });

  test('同 content 同 due 都无 recipient 仍只开一条', () => {
    expect(openWith(['下周四前把珍本清单发过去。', '下周四前把珍本清单发过去。'])).toHaveLength(1);
  });

  test('改期启发式分支同 recipient 合并、跨 recipient 不合并', () => {
    const merged = openWith(['我答应方老师，下周五前把珍本清单发过去。', '我答应方老师，下周四前把珍本清单发过去。']);
    expect(merged).toHaveLength(1);
    const split = openWith(['我答应方老师，下周五前把珍本清单发过去。', '我答应唐叔，下周四前把珍本清单发过去。']);
    expect(split.map((entry) => entry.recipient).sort()).toEqual(['唐叔', '方老师']);
  });
});

test('一次与分批 compile 及重启后重复 compile 不重复开立', () => {
  const texts = ['我答应方老师，下周四前把珍本清单发过去。', '我答应唐叔，下周四前把珍本清单发过去。'];
  const once = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Shanghai' });
  for (const text of texts) once.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: T, sourceId: 'test' });
  expect(once.commitments.compile({ projectId: PROJECT, now: T + 1000 }).opened).toBe(2);
  expect(once.commitments.compile({ projectId: PROJECT, now: T + 2000 }).opened).toBe(0);
  expect(once.commitments.list({ projectId: PROJECT, now: T + 2000, limit: 20 })).toHaveLength(2);
  once.close();

  const batched = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Shanghai' });
  for (const text of texts) {
    batched.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: T, sourceId: 'test' });
    expect(batched.commitments.compile({ projectId: PROJECT, now: T + 1000 }).opened).toBe(1);
  }
  expect(batched.commitments.compile({ projectId: PROJECT, now: T + 2000 }).opened).toBe(0);
  expect(batched.commitments.list({ projectId: PROJECT, now: T + 2000, limit: 20 })).toHaveLength(2);
  batched.close();

  const dbPath = join(makeTempDir('cogmem-dedup-restart-'), 'memory.db');
  const before = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Shanghai' });
  for (const text of texts) before.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: T, sourceId: 'test' });
  expect(before.commitments.compile({ projectId: PROJECT, now: T + 1000 }).opened).toBe(2);
  before.close();
  const after = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Shanghai' });
  expect(after.commitments.compile({ projectId: PROJECT, now: T + 2000 }).opened).toBe(0);
  expect(after.commitments.list({ projectId: PROJECT, now: T + 2000, limit: 20 })).toHaveLength(2);
  after.close();
});
