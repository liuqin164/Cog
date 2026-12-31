import type { CommitmentEntry } from '../commitment/index.js';
import { commitmentEvidenceKey, sourceBackedCommitments } from '../commitment/CommitmentRecognition.js';
import { recognizeIntentions } from '../intention/IntentionRecognition.js';
import { createHash } from 'node:crypto';
import type { ProspectiveMemoryRecord, ProspectiveMemoryService } from '../prospective/index.js';
import type { MemoryEvent } from '../types/index.js';
import type { CandidateReviewRecord, CandidateReviewStore } from './CandidateReviewStore.js';
import type { DeepWriteCandidateRecord, DeepWriteCandidateStore } from './DeepWriteCandidateStore.js';

export interface CommitmentReceiptReviewInput {
  projectId: string;
  sourceEventId: string;
  action: 'confirm' | 'intention' | 'forget';
  actor: string;
  content?: string;
  dueAt?: number;
  surface?: string;
}

export function recordCommitmentReceiptReview(
  candidates: DeepWriteCandidateStore,
  reviews: CandidateReviewStore,
  input: CommitmentReceiptReviewInput,
): CandidateReviewRecord {
  const action = input.action === 'confirm' ? 'approve' as const : 'reject' as const;
  const candidateId = `commitment-receipt:${input.sourceEventId}`;
  const candidate: DeepWriteCandidateRecord | null = candidates.getCandidate(candidateId);
  if (!candidate) {
    if (!candidates.getRun(candidateId)) {
      candidates.insertRun({
        runId: candidateId,
        projectId: input.projectId,
        sourceNeuronIds: [],
        mode: 'commitment_receipt',
        promptHash: candidateId,
        outputHash: candidateId,
        status: 'succeeded',
      });
    }
    candidates.insertCandidates([{
      candidateId,
      runId: candidateId,
      candidateType: 'commitment_receipt',
      status: 'needs_confirmation',
      confidence: 1,
      content: {
        projectId: input.projectId,
        sourceEventId: input.sourceEventId,
        statement: input.content,
        source: 'rule_extraction',
        dueAt: input.dueAt,
      },
      evidence: [{ eventId: input.sourceEventId, role: 'user' }],
    }]);
  }
  return reviews.insert({
    candidateId,
    projectId: input.projectId,
    action,
    actor: input.actor,
    reason: `commitment_receipt_${input.action}`,
    fromStatus: 'needs_confirmation',
    toStatus: action === 'approve' ? 'promoted' : 'rejected',
    surface: input.surface ?? 'receipt',
    decision: {
      kind: 'commitment_receipt',
      target: input.action,
      sourceEventId: input.sourceEventId,
      content: input.content,
      dueAt: input.dueAt,
    },
  });
}

export interface CommitmentReceiptKernelPorts {
  events: {
    getEvent(eventId: string): MemoryEvent | null;
    getProjectTimeZone(): string | undefined;
    append(input: {
      streamId: string;
      streamType: 'system';
      eventType: MemoryEvent['eventType'];
      projectId: string;
      sourceId?: string;
      occurredAt: number;
      payload: Record<string, unknown>;
    }): unknown;
  };
  commitments: {
    compile(input: { projectId: string; now: number }): unknown;
    list(input: { projectId: string; now: number }): CommitmentEntry[];
    findReceiptMatches(input: { projectId: string; sourceEventId: string; owner: 'user' | 'agent' | 'third-party'; agentId?: string; content: string; dueAt?: number; dueCondition?: string; recipient?: string; now?: number }): CommitmentEntry[];
    cancel(input: { projectId: string; commitmentId: string; evidenceEventId: string; now: number }): unknown;
  };
  prospective: Pick<ProspectiveMemoryService, 'propose'>;
  review: { reviewCommitmentReceipt(input: CommitmentReceiptReviewInput): CandidateReviewRecord };
}

