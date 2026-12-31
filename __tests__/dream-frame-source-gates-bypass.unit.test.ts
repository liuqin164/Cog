import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { readPriorContext } from '../src/engine/PriorContext.js';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'source-gates-bypass';
const HOST_DATE = '2026-05-01';
const HOST_TIME = Date.UTC(2026, 4, 1, 12);
const NEXT_DATE = '2026-05-02';
const NEXT_TIME = Date.UTC(2026, 4, 2, 12);
const FUTURE_LABEL = '2026-10-15 前';
const FUTURE_TIME = Date.UTC(2026, 9, 15, 0);

function createKernel(prefix: string): { dir: string; kernel: MemoryKernel } {
  const dir = makeTempDir(`cogmem-source-bypass-${prefix}-`);
  return { dir, kernel: createMemoryKernel({ dbPath: join(dir, 'memory.db'), vectorBackend: 'sqlite-vec', projectTimeZone: 'UTC' }) };
}

async function seedEpisode(kernel: MemoryKernel, prefix: string, userText: string, assistantText: string, timestamp: number): Promise<{ episodeId: string; ids: string[] }> {
  const backend = new KernelAgentMemoryBackend(kernel);
  const sessionId = `${prefix}-s1`;
  await backend.rememberTurnWithResult({
    agentId: 'tester', projectId: PROJECT, sessionId,
    userText, assistantText, ingestMode: 'raw_then_dream', timestamp,
  });
  const episode = kernel.listEpisodes({ projectId: PROJECT }).find((item) => item.sessionId === sessionId);
  if (!episode) throw new Error(`missing_episode:${sessionId}`);
  kernel.sealEpisode(episode.episodeId, { mode: 'hard', reason: 'test', now: timestamp + 1_000 });
  const ids = kernel.listEpisodeEventLinks(episode.episodeId).map((link) => link.eventId);
  return { episodeId: episode.episodeId, ids };
}

interface FrameSpec {
  title: string;
  summary: string;
  marker: string;
  episodeKind?: string;
  temporalReferences?: (ids: string[]) => Array<Record<string, unknown>>;
  extraNodes?: (ids: string[]) => Array<Record<string, unknown>>;
  extraRelations?: (ids: string[]) => Array<Record<string, unknown>>;
  overrides?: Record<string, unknown>;
}

function frameForPrompt(parsed: Record<string, unknown>, spec: FrameSpec): Record<string, unknown> {
  const events = Array.isArray(parsed.events) ? parsed.events as Array<{ eventId?: string }> : [];
  const ids = events.map((event) => event.eventId).filter((id): id is string => typeof id === 'string');
  return {
    schemaVersion: 'memory_frame.v1',
    frameId: 'raw-frame',
    projectId: parsed.projectId,
    episodeId: parsed.episodeId,
    title: spec.title,
    summary: spec.summary,
    episodeKind: spec.episodeKind ?? 'discussion',
    nodes: [
      { frameNodeId: 'episode', dimension: 'episode', label: 'episode', confidence: 0.9, evidenceEventIds: ids },
      { frameNodeId: 'project', dimension: 'project', label: parsed.projectId, confidence: 0.9, evidenceEventIds: ids },
      { frameNodeId: 'event', dimension: 'event', label: 'sample-event', confidence: 0.9, evidenceEventIds: ids },
      { frameNodeId: 'object', dimension: 'object', label: spec.marker, confidence: 0.9, evidenceEventIds: ids },
      ...(spec.extraNodes?.(ids) ?? []),
    ],
    relations: [
      { sourceFrameNodeId: 'episode', relationType: 'PART_OF_PROJECT', targetFrameNodeId: 'project', confidence: 0.9, evidenceEventIds: ids },
      { sourceFrameNodeId: 'event', relationType: 'INVOLVES', targetFrameNodeId: 'object', confidence: 0.9, evidenceEventIds: ids },
      ...(spec.extraRelations?.(ids) ?? []),
    ],
    temporalReferences: spec.temporalReferences?.(ids) ?? [],
    stateTransitions: [],
    confidence: 0.9,
    evidenceEventIds: ids,
    processor: { promptVersion: 'test', generatedAt: 0 },
    ...(spec.overrides ?? {}),
  };
}

