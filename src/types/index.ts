export type NeuronType = 'code' | 'chat' | 'doc' | 'command' | 'file' | 'agent_finding' | 'agent_observation' | 'skill' | 'semantic_consolidation' | 'cross_domain_principle';
export type NeuronStatus = 'active' | 'cold' | 'suspect' | 'archived';
export type SourceType = 'user_input' | 'llm_inference' | 'rule_extraction' | 'verified_fact' | 'external_tool';
export type MemoryImportanceLevel = 'low' | 'normal' | 'important' | 'permanent';
export type MemoryEventRole = 'user' | 'assistant' | 'agent' | 'tool' | 'system' | 'narrator' | 'other';
export type MemoryEventCausalityType =
  | 'replies_to'
  | 'tool_result_for'
  | 'derived_from'
  | 'summarizes'
  | 'corrects'
  | 'supersedes'
  | 'triggered_by';
export type OrderingConfidence = 'high' | 'medium' | 'low';
export type MemoryRawEventType =
  | 'message'
  | 'tool_call'
  | 'tool_result'
  | 'memory_write'
  | 'correction'
  | 'summary'
  | 'action_result'
  | 'task_event';
export interface SkillNeuronMetadata {
  skillId: string;
  skillVersion: string;
  description: string;
  intentTags: string[];
  capabilityIds: string[];
  executionCount: number;
  successCount: number;
  lastExecutedAt?: number;
  lastFailureReason?: string;
  evolutionProposalId?: string;
  consecutiveFailureCount?: number;
  declarativeLinks?: string[];
}
export interface NeuronMetadata {
  projectId?: string;
  topicPath?: string;
  filePath?: string;
  type: NeuronType;
  createdAt: number;
  updatedAt?: number;
  lastActivated?: number;
  activationCount?: number;
  aaak_summary?: string;
  tags?: string[];
  status?: NeuronStatus;
  stability?: number;
  repetitions?: number;
  confidence?: number;
  sourceType?: SourceType;
  fileSize?: number;
  mimeType?: string;
  originalName?: string;
  blobPath?: string;
  fileId?: string;
  sourceEventId?: string;
  importanceLevel?: MemoryImportanceLevel;
  isPinned?: boolean;
  skillMeta?: SkillNeuronMetadata;
  proceduralLink?: {
    skillId: string;
    linkType: 'origin' | 'refinement_evidence';
  };
  communityId?: string;
  lastReinforcedAt?: number;
  sourceRefs?: MemorySourceRef[];
}
export interface NeuronCoordinates {
  T: number;
  S: [number, number, number];
  V: number[];
}
export interface Neuron {
  id: string;
  content: string;
  prev_hash: string;
  self_hash: string;
  coordinates: NeuronCoordinates;
  synapses: Synapse[];
  metadata: NeuronMetadata;
}
export type SynapseType = 'Caused_by' | 'Sequence' | 'Similar' | 'Referenced' | 'Overrides';
export interface Synapse {
  targetId: string;
  type: SynapseType;
  weight: number;
}
export interface EmbeddingConfig {
  model: string;
  cacheDir: string;
  quantized: boolean;
  maxSequenceLength: number;
}
export interface IngestInput {
  content: string;
  projectId?: string;
  topicPath?: string;
  filePath?: string;
  type?: NeuronType;
  tags?: string[];
  createdAt?: number;
  updatedAt?: number;
  sourceType?: SourceType;
  source?: string;
  sourceEventId?: string;
  sourceRefs?: MemorySourceRef[];
  importanceLevel?: MemoryImportanceLevel;
  isPinned?: boolean;
}
export type StreamType = 'neuron' | 'belief' | 'file' | 'chain' | 'thread' | 'system';
export type MemoryEventType =
  | 'RAW_EVENT_RECORDED'
  | 'INGESTED'
  | 'ACTIVATED'
  | 'BELIEF_UPSERTED'
  | 'BELIEF_RECALIBRATED'
  | 'BELIEF_SUPERSEDED'
  | 'BELIEF_REVOKED'
  | 'TOPOLOGY_COMPILED'
  | 'COGNITIVE_GRAPH_COMPILED'
  | 'ARCHIVED'
  | 'RESTORED'
  | 'INDEX_REBUILT'
  | 'RUNTIME_STATE_UPDATED'
  | 'RUNTIME_TRANSITION_RECORDED'
  | 'SHELL_STATE_RECORDED'
  | 'POLICY_EXECUTION_UPDATED'
  | 'WAKE_INTENTION_SET'
  | 'WAKE_INTENTION_CANCELLED'
  | 'WAKE_INTENTION_FIRED'
  | 'PROFILE_ENTRY_COMPILED'
  | 'PROFILE_ENTRY_CORRECTED'
  | 'PROFILE_ENTRY_RETIRED'
  | 'PROFILE_LEDGER_RECOMPILED'
  | 'PROFILE_SNAPSHOT_COMPILED'
  | 'PROFILE_SNAPSHOT_DEPRECATED'
  | 'PROFILE_SNAPSHOT_ROLLED_BACK'
  | 'SURFACING_DELIVERED'
  | 'SURFACING_FEEDBACK_RECORDED'
  | 'SURFACING_TYPE_RESUMED'
  | 'PROCEDURE_ENTRY_COMPILED'
  | 'PROCEDURE_ENTRY_RETIRED'
  | 'PROCEDURE_BOOK_RECOMPILED'
  | 'COMMITMENT_OPENED'
  | 'COMMITMENT_UPDATED'
  | 'COMMITMENT_CLOSED'
  | 'COMMITMENT_SURFACED'
  | 'COMMITMENT_ASKED'
  | 'COMMITMENT_DISMISSED'
  | 'COMMITMENT_SNOOZED'
  | 'COMMITMENT_RESCHEDULED'
  | 'COMMITMENT_SKIPPED'
  | 'INTENTION_OPENED'
  | 'INTENTION_UPDATED'
  | 'INTENTION_CLOSED'
  | 'GOAL_OPENED'
  | 'GOAL_UPDATED'
  | 'GOAL_PROGRESS'
  | 'GOAL_CLOSED';
