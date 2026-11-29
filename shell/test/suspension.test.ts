/**
 * #228's discriminating tests: a run that stops to wait for its owner is a first-class state, not a
 * run that happened to end. Each case drives the whole seam — the lifecycle, the checkpoint, the
 * command/proposal faces and the prompt — because a pause that exists in only one of them is the
 * silent stop this feature exists to remove.
 */
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { CompanionShell } from '../src/app.ts';
import { CheckpointStore } from '../src/state/checkpoint.ts';
import type { CageConfig } from '../src/plugins/cage.ts';
import { ScriptedProvider, makeShell, makeTempDir, seedOpenAssignment, waitUntil } from './helpers.ts';

const TIGHT: CageConfig = { maxTurnsPerRun: 5, maxTokensPerRun: 1_000, toolWhitelist: null };
const asText = (messages: Array<{ content: unknown }> | undefined) => (messages ?? []).map((message) => String(message.content)).join('\n');

const laneBlock = (text: string, lane: string): string => {
  const start = text.indexOf(`[${lane}]`);
  if (start < 0) return '';
  const rest = text.slice(start + lane.length + 2);
  const next = rest.search(/\n\[[a-z_]+\]/);
  return next < 0 ? rest : rest.slice(0, next);
};

/** The emergence decision point replaced with one candidate, so a tick starts an autonomous run. */
function emerge(shell: CompanionShell, text = 'continue the open task'): void {
  let n = 0;
  (shell as unknown as { emergence: unknown }).emergence = {
    decide: () => ({ candidates: [{ id: `candidate-${++n}`, text, reason: 'test' }], suppressed: [] }),
  };
}

function pausedShell(dir: string, provider: ScriptedProvider): CompanionShell {
  return makeShell(dir, provider, { budgets: TIGHT, workBudget: TIGHT });
}

