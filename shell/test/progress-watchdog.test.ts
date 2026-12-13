import { describe, expect, test } from 'bun:test';
import type { ModelCompletionInput, ModelProvider, ModelTurn } from '../src/state/agent-loop.ts';
import {
  PROGRESS_FIRST_MS, PROGRESS_INTERVAL_MS, WATCHDOG_STOP_MS,
} from '../src/progress-watchdog.ts';
import { ScriptedProvider, makeShell, makeTempDir, recordEvents, waitUntil } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };

class GatedProvider implements ModelProvider {
  readonly name = 'gated';
  readonly model = 'gated/test';
  private readonly pending: Array<(turn: ModelTurn) => void> = [];

  complete(input: ModelCompletionInput): Promise<ModelTurn> {
    return new Promise((resolve) => {
      const answer = (turn: ModelTurn) => {
        const index = this.pending.indexOf(answer);
        if (index >= 0) this.pending.splice(index, 1);
        resolve(turn);
      };
      this.pending.push(answer);
      input.signal.addEventListener('abort', () => answer({ text: '', toolCalls: [], stopReason: 'aborted', error: 'aborted' }), { once: true });
    });
  }

  get waiting(): number {
    return this.pending.length;
  }

  answer(turn: ModelTurn): void {
    const next = this.pending.shift();
    if (!next) throw new Error('no pending model call');
    next(turn);
  }
}

function fakeClock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
}

const READ = { toolCallId: 'read-1', toolName: 'read', input: { path: 'notes.txt' } };

