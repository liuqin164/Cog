import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { framePromptCoverage, inputEventCoverage } from '../src/engine/DreamCuratorWorker.js';
import type { MemoryFrameV1 } from '../src/semantic/MemoryFrameTypes.js';
import { makeTempDir } from './helpers/tmp.js';

const PROJECT = 'gateproj';

interface FrameOverride {
  sourceAuthority?: MemoryFrameV1['sourceAuthority'];
  semanticCompleteness?: MemoryFrameV1['semanticCompleteness'];
  needsReview?: boolean;
  publishStatus?: MemoryFrameV1['publishStatus'];
  probeLabel?: string;
}

interface SeededEpisode {
  dir: string;
  kernel: MemoryKernel;
  episodeId: string;
  ids: string[];
  probeLabel: string;
}

async function seedEpisode(prefix: string, secondTurn = false): Promise<SeededEpisode> {
  const dir = makeTempDir(prefix);
  const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.db'), vectorBackend: 'sqlite-vec' });
  const backend = new KernelAgentMemoryBackend(kernel);
  await backend.rememberTurnWithResult({
    agentId: 'tester', projectId: PROJECT, sessionId: `${prefix}-s1`,
    userText: 'Gate fix user evidence text.', assistantText: 'Gate fix assistant evidence text.',
    ingestMode: 'raw_then_dream', timestamp: 1_000,
  });
  if (secondTurn) {
    await backend.rememberTurnWithResult({
      agentId: 'tester', projectId: PROJECT, sessionId: `${prefix}-s2`,
      userText: 'Second session user evidence text.', assistantText: 'Second session assistant evidence text.',
      ingestMode: 'raw_then_dream', timestamp: 2_000,
    });
  }
  const episode = kernel.listEpisodes({ projectId: PROJECT }).find((item) => item.sessionId === `${prefix}-s1`)!;
  kernel.sealEpisode(episode.episodeId, { mode: 'hard', reason: 'test', now: 3_000 });
  const ids = kernel.listEpisodeEventLinks(episode.episodeId).map((link) => link.eventId);
  return { dir, kernel, episodeId: episode.episodeId, ids, probeLabel: `gate-probe-${prefix}-${episode.episodeId}` };
}

function processorFrame(projectId: string, episodeId: string, eventIds: string[], probeLabel: string, override: FrameOverride = {}): Record<string, unknown> {
  const ids = [...eventIds];
  const frame: Record<string, unknown> = {
    schemaVersion: 'memory_frame.v1',
    frameId: `raw-frame-${episodeId}`,
    projectId,
    episodeId,
    title: 'Gate frame',
    summary: 'Gate frame explicit evidence.',
    episodeKind: 'discussion',
    nodes: [
      { frameNodeId: 'episode', dimension: 'episode', label: 'Gate episode', confidence: 0.9, evidenceEventIds: ids },
      { frameNodeId: 'project', dimension: 'project', label: projectId, confidence: 0.9, evidenceEventIds: ids },
      { frameNodeId: 'probe', dimension: 'entity', label: override.probeLabel ?? probeLabel, confidence: 0.9, evidenceEventIds: ids },
    ],
    relations: [{ sourceFrameNodeId: 'episode', relationType: 'PART_OF_PROJECT', targetFrameNodeId: 'project', confidence: 0.9, evidenceEventIds: ids }],
    temporalReferences: [],
    stateTransitions: [],
    confidence: 0.9,
    evidenceEventIds: ids,
    processor: { promptVersion: 'test-prompt', generatedAt: 0 },
  };
  if (override.sourceAuthority !== undefined) frame.sourceAuthority = override.sourceAuthority;
  if (override.semanticCompleteness !== undefined) frame.semanticCompleteness = override.semanticCompleteness;
  if (override.needsReview !== undefined) frame.needsReview = override.needsReview;
  if (override.publishStatus !== undefined) frame.publishStatus = override.publishStatus;
  return frame;
}

