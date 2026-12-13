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
});
