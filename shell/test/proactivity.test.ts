import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import type { SurfacingSource } from 'cogmem';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CompanionShell } from '../src/app.ts';
import { ProactivityFilter } from '../src/proactivity.ts';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NOON = Date.UTC(2026, 11, 14, 3);
const NIGHT = Date.UTC(2026, 11, 14, 15);

describe('proactivity filter', () => {
  test('repeats are dropped', async () => {
    const filter = new ProactivityFilter({ dataDir: mkdtempSync(join(tmpdir(), 'proactivity-')) });
    const candidate = { id: 'a', text: '提醒', reason: 'due', source: 'ledger' };
    expect((await filter.admit([candidate], NOON)).admitted).toHaveLength(1);
    expect((await filter.admit([candidate], NOON + 1_000)).outcomes[0]!.outcome).toBe('duplicate');
  });

  test('quiet hours drop normal and admit urgent', async () => {
    const filter = new ProactivityFilter({ dataDir: mkdtempSync(join(tmpdir(), 'proactivity-')) });
    expect((await filter.admit([{ id: 'n', text: 'n', reason: 'r', source: 'ledger' }], NIGHT)).outcomes[0]!.outcome).toBe('quiet');
    expect((await filter.admit([{ id: 'u', text: 'u', reason: 'r', source: 'ledger', urgent: true }], NIGHT)).admitted).toHaveLength(1);
  });

  test('the daily limit merges into one summary', async () => {
    const filter = new ProactivityFilter({ dataDir: mkdtempSync(join(tmpdir(), 'proactivity-')) });
    const four = [1, 2, 3, 4].map((index) => ({ id: `c${index}`, text: `t${index}`, reason: 'r', source: ['ledger', 'commitment', 'wake-intention', 'intention'][index - 1]! }));
    const result = await filter.admit(four, NOON);
    expect(result.admitted).toHaveLength(4);
    expect(result.admitted.at(-1)!.source).toBe('proactivity-summary');
    expect(filter.dailyCount(NOON)).toBe(3);
    expect(filter.dailyCount(NOON + 24 * 60 * 60_000)).toBe(0);
  });

  test('two ignored candidates degrade the source', async () => {
    const filter = new ProactivityFilter({ dataDir: mkdtempSync(join(tmpdir(), 'proactivity-')) });
    filter.markIgnored('ignored-id');
    filter.markIgnored('ignored-id');
    expect((await filter.admit([{ id: 'ignored-id', text: 'x', reason: 'r', source: 'ledger' }], NOON)).outcomes[0]!.outcome).toBe('degraded');
  });

  test('two ignores on different candidates degrade that source only', async () => {
    const filter = new ProactivityFilter({ dataDir: mkdtempSync(join(tmpdir(), 'proactivity-')) });
    const source = 'commitment';
    await filter.admit([{ id: 'one', text: '一', reason: 'r', source, urgent: true }], NOON);
    filter.markIgnored('one');
    await filter.admit([{ id: 'two', text: '二', reason: 'r', source, urgent: true }], NOON);
    filter.markIgnored('two');
    const third = await filter.admit([{ id: 'three', text: '三', reason: 'r', source, urgent: true }], NOON);
    expect(third.outcomes[0]).toMatchObject({ outcome: 'degraded', detail: '同一来源已忽略两次' });
    const other = await filter.admit([{ id: 'other', text: '别', reason: 'r', source: 'ledger' }], NOON);
    expect(other.outcomes[0]!.outcome).toBe('delivered');
  });

  test('a sent source cools down six hours but urgent messages pass', async () => {
    const filter = new ProactivityFilter({ dataDir: mkdtempSync(join(tmpdir(), 'proactivity-')) });
    await filter.admit([{ id: 'co1', text: '一', reason: 'r', source: 'ledger' }], NOON);
    const cooled = await filter.admit([{ id: 'co2', text: '二', reason: 'r', source: 'ledger' }], NOON + 3_600_000);
    expect(cooled.outcomes[0]).toMatchObject({ outcome: 'cooldown', detail: '同一来源 6 小时内已送达' });
    const urgent = await filter.admit([{ id: 'co3', text: '急', reason: 'r', source: 'ledger', urgent: true }], NOON + 3_600_000);
    expect(urgent.outcomes[0]!.outcome).toBe('delivered');
    const later = await filter.admit([{ id: 'co4', text: '四', reason: 'r', source: 'ledger' }], NOON + 7 * 3_600_000);
    expect(later.outcomes[0]!.outcome).toBe('delivered');
  });

  test('an unavailable judge is fail-closed', async () => {
    const filter = new ProactivityFilter({ dataDir: mkdtempSync(join(tmpdir(), 'proactivity-')), judge: async () => undefined });
    expect((await filter.admit([{ id: 'j', text: 'j', reason: 'r', source: 'ledger' }], NOON)).admitted).toHaveLength(0);
    expect((await filter.admit([{ id: 'j2', text: 'j2', reason: 'r', source: 'ledger' }], NOON)).outcomes[0]!.outcome).toBe('judge_unavailable');
  });
});


test('night shell drops an ordinary candidate and delivers an urgent one', async () => {
  const first = makeShellForNight();
  await first.shell.start();
  first.install();
  try {
    first.shell.host.bus.on('companion_emergence', (event: any) => first.events.push(event));
    first.setCandidate('ledger');
    await first.shell.tick(first.night);
    expect(first.events).toHaveLength(0);
    first.setCandidate('wake-intention');
    await first.shell.tick(first.night + 1_000);
    expect(first.events).toHaveLength(1);
  } finally {
    await first.shell.stop();
  }
});

