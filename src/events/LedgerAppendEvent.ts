import { candidateAgentsForEvent } from '../agent/AgentScopeRules.js';
import type { MemoryEvent } from '../types/index.js';
import type { KernelEvent } from './KernelEventStream.js';

export function ledgerAppendEvent(event: MemoryEvent): Omit<KernelEvent, 'cursor'> {
  return {
    type: 'ledger-append',
    at: event.createdAt,
    projectId: event.projectId,
    agentIds: candidateAgentsForEvent(event),
    topic: topicOfLedgerEvent(event),
    payload: {
      eventId: event.eventId,
      streamId: event.streamId,
      streamType: event.streamType,
      eventType: event.eventType,
      globalSeq: event.globalSeq,
    },
  };
}

function topicOfLedgerEvent(event: MemoryEvent): string | undefined {
  const payload = event.payload as { topicPath?: unknown; metadata?: { topicPath?: unknown } } | undefined;
  for (const value of [payload?.topicPath, payload?.metadata?.topicPath]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}