export interface MemoryEvent<TPayload = Record<string, unknown>> {
  eventId: string;
  globalSeq?: number;
  streamId: string;
  streamType: StreamType;
  eventType: MemoryEventType;
  rawEventType?: MemoryRawEventType;
  eventVersion: number;
  projectId?: string;
  workspaceId?: string;
  actorId?: string;
  causationId?: string;
  correlationId?: string;
  sourceNeuronId?: string;
  sourceId?: string;
  contentHash?: string;
  threadId?: string;
  sessionId?: string;
  localDate?: string;
    localDateSource?: 'explicit' | 'generated_explicit_timezone' | 'generated_project_timezone' | 'generated_host_timezone' | 'generated_utc_fallback' | 'generated_utc' | 'legacy_unknown';
  threadSeq?: number;
  turnId?: string;
  turnSeq?: number;
  eventOrdinal?: number;
  role?: MemoryEventRole;
  parentEventId?: string;
  prevEventId?: string;
  nextEventId?: string;
  causalityType?: MemoryEventCausalityType;
  sourceOffset?: number;
  lineStart?: number;
  lineEnd?: number;
  charStart?: number;
  charEnd?: number;
  orderingConfidence?: OrderingConfidence;
  occurredAt: number;
  payload: TPayload;
  payloadHash: string;
  createdAt: number;
  ingestedAt?: number;
}
export interface MemorySourceRef {
  eventId?: string;
  eventType?: string;
  sourceId?: string;
  sourcePath?: string;
  sourceType?: string;
  recordId?: string;
  contentHash?: string;
  threadId?: string;
  sessionId?: string;
  turnId?: string;
  parentEventId?: string;
  prevEventId?: string;
  nextEventId?: string;
  causalityType?: MemoryEventCausalityType;
  role?: MemoryEventRole;
  threadSeq?: number;
  turnSeq?: number;
  eventOrdinal?: number;
  sourceOffset?: number;
  lineStart?: number;
  lineEnd?: number;
  charStart?: number;
  charEnd?: number;
  orderingConfidence?: OrderingConfidence;
  metadata?: Record<string, unknown>;
}
export interface MemoryEventContext {
  event: MemoryEvent;
  before: MemoryEvent[];
  after: MemoryEvent[];
  parent?: MemoryEvent;
  children: MemoryEvent[];
}
export type ScopeType = 'global' | 'project' | 'session' | 'agent' | 'file';
export type BeliefStatus = 'active' | 'superseded' | 'revoked' | 'suspect' | 'expired';
export type BeliefValidityKind = 'open' | 'time_range' | 'conditional' | 'revoked';
export interface BeliefValue {
  raw: string;
  normalized?: string;
  json?: unknown;
  type: 'string' | 'number' | 'boolean' | 'json' | 'enum';
}
export interface BeliefRecord {
  id: string;
  projectId?: string;
  scope: ScopeType;
  subject: string;
  predicate: string;
  objectValue: BeliefValue;
  canonicalKey: string;
  confidence: number;
  trustScore: number;
  sourceNeuronId?: string;
  sourceEventId?: string;
  sourceType: SourceType;
  validityKind: BeliefValidityKind;
  validFrom: number;
  validTo?: number;
  supersedesBeliefId?: string;
  supersededByBeliefId?: string;
  contradictionGroup?: string;
  status: BeliefStatus;
  explanation?: string;
  metadata?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}
