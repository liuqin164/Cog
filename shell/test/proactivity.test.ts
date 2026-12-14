import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProactivityFilter } from '../src/proactivity.ts';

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
  });

  test('an unavailable judge is fail-closed', async () => {
    const filter = new ProactivityFilter({ dataDir: mkdtempSync(join(tmpdir(), 'proactivity-')), judge: async () => undefined });
    expect((await filter.admit([{ id: 'j', text: 'j', reason: 'r', source: 'ledger' }], NOON)).admitted).toHaveLength(0);
    expect((await filter.admit([{ id: 'j2', text: 'j2', reason: 'r', source: 'ledger' }], NOON)).outcomes[0]!.outcome).toBe('judge_unavailable');
  });
});
