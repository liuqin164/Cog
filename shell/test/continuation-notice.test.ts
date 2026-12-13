import { describe, expect, test } from 'bun:test';
import type { CompanionShell } from '../src/app.ts';
import { ScriptedProvider, makeShell, makeTempDir, waitUntil } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
const asText = (messages: Array<{ content: unknown }> | undefined) => (messages ?? []).map((message) => String(message.content)).join('\n');

interface PendingProposal {
  id: string;
  command: string;
  args: string;
  reason: string;
  status: string;
}

function collectProposals(shell: CompanionShell): PendingProposal[] {
  const proposals: PendingProposal[] = [];
  shell.host.bus.on('companion_command_proposal', (event: { proposal?: PendingProposal }) => {
    if (event.proposal?.status === 'pending') proposals.push(event.proposal);
  });
  return proposals;
}

function seedStoppedAssignment(shell: CompanionShell): void {
  shell.machine.updateRuntime({
    openAssignment: {
      id: 'assignment-stopped',
      origin: 'user_message',
      text: 'migrate the release script from step 3',
      latestUserText: 'migrate the release script from step 3',
      startedAt: 1,
      lastRunId: 'run-stopped',
      stoppedAt: 2,
      stoppedStep: 'read release.ts',
      nextStep: 'continue the migration from step 3',
      findings: 'step 3 is the first changed step',
    },
  });
}

describe('a stopped assignment is never resumed silently', () => {
  test('an unrelated new message gets an actionable offer and no assignment context', async () => {
    const provider = new ScriptedProvider([
      { text: 'hello', toolCalls: [] },
      { text: 'finished the migration', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('continuation-notice-'), provider, { dream: NO_DREAM });
    const proposals = collectProposals(shell);
    await shell.start();
    try {
      seedStoppedAssignment(shell);
      await shell.submit('install the plugin');

      expect(shell.machine.runtime.openAssignment?.id).toBe('assignment-stopped');
      expect(shell.machine.runtime.openAssignment?.latestUserText).toBe('migrate the release script from step 3');
      expect(asText(provider.calls[0]!.messages)).not.toContain('<open-assignment>');

      expect(proposals).toHaveLength(1);
      expect(proposals[0]).toMatchObject({ command: 'continue', args: 'assignment-stopped' });
      expect(proposals[0]!.reason).toContain('migrate the release script from step 3');
      expect(proposals[0]!.reason).toContain('要续跑，回复 /continue；要丢弃，回复 /continue drop 或按 Esc。');
      expect(proposals[0]!.reason).not.toContain('确认 /continue');

      await shell.runCommand('continue');
      await waitUntil(() => shell.state === 'IDLE' && shell.machine.runtime.openAssignment === undefined);
      expect(asText(provider.calls[1]!.messages)).toContain('<open-assignment>');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('discarding the offer drops the pending continuation', async () => {
    const provider = new ScriptedProvider([
      { text: 'hello', toolCalls: [] },
      { text: 'a fresh answer', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('continuation-drop-'), provider, { dream: NO_DREAM });
    const proposals = collectProposals(shell);
    await shell.start();
    try {
      seedStoppedAssignment(shell);
      await shell.submit('install the plugin');
      const offer = proposals.find((proposal) => proposal.command === 'continue')!;
      shell.discardProposal(offer.id);
      expect(shell.machine.runtime.openAssignment).toBeUndefined();
      expect(shell.trace.read().some((record) => record.kind === 'assignment_continuation_dropped')).toBe(true);

      await shell.submit('another unrelated line');
      expect(asText(provider.calls[1]!.messages)).not.toContain('<open-assignment>');
    } finally {
      await shell.stop();
    }
  }, 30_000);
});

describe('a chat message that becomes work is not narrated', () => {
  test('opening an assignment is traced but does not print a task banner', async () => {
    const shell = makeShell(makeTempDir('escalation-notice-'), new ScriptedProvider([
      { text: 'let me look', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'notes.txt' } }] },
      { text: 'done', toolCalls: [] },
    ]), { dream: NO_DREAM });
    const printed: string[] = [];
    const notices: string[] = [];
    shell.host.bus.on('terminal_print', (event: { text?: string }) => printed.push(String(event.text ?? '')));
    shell.host.bus.on('companion_notice', (event: { text?: string }) => notices.push(String(event.text ?? '')));
    await shell.start();
    try {
      await shell.submit('what is in notes?');
      expect(shell.trace.read().some((record) => record.kind === 'assignment_opened')).toBe(true);
      expect(notices).toEqual([]);
      expect(printed.join('')).not.toContain('持续任务');
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
