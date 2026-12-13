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
