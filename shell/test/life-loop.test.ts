import { afterEach, describe, expect, test } from 'bun:test';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NOON = Date.UTC(2026, 11, 14, 3);
const previous = process.env.COG_LIFE_LOOP;

afterEach(() => {
  if (previous === undefined) delete process.env.COG_LIFE_LOOP;
  else process.env.COG_LIFE_LOOP = previous;
});

describe('life loop checklist', () => {
  test('a diary entry is written and a due promise becomes a gated candidate', async () => {
    process.env.COG_LIFE_LOOP = 'on';
    const dir = makeTempDir('life-loop-');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { http: { enabled: true, port: 0, hostname: '127.0.0.1' } }, { now: () => NOON });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: shell.config.sessionId, turnId: 'life-seed', userText: '我今天下午三点交报告', assistantText: '记下了。', timestamp: NOON, ingestMode: 'immediate_compile' });
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: NOON + 1_000 });
      const events: any[] = [];
      shell.host.bus.on('companion_emergence', (event: any) => events.push(event));
      await shell.lifeLoop.tick(NOON);
      expect(shell.lifeLoop.entries(1)[0]).toMatchObject({ item: 'diary' });
      console.log('CL', shell.kernel.commitments.list({ projectId: shell.config.projectId, now: NOON + 30 * 60 * 60_000 + 1, limit: 10 }).map((row) => [row.status, row.dueAt]));
      await shell.lifeLoop.tick(NOON + 30 * 60 * 60_000 + 1);
      expect(shell.lifeLoop.entries(1)[0]!.item).toBe('memory-review');
expect(events).toHaveLength(1);
      expect(shell.trace.read().some((row) => row.kind === 'life_memory_review')).toBe(true);
      expect(shell.lifeLoop.entries(2).every((entry) => typeof entry.tokens === 'number')).toBe(true);
      const view = await (await fetch(`${shell.httpUrl}/observatory/life`)).json() as { entries: Array<{ item: string }> };
      expect(view.entries[0]?.item).toBe('memory-review');
      const page = await (await fetch(`${shell.httpUrl}/observatory/`)).text();
      expect(page).toContain('id="view-life"');
    } finally {
      await shell.stop();
    }
  });

  test('night rotates only diary and notes without clock config', async () => {
    process.env.COG_LIFE_LOOP = 'on';
    const dir = makeTempDir('life-night-');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { timeZone: 'Asia/Tokyo' }, { now: () => Date.UTC(2026, 11, 14, 14) });
    await shell.start();
    try {
      await shell.lifeLoop.tick(Date.UTC(2026, 11, 14, 14));
      await shell.lifeLoop.tick(Date.UTC(2026, 11, 14, 14) + 6 * 60 * 60_000 + 1);
      expect(shell.lifeLoop.entries(2).map((entry) => entry.item)).toEqual(['notes', 'diary']);
    } finally {
      await shell.stop();
    }
  });

  test('a promise already surfaced is not raised again by the memory review', async () => {
    process.env.COG_LIFE_LOOP = 'on';
    const dir = makeTempDir('life-surfaced-');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {}, { now: () => NOON });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: shell.config.sessionId, turnId: 'life-surfaced-seed', userText: '我今天下午三点交报告', assistantText: '记下了。', timestamp: NOON, ingestMode: 'immediate_compile' });
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: NOON + 1_000 });
      expect(shell.kernel.commitments.surfaceDue({ projectId: shell.config.projectId, now: NOON + 2_000 })).toHaveLength(1);
      const events: any[] = [];
      shell.host.bus.on('companion_emergence', (event: any) => events.push(event));
      await shell.lifeLoop.tick(NOON + 1_000);
      await shell.lifeLoop.tick(NOON + 30 * 60 * 60_000 + 1);
      expect(events).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  });

  test('a spent daily budget skips the item and records the skip', async () => {
    process.env.COG_LIFE_LOOP = 'on';
    const dir = makeTempDir('life-budget-');
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'life.json'), JSON.stringify({ lastRunAt: 0, cursor: 0, entries: [], day: '2026-12-14', spent: 400 }));
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {}, { now: () => NOON });
    await shell.start();
    try {
      await shell.lifeLoop.tick(NOON);
      expect(shell.lifeLoop.entries(1)[0]).toMatchObject({ item: 'diary', tokens: 0 });
      expect(shell.lifeLoop.entries(1)[0]!.summary).toContain('预算用完了');
    } finally {
      await shell.stop();
    }
  });
});