interface ReceiptTarget {
  kind: 'commitment' | 'intention';
  content: string;
  owner: 'user' | 'agent' | 'third-party';
  dueAt?: number;
  dueCondition?: string;
  recipient?: string;
  agentId?: string;
}
function eventAgentId(event: MemoryEvent): string | undefined {
  if (event.payload && typeof event.payload === 'object' && 'metadata' in event.payload) {
    const metadata = event.payload.metadata;
    if (metadata && typeof metadata === 'object' && 'sourceAgent' in metadata && typeof metadata.sourceAgent === 'string' && metadata.sourceAgent.trim()) {
      return metadata.sourceAgent.trim();
    }
  }
  const match = /^([A-Za-z][\w-]*):/.exec(event.sourceId ?? '');
  return match?.[1];
}
function locateReceiptTarget(event: MemoryEvent, input: CommitmentReceiptReviewInput, timeZone?: string): ReceiptTarget | undefined {
  const source = eventText(event.payload).trim();
  if (!source) return undefined;
  const role = event.role ?? 'user';
  const wanted = input.content?.trim() ? commitmentEvidenceKey(input.content) : '';
  const commitments = (wanted
    ? sourceBackedCommitments({ text: source, role, occurredAt: event.occurredAt, timeZone, content: input.content! })
    : sourceBackedCommitments({ text: source, role, occurredAt: event.occurredAt, timeZone }))
    .filter((signal) => !wanted || commitmentEvidenceKey(signal.content) === wanted);
  const intentions = recognizeIntentions({ text: source, role, occurredAt: event.occurredAt, timeZone })
    .filter((signal) => !wanted || commitmentEvidenceKey(signal.content) === wanted);
  if (commitments.length > 1 || intentions.length > 1) return undefined;
  if (commitments.length === 1 && intentions.length === 0) {
    const signal = commitments[0]!;
    return {
      kind: 'commitment', content: signal.content, owner: signal.owner, ...(signal.dueAt !== undefined ? { dueAt: signal.dueAt } : {}),
      ...(signal.dueCondition ? { dueCondition: signal.dueCondition } : {}), ...(signal.recipient ? { recipient: signal.recipient } : {}),
      ...(signal.owner === 'agent' ? { agentId: eventAgentId(event) } : {}),
    };
  }
  if (intentions.length === 1 && commitments.length === 0) {
    const signal = intentions[0]!;
    const owner = role === 'assistant' || role === 'agent' ? 'agent' : 'user';
    return {
      kind: 'intention', content: signal.content, owner, ...(signal.dueAt !== undefined ? { dueAt: signal.dueAt } : {}),
      ...(owner === 'agent' ? { agentId: eventAgentId(event) } : {}),
    };
  }
  return undefined;
}
function findExactCommitment(
  ports: CommitmentReceiptKernelPorts,
  projectId: string,
  sourceEventId: string,
  target: ReceiptTarget,
  now: number,
): { status: 'unique'; entry: CommitmentEntry } | { status: 'none' | 'ambiguous' } {
  const matches = ports.commitments.findReceiptMatches({
    projectId, sourceEventId, owner: target.owner, agentId: target.agentId, content: target.content,
    dueAt: target.dueAt, dueCondition: target.dueCondition, recipient: target.recipient, now,
  });
  if (matches.length === 1) return { status: 'unique', entry: matches[0]! };
  return { status: matches.length > 1 ? 'ambiguous' : 'none' };
}
export function reviewKernelCommitmentReceipt(
  ports: CommitmentReceiptKernelPorts,
  input: CommitmentReceiptReviewInput & { now?: number },
): { review: CandidateReviewRecord; commitment?: CommitmentEntry; intention?: ProspectiveMemoryRecord } {
  const event = ports.events.getEvent(input.sourceEventId);
  if (!event || event.projectId !== input.projectId) throw new Error('invalid_commitment_evidence');
  const now = input.now ?? Date.now();
  const target = locateReceiptTarget(event, input, ports.events.getProjectTimeZone() ?? undefined);
  const reviewContent = target?.content ?? input.content ?? eventText(event.payload);
  const review = ports.review.reviewCommitmentReceipt({ ...input, content: reviewContent, ...(target?.dueAt !== undefined ? { dueAt: target.dueAt } : { dueAt: undefined }) });
  if (input.action === 'intention') {
    if (!target) return { review };
    const intention = ports.prospective.propose({
      projectId: input.projectId,
      candidateType: 'intention',
      canonicalKey: `${input.sourceEventId}:${target.owner}:${commitmentEvidenceKey(target.content)}`,
      title: target.content,
      evidenceEventIds: [input.sourceEventId],
      proposedBy: 'deterministic',
      ...(target.dueAt !== undefined ? { dueAt: target.dueAt } : {}),
    });
    return { review, intention };
  }
  if (!target) return { review };
  ports.commitments.compile({ projectId: input.projectId, now });
  const found = findExactCommitment(ports, input.projectId, input.sourceEventId, target, now);
  if (input.action === 'confirm') {
    if (found.status === 'unique') return { review, commitment: found.entry };
    if (found.status === 'ambiguous') return { review };
    const commitment = openTentativeCommitment(ports, input, event, target, now);
    return { review, ...(commitment ? { commitment } : {}) };
  }
  if (found.status === 'unique') {
    ports.commitments.cancel({
      projectId: input.projectId,
      commitmentId: found.entry.commitmentId,
      evidenceEventId: input.sourceEventId,
      now,
    });
  }
  return { review };
}
function openTentativeCommitment(
  ports: CommitmentReceiptKernelPorts,
  input: CommitmentReceiptReviewInput,
  event: MemoryEvent,
  target: ReceiptTarget,
  now: number,
): CommitmentEntry | undefined {
  const commitmentId = `commitment-${createHash('sha256')
    .update(`${input.projectId}\u0000${input.sourceEventId}\u0000receipt-tentative\u0000${target.owner}\u0000${target.agentId ?? ''}\u0000${commitmentEvidenceKey(target.content)}`)
    .digest('hex').slice(0, 20)}`;
  ports.events.append({
    streamId: `commitment:${commitmentId}`,
    streamType: 'system',
    eventType: 'COMMITMENT_OPENED',
    projectId: input.projectId,
    sourceId: 'commitment',
    occurredAt: now,
    payload: {
      commitmentId,
      owner: target.owner,
      content: target.content,
      ...(target.agentId ? { agentId: target.agentId } : {}),
      ...(target.dueAt !== undefined ? { dueAt: target.dueAt } : {}),
      ...(target.dueCondition ? { dueCondition: target.dueCondition } : {}),
      ...(target.recipient ? { recipient: target.recipient } : {}),
      confidence: 'tentative',
      sourceRefs: [{ eventId: event.eventId }],
      openedAt: event.occurredAt,
      projectId: input.projectId,
      version: 1,
    },
  });
  const found = findExactCommitment(ports, input.projectId, input.sourceEventId, target, now);
  return found.status === 'unique' ? found.entry : undefined;
}

function eventText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const text = (payload as { text?: unknown }).text;
  return typeof text === 'string' ? text : '';
}