export interface BeliefEvidenceRecord {
  beliefId: string;
  neuronId?: string;
  eventId?: string;
  evidenceType: 'source' | 'support' | 'conflict' | 'verification';
  weight: number;
  createdAt: number;
}
export interface BeliefCandidate {
  projectId?: string;
  scope: ScopeType;
  subject: string;
  predicate: string;
  objectValue: BeliefValue;
  confidence: number;
  trustScore?: number;
  sourceNeuronId?: string;
  sourceEventId?: string;
  sourceType: SourceType;
  validityKind?: BeliefValidityKind;
  validFrom?: number;
  validTo?: number;
  explanation?: string;
  metadata?: Record<string, unknown>;
  canonicalKeyDiscriminator?: string;
  extractionReason:
    | 'explicit_user_statement'
    | 'decision_statement'
    | 'tool_verified_fact'
    | 'preference_signal'
    | 'workflow_rule';
}
export interface BeliefConflictCandidate {
  existing: BeliefRecord;
  incoming: BeliefCandidate;
  reason:
    | 'same_canonical_key'
    | 'contradictory_value'
    | 'overlapping_time_range'
    | 'same_value'
    | 'scope_conflict';
}
export interface BeliefRevisionDecision {
  action: 'insert' | 'supersede_existing' | 'reject_incoming' | 'coexist_conditional' | 'revoke_existing';
  supersedeBeliefIds?: string[];
  rejectReason?: string;
  contradictionGroup?: string;
  normalizedMetadata?: Record<string, unknown>;
}
export interface EventAuditPage {
  page: number;
  pageSize: number;
  total: number;
  records: MemoryEvent[];
  appliedFilters?: {
    streamId?: string[];
    streamType?: StreamType[];
    eventType?: MemoryEventType[];
    actorId?: string[];
    causationId?: string[];
    correlationId?: string[];
    projectId?: string[];
    workspaceId?: string[];
    threadId?: string[];
    sessionId?: string[];
    localDate?: string;
    startTime?: number;
    endTime?: number;
    sinceGlobalSeq?: number;
    untilGlobalSeq?: number;
    order?: 'asc' | 'desc';
  };
}
