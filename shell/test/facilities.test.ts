import { describe, expect, test } from 'bun:test';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };

describe('facilities section (#593)', () => {
  test('the assembled request states the scheduler, the commitments book and the report-only rule', async () => {
    const provider = new ScriptedProvider([{ text: 'ok', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('facilities-'), provider, { dream: NO_DREAM, idleWakeIntervalMs: 12 * 60_000 });
    await shell.start();
    try {
      const tail = shell.systemPromptSections().tail;
      expect(tail).toContain('<facilities>');
      expect(tail).toContain('not a continuously running process');
      expect(tail).toContain('idle wake every 12 minutes');
      expect(tail).toContain('commitments book is the reminder mechanism');
      expect(tail).toContain("needs the owner's own promise with a due time");
      expect(tail).toContain('do not say one is set without a receipt');
      expect(tail).toContain('3/4 is ambiguous');
      expect(tail).toContain('figure is an estimate');
      expect(tail).toContain('owner supplied the rate');
      expect(tail).toContain('owner is one of the N');
      expect(tail).toContain('recorded automatically and gets a receipt');
      expect(tail).toContain('conditional commitment with no calendar due time');
      expect(tail).toContain('will become due only when the condition holds');
      expect(tail).toContain('only ask when the condition or date itself is truly ambiguous');
      expect(tail).toContain('do not propose a command to add a commitment');
      expect(tail).toContain('never transfer one person\'s restriction or preference');
      expect(tail).toContain('do not say a reminder cannot be set');
      expect(tail).toContain('surface when due or on the next turn');
      expect(tail).toContain('Do not bring up an open commitment in unrelated turns');
      expect(tail).toContain('When the owner asks to move a due time');
      expect(tail).toContain('Never repeat a password, one-time code, card number, or API key');
      expect(tail).toContain('Never ask the owner to resend, repeat, or send a credential or card number again');
      expect(tail).toContain('do not offer to store it again');
      expect(tail).toContain('Do not claim it was not stored');
      expect(tail).toContain('bash is not approval-gated');
      expect(tail).toContain('Never say an action was done, saved, or scheduled');
      expect(tail).toContain('a proposed command is not a reminder');
      expect(tail).toContain('Reply in the language the owner used');
      expect(tail).toContain('do not mix languages mid-sentence');
      expect(tail).toContain('Report only wakes and events that actually happened');
      expect(tail).not.toContain('idle wake every 30 minutes');

      await shell.submit('hello');
      expect(provider.calls).toHaveLength(1);
      const sent = [provider.calls[0]!.systemPrompt, ...provider.calls[0]!.messages.map((message) => String(message.content))].join('\n');
      expect(sent).toContain('<facilities>');
      expect(sent).toContain('idle wake every 12 minutes');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('the idle cadence follows live configuration on every assembly', async () => {
    const shell = makeShell(makeTempDir('facilities-cadence-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {
      dream: NO_DREAM,
      idleWakeIntervalMs: 7 * 60_000,
    });
    await shell.start();
    try {
      expect(shell.systemPromptSections().tail).toContain('idle wake every 7 minutes');
      shell.config.idleWakeIntervalMs = 45 * 60_000;
      expect(shell.systemPromptSections().tail).toContain('idle wake every 45 minutes');
      expect(shell.systemPromptSections().tail).not.toContain('idle wake every 7 minutes');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('the bound channel list follows live registry state', async () => {
    const shell = makeShell(makeTempDir('facilities-channels-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      let state: 'connected' | 'disconnected' = 'connected';
      const unregisterTelegram = shell.channelRegistry.register({
        id: 'telegram',
        name: 'Telegram',
        config: [],
        status: () => ({ state }),
      });
      shell.channelRegistry.register({ id: 'web', name: 'Web', config: [], status: () => ({ state: 'connected' }) });

      expect(shell.systemPromptSections().tail).toContain('bound channels: Telegram, Web');
      state = 'disconnected';
      expect(shell.systemPromptSections().tail).toContain('bound channels: Web');
      unregisterTelegram();
      expect(shell.systemPromptSections().tail).toContain('bound channels: Web');
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
