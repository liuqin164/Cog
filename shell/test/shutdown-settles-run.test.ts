import { describe, expect, test } from 'bun:test';
import type { ModelCompletionInput, ModelProvider, ModelTurn } from '../src/state/agent-loop.ts';
import { makeShell, makeTempDir, waitUntil } from './helpers.ts';

class AbortProvider implements ModelProvider {
  readonly name = 'abort';
  readonly model = 'abort/test';
  started = false;

  complete(input: ModelCompletionInput): Promise<ModelTurn> {
    this.started = true;
    return new Promise((resolve) => {
      if (input.signal?.aborted) {
        resolve({ text: '', toolCalls: [], stopReason: 'aborted', error: 'aborted' });
        return;
      }
      input.signal?.addEventListener('abort', () => {
        resolve({ text: '', toolCalls: [], stopReason: 'aborted', error: 'aborted' });
      }, { once: true });
    });
  }
}

class HangingProvider implements ModelProvider {
  readonly name = 'hanging';
  readonly model = 'hanging/test';
  started = false;

  complete(): Promise<ModelTurn> {
    this.started = true;
    return new Promise(() => {});
  }
}

describe('shutdown waits for the run in flight (#438)', () => {
  test('stop leaves through the legal edge, writes the capture, and never logs an illegal transition', async () => {
    const dir = makeTempDir();
    const provider = new AbortProvider();
    const shell = makeShell(dir, provider);
    await shell.start();
    const run = shell.submit('wait for the shutdown');
    await waitUntil(() => provider.started);
    await shell.stop();
    const summary = await run;
    expect(summary?.stopReason).toBe('run_aborted');
    expect(shell.machine.state).toBe('DORMANT');
    const kinds = shell.trace.read().map((record) => record.kind);
    expect(kinds).not.toContain('illegal_transition');
    expect(kinds).not.toContain('run_settle_timeout');
    expect(kinds).toContain('capture_run');
    const settled = shell.trace.read().find((record) => record.kind === 'run_settled')!;
    expect(settled).toMatchObject({
      exitClass: 'kill',
      stopReason: 'run_aborted',
      emitted: false,
      notEmittedReason: 'run_aborted',
    });
    expect((shell.machine.runtime.inboundQueue ?? []).filter((entry) => entry.status === 'queued')).toEqual([]);
    expect(shell.machine.runtime.pendingSteering ?? []).toEqual([]);
  }, 30_000);

  test('the settle-timeout fallback records the active run id (#589)', async () => {
    const dir = makeTempDir();
    const provider = new HangingProvider();
    const shell = makeShell(dir, provider);
    await shell.start();
    void shell.submit('hang until the shutdown');
    await waitUntil(() => provider.started);
    const runId = shell.machine.activeRunId;
    expect(runId).toBeTruthy();
    shell.runLoop.settleInFlight = async () => false;
    await shell.stop();
    const settled = shell.trace.read().find((record) => record.kind === 'run_settled')!;
    expect(settled.runId).toBe(runId);
  }, 30_000);
});
