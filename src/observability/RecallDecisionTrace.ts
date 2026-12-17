
import { redactSecretText } from '../security/SecretPatterns.js';
import { TraceStore } from './TraceStore.js';
import { TraceWriter } from './TraceWriter.js';

export const RECALL_TRACE_MAX_ROWS = 5000;

const ID_LIMIT = 20;

const PRUNE_EVERY = 256;

const QUERY_LIMIT = 300;

export interface RecallTraceSuppression {
  reason: string;
  count: number;
  ids?: string[];
}

export interface RecallTraceFacts {
  projectId: string;
  agentId?: string;
  query: string;
  lane: string;
  reason: string;
  selectedIds: string[];
  suppressed?: RecallTraceSuppression[];
  rewrite?: { source: string; termCount: number };
}

function bounded(ids: readonly string[]): string[] {
  return ids.slice(0, ID_LIMIT);
}

export function recallTracePayload(facts: RecallTraceFacts): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    query: redactSecretText(facts.query).text.slice(0, QUERY_LIMIT),
    lane: facts.lane,
    reason: facts.reason,
    selectedIds: bounded(facts.selectedIds),
  };
  if (facts.agentId) payload.agentId = facts.agentId;
  if (facts.suppressed?.length) {
    payload.suppressed = facts.suppressed.map((entry) => ({
      reason: entry.reason,
      count: entry.count,
      ...(entry.ids?.length ? { ids: bounded(entry.ids) } : {}),
    }));
  }
  if (facts.rewrite) {
    payload.rewrite = {
      source: facts.rewrite.source,
      termCount: facts.rewrite.termCount,
    };
  }
  return payload;
}

export class RecallDecisionTrace {
  private readonly writer: TraceWriter;
  private appendsSincePrune = 0;

  constructor(private readonly store: TraceStore) {
    this.writer = new TraceWriter(store);
  }

  record(facts: RecallTraceFacts): void {
    if (!facts.projectId) return;
    this.writer.emit({
      projectId: facts.projectId,
      eventType: 'recall.result',
      payload: recallTracePayload(facts),
    });
    this.appendsSincePrune += 1;
    if (this.appendsSincePrune < PRUNE_EVERY) return;
    this.appendsSincePrune = 0;
    this.store.pruneToLimit(RECALL_TRACE_MAX_ROWS - PRUNE_EVERY + 1);
  }
}
