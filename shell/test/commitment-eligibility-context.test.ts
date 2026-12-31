import { describe, expect, test } from 'bun:test';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { windowStartHour: 0, windowEndHour: 1, runKernelNight: false, maxEpisodes: 5 };
const M3 = '我答应月底前把 Aster 接口修订版提交给许宁。';
const M4 = '备注：同名站点 Aster 位于北岸；有人引用「林澈已经交付接口」，但那只是转述。林澈否认交付，实际交付尚未发生，明天是否提交仍未知；这里只保留原文。';

function lastPrompt(provider: ScriptedProvider): string {
  const call = provider.calls.at(-1)!;
  return [call.systemPrompt, ...call.messages.map((message) => message.content)].join('\n');
}

describe('commitment eligibility in the first request tail', () => {
  test('m3 reaches the dynamic open-commitments block while m4 stays raw text only', async () => {
    const at = Date.UTC(2026, 11, 11, 3);
    const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('commitment-eligibility-'), provider, { dream: NO_DREAM, timeZone: 'Asia/Tokyo' }, { now: () => at + 2_000 });
    await shell.start();
    try {
      const m3 = await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-m3', turnId: 'm3', userText: M3, assistantText: '好。', timestamp: at, timeZone: 'Asia/Tokyo' });
      const m4 = await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-m4', turnId: 'm4', userText: M4, assistantText: '好。', timestamp: at + 1_000, timeZone: 'Asia/Tokyo' });
      expect(m3.receipt?.kind).toBe('commitment');
      expect(m4.receipt).toBeUndefined();
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: at + 2_000 });
      await shell.submit('列出所有承诺');
      const prompt = lastPrompt(provider);
      const tail = prompt.slice(prompt.indexOf('<open-commitments>'), prompt.indexOf('</open-commitments>'));
      expect(tail).toContain('Aster 接口修订版');
      expect(tail).not.toContain('明天是否提交仍未知');
      expect(tail).not.toContain('同名站点 Aster');
      expect(shell.kernel.commitments.list({ projectId: shell.config.projectId, now: at + 2_000 })).toHaveLength(1);
      const raw = shell.kernel.eventStore.getEvent(m4.rawEventIds[0]!);
      expect((raw?.payload as { text?: string } | undefined)?.text).toBe(M4);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('an explicit commitment with a how-to question inside its object reaches the first request tail', async () => {
    const at = Date.UTC(2026, 11, 11, 3);
    const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('commitment-eligibility-question-'), provider, { dream: NO_DREAM, timeZone: 'Asia/Tokyo' }, { now: () => at + 2_000 });
    await shell.start();
    try {
      const turn = await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-question', turnId: 'question', userText: '我承诺明天研究如何修复接口。', assistantText: '好。', timestamp: at, timeZone: 'Asia/Tokyo' });
      expect(turn.receipt?.kind).toBe('commitment');
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: at + 2_000 });
      await shell.submit('列出所有承诺');
      const prompt = lastPrompt(provider);
      const tail = prompt.slice(prompt.indexOf('<open-commitments>'), prompt.indexOf('</open-commitments>'));
      expect(tail).toContain('研究如何修复接口');
      expect(tail).not.toContain('同名站点 Aster');
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
