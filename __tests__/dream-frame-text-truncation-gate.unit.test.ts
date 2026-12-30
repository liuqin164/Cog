import { expect, test } from 'bun:test';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import type { MemoryFrameV1 } from '../src/semantic/MemoryFrameTypes.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'gate-text-truncation';

interface SeededTurn {
  dir: string;
  kernel: MemoryKernel;
  episodeId: string;
  ids: string[];
}

async function seedShortTurn(prefix: string, userText: string, assistantText: string): Promise<SeededTurn> {
  const dir = makeTempDir(prefix);
  const kernel = createMemoryKernel({
    dbPath: join(dir, 'memory.db'),
    vectorBackend: 'sqlite-vec',
  });
  const backend = new KernelAgentMemoryBackend(kernel);
  const turn = await backend.rememberTurnWithResult({
    agentId: 'gate-user',
    projectId: PROJECT,
    sessionId: `${prefix}-s1`,
    userText,
    assistantText,
    ingestMode: 'raw_then_dream',
  });
  const episode = kernel.listEpisodes({ projectId: PROJECT }).find((item) => item.sessionId === `${prefix}-s1`);
  if (!episode) throw new Error('missing_episode');
  kernel.sealEpisode(episode.episodeId, { mode: 'hard', reason: 'test_gate', now: 2_000 });
  return { dir, kernel, episodeId: episode.episodeId, ids: turn.rawEventIds };
}

interface FrameOverrides {
  semanticCompleteness?: MemoryFrameV1['semanticCompleteness'];
  needsReview?: boolean;
  publishStatus?: MemoryFrameV1['publishStatus'];
  sourceAuthority?: MemoryFrameV1['sourceAuthority'];
}

function reasonedFrame(projectId: string, episodeId: string, ids: string[], probe: string, overrides: FrameOverrides): Record<string, unknown> {
  const frame: Record<string, unknown> = {
    schemaVersion: 'memory_frame.v1',
    frameId: 'raw-frame',
    projectId,
    episodeId,
    title: probe,
    summary: probe,
    episodeKind: 'discussion',
    nodes: [
      { frameNodeId: 'episode', dimension: 'episode', label: 'episode', confidence: 0.9, evidenceEventIds: ids },
      { frameNodeId: 'project', dimension: 'project', label: projectId, confidence: 0.9, evidenceEventIds: ids },
      { frameNodeId: 'probe', dimension: 'entity', label: probe, confidence: 0.9, evidenceEventIds: ids },
    ],
    relations: [],
    temporalReferences: [],
    stateTransitions: [],
    confidence: 0.9,
    evidenceEventIds: ids,
    processor: { promptVersion: 'raw-test', generatedAt: 0 },
  };
  if (overrides.semanticCompleteness !== undefined) frame.semanticCompleteness = overrides.semanticCompleteness;
  if (overrides.needsReview !== undefined) frame.needsReview = overrides.needsReview;
  if (overrides.publishStatus !== undefined) frame.publishStatus = overrides.publishStatus;
  if (overrides.sourceAuthority !== undefined) frame.sourceAuthority = overrides.sourceAuthority;
  return frame;
}

interface FramePromptEvent {
  eventId: string;
  role?: string;
  occurredAt: number;
  text: string;
}

interface FramePrompt {
  schemaVersion?: string;
  projectId?: string;
  episodeId?: string;
  events?: FramePromptEvent[];
}

