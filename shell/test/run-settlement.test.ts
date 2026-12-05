import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { CompanionShell } from '../src/app.ts';
import { CheckpointStore, emptyCheckpoint } from '../src/state/checkpoint.ts';
import type { TraceRecord } from '../src/trace.ts';
import { ScriptedProvider, makeShell, makeTempDir, seedOpenAssignment } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };

function settled(shell: CompanionShell): TraceRecord {
  return shell.trace.read().find((record) => record.kind === 'run_settled')!;
}

function expectNoQueuedContinuation(shell: CompanionShell): void {
  expect((shell.machine.runtime.inboundQueue ?? []).filter((entry) => entry.status === 'queued')).toEqual([]);
  expect(shell.machine.runtime.pendingSteering ?? []).toEqual([]);
  expect(shell.machine.runtime.pendingFollowUps ?? []).toEqual([]);
}

describe('run settlement', () => {
  test('a normal end settles with the assistant message as its closing state', async () => {
    const shell = makeShell(makeTempDir('settle-normal-'), new ScriptedProvider([{ text: 'the answer', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const summary = await shell.submit('hello');
      expect(summary?.stopReason).toBe('run_complete');
      expect(shell.state).toBe('IDLE');
      expect(settled(shell)).toMatchObject({
        runId: summary!.runId,
        exitClass: 'normal',
        stopReason: 'run_complete',
        emitted: true,
        closing: 'assistant_message',
        pendingInbound: 0,
        pendingSteering: 0,
        pendingFollowUps: 0,
      });
      expectNoQueuedContinuation(shell);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a budget stop settles with the day notice and no suspension', async () => {
    const shell = makeShell(makeTempDir('settle-budget-'), new ScriptedProvider([
      { text: 'spent', toolCalls: [], usage: { input: 150, output: 1 } },
    ]), { dream: NO_DREAM, dailyBudget: { maxTokensPerDay: 100 }, runBudgetEnabled: false });
    await shell.start();
    try {
      const summary = await shell.submit('spend the day');
      expect(summary?.stopReason).toBe('budget_exceeded');
      expect(shell.state).toBe('IDLE');
      expect(shell.machine.runtime.suspension).toBeUndefined();
      expect(settled(shell)).toMatchObject({
        exitClass: 'budget',
        stopReason: 'budget_exceeded',
        emitted: true,
        closing: 'daily_budget_notice',
      });
      expectNoQueuedContinuation(shell);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a no-progress stop settles with a notice and a retained offer, not a queued run', async () => {
    const shell = makeShell(makeTempDir('settle-idle-'), new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }] },
    ]), { dream: NO_DREAM, maxIdleTurns: 2 });
    await shell.start();
    try {
      seedOpenAssignment(shell, 'ping');
      const summary = await shell.submit('run ping');
      expect(summary?.stopReason).toBe('run_error');
      expect(summary?.error).toContain('no_progress');
      expect(settled(shell)).toMatchObject({
        exitClass: 'idle',
        stopReason: 'run_error',
        emitted: true,
        closing: 'terminal_notice',
      });
      expect(shell.machine.runtime.openAssignment?.lastRunId).toBe(summary!.runId);
      expect(shell.currentProposals().some((proposal) => proposal.command === 'continue')).toBe(false);
      expectNoQueuedContinuation(shell);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a provider run_error settles and is said on both faces', async () => {
    const shell = makeShell(makeTempDir('settle-error-'), new ScriptedProvider([
      { text: '', toolCalls: [], stopReason: 'error', error: 'invalid_request_error: bad request' },
    ]), { dream: NO_DREAM });
    await shell.start();
    try {
      const summary = await shell.submit('fail once');
      expect(summary?.stopReason).toBe('run_error');
      expect(shell.state).toBe('IDLE');
      expect(settled(shell)).toMatchObject({
        exitClass: 'error',
        stopReason: 'run_error',
        emitted: true,
        closing: 'terminal_notice',
      });
      expectNoQueuedContinuation(shell);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a failure thrown out of the run engine still settles through the same record', async () => {
    const shell = makeShell(makeTempDir('settle-throw-'), new ScriptedProvider([{ text: 'unused', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const runtime = (shell as unknown as { runtime: { run: (...args: unknown[]) => Promise<unknown> } }).runtime;
      runtime.run = async () => {
        throw new Error('runtime unreachable');
      };
      await expect(shell.submit('do work')).rejects.toThrow('runtime unreachable');
      expect(shell.state).toBe('IDLE');
      expect(settled(shell)).toMatchObject({
        exitClass: 'error',
        stopReason: 'run_error',
        emitted: true,
        closing: 'terminal_notice',
      });
      expectNoQueuedContinuation(shell);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a question suspension settles with the paused run and no pending question', async () => {
    const shell = makeShell(makeTempDir('settle-question-'), new ScriptedProvider([
      { text: 'I need a decision', toolCalls: [{ toolCallId: 'q1', toolName: 'ask_user', input: { question: '用 A 还是 B？' } }] },
      { text: 'waiting for the answer', toolCalls: [] },
    ]), { dream: NO_DREAM });
    await shell.start();
    try {
      const summary = await shell.submit('choose a branch');
      expect(summary?.stopReason).toBe('run_complete');
      expect(shell.state).toBe('SUSPENDED');
      expect(shell.pendingQuestion).toBeUndefined();
      expect(shell.machine.runtime.suspension?.kind).toBe('question');
      expect(settled(shell)).toMatchObject({
        exitClass: 'suspension',
        stopReason: 'run_complete',
        emitted: true,
        closing: 'suspension_status',
      });
      expectNoQueuedContinuation(shell);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a killed RUNNING checkpoint settles recorded-not-emittable on the next start', async () => {
    const dir = makeTempDir('settle-kill-');
    const now = Date.now();
    new CheckpointStore(join(dir, 'data')).save({
      ...emptyCheckpoint(now),
      state: 'RUNNING',
      activeRunId: 'run-killed',
    });
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'next run', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      expect(shell.state).toBe('IDLE');
      expect(settled(shell)).toMatchObject({
        runId: 'run-killed',
        exitClass: 'kill',
        stopReason: 'run_aborted',
        dispatch: 'recovered_run',
        emitted: false,
        notEmittedReason: 'process_killed:RUNNING',
      });
      expectNoQueuedContinuation(shell);
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
