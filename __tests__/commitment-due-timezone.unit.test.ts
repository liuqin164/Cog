import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { parseCommitmentDue, recognizeCommitments } from '../src/commitment/index.js';
import { createMemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

describe('a due instant follows the project time zone, not UTC', () => {
  test('JST 10:00「明天」是次日 18:00 JST', () => {
    const now = Date.UTC(2026, 10, 15, 1);
    expect(parseCommitmentDue('我明天把文件发你', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 10, 16, 9));
  });

  test('JST 下午三点 is 15:00 the next day, not the 18:00 default', () => {
    const now = Date.UTC(2026, 11, 14, 1); // Mon 10:00 JST
    expect(parseCommitmentDue('我明天下午三点交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 15, 6));
  });

  test('JST 01:00「今晚」是当日 22:00 JST', () => {
    const now = Date.UTC(2026, 10, 14, 16);
    expect(parseCommitmentDue('我今晚把文件发你', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 10, 15, 13));
  });

  test('America/New_York 跨春令时仍落在本地 18:00', () => {
    const now = Date.UTC(2026, 2, 7, 15);
    expect(parseCommitmentDue('我明天把文件发你', now, 'America/New_York').dueAt).toBe(Date.UTC(2026, 2, 8, 22));
  });

  test('a time-leading owner line without 我 is a promise; the same line from the agent is not', () => {
    const now = Date.UTC(2026, 11, 14, 1);
    const [signal] = recognizeCommitments({ text: '周三之前把方案发给苏三', role: 'user', occurredAt: now, timeZone: 'Asia/Tokyo' });
    expect(signal?.owner).toBe('user');
    expect(signal?.content).toContain('方案');
    expect(recognizeCommitments({ text: '周三之前把方案发给苏三', role: 'assistant', occurredAt: now, timeZone: 'Asia/Tokyo' })).toEqual([]);
  });

  test('a thousands separator stays inside the amount', () => {
    const now = Date.UTC(2026, 11, 11, 12);
    const [signal] = recognizeCommitments({ text: '我明天要付房租 1,250 美元给房东。', role: 'user', occurredAt: now, timeZone: 'Asia/Tokyo' });
    expect(signal?.content).toContain('1,250');
    expect(signal?.content).not.toContain('1，250');
  });

  test('这周五 stays this Friday even when past; bare 周五 rolls', () => {
    const now = Date.UTC(2026, 11, 11, 13);
    expect(parseCommitmentDue('我这周五交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 11, 9));
    expect(parseCommitmentDue('我周五交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 18, 9));
  });

  test('a weekday already past 18:00 rolls to the next week', () => {
    const now = Date.UTC(2026, 11, 11, 13); // Fri 22:00 JST
    expect(parseCommitmentDue('我周五交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 18, 9));
    expect(parseCommitmentDue('I need to send it by Friday.', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 18, 9));
  });

  test('an explicit 今天 whose time passed stays today, not tomorrow', () => {
    const now = Date.UTC(2026, 11, 11, 13); // Fri 22:00 JST
    expect(parseCommitmentDue('我今天下午三点交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 11, 6));
    expect(parseCommitmentDue('我下午三点交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 12, 6));
  });

  test('colon times combine with weekdays, month-end and full-width colons', () => {
    const now = Date.UTC(2026, 11, 11, 4); // Fri 13:00 JST
    expect(parseCommitmentDue('下周一10:00交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 14, 1));
    expect(parseCommitmentDue('周三10:00交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 16, 1));
    expect(parseCommitmentDue('月底10:00交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 31, 1));
    expect(parseCommitmentDue('今夜11:30交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 11, 14, 30));
    expect(parseCommitmentDue('明天15：00交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 12, 6));
  });

  test('a colon clock time is the stated minute, and 下午/晚上 shift it', () => {
    const now = Date.UTC(2026, 11, 11, 4); // Fri 13:00 JST
    expect(parseCommitmentDue('明天15:00前报告要交。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 12, 6));
    expect(parseCommitmentDue('明天下午3:30交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 12, 6, 30));
    expect(parseCommitmentDue('今晚8:30交报告。', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 11, 11, 11, 30));
  });

  test('a passport pickup reminder is a commitment', () => {
    expect(recognizeCommitments({ text: '提醒我明天下午三点取护照。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })).toHaveLength(1);
    expect(recognizeCommitments({ text: '明天下午三点我去取护照，不用提醒我。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })).toEqual([]);
  });

  test('a same-speaker continuation keeps its second assignment', () => {
    const signal = recognizeCommitments({ text: '明天上午交周报，下午负责对接客户。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })[0]!;
    expect(signal.content).toContain('下午负责对接客户');
    const later = recognizeCommitments({ text: '明天上午交周报，后天负责对接客户。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })[0]!;
    expect(later.content).toContain('后天负责对接客户');
  });

  test('a shared plan keeps only the owner assignment', () => {
    const signal = recognizeCommitments({ text: '周六聚会我负责订餐厅，王芳负责买酒，李明负责接人。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })[0]!;
    expect(signal.content).toBe('周六聚会我负责订餐厅');
  });

  test('a trailing opt-out does not swallow an unrelated promise', () => {
    expect(recognizeCommitments({ text: '明天下午三点交报告，别提醒我太早了。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })).toHaveLength(1);
    expect(recognizeCommitments({ text: '明天下午三点交报告，另外别再提醒我买咖啡豆了。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })).toHaveLength(1);
  });

  test('a multi-intent receipt keeps only the promise', () => {
    const signal = recognizeCommitments({ text: '明天下午三点交报告，另外以后咖啡别加糖，今天天气真不错。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })[0]!;
    expect(signal.content).toBe('明天下午三点交报告');
  });

  test('inviting someone to dinner is a commitment', () => {
    expect(recognizeCommitments({ text: '周六晚上七点请王芳吃饭。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })).toHaveLength(1);
  });

  test('hospital visits and pickups are action commitments', () => {
    expect(recognizeCommitments({ text: '我明天下午三点去医院。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 1), timeZone: 'Asia/Tokyo' })).toHaveLength(1);
    expect(recognizeCommitments({ text: '我周六上午十点去取快递。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 1), timeZone: 'Asia/Tokyo' })).toHaveLength(1);
    expect(recognizeCommitments({ text: '我周六上午十点陪孩子游泳。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 1), timeZone: 'Asia/Tokyo' })).toHaveLength(1);
  });

  test('a follow-up clause keeps the debt it belongs to', () => {
    const signal = recognizeCommitments({ text: '我欠王芳 500 块，下周还。', role: 'user', occurredAt: Date.UTC(2026, 11, 11, 21, 45), timeZone: 'Asia/Tokyo' })[0]!;
    expect(signal.content).toContain('王芳');
    expect(signal.content).toContain('500');
  });

  test('colon times follow the same day anchors', () => {
    const tomorrow = recognizeCommitments({ text: '明天上午10:00把周五的方案发你。', role: 'user', occurredAt: Date.UTC(2026, 11, 14, 1), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(tomorrow.dueAt!).toISOString()).toBe('2026-12-15T01:00:00.000Z');
    const next = recognizeCommitments({ text: '下周五下午3:00交报告。', role: 'user', occurredAt: Date.UTC(2026, 11, 16, 1), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(next.dueAt!).toISOString()).toBe('2026-12-25T06:00:00.000Z');
    const evening = recognizeCommitments({ text: '明晚八点把周五的方案发你。', role: 'user', occurredAt: Date.UTC(2026, 11, 14, 1), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(evening.dueAt!).toISOString()).toBe('2026-12-15T11:00:00.000Z');
  });

  test('explicit days win over a weekday mention', () => {
    const tomorrow = recognizeCommitments({ text: '明天上午十点把周五的方案发你。', role: 'user', occurredAt: Date.UTC(2026, 11, 14, 1), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(tomorrow.dueAt!).toISOString()).toBe('2026-12-15T01:00:00.000Z');
  });

  test('next-week weekday keeps next week', () => {
    const next = recognizeCommitments({ text: '下周五下午三点交报告。', role: 'user', occurredAt: Date.UTC(2026, 11, 16, 1), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(next.dueAt!).toISOString()).toBe('2026-12-25T06:00:00.000Z');
  });

  test('next month today is a calendar month, not thirty days', () => {
    const signal = recognizeCommitments({ text: '下个月今天交房租。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(signal.dueAt!).toISOString()).toBe('2027-01-12T09:00:00.000Z');
    const timed = recognizeCommitments({ text: '下个月今天下午三点交房租。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(timed.dueAt!).toISOString()).toBe('2027-01-12T06:00:00.000Z');
  });

  test('a named foreign timezone keeps its wall time', () => {
    const signal = recognizeCommitments({ text: '明天下午三点（伦敦时间）交报告。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(signal.dueAt!).toISOString()).toBe('2026-12-13T15:00:00.000Z');
  });

  test('点半 keeps the half hour', () => {
    const signal = recognizeCommitments({ text: '明天下午两点半约了牙医。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 0), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(signal.dueAt!).toISOString()).toBe('2026-12-13T05:30:00.000Z');
  });

  test('a weekday with a clock time keeps the weekday date', () => {
    const signal = recognizeCommitments({ text: '周五下午三点交报告。', role: 'user', occurredAt: Date.UTC(2026, 11, 11, 21, 45), timeZone: 'Asia/Tokyo' })[0]!;
    expect(new Date(signal.dueAt!).toISOString()).toBe('2026-12-18T06:00:00.000Z');
  });

  test('a dental visit is an action commitment', () => {
    expect(recognizeCommitments({ text: '我周六上午十点去看牙医。', role: 'user', occurredAt: Date.UTC(2026, 11, 12, 1), timeZone: 'Asia/Tokyo' })).toHaveLength(1);
  });

  test('the recognizer carries the zone for every signal', () => {
    const [signal] = recognizeCommitments({
      text: '我明天把文件发你。',
      role: 'user',
      occurredAt: Date.UTC(2026, 10, 15, 1),
      timeZone: 'Asia/Tokyo',
    });
    expect(signal?.dueAt).toBe(Date.UTC(2026, 10, 16, 9));
  });

  test('the commitment book reads its project zone end to end', () => {
    const scratch = makeTempDir('cogmem-commitment-zone-');
    const kernel = createMemoryKernel({ dbPath: join(scratch, 'memory.db'), projectTimeZone: 'Asia/Tokyo' });
    try {
      const projectId = 'commitment-tokyo';
      const now = Date.UTC(2026, 10, 15, 1);
      kernel.recordRawEvent({ projectId, threadId: 't-tokyo', role: 'user', content: '我明天把文件发你。', occurredAt: now });
      kernel.commitments.compile({ projectId, now: now + 1_000 });
      expect(kernel.commitments.list({ projectId, now: now + 1_000 })[0]!.dueAt).toBe(Date.UTC(2026, 10, 16, 9));
    } finally {
      kernel.close();
    }
  });
});

describe('下周X and 这周 follow ISO weekday numbering', () => {
  const targets = [
    ['一', 1],
    ['二', 2],
    ['三', 3],
    ['四', 4],
    ['五', 5],
    ['六', 6],
    ['日', 7],
  ] as const;
  const daysAhead: Record<number, readonly number[]> = {
    1: [7, 8, 9, 10, 11, 12, 13],
    2: [6, 7, 8, 9, 10, 11, 12],
    3: [5, 6, 7, 8, 9, 10, 11],
    4: [4, 5, 6, 7, 8, 9, 10],
    5: [3, 4, 5, 6, 7, 8, 9],
    6: [2, 3, 4, 5, 6, 7, 8],
    7: [1, 2, 3, 4, 5, 6, 7],
  };
  const weekdayNames: Record<number, string> = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '日' };

  for (const [todayIso, row] of Object.entries(daysAhead)) {
    for (const [token, targetIso] of targets) {
      test(`JST 00:30 周${weekdayNames[Number(todayIso)]}说下周${token}`, () => {
        const now = Date.UTC(2026, 10, 15 + Number(todayIso) - 1, 15, 30);
        const expected = Date.UTC(2026, 10, 16 + Number(todayIso) - 1 + row[targetIso - 1]!, 9);
        expect(parseCommitmentDue(`我下周${token}把方案给你`, now, 'Asia/Tokyo').dueAt).toBe(expected);
      });
    }
  }

  test('JST 周三 00:30 说「下周一」是 5 天后的周一 18:00', () => {
    const now = Date.UTC(2026, 10, 17, 15, 30);
    expect(parseCommitmentDue('我下周一前把方案给你', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 10, 23, 9));
  });

  test('JST 周日 00:30 说「这周」是当天 18:00', () => {
    const now = Date.UTC(2026, 10, 21, 15, 30);
    expect(parseCommitmentDue('我这周把方案给你', now, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2026, 10, 22, 9));
  });
});

describe('recurrence keeps wall time across DST', () => {
  function nextAfterComplete(now: number): number {
    const scratch = makeTempDir('cogmem-commitment-dst-');
    const kernel = createMemoryKernel({ dbPath: join(scratch, 'memory.db'), projectTimeZone: 'Europe/London' });
    try {
      const projectId = 'commitment-london';
      kernel.recordRawEvent({ projectId, threadId: 't', role: 'user', content: '每周一交周报。', occurredAt: now });
      kernel.commitments.compile({ projectId, now });
      const entry = kernel.commitments.list({ projectId, now })[0]!;
      kernel.commitments.reschedule({ projectId, commitmentId: entry.commitmentId, dueAt: now, now: now + 1 });
      const done = kernel.recordRawEvent({ projectId, threadId: 't', role: 'user', content: '做完了。', occurredAt: now + 2 });
      kernel.commitments.complete({ projectId, commitmentId: entry.commitmentId, evidenceEventId: done.eventId, now: now + 2 });
      kernel.commitments.compile({ projectId, now: now + 3 });
      return kernel.commitments.list({ projectId, now: now + 3 })[0]!.dueAt!;
    } finally {
      kernel.close();
    }
  }

  test('spring-forward week keeps 09:00 London', () => {
    expect(nextAfterComplete(Date.UTC(2027, 2, 22, 9))).toBe(Date.UTC(2027, 2, 29, 8));
  });

  test('fall-back anchor keeps 09:00 London', () => {
    expect(nextAfterComplete(Date.UTC(2027, 9, 31, 9))).toBe(Date.UTC(2027, 10, 7, 9));
  });
});

describe('vague continuation phrases do not become commitments', () => {
  test('明天继续 and 回头再说 are dropped, while a concrete object stays', () => {
    const now = Date.UTC(2026, 11, 15, 1);
    expect(recognizeCommitments({ text: '明天继续', role: 'user', occurredAt: now, timeZone: 'Asia/Tokyo' })).toEqual([]);
    expect(recognizeCommitments({ text: '回头再说', role: 'user', occurredAt: now, timeZone: 'Asia/Tokyo' })).toEqual([]);
    expect(recognizeCommitments({ text: '以后弄', role: 'user', occurredAt: now, timeZone: 'Asia/Tokyo' })).toEqual([]);
    const kept = recognizeCommitments({ text: '明天继续写报告', role: 'user', occurredAt: now, timeZone: 'Asia/Tokyo' });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.content).toContain('写报告');
  });
});
