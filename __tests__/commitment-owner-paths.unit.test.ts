import { describe, expect, test } from 'bun:test';
import { createMemoryKernel } from '../src/factory.js';
import { cancellationEvidence, recognizeCommitments } from '../src/commitment/CommitmentRecognition.js';
import { detectMemoryExclusionDirective } from '../src/agent/MemoryExclusion.js';

const PROJECT = 'owner-paths';
const NOW = Date.UTC(2026, 11, 12, 0, 0);

function kernel() {
  return createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo' });
}

function record(k: ReturnType<typeof kernel>, text: string, occurredAt: number) {
  return k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt, sourceId: 'test' });
}

describe('owner commitment paths', () => {
  test('Japanese promise completion closes the matching promise and exclusion is recognized', () => {
    const k = kernel();
    record(k, '金曜日の午後3時に林さんにデザイン案を送ると約束します。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const later = NOW + 3 * 24 * 60 * 60 * 1000;
    record(k, '今日デザイン案を送ったよ。', later);
    k.commitments.compile({ projectId: PROJECT, now: later });
    expect(k.commitments.list({ projectId: PROJECT, now: later, limit: 10 })[0]!.status).toBe('completed');
    expect(detectMemoryExclusionDirective('これは覚えないで：健康診断の結果は書斎の引き出しにあります。')).toBe('exclude');
    expect(detectMemoryExclusionDirective('料理を残さないで。')).toBeNull();
    expect(detectMemoryExclusionDirective('このファイルを保存しないで。')).toBeNull();
    expect(cancellationEvidence('我算了算搬家报价单要三千。')).toBe(false);
    expect(cancellationEvidence('不会放弃搬家报价单。')).toBe(false);
    expect(cancellationEvidence('算了，不退了。')).toBe(true);
    k.close();
  });

  test('remember-reminder phrasing opens and colloquial cancellation closes', () => {
    const k = kernel();
    record(k, '记得周三前把样品退回去。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const opened = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 })[0]!;
    expect(opened.content).toBe('周三前把样品退回去');
    expect(opened.status).toBe('pending');
    record(k, '样品退货那事算了，不退了。', NOW + 60_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 })[0]!.status).toBe('cancelled');
    k.close();
  });

  test('completion closes only the best-matching promise and assistant past narration is ignored', () => {
    const k = kernel();
    record(k, '我答应周三上午十点把搬家报价单发给周岚。', NOW);
    record(k, '明天早上七点半提醒我带搬家用的卷尺。', NOW + 1000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    const later = NOW + 3 * 24 * 60 * 60 * 1000;
    record(k, '搬家报价单、周岚に送ったよ。', later);
    k.commitments.compile({ projectId: PROJECT, now: later });
    const statuses = Object.fromEntries(k.commitments.list({ projectId: PROJECT, now: later, limit: 10 }).map((entry) => [entry.content, entry.status]));
    expect(statuses['我答应周三上午十点把搬家报价单发给周岚']).toBe('completed');
    expect(['pending', 'overdue']).toContain(statuses['明天早上七点半提醒我带搬家用的卷尺']);
    expect(recognizeCommitments({ text: '我按你要看的四类整理了一遍：', role: 'assistant', occurredAt: NOW, timeZone: 'Asia/Tokyo' })).toEqual([]);
    k.close();
  });

  test('整理好了 closes a matching promise with 已经 or a bare statement, not hedge, partial, question, or future wording', () => {
    const open = () => {
      const k = kernel();
      record(k, '我答应月底前把夏季花艺课表整理好。', NOW);
      k.commitments.compile({ projectId: PROJECT, now: NOW });
      return k;
    };
      for (const text of ['夏季花艺课表好像整理好了。', '夏季花艺课表应该整理好了吧。', '夏季花艺课表可能已经整理好了。', '夏季花艺课表已经整理了一半。', '夏季花艺课表整理了一部分。', '明天把夏季花艺课表整理好了发给你。', '等我明天把夏季花艺课表整理好了告诉你。', '如果夏季花艺课表整理好了告诉我。', '夏季花艺课表整理好了吗？', '夏季花艺课表还没整理好。']) {
      const k = open();
      record(k, text, NOW + 30_000);
      k.commitments.compile({ projectId: PROJECT, now: NOW + 40_000 });
      expect(k.commitments.list({ projectId: PROJECT, now: NOW + 40_000, limit: 20 }).find((entry) => entry.content.includes('答应') && entry.content.includes('夏季花艺课表'))!.status).toBe('pending');
      k.close();
    }
    const k = open();
    record(k, '夏季花艺课表已经整理好了。', NOW + 60_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 70_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 70_000, limit: 20 }).find((entry) => entry.content.includes('答应') && entry.content.includes('夏季花艺课表'))!.status).toBe('completed');
    k.close();
    const bare = open();
    record(bare, '夏季花艺课表整理好了。', NOW + 60_000);
    bare.commitments.compile({ projectId: PROJECT, now: NOW + 70_000 });
    expect(bare.commitments.list({ projectId: PROJECT, now: NOW + 70_000, limit: 20 }).find((entry) => entry.content.includes('答应') && entry.content.includes('夏季花艺课表'))!.status).toBe('completed');
    bare.close();
  });

  test('tense ambiguity, partial completion, and rhetorical questions stay honest', () => {
    const N = Date.parse('2026-12-14T00:00:00Z');
    for (const text of ['上周六我是在梅田办公室整理旧合同的。', '每周六我都在梅田办公室整理旧合同。', '我周六在梅田办公室整理旧合同。']) {
      expect(recognizeCommitments({ text, role: 'user', occurredAt: N, timeZone: 'Asia/Tokyo' })).toEqual([]);
    }
    expect(recognizeCommitments({ text: '这周六下午三点我要在梅田办公室整理旧合同。', role: 'user', occurredAt: N, timeZone: 'Asia/Tokyo' })).toHaveLength(1);
    const k1 = kernel();
    record(k1, '周五前把仓库整理完。', NOW);
    k1.commitments.compile({ projectId: PROJECT, now: NOW });
    record(k1, '不是说不用了，周五前整理仓库还是要做的。', NOW + 60_000);
    k1.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    const entries1 = k1.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 });
    expect(entries1).toHaveLength(1);
    expect(entries1[0]!.status).toBe('pending');
    k1.close();
    const k2 = kernel();
    record(k2, '周五前把报告交给陈经理。', NOW);
    k2.commitments.compile({ projectId: PROJECT, now: NOW });
    record(k2, '报告已经交了一部分了。', NOW + 60_000);
    k2.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(k2.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 })[0]!.status).toBe('pending');
    k2.close();
    const k3 = kernel();
    record(k3, '明天把发票寄给会计。', NOW);
    k3.commitments.compile({ projectId: PROJECT, now: NOW });
    record(k3, '我不是已经把发票寄给会计了吗？', NOW + 60_000);
    k3.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(k3.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 })[0]!.status).toBe('pending');
    k3.close();
  });

  test('special characters stay verbatim and a URL question mark is not a question', () => {
    const k = kernel();
    const content = '明天下午三点交报告🎉 #项目A @王芳 「终稿」 https://example.com/a?b=1&c=2';
    record(k, content, NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW })[0]!.content).toBe(content);
    expect(k.commitments.list({ projectId: PROJECT, now: NOW })[0]!.dueAt).toBe(Date.UTC(2026, 11, 13, 6));
    expect(recognizeCommitments({ text: '明天把https://example.com/a?b=1发给客户吗', role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' })).toEqual([]);
    k.close();
  });

  test('ASR homophone typos normalize into a real commitment', () => {
    const k = kernel();
    record(k, '我下个里拜三下午三电去银行跟新资料，别忘了。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    expect(entry.content).toContain('下周三下午三点去银行更新资料');
    expect(entry.dueAt).toBe(Date.UTC(2026, 11, 16, 6));
    k.close();
  });

  test('a long-silence due promise surfaces once and stays silent', () => {
    const k = kernel();
    record(k, '两小时后提醒我吃药。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const late = NOW + 48 * 3_600_000;
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: late })).toHaveLength(1);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: late + 60_000 })).toEqual([]);
    k.close();
  });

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

  test('a targeted cancellation closes only the named minute reminder', () => {
    const k = kernel();
    record(k, '五分钟后提醒我关火', NOW);
    record(k, '十分钟后提醒我喝水', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const evidence = record(k, '不用提醒关火了，谢谢', NOW + 60_000);
    expect(k.commitments.cancelMinuteFromText({ projectId: PROJECT, text: '不用提醒关火了，谢谢', evidenceEventId: evidence.eventId, now: NOW + 60_000 }).status).toBe('cancelled');
    const entries = k.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 });
    expect(entries.find((entry) => entry.content.includes('关火'))!.status).toBe('cancelled');
    expect(entries.find((entry) => entry.content.includes('喝水'))!.status).not.toBe('cancelled');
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

  test('common-noun subjects and pronouns do not become owner promises', () => {
    const k = kernel();
    record(k, '明天房费交了', NOW);
    record(k, '明天报告送过来', NOW);
    record(k, '明天王芳送文件', NOW);
    record(k, '明天我和王芳上午十点开会', NOW);
    record(k, '她明天下午三点来取文件', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entries = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 20 });
    expect(entries).toHaveLength(3);
    expect(entries.map((entry) => entry.content).sort()).toEqual(['她明天下午三点来取文件', '明天我和王芳上午十点开会', '明天王芳送文件']);
    expect(entries.filter((entry) => entry.owner === 'third-party')).toHaveLength(2);
    expect(entries.filter((entry) => entry.owner === 'user')).toHaveLength(1);
    k.close();
  });

  test('batch cancellation closes two rows and refuses to guess at three', () => {
    const k = kernel();
    record(k, '明天交报告', NOW);
    record(k, '明天开会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const cancel = record(k, '刚才那两件都不用做了', NOW + 60_000);
    expect(k.commitments.cancelBatchFromText({ projectId: PROJECT, text: '刚才那两件都不用做了', evidenceEventId: cancel.eventId, now: NOW + 60_000 }).status).toBe('cancelled');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 }).every((entry) => entry.status === 'cancelled')).toBe(true);
    const k2 = kernel();
    record(k2, '明天交报告', NOW);
    record(k2, '明天开会', NOW);
    record(k2, '明天交房租', NOW);
    k2.commitments.compile({ projectId: PROJECT, now: NOW });
    const evidence = record(k2, '这两件都做完了', NOW + 60_000);
    expect(k2.commitments.completeBatchFromText({ projectId: PROJECT, text: '这两件都做完了', evidenceEventId: evidence.eventId, now: NOW + 60_000 }).status).toBe('ambiguous');
    expect(k2.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 }).every((entry) => entry.status !== 'completed')).toBe(true);
    k2.close(); k.close();
  });

  test('a yearly leap-day promise clamps and returns to February 29', () => {
    const k = kernel();
    const jan15 = Date.UTC(2026, 0, 15, 1);
    record(k, '每年2月29号交保险', jan15);
    k.commitments.compile({ projectId: PROJECT, now: jan15 });
    expect(k.commitments.list({ projectId: PROJECT, now: jan15 })[0]!.dueAt).toBe(Date.UTC(2026, 1, 28, 9));
    const feb28 = Date.UTC(2026, 1, 28, 10);
    record(k, '保险交了', feb28);
    k.commitments.compile({ projectId: PROJECT, now: feb28 });
    expect(k.commitments.list({ projectId: PROJECT, now: feb28 })[0]!.dueAt).toBe(Date.UTC(2027, 1, 28, 9));
    const feb27 = Date.UTC(2027, 1, 28, 10);
    record(k, '保险又交了', feb27);
    k.commitments.compile({ projectId: PROJECT, now: feb27 });
    expect(k.commitments.list({ projectId: PROJECT, now: feb27 })[0]!.dueAt).toBe(Date.UTC(2028, 1, 29, 9));
    k.close();
  });

  test('yearly Chinese date parses and skip/cancel keep the series semantics', () => {
    const k = kernel();
    const jan15 = Date.UTC(2026, 0, 15, 1);
    record(k, '每年三月十五号交保险', jan15);
    k.commitments.compile({ projectId: PROJECT, now: jan15 });
    expect(k.commitments.list({ projectId: PROJECT, now: jan15 })[0]!.dueAt).toBe(Date.UTC(2026, 2, 15, 9));
    const skip = record(k, '今年的保险取消，明年照常', jan15 + 60_000);
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '今年的保险取消，明年照常', evidenceEventId: skip.eventId, now: jan15 + 60_000 }).status).toBe('skipped');
    expect(k.commitments.list({ projectId: PROJECT, now: jan15 + 60_000 })[0]!.dueAt).toBe(Date.UTC(2027, 2, 15, 9));
    const cancel = record(k, '保险以后都不交了', jan15 + 120_000);
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '保险以后都不交了', evidenceEventId: cancel.eventId, now: jan15 + 120_000 }).status).toBe('cancelled');
    expect(k.commitments.list({ projectId: PROJECT, now: jan15 + 120_000 })[0]!.status).toBe('cancelled');
    k.close();
  });

  test('a lead-time reminder is separate from the meeting instant', () => {
    const k = kernel();
    record(k, '明天下午三点开会，提前半小时提醒我', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entries = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 });
    expect(entries.map((entry) => entry.content).sort()).toEqual(['提前半小时提醒我', '明天下午三点开会']);
    const meeting = entries.find((entry) => entry.content.includes('开会'))!;
    const reminder = entries.find((entry) => entry.content.includes('提前'))!;
    expect(meeting.dueAt).toBe(Date.UTC(2026, 11, 13, 6));
    expect(reminder.dueAt).toBe(Date.UTC(2026, 11, 13, 5, 30));
    k.close();
  });

  test('a lead reminder links across a silent clause', () => {
    const k = kernel();
    record(k, '嗯，明天下午三点开会，提前半小时提醒我', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const meeting = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 }).find((entry) => entry.content.includes('开会'))!;
    k.commitments.reschedule({ projectId: PROJECT, commitmentId: meeting.commitmentId, dueAt: Date.UTC(2026, 11, 13, 7), now: NOW });
    const reminder = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 }).find((entry) => entry.content.includes('提前'))!;
    expect(reminder.dueAt).toBe(Date.UTC(2026, 11, 13, 6, 30));
    k.close();
  });

  test('ASR normalization does not rewrite 跟新同事', () => {
    const k = kernel();
    record(k, '我明天跟新同事开会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW })[0]!.content).toContain('跟新同事');
    k.close();
  });

  test('rescheduling the meeting moves its lead-time reminder', () => {
    const k = kernel();
    record(k, '明天下午三点开会，提前半小时提醒我', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const meeting = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 }).find((entry) => entry.content.includes('开会'))!;
    k.commitments.reschedule({ projectId: PROJECT, commitmentId: meeting.commitmentId, dueAt: Date.UTC(2026, 11, 13, 7), now: NOW });
    const entries = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 });
    expect(entries.find((entry) => entry.content.includes('开会'))!.dueAt).toBe(Date.UTC(2026, 11, 13, 7));
    expect(entries.find((entry) => entry.content.includes('提前'))!.dueAt).toBe(Date.UTC(2026, 11, 13, 6, 30));
    k.close();
  });

  test('a lead-time reminder inherits the previous clause day', () => {
    const k = kernel();
    record(k, '明天上午十点交报告，下午三点开会，提前半小时提醒我', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entries = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 });
    const reminder = entries.find((entry) => entry.content.includes('提前'))!;
    expect(reminder.dueAt).toBe(Date.UTC(2026, 11, 13, 5, 30));
    k.close();
  });

  test('batch cancellation ignores a conditional future', () => {
    const k = kernel();
    record(k, '明天交报告', NOW);
    record(k, '明天开会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const evidence = record(k, '如果明天这两件都做不完，就都取消', NOW + 60_000);
    expect(k.commitments.cancelBatchFromText({ projectId: PROJECT, text: '如果明天这两件都做不完，就都取消', evidenceEventId: evidence.eventId, now: NOW + 60_000 }).status).toBe('none');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 }).every((entry) => entry.status !== 'cancelled')).toBe(true);
    k.close();
  });

  test('batch completion ignores questions and future statements', () => {
    const k = kernel();
    record(k, '明天交报告', NOW);
    record(k, '明天开会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const question = record(k, '这两件都做完了吗？', NOW + 60_000);
    expect(k.commitments.completeBatchFromText({ projectId: PROJECT, text: '这两件都做完了吗？', evidenceEventId: question.eventId, now: NOW + 60_000 }).status).toBe('none');
    const future = record(k, '明天我把两件都交了', NOW + 120_000);
    expect(k.commitments.completeBatchFromText({ projectId: PROJECT, text: '明天我把两件都交了', evidenceEventId: future.eventId, now: NOW + 120_000 }).status).toBe('none');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 120_000, limit: 10 }).every((entry) => entry.status !== 'completed')).toBe(true);
    k.close();
  });

  test('batch completion, batch cancellation and mixed verbs hit their own rows', () => {
    const k = kernel();
    record(k, '明天交报告', NOW);
    record(k, '明天开会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const done = record(k, '这两件都做完了', NOW + 60_000);
    expect(k.commitments.completeBatchFromText({ projectId: PROJECT, text: '这两件都做完了', evidenceEventId: done.eventId, now: NOW + 60_000 }).status).toBe('completed');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 }).every((entry) => entry.status === 'completed')).toBe(true);
    const k2 = kernel();
    record(k2, '明天交报告', NOW);
    record(k2, '明天开会', NOW);
    k2.commitments.compile({ projectId: PROJECT, now: NOW });
    const mixed = record(k2, '报告交了，会议取消了', NOW + 60_000);
    k2.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    const rows = k2.commitments.list({ projectId: PROJECT, now: NOW + 60_000, limit: 10 });
    expect(rows.find((entry) => entry.content.includes('报告'))!.status).toBe('completed');
    expect(rows.find((entry) => entry.content.includes('开会'))!.status).toBe('cancelled');
    k2.close();
    k.close();
  });

  test('a monthly eight-am due keeps its local date across months', () => {
    const k = kernel();
    const jan15 = Date.UTC(2026, 0, 15, 1);
    record(k, '每月1号上午八点交房租', jan15);
    k.commitments.compile({ projectId: PROJECT, now: jan15 });
    expect(k.commitments.list({ projectId: PROJECT, now: jan15 })[0]!.dueAt).toBe(Date.UTC(2026, 0, 31, 23));
    const feb1 = Date.UTC(2026, 1, 1, 1);
    record(k, '房租交了', feb1);
    k.commitments.compile({ projectId: PROJECT, now: feb1 });
    expect(k.commitments.list({ projectId: PROJECT, now: feb1 })[0]!.dueAt).toBe(Date.UTC(2026, 1, 28, 23));
    k.close();
  });

  test('a three-character Chinese month day parses as the anchor', () => {
    const k = kernel();
    const jan15 = Date.UTC(2026, 0, 15, 1);
    record(k, '每月三十一号上午九点交房租', jan15);
    k.commitments.compile({ projectId: PROJECT, now: jan15 });
    const entry = k.commitments.list({ projectId: PROJECT, now: jan15 })[0]!;
    expect(entry.dueAt).toBe(Date.UTC(2026, 0, 31, 0));
    k.close();
  });

  test('monthly month-end clamps February and then returns to the 31st', () => {
    const k = kernel();
    const jan31 = Date.UTC(2026, 0, 31, 1);
    record(k, '每月31号上午九点交房租', jan31);
    k.commitments.compile({ projectId: PROJECT, now: jan31 });
    expect(k.commitments.list({ projectId: PROJECT, now: jan31 })[0]!.dueAt).toBe(Date.UTC(2026, 1, 28, 0));
    const feb28 = Date.UTC(2026, 1, 28, 1);
    record(k, '房租交了', feb28);
    k.commitments.compile({ projectId: PROJECT, now: feb28 });
    expect(k.commitments.list({ projectId: PROJECT, now: feb28 })[0]!.dueAt).toBe(Date.UTC(2026, 2, 31, 0));
    k.commitments.compile({ projectId: PROJECT, now: feb28 });
    expect(k.commitments.list({ projectId: PROJECT, now: feb28 })[0]!.dueAt).toBe(Date.UTC(2026, 2, 31, 0));
    k.close();
  });

  test('monthly skip and series cancel work like weekly', () => {
    const k = kernel();
    record(k, '每月1号上午九点交房租', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW })[0]!.dueAt).toBe(Date.UTC(2027, 0, 1, 0));
    const skip = record(k, '下个月的房租取消，后面的照常', NOW + 60_000);
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '下个月的房租取消，后面的照常', evidenceEventId: skip.eventId, now: NOW + 60_000 }).status).toBe('skipped');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.dueAt).toBe(Date.UTC(2027, 1, 1, 0));
    const cancel = record(k, '房租以后都不交了', NOW + 120_000);
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '房租以后都不交了', evidenceEventId: cancel.eventId, now: NOW + 120_000 }).status).toBe('cancelled');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 120_000 })[0]!.status).toBe('cancelled');
    k.close();
  });

  test('半个小时后 is a thirty-minute reminder', () => {
    const k = kernel();
    record(k, '半个小时后提醒我关火', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW })[0]!.dueAt).toBe(NOW + 30 * 60_000);
    k.close();
  });

  test('relative hours and half cross midnight and surface once', () => {
    const k = kernel();
    const late = Date.UTC(2026, 11, 12, 14, 30);
    record(k, '两小时后提醒我吃药', late);
    record(k, '一个半小时后提醒我关火', late);
    k.commitments.compile({ projectId: PROJECT, now: late });
    const entries = k.commitments.list({ projectId: PROJECT, now: late, limit: 10 });
    expect(entries.map((entry) => entry.dueAt).sort()).toEqual([Date.UTC(2026, 11, 12, 16), Date.UTC(2026, 11, 12, 16, 30)]);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: Date.UTC(2026, 11, 12, 15) })).toEqual([]);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: Date.UTC(2026, 11, 12, 16), limit: 10 })).toHaveLength(1);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: Date.UTC(2026, 11, 12, 16, 30), limit: 10 })).toHaveLength(1);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: Date.UTC(2026, 11, 12, 16, 30), limit: 10 })).toEqual([]);
    k.close();
  });

  test('skipping one week keeps the weekly series and cancelling the series closes it', () => {
    const k = kernel();
    record(k, '每周一上午九点开周会', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const skipEvidence = record(k, '下周的周会取消，后面的照常', NOW + 60_000);
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '下周的周会取消，后面的照常', evidenceEventId: skipEvidence.eventId, now: NOW + 60_000 }).status).toBe('skipped');
    k.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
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

  test('a combined content and time correction is not half-applied', () => {
    const k = kernel();
    record(k, '明天去医元复查', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const evidence = record(k, '把医元改成医院，时间改成下午三点', NOW + 60_000);
    const result = k.commitments.correctContentFromText({ projectId: PROJECT, text: '把医元改成医院，时间改成下午三点', evidenceEventId: evidence.eventId, now: NOW + 60_000 });
    expect(result.status).toBe('none');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.content).toBe('明天去医元复查');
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

  test('third-person and hypothetical completion reports do not close an owner promise', () => {
    for (const text of ['如果你交了报告，就告诉我。', '王芳说她交了报告。', '她说报告已经交了。']) {
      const k = kernel();
      record(k, '明天下午三点交报告。', NOW);
      k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: NOW + 1_000, sourceId: 'test' });
      k.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
      expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2_000 })[0]!.status).not.toBe('completed');
      k.close();
    }
    const k = kernel();
    record(k, '明天下午三点交报告。', NOW);
    record(k, '我交了报告。', NOW + 1_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2_000 })[0]!.status).toBe('completed');
    k.close();
  });

  test('owner first-person reports and unlisted reporters resolve correctly', () => {
    const close = (text: string) => {
      const k = kernel();
      record(k, '明天下午三点交报告。', NOW);
      record(k, text, NOW + 1_000);
      k.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
      const status = k.commitments.list({ projectId: PROJECT, now: NOW + 2_000 })[0]!.status;
      k.close();
      return status;
    };
    expect(close('我跟王芳说报告已经交了。')).toBe('completed');
    expect(close('主要是我负责的报告已经交了。')).toBe('completed');
    expect(close('刚才我跟王芳说报告已经交了。')).toBe('completed');
    expect(close('我听说王芳说她交了报告。')).toBe('pending');
    expect(close('张伟说报告已经交了。')).toBe('pending');
  });

  test('a third-party promise closes from the promiser report', () => {
    const k = kernel();
    record(k, '明天王芳交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '王芳说她交了报告。', occurredAt: NOW + 1_000, sourceId: 'test' });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2_000 }).find((row) => row.commitmentId === entry.commitmentId)!.status).toBe('completed');
    k.close();
  });

  test('a reported third-party reschedule moves the open promise without duplicating it', () => {
    const k = kernel();
    record(k, '林岚答应下周三前把样机清单发给我。', NOW);
    record(k, '我下周三前也要把样机清单发给客户。', NOW + 1000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    const initial = k.commitments.list({ projectId: PROJECT, now: NOW + 2000 });
    expect(initial).toHaveLength(2);
    const oldThird = initial.find((row) => row.owner === 'third-party')!;
    record(k, '林岚说改到下周五前把样机清单发给我。', NOW + 3000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 4000 });
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 4000 });
    expect(rows).toHaveLength(2);
    const third = rows.find((row) => row.owner === 'third-party')!;
    expect(third.commitmentId).toBe(oldThird.commitmentId);
    expect(third.dueAt).toBeGreaterThan(oldThird.dueAt!);
    expect(third.content).toContain('下周五');
    expect(rows.find((row) => row.owner === 'user')!.dueAt).toBe(initial.find((row) => row.owner === 'user')!.dueAt!);
    expect(k.commitments.audit({ projectId: PROJECT, commitmentId: oldThird.commitmentId }).some((row) => row.eventType === 'COMMITMENT_RESCHEDULED')).toBe(true);
    k.close();
  });

  test('delegated completion closes the owner promise while failed results keep it open', () => {
    const delegated = kernel();
    record(delegated, '我周四前把报销单交给财务。', NOW);
    delegated.commitments.compile({ projectId: PROJECT, now: NOW });
    record(delegated, '同事小周替我把报销单交给财务了。', NOW + 1000);
    delegated.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    expect(delegated.commitments.list({ projectId: PROJECT, now: NOW + 2000 })[0]!.status).toBe('completed');
    delegated.close();
    const failed = kernel();
    record(failed, '我周五前把申请表提交上去。', NOW);
    failed.commitments.compile({ projectId: PROJECT, now: NOW });
    record(failed, '申请表我提交了，但被退回了，没通过。', NOW + 1000);
    failed.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    expect(failed.commitments.list({ projectId: PROJECT, now: NOW + 2000 })[0]!.status).toBe('pending');
    failed.close();
    for (const phrase of ['申请表我提交了，被退回了。', '申请表我提交了，没通过。']) {
      const noConnector = kernel();
      record(noConnector, '我周五前把申请表提交上去。', NOW);
      noConnector.commitments.compile({ projectId: PROJECT, now: NOW });
      record(noConnector, phrase, NOW + 1000);
      noConnector.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
      expect(noConnector.commitments.list({ projectId: PROJECT, now: NOW + 2000 })[0]!.status).toBe('pending');
      noConnector.close();
    }
    const mixed = kernel();
    record(mixed, '我周五前把申请表提交上去。', NOW);
    record(mixed, '我周三前把会议纪要发给大家。', NOW + 100);
    mixed.commitments.compile({ projectId: PROJECT, now: NOW + 200 });
    record(mixed, '申请表被退回了，会议纪要已经发给大家了。', NOW + 1000);
    mixed.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    const mixedRows = mixed.commitments.list({ projectId: PROJECT, now: NOW + 2000 });
    expect(mixedRows.find((row) => row.content.includes('申请表'))!.status).toBe('pending');
    expect(mixedRows.find((row) => row.content.includes('会议纪要'))!.status).toBe('completed');
    mixed.close();
  });

  test('natural third-party reschedule phrasing updates the existing content', () => {
    const k = kernel();
    record(k, '林岚答应下周三前把样机清单发给我。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    const ev = record(k, '林岚说改到下周五了。', NOW + 1000);
    const moved = k.commitments.rescheduleFromText({ projectId: PROJECT, text: '林岚说改到下周五了。', evidenceEventId: ev.eventId, commitmentId: entry.commitmentId, now: NOW + 1000 });
    expect(moved?.content).toContain('下周五');
    expect(moved?.content).not.toContain('下周三');
    expect(moved?.dueAt).toBeGreaterThan(entry.dueAt!);
    k.close();
  });

  test('a recurring weekday correction moves the series without moving a content-only fix', () => {
    const k = kernel();
    const opened = record(k, '每周一交周报。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    const corrected = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '以后改到周四交周报。', occurredAt: NOW + 1, sourceId: 'test' });
    k.commitments.correctContent({ projectId: PROJECT, commitmentId: entry.commitmentId, content: '以后每周四交周报', evidenceEventId: corrected.eventId, now: NOW + 1 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2 })[0]!.dueAt).toBe(Date.UTC(2026, 11, 17, 9));
    const plain = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '周报改成月报。', occurredAt: NOW + 3, sourceId: 'test' });
    k.commitments.correctContent({ projectId: PROJECT, commitmentId: entry.commitmentId, content: '每周四交月报', evidenceEventId: plain.eventId, now: NOW + 3 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 4 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 4 })[0]!.dueAt).toBe(Date.UTC(2026, 11, 17, 9));
    const mixed = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '明天先发一版，以后每周四交周报。', occurredAt: NOW + 5, sourceId: 'test' });
    k.commitments.correctContent({ projectId: PROJECT, commitmentId: entry.commitmentId, content: '明天先发一版，以后每周四交周报', evidenceEventId: mixed.eventId, now: NOW + 5 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 6 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 6 }).find((row) => row.commitmentId === entry.commitmentId)!.dueAt).toBe(Date.UTC(2026, 11, 17, 9));
    const done = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '做完了。', occurredAt: NOW + 7, sourceId: 'test' });
    k.commitments.complete({ projectId: PROJECT, commitmentId: entry.commitmentId, evidenceEventId: done.eventId, now: NOW + 7 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 8 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 8 }).find((row) => row.commitmentId === entry.commitmentId)!.dueAt).toBe(Date.UTC(2026, 11, 24, 9));
    expect(k.commitments.audit({ projectId: PROJECT, commitmentId: entry.commitmentId }).some((row) => row.eventType === 'COMMITMENT_OPENED' && String(row.payload.content).includes('每周一交周报'))).toBe(true);
    k.close();
  });

  test('a mixed one-off and recurring correction chooses the recurring clause', () => {
    const k = kernel();
    record(k, '每周一交周报。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    const mixed = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '明天先发一版，以后每周四交周报。', occurredAt: NOW + 1, sourceId: 'test' });
    k.commitments.correctContent({ projectId: PROJECT, commitmentId: entry.commitmentId, content: '明天先发一版，以后每周四交周报', evidenceEventId: mixed.eventId, now: NOW + 1 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2 }).find((row) => row.commitmentId === entry.commitmentId)!.dueAt).toBe(Date.UTC(2026, 11, 17, 9));
    k.close();
  });

  test('year-end terms are captured without inventing exact dates', () => {
    const at = (text: string) => recognizeCommitments({ text, role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' })[0];
    for (const text of ['年内把报告交掉', '来年早々に連絡する', '年明けに会おう', '仕事納めは12月28日', '元旦后第一个工作日交年度报告', '春节前把方案弄完']) { const due = at(text); expect(due).toBeDefined(); expect(due!.dueAt).toBeUndefined(); expect(due!.dueCondition).toBeTruthy(); }
    expect(at('来年の大晦日に食事')?.dueAt).toBe(Date.UTC(2027, 11, 31, 9));
    expect(at('我三年内把贷款还清')).toBeUndefined();
    expect(at('大晦日に紅白を見た')).toBeUndefined();
    expect(at('大晦日に家族と食事')?.dueAt).toBe(Date.UTC(2026, 11, 31, 9));
    expect(at('元旦に初詣')?.dueAt).toBe(Date.UTC(2027, 0, 1, 9));
  });

  test('a conditional promise with a collection action is recorded', () => {
    const k = kernel();
    record(k, '周末下雨的话我就把门口展板收进来。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    expect(entry.dueCondition).toContain('下雨');
    expect(entry.dueAt).toBeUndefined();
    record(k, '今天没下雨。', NOW + 500);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 500 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 500 })[0]!.dueAt).toBeUndefined();
    record(k, '明天要下雨了。', NOW + 700);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 700 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 700 })[0]!.dueAt).toBeUndefined();
    record(k, '今天下雨了。', NOW + 1_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 1_000 })[0]!.dueAt).toBe(NOW + 1_000);
    k.close();
    const posting = kernel();
    record(posting, '周五下雨的话我就把书店门口海报贴出来。', NOW);
    posting.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(posting.commitments.list({ projectId: PROJECT, now: NOW })[0]!.dueCondition).toContain('下雨');
    posting.close();
  });

  test('explicit evening and morning clauses keep their own day', () => {
    const k = kernel();
    record(k, '我明天要交报告，另外今晚把发票寄给财务。', NOW);
    record(k, '我明天要交报告，另外明早把发票寄给财务。', NOW + 1_000);
    record(k, '明晚把发票寄给财务。', NOW + 2_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2_100 });
    const entries = k.commitments.list({ projectId: PROJECT, now: NOW + 2_100, limit: 20 });
    const tonight = entries.find((item) => item.content === '今晚把发票寄给财务');
    const morning = entries.find((item) => item.content === '明早把发票寄给财务');
    const evening = entries.filter((item) => item.content === '明晚把发票寄给财务');
    expect(tonight?.dueAt).toBe(Date.UTC(2026, 11, 12, 13));
    expect(morning?.dueAt).toBe(Date.UTC(2026, 11, 12, 23));
    expect(evening).toHaveLength(1);
    expect(evening[0]?.dueAt).toBe(Date.UTC(2026, 11, 13, 11));
    k.close();
  });

  test('double conditions require both, and a same-sentence ordinary promise is separate', () => {
    const k = kernel();
    record(k, '明天下雨而且我加班的话，我就把伞寄给你。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    expect(entry.dueCondition).toContain('而且');
    expect(entry.dueAt).toBeUndefined();
    record(k, '今天下雨了。', NOW + 1_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1_100 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 1_100 })[0]!.dueAt).toBeUndefined();
    record(k, '我也加班了。', NOW + 2_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2_100 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2_100 })[0]!.dueAt).toBeDefined();
    record(k, '今天下雨了，我也加班了。', NOW + 3_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 3_100 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 3_100 })[0]!.dueAt).toBeDefined();
    k.close();
    const denied = kernel();
    record(denied, '老板批准的话我就整理报告。', NOW);
    denied.commitments.compile({ projectId: PROJECT, now: NOW });
    record(denied, '老板还没批准。', NOW + 1_000);
    denied.commitments.compile({ projectId: PROJECT, now: NOW + 1_000 });
    expect(denied.commitments.list({ projectId: PROJECT, now: NOW + 1_000 })[0]!.dueAt).toBeUndefined();
    record(denied, '老板批准了。', NOW + 2_000);
    denied.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    expect(denied.commitments.list({ projectId: PROJECT, now: NOW + 2_000 })[0]!.dueAt).toBe(NOW + 2_000);
    denied.close();
    const same = kernel();
    record(same, '周末下雨的话我把门口展板收进来，另外周五前把发票寄给财务。', NOW);
    same.commitments.compile({ projectId: PROJECT, now: NOW });
    const entries = same.commitments.list({ projectId: PROJECT, now: NOW });
    expect(entries).toHaveLength(2);
    expect(entries.some((item) => item.dueCondition?.includes('下雨'))).toBe(true);
    expect(entries.some((item) => item.dueAt !== undefined)).toBe(true);
    same.close();
    const retract = kernel();
    record(retract, '下雨而且我加班的话，我就把伞寄给你。', NOW);
    record(retract, '下雨了。', NOW + 1_000);
    record(retract, '其实就是没下雨。', NOW + 2_000);
    record(retract, '我也加班了。', NOW + 3_000);
    retract.commitments.compile({ projectId: PROJECT, now: NOW + 3_100 });
    expect(retract.commitments.list({ projectId: PROJECT, now: NOW + 3_100 })[0]!.dueAt).toBeUndefined();
    record(retract, '下雨了，我也加班了。', NOW + 4_000);
    retract.commitments.compile({ projectId: PROJECT, now: NOW + 4_100 });
    expect(retract.commitments.list({ projectId: PROJECT, now: NOW + 4_100 })[0]!.dueAt).toBeDefined();
    record(retract, '其实没下雨。', NOW + 5_000);
    retract.commitments.compile({ projectId: PROJECT, now: NOW + 5_100 });
    expect(retract.commitments.list({ projectId: PROJECT, now: NOW + 5_100 })[0]!.dueAt).toBeUndefined();
    retract.close();
    expect(recognizeCommitments({ text: '我明天会把你准备的材料整理好。', role: 'assistant', occurredAt: NOW, timeZone: 'Asia/Tokyo' })).toHaveLength(1);
  });

  test('conditional promises resolve when the condition arrives and cancel cleanly', () => {
    const k = kernel();
    record(k, '收到货款后我马上发货。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const opened = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    expect(opened.dueAt).toBeUndefined();
    expect(opened.dueCondition).toContain('收到货款');
    record(k, '货款还没到。', NOW + 30_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 30_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 30_000 })[0]!.dueAt).toBeUndefined();
    record(k, '货款我催了。', NOW + 40_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 40_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 40_000 })[0]!.dueAt).toBeUndefined();
    record(k, '我收到快递了。', NOW + 45_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 45_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 45_000 })[0]!.dueAt).toBeUndefined();
    record(k, '货款到了。', NOW + 60_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    const resolved = k.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!;
    expect(resolved.dueAt).toBe(NOW + 60_000);
    expect(resolved.dueCondition).toBeUndefined();
    expect(resolved.status).not.toBe('cancelled');
    k.commitments.compile({ projectId: PROJECT, now: NOW + 120_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 120_000 })).toHaveLength(1);
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 120_000 })[0]!.dueAt).toBe(NOW + 60_000);
    k.close();
    const cancelled = kernel();
    record(cancelled, '审批通过后，我安排付款。', NOW);
    cancelled.commitments.compile({ projectId: PROJECT, now: NOW });
    record(cancelled, '审批黄了，不用付款了。', NOW + 60_000);
    cancelled.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(cancelled.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.status).toBe('cancelled');
    cancelled.close();
    const pending = kernel();
    record(pending, '审批通过后，我安排付款。', NOW);
    pending.commitments.compile({ projectId: PROJECT, now: NOW });
    record(pending, '审批还没通过。', NOW + 60_000);
    pending.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    const still = pending.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!;
    expect(still.status).toBe('pending');
    expect(still.dueAt).toBeUndefined();
    expect(still.dueCondition).toContain('审批');
    pending.close();
    const unrelated = kernel();
    record(unrelated, '审批通过后，我安排付款。', NOW);
    unrelated.commitments.compile({ projectId: PROJECT, now: NOW });
    record(unrelated, '项目通过了。', NOW + 60_000);
    unrelated.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(unrelated.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.dueAt).toBeUndefined();
    unrelated.close();
    const negated = kernel();
    record(negated, '没收到货款的话，我不发货。', NOW);
    negated.commitments.compile({ projectId: PROJECT, now: NOW });
    record(negated, '货款到了。', NOW + 60_000);
    negated.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(negated.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.dueAt).toBeUndefined();
    negated.close();
  });

  test('negated conditions, multiple matches, and guarded evidence stay honest', () => {
    const neg = kernel();
    record(neg, '没下雨的话，我马上发货。', NOW);
    neg.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(neg.commitments.list({ projectId: PROJECT, now: NOW })[0]!.dueCondition).toContain('没下雨');
    record(neg, '下雨了。', NOW + 30_000);
    neg.commitments.compile({ projectId: PROJECT, now: NOW + 30_000 });
    expect(neg.commitments.list({ projectId: PROJECT, now: NOW + 30_000 })[0]!.dueAt).toBeUndefined();
    record(neg, '没下雨了。', NOW + 60_000);
    neg.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(neg.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.dueAt).toBe(NOW + 60_000);
    neg.close();
    const multi = kernel();
    record(multi, '收到货款后我马上发货。', NOW);
    record(multi, '收到货款后我马上写收据。', NOW + 1000);
    multi.commitments.compile({ projectId: PROJECT, now: NOW + 1000 });
    expect(multi.commitments.list({ projectId: PROJECT, now: NOW + 1000 }).filter((entry) => entry.dueCondition).length).toBe(2);
    record(multi, '货款到了。', NOW + 60_000);
    multi.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(multi.commitments.list({ projectId: PROJECT, now: NOW + 60_000 }).filter((entry) => entry.dueAt === NOW + 60_000).length).toBe(2);
    multi.close();
    const guarded = kernel();
    record(guarded, '收到货款后我马上发货。', NOW);
    guarded.commitments.compile({ projectId: PROJECT, now: NOW });
    guarded.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '货款到了。', occurredAt: NOW + 30_000, sourceId: 'test', metadata: { memoryExcluded: true } });
    guarded.commitments.compile({ projectId: PROJECT, now: NOW + 30_000 });
    expect(guarded.commitments.list({ projectId: PROJECT, now: NOW + 30_000 })[0]!.dueAt).toBeUndefined();
    record(guarded, '不是货款到了，是货款还没到。', NOW + 60_000);
    guarded.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(guarded.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.dueAt).toBeUndefined();
    guarded.close();
  });

  test('a resolved condition can be overturned and satisfied again with audited events', () => {
    const pinned = kernel();
    record(pinned, '收到货款后我马上发货。', NOW);
    pinned.commitments.compile({ projectId: PROJECT, now: NOW });
    const weeklyEvent = record(pinned, '每周一上午九点提醒我开周会。', NOW + 1000);
    expect(pinned.commitments.rescheduleFromText({ projectId: PROJECT, text: '每周一上午九点提醒我开周会。', evidenceEventId: weeklyEvent.eventId, now: NOW + 1000 })).toBeUndefined();
    expect(recognizeCommitments({ text: '晚上整理了明天的预订清单。', role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' })).toEqual([]);
    for (const text of ['今晚整理了明天的预订清单。', '周一整理了明天的预订清单。', '本周整理了明天的预订清单。', '晚上列了明天要补的文具清单。']) expect(recognizeCommitments({ text, role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' })).toEqual([]);
    for (const text of ['明天整理了方案发你。', '明天查了资料发你。', '明天交了报告发你。', '这周整理了方案要发你。', '今晚整理了方案要发你。', '昨天答应明天下午三点发给你。', '昨天说好明天交报告。']) expect(recognizeCommitments({ text, role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' })).toHaveLength(1);
    const fillerEvent = record(pinned, '晚上整理了明天的预订清单。', NOW + 2000);
    expect(pinned.commitments.rescheduleFromText({ projectId: PROJECT, text: '晚上整理了明天的预订清单。', evidenceEventId: fillerEvent.eventId, now: NOW + 2000 })).toBeUndefined();
    record(pinned, '货款到了。', NOW + 60_000);
    pinned.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    const pinnedEntry = pinned.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!;
    const move = record(pinned, '改到周五下午三点。', NOW + 70_000);
    pinned.commitments.reschedule({ projectId: PROJECT, commitmentId: pinnedEntry.commitmentId, dueAt: NOW + 200_000, evidenceEventId: move.eventId, now: NOW + 70_000 });
    pinned.commitments.compile({ projectId: PROJECT, now: NOW + 70_000 });
    record(pinned, '刚才误报，货款没到。', NOW + 90_000);
    pinned.commitments.compile({ projectId: PROJECT, now: NOW + 90_000 });
    const stillPinned = pinned.commitments.list({ projectId: PROJECT, now: NOW + 90_000 })[0]!;
    expect(stillPinned.dueAt).toBe(NOW + 200_000);
    expect(stillPinned.dueCondition).toBeUndefined();
    pinned.close();
    const k = kernel();
    record(k, '收到货款后我马上发货。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    record(k, '货款到了。', NOW + 60_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 60_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 60_000 })[0]!.dueAt).toBe(NOW + 60_000);
    record(k, '刚才是误报，货款没到。', NOW + 90_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 90_000 });
    const reverted = k.commitments.list({ projectId: PROJECT, now: NOW + 90_000 })[0]!;
    expect(reverted.dueAt).toBeUndefined();
    expect(reverted.dueCondition).toContain('收到货款');
    expect(reverted.status).toBe('pending');
    record(k, '货款真的到了。', NOW + 120_000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 120_000 });
    const again = k.commitments.list({ projectId: PROJECT, now: NOW + 120_000 })[0]!;
    expect(again.dueAt).toBe(NOW + 120_000);
    expect(again.dueCondition).toBeUndefined();
    const events = k.eventStore.queryEvents(1, 100, { projectId: [PROJECT], order: 'asc' }).records.map((event) => event.eventType);
    expect(events).toContain('COMMITMENT_RESCHEDULED');
    expect(events).toContain('COMMITMENT_UPDATED');
    k.close();
  });

  test('rescheduling a tentative holiday promise pins the date and clears the condition', () => {
    const k = kernel();
    record(k, '元旦后第一个工作日交年度报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    expect(entry.dueAt).toBeUndefined();
    expect(entry.dueCondition).toBeTruthy();
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '确认，就1月5号。', occurredAt: NOW + 1, sourceId: 'test' });
    k.commitments.reschedule({ projectId: PROJECT, commitmentId: entry.commitmentId, dueAt: Date.UTC(2027, 0, 5), evidenceEventId: ev.eventId, now: NOW + 1 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2 });
    const updated = k.commitments.list({ projectId: PROJECT, now: NOW + 2 })[0]!;
    expect(updated.dueAt).toBe(Date.UTC(2027, 0, 5));
    expect(updated.dueCondition).toBeUndefined();
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2 }).length).toBe(1);
    k.close();
  });

  test('assistant narration is not captured as a promise', () => {
    const k = kernel();
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '我会提醒你明天带伞。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '已帮你记下：周五交报告。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '请给我一个钟点。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '你说说卡在哪部分，或者把文件路径、要改的需求给我，我直接动手看。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '我这边只记了你今早说今天要改完，之前聊过的具体需求没有留下来。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '你指的是周五还是周六？', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '我已经把改写这条记录的命令递给你。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '你说了之后，我会把取消命令提给你确认。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '我也可以明天上午主动来问你。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '让我明天提醒你吧。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '我来帮你盯着。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '明天我主动问你。', occurredAt: NOW, sourceId: 'test' });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 1, limit: 10 })).toHaveLength(0);
    k.close();
  });

  test('an assistant offer creates nothing until the owner accepts', () => {
    const k = kernel();
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '我也可以明天上午主动来问你。', occurredAt: NOW, sourceId: 'test' });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 1, limit: 10 })).toHaveLength(0);
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '好，明天上午问我。', occurredAt: NOW + 2, sourceId: 'test' });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 3 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 3, limit: 10 }).length).toBeGreaterThan(0);
    k.close();
  });

  test('a bare owner completion closes the only open promise', () => {
    const k = kernel();
    record(k, '明天下午三点交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    record(k, '我已经交了。', NOW + 2);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 3 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 3 })[0]!.status).toBe('completed');
    k.close();
  });

  test('one person dropping out without a continuation still rewrites', () => {
    const k = kernel();
    record(k, '我和王芳周五一起交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '王芳不做了。', occurredAt: NOW + 2, sourceId: 'test' });
    expect(k.commitments.correctContentFromText({ projectId: PROJECT, text: '王芳不做了。', evidenceEventId: ev.eventId, now: NOW + 2 }).status).toBe('corrected');
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 3 })[0]!.content).not.toContain('王芳');
    k.close();
  });

  test('each parent keeps its own identical lead child', () => {
    const k = kernel();
    record(k, '明天下午三点交报告，提前十分钟提醒我。', NOW);
    record(k, '明天下午三点交水电费，提前十分钟提醒我。', NOW + 1);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2 });
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 3, limit: 10 });
    expect(rows.filter((row) => row.content.includes('提前十分钟'))).toHaveLength(2);
    k.close();
  });

  test('resetDue returns the parent and child to tentative', () => {
    const k = kernel();
    record(k, '元旦后我交报告，提前十分钟提醒我。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const parent = k.commitments.list({ projectId: PROJECT, now: NOW + 2 }).find((row) => row.content.includes('交报告'))!;
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '改到1月5号下午5点。', occurredAt: NOW + 3, sourceId: 'test' });
    k.commitments.rescheduleFromText({ projectId: PROJECT, text: '1月5号下午5点', evidenceEventId: ev.eventId, now: NOW + 3 });
    k.commitments.resetDue({ projectId: PROJECT, commitmentId: parent.commitmentId, evidenceEventId: ev.eventId, now: NOW + 4 });
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 5, limit: 10 });
    expect(rows.every((row) => row.dueAt === undefined)).toBe(true);
    expect(rows.find((row) => row.commitmentId === parent.commitmentId)!.dueCondition).toBeTruthy();
    k.close();
  });

  test('resetting an already tentative promise is idempotent', () => {
    const k = kernel();
    record(k, '元旦后我交报告，提前十分钟提醒我。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const parent = k.commitments.list({ projectId: PROJECT, now: NOW + 2 }).find((row) => row.content.includes('交报告'))!;
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '退回暂定。', occurredAt: NOW + 3, sourceId: 'test' });
    k.commitments.resetDue({ projectId: PROJECT, commitmentId: parent.commitmentId, evidenceEventId: ev.eventId, now: NOW + 3 });
    k.commitments.resetDue({ projectId: PROJECT, commitmentId: parent.commitmentId, evidenceEventId: ev.eventId, now: NOW + 4 });
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 5, limit: 10 });
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.commitmentId === parent.commitmentId)!.dueCondition).toBeTruthy();
    k.close();
  });

  test('a midnight promise without a lead surfaces once', () => {
    const k = kernel();
    record(k, '元旦后我交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '1月5号晚上12点', occurredAt: NOW + 2, sourceId: 'test' });
    k.commitments.rescheduleFromText({ projectId: PROJECT, text: '1月5号晚上12点', evidenceEventId: ev.eventId, now: NOW + 2 });
    const due = Date.UTC(2027, 0, 5, 15);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: due }).length).toBe(1);
    expect(k.commitments.surfaceDue({ projectId: PROJECT, owner: 'user', now: due + 1_000 }).length).toBe(0);
    k.close();
  });

  test('a midnight parent moves its lead to the previous day', () => {
    const k = kernel();
    record(k, '元旦后我交报告，提前十分钟提醒我。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '1月5号晚上12点', occurredAt: NOW + 2, sourceId: 'test' });
    k.commitments.rescheduleFromText({ projectId: PROJECT, text: '1月5号晚上12点', evidenceEventId: ev.eventId, now: NOW + 2 });
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 3, limit: 10 });
    const parent = rows.find((row) => row.content.includes('交报告'))!;
    const child = rows.find((row) => row.content.includes('提前十分钟'))!;
    expect(parent.dueAt).toBe(Date.UTC(2027, 0, 5, 15));
    expect(child.dueAt).toBe(Date.UTC(2027, 0, 5, 14, 50));
    k.close();
  });

  test('midnight and noon clock words keep their day', () => {
    const at = (text: string) => {
      const k = kernel();
      record(k, '元旦后我交报告。', NOW);
      k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
      const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: NOW + 2, sourceId: 'test' });
      k.commitments.rescheduleFromText({ projectId: PROJECT, text, evidenceEventId: ev.eventId, now: NOW + 2 });
      const due = k.commitments.list({ projectId: PROJECT, now: NOW + 3 })[0]!.dueAt;
      k.close();
      return due;
    };
    expect(at('1月5号凌晨12点半')).toBe(Date.UTC(2027, 0, 4, 15, 30));
    expect(at('1月5号晚上12点')).toBe(Date.UTC(2027, 0, 5, 15));
    expect(at('1月5号中午12点')).toBe(Date.UTC(2027, 0, 5, 3));
    expect(at('1月5号下午12点')).toBe(Date.UTC(2027, 0, 5, 3));
  });

  test('a non-leap Feb 29 is not pinned', () => {
    const k = kernel();
    record(k, '元旦后我交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '2月29号上午9点吧。', occurredAt: NOW + 2, sourceId: 'test' });
    expect(k.commitments.rescheduleFromText({ projectId: PROJECT, text: '2月29号上午9点吧。', evidenceEventId: ev.eventId, now: NOW + 2 })).toBeUndefined();
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 3 })[0]!.dueAt).toBeUndefined();
    k.close();
  });

  test('a conditional single promise pins with a month-day and clock', () => {
    const k = kernel();
    record(k, '元旦后我交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '就1月5号下午5点吧。', occurredAt: NOW + 2, sourceId: 'test' });
    expect(k.commitments.rescheduleFromText({ projectId: PROJECT, text: '就1月5号下午5点吧。', evidenceEventId: ev.eventId, now: NOW + 2 })).toBeDefined();
    const row = k.commitments.list({ projectId: PROJECT, now: NOW + 3 })[0]!;
    expect(row.dueAt).toBe(Date.UTC(2027, 0, 5, 8));
    k.close();
  });

  test('a conditional joint promise is tentative, not a nominal date', () => {
    const at = (text: string) => recognizeCommitments({ text, role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' })[0];
    const joint = at('元旦后我和王芳、李芳一起交报告。');
    expect(joint?.dueAt).toBeUndefined();
    expect(joint?.dueCondition).toBeTruthy();
    expect(joint?.confidence).toBe('tentative');
    const single = at('元旦后我交报告。');
    expect(single?.dueAt).toBeUndefined();
    expect(single?.dueCondition).toBeTruthy();
  });

  test('a date-less joint promise is tentative, not invented', () => {
    const at = (text: string) => recognizeCommitments({ text, role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' })[0];
    const joint = at('我和王芳、李芳一起交报告。');
    expect(joint?.owner).toBe('user');
    expect(joint?.dueAt).toBeUndefined();
    expect(joint?.confidence).toBe('tentative');
    expect(at('我一个人交报告。')).toBeUndefined();
  });

  test('two named exits from a three-person joint leave the owner alone', () => {
    const k = kernel();
    record(k, '明天下午三点我和王芳、李芳一起交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    for (const text of ['王芳不做了。', '李芳也不做了。']) {
      const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: NOW + 2, sourceId: 'test' });
      expect(k.commitments.correctContentFromText({ projectId: PROJECT, text, evidenceEventId: ev.eventId, now: NOW + 2 }).status).toBe('corrected');
      k.commitments.compile({ projectId: PROJECT, now: NOW + 3 });
    }
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 4 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.content).not.toContain('王芳');
    expect(rows[0]!.content).not.toContain('李芳');
    expect(rows[0]!.status).not.toBe('cancelled');
    k.close();
  });

  test('a bare completion closes a parent and its lead child', () => {
    const k = kernel();
    record(k, '明天下午三点交报告，提前十分钟提醒我。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    record(k, '我已经交了。', NOW + 2);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 3 });
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 4, limit: 10 });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.status === 'completed')).toBe(true);
    k.close();
  });

  test('three-person joint loses one and keeps two', () => {
    const k = kernel();
    record(k, '明天下午三点我和王芳、李芳一起交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '王芳不做了。', occurredAt: NOW + 2, sourceId: 'test' });
    expect(k.commitments.correctContentFromText({ projectId: PROJECT, text: '王芳不做了。', evidenceEventId: ev.eventId, now: NOW + 2 }).status).toBe('corrected');
    const content = k.commitments.list({ projectId: PROJECT, now: NOW + 3 })[0]!.content;
    expect(content).not.toContain('王芳');
    expect(content).toContain('李芳');
    k.close();
  });

  test('a partner added back can leave again', () => {
    const k = kernel();
    record(k, '明天下午三点我一个人交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    for (const text of ['王芳也一起交。', '王芳不做了。']) {
      const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: NOW + 2, sourceId: 'test' });
      expect(k.commitments.correctContentFromText({ projectId: PROJECT, text, evidenceEventId: ev.eventId, now: NOW + 2 }).status).toBe('corrected');
    }
    const content = k.commitments.list({ projectId: PROJECT, now: NOW + 3 })[0]!.content;
    expect(content).not.toContain('王芳');
    expect(content).toContain('我');
    k.close();
  });

  test('a single promise adds a partner back', () => {
    const k = kernel();
    record(k, '明天下午三点我一个人交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '王芳也一起交。', occurredAt: NOW + 2, sourceId: 'test' });
    expect(k.commitments.correctContentFromText({ projectId: PROJECT, text: '王芳也一起交。', evidenceEventId: ev.eventId, now: NOW + 2 }).status).toBe('corrected');
    const content = k.commitments.list({ projectId: PROJECT, now: NOW + 3 })[0]!.content;
    expect(content).toContain('王芳');
    expect(content).toContain('一起');
    k.close();
  });

  test('one person dropping out rewrites the content to single', () => {
    const k = kernel();
    record(k, '我和王芳周五一起交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW + 2 })[0]!;
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '王芳不做了，我一个人交。', occurredAt: NOW + 3, sourceId: 'test' });
    const result = k.commitments.correctContentFromText({ projectId: PROJECT, text: '王芳不做了，我一个人交。', evidenceEventId: ev.eventId, now: NOW + 3 });
    expect(result.status).toBe('corrected');
    const after = k.commitments.list({ projectId: PROJECT, now: NOW + 4 }).find((row) => row.commitmentId === entry.commitmentId)!;
    expect(after.content).not.toContain('王芳');
    expect(after.content).not.toContain('一起');
    k.close();
  });

  test('one person dropping out does not cancel the tentative joint promise', () => {
    const k = kernel();
    record(k, '元旦后第一个工作日我和王芳一起交报告。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    record(k, '王芳不做了，我一个人交。', NOW + 2);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 3 });
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 3, limit: 10 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('pending');
    k.close();
  });

  test('a tentative parent with a lead does not pin a fake child time', () => {
    const k = kernel();
    record(k, '元旦后第一个工作日交年度报告，提前十分钟提醒我。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 2, limit: 10 });
    const parent = rows.find((row) => row.content.includes('年度报告'))!;
    const child = rows.find((row) => row.content.includes('提前十分钟'))!;
    expect(parent.dueAt).toBeUndefined();
    expect(child.dueAt).toBeUndefined();
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '确认，就1月5号下午5点。', occurredAt: NOW + 3, sourceId: 'test' });
    k.commitments.reschedule({ projectId: PROJECT, commitmentId: parent.commitmentId, dueAt: Date.UTC(2027, 0, 5, 8), evidenceEventId: ev.eventId, now: NOW + 3 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 4 });
    const after = k.commitments.list({ projectId: PROJECT, now: NOW + 5, limit: 10 });
    expect(after.find((row) => row.commitmentId === parent.commitmentId)!.dueAt).toBe(Date.UTC(2027, 0, 5, 8));
    expect(after.find((row) => row.commitmentId === child.commitmentId)!.dueAt).toBe(Date.UTC(2027, 0, 5, 7, 50));
    k.close();
  });

  test('two tentative parents keep their own lead children', () => {
    const k = kernel();
    record(k, '元旦后第一个工作日交年度报告，提前十分钟提醒我。', NOW);
    record(k, '春节前交年度报告，提前一小时提醒我。', NOW + 1);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2 });
    const rows = k.commitments.list({ projectId: PROJECT, now: NOW + 3, limit: 10 });
    const parents = rows.filter((row) => row.content.includes('年度报告'));
    const minutes = rows.find((row) => row.content.includes('提前十分钟'))!;
    const hour = rows.find((row) => row.content.includes('提前一小时'))!;
    expect(parents).toHaveLength(2);
    expect(minutes.dueAt).toBeUndefined();
    expect(hour.dueAt).toBeUndefined();
    const first = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '确认，就1月5号下午5点。', occurredAt: NOW + 4, sourceId: 'test' });
    k.commitments.reschedule({ projectId: PROJECT, commitmentId: parents.find((row) => row.content.includes('元旦后'))!.commitmentId, dueAt: Date.UTC(2027, 0, 5, 8), evidenceEventId: first.eventId, now: NOW + 4 });
    const second = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '确认，就2月10号下午5点。', occurredAt: NOW + 5, sourceId: 'test' });
    k.commitments.reschedule({ projectId: PROJECT, commitmentId: parents.find((row) => row.content.includes('春节前'))!.commitmentId, dueAt: Date.UTC(2027, 1, 10, 8), evidenceEventId: second.eventId, now: NOW + 5 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 6 });
    const after = k.commitments.list({ projectId: PROJECT, now: NOW + 7, limit: 10 });
    expect(after.find((row) => row.commitmentId === minutes.commitmentId)!.dueAt).toBe(Date.UTC(2027, 0, 5, 7, 50));
    expect(after.find((row) => row.commitmentId === hour.commitmentId)!.dueAt).toBe(Date.UTC(2027, 1, 10, 7));
    k.close();
  });

  test('a command receipt line is not captured as a new promise', () => {
    const k = kernel();
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '已更正承诺：我一个人周五交报告', occurredAt: NOW, sourceId: 'test' });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 1, limit: 10 })).toHaveLength(0);
    k.close();
  });

  test('a one-off weekly cancellation skips only the next occurrence', () => {
    const k = kernel();
    record(k, '每周三下午三点交周报。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '下周三那次取消，之后照常。', occurredAt: NOW + 1, sourceId: 'test' });
    const result = k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '下周三那次取消，之后照常。', evidenceEventId: ev.eventId, now: NOW + 1 });
    expect(result.status).toBe('skipped');
    expect(k.commitments.audit({ projectId: PROJECT, commitmentId: entry.commitmentId }).some((row) => row.eventType === 'COMMITMENT_SKIPPED')).toBe(true);
    k.close();
  });

  test('a one-off weekly move changes only that occurrence', () => {
    const k = kernel();
    record(k, '每周三下午三点交周报。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const entry = k.commitments.list({ projectId: PROJECT, now: NOW })[0]!;
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '下周三改到周四，只这一次。', occurredAt: NOW + 1, sourceId: 'test' });
    expect(k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '下周三改到周四，只这一次。', evidenceEventId: ev.eventId, now: NOW + 1 }).status).toBe('rescheduled');
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2 }).filter((row) => row.content.includes('周报')).length).toBe(1);
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2 }).find((row) => row.commitmentId === entry.commitmentId)!.dueAt).toBe(Date.UTC(2026, 11, 17, 6));
    const done = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '做完了。', occurredAt: NOW + 5, sourceId: 'test' });
    k.commitments.complete({ projectId: PROJECT, commitmentId: entry.commitmentId, evidenceEventId: done.eventId, now: NOW + 5 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 6 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 6 }).find((row) => row.commitmentId === entry.commitmentId)!.dueAt).toBe(Date.UTC(2026, 11, 23, 6));
    k.close();
  });

  test('a one-off move carries its advance reminder', () => {
    const k = kernel();
    record(k, '每周三下午三点交周报，提前十分钟提醒我。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const all = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 });
    const parent = all.find((row) => row.content.includes('周报'))!;
    const child = all.find((row) => row.content.includes('提前十分钟'))!;
    const ev = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '这周三那次挪到周五，只这一次。', occurredAt: NOW + 1, sourceId: 'test' });
    k.commitments.changeRecurrenceFromText({ projectId: PROJECT, text: '这周三那次挪到周五，只这一次。', evidenceEventId: ev.eventId, now: NOW + 1 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2, limit: 10 }).find((row) => row.commitmentId === parent.commitmentId)!.dueAt).toBe(Date.UTC(2026, 11, 18, 6));
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2, limit: 10 }).find((row) => row.commitmentId === child.commitmentId)!.dueAt).toBe(Date.UTC(2026, 11, 18, 5, 50));
    k.close();
  });

  test('parent completion moves the lead and parent cancellation closes it', () => {
    const k = kernel();
    record(k, '每周三下午三点交周报，提前十分钟提醒我。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    const all = k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 });
    const parent = all.find((row) => row.content.includes('周报'))!;
    const child = all.find((row) => row.content.includes('提前十分钟'))!;
    const done = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '做完了。', occurredAt: NOW + 1, sourceId: 'test' });
    k.commitments.complete({ projectId: PROJECT, commitmentId: parent.commitmentId, evidenceEventId: done.eventId, now: NOW + 1 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2, limit: 10 }).find((row) => row.commitmentId === child.commitmentId)!.dueAt).toBe(Date.UTC(2026, 11, 23, 5, 50));
    const cancel = k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'user', content: '取消。', occurredAt: NOW + 3, sourceId: 'test' });
    k.commitments.cancel({ projectId: PROJECT, commitmentId: parent.commitmentId, evidenceEventId: cancel.eventId, now: NOW + 3 });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 4 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 4, limit: 10 }).find((row) => row.commitmentId === child.commitmentId)!.status).toBe('cancelled');
    k.close();
  });

  test('agent-owned promises still close from the agent turn', () => {
    const k = kernel();
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '我明天下午三点把报告发你。', occurredAt: NOW, sourceId: 'test' });
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '报告已经发你了。', occurredAt: NOW + 1_000, sourceId: 'test' });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    const agent = k.commitments.list({ projectId: PROJECT, now: NOW + 2_000 }).find((entry) => entry.owner === 'agent');
    expect(agent?.status).toBe('completed');
    k.close();
  });

  test('an assistant proposal note is not owner completion evidence', () => {
    const k = kernel();
    record(k, '明天下午三点和王芳开会。', NOW);
    k.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 't', sessionId: 's', role: 'assistant', content: '我已经把改动提交给你确认：把会议改到四点。', occurredAt: NOW + 1_000, sourceId: 'test' });
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2_000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 2_000 })[0]!.status).not.toBe('completed');
    k.close();
  });

  test('satisfied conditional promises revert on short, same-clause, and negated withdrawals', () => {
    const k = kernel();
    record(k, '没下雨的话，我马上发货。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    record(k, '没下雨了。', NOW + 1000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 1000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 1000 })[0]!.dueAt).toBe(NOW + 1000);
    record(k, '刚才是误报，其实下雨了。', NOW + 2000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    const reverted = k.commitments.list({ projectId: PROJECT, now: NOW + 2000 })[0]!;
    expect(reverted.status).toBe('pending');
    expect(reverted.dueAt).toBeUndefined();
    expect(reverted.dueCondition).toContain('没下雨');
    record(k, '没下雨了。', NOW + 3000);
    k.commitments.compile({ projectId: PROJECT, now: NOW + 3000 });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW + 3000 })[0]!.dueAt).toBe(NOW + 3000);
    k.close();
    const positive = kernel();
    record(positive, '收到货款后我马上发货。', NOW);
    positive.commitments.compile({ projectId: PROJECT, now: NOW });
    record(positive, '货款到了，但其实是误报。', NOW + 1000);
    positive.commitments.compile({ projectId: PROJECT, now: NOW + 1000 });
    expect(positive.commitments.list({ projectId: PROJECT, now: NOW + 1000 })[0]!.dueAt).toBeUndefined();
    record(positive, '货款到了。', NOW + 2000);
    positive.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    expect(positive.commitments.list({ projectId: PROJECT, now: NOW + 2000 })[0]!.dueAt).toBe(NOW + 2000);
    record(positive, '其实没到。', NOW + 3000);
    positive.commitments.compile({ projectId: PROJECT, now: NOW + 3000 });
    const short = positive.commitments.list({ projectId: PROJECT, now: NOW + 3000 })[0]!;
    expect(short.status).toBe('pending');
    expect(short.dueAt).toBeUndefined();
    expect(short.dueCondition).toContain('收到货款');
    positive.close();
    const compound = kernel();
    record(compound, '没下雨而且我加班的话，我就把伞寄给你。', NOW);
    compound.commitments.compile({ projectId: PROJECT, now: NOW });
    record(compound, '没下雨了。', NOW + 1000);
    record(compound, '我也加班了。', NOW + 2000);
    compound.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    expect(compound.commitments.list({ projectId: PROJECT, now: NOW + 2000 })[0]!.dueAt).toBe(NOW + 2000);
    record(compound, '其实下雨了。', NOW + 3000);
    compound.commitments.compile({ projectId: PROJECT, now: NOW + 3000 });
    expect(compound.commitments.list({ projectId: PROJECT, now: NOW + 3000 })[0]!.dueAt).toBeUndefined();
    record(compound, '没下雨了。', NOW + 4000);
    record(compound, '我也加班了。', NOW + 5000);
    compound.commitments.compile({ projectId: PROJECT, now: NOW + 5000 });
    expect(compound.commitments.list({ projectId: PROJECT, now: NOW + 5000 })[0]!.dueAt).toBe(NOW + 5000);
    compound.close();
    const boundary = kernel();
    record(boundary, '收到货款后我马上发货。', NOW);
    boundary.commitments.compile({ projectId: PROJECT, now: NOW });
    record(boundary, '货款到了。', NOW + 1000);
    boundary.commitments.compile({ projectId: PROJECT, now: NOW + 1000 });
    expect(boundary.commitments.list({ projectId: PROJECT, now: NOW + 1000 })[0]!.status).toBe('due_soon');
    expect(boundary.commitments.list({ projectId: PROJECT, now: NOW + 1001 })[0]!.status).toBe('overdue');
    record(boundary, '刚才是误报，货款没到。', NOW + 1500);
    boundary.commitments.compile({ projectId: PROJECT, now: NOW + 1500 });
    const overdueReverted = boundary.commitments.list({ projectId: PROJECT, now: NOW + 1500 })[0]!;
    expect(overdueReverted.status).toBe('pending');
    expect(overdueReverted.dueAt).toBeUndefined();
    expect(overdueReverted.dueCondition).toContain('收到货款');
    record(boundary, '发货这件事不用做了，取消掉。', NOW + 2000);
    boundary.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    expect(boundary.commitments.list({ projectId: PROJECT, now: NOW + 2000 })[0]!.status).toBe('cancelled');
    boundary.close();
    const moved = kernel();
    record(moved, '周末下雨的话我就把门口展板搬进来。', NOW);
    moved.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(moved.commitments.list({ projectId: PROJECT, now: NOW })[0]!.dueCondition).toContain('下雨');
    record(moved, '周末下雨了。', NOW + 1000);
    moved.commitments.compile({ projectId: PROJECT, now: NOW + 1000 });
    expect(moved.commitments.list({ projectId: PROJECT, now: NOW + 1000 })[0]!.dueAt).toBe(NOW + 1000);
    record(moved, '之前说的不是五一门店，是梅溪湖门店。', NOW + 1500);
    moved.commitments.compile({ projectId: PROJECT, now: NOW + 1500 });
    expect(moved.commitments.list({ projectId: PROJECT, now: NOW + 1500 })[0]!.dueAt).toBe(NOW + 1000);
    moved.close();
  });

  test('compound conditions require every part and keep the first satisfaction time', () => {
    for (const phrase of ['收到货款而且确认地址后我马上发货。', '收到货款并且我确认地址后我马上发货。', '收到货款和确认地址后我马上发货。', '收到货款并确认地址后我马上发货。', '收到货款、确认地址后我马上发货。']) {
      const k = kernel();
      record(k, phrase, NOW);
      k.commitments.compile({ projectId: PROJECT, now: NOW });
      expect(k.commitments.list({ projectId: PROJECT, now: NOW })[0]!.dueCondition).toContain('收到货款');
      record(k, '货款到了。', NOW + 1000);
      k.commitments.compile({ projectId: PROJECT, now: NOW + 1000 });
      expect(k.commitments.list({ projectId: PROJECT, now: NOW + 1000 })[0]!.status).toBe('pending');
      record(k, '我已经确认地址了。', NOW + 2000);
      k.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
      const done = k.commitments.list({ projectId: PROJECT, now: NOW + 2000 })[0]!;
      expect(done.status).toBe('due_soon');
      expect(done.dueAt).toBe(NOW + 2000);
      k.close();
    }
    const repeated = kernel();
    record(repeated, '收到货款后我马上发货。', NOW);
    record(repeated, '货款到了。', NOW + 1000);
    record(repeated, '货款到了。', NOW + 2000);
    repeated.commitments.compile({ projectId: PROJECT, now: NOW + 2000 });
    expect(repeated.commitments.list({ projectId: PROJECT, now: NOW + 2000 })[0]!.dueAt).toBe(NOW + 1000);
    repeated.close();
  });

  test('a recipient named in the lead-in survives extraction and storage', () => {
    const n = Date.parse('2028-06-01T02:00:00Z');
    const rec = (text: string) => recognizeCommitments({ text, role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' })[0];
    expect(rec('我答应方老师，下周四前把珍本清单发过去。')?.content).toBe('下周四前把珍本清单发过去');
    expect(rec('我答应方老师，下周四前把珍本清单发过去。')?.recipient).toBe('方老师');
    expect(rec('跟唐叔说好了，下周五前把样书寄过去。')?.recipient).toBe('唐叔');
    expect(rec('王姐那边，明天把合同发过去。')?.recipient).toBe('王姐');
    expect(rec('陈老师答应我下周三前把古籍目录发给我。')?.recipient).toBe('陈老师');
    expect(rec('李阿姨那边，明天把药送过去。')?.recipient).toBe('李阿姨');
    expect(rec('张阿姨那边，后天把药送过去。')?.recipient).toBe('张阿姨');
    expect(rec('王叔叔说好了，下周五前把票送过去。')?.recipient).toBe('王叔叔');
    expect(rec('明天给妈妈打电话。')?.recipient).toBe('妈妈');
    expect(rec('下周四前把样品寄给客户。')?.recipient).toBeUndefined();
    expect(rec('下周把体检报告给医生看。')?.recipient).toBeUndefined();
    expect(rec('我周五前把家里的旧书整理好。')?.recipient).toBeUndefined();
    const k = kernel();
    record(k, '我答应方老师，下周四前把珍本清单发过去。', NOW);
    k.commitments.compile({ projectId: PROJECT, now: NOW });
    expect(k.commitments.list({ projectId: PROJECT, now: NOW, limit: 10 })[0]!.recipient).toBe('方老师');
    k.close();
  });

  test('a bare role noun is not a recipient but a surname or nickname form is', () => {
    const n = Date.parse('2028-06-01T02:00:00Z');
    const rec = (text: string) => recognizeCommitments({ text, role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' })[0];
    expect(rec('明天给老师打电话。')?.content).toContain('打电话');
    for (const role of ['老师', '房东', '司机', '家人']) expect(rec(`明天给${role}打电话。`)?.recipient).toBeUndefined();
    expect(rec('明天给方老师打电话。')?.recipient).toBe('方老师');
    expect(rec('明天给王医生打电话。')?.recipient).toBe('王医生');
    expect(rec('明天给老方打电话。')?.recipient).toBe('老方');
  });

  test('each promise in one message keeps its own recipient', () => {
    const n = Date.parse('2028-06-01T02:00:00Z');
    const rec = (text: string) => recognizeCommitments({ text, role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' }).map((signal) => [signal.content, signal.recipient]);
    expect(rec('我答应方老师，下周四前把清单发过去；又答应唐叔，下周四前把清单发过去。')).toEqual([
      ['下周四前把清单发过去', '方老师'],
      ['下周四前把清单发过去', '唐叔'],
    ]);
    expect(rec('我答应方老师明天交清单，又答应唐叔后天交样书。')).toEqual([
      ['我答应方老师明天交清单', '方老师'],
      ['又答应唐叔后天交样书', '唐叔'],
    ]);
  });

  test('persona nuances keep meetings, third parties, past changes, and exclusion questions straight', () => {
    const n = Date.parse('2027-03-01T01:00:00Z');
    const meeting = recognizeCommitments({ text: '我周三下午两点要去春熙路的茶叶市场见供货商周姐。', role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' });
    expect(meeting[0]?.owner).toBe('user');
    expect(meeting[0]?.dueAt).toBe(Date.parse('2027-03-03T06:00:00Z'));
    const thirdParty = recognizeCommitments({ text: '周姐答应周三前把样品价目表发给我。', role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' });
    expect(thirdParty[0]?.owner).toBe('third-party');
    expect(thirdParty[0]?.dueAt).toBe(Date.parse('2027-03-03T10:00:00Z'));
    const thirdPartyWithRecipient = recognizeCommitments({ text: '陈老师答应我周四前把珍本清单发给我。', role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' });
    expect(thirdPartyWithRecipient[0]?.owner).toBe('third-party');
    expect(thirdPartyWithRecipient[0]?.dueAt).toBe(Date.parse('2027-03-04T10:00:00Z'));
    expect(recognizeCommitments({ text: '我把店里的会员日改到每周三了。', role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' })).toEqual([]);
    expect(detectMemoryExclusionDirective('还有我让你别记的事是什么？')).toBeNull();
    expect(detectMemoryExclusionDirective('别记这个：密码123。')).toBe('exclude');
  });

  test('prefixed third-party subjects, if-then conditions, and noisy statements are classified by meaning', () => {
    const n = Date.parse('2028-05-13T02:36:00Z');
    const prefixed = recognizeCommitments({ text: '隔壁咖啡店的阿宁答应明天下午把手冲豆子送过来。', role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' });
    expect(prefixed[0]?.owner).toBe('third-party');
    expect(prefixed[0]?.dueAt).toBe(Date.parse('2028-05-14T10:00:00Z'));
    const conditionalText = '如果明天下午下雨，我就把门口的特价书摊收进来。';
    const conditional = recognizeCommitments({ text: conditionalText, role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' });
    expect(conditional[0]?.owner).toBe('user');
    expect(conditional[0]?.dueCondition).toBe('下雨的话');
    expect(conditional[0]?.dueAt).toBeUndefined();
    const k = kernel();
    record(k, conditionalText, n);
    k.commitments.compile({ projectId: PROJECT, now: n });
    const satisfiedAt = n + 24 * 60 * 60 * 1000;
    record(k, '今天下午果然下雨了，特价书摊我已经收进来了。', satisfiedAt);
    k.commitments.compile({ projectId: PROJECT, now: satisfiedAt });
    const due = k.commitments.list({ projectId: PROJECT, now: satisfiedAt, limit: 10 })[0]!;
    expect(due.status).toBe('due_soon');
    expect(due.dueAt).toBe(satisfiedAt);
    expect(due.dueCondition).toBeUndefined();
    record(k, '我之前说错了，不是湖里区店，是思明区店。', satisfiedAt + 1_000);
    k.commitments.compile({ projectId: PROJECT, now: satisfiedAt + 2_000 });
    const afterCorrection = k.commitments.list({ projectId: PROJECT, now: satisfiedAt + 2_000, limit: 10 })[0]!;
    expect(afterCorrection.status).toBe('overdue');
    expect(afterCorrection.dueAt).toBe(satisfiedAt);
    expect(afterCorrection.dueCondition).toBeUndefined();
    k.close();
    for (const text of ['今天早上提醒响的时候我还没起，不过后来还是记得带借书证了', '最近总担心店里安全，晚上都会多检查一遍门锁', '我打算重新写一遍']) {
      expect(recognizeCommitments({ text, role: 'user', occurredAt: n, timeZone: 'Asia/Shanghai' })).toEqual([]);
    }
    for (const text of ['到点时我会把这件事提出来；不过现在没有能主动推送的渠道', '我陪你先把最紧要的一两条定下来', '我这边旧书交换会还记成在筹备', '不过我得跟你确认一下：我这边还记着今晚六点你讲《边城》，现在才两点多', '我陪你坐一会儿', '我陪一会儿', '所以我先不把它当成到点要催的事', '我就先当句打算', '我就帮你把布置要用的东西和提前要问江屿的事一起排个先后']) {
      expect(recognizeCommitments({ text, role: 'assistant', occurredAt: n, timeZone: 'Asia/Shanghai' })).toEqual([]);
    }
  });
});
