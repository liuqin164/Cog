import type { MemoryKernel } from '../factory.js';
import { sessionTokens } from '../session/SessionContextAssembler.js';
import { serializeUntrustedLaneText, serializeUntrustedMemory } from './UntrustedMemorySerializer.js';
import type { MemoryEvent } from '../types/index.js';
import type { ConversationTurnInput, ConversationTurnQuery, ConversationTurnRecord } from '../conversation/index.js';
import type {
  AssembleSessionContextInput,
  SessionContextAssembly,
  SessionContextItem,
  SessionDigest,
  SessionDigestInput,
  SessionRecallInput,
  SessionRecallPage,
} from '../session/index.js';
import {
  readSessionToolCalls,
  readSessionTurns,
  type SessionToolCall,
  type SessionToolCallReadInput,
  type SessionTurnRead,
  type SessionTurnReadInput,
} from '../session/index.js';
import type { KernelEvent, KernelEventFilter, KernelEventSubscription } from '../events/index.js';
import type {
  DeliverSurfacingInput,
  RecordSurfacingFeedbackInput,
  ResumeSurfacingTypeInput,
  SurfacingCandidatesInput,
  SurfacingFeedbackRecord,
  SurfacingFeedbackState,
  SurfacingPendingEntry,
  SurfacingResult,
  SurfacingResumeRecord,
} from '../surfacing/index.js';
import type {
  DeliveryBatchResult,
  DeliveryCandidateInput,
  DeliveryChannelInput,
  DeliveryDecision,
  DeliveryFeedbackInput,
  DeliveryUserState,
} from '../delivery/index.js';
import type { ChannelBinding } from '../occasion/index.js';
import type { ProcedureAssembly, ProcedureAssemblyInput } from '../procedure/index.js';
import type { CommitmentEntry, CommitmentListInput, CommitmentQuestion, CommitmentSurfacing } from '../commitment/index.js';
import type { HealthNotice, HealthReport } from '../health/index.js';
import type {
  IntentionAuditEntry,
  IntentionCloseInput,
  IntentionConvertInput,
  IntentionEntry,
  IntentionListInput,
  IntentionScheduleInput,
  IntentionUpdateInput,
  ProposeIntentionInput,
} from '../intention/index.js';
import { SoulError, type SoulProposal, type SoulSnapshot } from '../soul/index.js';
import type {
  RegisterWakeIntentionInput,
  TemporalContext,
  WakeIntention,
  WakeIntentionAuditEntry,
  WakeIntentionListInput,
  WakeTickInput,
  WakeTickResult,
} from '../temporal/index.js';
import { TraceStore } from '../observability/TraceStore.js';
import { sedimentTextRelated, sedimentTextScore } from '../store/SedimentStore.js';
import { memoryRevision } from './MemoryExclusion.js';
import { AgentRecallEngine } from './AgentRecallEngine.js';
import { AgentTurnMemoryWriter } from './AgentTurnMemoryWriter.js';
import type {
  AgentRecallQuery,
  AgentRecallResult,
  AgentTaskEventMemory,
  AgentToolCallMemory,
  AgentToolObservationMemory,
  AgentTurnMemory,
  AgentTurnMemoryResult,
  KernelAgentMemoryBackendOptions,
  RecallDecisionTraceRead,
} from './AgentMemoryTypes.js';
export * from './AgentMemoryTypes.js';
export {
  contentCueOverlap,
  contentCues,
  discriminativeProbes,
  occasionChainEvents,
  occasionDecisionFor,
  occasionEventText,
  overlapIsOnlySmallTalk,
} from './AgentRecallText.js';
const SEDIMENT_PREFIX: Record<string, string> = {
  conclusion: '[沉淀结论（非原文）] ',
  decision: '[沉淀决策（非原文）] ',
  residual: '[沉淀残留（非原文）] ',
};
interface SedimentRecordLike {
  sedimentId: string;
  text: string;
  kind: string;
  layer?: string;
  anchors?: Array<{ eventId: string; at: number }>;
}
function toSedimentItem(s: SedimentRecordLike): SessionContextItem {
  const anchors = Array.isArray(s.anchors) ? s.anchors : [];
  const first = anchors[0];
  return {
    id: s.sedimentId,
    text: `${SEDIMENT_PREFIX[String(s.kind)] ?? SEDIMENT_PREFIX.conclusion}${s.text}`,
    sourceRefs: anchors.map((anchor) => anchor.eventId),
    ...(first ? {
      anchorEvent: first.eventId,
      sourceLocator: `read mem:${first.eventId}`,
      whyMatched: `anchors=${anchors.map((anchor) => `${anchor.eventId}@${anchor.at}`).join(',')}`,
    } : {}),
  };
}
function renderedSedimentItem(item: SessionContextItem): string {
  const keys: string[] = [];
  if (item.anchorEvent) keys.push('anchorEvent=' + serializeUntrustedMemory(item.anchorEvent, 160));
  if (item.whyMatched) keys.push(serializeUntrustedMemory(item.whyMatched, 400));
  if (item.sourceLocator) keys.push('sourceLocator=' + serializeUntrustedMemory(item.sourceLocator, 200));
  if (item.sourceRefs?.length) keys.push('anchors=' + serializeUntrustedMemory(item.sourceRefs.join(','), 400));
  return `- ${serializeUntrustedLaneText(item.text)}${keys.length ? `\n  ${keys.join('; ')}` : ''}`;
}
function focusSedimentText(query: string, text: string): string {
  const clauses = (/[\u4e00-\u9fff]/u.test(text) ? text.split(/(?<=[。！？；!?;\n])|\s+/u) : text.split(/(?<=[。！？；!?;\n])/u)).map((part) => part.trim()).filter(Boolean);
  if (clauses.length <= 2) return text;
  const scored = clauses.map((clause) => ({ text: clause, score: sedimentTextScore(query, clause) })).filter((item) => item.score > 0);
  if (scored.length === 0) return text;
  const top = Math.max(...scored.map((item) => item.score));
  return scored.filter((item) => item.score === top).map((item) => item.text).join(' ');
}