async function recordFrame(kernel: MemoryKernel, episode: { episodeId: string; ids: string[] }, spec: FrameSpec, now = 5_000) {
  const run = await kernel.runDreamCurator({
    projectId: PROJECT,
    sourceEpisodeId: episode.episodeId,
    sourceEpisodeEventIds: episode.ids,
    eventIds: episode.ids,
    limit: 100,
    mode: 'candidate',
    dreamMode: 'micro',
    now,
    generateText: async (_system, user) => {
      const parsed = JSON.parse(user) as Record<string, unknown>;
      if (parsed.schemaVersion !== 'memory_frame.v1') return '{}';
      return JSON.stringify(frameForPrompt(parsed, spec));
    },
  });
  const frameId = run.frameIds?.at(-1);
  return { run, frameId, stored: frameId ? kernel.memoryFrameStore.get(frameId) : null };
}

async function captureCuratorPriorContext(kernel: MemoryKernel, eventId: string, now: number): Promise<string> {
  let prompt = '';
  await kernel.runDreamCurator({
    projectId: PROJECT,
    eventIds: [eventId],
    limit: 10,
    mode: 'candidate',
    dreamMode: 'normal',
    now,
    generateText: async (_system, user) => {
      const parsed = JSON.parse(user) as Record<string, unknown>;
      prompt = String(parsed.priorContext ?? '');
      return '{}';
    },
  });
  return prompt;
}

