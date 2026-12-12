export interface ScopedEvent {
  eventId?: string;
  sourceId?: string;
  payload?: unknown;
}
const IMPORT_LIKE_SOURCE = /^(hermes_state_db|conversation_markdown|openclaw_|soul_markdown)/;
function metadataOf(event: ScopedEvent): Record<string, unknown> {
  const payload = event.payload as { metadata?: Record<string, unknown> } | undefined;
  return payload?.metadata ?? {};
}
function agentTagsOf(event: ScopedEvent): string[] {
  const tags = metadataOf(event).tags;
  if (!Array.isArray(tags)) return [];
  return tags.filter((tag): tag is string => typeof tag === 'string' && tag.startsWith('agent:'));
}
export function isImportedMaterial(event: ScopedEvent): boolean {
  return metadataOf(event).imported === true;
}
export function isAgentRawEvent(event: ScopedEvent, agentId: string): boolean {
  if (!event.sourceId) return true;
  if (
    event.sourceId === agentId
    || event.sourceId.startsWith(`${agentId}:`)
    || event.sourceId.startsWith(`${agentId}-`)
  ) {
    return true;
  }
  const metadata = metadataOf(event);
  const explicitAgentTags = agentTagsOf(event);
  if (explicitAgentTags.length > 0) {
    return explicitAgentTags.includes(`agent:${agentId}`);
  }
  if (isImportedMaterial(event)) return true;
  const sourceType = typeof metadata.sourceType === 'string' ? metadata.sourceType : '';
  if (IMPORT_LIKE_SOURCE.test(sourceType)) return true;
  if (IMPORT_LIKE_SOURCE.test(event.sourceId)) return true;
  return false;
}
export function eventsVisibleToAgent(chain: ScopedEvent[], agentId: string): boolean {
  if (chain.length === 0) return true;
  if (chain.some((event) => isImportedMaterial(event))) return true;
  return chain.some((event) => isAgentRawEvent(event, agentId));
}
export function candidateAgentsForEvent(event: ScopedEvent): string[] {
  const names = new Set<string>();
  for (const tag of agentTagsOf(event)) names.add(tag.slice('agent:'.length));
  const sourceAgent = metadataOf(event).sourceAgent;
  if (typeof sourceAgent === 'string' && sourceAgent.trim()) names.add(sourceAgent.trim());
  return Array.from(names);
}