async function runCurator(
  seeded: SeededEpisode,
  options: {
    eventIds?: string[];
    sourceEpisodeEventIds?: string[] | undefined;
    limit?: number;
    mode?: 'candidate' | 'shadow';
    frame?: FrameOverride;
  } = {},
) {
  const sourceIds = 'sourceEpisodeEventIds' in options ? options.sourceEpisodeEventIds ?? undefined : seeded.ids;
  const common = {
    projectId: PROJECT,
    sourceEpisodeId: seeded.episodeId,
    eventIds: options.eventIds ?? seeded.ids,
    limit: options.limit ?? 100,
    mode: options.mode ?? ('candidate' as const),
    dreamMode: 'micro' as const,
    now: 4_000,
    generateText: async (_system: string, user: string) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(user);
      } catch {
        return '{}';
      }
      if (!parsed || typeof parsed !== 'object' || !('schemaVersion' in parsed) || parsed.schemaVersion !== 'memory_frame.v1') return '{}';
      const projectId = 'projectId' in parsed && typeof parsed.projectId === 'string' ? parsed.projectId : PROJECT;
      const episodeId = 'episodeId' in parsed && typeof parsed.episodeId === 'string' ? parsed.episodeId : seeded.episodeId;
      const events = 'events' in parsed && Array.isArray(parsed.events) ? parsed.events : [];
      const frameEventIds = events.map((event) => event && typeof event === 'object' && 'eventId' in event && typeof event.eventId === 'string' ? event.eventId : '').filter(Boolean);
      return JSON.stringify(processorFrame(projectId, episodeId, frameEventIds, seeded.probeLabel, options.frame ?? {}));
    },
  };
  return sourceIds === undefined ? seeded.kernel.runDreamCurator(common) : seeded.kernel.runDreamCurator({ ...common, sourceEpisodeEventIds: sourceIds });
}

function publishedFrame(seeded: SeededEpisode, frameId: string): MemoryFrameV1 | null {
  return seeded.kernel.memoryFrameStore.get(frameId);
}

function atlasLeak(seeded: SeededEpisode, frameId: string, probeLabel: string): { frameSupports: number; probeDocs: number } {
  const db = seeded.kernel.factStore.getDatabase();
  const frameSupports = Number((db.prepare(`SELECT COUNT(*) AS n FROM memory_atlas_supports WHERE project_id=? AND source_type='frame' AND source_id=? AND status='active'`).get(PROJECT, frameId) as { n: number }).n);
  const probeDocs = Number((db.prepare(`SELECT COUNT(*) AS n FROM memory_atlas_documents WHERE project_id=? AND label=? AND status='active'`).get(PROJECT, probeLabel) as { n: number }).n);
  return { frameSupports, probeDocs };
}

function frameEvidenceIds(seeded: SeededEpisode, frameId: string): string[] {
  const db = seeded.kernel.factStore.getDatabase();
  const rows = db.prepare(`SELECT evidence_event_ids_json FROM memory_atlas_supports WHERE project_id=? AND source_type='frame' AND source_id=? AND status='active'`).all(PROJECT, frameId) as Array<{ evidence_event_ids_json: string }>;
  return [...new Set(rows.flatMap((row) => JSON.parse(row.evidence_event_ids_json || '[]') as string[]))].sort();
}

function sourceTexts(seeded: SeededEpisode, eventIds: string[]): string[] {
  return eventIds.map((eventId) => {
    const event = seeded.kernel.eventStore.getEvent(eventId);
    const payload = event?.payload;
    return payload && typeof payload === 'object' && 'text' in payload && typeof payload.text === 'string' ? payload.text : '';
  });
}

test('input coverage is a separate exact-set basis, not event-count equality', () => {
  const events = [{ eventId: 'e1' }, { eventId: 'e2' }];
  expect(inputEventCoverage(['e1', 'e2'], events)).toMatchObject({ hasBasis: true, complete: true, missingSourceEventIds: [], unexpectedEventIds: [] });
  expect(inputEventCoverage(['e1', 'e3'], events)).toMatchObject({ hasBasis: true, complete: false, missingSourceEventIds: ['e3'], unexpectedEventIds: ['e2'] });
  expect(inputEventCoverage(['e1', 'e2'], [{ eventId: 'e1' }])).toMatchObject({ hasBasis: true, complete: false, missingSourceEventIds: ['e2'] });
  expect(inputEventCoverage(undefined, events)).toMatchObject({ hasBasis: false, complete: false });
  expect(inputEventCoverage(['e1', 'e1'], [{ eventId: 'e1' }])).toMatchObject({ hasBasis: false, complete: false, duplicatedSourceEventIds: true });
});

