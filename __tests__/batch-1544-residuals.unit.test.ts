import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMemoryKernel } from '../src/factory.js';
import { GoalBook } from '../src/goal/GoalBook.js';
import { recognizeCommitments } from '../src/commitment/CommitmentRecognition.js';
import { makeTempDir } from './helpers/tmp.js';

const NOW = Date.UTC(2027, 4, 17, 3, 0, 0);

test('future reporting acknowledgement does not become a duplicate promise while reminders still do', () => {
  const report = recognizeCommitments({ text: '明天我会把合同寄给客户后告诉你。', role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' });
  expect(report).toEqual([]);
  const reminder = recognizeCommitments({ text: '明天上午九点提醒我给客户寄合同。', role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' });
  expect(reminder).toHaveLength(1);
  expect(reminder[0]!.owner).toBe('user');
});

test('remaining amount with a new date creates its own user commitment', () => {
  const signals = recognizeCommitments({ text: '我先还了4000块，剩下的6000下周五前还。', role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' });
  expect(signals).toHaveLength(1);
  expect(signals[0]!.owner).toBe('user');
  expect(signals[0]!.content).toContain('剩下的6000');
  expect(signals[0]!.dueAt).toBe(Date.parse('2027-05-28T09:00:00Z'));
  const jieqing = recognizeCommitments({ text: '我先结了五千块，剩下的一万下周五前结清。', role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' });
  expect(jieqing).toHaveLength(1);
  expect(jieqing[0]!.owner).toBe('user');
  expect(jieqing[0]!.content).toContain('剩下的一万');
  expect(jieqing[0]!.dueAt).toBe(Date.parse('2027-05-28T09:00:00Z'));
});

test('completion dated before the promise was opened stays pending', () => {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo' });
  const projectId = 'past-completion';
  try {
    const append = (text: string, at: number) => kernel.recordRawEvent({ projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: at, sourceId: 'test' });
    append('我明天把报告交给领导。', NOW);
    kernel.commitments.compile({ projectId, now: NOW });
    append('昨天我已经把报告交给领导了。', NOW + 60_000);
    kernel.commitments.compile({ projectId, now: NOW + 60_000 });
    const rows = kernel.commitments.list({ projectId, now: NOW + 60_000, limit: 10 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('pending');
  } finally {
    kernel.close();
  }
});

test('reported completion by someone else never closes the owner promise', () => {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo' });
  const projectId = 'reported-completion';
  try {
    const append = (text: string, at: number) => kernel.recordRawEvent({ projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: at, sourceId: 'test' });
    append('我周四前把报销单交给财务。', NOW);
    kernel.commitments.compile({ projectId, now: NOW });
    append('小周说我已经把报销单交给财务了。', NOW + 60_000);
    kernel.commitments.compile({ projectId, now: NOW + 60_000 });
    expect(kernel.commitments.list({ projectId, now: NOW + 60_000, limit: 10 })[0]!.status).toBe('pending');
  } finally {
    kernel.close();
  }
});

test('late exclusion removes commitments, procedures, goal progress, episode derivatives, and atlas documents', () => {
  const dbPath = join(makeTempDir('excluded-derived-'), 'memory.sqlite');
  const kernel = createMemoryKernel({ dbPath, projectTimeZone: 'Asia/Tokyo' });
  const projectId = 'excluded-derived';
  try {
    const user = kernel.recordRawEvent({ projectId, workspaceId: projectId, threadId: 't', sessionId: 's', turnId: 'u1', turnSeq: 1, role: 'user', content: '10分钟后提醒我核对珊瑚阁暗号。', eventOrdinal: 0, occurredAt: NOW, sourceId: 'test' });
    kernel.commitments.compile({ projectId, now: NOW });
    expect(kernel.commitments.list({ projectId, now: NOW, limit: 10 }).some((row) => row.content.includes('珊瑚阁'))).toBe(true);
    kernel.eventStore.setMemoryExcluded(user.eventId, true);
    expect(kernel.commitments.list({ projectId, now: NOW, limit: 10 }).some((row) => row.content.includes('珊瑚阁'))).toBe(false);

    const task = kernel.recordTaskEvent({ projectId, workspaceId: projectId, threadId: 't', sessionId: 's', turnId: 'u2', turnSeq: 2, content: '交付珊瑚阁方案。', taskId: 'task-1', title: '珊瑚阁方案交付', occurredAt: NOW + 1, metadata: { procedure: { domain: '客户交付', key: '珊瑚阁方案', title: '珊瑚阁方案交付', steps: ['核对珊瑚阁暗号', '把方案交给客户'], checklist: true } } });
    kernel.procedures.compile({ projectId, now: NOW + 1 });
    expect(kernel.procedures.entries({ projectId }).some((entry) => entry.title.includes('珊瑚阁'))).toBe(true);
    kernel.eventStore.setMemoryExcluded(task.eventId, true);
    expect(kernel.procedures.entries({ projectId }).some((entry) => entry.title.includes('珊瑚阁'))).toBe(false);
    kernel.procedures.compile({ projectId, now: NOW + 2 });
    expect(kernel.procedures.entries({ projectId })).toEqual([]);

    const goals = new GoalBook(kernel.eventStore);
    const goal = goals.open({ projectId, objective: '整理珊瑚阁暗号档案', criteria: '档案归档', now: NOW });
    const progress = goals.progress({ projectId, goalId: goal.goalId, note: '已核对珊瑚阁暗号并整理档案', now: NOW + 1 });
    const progressEventId = progress.progress.at(-1)!.eventId;
    kernel.eventStore.setMemoryExcluded(progressEventId, true);
    expect(new GoalBook(kernel.eventStore).get(projectId, goal.goalId)?.progress ?? []).toEqual([]);

    const db = kernel.eventStore.getDatabase();
    db.prepare("INSERT INTO memory_episodes (episode_id, project_id, session_id, episode_type, status, importance, summary, start_event_id, end_event_id, event_count, started_at, updated_at, semantic_summary_json, topic_path) VALUES (?, ?, ?, 'topic', 'sealed', 0.5, ?, ?, ?, 1, ?, ?, ?, ?)").run('ep-1', projectId, 's', 'user: 珊瑚阁暗号', user.eventId, user.eventId, NOW, NOW, JSON.stringify({ userPosition: '珊瑚阁暗号', evidenceEventIds: [user.eventId] }), '珊瑚阁');
    db.prepare("INSERT INTO memory_episode_events (episode_id, event_id, position, relation, confidence, created_at) VALUES (?, ?, 0, 'continues', 1, ?)").run('ep-1', user.eventId, NOW);
    db.prepare("INSERT INTO memory_atlas_documents (node_id, project_id, node_type, source_id, label, summary, confidence, support_count, status, occurred_at, evidence_event_ids_json, metadata_json, updated_at) VALUES (?, ?, 'episode', 'ep-1', ?, ?, 0.5, 1, 'active', ?, ?, ?, ?)").run('episode:ep-1', projectId, '珊瑚阁方案交付', '珊瑚阁方案交付摘要', NOW, JSON.stringify([user.eventId]), JSON.stringify({ displayTitle: '珊瑚阁方案交付' }), NOW);
    kernel.eventStore.setMemoryExcluded(user.eventId, true);
    const episode = db.query("SELECT summary, semantic_summary_json, topic_path FROM memory_episodes WHERE episode_id='ep-1'").get() as { summary: string; semantic_summary_json: string | null; topic_path: string | null };
    expect(episode.summary).toContain('[redacted]');
    expect(episode.summary).not.toContain('珊瑚阁暗号');
    expect(episode.semantic_summary_json).toBeNull();
    expect(episode.topic_path).toBeNull();
    expect(db.query("SELECT COUNT(*) AS c FROM memory_atlas_documents WHERE node_id='episode:ep-1'").get()).toEqual({ c: 0 });
  } finally {
    kernel.close();
  }
});

test('future restatement of an open promise does not add a duplicate row', () => {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo' });
  const projectId = 'future-restatement';
  try {
    const append = (text: string, at: number) => kernel.recordRawEvent({ projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: at, sourceId: 'test' });
    append('我周五前把合同寄给客户。', NOW);
    kernel.commitments.compile({ projectId, now: NOW });
    append('明天我会把合同寄给客户。', NOW + 60_000);
    kernel.commitments.compile({ projectId, now: NOW + 60_000 });
    const rows = kernel.commitments.list({ projectId, now: NOW + 60_000, limit: 10 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.content).toBe('我周五前把合同寄给客户');
  } finally {
    kernel.close();
  }
});

test('dream curator receives no late-excluded raw event content', async () => {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo' });
  const projectId = 'dream-excluded';
  try {
    const event = kernel.recordRawEvent({ projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', content: '别记这个：珊瑚阁暗号。', occurredAt: NOW, sourceId: 'test' });
    kernel.eventStore.setMemoryExcluded(event.eventId, true);
    const result = await (kernel as unknown as { runDreamCurator(options: unknown): Promise<{ candidateCount: number; processedEventCount: number }> }).runDreamCurator({ projectId, eventIds: [event.eventId], now: NOW + 1 });
    expect(result.candidateCount).toBe(0);
    expect(result.processedEventCount).toBe(0);
  } finally {
    kernel.close();
  }
});

test('remainder owned by another person is not emitted as owner user promise', () => {
  for (const text of ['剩下的部分由小周下周五前交。', '剩下的钱由小王明天还。']) {
    const signals = recognizeCommitments({ text, role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' });
    expect(signals.some((signal) => signal.owner === 'user')).toBe(false);
  }
});

test('yesterday completion is accepted when the promise was opened the previous local day', () => {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo' });
  const projectId = 'yesterday-completion';
  try {
    const append = (text: string, at: number) => kernel.recordRawEvent({ projectId, workspaceId: projectId, threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: at, sourceId: 'test' });
    const openedAt = Date.UTC(2027, 4, 16, 12, 0, 0);
    append('我明天把报告交给领导。', openedAt);
    kernel.commitments.compile({ projectId, now: openedAt });
    const later = Date.UTC(2027, 4, 17, 3, 0, 0);
    append('昨天我已经把报告交给领导了。', later);
    kernel.commitments.compile({ projectId, now: later });
    expect(kernel.commitments.list({ projectId, now: later, limit: 10 })[0]!.status).toBe('completed');
  } finally {
    kernel.close();
  }
});
