import { expect, test } from 'bun:test';
import { join } from 'node:path';

import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { deterministicFrameFallback } from '../src/semantic/DeterministicFrameFallback.js';
import { validateMemoryFrame } from '../src/semantic/MemoryFrameValidator.js';
import { StructuredSemanticProcessor } from '../src/semantic/StructuredSemanticProcessor.js';
import { makeTempDir } from './helpers/tmp.js';

function createKernel(): MemoryKernel {
  return createMemoryKernel({ dbPath: join(makeTempDir('cogmem-frame-relations-'), 'memory.db') });
}

function frameWithRelations(relations: Array<{ sourceFrameNodeId: string; relationType: string; targetFrameNodeId: string }>) {
  const base = deterministicFrameFallback({
    projectId: 'p',
    episodeId: 'ep-1',
    events: [{ eventId: 'evt-1', occurredAt: 0 } as never],
    now: 0,
  });
  return {
    ...base,
    sourceAuthority: 'processor' as const,
    needsReview: false,
    evidenceEventIds: ['evt-1'],
    nodes: [
      ...base.nodes,
      { frameNodeId: 'n-event', dimension: 'event' as const, label: '部署决定', confidence: 0.9, evidenceEventIds: ['evt-1'] },
      { frameNodeId: 'n-topic', dimension: 'topic' as const, label: '部署', confidence: 0.9, evidenceEventIds: ['evt-1'] },
      { frameNodeId: 'n-episode', dimension: 'episode' as const, label: 'ep-1', confidence: 1, evidenceEventIds: ['evt-1'] },
      { frameNodeId: 'n-project', dimension: 'project' as const, label: 'p', confidence: 1, evidenceEventIds: ['evt-1'] },
      { frameNodeId: 'n-actor', dimension: 'actor' as const, label: '用户', confidence: 0.9, evidenceEventIds: ['evt-1'] },
      { frameNodeId: 'n-object', dimension: 'object' as const, label: '钓鱼', confidence: 0.9, evidenceEventIds: ['evt-1'] },
      { frameNodeId: 'n-entity', dimension: 'entity' as const, label: '张伟', confidence: 0.9, evidenceEventIds: ['evt-1'] },
    ],
    relations: relations.map((relation) => ({ ...relation, confidence: 0.9, evidenceEventIds: ['evt-1'] })),
  };
}

test('a preference and a relationship are relations a frame may carry', () => {
  const kernel = createKernel();
  try {
    const frame = frameWithRelations([
      { sourceFrameNodeId: 'n-actor', relationType: 'LIKES', targetFrameNodeId: 'n-object' },
      { sourceFrameNodeId: 'n-actor', relationType: 'FRIEND_OF', targetFrameNodeId: 'n-entity' },
      { sourceFrameNodeId: 'n-actor', relationType: 'FAMILY_OF', targetFrameNodeId: 'n-entity' },
    ]);
    // The vocabulary is what the model is allowed to use; these three are in it.
    expect(validateMemoryFrame(frame).valid).toBe(true);

    const saved = kernel.memoryFrameStore.save({ frame, sourceFingerprint: 'fp', status: 'active' });
    const rows = kernel.memoryFrameStore.getDatabase()
      .prepare(`SELECT relation_type FROM memory_frame_relations WHERE frame_id=?`)
      .all(saved.frameId) as Array<{ relation_type: string }>;
    expect(rows.map((row) => row.relation_type).sort()).toEqual(['FAMILY_OF', 'FRIEND_OF', 'LIKES']);
  } finally {
    kernel.close();
  }
});