async function runCapturedFrame(
  seeded: SeededTurn,
  frameEventIds: string[],
  overrides: FrameOverrides,
  probe: string,
) {
  let capturedRaw = '';
  const run = await seeded.kernel.runDreamCurator({
    projectId: PROJECT,
    sourceEpisodeId: seeded.episodeId,
sourceEpisodeEventIds: frameEventIds,
    eventIds: frameEventIds,
    limit: 100,
    mode: 'candidate',
    dreamMode: 'micro',
    now: 4_000,
    generateText: async (_system, user) => {
      const parsed: unknown = JSON.parse(user);
      if (!parsed || typeof parsed !== 'object' || !('schemaVersion' in parsed) || parsed.schemaVersion !== 'memory_frame.v1') return '{}';
      capturedRaw = user;
      const projectId = 'projectId' in parsed && typeof parsed.projectId === 'string' ? parsed.projectId : PROJECT;
      const episodeId = 'episodeId' in parsed && typeof parsed.episodeId === 'string' ? parsed.episodeId : seeded.episodeId;
      const promptEvents = 'events' in parsed && Array.isArray(parsed.events) ? parsed.events : [];
      const promptIds = promptEvents.map((event) => event && typeof event === 'object' && 'eventId' in event && typeof event.eventId === 'string' ? event.eventId : '').filter(Boolean);
      return JSON.stringify(reasonedFrame(projectId, episodeId, promptIds, probe, overrides));
    },
  });
  const prompt = JSON.parse(capturedRaw) as FramePrompt;
  const frameId = run.frameIds?.at(-1);
  if (!frameId) throw new Error(`missing_frame:${JSON.stringify(run)}`);
  const frame = seeded.kernel.memoryFrameStore.get(frameId);
  if (!frame) throw new Error('missing_persisted_frame');
  return { prompt, frameId, frame };
}

test('single event over its role limit: complete IDs, truncated prompt text, explicit full frame becomes pending', async () => {
  const userText = `${'前'.repeat(8_990)}尾部事实`;
  const assistantText = '助手确认。';
  const seeded = await seedShortTurn('cogmem-text-overlimit-', userText, assistantText);
  try {
    const { prompt, frameId, frame } = await runCapturedFrame(
      seeded,
      seeded.ids,
      { semanticCompleteness: 'full', needsReview: false, publishStatus: 'active', sourceAuthority: 'processor' },
      'single-overlimit-probe',
    );
    const promptIds = (prompt.events ?? []).map((event) => event.eventId);
    expect(promptIds).toEqual(seeded.ids);
    const user = (prompt.events ?? []).find((event) => event.eventId === seeded.ids[0]);
    expect(user?.text).toContain('characters omitted');
    expect(user!.text.length).toBeLessThan(userText.length);
    expect(frame.semanticCompleteness).toBe('minimal');
    expect(frame.needsReview).toBe(true);
    expect(frame.publishStatus).toBe('needs_confirmation');
    seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
    expect(seeded.kernel.memoryFrameStore.get(frameId)?.status).toBe('needs_confirmation');
    const raw = seeded.kernel.eventStore.getEvent(seeded.ids[0]);
    const payload = raw?.payload;
    expect(payload && typeof payload === 'object' && 'text' in payload ? payload.text : '').toBe(userText);
  } finally {
    seeded.kernel.close();
  }
});

test('multi-event episode budget truncation: IDs unchanged, texts truncated, explicit full frame becomes pending', async () => {
  const seeded = await seedShortTurn('cogmem-text-budget-', '短用户消息。', '短助手消息。');
  try {
    const toolText = `${'工'.repeat(1_100)}`;
    const toolIds = Array.from({ length: 23 }, (_, index) => seeded.kernel.recordToolCall({
      projectId: PROJECT,
      threadId: 'budget-tools',
      toolName: 'read',
      content: toolText,
      occurredAt: 1_000 + index,
    }).eventId);
    const allIds = [...seeded.ids, ...toolIds];
    const { prompt, frameId, frame } = await runCapturedFrame(
      seeded,
      allIds,
      { semanticCompleteness: 'full', needsReview: false, publishStatus: 'active', sourceAuthority: 'processor' },
      'multi-budget-probe',
    );
    const promptIds = (prompt.events ?? []).map((event) => event.eventId);
    expect(promptIds).toEqual(allIds);
    const toolEvents = (prompt.events ?? []).filter((event) => toolIds.includes(event.eventId));
    expect(toolEvents.length).toBe(toolIds.length);
    expect(toolEvents.some((event) => event.text.includes('characters omitted'))).toBe(true);
    expect(toolEvents.every((event) => event.text.length < toolText.length)).toBe(true);
    expect(frame.semanticCompleteness).toBe('minimal');
    expect(frame.needsReview).toBe(true);
    expect(frame.publishStatus).toBe('needs_confirmation');
    seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
    expect(seeded.kernel.memoryFrameStore.get(frameId)?.status).toBe('needs_confirmation');
    const rawTool = seeded.kernel.eventStore.getEvent(toolIds[0]);
    const payload = rawTool?.payload;
    expect(payload && typeof payload === 'object' && 'text' in payload ? payload.text : '').toBe(toolText);
  } finally {
    seeded.kernel.close();
  }
});

