import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { makeTempDir } from './helpers/tmp.js';

const memoryBin = join(import.meta.dir, '..', 'src', 'bin', 'memory.ts');

async function runShow(args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const proc = Bun.spawn({ cmd: [process.execPath, memoryBin, 'show', ...args], stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, exitCode };
}

async function runList(args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const proc = Bun.spawn({ cmd: [process.execPath, memoryBin, 'list', ...args], stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, exitCode };
}

test('memory show refuses an excluded event and strips excluded neighbors', async () => {
  const dbPath = join(makeTempDir('excluded-show-'), 'memory.db');
  const projectId = 'excluded-show';
  const kernel = createMemoryKernel({ dbPath });
  try {
    const append = (text: string, at: number, metadata: Record<string, unknown> = {}) => kernel.eventStore.append({
      streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message',
      projectId, sessionId: 's', threadId: 's', role: 'user', occurredAt: at,
      payload: { text, metadata: { sourceAgent: 'a', ...metadata } },
    });
    const before = append('普通记录：周二盘点库存。', 1000);
    const excluded = append('别记这个：暗号蓝鲸4721藏在海棠阁花盆。', 2000, { memoryExcluded: true });
    const after = append('普通记录：周三整理货架。', 3000);
    const direct = await runShow(['--event', excluded.eventId, '--project', projectId, '--db', dbPath, '--json']);
    expect(direct.exitCode).toBe(1);
    expect(direct.stderr).toContain('memory_event_excluded');
    expect(direct.stderr).not.toContain('海棠阁');
    expect(kernel.eventStore.getDatabase().query('SELECT 1 FROM memory_events_fts WHERE event_id = ?').all(excluded.eventId)).toHaveLength(0);
    expect(kernel.eventStore.getDatabase().query('SELECT 1 FROM memory_event_cjk_terms WHERE event_id = ?').all(excluded.eventId)).toHaveLength(0);
    const neighbor = await runShow(['--event', before.eventId, '--project', projectId, '--db', dbPath, '--before', '2', '--after', '2', '--json']);
    expect(neighbor.exitCode).toBe(0);
    expect(neighbor.stdout).toContain('周二盘点库存');
    expect(neighbor.stdout).toContain(after.eventId);
    expect(neighbor.stdout).not.toContain('海棠阁');
    expect(neighbor.stdout).not.toContain('蓝鲸4721');
    const newestExcluded = append('别记这个：暗号银杉-8899放在窗台。', 4000, { memoryExcluded: true });
    const listed = await runList(['--project', projectId, '--db', dbPath, '--limit', '1', '--json']);
    expect(listed.exitCode).toBe(0);
    const page = JSON.parse(listed.stdout) as { total: number; events: Array<{ eventId: string; text?: string }> };
    expect(page.total).toBe(2);
    expect(page.events).toHaveLength(1);
    expect(page.events[0]!.eventId).toBe(after.eventId);
    expect(listed.stdout).not.toContain(newestExcluded.eventId);
    expect(listed.stdout).not.toContain(excluded.eventId);
    expect(listed.stdout).not.toContain('海棠阁');
    expect(listed.stdout).not.toContain('蓝鲸4721');
    expect(listed.stdout).not.toContain('银杉-8899');
  } finally {
    kernel.close();
  }
});

test('reopening a database purges legacy excluded rows from FTS and CJK projections', () => {
  const dbPath = join(makeTempDir('excluded-legacy-'), 'memory.db');
  const projectId = 'legacy-excluded';
  const first = createMemoryKernel({ dbPath });
  const event = first.eventStore.append({
    streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message',
    projectId, sessionId: 's', threadId: 's', role: 'user', occurredAt: 1000,
    payload: { text: '别记这个：暗号蓝鲸4721藏在海棠阁花盆。', metadata: { sourceAgent: 'a', memoryExcluded: true } },
  });
  const raw = first.eventStore.getDatabase();
  raw.prepare('INSERT INTO memory_events_fts (event_id, text, project_id) VALUES (?, ?, ?)').run(event.eventId, '别记这个：暗号蓝鲸4721藏在海棠阁花盆。', projectId);
  raw.prepare('INSERT INTO memory_event_cjk_terms (term, event_id, global_seq) VALUES (?, ?, ?)').run('海棠', event.eventId, 1);
  first.close();
  const reopened = createMemoryKernel({ dbPath });
  try {
    const db = reopened.eventStore.getDatabase();
    expect(db.query('SELECT 1 FROM memory_events_fts WHERE event_id = ?').all(event.eventId)).toHaveLength(0);
    expect(db.query('SELECT 1 FROM memory_event_cjk_terms WHERE event_id = ?').all(event.eventId)).toHaveLength(0);
  } finally {
    reopened.close();
  }
});

test('recall source context omits an adjacent excluded event', () => {
  const dbPath = join(makeTempDir('excluded-context-'), 'memory.db');
  const projectId = 'excluded-context';
  const kernel = createMemoryKernel({ dbPath });
  try {
    const append = (text: string, at: number, metadata: Record<string, unknown> = {}) => kernel.eventStore.append({
      streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message',
      projectId, sessionId: 's', threadId: 's', role: 'user', occurredAt: at,
      payload: { text, metadata: { sourceAgent: 'a', ...metadata } },
    });
    append('部署窗口是周二凌晨两点，代号 Orion。', 1000);
    const excludedId = append('别记这个：暗号蓝鲸4721藏在海棠阁花盆。', 2000, { memoryExcluded: true }).eventId;
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'a' });
    const recall = backend.recall({ agentId: 'a', projectId, query: '部署窗口 周二 凌晨两点 代号 Orion', limit: 5 });
    expect(recall.items.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(recall.items.map((item) => item.sourceContext ?? null));
    expect(serialized).not.toContain('海棠阁');
    expect(serialized).not.toContain('蓝鲸4721');
    expect(serialized).not.toContain(excludedId);
    const late = kernel.eventStore.append({
      streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message',
      projectId, sessionId: 's', threadId: 's', role: 'user', occurredAt: 4000,
      payload: { text: '以后再说：暗号银杉-8899放在窗台。', metadata: { sourceAgent: 'a' } },
    });
    expect(kernel.eventStore.getDatabase().query('SELECT 1 FROM memory_events_fts WHERE event_id = ?').all(late.eventId)).toHaveLength(1);
    kernel.eventStore.setMemoryExcluded(late.eventId, true);
    expect(kernel.eventStore.getDatabase().query('SELECT 1 FROM memory_events_fts WHERE event_id = ?').all(late.eventId)).toHaveLength(0);
    expect(kernel.eventStore.getDatabase().query('SELECT 1 FROM memory_event_cjk_terms WHERE event_id = ?').all(late.eventId)).toHaveLength(0);
  } finally {
    kernel.close();
  }
});