describe('a budget pause (#228)', () => {
  test('the pause is visible, the approval is an offer, and approving continues the same task', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'working', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }], usage: { input: 1_500, output: 1 } },
      { text: 'finished', toolCalls: [], usage: { input: 100, output: 1 } },
    ]);
    const shell = pausedShell(dir, provider);
    await shell.start();
    try {
      seedOpenAssignment(shell, 'do the thing');
      const first = await shell.submit('do the thing');
      expect(first!.stopReason).toBe('budget_exceeded');
      expect(shell.state).toBe('SUSPENDED');

      const suspension = shell.machine.runtime.suspension!;
      expect(suspension.kind).toBe('budget');
      expect(suspension.assignmentId).toBe(shell.machine.runtime.openAssignment!.id);
      expect(suspension.budget?.violation).toBe('token_budget');
      expect(suspension.budget?.additionalTokens).toBeGreaterThan(0);
      expect(suspension.budget?.basis).toContain('tokens over');

      // Visible: the status line says why, and the approval is a pending command proposal.
      expect(shell.currentStatus().suspended?.kind).toBe('budget');
      expect(shell.currentStatus().suspended?.text).toContain('预算到顶');
      const proposal = shell.currentProposals().find((entry) => entry.command === 'continue')!;
      expect(proposal.status).toBe('pending');
      expect(proposal.args).toBe(suspension.id);

      const confirmed = await shell.confirmProposal(proposal.id);
      expect(confirmed.ok).toBe(true);
      expect(confirmed.reply?.text).toContain('已批准');
      await waitUntil(() => shell.state === 'IDLE' && shell.machine.runtime.openAssignment === undefined);

      expect(shell.machine.runtime.suspension).toBeUndefined();
      expect(shell.trace.read().some((record) => record.kind === 'suspension_approved')).toBe(true);
      const resumed = asText(provider.calls[1].messages);
      expect(laneBlock(resumed, 'working_set')).toContain('<open-assignment>');
      expect(laneBlock(resumed, 'working_set')).toContain('do the thing');
    } finally {
      await shell.stop();
    }
  });

  test('the pause notice names the task, the cap and the numbers, and one direct resume clears it', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'working', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }], usage: { input: 1_500, output: 1 } },
      { text: 'finished', toolCalls: [] },
    ]);
    const shell = pausedShell(dir, provider);
    const pending: Array<{ id: string; command: string; args: string; reason: string }> = [];
    shell.host.bus.on('companion_command_proposal', (event: { proposal?: { id: string; command: string; args: string; reason: string; status: string } }) => {
      if (event.proposal?.command === 'continue' && event.proposal.status === 'pending') pending.push(event.proposal);
    });
    await shell.start();
    try {
      seedOpenAssignment(shell, 'do the thing');
      await shell.submit('do the thing');
      const suspension = shell.machine.runtime.suspension!;
      await waitUntil(() => pending.length === 1);
      expect(pending[0]).toMatchObject({ command: 'continue', args: suspension.id });
      expect(pending[0]!.reason).toContain('do the thing');
      expect(pending[0]!.reason).toContain('token 预算到顶');
      expect(pending[0]!.reason).toContain('1501 token');
      expect(pending[0]!.reason).toContain('/continue');

      await shell.runCommand('continue');
      await waitUntil(() => shell.state === 'IDLE' && shell.machine.runtime.suspension === undefined);
      expect(shell.currentProposals().some((entry) => entry.command === 'continue')).toBe(false);
      expect(pending).toHaveLength(1);
    } finally {
      await shell.stop();
    }
  });

  test('a turn-cap pause says which cap was hit', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([
      { text: 'working', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }], usage: { input: 10, output: 1 } },
      { text: 'finished', toolCalls: [] },
    ]), { budgets: TIGHT, workBudget: { maxTurnsPerRun: 1, maxTokensPerRun: 400_000 } });
    await shell.start();
    try {
      const pending: string[] = [];
      shell.host.bus.on('companion_command_proposal', (event: { proposal?: { command: string; status: string; reason: string } }) => {
        if (event.proposal?.command === 'continue' && event.proposal.status === 'pending') pending.push(event.proposal.reason);
      });
      await shell.submit('do the thing');
      expect(shell.machine.runtime.suspension?.budget?.violation).toBe('turn_budget');
      await waitUntil(() => pending.length === 1);
      expect(pending[0]).toContain('回合预算到顶');
      expect(pending[0]).toContain('1 回合');
    } finally {
      await shell.stop();
    }
  });

  test('refusing the offer closes the task as budget_exceeded instead of leaving a pause', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'working', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }], usage: { input: 1_500, output: 1 } },
    ]);
    const shell = pausedShell(dir, provider);
    await shell.start();
    try {
      await shell.submit('do the thing');
      const proposal = shell.currentProposals().find((entry) => entry.command === 'continue')!;
      shell.discardProposal(proposal.id);
      await waitUntil(() => shell.state === 'IDLE');

      expect(shell.machine.runtime.suspension).toBeUndefined();
      expect(shell.machine.runtime.openAssignment).toBeUndefined();
      const refusal = shell.trace.read().find((record) => record.kind === 'suspension_rejected');
      expect(refusal?.closedAs).toBe('budget_exceeded');
      expect(shell.currentProposals()).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  });

  test('the pause object survives a process restart and is re-offered there', async () => {
    const dir = makeTempDir();
    const first = pausedShell(dir, new ScriptedProvider([
      { text: 'working', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }], usage: { input: 1_500, output: 1 } },
    ]));
    await first.start();
    await first.submit('do the thing');
    const suspensionId = first.machine.runtime.suspension!.id;
    await first.stop();
    // A graceful stop is still a process end: the pause is on disk, not converted to DORMANT.
    expect(new CheckpointStore(join(dir, 'data')).load()?.state).toBe('SUSPENDED');

    const second = pausedShell(dir, new ScriptedProvider([{ text: 'finished', toolCalls: [] }]));
    await second.start();
    try {
      expect(second.state).toBe('SUSPENDED');
      expect(second.machine.runtime.suspension?.id).toBe(suspensionId);
      expect(second.currentStatus().suspended?.text).toContain('预算');
      expect(second.currentProposals().filter((entry) => entry.command === 'continue')).toHaveLength(1);
      expect(second.trace.read().some((record) => record.kind === 'suspension_restored')).toBe(true);

      await second.runCommand('continue');
      await waitUntil(() => second.state === 'IDLE');
      expect(second.machine.runtime.openAssignment).toBeUndefined();
    } finally {
      await second.stop();
    }
  });

  test('an autonomous run still hits the wall: no pause, no assignment, just the cage', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([{ text: 'expensive idea', toolCalls: [], usage: { input: 5_000, output: 1 } }]);
    const shell = makeShell(dir, provider, { budgets: TIGHT, workBudget: { maxTurnsPerRun: 5, maxTokensPerRun: 10_000 } });
    await shell.start();
    try {
      emerge(shell);
      await shell.tick(new Date('2026-01-01T12:00:00Z').getTime());
      expect(shell.state).toBe('IDLE');
      expect(shell.machine.runtime.suspension).toBeUndefined();
      expect(shell.machine.runtime.openAssignment).toBeUndefined();
      expect(shell.trace.read().some((record) => record.kind === 'cage_violation' && record.violation === 'token_budget')).toBe(true);
      expect(shell.trace.read().some((record) => record.kind === 'assignment_paused')).toBe(false);
    } finally {
      await shell.stop();
    }
  });
});