describe('progress watchdog', () => {
  test('long runs get templated progress lines at the throttle, not per turn', async () => {
    const clock = fakeClock();
    const provider = new GatedProvider();
    const shell = makeShell(makeTempDir('watchdog-lines-'), provider, { dream: NO_DREAM }, { now: clock.now });
    await shell.start();
    const notices = recordEvents(shell.host.bus, ['companion_notice']);
    const progress = () => notices.filter((event) => typeof event.payload.text === 'string' && event.payload.text.startsWith('进展：'));
    try {
      const run = shell.submit('run a long task', 'telegram:42');
      await waitUntil(() => provider.waiting === 1);
      provider.answer({ text: 'working on it', toolCalls: [READ] });
      await waitUntil(() => provider.waiting === 1);
      clock.advance(PROGRESS_FIRST_MS - 1_000);
      shell.progressWatchdog.tick();
      expect(progress()).toHaveLength(0);
      clock.advance(1_000);
      shell.progressWatchdog.tick();
      expect(progress()).toHaveLength(1);
      expect(progress()[0].payload.text).toMatch(/^进展：第 2 回合，已跑 3 分钟；当前等待模型；最近工具 read /);
      clock.advance(PROGRESS_INTERVAL_MS - 1_000);
      shell.progressWatchdog.tick();
      expect(progress()).toHaveLength(1);
      clock.advance(1_000);
      shell.progressWatchdog.tick();
      expect(progress()).toHaveLength(2);
      provider.answer({ text: 'finished', toolCalls: [] });
      const summary = await run;
      expect(summary?.stopReason).toBe('run_complete');
      expect(shell.trace.read().filter((record) => record.kind === 'progress_line')).toHaveLength(2);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a silent spinning run is warned, then stopped through normal settlement', async () => {
    const clock = fakeClock();
    const provider = new GatedProvider();
    const shell = makeShell(makeTempDir('watchdog-stop-'), provider, { dream: NO_DREAM }, { now: clock.now });
    await shell.start();
    const notices = recordEvents(shell.host.bus, ['companion_notice']);
    const progress = () => notices.filter((event) => typeof event.payload.text === 'string' && event.payload.text.startsWith('进展：'));
    const stops = () => notices.filter((event) => typeof event.payload.text === 'string' && event.payload.text.includes('看门狗已停止本轮'));
    try {
      const run = shell.submit('run a silent spin', 'web');
      await waitUntil(() => provider.waiting === 1);
      const activeRunId = shell.machine.activeRunId!;
      provider.answer({ text: '', toolCalls: [READ] });
      await waitUntil(() => provider.waiting === 1);
      clock.advance(PROGRESS_FIRST_MS);
      shell.progressWatchdog.tick();
      expect(progress()).toHaveLength(1);
      expect(progress()[0].payload.text).toContain('进展：');
      expect(shell.trace.read().some((record) => record.kind === 'progress_line' && record.forced === true)).toBe(true);
      clock.advance(WATCHDOG_STOP_MS - PROGRESS_FIRST_MS);
      shell.progressWatchdog.tick();
      const table = (shell.progressWatchdog as unknown as { runs: Map<string, unknown> }).runs;
      expect(table.has(activeRunId)).toBe(false);
      const summary = await run;
      expect(summary?.stopReason).toBe('run_aborted');
      expect(shell.state).toBe('IDLE');
      expect(stops()).toHaveLength(1);
      const records = shell.trace.read();
      expect(records.some((record) => record.kind === 'progress_watchdog_stop')).toBe(true);
      expect(records.some((record) => record.kind === 'run_abort_requested' && record.reason === 'watchdog:no_user_visible_output')).toBe(true);
      expect(records.find((record) => record.kind === 'run_settled' && record.runId === summary!.runId)).toMatchObject({
        exitClass: 'kill',
        stopReason: 'run_aborted',
      });
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a legitimately long run with work output is never stopped', async () => {
    const clock = fakeClock();
    const provider = new GatedProvider();
    const shell = makeShell(makeTempDir('watchdog-productive-'), provider, { dream: NO_DREAM }, { now: clock.now });
    await shell.start();
    const notices = recordEvents(shell.host.bus, ['companion_notice']);
    try {
      const run = shell.submit('run a long productive task', 'telegram:7');
      await waitUntil(() => provider.waiting === 1);
      provider.answer({ text: 'step 1', toolCalls: [READ] });
      for (let step = 2; step <= 6; step += 1) {
        await waitUntil(() => provider.waiting === 1);
        clock.advance(150_000);
        shell.progressWatchdog.tick();
        provider.answer({ text: `step ${step}`, toolCalls: step < 6 ? [READ] : [] });
      }
      const summary = await run;
      expect(summary?.stopReason).toBe('run_complete');
      expect(notices.length).toBeGreaterThan(0);
      expect(notices.length).toBeLessThanOrEqual(Math.ceil((5 * 150_000) / PROGRESS_INTERVAL_MS) + 1);
      const records = shell.trace.read();
      expect(records.some((record) => record.kind === 'progress_watchdog_stop')).toBe(false);
      expect(records.some((record) => record.kind === 'run_settled' && record.stopReason === 'run_aborted')).toBe(false);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a short run emits no progress line and leaves no watchdog action behind', async () => {
    const clock = fakeClock();
    const provider = new GatedProvider();
    const shell = makeShell(makeTempDir('watchdog-short-'), provider, { dream: NO_DREAM }, { now: clock.now });
    await shell.start();
    const notices = recordEvents(shell.host.bus, ['companion_notice']);
    const progress = () => notices.filter((event) => typeof event.payload.text === 'string' && event.payload.text.startsWith('进展：'));
    try {
      const run = shell.submit('run a short task', 'web');
      await waitUntil(() => provider.waiting === 1);
      provider.answer({ text: 'done quickly', toolCalls: [] });
      const summary = await run;
      expect(summary?.stopReason).toBe('run_complete');
      expect(progress()).toHaveLength(0);
      clock.advance(24 * 60 * 60_000);
      shell.progressWatchdog.tick();
      expect(progress()).toHaveLength(0);
      expect(shell.trace.read().some((record) => record.kind === 'progress_line' || record.kind === 'progress_watchdog_stop')).toBe(false);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a settled run leaves the watchdog table', async () => {
    const shell = makeShell(makeTempDir('watchdog-settled-'), new ScriptedProvider([{ text: 'done', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const runId = 'run-watchdog-settled';
      await shell.host.bus.emit('agent_start', { type: 'agent_start' }, { runId });
      const runs = (shell.progressWatchdog as unknown as { runs: Map<string, unknown> }).runs;
      expect(runs.has(runId)).toBe(true);
      await shell.runLoop.settleInterruptedRun(undefined, runId, 'run_aborted', 'test_settle');
      expect(runs.has(runId)).toBe(false);
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
