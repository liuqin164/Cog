import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { AGENT_ID, DAY_MS, EVAL_DAYS, EVAL_START, PROJECT_ID, buildTurns } from '../eval/extraction-recall/corpus.ts';

interface RegressionCase {
  id: string;
  kind: string;
  query: string;
  goldTurnIds: string[];
  expectedAny?: string[][];
  forbidden?: string[];
}

function compact(value: string): string {
  return value.replace(/\s+/gu, '').toLowerCase();
}

test('recorded recall failures and corrected queries stay fixed', async () => {
  const file = JSON.parse(readFileSync(join(import.meta.dir, '..', 'eval', 'extraction-recall', 'regressions.json'), 'utf8')) as { cases: RegressionCase[] };
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
  const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT_ID });
  try {
    const turns = buildTurns();
    const byDay = new Map<number, typeof turns>();
    for (const turn of turns) {
      const list = byDay.get(turn.day) ?? [];
      list.push(turn);
      byDay.set(turn.day, list);
    }
    const eventByTurn = new Map<string, string>();
    let sequence = 0;
    for (let day = 0; day < EVAL_DAYS; day += 1) {
      for (const turn of byDay.get(day) ?? []) {
        const occurredAt = EVAL_START + day * DAY_MS + sequence * 3 * 60_000;
        sequence += 1;
        const result = await backend.rememberTurnWithResult({
          agentId: AGENT_ID,
          projectId: PROJECT_ID,
          sessionId: `day-${day}`,
          threadId: `day-${day}`,
          userText: turn.text,
          assistantText: turn.assistantText ?? '嗯。',
          timestamp: occurredAt,
          timeZone: 'UTC',
          projectTimeZone: 'UTC',
          ingestMode: 'selective_compile',
        });
        eventByTurn.set(turn.id, result.rawEventIds[0]!);
      }
    }
    const finalTime = EVAL_START + (EVAL_DAYS - 1) * DAY_MS + 23 * 3_600_000;
    await kernel.extractStructuredMemories({ projectId: PROJECT_ID, now: finalTime });
    kernel.commitments.compile({ projectId: PROJECT_ID, now: finalTime });
    kernel.rebuildMemoryAtlas({ projectId: PROJECT_ID });
    const failures: string[] = [];
    for (const entry of file.cases) {
      if (!entry.query) continue;
      const gold = new Set(entry.goldTurnIds.map((turnId) => eventByTurn.get(turnId)).filter((eventId): eventId is string => Boolean(eventId)));
      const recalled = backend.recall({
        agentId: AGENT_ID,
        projectId: PROJECT_ID,
        query: entry.query,
        limit: 8,
        candidateBudget: 512,
        now: finalTime,
        timeZone: 'UTC',
        localDateNow: '2028-04-03',
      });
      const eventIds = recalled.items.map((item) => item.sourceAnchor?.eventId).filter((eventId): eventId is string => Boolean(eventId));
      if (!entry.refusal && gold.size > 0 && !eventIds.some((eventId) => gold.has(eventId))) {
        failures.push(`${entry.id}: missing gold event`);
      }
      const staleText = compact(recalled.items.filter((item) => {
        const eventId = item.sourceAnchor?.eventId;
        return !eventId || !gold.has(eventId);
      }).map((item) => item.text).join('\n'));
      const leaked = (entry.forbidden ?? []).filter((token) => staleText.includes(compact(token)));
      if (leaked.length > 0) failures.push(`${entry.id}: leaked ${leaked.join(',')}`);
      if (entry.refusal) continue;
      const contextText = compact(recalled.items.map((item) => item.text).join('\n'));
      const missingGroups = (entry.expectedAny ?? []).filter((group) => !group.some((alternative) => contextText.includes(compact(alternative))));
      if (missingGroups.length > 0) failures.push(`${entry.id}: missing ${missingGroups.map((group) => group.join('|')).join(',')}`);
    }
    expect(failures).toEqual([]);
  } finally {
    kernel.close();
  }
}, 30_000);
