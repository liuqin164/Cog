import type { MemoryEvent } from '../types/index.js';
import type { MemoryTaxonomy } from '../config/MemoryTaxonomy.js';
import { validateMemoryFrame } from './MemoryFrameValidator.js';
import { normalizeFrameRelations } from './RelationConstraintRegistry.js';
import type { MemoryFrameV1 } from './MemoryFrameTypes.js';

export interface StructuredSemanticProcessorInput { projectId: string; episodeId: string; events: MemoryEvent[]; episodeType?: MemoryFrameV1['episodeKind']; }
export type StructuredFrameGenerator = (input: StructuredSemanticProcessorInput) => Promise<unknown>;

export class StructuredSemanticProcessor {
  constructor(private readonly generate: StructuredFrameGenerator, private readonly taxonomy?: MemoryTaxonomy) {}

  async process(input: StructuredSemanticProcessorInput): Promise<MemoryFrameV1> {
    // Normalise before validating: one word outside the vocabulary must not
    // cost the whole reading (see normalizeFrameRelations).
    const allowed = new Set(input.events.map((event) => event.eventId));
    const result = validateMemoryFrame(normalizeFrameEvidence(normalizeFrameRelations(await this.generate(input)), allowed), { taxonomy: this.taxonomy });
    if (!result.valid || !result.frame) throw new Error(`invalid_memory_frame_output:${result.errors.join(',')}`);
    if (result.frame.projectId !== input.projectId || result.frame.episodeId !== input.episodeId) throw new Error('memory_frame_scope_mismatch');
    if (!result.frame.evidenceEventIds.every((id) => allowed.has(id))) throw new Error('memory_frame_evidence_scope_mismatch');
    return result.frame;
  }
}

function normalizeFrameEvidence(value: unknown, allowed: Set<string>): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const frame = value as Record<string, unknown>;
  const evidence = new Set<string>(Array.isArray(frame.evidenceEventIds) ? frame.evidenceEventIds.filter((id): id is string => typeof id === 'string') : []);
  for (const key of ['nodes', 'relations', 'temporalReferences', 'stateTransitions']) {
    const items = Array.isArray(frame[key]) ? frame[key] as unknown[] : [];
    for (const item of items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const ids = (item as Record<string, unknown>).evidenceEventIds;
      if (!Array.isArray(ids)) continue;
      for (const id of ids) if (typeof id === 'string' && allowed.has(id)) evidence.add(id);
    }
  }
  return { ...frame, evidenceEventIds: [...evidence] };
}