test('real Dream Atlas omits model time nodes and OCCURRED_ON while preserving raw frame text and host recorded-date retrieval', async () => {
  const { dir, kernel } = createKernel('model-time');
  try {
    const episode = await seedEpisode(kernel, 'model-time', '发布窗口 2026-05-01 已记录。', '已记录。', HOST_TIME);
    const recorded = await recordFrame(kernel, episode, {
      title: '发布窗口',
      summary: '模型时间节点测试',
      marker: 'model-time-probe',
      extraNodes: (ids) => [{
        frameNodeId: 'model-time', dimension: 'time', label: FUTURE_LABEL, aliases: ['future-plan-alias'],
        confidence: 0.9, evidenceEventIds: ids,
      }],
      extraRelations: (ids) => [
        { sourceFrameNodeId: 'event', relationType: 'OCCURRED_ON', targetFrameNodeId: 'model-time', confidence: 0.9, evidenceEventIds: ids },
        { sourceFrameNodeId: 'episode', relationType: 'OCCURRED_ON', targetFrameNodeId: 'model-time', confidence: 0.9, evidenceEventIds: ids },
      ],
      overrides: { semanticCompleteness: 'full', needsReview: false, publishStatus: 'active' },
    });
    expect(recorded.run.semanticProcessorError).toBeUndefined();
    expect(recorded.frameId).toBeDefined();
    expect(recorded.stored?.nodes.find((node) => node.frameNodeId === 'model-time')?.label).toBe(FUTURE_LABEL);
    expect(recorded.stored?.relations.filter((relation) => relation.relationType === 'OCCURRED_ON')).toHaveLength(2);
    kernel.memoryFrameStore.publishStaged([recorded.frameId!], 6_000);
    kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    const db = kernel.factStore.getDatabase();
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_documents WHERE project_id=? AND node_type='time' AND label LIKE '%2026-10-15%'`).get(PROJECT)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_aliases WHERE project_id=? AND (normalized_alias LIKE '%2026-10-15%' OR alias='future-plan-alias')`).get(PROJECT)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_supports WHERE source_type='frame' AND source_id=? AND payload_json LIKE '%2026-10-15%'`).get(recorded.frameId!)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_edges WHERE project_id=? AND relation_type='OCCURRED_ON' AND target_type='time' AND target_id LIKE '%2026-10-15%'`).get(PROJECT)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_edge_supports WHERE support_source_type='frame' AND support_source_id=? AND edge_id IN (SELECT edge_id FROM memory_edges WHERE project_id=? AND relation_type='OCCURRED_ON' AND target_type='time' AND target_id LIKE '%2026-10-15%')`).get(recorded.frameId!, PROJECT)).toEqual({ count: 0 });
    const hostNode = kernel.memoryAtlasStore.getNode(`time:${PROJECT}:${HOST_DATE}`, PROJECT);
    expect(hostNode).toMatchObject({ nodeType: 'time', label: HOST_DATE });
    const rawEvent = kernel.eventStore.getEvent(episode.ids[0])!;
    const rawDoc = db.prepare(`SELECT label,occurred_at,metadata_json FROM memory_atlas_documents WHERE project_id=? AND node_id=?`).get(PROJECT, `raw_event:${episode.ids[0]}`) as { label: string; occurred_at: number; metadata_json: string };
    expect(rawDoc.label).toContain(HOST_DATE);
    expect(rawDoc.occurred_at).toBe(rawEvent.occurredAt);
    expect(JSON.parse(rawDoc.metadata_json)).toMatchObject({ localDate: HOST_DATE });
    const hostEdgeCount = db.prepare(`SELECT COUNT(*) AS count FROM memory_edges WHERE project_id=? AND source_type='episode' AND source_id=? AND relation_type='OCCURRED_ON' AND target_type='time' AND target_id=?`).get(PROJECT, episode.episodeId, HOST_DATE) as { count?: number };
    expect(Number(hostEdgeCount?.count ?? 0)).toBeGreaterThan(0);
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real Dream Atlas groups multi-day temporal evidence per source date and preserves host raw-event dates', async () => {
  const { dir, kernel } = createKernel('multi-day');
  try {
    const first = kernel.eventStore.append({
      eventId: 'multi-day-1', streamId: 'multi-day-thread', streamType: 'thread', eventType: 'MESSAGE', rawEventType: 'message',
      projectId: PROJECT, sessionId: 'multi-day-session', threadId: 'multi-day-thread', role: 'user', occurredAt: HOST_TIME,
      localDate: HOST_DATE, payload: { text: '发布窗口 第一天记录。' },
    });
    const second = kernel.eventStore.append({
      eventId: 'multi-day-2', streamId: 'multi-day-thread', streamType: 'thread', eventType: 'MESSAGE', rawEventType: 'message',
      projectId: PROJECT, sessionId: 'multi-day-session', threadId: 'multi-day-thread', role: 'user', occurredAt: NEXT_TIME,
      localDate: NEXT_DATE, payload: { text: '发布窗口 第二天记录。' },
    });
    const episode = kernel.episodeStore.createEpisode({
      projectId: PROJECT, sessionId: 'multi-day-session', conversationThreadId: 'multi-day-thread', episodeType: 'discussion',
      importance: 0.5, eventId: first.eventId, globalSeq: first.globalSeq, occurredAt: first.occurredAt,
    });
    for (const event of [first, second]) kernel.episodeStore.appendEvent({
      episodeId: episode.episodeId, eventId: event.eventId, relation: 'primary', confidence: 1,
      globalSeq: event.globalSeq, occurredAt: event.occurredAt,
    });
    kernel.factStore.getDatabase().prepare(`UPDATE memory_episodes SET status='active' WHERE episode_id=?`).run(episode.episodeId);
    const recorded = await recordFrame(kernel, { episodeId: episode.episodeId, ids: [first.eventId, second.eventId] }, {
      title: '发布窗口 多日记录',
      summary: '多日来源日期分组',
      marker: 'multi-day-probe',
      temporalReferences: (ids) => [{
        label: FUTURE_LABEL, occurredAt: FUTURE_TIME, confidence: 0.8, evidenceEventIds: ids,
      }],
      overrides: { semanticCompleteness: 'full', needsReview: false, publishStatus: 'active' },
    });
    expect(recorded.run.semanticProcessorError).toBeUndefined();
    expect(recorded.frameId).toBeDefined();
    expect(recorded.stored?.temporalReferences[0]?.label).toBe(FUTURE_LABEL);
    kernel.memoryFrameStore.publishStaged([recorded.frameId!], 6_000);
    kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    const db = kernel.factStore.getDatabase();
    const day1 = `time:${PROJECT}:${HOST_DATE}`;
    const day2 = `time:${PROJECT}:${NEXT_DATE}`;
    expect(kernel.memoryAtlasStore.getNode(day1, PROJECT)).toMatchObject({ nodeType: 'time', label: HOST_DATE });
    expect(kernel.memoryAtlasStore.getNode(day2, PROJECT)).toMatchObject({ nodeType: 'time', label: NEXT_DATE });
    const supportRows = db.prepare(`SELECT node_id,evidence_event_ids_json,payload_json FROM memory_atlas_supports WHERE source_type='frame' AND source_id=? AND node_id IN (?,?) ORDER BY node_id`).all(recorded.frameId!, day1, day2) as Array<{ node_id: string; evidence_event_ids_json: string; payload_json: string }>;
    expect(supportRows.map((row) => {
      const payload = JSON.parse(row.payload_json);
      return { nodeId: row.node_id, evidence: JSON.parse(row.evidence_event_ids_json), occurredAt: typeof payload === 'object' && payload !== null && 'occurredAt' in payload ? payload.occurredAt : null };
    })).toEqual([
      { nodeId: day1, evidence: [first.eventId], occurredAt: first.occurredAt },
      { nodeId: day2, evidence: [second.eventId], occurredAt: second.occurredAt },
    ]);
    const rawEdges = db.prepare(`SELECT source_id,target_id,evidence_event_ids_json FROM memory_edges WHERE project_id=? AND source_type='raw_event' AND relation_type='OCCURRED_ON' AND target_type='time' ORDER BY source_id`).all(PROJECT) as Array<{ source_id: string; target_id: string; evidence_event_ids_json: string }>;
    expect(rawEdges.map((row) => ({ sourceId: row.source_id, targetId: row.target_id, evidence: JSON.parse(row.evidence_event_ids_json) }))).toEqual([
      { sourceId: first.eventId, targetId: HOST_DATE, evidence: [first.eventId] },
      { sourceId: second.eventId, targetId: NEXT_DATE, evidence: [second.eventId] },
    ]);
    const periodSupports = db.prepare(`
      SELECT e.source_id AS day,s.evidence_event_ids_json AS evidence
      FROM memory_edge_supports s JOIN memory_edges e ON e.edge_id=s.edge_id
      WHERE s.support_source_type='frame' AND s.support_source_id=? AND e.relation_type='OCCURRED_IN'
        AND e.source_type='time' AND e.target_type='time' AND e.target_id='2026-05'
      ORDER BY e.source_id
    `).all(recorded.frameId!) as Array<{ day: string; evidence: string }>;
    expect(periodSupports.map((row) => ({ day: row.day, evidence: JSON.parse(row.evidence) }))).toEqual([
      { day: HOST_DATE, evidence: [first.eventId] },
      { day: NEXT_DATE, evidence: [second.eventId] },
    ]);
    const rawDocs = db.prepare(`SELECT node_id,label,occurred_at,metadata_json FROM memory_atlas_documents WHERE project_id=? AND node_type='raw_event' AND node_id IN (?,?) ORDER BY node_id`).all(PROJECT, `raw_event:${first.eventId}`, `raw_event:${second.eventId}`) as Array<{ node_id: string; label: string; occurred_at: number; metadata_json: string }>;
    expect(rawDocs.map((row) => ({ id: row.node_id, label: row.label, occurredAt: row.occurred_at, localDate: JSON.parse(row.metadata_json).localDate }))).toEqual([
      { id: `raw_event:${first.eventId}`, label: expect.stringContaining(HOST_DATE), occurredAt: first.occurredAt, localDate: HOST_DATE },
      { id: `raw_event:${second.eventId}`, label: expect.stringContaining(NEXT_DATE), occurredAt: second.occurredAt, localDate: NEXT_DATE },
    ]);
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_documents WHERE project_id=? AND node_type='time' AND (label LIKE '%2026-10-15%' OR occurred_at=?)`).get(PROJECT, FUTURE_TIME)).toEqual({ count: 0 });
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PriorContext validates active frame dependencies against live eligible project sources and excludes query-excluded frames from curator prompts', async () => {
  const { dir, kernel } = createKernel('prior-live');
  try {
    const episode = await seedEpisode(kernel, 'prior-live', '发布窗口 基础来源。', '确认来源。', HOST_TIME);
    const marker = 'derived-gate-marker';
    const recorded = await recordFrame(kernel, episode, {
      title: '发布窗口 derived-gate-marker',
      summary: '发布窗口 derived-gate-marker',
      marker,
      overrides: { semanticCompleteness: 'full', needsReview: false, publishStatus: 'active' },
    });
    expect(recorded.frameId).toBeDefined();
    const frameId = recorded.frameId!;
    kernel.memoryFrameStore.publishStaged([frameId], 6_000);
    expect(kernel.memoryFrameStore.get(frameId)?.status).toBe('active');
    const reader = { eventStore: kernel.eventStore, frameStore: kernel.memoryFrameStore };
    const query = { projectId: PROJECT, keys: ['发布窗口'], asOf: 10_000, budget: { maxEvents: 0, maxFrames: 8 } };
    expect(readPriorContext(reader, query).block).toContain(marker);

    const current = kernel.recordRawEvent({
      projectId: PROJECT, threadId: 'current-thread', role: 'user', content: '发布窗口 核对新状态。', occurredAt: 9_000, sourceId: 'test',
    });
    expect(await captureCuratorPriorContext(kernel, current.eventId, 10_000)).toContain(marker);
    expect(await captureCuratorPriorContext(kernel, episode.ids[0]!, 9_500)).not.toContain(marker);

    expect(readPriorContext(reader, { ...query, excludeEventIds: [episode.ids[0]!] }).block).not.toContain(marker);
    kernel.eventStore.setMemoryExcluded(episode.ids[0]!, true);
    expect(readPriorContext(reader, query).block).not.toContain(marker);
    expect(await captureCuratorPriorContext(kernel, current.eventId, 11_000)).not.toContain(marker);
    expect(kernel.memoryFrameStore.get(frameId)?.status).toBe('active');
    expect(kernel.memoryFrameStore.list(PROJECT, { statuses: ['active'], limit: 10 }).map((frame) => frame.frameId)).toContain(frameId);

    kernel.eventStore.setMemoryExcluded(episode.ids[0]!, false);
    expect(readPriorContext(reader, query).block).toContain(marker);
    kernel.eventStore.setEventMetadata(episode.ids[1]!, { secretFindings: { total: 1, byKind: {} } });
    expect(readPriorContext(reader, query).block).not.toContain(marker);
    kernel.eventStore.setEventMetadata(episode.ids[1]!, { secretFindings: { total: 0, byKind: {} } });
    expect(readPriorContext(reader, query).block).toContain(marker);

    const db = kernel.factStore.getDatabase();
    db.prepare(`UPDATE memory_events SET project_id='other-project' WHERE event_id=?`).run(episode.ids[0]!);
    expect(readPriorContext(reader, query).block).not.toContain(marker);
    expect(await captureCuratorPriorContext(kernel, current.eventId, 12_000)).not.toContain(marker);
    db.prepare(`UPDATE memory_events SET project_id=? WHERE event_id=?`).run(PROJECT, episode.ids[0]!);
    expect(readPriorContext(reader, query).block).toContain(marker);

    db.prepare(`DELETE FROM memory_events WHERE event_id=?`).run(episode.ids[0]!);
    expect(readPriorContext(reader, query).block).not.toContain(marker);
    expect(kernel.memoryFrameStore.get(frameId)?.status).toBe('active');
    expect(kernel.memoryFrameStore.getByEpisode(PROJECT, episode.episodeId)?.frameId).toBe(frameId);
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