test('G1: declared minimal/needsReview/needs_confirmation is never upgraded; pending Atlas is not projected; approval publishes through real path', async () => {
  const seeded = await seedEpisode('cogmem-gate-g1-');
  try {
    const run = await runCurator(seeded, { frame: { sourceAuthority: 'processor', semanticCompleteness: 'minimal', needsReview: true, publishStatus: 'needs_confirmation' } });
    expect(run.frameIds).toHaveLength(1);
    const frameId = run.frameIds![0]!;
    const staged = publishedFrame(seeded, frameId)!;
    expect(staged).toMatchObject({ status: 'staged', publishStatus: 'needs_confirmation', sourceAuthority: 'processor', semanticCompleteness: 'minimal', needsReview: true });
    seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
    const pending = publishedFrame(seeded, frameId)!;
    expect(pending).toMatchObject({ status: 'needs_confirmation', publishStatus: 'needs_confirmation', semanticCompleteness: 'minimal', needsReview: true });
    seeded.kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    expect(atlasLeak(seeded, frameId, seeded.probeLabel)).toEqual({ frameSupports: 0, probeDocs: 0 });
    expect(seeded.kernel.memoryFrameStore.getByEpisode(PROJECT, seeded.episodeId, ['active'])).toBeNull();

    expect(seeded.kernel.reviewMemoryFrame({ frameId, projectId: PROJECT, action: 'approve', actor: 'tester', reason: 'gate approved' })).toBe(true);
    expect(publishedFrame(seeded, frameId)).toMatchObject({ status: 'active', publishStatus: 'active', needsReview: false, semanticCompleteness: 'minimal' });
    seeded.kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    expect(atlasLeak(seeded, frameId, seeded.probeLabel).frameSupports).toBeGreaterThan(0);
    expect(atlasLeak(seeded, frameId, seeded.probeLabel).probeDocs).toBeGreaterThan(0);
    expect(frameEvidenceIds(seeded, frameId)).toEqual([...seeded.ids].sort());
    expect(sourceTexts(seeded, seeded.ids)).toEqual(['Gate fix user evidence text.', 'Gate fix assistant evidence text.']);
  } finally {
    seeded.kernel.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('G2: deterministic fallback stays minimal + pending confirmation and never leaks into Atlas', async () => {
  const seeded = await seedEpisode('cogmem-gate-g2-');
  try {
    const run = await runCurator(seeded, { frame: { sourceAuthority: 'deterministic_fallback', semanticCompleteness: 'minimal', needsReview: true, publishStatus: 'needs_confirmation' } });
    const frameId = run.frameIds![0]!;
    expect(publishedFrame(seeded, frameId)).toMatchObject({ sourceAuthority: 'deterministic_fallback', semanticCompleteness: 'minimal', needsReview: true, publishStatus: 'needs_confirmation' });
    seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
    expect(publishedFrame(seeded, frameId)).toMatchObject({ status: 'needs_confirmation', publishStatus: 'needs_confirmation', sourceAuthority: 'deterministic_fallback', semanticCompleteness: 'minimal', needsReview: true });
    seeded.kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    expect(atlasLeak(seeded, frameId, seeded.probeLabel)).toEqual({ frameSupports: 0, probeDocs: 0 });
    expect(seeded.kernel.memoryFrameStore.getByEpisode(PROJECT, seeded.episodeId, ['active'])).toBeNull();
  } finally {
    seeded.kernel.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('complete qualified processor positive stays publishable; coverage is not renamed semantic full', async () => {
  const seeded = await seedEpisode('cogmem-gate-positive-');
  try {
    const run = await runCurator(seeded);
    const frameId = run.frameIds![0]!;
    expect(publishedFrame(seeded, frameId)).toMatchObject({ sourceAuthority: 'processor', semanticCompleteness: 'minimal', needsReview: false, publishStatus: 'active' });
    seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
    expect(publishedFrame(seeded, frameId)).toMatchObject({ status: 'active', publishStatus: 'active', needsReview: false });
    seeded.kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    expect(atlasLeak(seeded, frameId, seeded.probeLabel).frameSupports).toBeGreaterThan(0);
    expect(frameEvidenceIds(seeded, frameId)).toEqual([...seeded.ids].sort());
  } finally {
    seeded.kernel.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('explicitly declared full qualified processor positive stays full and publishable', async () => {
  const seeded = await seedEpisode('cogmem-gate-explicit-full-');
  try {
    const run = await runCurator(seeded, { frame: { sourceAuthority: 'processor', semanticCompleteness: 'full' } });
    const frameId = run.frameIds![0]!;
    expect(publishedFrame(seeded, frameId)).toMatchObject({ sourceAuthority: 'processor', semanticCompleteness: 'full', needsReview: false, publishStatus: 'active' });
    seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
    expect(publishedFrame(seeded, frameId)?.status).toBe('active');
  } finally {
    seeded.kernel.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('missing/truncated input set, same-count different IDs, and absent basis all downgrade to pending confirmation', async () => {
  const seeded = await seedEpisode('cogmem-gate-coverage-', true);
  try {
    const episodes = seeded.kernel.listEpisodes({ projectId: PROJECT });
    const firstEventId = seeded.ids[0]!;
    const otherLinks = seeded.kernel.listEpisodeEventLinks(episodes.find((episode) => episode.episodeId !== seeded.episodeId)!.episodeId).map((link) => link.eventId);
    const otherEventId = otherLinks[0]!;
    const cases: Array<{ label: string; eventIds?: string[]; sourceEpisodeEventIds?: string[]; limit?: number }> = [
      { label: 'same-count-different-ids', eventIds: [firstEventId, otherEventId], sourceEpisodeEventIds: seeded.ids },
      { label: 'truncated-by-limit', eventIds: seeded.ids, sourceEpisodeEventIds: seeded.ids, limit: 1 },
      { label: 'missing-one-id', eventIds: [firstEventId], sourceEpisodeEventIds: seeded.ids },
      { label: 'no-source-basis', eventIds: seeded.ids, sourceEpisodeEventIds: undefined },
    ];
    for (const scenario of cases) {
      const before = seeded.kernel.memoryFrameStore.list(PROJECT, { statuses: ['staged', 'active', 'needs_confirmation'], limit: 100 }).length;
      const run = await runCurator(seeded, scenario);
      if (!run.frameIds?.length) throw new Error(`${scenario.label}:${JSON.stringify({ skipped: run.skipped, reason: run.reason, semanticProcessorAvailable: run.semanticProcessorAvailable, semanticProcessorReason: run.semanticProcessorReason, semanticProcessorError: run.semanticProcessorError })}`);
      const frameId = run.frameIds!.at(-1)!;
      expect(publishedFrame(seeded, frameId)).toMatchObject({
        sourceAuthority: 'processor', semanticCompleteness: 'minimal', needsReview: true, publishStatus: 'needs_confirmation',
      });
      seeded.kernel.memoryFrameStore.publishStaged([frameId], 6_000 + before);
      expect(publishedFrame(seeded, frameId)).toMatchObject({ status: 'needs_confirmation', publishStatus: 'needs_confirmation' });
      seeded.kernel.rebuildMemoryAtlas({ projectId: PROJECT });
      expect(atlasLeak(seeded, frameId, seeded.probeLabel)).toEqual({ frameSupports: 0, probeDocs: 0 });
    }
  } finally {
    seeded.kernel.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('declared minimal, needsReview=true, or needs_confirmation alone each remains downgraded under clean coverage', async () => {
  const variants: Array<{ prefix: string; frame: FrameOverride }> = [
    { prefix: 'cogmem-gate-decl-minimal-', frame: { semanticCompleteness: 'minimal' } },
    { prefix: 'cogmem-gate-decl-review-', frame: { needsReview: true } },
    { prefix: 'cogmem-gate-decl-confirm-', frame: { publishStatus: 'needs_confirmation' } },
  ];
  for (const variant of variants) {
    const seeded = await seedEpisode(variant.prefix);
    try {
      const run = await runCurator(seeded, { frame: variant.frame });
      const frameId = run.frameIds![0]!;
      expect(publishedFrame(seeded, frameId)).toMatchObject({ semanticCompleteness: 'minimal', needsReview: true, publishStatus: 'needs_confirmation' });
      seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
      expect(publishedFrame(seeded, frameId)).toMatchObject({ status: 'needs_confirmation', publishStatus: 'needs_confirmation' });
      seeded.kernel.rebuildMemoryAtlas({ projectId: PROJECT });
      expect(atlasLeak(seeded, frameId, seeded.probeLabel)).toEqual({ frameSupports: 0, probeDocs: 0 });
    } finally {
      seeded.kernel.close();
      rmSync(seeded.dir, { recursive: true, force: true });
    }
  }
});

test('shadow frame stays pending confirmation even with complete coverage and does not leak into Atlas', async () => {
  const seeded = await seedEpisode('cogmem-gate-shadow-');
  try {
    const run = await runCurator(seeded, { mode: 'shadow' });
    const frameId = run.frameIds![0]!;
    expect(publishedFrame(seeded, frameId)).toMatchObject({ status: 'staged', publishStatus: 'needs_confirmation', needsReview: false, semanticCompleteness: 'minimal' });
    seeded.kernel.memoryFrameStore.publishStaged([frameId], 5_000);
    expect(publishedFrame(seeded, frameId)).toMatchObject({ status: 'needs_confirmation', publishStatus: 'needs_confirmation' });
    seeded.kernel.rebuildMemoryAtlas({ projectId: PROJECT });
    expect(atlasLeak(seeded, frameId, seeded.probeLabel)).toEqual({ frameSupports: 0, probeDocs: 0 });
  } finally {
    seeded.kernel.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('MemoryFrameStore.save does not default unknown completeness to full', async () => {
  const seeded = await seedEpisode('cogmem-gate-store-default-');
  try {
    const frame = processorFrame(PROJECT, seeded.episodeId, seeded.ids, seeded.probeLabel) as unknown as MemoryFrameV1;
    delete frame.semanticCompleteness;
    frame.processor.promptVersion = 'store-default-test';
    const saved = seeded.kernel.memoryFrameStore.save({ frame, sourceFingerprint: 'store-default-fp', status: 'staged', publishStatus: 'active', now: 5_000 });
    expect(saved.semanticCompleteness).toBe('minimal');
    expect(seeded.kernel.memoryFrameStore.get(saved.frameId)).toMatchObject({ semanticCompleteness: 'minimal', publishStatus: 'active' });
    seeded.kernel.memoryFrameStore.publishStaged([saved.frameId], 5_001);
    expect(seeded.kernel.memoryFrameStore.get(saved.frameId)?.status).toBe('active');
  } finally {
    seeded.kernel.close();
    rmSync(seeded.dir, { recursive: true, force: true });
  }
});

test('input ID coverage and prompt text coverage stay separate', async () => {
  const seeded = await seedEpisode('cogmem-coverage-separate-');
  try {
    const events = seeded.ids.map((eventId) => seeded.kernel.eventStore.getEvent(eventId)!);
    const longText = `${'前'.repeat(8_100)}尾部`;
    const longFirst = { ...events[0]!, payload: { ...events[0]!.payload, text: longText } };
    const longEvents = [longFirst, events[1]!];
    const ids = inputEventCoverage(seeded.ids, longEvents);
    const text = framePromptCoverage(longEvents).textCoverage;
    expect(ids.hasBasis).toBe(true);
    expect(ids.complete).toBe(true);
    expect(text.hasBasis).toBe(true);
    expect(text.complete).toBe(false);
    expect(text.truncatedEventIds).toEqual([seeded.ids[0]]);
    const shortText = framePromptCoverage(events).textCoverage;
    expect(shortText.complete).toBe(true);
    expect(shortText.truncatedEventIds).toEqual([]);
  } finally {
    seeded.kernel.close();
  }
});
