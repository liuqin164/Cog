import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { readPriorContext } from '../src/engine/PriorContext.js';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { deterministicFrameFallback } from '../src/semantic/DeterministicFrameFallback.js';
import { validateMemoryFrame } from '../src/semantic/MemoryFrameValidator.js';
import { relationConstraintRegistry } from '../src/semantic/RelationConstraintRegistry.js';
import { StructuredSemanticProcessor } from '../src/semantic/StructuredSemanticProcessor.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'source-gates';
const HOST_DATE = '2026-05-01';
const HOST_TIME = Date.UTC(2026, 4, 1, 12);
const FUTURE_TIME = Date.UTC(2026, 9, 15, 0);

function createKernel(prefix: string): { dir: string; kernel: MemoryKernel } {
  const dir = makeTempDir(`cogmem-source-gate-${prefix}-`);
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
  temporalReferences?: Array<Record<string, unknown>>;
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
    ],
    relations: [
      { sourceFrameNodeId: 'episode', relationType: 'PART_OF_PROJECT', targetFrameNodeId: 'project', confidence: 0.9, evidenceEventIds: ids },
      { sourceFrameNodeId: 'event', relationType: 'INVOLVES', targetFrameNodeId: 'object', confidence: 0.9, evidenceEventIds: ids },
    ],
    temporalReferences: spec.temporalReferences ?? [],
    stateTransitions: [],
    confidence: 0.9,
    evidenceEventIds: ids,
    processor: { promptVersion: 'test', generatedAt: 0 },
    ...(spec.overrides ?? {}),
  };
}

async function recordFrame(kernel: MemoryKernel, episode: { episodeId: string; ids: string[] }, spec: FrameSpec, now = 5_000) {
  let captured: Record<string, unknown> | undefined;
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
      captured = parsed;
      return JSON.stringify(frameForPrompt(parsed, spec));
    },
  });
  const frameId = run.frameIds?.at(-1);
  return { run, frameId, stored: frameId ? kernel.memoryFrameStore.get(frameId) : null, captured };
}

