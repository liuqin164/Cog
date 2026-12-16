import type { MemoryDimension, MemoryRelationType } from './MemoryFrameTypes.js';

type Endpoint = readonly [MemoryDimension, MemoryRelationType, MemoryDimension];

const CONSTRAINTS: Endpoint[] = [
  ['actor', 'PARTICIPATED_IN', 'event'], ['actor', 'PARTICIPATED_IN', 'raw_event'], ['actor', 'PERFORMED', 'task'], ['event', 'PART_OF_PROJECT', 'project'],
  ['event', 'PART_OF_EVENT', 'event'], ['event', 'ADDRESSES_ISSUE', 'issue'], ['event', 'OCCURRED_ON', 'time'], ['raw_event', 'OCCURRED_ON', 'time'], ['episode', 'OCCURRED_ON', 'time'],
  ['event', 'OCCURRED_IN', 'location'], ['task', 'ADVANCES_TASK', 'event'], ['event', 'ADVANCES_TASK', 'task'], ['task', 'HAS_STATE', 'state'],
  ['issue', 'ABOUT_TOPIC', 'topic'], ['topic', 'NARROWER_THAN', 'topic'], ['topic', 'BROADER_THAN', 'topic'], ['episode', 'SUPPORTED_BY', 'event'], ['episode', 'SUPPORTED_BY', 'raw_event'],
  ['event', 'INVOLVES', 'entity'], ['event', 'INVOLVES', 'object'], ['task', 'INVOLVES', 'object'], ['object', 'LOCATED_AT', 'location'], ['object', 'HAS_STATE', 'state'], ['task', 'DEPENDS_ON', 'task'], ['task', 'BLOCKED_BY', 'issue'],
  ['entity', 'HAS_STATE', 'state'], ['event', 'HAS_STATE', 'state'], ['event', 'DERIVED_FROM', 'event'], ['event', 'SAME_EVENT', 'event'], ['issue', 'SAME_ISSUE', 'issue'],
  ['episode', 'FOLLOWS_UP', 'episode'], ['episode', 'RELATED_TO', 'episode'], ['episode', 'CORRECTS', 'episode'], ['episode', 'CONTRADICTS', 'episode'], ['episode', 'SUPERSEDES', 'episode'],
  ['event', 'LOCATED_AT', 'location'], ['event', 'CHANGED_FROM', 'state'], ['event', 'CHANGED_TO', 'state'], ['event', 'ABOUT_TOPIC', 'topic'], ['event', 'ADDRESSES_ISSUE', 'issue'],
  ['episode', 'PART_OF_PROJECT', 'project'], ['episode', 'PART_OF_EVENT', 'event'], ['episode', 'SUPPORTED_BY', 'event'],
  ['actor', 'LIKES', 'entity'], ['actor', 'LIKES', 'object'], ['actor', 'LIKES', 'topic'], ['actor', 'LIKES', 'event'], ['actor', 'LIKES', 'actor'],
  ['actor', 'FRIEND_OF', 'actor'], ['actor', 'FRIEND_OF', 'entity'],
  ['actor', 'FAMILY_OF', 'actor'], ['actor', 'FAMILY_OF', 'entity'],
];

export function isKnownRelationType(relation: string): relation is MemoryRelationType {
  return CONSTRAINTS.some(([, known]) => known === relation);
}

export function normalizeRelationType(relation: string): MemoryRelationType {
  return isKnownRelationType(relation) ? relation : 'RELATED_TO';
}

export function normalizeFrameRelations<T>(frame: T): T {
  const candidate = frame as { sourceAuthority?: string; nodes?: unknown; relations?: unknown } | null;
  if (!candidate || typeof candidate !== 'object' || candidate.sourceAuthority !== 'processor' || !Array.isArray(candidate.relations)) return frame;
  const dimensions = new Map<string, string>();
  if (Array.isArray(candidate.nodes)) {
    for (const node of candidate.nodes as Array<{ frameNodeId?: unknown; dimension?: unknown }>) {
      if (node && typeof node.frameNodeId === 'string' && typeof node.dimension === 'string') dimensions.set(node.frameNodeId, node.dimension);
    }
  }
  return {
    ...candidate,
    relations: candidate.relations.map((relation: { relationType?: unknown; sourceFrameNodeId?: unknown; targetFrameNodeId?: unknown }) => {
      if (!relation || typeof relation !== 'object' || typeof relation.relationType !== 'string') return relation;
      const relationType = normalizeRelationType(relation.relationType);
      const source = typeof relation.sourceFrameNodeId === 'string' ? dimensions.get(relation.sourceFrameNodeId) : undefined;
      const target = typeof relation.targetFrameNodeId === 'string' ? dimensions.get(relation.targetFrameNodeId) : undefined;
      if (source && target && !relationConstraintRegistry.isAllowed(source as MemoryDimension, relationType, target as MemoryDimension)) {
        return { ...relation, relationType: 'RELATED_TO' };
      }
      return { ...relation, relationType };
    }),
  } as T;
}

export const RELATION_ENDPOINTS_TEXT = CONSTRAINTS.map(([source, relation, target]) => `${source} -[${relation}]-> ${target}`).join('; ');

export class RelationConstraintRegistry {
  isAllowed(source: MemoryDimension, relation: MemoryRelationType, target: MemoryDimension): boolean {
    if (relation === 'RELATED_TO') return true;
    return CONSTRAINTS.some(([s, r, t]) => s === source && r === relation && t === target);
  }

  validate(source: MemoryDimension, relation: MemoryRelationType, target: MemoryDimension): void {
    if (!this.isAllowed(source, relation, target)) throw new Error(`invalid_memory_frame_relation:${source}:${relation}:${target}`);
  }
}

export const relationConstraintRegistry = new RelationConstraintRegistry();
