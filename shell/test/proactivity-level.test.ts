import { describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_PROACTIVITY_LEVEL, ProactivityFilter, PROACTIVITY_LEVELS } from '../src/proactivity.ts';
import { defaultShellConfig, persistProactivityLevel } from '../src/config.ts';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NOON = Date.UTC(2026, 11, 14, 3);
const LATE_EVENING = Date.UTC(2026, 11, 14, 13);

function filter(options: { level?: number } = {}): ProactivityFilter {
  return new ProactivityFilter({ dataDir: makeTempDir('proactivity-level-'), ...options });
}

function candidate(index: number, source = 'ledger') {
  return { id: `c${index}`, text: `t${index}`, reason: 'r', source };
}

describe('proactivity levels', () => {
  test('no level keeps the shipped behavior: three a day, six-hour cooldown, 06:30-21:30', async () => {
    expect(DEFAULT_PROACTIVITY_LEVEL).toBe(2);
    expect(PROACTIVITY_LEVELS[DEFAULT_PROACTIVITY_LEVEL]!.name).toBe('平衡');
    const gate = filter();
    expect((await gate.admit([candidate(1, 'a')], NOON)).admitted).toHaveLength(1);
    const repeat = await gate.admit([candidate(2, 'a')], NOON + 6 * 60_000);
    expect(repeat.outcomes[0]).toMatchObject({ outcome: 'cooldown', detail: '同一来源 6 小时内已送达' });
    expect((await gate.admit([candidate(3, 'b'), candidate(4, 'c')], NOON)).admitted).toHaveLength(2);
    expect(gate.dailyCount(NOON)).toBe(3);
    expect((await gate.admit([candidate(5, 'd')], NOON)).outcomes[0]!.outcome).toBe('budget');
    expect(gate.dailyCount(NOON)).toBe(3);
    expect((await filter().admit([candidate(6)], LATE_EVENING)).outcomes[0]!.outcome).toBe('quiet');
  });

  test('level 0 (never) refuses even an urgent candidate', async () => {
    const gate = filter({ level: 0 });
    const result = await gate.admit([{ ...candidate(1), urgent: true }], NOON);
    expect(result.admitted).toHaveLength(0);
    expect(result.outcomes[0]!.outcome).toBe('off');
    expect(gate.dailyCount(NOON)).toBe(0);
  });

  test('level 1 (quiet) allows one a day and goes quiet after 19:00 local', async () => {
    const gate = filter({ level: 1 });
    const first = await gate.admit([candidate(1, 'a')], NOON);
    expect(first.admitted).toHaveLength(1);
    const second = await gate.admit([candidate(2, 'b')], NOON);
    expect(second.outcomes[0]!.outcome).toBe('budget');
    expect(gate.dailyCount(NOON)).toBe(1);
    const evening = filter({ level: 1 });
    expect((await evening.admit([candidate(3)], LATE_EVENING)).outcomes[0]!.outcome).toBe('quiet');
  });

  test('level 4 (clingy) speaks in the late evening and cools down in half an hour', async () => {
    const gate = filter({ level: 4 });
    const first = await gate.admit([candidate(1)], LATE_EVENING);
    expect(first.admitted).toHaveLength(1);
    const tooSoon = await gate.admit([candidate(2)], LATE_EVENING + 10 * 60_000);
    expect(tooSoon.outcomes[0]).toMatchObject({ outcome: 'cooldown', detail: '同一来源 30 分钟内已送达' });
    const later = await gate.admit([candidate(3)], LATE_EVENING + 31 * 60_000);
    expect(later.admitted).toHaveLength(1);
    const defaultGate = filter();
    expect((await defaultGate.admit([candidate(4)], LATE_EVENING)).outcomes[0]!.outcome).toBe('quiet');
  });

  test('each level carries its own tone line for the system prompt', () => {
    const lines = PROACTIVITY_LEVELS.map((profile) => profile.line);
    expect(new Set(lines).size).toBe(PROACTIVITY_LEVELS.length);
    expect(filter({ level: 0 }).line()).toContain('不主动开口');
    expect(filter({ level: 4 }).line()).toContain('轻轻说一句');
  });
});

