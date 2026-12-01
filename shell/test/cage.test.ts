import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CompanionShell } from '../src/app.ts';
import { RunCage, type CageConfig } from '../src/plugins/cage.ts';
import { ScriptedProvider, makeShell, makeTempDir, seedOpenAssignment, waitUntil } from './helpers.ts';

/** The cage axis is the whole point of these tests, so it stays a named argument. */
function cageShell(dir: string, provider: ScriptedProvider, budgets: CageConfig) {
  // These cases pin both tiers: they are about the enforcement points, not about tier selection.
  return makeShell(dir, provider, { budgets, workBudget: budgets });
}

function cageViolations(shell: CompanionShell): Array<Record<string, unknown>> {
  return shell.trace.read().filter((record) => record.kind === 'cage_violation');
}

function emerge(shell: CompanionShell): void {
  (shell as unknown as { emergence: unknown }).emergence = {
    decide: () => ({ candidates: [{ id: 'candidate-1', text: 'an autonomous thought', reason: 'test' }], suppressed: [] }),
  };
}

describe('the cage (budgets and whitelist at hook points)', () => {
  test('a tool outside the whitelist is blocked before execution and the run returns to IDLE', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'trying bash', toolCalls: [{ toolCallId: 'c1', toolName: 'bash', input: { command: 'echo should-not-run' } }] },
      { text: 'understood', toolCalls: [] },
    ]);
    const shell = cageShell(dir, provider, { maxTurnsPerRun: 5, maxTokensPerRun: 10_000, toolWhitelist: ['read'] });
    await shell.start();
    try {
      const summary = await shell.submit('run bash');
      expect(summary!.toolResults[0].isError).toBe(true);
      expect(summary!.toolResults[0].output).toContain('tool_not_in_whitelist');
      expect(shell.state).toBe('IDLE');
      expect(shell.trace.read().some((record) => record.reason && String(record.reason).includes('tool_not_in_whitelist'))).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('the turn budget pauses the work run in SUSPENDED with budget_exceeded', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([{ text: 'looping', toolCalls: [{ toolCallId: 'c', toolName: 'read', input: { path: 'missing.txt' } }] }]);
    const shell = cageShell(dir, provider, { maxTurnsPerRun: 2, maxTokensPerRun: 10_000, toolWhitelist: ['read'] });
    await shell.start();
    try {
      seedOpenAssignment(shell, 'loop');
      const summary = await shell.submit('run the loop');
      expect(summary!.stopReason).toBe('budget_exceeded');
      expect(summary!.turns).toBe(2);
      expect(shell.state).toBe('SUSPENDED');
      expect(shell.machine.runtime.suspension?.kind).toBe('budget');
      expect(shell.machine.runtime.suspension?.assignmentId).toBe(shell.machine.runtime.openAssignment?.id);
      expect(shell.trace.read().some((record) => record.kind === 'cage_violation')).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('the token budget pauses the work run in SUSPENDED', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'expensive', toolCalls: [], usage: { input: 500_000, output: 1 } },
      { text: 'finished', toolCalls: [], usage: { input: 1, output: 1 } },
    ]);
    const shell = cageShell(dir, provider, { maxTurnsPerRun: 5, maxTokensPerRun: 1_000, toolWhitelist: null });
    await shell.start();
    try {
      const summary = await shell.submit('run spend');
      expect(summary!.stopReason).toBe('budget_exceeded');
      expect(summary!.error).toContain('token_budget_exceeded');
      expect(shell.state).toBe('SUSPENDED');
      expect(shell.machine.runtime.openAssignment).toBeUndefined();
      const grant = shell.machine.runtime.suspension!.budget!.additionalTokens!;
      const receipt = await shell.runCommand('continue');
      expect(receipt.text).toContain('已批准');
      await waitUntil(() => shell.state === 'IDLE');
      expect(provider.calls).toHaveLength(2);
      const records = shell.trace.read().filter((record) => record.kind === 'run_budget');
      expect(records[1].maxTokensPerRun).toBe(1_000 + grant);
    } finally {
      await shell.stop();
    }
  });

  test('a budget exactly equal to the limit is allowed, on both axes', async () => {
    const turnsDir = makeTempDir();
    const turnsProvider = new ScriptedProvider([
      { text: 'reading', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }] },
      { text: 'done at the limit', toolCalls: [] },
    ]);
    const turnsShell = cageShell(turnsDir, turnsProvider, { maxTurnsPerRun: 2, maxTokensPerRun: 10_000, toolWhitelist: ['read'] });
    await turnsShell.start();
    try {
      const summary = await turnsShell.submit('run two turns exactly');
      expect(summary!.turns).toBe(2);
      expect(summary!.stopReason).toBe('run_complete');
      expect(cageViolations(turnsShell)).toHaveLength(0);
    } finally {
      await turnsShell.stop();
    }

    const tokensDir = makeTempDir();
    const tokensProvider = new ScriptedProvider([{ text: 'at the limit', toolCalls: [], usage: { input: 600, output: 400 } }]);
    const tokensShell = cageShell(tokensDir, tokensProvider, { maxTurnsPerRun: 5, maxTokensPerRun: 1_000, toolWhitelist: null });
    await tokensShell.start();
    try {
      const summary = await tokensShell.submit('run spend exactly the limit');
      expect(summary!.tokens).toBe(1_000);
      expect(summary!.stopReason).toBe('run_complete');
      expect(cageViolations(tokensShell)).toHaveLength(0);
    } finally {
      await tokensShell.stop();
    }
  });

  test('a tool call that pushes the run over budget still runs to completion, then the run pauses', async () => {
    const dir = makeTempDir();
    const workspace = join(dir, 'ws');
    const provider = new ScriptedProvider([
      {
        text: 'working',
        toolCalls: [{ toolCallId: 'c1', toolName: 'bash', input: { command: 'printf overrun-marker-8811 > out.txt' } }],
        usage: { input: 900, output: 200 },
      },
      { text: 'must never be asked for', toolCalls: [] },
    ]);
    const shell = cageShell(dir, provider, { maxTurnsPerRun: 5, maxTokensPerRun: 1_000, toolWhitelist: null });
    await shell.start();
    try {
      const summary = await shell.submit('run spend while a tool is in flight');
      // The overrun is decided at the turn boundary: the tool batch already in flight is not killed
      // half-way, and its side effect is real.
      expect(readFileSync(join(workspace, 'out.txt'), 'utf8')).toBe('overrun-marker-8811');
      expect(summary!.toolResults).toHaveLength(1);
      expect(summary!.toolResults[0].isError).toBe(false);
      expect(summary!.stopReason).toBe('budget_exceeded');
      expect(provider.calls, 'the cage does not ask the model for another turn').toHaveLength(1);
      expect(shell.state).toBe('SUSPENDED');
      const violation = cageViolations(shell).find((record) => record.violation === 'token_budget')!;
      expect(Number(violation.tokens)).toBeGreaterThan(1_000);
      // The turn that overspent is still accounted for: the run ended normally through agent_end.
      const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
      const ledger = shell.kernel.getThreadEvents(`companion-day:${clock.localDate()}`, { projectId: shell.config.projectId, limit: 200 });
      expect(ledger.some((event) => JSON.stringify(event.payload).includes('overrun-marker-8811'))).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('the whitelist vetoes a tool on a steering-injected turn, not only the first one', async () => {
    const dir = makeTempDir();
    const workspace = join(dir, 'ws');
    const provider = new ScriptedProvider([
      { text: 'checking', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }] },
      { text: 'now bash', toolCalls: [{ toolCallId: 'c2', toolName: 'bash', input: { command: 'printf nope > escaped.txt' } }] },
      { text: 'understood', toolCalls: [] },
    ]);
    const shell = cageShell(dir, provider, { maxTurnsPerRun: 6, maxTokensPerRun: 10_000, toolWhitelist: ['read'] });
    await shell.start();
    try {
      let steered = false;
      shell.host.bus.on('tool_execution_end', () => {
        if (steered) return;
        steered = true;
        shell.runtimeInstance!.steer('also try the shell now');
      });
      const summary = await shell.submit('run the long one');
      const bash = summary!.toolResults.find((result) => result.toolName === 'bash')!;
      expect(bash.isError).toBe(true);
      expect(bash.output).toContain('tool_not_in_whitelist');
      expect(existsSync(join(workspace, 'escaped.txt')), 'the veto is before execution').toBe(false);
      expect(summary!.stopReason).toBe('run_complete');
      // Where the line landed, exactly: the request that asked for the tool call did not carry it,
      // the turn right after the tool batch did, and from there it stays in the conversation. (Once
      // appended, steering text is present in every later request, so "call 3 contains it" would say
      // nothing about the timing.)
      const userTexts = (index: number) => provider.calls[index].messages.filter((message) => message.role === 'user').map((message) => message.content);
      expect(userTexts(0)).toEqual(['run the long one']);
      expect(userTexts(1)).toEqual(['run the long one', 'also try the shell now']);
      expect(userTexts(2)).toEqual(['run the long one', 'also try the shell now']);
    } finally {
      await shell.stop();
    }
  });

  test('all three overruns leave the same cage_violation fields', async () => {
    const whitelistDir = makeTempDir();
    const whitelistShell = cageShell(
      whitelistDir,
      new ScriptedProvider([
        { text: 'bash', toolCalls: [{ toolCallId: 'c', toolName: 'bash', input: { command: 'echo x' } }] },
        { text: 'ok', toolCalls: [] },
      ]),
      { maxTurnsPerRun: 5, maxTokensPerRun: 10_000, toolWhitelist: ['read'] },
    );
    const turnDir = makeTempDir();
    const turnShell = cageShell(
      turnDir,
      new ScriptedProvider([{ text: 'looping', toolCalls: [{ toolCallId: 'c', toolName: 'read', input: { path: 'missing.txt' } }] }]),
      { maxTurnsPerRun: 1, maxTokensPerRun: 10_000, toolWhitelist: ['read'] },
    );
    const tokenDir = makeTempDir();
    const tokenShell = cageShell(
      tokenDir,
      new ScriptedProvider([{ text: 'expensive', toolCalls: [], usage: { input: 500_000, output: 1 } }]),
      { maxTurnsPerRun: 5, maxTokensPerRun: 1_000, toolWhitelist: null },
    );
    await whitelistShell.start();
    await turnShell.start();
    await tokenShell.start();
    try {
      await whitelistShell.submit('run bash');
      await turnShell.submit('run the loop');
      await tokenShell.submit('run spend');
      const records = [whitelistShell, turnShell, tokenShell].flatMap(cageViolations);
      expect(new Set(records.map((record) => record.violation))).toEqual(new Set(['tool_whitelist', 'turn_budget', 'token_budget']));
      for (const record of records) {
        expect(typeof record.runId, JSON.stringify(record)).toBe('string');
        expect(String(record.runId)).toStartWith('run-');
        expect(typeof record.reason, JSON.stringify(record)).toBe('string');
        expect(String(record.reason).length).toBeGreaterThan(0);
        // The same four keys on every record, plus exactly one detail field: toolName, turnIndex or
        // tokens. The violation's name lives in `violation` because `kind` is the trace's own field.
        const keys = new Set(Object.keys(record));
        for (const common of ['at', 'kind', 'reason', 'runId', 'violation']) expect(keys.has(common), `${common}: ${JSON.stringify(record)}`).toBe(true);
        expect(['toolName', 'turnIndex', 'tokens'].filter((key) => keys.has(key)), JSON.stringify(record)).toHaveLength(1);
        expect(keys.size, JSON.stringify(record)).toBe(6);
      }
    } finally {
      await whitelistShell.stop();
      await turnShell.stop();
      await tokenShell.stop();
    }
  });
});

