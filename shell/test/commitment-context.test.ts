import { describe, expect, test } from 'bun:test';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { windowStartHour: 0, windowEndHour: 1, runKernelNight: false, maxEpisodes: 5 };

describe('open commitments in the prompt', () => {
  test('a promise said in chat is in the book without waiting for a tick', async () => {
    const shell = makeShell(makeTempDir('commitment-turn-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('帮我记一下：下周三之前把分享稿发给你。');
      const now = Date.now();
      const rows = shell.kernel.commitments.list({ projectId: shell.config.projectId, now });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.content).toContain('分享稿');
      expect(shell.systemPromptSections().tail).toContain('<open-commitments>');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a recorded promise is visible, and disappears once cancelled', async () => {
    const shell = makeShell(makeTempDir('commitment-context-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      expect(shell.systemPromptSections().tail).not.toContain('<open-commitments>');
      const now = Date.now();
      const projectId = shell.config.projectId;
      const turn = await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId,
        sessionId: shell.config.sessionId,
        turnId: 'commitment-context-seed',
        userText: '帮我记一下：下周三之前把分享稿发给你。',
        assistantText: '好。',
        timestamp: now,
      });
      shell.kernel.commitments.compile({ projectId, now });
      const tail = shell.systemPromptSections().tail;
      expect(tail).toContain('<open-commitments>');
      expect(tail).toContain('分享稿');

      const commitment = shell.kernel.commitments.list({ projectId, now })[0]!;
      shell.kernel.commitments.cancel({ projectId, commitmentId: commitment.commitmentId, evidenceEventId: turn.rawEventIds[0]!, now });
      expect(shell.systemPromptSections().tail).not.toContain('分享稿');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('seven open promises show the total and mark overdue rows', async () => {
    const shell = makeShell(makeTempDir('commitment-total-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const now = Date.now();
      const projectId = shell.config.projectId;
      for (let i = 1; i <= 7; i += 1) {
        await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId, sessionId: shell.config.sessionId, turnId: `commitment-total-${i}`, userText: `明天提醒我交第${i}份报告`, assistantText: '好。', timestamp: now - 48 * 3_600_000 + i });
      }
      shell.kernel.commitments.compile({ projectId, now });
      const tail = shell.systemPromptSections().tail;
      expect(tail).toContain('共 7 条，这里显示 5 条');
      expect(tail).toContain('[已过期]');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('the prompt states the date of the first user memory', async () => {
    const shell = makeShell(makeTempDir('commitment-first-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const at = Date.UTC(2026, 11, 15, 1);
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: shell.config.sessionId, turnId: 'first-memory', userText: '我们从今天开始聊', assistantText: '好。', timestamp: at });
      expect(shell.systemPromptSections().tail).toContain('first memory: 2026-12-15');
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