test('an unknown relation is rejected at save instead of being relabelled RELATED_TO', () => {
  const kernel = createKernel();
  try {
    const frame = frameWithRelations([
      { sourceFrameNodeId: 'n-actor', relationType: 'ADMIRES', targetFrameNodeId: 'n-entity' },
    ]);
    expect(() => kernel.memoryFrameStore.save({ frame, sourceFingerprint: 'fp', status: 'active' }))
      .toThrow('invalid_memory_frame:invalid_memory_frame_relation:actor:ADMIRES:entity');
    expect(kernel.memoryFrameStore.getDatabase().prepare('SELECT COUNT(*) AS count FROM memory_frames').get()).toEqual({ count: 0 });
  } finally {
    kernel.close();
  }
});

test('the reading path rejects a claim whose relation the vocabulary does not know', async () => {
  const processor = new StructuredSemanticProcessor(async () => frameWithRelations([
    { sourceFrameNodeId: 'n-actor', relationType: 'ADMIRES', targetFrameNodeId: 'n-entity' },
  ]));
  await expect(processor.process({
    projectId: 'p',
    episodeId: 'ep-1',
    events: [{ eventId: 'evt-1', occurredAt: 0 } as never],
  })).rejects.toThrow('invalid_memory_frame_output:invalid_memory_frame_relation:actor:ADMIRES:entity');
});

test('the processor derives frame evidence from nested citations instead of dropping the frame', async () => {
  const frame = {
    schemaVersion: 'memory_frame.v1' as const,
    frameId: 'frame:evidence',
    projectId: 'p',
    episodeId: 'ep-1',
    title: '证据',
    summary: '节点引用了第二个事件，但顶层证据只列了第一个。',
    episodeKind: 'discussion',
    nodes: [
      { frameNodeId: 'node-episode', dimension: 'episode' as const, label: 'ep-1', confidence: 0.9, evidenceEventIds: ['evt-2'] },
      { frameNodeId: 'node-project', dimension: 'project' as const, label: 'p', confidence: 0.9, evidenceEventIds: ['evt-2'] },
    ],
    relations: [],
    temporalReferences: [],
    stateTransitions: [],
    confidence: 0.9,
    evidenceEventIds: ['evt-1'],
    processor: { promptVersion: 'test', generatedAt: 0 },
  };
  const processor = new StructuredSemanticProcessor(async () => frame);
  const processed = await processor.process({
    projectId: 'p',
    episodeId: 'ep-1',
    events: [{ eventId: 'evt-1', occurredAt: 0 } as never, { eventId: 'evt-2', occurredAt: 1 } as never],
  });
  expect(processed.evidenceEventIds).toEqual(['evt-1', 'evt-2']);
});

test('the processor still rejects evidence the episode never supplied', async () => {
  const processor = new StructuredSemanticProcessor(async () => ({
    ...deterministicFrameFallback({
      projectId: 'p',
      episodeId: 'ep-1',
      events: [{ eventId: 'evt-1', occurredAt: 0 } as never],
      now: 0,
    }),
    evidenceEventIds: ['evt-hallucinated'],
    nodes: deterministicFrameFallback({
      projectId: 'p',
      episodeId: 'ep-1',
      events: [{ eventId: 'evt-1', occurredAt: 0 } as never],
      now: 0,
    }).nodes.map((node) => ({ ...node, evidenceEventIds: ['evt-hallucinated'] })),
    relations: [],
  }));
  await expect(processor.process({
    projectId: 'p',
    episodeId: 'ep-1',
    events: [{ eventId: 'evt-1', occurredAt: 0 } as never],
  })).rejects.toThrow('memory_frame_evidence_scope_mismatch');
});

test('a known relation used between the wrong dimensions is rejected', async () => {
  const frame = frameWithRelations([{ sourceFrameNodeId: 'n-event', relationType: 'INVOLVES', targetFrameNodeId: 'n-topic' }]);
  const processor = new StructuredSemanticProcessor(async () => frame);
  await expect(processor.process({ projectId: 'p', episodeId: 'ep-1', episodeType: 'discussion', events: [{ eventId: 'evt-1', occurredAt: 0 } as never] }))
    .rejects.toThrow('invalid_memory_frame_output:invalid_memory_frame_relation:event:INVOLVES:topic');
});
