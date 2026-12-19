import type { AgentMessage } from './agent-loop.ts';
export class UnpairedToolResultError extends Error {
  readonly code = 'unpaired_tool_result';
}
export class ProjectionTargetMissingError extends Error {
  readonly code = 'projection_target_missing';
}
export interface MessageEntry {
  id: number;
  type: 'message';
  message: AgentMessage;
}
export interface ContextEditEntry {
  id: number;
  type: 'context_edit';
  targetId: number;
  replacement: AgentMessage | null;
}
export type ContextEntry = MessageEntry | ContextEditEntry;
export class ContextProjection {
  private readonly entries: ContextEntry[] = [];
  private readonly edits = new Map<number, AgentMessage | null>();
  private nextId = 1;
  get log(): readonly ContextEntry[] {
    return this.entries;
  }
  append(message: AgentMessage): MessageEntry {
    const entry: MessageEntry = { id: this.nextId++, type: 'message', message };
    this.entries.push(entry);
    return entry;
  }
  edit(targetId: number, replacement: AgentMessage | null): ContextEditEntry {
    if (!this.entries.some((entry) => entry.id === targetId)) {
      throw new ProjectionTargetMissingError(`projection_target_missing: ${targetId}`);
    }
    const entry: ContextEditEntry = { id: this.nextId++, type: 'context_edit', targetId, replacement };
    this.entries.push(entry);
    this.edits.set(targetId, replacement);
    return entry;
  }
  omitFailedAttempt(targetId: number): number[] {
    const target = this.entries.find((entry) => entry.id === targetId);
    if (!target || target.type !== 'message') {
      throw new ProjectionTargetMissingError(`projection_target_missing: ${targetId}`);
    }
    const callIds = new Set((target.message.toolCalls ?? []).map((call) => call.toolCallId));
    const edited = [targetId];
    this.edit(targetId, null);
    for (const entry of this.entries) {
      if (entry.type !== 'message' || entry.message.role !== 'tool') continue;
      if (entry.message.toolCallId && callIds.has(entry.message.toolCallId)) {
        this.edit(entry.id, null);
        edited.push(entry.id);
      }
    }
    return edited;
  }
  omitOldestHistory(skipIds: ReadonlySet<number> = new Set(), options: { allowToolExchanges?: boolean } = {}): number[] | undefined {
    const live = this.entries.filter((entry): entry is MessageEntry => entry.type === 'message' && !this.edits.has(entry.id) && !skipIds.has(entry.id));
    let lastUser = -1;
    for (let index = live.length - 1; index >= 0; index -= 1) {
      if (live[index]!.message.role === 'user') { lastUser = index; break; }
    }
    for (let index = 0; index < live.length; index += 1) {
      const entry = live[index]!;
      if (entry.message.role === 'system' || entry.message.role === 'tool') continue;
      if (entry.message.role === 'user' && index === lastUser) continue;
      if (entry.message.role === 'assistant' && (entry.message.toolCalls?.length ?? 0) > 0) {
        if (options.allowToolExchanges === false) continue;
        return this.omitFailedAttempt(entry.id);
      }
      this.edit(entry.id, null);
      return [entry.id];
    }
    return undefined;
  }
  omitOldestToolExchange(): number[] | undefined {
    const target = this.entries.find(
      (entry) => entry.type === 'message' && entry.message.role === 'assistant' && (entry.message.toolCalls?.length ?? 0) > 0 && !this.edits.has(entry.id),
    );
    return target ? this.omitFailedAttempt(target.id) : undefined;
  }
  foldToolResults(folds: ReadonlyArray<{ toolCallId: string; content: string }>): number[] {
    const edited: number[] = [];
    for (const fold of folds) {
      if (!fold.toolCallId) continue;
      const entry = this.entries.find(
        (candidate) => candidate.type === 'message' && candidate.message.role === 'tool' && candidate.message.toolCallId === fold.toolCallId,
      );
      if (!entry || entry.type !== 'message') continue;
      const current = this.edits.has(entry.id) ? this.edits.get(entry.id) : entry.message;
      if (current?.content === fold.content) continue;
      this.edit(entry.id, { ...entry.message, content: fold.content });
      edited.push(entry.id);
    }
    return edited;
  }
  project(): AgentMessage[] {
    const projected: AgentMessage[] = [];
    const liveCallIds = new Set<string>();
    for (const entry of this.entries) {
      if (entry.type !== 'message') continue;
      const replacement = this.edits.has(entry.id) ? this.edits.get(entry.id)! : entry.message;
      if (replacement === null) continue;
      if (replacement.role === 'assistant') for (const call of replacement.toolCalls ?? []) liveCallIds.add(call.toolCallId);
      projected.push(replacement);
    }
    for (const message of projected) {
      if (message.role === 'tool' && message.toolCallId && !liveCallIds.has(message.toolCallId)) {
        throw new UnpairedToolResultError(
          `unpaired_tool_result: "${message.toolName ?? 'tool'}" (${message.toolCallId}) has no tool call in the projection; the provider rejects it`,
        );
      }
    }
    return projected;
  }
}