describe('a question pause (#228)', () => {
  test('asking suspends the run, and the owner answer is the next run of the same task', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'I need a decision', toolCalls: [{ toolCallId: 'q1', toolName: 'ask_user', input: { question: '用 A 还是 B？', context: 'src/choice.ts' } }] },
      { text: 'waiting for the answer', toolCalls: [] },
      { text: 'went with A', toolCalls: [] },
    ]);
    const shell = pausedShell(dir, provider);
    await shell.start();
    try {
      const first = await shell.submit('choose a branch');
      expect(first!.stopReason).toBe('run_complete');
      expect(shell.state).toBe('SUSPENDED');
      const suspension = shell.machine.runtime.suspension!;
      expect(suspension.kind).toBe('question');
      expect(suspension.question?.text).toBe('用 A 还是 B？');
      expect(suspension.question?.contextRef).toBe('src/choice.ts');
      expect(shell.currentStatus().suspended?.text).toContain('等你回答');
      // A question is answered by text, not by an approval command.
      expect(shell.currentProposals()).toHaveLength(0);

      const answered = await shell.submit('用 A');
      expect(answered!.userText).toBe('用 A');
      expect(shell.state).toBe('IDLE');
      expect(shell.machine.runtime.suspension).toBeUndefined();
      expect(shell.machine.runtime.openAssignment).toBeUndefined();
      // The question travelled into the resumed run's prompt, so the answer has something to attach to.
      const resumed = [provider.calls[2].systemPrompt, asText(provider.calls[2].messages)].join('\n');
      expect(resumed).toContain('<pending-question>');
      expect(resumed).toContain('用 A 还是 B？');
      expect(shell.trace.read().some((record) => record.kind === 'suspension_answered')).toBe(true);
    } finally {
      await shell.stop();
    }
  });
});

describe('autonomous continuation backoff (#228)', () => {
  test('failed continuations wait 5m, 10m, 20m, and a successful tool result resets the ladder', async () => {
    const dir = makeTempDir();
    let now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const fatal = () => {
      throw new Error('provider down');
    };
    const provider = new ScriptedProvider([
      fatal, // the user's run
      fatal, // attempt 1
      fatal, // the backed-off wake: a surfacing run, not a retry
      fatal, // attempt 2
      fatal, // attempt 3
      { text: 'writing', toolCalls: [{ toolCallId: 'p1', toolName: 'write', input: { path: 'progress.txt', content: 'x' } }] },
      fatal, // attempt 4: the tool succeeded, then the provider failed
    ]);
    const shell = makeShell(dir, provider, {
      budgets: TIGHT,
      workBudget: { maxTurnsPerRun: 5, maxTokensPerRun: 3_000 },
    }, { now: () => now });
    await shell.start();
    try {
      seedOpenAssignment(shell, 'do the thing');
      await shell.submit('do the thing');
      emerge(shell);

      await shell.tick(now);
      let assignment = shell.machine.runtime.openAssignment!;
      expect(assignment.attempts).toBe(1);
      expect(assignment.nextResumeAt! - now).toBe(5 * 60_000);

      // While it waits, the autonomous wake is a plain surfacing run: no assignment block, no retry.
      now += 2 * 60_000;
      await shell.tick(now);
      assignment = shell.machine.runtime.openAssignment!;
      expect(assignment.attempts).toBe(1);
      expect(asText(provider.calls[2].messages)).not.toContain('<open-assignment>');
      expect(shell.trace.read().some((record) => record.kind === 'assignment_resume_deferred')).toBe(true);

      now += 5 * 60_000;
      await shell.tick(now);
      assignment = shell.machine.runtime.openAssignment!;
      expect(assignment.attempts).toBe(2);
      expect(assignment.nextResumeAt! - now).toBe(10 * 60_000);

      now += 10 * 60_000;
      await shell.tick(now);
      assignment = shell.machine.runtime.openAssignment!;
      expect(assignment.attempts).toBe(3);
      expect(assignment.nextResumeAt! - now).toBe(20 * 60_000);

      // A successful tool call is progress even though the run still failed: the ladder resets.
      now += 20 * 60_000;
      await shell.tick(now);
      assignment = shell.machine.runtime.openAssignment!;
      expect(assignment.attempts).toBe(0);
      expect(assignment.nextResumeAt).toBeUndefined();
      expect(provider.calls[6].messages.some((message) => message.role === 'tool' && message.isError === false)).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('a new user instruction resets the count, because the owner is present again', async () => {
    const dir = makeTempDir();
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const fatal = () => {
      throw new Error('provider down');
    };
    const shell = makeShell(dir, new ScriptedProvider([fatal, fatal, fatal]), {
      budgets: TIGHT,
      workBudget: { maxTurnsPerRun: 5, maxTokensPerRun: 3_000 },
    }, { now: () => now });
    await shell.start();
    try {
      seedOpenAssignment(shell, 'do the thing');
      await shell.submit('do the thing');
      const firstId = shell.machine.runtime.openAssignment!.id;
      emerge(shell);
      await shell.tick(now);
      expect(shell.machine.runtime.openAssignment?.attempts).toBe(1);

      await shell.submit('do something else');
      const assignment = shell.machine.runtime.openAssignment!;
      // #246 A2: the owner's new line attaches to the open task; the run being present resets the
      // autonomous attempt count without inventing a second assignment.
      expect(assignment.id).toBe(firstId);
      expect(assignment.latestUserText).toBe('do something else');
      expect(assignment.attempts).toBe(0);
      expect(assignment.nextResumeAt).toBeUndefined();
    } finally {
      await shell.stop();
    }
  });
});