test('the daily limit summary delivers through the real resident tick', async () => {
  const day = Date.UTC(2026, 11, 16, 12, 0);
  const dir = makeTempDir('proactivity-summary-');
  const clock = { now: day };
  const shell = makeShell(dir, new ScriptedProvider([{ text: '提醒你一下。', toolCalls: [] }]), { dream: { windowStartHour: 22, windowEndHour: 23, runKernelNight: false, maxEpisodes: 5 }, idleWakeIntervalMs: 24 * 60 * 60_000 }, { now: () => clock.now });
  const events: unknown[] = [];
  shell.host.bus.on('companion_emergence', (event: unknown) => events.push(event));
  await shell.start();
  try {
    await deliverDailyLimitSummary(shell, day, clock);
    const summaryId = 'surfacing:proactivity-summary:2026-12-16';
    const trace = shell.trace.read();
    expect(events).toContainEqual(expect.objectContaining({ id: summaryId, text: '今天还有 1 条事项想告诉你。', strength: 'incidental' }));
    expect(trace).toContainEqual(expect.objectContaining({ kind: 'emergence_run', id: summaryId, ok: true }));
    expect(trace.some((record) => record.kind === 'surfacing_delivery_failed')).toBe(false);
    expect(shell.backend.surfacingPending({ projectId: shell.config.projectId })).toContainEqual(expect.objectContaining({ candidateId: summaryId, type: 'proactivity-summary' }));
  } finally {
    await shell.stop();
  }
});

test('a stopped ledger source does not stop the daily limit summary', async () => {
  const day = Date.UTC(2026, 11, 16, 12, 0);
  const dir = makeTempDir('proactivity-summary-ledger-stop-');
  const clock = { now: day };
  const shell = makeShell(dir, new ScriptedProvider([{ text: '提醒你一下。', toolCalls: [] }]), { dream: { windowStartHour: 22, windowEndHour: 23, runKernelNight: false, maxEpisodes: 5 }, idleWakeIntervalMs: 24 * 60 * 60_000 }, { now: () => clock.now });
  const events: unknown[] = [];
  shell.host.bus.on('companion_emergence', (event: unknown) => events.push(event));
  await shell.start();
  try {
    shell.backend.recordSurfacingFeedback({ projectId: shell.config.projectId, candidateId: 'surfacing:ledger:stopped-probe', outcome: 'stopped', now: day });
    await deliverDailyLimitSummary(shell, day, clock);
    const summaryId = 'surfacing:proactivity-summary:2026-12-16';
    const state = shell.backend.surfacingFeedbackState({ projectId: shell.config.projectId, now: clock.now });
    expect(state.stoppedTypes).toEqual(['ledger']);
    expect(state.types.find((entry) => entry.type === 'proactivity-summary')).toMatchObject({ stopped: false, ignoredCount: 0, level: 0 });
    expect(events).toContainEqual(expect.objectContaining({ id: summaryId, text: '今天还有 1 条事项想告诉你。', strength: 'incidental' }));
    expect(shell.backend.surfacingPending({ projectId: shell.config.projectId })).toContainEqual(expect.objectContaining({ candidateId: summaryId, type: 'proactivity-summary' }));
  } finally {
    await shell.stop();
  }
});

async function deliverDailyLimitSummary(shell: CompanionShell, day: number, clock: { now: number }): Promise<void> {
  const due = day + 3 * 60 * 60_000;
  const texts = [
    '我 3 小时后把红色雨伞的照片发你',
    '我 3 小时后把蓝色笔记本带给你',
    '我 3 小时后把绿色杯子送到你桌上',
    '我 3 小时后把黄色钥匙交给你',
  ];
  for (const [index, text] of texts.entries()) {
    await shell.backend.rememberTurnWithResult({
      agentId: shell.config.agentId,
      projectId: shell.config.projectId,
      sessionId: shell.config.sessionId,
      threadId: 'proactivity-summary',
      turnId: `proactivity-summary-${index}`,
      userText: text,
      assistantText: '记下了。',
      timestamp: day + index,
      ingestMode: 'immediate_compile',
    });
    clock.now = due + 1_000 + index * 3 * 60_000;
    await shell.tick(clock.now);
  }
}

test('the resident tick still rejects an unknown surfacing source', async () => {
  const noon = Date.UTC(2026, 11, 14, 12, 0);
  const dir = makeTempDir('proactivity-unknown-source-');
  const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {}, { now: () => noon });
  await shell.start();
  shell.emergence = {
    decide: () => ({ candidates: [{ id: 'surfacing:bogus:1', text: 'x', reason: 'test', source: 'bogus' as SurfacingSource, sourceRefs: [{ eventId: 'evt-1' }] }], suppressed: [] }),
  };
  try {
    await expect(shell.tick(noon)).rejects.toThrow('invalid_delivery_candidate');
  } finally {
    await shell.stop();
  }
});

function makeShellForNight() {
  const night = Date.UTC(2026, 11, 14, 23, 0);
  const dir = makeTempDir('proactivity-night-');
  const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {}, { now: () => night });
  const events: any[] = [];
  let source = 'ledger';
  const install = () => { (shell as unknown as { emergence: unknown }).emergence = { decide: () => ({ candidates: [{ id: `night-${source}`, text: '夜里的事', reason: 'test', source, sourceRefs: [{ eventId: `evt-${source}` }] }], suppressed: [] }) }; };
  return { shell, events, night, install, setCandidate: (next: string) => { source = next; } };
}
