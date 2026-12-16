import type { MemoryEvent } from '../types/index.js';

export function eventHoldsSecretMark(event: MemoryEvent): boolean {
  const metadata = (event.payload as { metadata?: { secretFindings?: { total?: number }; secretFindingsAssistant?: { total?: number } } })?.metadata;
  return Number(metadata?.secretFindings?.total ?? 0) > 0 || Number(metadata?.secretFindingsAssistant?.total ?? 0) > 0;
}