describe('the daily token cap (#559)', () => {
  test('an autonomous run is capped even when the day is already over; an owner work run gets one turn, a granted one is exempt', () => {
    const cage = new RunCage({ maxTurnsPerRun: 10, maxTokensPerRun: 100_000, toolWhitelist: null }, undefined, undefined, true, () => ({ spent: 1_000, limit: 1_000 }));
    cage.beginRun('run-autonomous', 'autonomous');
    expect(cage.checkTurn(1)).toMatchObject({ exceeded: true });
    expect(cage.violation).toMatchObject({ violation: 'daily_budget', spent: 1_000, limit: 1_000 });
    cage.beginRun('run-work', 'work');
    expect(cage.checkTurn(1).exceeded).toBe(false);
    expect(cage.addTokens(1).exceeded).toBe(false);
    expect(cage.checkTurn(2)).toMatchObject({ exceeded: true });
    expect(cage.violation).toMatchObject({ violation: 'daily_budget', spent: 1_000, limit: 1_000 });
    cage.beginRun('run-granted', 'work', { tokens: 1, turns: 1 });
    expect(cage.checkTurn(1).exceeded).toBe(false);
    expect(cage.checkTurn(2).exceeded).toBe(false);
    expect(cage.addTokens(1).exceeded).toBe(false);
  });

  test('trips a work run mid-run and names the daily limit in the pause notice', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'first', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }], usage: { input: 500, output: 1 } },
      { text: 'second', toolCalls: [], usage: { input: 600, output: 1 } },
    ]);
    const shell = makeShell(dir, provider, {
      budgets: { maxTurnsPerRun: 10, maxTokensPerRun: 100_000, toolWhitelist: ['read'] },
      workBudget: { maxTurnsPerRun: 10, maxTokensPerRun: 100_000 },
      dailyBudget: { maxTokensPerDay: 1_000 },
    });
    const printed: string[] = [];
    await shell.start();
    try {
      shell.host.bus.on('terminal_print', (event: { text?: string }) => printed.push(String(event.text)));
      const summary = await shell.submit('run spend the day');
      expect(summary!.stopReason).toBe('budget_exceeded');
      expect(summary!.turns).toBe(2);
      expect(summary!.error).toContain('daily_token_budget_exceeded');
      expect(shell.state).toBe('SUSPENDED');
      expect(shell.machine.runtime.suspension?.budget?.violation).toBe('daily_budget');
      expect(printed.some((line) => line.includes('每日 token'))).toBe(true);
      const violation = cageViolations(shell).find((record) => record.violation === 'daily_budget')!;
      expect(Number(violation.spent)).toBe(1_102);
      expect(Number(violation.limit)).toBe(1_000);
      expect(String(violation.reason)).toBe('daily_token_budget_exceeded: 1102 >= 1000 (daily cap)');
    } finally {
      await shell.stop();
    }
  });

  test('trips an autonomous run mid-run', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([{ text: 'idea', toolCalls: [], usage: { input: 1_500, output: 1 } }]);
    const shell = makeShell(dir, provider, {
      budgets: { maxTurnsPerRun: 10, maxTokensPerRun: 100_000, toolWhitelist: null },
      workBudget: { maxTurnsPerRun: 10, maxTokensPerRun: 100_000 },
      dailyBudget: { maxTokensPerDay: 1_000 },
    });
    await shell.start();
    try {
      emerge(shell);
      await shell.tick(new Date('2026-01-01T12:00:00Z').getTime());
      expect(shell.state).toBe('IDLE');
      expect(provider.calls).toHaveLength(1);
      expect(cageViolations(shell).some((record) => record.violation === 'daily_budget')).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('trips even when the work-run budget cage is switched off', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'first', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }], usage: { input: 500, output: 1 } },
      { text: 'second', toolCalls: [], usage: { input: 600, output: 1 } },
    ]);
    const shell = makeShell(dir, provider, {
      budgets: { maxTurnsPerRun: 10, maxTokensPerRun: 100_000, toolWhitelist: ['read'] },
      workBudget: { maxTurnsPerRun: 1, maxTokensPerRun: 1 },
      dailyBudget: { maxTokensPerDay: 1_000 },
      runBudgetEnabled: false,
    });
    await shell.start();
    try {
      const summary = await shell.submit('run spend the day anyway');
      expect(summary!.stopReason).toBe('budget_exceeded');
      expect(summary!.error).toContain('daily_token_budget_exceeded');
      expect(shell.state).toBe('IDLE');
      expect(shell.machine.runtime.suspension).toBeUndefined();
      expect(cageViolations(shell).some((record) => record.violation === 'daily_budget')).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('does not trip while the day is under the cap', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'first', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }], usage: { input: 400, output: 1 } },
      { text: 'second', toolCalls: [], usage: { input: 500, output: 1 } },
    ]);
    const shell = makeShell(dir, provider, {
      budgets: { maxTurnsPerRun: 10, maxTokensPerRun: 100_000, toolWhitelist: ['read'] },
      workBudget: { maxTurnsPerRun: 10, maxTokensPerRun: 100_000 },
      dailyBudget: { maxTokensPerDay: 1_000 },
    });
    await shell.start();
    try {
      const summary = await shell.submit('run stay under');
      expect(summary!.stopReason).toBe('run_complete');
      expect(cageViolations(shell).some((record) => record.violation === 'daily_budget')).toBe(false);
    } finally {
      await shell.stop();
    }
  });
});