export class KernelAgentMemoryBackend {
  private readonly binding?: ChannelBinding;
  private readonly agentId?: string;
  private readonly recallEngine: AgentRecallEngine;
  private readonly turnWriter: AgentTurnMemoryWriter;
  constructor(private readonly kernel: MemoryKernel, options: KernelAgentMemoryBackendOptions = {}) {
    this.binding = options.binding;
    this.agentId = options.agentId;
    this.recallEngine = new AgentRecallEngine(kernel, this.binding);
    this.turnWriter = new AgentTurnMemoryWriter(kernel);
  }
  subscribe(
    filter: KernelEventFilter,
    onEvent: (event: KernelEvent) => void,
    options: { since?: number } = {},
  ): KernelEventSubscription {
    return this.kernel.events.subscribe(filter, onEvent, options);
  }
  recentRecallDecision(input: { projectId: string; agentId: string }): RecallDecisionTraceRead {
    const db = this.kernel.factStore.getDatabase();
    const hasTraceTable = (db.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'trace_events'`).all() as unknown[]).length > 0;
    if (!hasTraceTable) return { state: 'untraced', chain: [] };
    const store = new TraceStore(db);
    const rows = store.queryByEventType('recall.result').filter((event) => {
      if (event.projectId !== undefined && event.projectId !== input.projectId) return false;
      const payload = event.payload as Record<string, unknown>;
      const named = [payload.agentId, payload.agent, payload.sourceAgent].filter((value): value is string => typeof value === 'string');
      return named.length === 0 || named.includes(input.agentId);
    });
    const last = rows[rows.length - 1];
    if (!last) return { state: 'empty', chain: [] };
    return {
      state: 'found',
      decision: {
        id: last.id,
        timestamp: last.timestamp,
        payload: last.payload,
        ...(last.parentEventId ? { parentEventId: last.parentEventId } : {}),
      },
      chain: store.getDecisionChain(last.id).map((event) => event.eventType),
    };
  }
  recordRuntimeText(input: { projectId: string; kind: string; text: string; sourceRefs?: unknown[] }): string {
    return this.kernel.eventStore.append({
      streamId: `shell-state:${input.projectId}:${input.kind}`,
      streamType: 'system',
      eventType: 'SHELL_STATE_RECORDED',
      projectId: input.projectId,
      payload: {
        kind: input.kind,
        text: input.text,
        ...(input.sourceRefs === undefined ? {} : { sourceRefs: input.sourceRefs }),
      },
    }).eventId;
  }
  readRuntimeText(eventId: string): { kind: string; text: string } | undefined {
    const payload = (this.kernel.eventStore.getEvent(eventId)?.payload ?? {}) as { kind?: unknown; text?: unknown };
    return typeof payload.kind === 'string' && typeof payload.text === 'string'
      ? { kind: payload.kind, text: payload.text }
      : undefined;
  }
  latestEventSeq(): number {
    return this.kernel.eventStore.getLatestGlobalSeq();
  }
  memoryScopeRevision(): string {
    return memoryRevision(this.kernel.eventStore.getDatabase());
  }
  latestEventId(projectId: string): string {
    return this.kernel.eventStore.queryEvents(1, 1, { projectId: [projectId], order: 'desc' }).records[0]?.eventId ?? '';
  }
  countEventsBetween(input: { projectId: string; startTime: number; endTime: number }): number {
    return this.kernel.eventStore.queryEvents(1, 1, {
      projectId: [input.projectId],
      startTime: input.startTime,
      endTime: input.endTime,
    }).total;
  }
  countPendingBindingsBetween(input: { projectId: string; startTime: number; endTime: number }): number {
    const row = this.kernel.factStore.getDatabase().prepare(`
      SELECT COUNT(*) AS c FROM pending_bindings WHERE unit_id IN (
        SELECT unit_id FROM interaction_units WHERE json_valid(message_neuron_ids_json) AND EXISTS (
          SELECT 1 FROM json_each(message_neuron_ids_json) ref
          JOIN memory_events event ON event.event_id = ref.value
          WHERE COALESCE(event.project_id,'')=? AND event.occurred_at>=? AND event.occurred_at<?
        )
      )
    `).get(input.projectId, input.startTime, input.endTime) as { c: number };
    return Number(row.c);
  }
  nextTurnSeq(threadId: string, projectId: string): number {
    return this.kernel.eventStore.getNextTurnSeq(threadId, projectId);
  }
  markToolObservationPromoted(eventId: string): boolean {
    return this.kernel.eventStore.markToolObservationPromoted(eventId);
  }
  setWalAutoCheckpoint(pages: number): void {
    this.kernel.factStore.getDatabase().exec(`PRAGMA wal_autocheckpoint=${Math.max(0, Math.trunc(pages))}`);
  }
  temporalContext(input: {
    projectId: string;
    now?: number;
    densityWindowMs?: number;
    rhythmSampleDays?: number;
    rhythmActiveHourThreshold?: number;
  }): TemporalContext {
    return this.kernel.temporalContext(input);
  }
  runWakeTick(input: WakeTickInput): WakeTickResult {
    return this.kernel.runWakeTick(input);
  }
  nextWakeAt(input: { projectId: string; agentId?: string; now?: number }): number | null {
    return this.kernel.nextWakeAt(input);
  }
  surfacingCandidates(input: SurfacingCandidatesInput): SurfacingResult {
    return this.kernel.surfacing.candidates(input, this.binding);
  }
  deliveryRoute(input: {
    projectId: string;
    candidate: DeliveryCandidateInput;
    userState: DeliveryUserState;
    channel: DeliveryChannelInput;
    now?: number;
    feedback?: DeliveryFeedbackInput;
  }): DeliveryDecision {
    const occasion = this.kernel.occasionScope.resolve(this.binding).occasion;
    return this.kernel.deliveryRouter.route({ ...input, occasion });
  }
  deliveryRouteBatch(input: {
    projectId: string;
    candidates: readonly DeliveryCandidateInput[];
    userState: DeliveryUserState;
    channel: DeliveryChannelInput;
    feedbackFor?: (candidate: DeliveryCandidateInput) => DeliveryFeedbackInput | undefined;
    now?: number;
  }): DeliveryBatchResult {
    const occasion = this.kernel.occasionScope.resolve(this.binding).occasion;
    return this.kernel.deliveryRouter.routeBatch({ ...input, occasion });
  }
  health(options: { record?: boolean; now?: number } = {}): HealthReport {
    return this.kernel.health.check(options);
  }
  healthNotice(input: {
    projectId?: string;
    userState: DeliveryUserState;
    channel: DeliveryChannelInput;
    now?: number;
  }): HealthNotice {
    const occasion = this.kernel.occasionScope.resolve(this.binding).occasion;
    return this.kernel.health.notice({ ...input, occasion });
  }
  recordSurfacingFeedback(input: RecordSurfacingFeedbackInput): SurfacingFeedbackRecord {
    return this.kernel.surfacingFeedback.record(input);
  }
  deliverSurfacing(input: DeliverSurfacingInput): SurfacingPendingEntry {
    return this.kernel.surfacingFeedback.deliver(input);
  }
  surfacingPending(input: { projectId: string }): SurfacingPendingEntry[] {
    return this.kernel.surfacingFeedback.pending(input);
  }
  surfacingFeedbackState(input: { projectId: string; now?: number }): SurfacingFeedbackState {
    return this.kernel.surfacingFeedback.state(input);
  }
  resumeSurfacingType(input: ResumeSurfacingTypeInput): SurfacingResumeRecord {
    return this.kernel.surfacingFeedback.resume(input);
  }
  registerWakeIntention(input: RegisterWakeIntentionInput): WakeIntention {
    return this.kernel.wakeIntentions.register(input);
  }
  cancelWakeIntention(intentionId: string, input: { projectId: string; now: number; reason?: string }): WakeIntention {
    return this.kernel.wakeIntentions.cancel(intentionId, input);
  }
  listWakeIntentions(input: WakeIntentionListInput): WakeIntention[] {
    return this.kernel.wakeIntentions.list(input);
  }
  auditWakeIntentions(input: { projectId: string; intentionId?: string; agentId?: string }): WakeIntentionAuditEntry[] {
    return this.kernel.wakeIntentions.audit(input);
  }
  async rememberTurn(turn: AgentTurnMemory): Promise<void> {
    await this.turnWriter.rememberTurn(turn);
  }
  async rememberTurnWithResult(turn: AgentTurnMemory): Promise<AgentTurnMemoryResult> {
    return this.turnWriter.rememberTurnWithResult(turn);
  }
  async ingestToolCall(call: AgentToolCallMemory): Promise<MemoryEvent> {
    return this.turnWriter.ingestToolCall(call);
  }
  async ingestToolObservation(observation: AgentToolObservationMemory): Promise<MemoryEvent> {
    return this.turnWriter.ingestToolObservation(observation);
  }
  async ingestTaskEvent(task: AgentTaskEventMemory): Promise<MemoryEvent> {
    return this.turnWriter.ingestTaskEvent(task);
  }
  captureConversationTurn(turn: ConversationTurnInput): Promise<ConversationTurnRecord> {
    this.kernel.health.assertWritable();
    return this.kernel.conversationCapture.captureTurn(turn);
  }
  listConversationTurns(query: ConversationTurnQuery): ConversationTurnRecord[] {
    return this.kernel.conversationCapture.listTurns(query);
  }
  sessionDigest(input: SessionDigestInput): SessionDigest {
    return this.kernel.sessionContext.digest(input);
  }
  recallSession(input: SessionRecallInput): SessionRecallPage {
    return this.kernel.sessionContext.recall(input);
  }
  sediments(input: { projectId: string; query?: string; limit?: number }): SessionContextItem[] {
    const store = (this.kernel as any).sedimentStore;
    if (!store) return [];
    const limit = input.limit ?? 5;
    const globalRaw = store.listGlobal(input.projectId) as SedimentRecordLike[];
    const relevantRaw = input.query
      ? (store.findRelevant(input.query, input.projectId, limit) as SedimentRecordLike[]).map((record) => {
          if (record.layer === 'global') return record;
          const focused = focusSedimentText(input.query!, record.text);
          return focused === record.text ? record : { ...record, text: focused };
        })
      : [];
    const merged: SedimentRecordLike[] = [];
    for (const record of [...globalRaw, ...relevantRaw]) {
      if (!record.text) continue;
      const index = merged.findIndex((kept) => kept.kind === record.kind && sedimentTextRelated(kept.text, record.text));
      if (index < 0) { merged.push(record); continue; }
      const kept = merged[index]!;
      const survivor = record.text.length > kept.text.length ? record : kept;
      survivor.anchors = [...new Map([...(kept.anchors ?? []), ...(record.anchors ?? [])].map((anchor) => [anchor.eventId, anchor])).values()];
      if (survivor !== kept) merged[index] = survivor;
    }
    const laneHeader = '[sediment: included conclusions/decisions/residuals are not raw transcript]';
    let gTokens = sessionTokens(laneHeader);
    const out: SessionContextItem[] = [];
    for (const record of merged) {
      const item = toSedimentItem(record);
      if (record.layer === 'global') {
        const tokens = sessionTokens(`\n${renderedSedimentItem(item)}`);
        if (gTokens + tokens > 300) continue;
        gTokens += tokens;
      }
      out.push(item);
    }
    const injected = out.slice(0, 20);
    store.touchRecalled(injected.map((item) => item.id));
    return injected;
  }
  assembleSessionContext(input: AssembleSessionContextInput): SessionContextAssembly {
    return this.kernel.sessionContext.assemble(input);
  }
  sessionTurns(input: SessionTurnReadInput): SessionTurnRead {
    return readSessionTurns(this.kernel.factStore.getDatabase(), input);
  }
  sessionToolCalls(input: SessionToolCallReadInput): SessionToolCall[] {
    return readSessionToolCalls(this.kernel.factStore.getDatabase(), input);
  }
  taskProcedureRecorded(input: { projectId: string; declarationEventId: string }): boolean {
    const row = this.kernel.factStore.getDatabase().query(`
      SELECT 1
      FROM memory_events
      WHERE event_type = 'RAW_EVENT_RECORDED'
        AND raw_event_type = 'task_event'
        AND COALESCE(project_id, '') = ?
        AND json_valid(payload_json)
        AND json_extract(payload_json, '$.metadata.procedure.declarationEventId') = ?
      LIMIT 1
    `).get(input.projectId, input.declarationEventId);
    return row !== null && row !== undefined;
  }
  soul(): SoulSnapshot {
    return this.kernel.soul.snapshot(this.requireSoulAgent());
  }
  proposeSoulEdit(input: {
    content: string;
    reason?: string;
    sourceRefs: string[];
    counterexample?: string;
    noCounterexampleScope?: string;
  }): SoulProposal {
    return this.kernel.soul.propose({
      agentId: this.requireSoulAgent(),
      content: input.content,
      reason: input.reason,
      sourceRefs: input.sourceRefs,
      counterexample: input.counterexample,
      noCounterexampleScope: input.noCounterexampleScope,
    });
  }
  private requireSoulAgent(): string {
    if (!this.agentId) throw new SoulError('agent_id_required');
    return this.agentId;
  }
  private requireBoundAgent(): string {
    if (!this.agentId) throw new Error('agent_id_required');
    return this.agentId;
  }
  assembleTaskProcedures(input: ProcedureAssemblyInput): ProcedureAssembly {
    return this.kernel.procedures.assembleTask(input);
  }
  listCommitments(input: CommitmentListInput): CommitmentEntry[] {
    return this.kernel.commitments.list(input);
  }
  surfaceCommitments(input: { projectId: string; owner?: CommitmentEntry['owner']; now?: number; limit?: number }): CommitmentSurfacing[] {
    return this.kernel.commitments.surfaceDue(input);
  }
  askCommitments(input: { projectId: string; now?: number; limit?: number }): CommitmentQuestion[] {
    return this.kernel.commitments.askOnce(input);
  }
  dismissCommitment(input: { projectId: string; commitmentId: string; now?: number }): CommitmentEntry {
    return this.kernel.commitments.dismiss(input);
  }
  snoozeCommitment(input: {
    projectId: string;
    commitmentId: string;
    resumeAt: number;
    reason?: string;
    now?: number;
  }): CommitmentEntry {
    return this.kernel.commitments.snooze(input);
  }
  rescheduleCommitment(input: {
    projectId: string;
    commitmentId: string;
    dueAt: number;
    reason?: string;
    evidenceEventId?: string;
    now?: number;
  }): CommitmentEntry {
    return this.kernel.commitments.reschedule(input);
  }
  listIntentions(input: IntentionListInput): IntentionEntry[] {
    return this.kernel.intentions.list(input);
  }
  auditIntentions(input: { projectId: string; intentionId?: string }): IntentionAuditEntry[] {
    return this.kernel.intentions.audit(input);
  }
  proposeIntention(input: Omit<ProposeIntentionInput, 'agentId'>): IntentionEntry {
    return this.kernel.intentions.propose({ ...input, agentId: this.requireBoundAgent() });
  }
  updateIntention(input: IntentionUpdateInput): IntentionEntry {
    return this.kernel.intentions.update(input);
  }
  closeIntention(input: IntentionCloseInput): IntentionEntry {
    return this.kernel.intentions.close(input);
  }
  convertIntention(input: IntentionConvertInput): IntentionEntry {
    return this.kernel.intentions.convert(input);
  }
  scheduleIntention(input: IntentionScheduleInput): IntentionEntry {
    return this.kernel.intentions.schedule(input);
  }
  recall(query: AgentRecallQuery): AgentRecallResult {
    return this.recallEngine.recall(query);
  }
  visibleCommitmentEntries(input: { projectId: string; agentId: string; now?: number; limit?: number; statuses?: CommitmentListInput['statuses'] }): CommitmentEntry[] {
    return this.recallEngine.visibleCommitmentEntries(input);
  }
}
