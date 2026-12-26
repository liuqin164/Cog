import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

test('readOnly recall does not write recall traces or mutate the ledger', async () => {
  const dir = makeTempDir('recall-readonly-');
  const dbPath = join(dir, 'brain.db');
  const kernel = createMemoryKernel({ dbPath, vectorBackend: 'sqlite-vec' });
  const backend = new KernelAgentMemoryBackend(kernel);
  try {
    await backend.rememberTurnWithResult({
      agentId: 'a',
      projectId: 'p',
      sessionId: 's1',
      userText: '交付日期是 2026-03-10。',
      assistantText: '记下了。',
      timestamp: Date.UTC(2026, 0, 1),
      ingestMode: 'raw_archive_only',
    });
    const db = kernel.factStore.getDatabase();
    const fileHash = () => ['brain.db', 'brain.db-wal']
      .map((name) => {
        const path = join(dir, name);
        return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'missing';
      })
      .join(':');
    const traces = () => {
      try {
        return Number((db.query('SELECT COUNT(*) AS c FROM trace_events').get() as { c: number }).c);
      } catch {
        return 0;
      }
    };
    const events = () => Number((db.query("SELECT COUNT(*) AS c FROM memory_events WHERE event_type = 'RAW_EVENT_RECORDED'").get() as { c: number }).c);
    const beforeHash = fileHash();
    const beforeTraces = traces();
    const beforeEvents = events();
    const quiet = backend.recall({ agentId: 'a', projectId: 'p', query: '交付日期', limit: 3, readOnly: true });
    expect(quiet.items.length).toBeGreaterThan(0);
    expect(traces()).toBe(beforeTraces);
    expect(events()).toBe(beforeEvents);
    expect(fileHash()).toBe(beforeHash);
    const normal = backend.recall({ agentId: 'a', projectId: 'p', query: '交付日期', limit: 3 });
    expect(normal.items.length).toBeGreaterThan(0);
    expect(traces()).toBeGreaterThan(beforeTraces);
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
