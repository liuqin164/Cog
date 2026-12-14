import { afterEach, describe, expect, test } from 'bun:test';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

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
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {}, { now: () => NOON });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: shell.config.sessionId, turnId: 'life-seed', userText: '我明天下午三点交报告', assistantText: '记下了。', timestamp: NOON, ingestMode: 'immediate_compile' });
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
    } finally {
      await shell.stop();
    }
  });
});