describe('proactivity level persistence', () => {
  test('the level lands in budgets.json as the shell config and survives a fresh config read', () => {
    const dir = makeTempDir('proactivity-persist-');
    persistProactivityLevel(dir, 3);
    const budgets = JSON.parse(readFileSync(join(dir, 'budgets.json'), 'utf8')) as { proactivityLevel: number };
    expect(budgets.proactivityLevel).toBe(3);
    expect(defaultShellConfig({ dataDir: dir }).proactivityLevel).toBe(3);
    mkdirSync(join(dir, 'nested'), { recursive: true });
    writeFileSync(join(dir, 'budgets.json'), JSON.stringify({ proactivityLevel: 9 }));
    expect(() => defaultShellConfig({ dataDir: dir })).toThrow('proactivityLevel');
  });

  test('a failed persist keeps the old level in memory and reports it', async () => {
    const shell = makeShell(makeTempDir('proactivity-persist-fail-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      writeFileSync(join(shell.config.dataDir, 'budgets.json'), '{ not json');
      const reply = await shell.runCommand('proactivity', '4');
      expect(reply.text).toContain('没改成');
      expect(shell.config.proactivityLevel).toBe(DEFAULT_PROACTIVITY_LEVEL);
      expect(shell.proactivity.level).toBe(DEFAULT_PROACTIVITY_LEVEL);
      expect(reply.text).toContain(PROACTIVITY_LEVELS[DEFAULT_PROACTIVITY_LEVEL]!.line);
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'proactivity_level_persist_failed', level: 4 }));
    } finally {
      await shell.stop();
    }
  });

  test('/proactivity switches the live filter and a restarted shell reads the saved level', async () => {
    const dir = makeTempDir('proactivity-shell-');
    const dataDir = join(dir, 'data');
    const first = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dataDir, dbPath: join(dataDir, 'memory.sqlite') });
    await first.start();
    try {
      expect(first.proactivity.level).toBe(DEFAULT_PROACTIVITY_LEVEL);
      const receipt = await first.runCommand('proactivity', '4');
      expect(receipt.text).toBe(PROACTIVITY_LEVELS[4]!.line);
      expect(first.proactivity.level).toBe(4);
      expect(first.systemPrompt()).toContain('主动性档位：粘人');
      expect(first.trace.read()).toContainEqual(expect.objectContaining({ kind: 'proactivity_level_switch', level: 4 }));
      expect(JSON.parse(readFileSync(join(dataDir, 'budgets.json'), 'utf8')).proactivityLevel).toBe(4);
    } finally {
      await first.stop();
    }
    const second = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dataDir, dbPath: join(dataDir, 'memory.sqlite') });
    await second.start();
    try {
      expect(second.proactivity.level).toBe(4);
    } finally {
      await second.stop();
    }
  });
});

test('at the same late-evening tick, level 0 stays silent and level 4 speaks', async () => {
  const evening = Date.UTC(2026, 11, 14, 13);
  const run = async (level: number): Promise<number> => {
    const dir = makeTempDir(`proactivity-level-${level}-`);
    const events: unknown[] = [];
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { proactivityLevel: level }, { now: () => evening });
    await shell.start();
    shell.host.bus.on('companion_emergence', (event: any) => events.push(event));
    (shell as unknown as { emergence: unknown }).emergence = {
      decide: () => ({ candidates: [{ id: `late-${level}`, text: '夜里想说话', reason: 'test', source: 'wake-intention', sourceRefs: [{ eventId: `evt-${level}` }] }], suppressed: [] }),
    };
    try {
      await shell.tick(evening);
    } finally {
      await shell.stop();
    }
    return events.length;
  };
  expect(await run(0)).toBe(0);
  expect(await run(4)).toBe(1);
});
