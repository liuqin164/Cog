import { describe, expect, test } from 'bun:test';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 11, 3);

describe('/commitments reschedule', () => {
  test('an owner-typed command moves the stored due instant', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'x', toolCalls: [] }]), {}, { now: () => NOW });
    await shell.start();
    try {
      const projectId = shell.config.projectId;
      const event = shell.kernel.recordRawEvent({
        projectId, threadId: 't', role: 'user', content: '我明天把文件发你。', occurredAt: NOW,
      });
      shell.kernel.commitments.compile({ projectId, now: NOW + 1_000 });
      const entry = shell.kernel.commitments.list({ projectId, now: NOW + 1_000 })[0]!;
      const due = NOW + 5 * DAY;

      const reply = await shell.runCommand('commitments', `reschedule ${new Date(due).toISOString()} 文件`);
      expect(reply.receipt).toBe(true);
      expect(reply.text).toContain('已把');
      const moved = shell.kernel.commitments.list({ projectId, now: NOW + 2_000 })[0]!;
      expect(moved.commitmentId).toBe(entry.commitmentId);
      expect(moved.dueAt).toBe(due);
      expect(shell.kernel.commitments.audit({ projectId, commitmentId: entry.commitmentId })
        .some((row) => row.eventType === 'COMMITMENT_RESCHEDULED')).toBe(true);
      expect(event.eventId).toBeTruthy();
    } finally {
      await shell.stop();
    }
  });

  test('malformed or out-of-range numeric deadlines are refused without mutation', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'x', toolCalls: [] }]), {}, { now: () => NOW });
    await shell.start();
    try {
      const projectId = shell.config.projectId;
      shell.kernel.recordRawEvent({ projectId, threadId: 't', role: 'user', content: '我明天把文件发你。', occurredAt: NOW });
      shell.kernel.commitments.compile({ projectId, now: NOW + 1_000 });
      const before = shell.kernel.commitments.list({ projectId, now: NOW + 1_000 })[0]!.dueAt;
      for (const raw of ['999999999999999999999', '8640000000000001']) {
        const reply = await shell.runCommand('commitments', `reschedule ${raw} 文件`);
        expect(reply.receipt).toBe(true);
        expect(reply.text).toContain('用法');
      }
      expect(shell.kernel.commitments.list({ projectId, now: NOW + 2_000 })[0]!.dueAt).toBe(before);
    } finally {
      await shell.stop();
    }
  });

  test('complete and cancel keep distinct close statuses', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'x', toolCalls: [] }]), {}, { now: () => NOW });
    await shell.start();
    try {
      const projectId = shell.config.projectId;
      for (const name of ['王芳', '李芳']) shell.kernel.recordRawEvent({ projectId, threadId: 't', role: 'user', content: `明天下午三点和${name}交报告`, occurredAt: NOW });
      shell.kernel.commitments.compile({ projectId, now: NOW + 1_000 });
      expect((await shell.runCommand('commitments', 'complete 王芳')).text).toContain('已完成');
      expect((await shell.runCommand('commitments', 'complete 王芳')).text).toContain('已经完成');
      expect((await shell.runCommand('commitments', 'cancel 李芳')).text).toContain('已关闭');
      const rows = shell.kernel.commitments.list({ projectId, now: NOW + 2_000, limit: 10 });
      expect(rows.find((row) => row.content.includes('王芳'))!.status).toBe('completed');
      expect(rows.find((row) => row.content.includes('李芳'))!.status).toBe('cancelled');
    } finally {
      await shell.stop();
    }
  });

  test('lead changes the child and follows a parent reschedule', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'x', toolCalls: [] }]), {}, { now: () => NOW });
    await shell.start();
    try {
      const projectId = shell.config.projectId;
      shell.kernel.recordRawEvent({ projectId, threadId: 't', role: 'user', content: '元旦后第一个工作日交年度报告，提前十分钟提醒我。', occurredAt: NOW });
      shell.kernel.commitments.compile({ projectId, now: NOW + 1_000 });
      expect((await shell.runCommand('commitments', 'lead 60 年度报告')).text).toContain('60 分钟');
      expect((await shell.runCommand('commitments', 'lead 100000 年度报告')).text).toContain('用法');
      const parent = shell.kernel.commitments.list({ projectId, now: NOW + 2_000 })[0]!;
      const child = shell.kernel.commitments.list({ projectId, now: NOW + 2_000, limit: 10 }).find((row) => row.content.includes('提前'))!;
      expect(child.dueAt).toBeUndefined();
      const ev = shell.kernel.recordRawEvent({ projectId, threadId: 't', role: 'user', content: '确认，就1月5号下午5点。', occurredAt: NOW + 3_000 });
      shell.kernel.commitments.reschedule({ projectId, commitmentId: parent.commitmentId, dueAt: Date.UTC(2027, 0, 5, 8), evidenceEventId: ev.eventId, now: NOW + 3_000 });
      shell.kernel.commitments.compile({ projectId, now: NOW + 4_000 });
      expect(shell.kernel.commitments.list({ projectId, now: NOW + 5_000, limit: 10 }).find((row) => row.commitmentId === child.commitmentId)!.dueAt).toBe(Date.UTC(2027, 0, 5, 7));
    } finally {
      await shell.stop();
    }
  });

  test('a target shared by two promises is refused with their ids', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'x', toolCalls: [] }]), {}, { now: () => NOW });
    await shell.start();
    try {
      const projectId = shell.config.projectId;
      shell.kernel.recordRawEvent({ projectId, threadId: 't', role: 'user', content: '我明天把报告发你。', occurredAt: NOW });
      shell.kernel.recordRawEvent({ projectId, threadId: 't', role: 'user', content: '我后天把报告发你。', occurredAt: NOW + 1 });
      shell.kernel.commitments.compile({ projectId, now: NOW + 1_000 });
      const reply = await shell.runCommand('commitments', `reschedule ${new Date(NOW + 5 * DAY).toISOString()} 报告`);
      expect(reply.text).toContain('请用 id 指定');
      expect(reply.text.match(/commitment-/gu)?.length).toBe(2);
    } finally {
      await shell.stop();
    }
  });
});