test('strict raw relation whitelist rejects unknown and illegal relations with or without sourceAuthority while preserving valid positives and legacy navigation', async () => {
  const { dir, kernel } = createKernel('relations');
  try {
    const event = kernel.eventStore.append({
      eventId: 'evt-1', streamId: 'relation-thread', streamType: 'thread', eventType: 'MESSAGE', rawEventType: 'message',
      projectId: 'p', sessionId: 'relation-session', threadId: 'relation-thread', role: 'user', occurredAt: 0,
      localDate: '1970-01-01', payload: { text: 'relation evidence' },
    });
    const episode = kernel.episodeStore.createEpisode({
      projectId: 'p', sessionId: 'relation-session', conversationThreadId: 'relation-thread', episodeType: 'discussion',
      importance: 0.5, eventId: event.eventId, globalSeq: event.globalSeq, occurredAt: event.occurredAt,
    });
    kernel.episodeStore.appendEvent({ episodeId: episode.episodeId, eventId: event.eventId, relation: 'primary', confidence: 1, globalSeq: event.globalSeq, occurredAt: event.occurredAt });
    const base = deterministicFrameFallback({ projectId: 'p', episodeId: episode.episodeId, events: [event], now: 0 });
    const builder = (relationType: string, source: string, target: string, sourceAuthority?: 'processor' | 'deterministic_fallback' | null) => {
      const frame = structuredClone(base);
      delete frame.sourceAuthority;
      frame.needsReview = false;
      frame.semanticCompleteness = 'full';
      frame.publishStatus = 'active';
      if (sourceAuthority) frame.sourceAuthority = sourceAuthority;
      frame.nodes.push(
        { frameNodeId: 'n-actor', dimension: 'actor', label: '用户', confidence: 0.9, evidenceEventIds: ['evt-1'] },
        { frameNodeId: 'n-object', dimension: 'object', label: '样机', confidence: 0.9, evidenceEventIds: ['evt-1'] },
        { frameNodeId: 'n-topic', dimension: 'topic', label: '交付', confidence: 0.9, evidenceEventIds: ['evt-1'] },
        { frameNodeId: 'n-episode', dimension: 'episode', label: 'episode-2', confidence: 0.9, evidenceEventIds: ['evt-1'] },
      );
      frame.relations = [{ sourceFrameNodeId: source, relationType, targetFrameNodeId: target, confidence: 0.9, evidenceEventIds: ['evt-1'] }];
      return frame;
    };

    for (const sourceAuthority of ['processor', 'deterministic_fallback', undefined] as const) {
      for (const [relationType, source, target] of [
        ['ADMIRES', 'n-actor', 'n-object'],
        ['INVOLVES', 'event:evt-1', 'n-topic'],
        ['RELATED_TO', 'n-actor', 'n-object'],
      ] as const) {
        const frame = builder(relationType, source, target, sourceAuthority);
        const processor = new StructuredSemanticProcessor(async () => frame);
        await expect(processor.process({ projectId: 'p', episodeId: episode.episodeId, events: [{ eventId: 'evt-1', occurredAt: 0 } as never] }))
          .rejects.toThrow(`invalid_memory_frame_output:invalid_memory_frame_relation:${frame.nodes.find((node) => node.frameNodeId === source)!.dimension}:${relationType}:${frame.nodes.find((node) => node.frameNodeId === target)!.dimension}`);
        expect(() => kernel.memoryFrameStore.save({ frame, sourceFingerprint: 'strict-fp', status: 'active' }))
          .toThrow(`invalid_memory_frame:invalid_memory_frame_relation:${frame.nodes.find((node) => node.frameNodeId === source)!.dimension}:${relationType}:${frame.nodes.find((node) => node.frameNodeId === target)!.dimension}`);
      }
    }
    expect(kernel.memoryFrameStore.getDatabase().prepare('SELECT COUNT(*) AS count FROM memory_frames').get()).toEqual({ count: 0 });

    const valid = builder('LIKES', 'n-actor', 'n-object', 'processor');
    const processed = await new StructuredSemanticProcessor(async () => valid).process({ projectId: 'p', episodeId: episode.episodeId, events: [{ eventId: 'evt-1', occurredAt: 0 } as never] });
    expect(processed.relations.map((relation) => relation.relationType)).toEqual(['LIKES']);
    const saved = kernel.memoryFrameStore.save({ frame: { ...processed, frameId: 'positive-frame', episodeId: episode.episodeId }, sourceFingerprint: 'positive-fp', status: 'active' });
    expect(saved.relations.map((relation) => relation.relationType)).toEqual(['LIKES']);
    const relatedEpisode = builder('RELATED_TO', 'episode', 'n-episode');
    await expect(new StructuredSemanticProcessor(async () => relatedEpisode).process({ projectId: 'p', episodeId: episode.episodeId, events: [{ eventId: 'evt-1', occurredAt: 0 } as never] }))
      .resolves.toMatchObject({ relations: [{ relationType: 'RELATED_TO' }] });

    const legacy = builder('RELATED_TO', 'n-actor', 'n-object', 'processor');
    expect(relationConstraintRegistry.isAllowed('actor', 'RELATED_TO', 'object')).toBe(true);
    expect(validateMemoryFrame(legacy).valid).toBe(true);
    const legacySaved = kernel.memoryFrameStore.save({ frame: { ...valid, frameId: 'legacy-frame', episodeId: episode.episodeId }, sourceFingerprint: 'legacy-fp', status: 'active' });
    kernel.memoryFrameStore.getDatabase().prepare(`UPDATE memory_frame_relations SET relation_type='RELATED_TO' WHERE frame_id=?`).run(legacySaved.frameId);
    const legacyRead = kernel.memoryFrameStore.get(legacySaved.frameId);
    expect(legacyRead?.relations.map((relation) => relation.relationType)).toEqual(['RELATED_TO']);
    expect(kernel.memoryFrameStore.publish(legacySaved.frameId, 'staged', 'active', 1)).toBe(true);
    kernel.rebuildMemoryAtlas({ projectId: 'p' });
    const edges = kernel.factStore.getDatabase().prepare(`SELECT COUNT(*) AS count FROM memory_edges WHERE project_id='p' AND relation_type='RELATED_TO' AND evidence_event_ids_json LIKE '%evt-1%'`).get() as { count: number };
    expect(edges.count).toBeGreaterThan(0);
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real Dream -> publish -> Atlas keeps planning date off time nodes/edges while retaining raw text and host recorded-date retrieval', async () => {
  const { dir, kernel } = createKernel('plan-time');
  try {
    const episode = await seedEpisode(kernel, 'plan', '发布计划在 2026-10-15 前交付样机。', '助手确认计划。', HOST_TIME);
    const recorded = await recordFrame(kernel, episode, {
      title: '发布计划',
      summary: '2026-10-15 前交付样机',
      marker: 'plan-probe',
      episodeKind: 'planning',
      temporalReferences: [{ label: '2026-10-15 前', occurredAt: FUTURE_TIME, confidence: 0.8, evidenceEventIds: [episode.ids[0]] }],
      overrides: { semanticCompleteness: 'full', needsReview: false, publishStatus: 'active' },
    });
    expect(recorded.run.semanticProcessorError).toBeUndefined();
    expect(recorded.frameId).toBeDefined();
    expect(recorded.stored?.temporalReferences[0]).toMatchObject({ label: '2026-10-15 前', evidenceEventIds: [episode.ids[0]] });
    kernel.memoryFrameStore.publishStaged([recorded.frameId!], 6_000);
    expect(kernel.memoryFrameStore.get(recorded.frameId!)?.status).toBe('active');
    kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    const db = kernel.factStore.getDatabase();
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_documents WHERE project_id=? AND node_type='time' AND (label LIKE '%2026-10-15%' OR occurred_at=?)`).get(PROJECT, FUTURE_TIME)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_edges WHERE project_id=? AND relation_type='OCCURRED_ON' AND target_type='time' AND target_id LIKE '%2026-10-15%'`).get(PROJECT)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_documents WHERE project_id=? AND node_type='time' AND label='2026-10-15 前'`).get(PROJECT)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_supports WHERE project_id=? AND payload_json LIKE ?`).get(PROJECT, `%${FUTURE_TIME}%`)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_supports WHERE project_id=? AND payload_json LIKE '%2026-10-15%'`).get(PROJECT)).toEqual({ count: 0 });
    const hostNode = kernel.memoryAtlasStore.getNode(`time:${PROJECT}:${HOST_DATE}`, PROJECT);
    expect(hostNode).toMatchObject({ nodeType: 'time', label: HOST_DATE });
    expect(Number.isFinite(hostNode?.occurredAt)).toBe(true);
    expect(hostNode?.occurredAt).toBeLessThan(FUTURE_TIME);
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_edges WHERE project_id=? AND relation_type='OCCURRED_ON' AND target_type='time' AND target_id=?`).get(PROJECT, HOST_DATE)).toMatchObject({ count: expect.any(Number) });
    expect((db.prepare(`SELECT COUNT(*) AS count FROM memory_edges WHERE project_id=? AND relation_type='OCCURRED_ON' AND target_type='time' AND target_id=?`).get(PROJECT, HOST_DATE) as { count: number }).count).toBeGreaterThan(0);
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recorded-date positive uses host date rather than a conflicting model occurredAt', async () => {
  const { dir, kernel } = createKernel('recorded-time');
  try {
    const episode = await seedEpisode(kernel, 'recorded', '发布窗口在 2026-05-01 记录完成。', '已记录。', HOST_TIME);
    const recorded = await recordFrame(kernel, episode, {
      title: '发布窗口',
      summary: '发布窗口在 2026-05-01 记录完成',
      marker: 'recorded-probe',
      temporalReferences: [{ label: HOST_DATE, occurredAt: FUTURE_TIME, confidence: 0.8, evidenceEventIds: [episode.ids[0]] }],
      overrides: { semanticCompleteness: 'full', needsReview: false, publishStatus: 'active' },
    });
    expect(recorded.frameId).toBeDefined();
    kernel.memoryFrameStore.publishStaged([recorded.frameId!], 6_000);
    kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    const db = kernel.factStore.getDatabase();
    const timeNode = kernel.memoryAtlasStore.getNode(`time:${PROJECT}:${HOST_DATE}`, PROJECT);
    expect(timeNode).toMatchObject({ nodeType: 'time', label: HOST_DATE });
    expect(timeNode?.occurredAt).not.toBe(FUTURE_TIME);
    expect((db.prepare(`SELECT COUNT(*) AS count FROM memory_edges WHERE project_id=? AND relation_type='OCCURRED_ON' AND target_type='time' AND target_id=?`).get(PROJECT, HOST_DATE) as { count: number }).count).toBeGreaterThan(0);
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_documents WHERE project_id=? AND node_type='time' AND (label LIKE '%2026-10-15%' OR occurred_at=?)`).get(PROJECT, FUTURE_TIME)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_supports WHERE project_id=? AND payload_json LIKE ?`).get(PROJECT, `%${FUTURE_TIME}%`)).toEqual({ count: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_supports WHERE project_id=? AND payload_json LIKE '%2026-10-15%'`).get(PROJECT)).toEqual({ count: 0 });
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pending confirmation frame is excluded from PriorContext and real curator prompt but remains visible to explicit review surfaces', async () => {
  const { dir, kernel } = createKernel('pending');
  try {
    const activeEpisode = await seedEpisode(kernel, 'active', '发布窗口 active-marker evidence.', '确认 active-marker。', HOST_TIME);
    const pendingEpisode = await seedEpisode(kernel, 'pending', '发布窗口 pending-marker evidence.', '待确认 pending-marker。', HOST_TIME + 1_000);
    const active = await recordFrame(kernel, activeEpisode, {
      title: '发布窗口 active',
      summary: '发布窗口 active-marker',
      marker: 'active-marker',
      overrides: { semanticCompleteness: 'full', needsReview: false, publishStatus: 'active' },
    }, 5_000);
    const pending = await recordFrame(kernel, pendingEpisode, {
      title: '发布窗口 pending',
      summary: '发布窗口 pending-marker',
      marker: 'pending-marker',
      overrides: { semanticCompleteness: 'minimal', needsReview: true, publishStatus: 'needs_confirmation' },
    }, 6_000);
    expect(active.frameId).toBeDefined();
    expect(pending.frameId).toBeDefined();
    kernel.memoryFrameStore.publishStaged([active.frameId!, pending.frameId!], 7_000);
    expect(kernel.memoryFrameStore.get(active.frameId!)?.status).toBe('active');
    expect(kernel.memoryFrameStore.get(pending.frameId!)?.status).toBe('needs_confirmation');
    kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    const db = kernel.factStore.getDatabase();
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_supports WHERE project_id=? AND source_type='frame' AND source_id=? AND status='active'`).get(PROJECT, pending.frameId!)).toEqual({ count: 0 });

    const prior = readPriorContext({ eventStore: kernel.eventStore, frameStore: kernel.memoryFrameStore }, {
      projectId: PROJECT, keys: ['发布窗口'], asOf: 8_000, budget: { maxEvents: 0 },
    });
    expect(prior.items.some((item) => item.text.includes('active-marker'))).toBe(true);
    expect(prior.items.some((item) => item.text.includes('pending-marker'))).toBe(false);
    expect(prior.block).toContain('active-marker');
    expect(prior.block).not.toContain('pending-marker');

    const current = kernel.recordRawEvent({ projectId: PROJECT, threadId: 'current-thread', role: 'user', content: '发布窗口 最新核对', occurredAt: 9_000, sourceId: 'test' });
    let prompt: Record<string, unknown> = {};
    await kernel.runDreamCurator({
      projectId: PROJECT,
      eventIds: [current.eventId],
      limit: 10,
      mode: 'candidate',
      dreamMode: 'normal',
      now: 10_000,
      generateText: async (_system, user) => {
        prompt = JSON.parse(user) as Record<string, unknown>;
        return '{}';
      },
    });
    expect(String(prompt.priorContext ?? '')).toContain('active-marker');
    expect(String(prompt.priorContext ?? '')).not.toContain('pending-marker');

    expect(kernel.memoryFrameStore.list(PROJECT, { statuses: ['needs_confirmation'], limit: 10 }).map((frame) => frame.frameId)).toContain(pending.frameId!);
    expect(kernel.memoryFrameStore.getByEpisode(PROJECT, pendingEpisode.episodeId, ['needs_confirmation'])?.frameId).toBe(pending.frameId);
    expect(kernel.reviewMemoryFrame({ frameId: pending.frameId!, projectId: PROJECT, action: 'approve', actor: 'tester', reason: 'explicit review' })).toBe(true);
    expect(kernel.memoryFrameStore.get(pending.frameId!)?.status).toBe('active');
    const afterApproval = readPriorContext({ eventStore: kernel.eventStore, frameStore: kernel.memoryFrameStore }, {
      projectId: PROJECT, keys: ['发布窗口'], asOf: 8_000, budget: { maxEvents: 0 },
    });
    expect(afterApproval.block).toContain('pending-marker');
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('excluded event stays out of Dream, PriorContext, and Atlas', async () => {
  const { dir, kernel } = createKernel('privacy');
  try {
    const excluded = kernel.recordRawEvent({
      projectId: PROJECT, threadId: 'privacy-thread', role: 'user', content: '私人秘密 never-index-marker', occurredAt: HOST_TIME,
      sourceId: 'test', metadata: { memoryExcluded: true },
    });
    let modelCalled = false;
    const run = await kernel.runDreamCurator({
      projectId: PROJECT, eventIds: [excluded.eventId], limit: 10, now: 5_000,
      generateText: async () => { modelCalled = true; return '{}'; },
    });
    expect(run).toMatchObject({ skipped: true, reason: 'episode_has_no_raw_events', processedEventCount: 0 });
    expect(modelCalled).toBe(false);
    expect(kernel.eventStore.searchRawEvents('never-index-marker', { projectId: PROJECT })).toEqual([]);
    const prior = readPriorContext({ eventStore: kernel.eventStore, frameStore: kernel.memoryFrameStore }, {
      projectId: PROJECT, keys: ['never-index-marker'], asOf: 6_000,
    });
    expect(prior.items).toHaveLength(0);
    kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    const db = kernel.factStore.getDatabase();
    expect(db.prepare(`SELECT COUNT(*) AS count FROM memory_atlas_documents WHERE project_id=? AND (label LIKE '%never-index-marker%' OR summary LIKE '%never-index-marker%' OR metadata_json LIKE '%never-index-marker%')`).get(PROJECT)).toEqual({ count: 0 });
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