test('short input with no text truncation: explicit full frame stays full and publishable', async () => {
  const userText = '短用户消息：决定周五交付样册。';
  const assistantText = '助手确认收到。';
  const seeded = await seedShortTurn('cogmem-text-short-', userText, assistantText);
  try {
    const { prompt, frameId, frame } = await runCapturedFrame(
      seeded,
      seeded.ids,
      { semanticCompleteness: 'full', needsReview: false, publishStatus: 'active', sourceAuthority: 'processor' },
      'short-probe',
    );
    const promptIds = (prompt.events ?? []).map((event) => event.eventId);
    expect(promptIds).toEqual(seeded.ids);
    const user = (prompt.events ?? []).find((event) => event.eventId === seeded.ids[0]);
    const assistant = (prompt.events ?? []).find((event) => event.eventId === seeded.ids[1]);
    expect(user?.text).toBe(userText);
    expect(assistant?.text).toBe(assistantText);
    expect((prompt.events ?? []).every((event) => !event.text.includes('characters omitted'))).toBe(true);
    expect(frame.semanticCompleteness).toBe('full');
    expect(frame.needsReview).toBe(false);
    expect(frame.publishStatus).toBe('active');
    seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
    expect(seeded.kernel.memoryFrameStore.get(frameId)?.status).toBe('active');
    seeded.kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    const db = seeded.kernel.factStore.getDatabase();
    const frameSupports = db.prepare(`SELECT evidence_event_ids_json FROM memory_atlas_supports WHERE project_id = ? AND source_type = 'frame' AND source_id = ? AND status = 'active'`).all(PROJECT, frameId) as Array<{ evidence_event_ids_json: string }>;
    expect(frameSupports.length).toBeGreaterThan(0);
    const supportedIds = new Set<string>();
    for (const row of frameSupports) for (const id of JSON.parse(row.evidence_event_ids_json) as string[]) supportedIds.add(id);
    expect(seeded.ids.every((id) => supportedIds.has(id))).toBe(true);
  } finally {
    seeded.kernel.close();
  }
});

test('short input legacy processor positive remains publishable and raw text unchanged', async () => {
  const userText = '短用户消息：保留旧正向路径。';
  const assistantText = '助手确认。';
  const seeded = await seedShortTurn('cogmem-text-legacy-', userText, assistantText);
  try {
    const { frameId, frame } = await runCapturedFrame(
      seeded,
      seeded.ids,
      {},
      'legacy-short-probe',
    );
    expect(frame.semanticCompleteness).toBe('minimal');
    expect(frame.needsReview).toBe(false);
    expect(frame.publishStatus).toBe('active');
    seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
    expect(seeded.kernel.memoryFrameStore.get(frameId)?.status).toBe('active');
    const raw = seeded.kernel.eventStore.getEvent(seeded.ids[0]);
    const payload = raw?.payload;
    expect(payload && typeof payload === 'object' && 'text' in payload ? payload.text : '').toBe(userText);
  } finally {
    seeded.kernel.close();
  }
});
