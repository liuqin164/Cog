import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    const four = [1, 2, 3, 4].map((index) => ({ id: `c${index}`, text: `t${index}`, reason: 'r', source: 'ledger' }));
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

function makeShellForNight() {
  const night = Date.UTC(2026, 11, 14, 23, 0);
  const dir = makeTempDir('proactivity-night-');
  const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {}, { now: () => night });
  const events: any[] = [];
  let source = 'ledger';
  const install = () => { (shell as unknown as { emergence: unknown }).emergence = { decide: () => ({ candidates: [{ id: `night-${source}`, text: '夜里的事', reason: 'test', source, sourceRefs: [{ eventId: `evt-${source}` }] }], suppressed: [] }) }; };
  return { shell, events, night, install, setCandidate: (next: string) => { source = next; } };
}
