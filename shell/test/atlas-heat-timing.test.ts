import { expect, test } from 'bun:test';

import type { CompanionShell } from '../src/app.ts';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-06-15T10:00:00+09:00');
const NO_DREAM = { windowStartHour: 0, windowEndHour: 1, runKernelNight: false, maxEpisodes: 5 };

async function seededShell(provider: ScriptedProvider, contextSweetSpot: number) {
  const dir = makeTempDir();
  const shell = makeShell(dir, provider, {
    dream: NO_DREAM,
    projectId: 'p',
    agentId: 'a',
    sessionId: 's',
    contextSweetSpot,
  }, { now: () => NOW });
  await shell.start();
  const old = NOW - 2 * 60 * 60 * 1000;
  for (let index = 1; index <= 4; index += 1) {
    shell.kernel.appendEpisodeMessage({
      projectId: 'p',
      sessionId: `past-${index}`,
      sourceAgent: 'a',
      role: 'user',
      text: `第${index}号归档记录：我们决定把归档保留期定成七年，编号 Alpha${index}，复核窗口在春季。`,
      timestamp: old + index * 1000,
    });
    shell.kernel.appendEpisodeMessage({
      projectId: 'p',
      sessionId: `past-${index}`,
      sourceAgent: 'a',
      role: 'assistant',
      text: `记下了：第${index}号归档保留期七年，编号 Alpha${index}。`,
      timestamp: old + index * 1000 + 500,
    });
  }
  shell.kernel.runMaintenanceTick({ projectId: 'p', now: NOW, atlasRefresh: false });
  shell.kernel.memoryAtlasStore.db.prepare(
    "UPDATE memory_atlas_projection_state SET last_rebuild_at=? WHERE project_id=? AND projection_name='memory_atlas.v2'",
  ).run(NOW - 2 * DAY, 'p');
  return shell;
}

function heatRows(shell: CompanionShell) {
  const activation = shell.kernel.memoryAtlasStore.db.prepare(
    'SELECT node_id, activation, usage_count FROM memory_atlas_activation WHERE project_id=? ORDER BY node_id',
  ).all('p') as Array<{ node_id: string; activation: number; usage_count: number }>;
  const access = shell.kernel.memoryAtlasStore.db.prepare(
    'SELECT node_id, access_kind FROM memory_atlas_access WHERE project_id=? ORDER BY node_id',
  ).all('p') as Array<{ node_id: string; access_kind: string }>;
  return { activation, access };
}

test('automatic recall heats delivered complete Atlas content once after success', async () => {
  const provider = new ScriptedProvider([{ text: 'done', toolCalls: [] }]);
  const shell = await seededShell(provider, 6000);
  try {
    await shell.submit('归档保留期');
    expect(provider.calls).toHaveLength(1);
    const input = JSON.stringify(provider.calls[0]!.messages);
    expect(input).toContain('我们决定把归档保留期定成七年');
    const rows = heatRows(shell);
    expect(rows.activation.length).toBeGreaterThan(0);
    expect(rows.activation.every((row) => row.activation === 1 && row.usage_count === 1)).toBe(true);
    expect(rows.access).toHaveLength(rows.activation.length);
    expect(rows.access.every((row) => row.access_kind === 'recall_hit')).toBe(true);
  } finally {
    await shell.stop();
  }
});

test('budget-trimmed browse-only Atlas content is not heated', async () => {
  const provider = new ScriptedProvider([{ text: 'done', toolCalls: [] }]);
  const shell = await seededShell(provider, 4500);
  try {
    await shell.submit('归档保留期');
    const input = JSON.stringify(provider.calls[0]!.messages);
    expect(input).toContain('[recall: browse-only');
    expect(input).not.toContain('我们决定把归档保留期定成七年');
    expect(input).not.toContain('编号 Alpha');
    expect(heatRows(shell)).toEqual({ activation: [], access: [] });
  } finally {
    await shell.stop();
  }
});

test('failed sends do not heat; successful retry heats once', async () => {
  const failedProvider = new ScriptedProvider([() => { throw new Error('fatal provider failure'); }]);
  const failed = await seededShell(failedProvider, 6000);
  try {
    await failed.submit('归档保留期').catch(() => {});
    expect(failedProvider.calls).toHaveLength(1);
    expect(heatRows(failed)).toEqual({ activation: [], access: [] });
  } finally {
    await failed.stop();
  }
  const retryProvider = new ScriptedProvider([
    () => { throw new Error('connection refused'); },
    { text: 'done', toolCalls: [] },
  ]);
  const retried = await seededShell(retryProvider, 6000);
  try {
    await retried.submit('归档保留期').catch(() => {});
    expect(retryProvider.calls.length).toBeGreaterThanOrEqual(2);
    const rows = heatRows(retried);
    expect(rows.activation.length).toBeGreaterThan(0);
    expect(rows.activation.every((row) => row.activation === 1 && row.usage_count === 1)).toBe(true);
    expect(rows.access).toHaveLength(rows.activation.length);
  } finally {
    await retried.stop();
  }
});

test('aborted sends do not heat', async () => {
  const provider = new ScriptedProvider([{ text: '', toolCalls: [], stopReason: 'aborted' }]);
  const shell = await seededShell(provider, 6000);
  try {
    await shell.submit('归档保留期').catch(() => {});
    expect(provider.calls).toHaveLength(1);
    expect(heatRows(shell)).toEqual({ activation: [], access: [] });
  } finally {
    await shell.stop();
  }
});

test('a second successful provider request in the same run does not heat the same item twice', async () => {
  const provider = new ScriptedProvider([
    { text: '', toolCalls: [{ toolCallId: 'c1', toolName: 'echo', input: {} }] },
    { text: 'done', toolCalls: [] },
  ]);
  const shell = await seededShell(provider, 6000);
  try {
    await shell.submit('归档保留期');
    expect(provider.calls).toHaveLength(2);
    const rows = heatRows(shell);
    expect(rows.activation.length).toBeGreaterThan(0);
    expect(rows.activation.every((row) => row.activation === 1 && row.usage_count === 1)).toBe(true);
    expect(rows.access).toHaveLength(rows.activation.length);
  } finally {
    await shell.stop();
  }
});
