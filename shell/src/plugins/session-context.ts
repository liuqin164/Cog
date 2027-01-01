import { renderBrowseStub, type AgentRecallItem, type KernelAgentMemoryBackend, type MemoryKernel, type SessionContextAssembly, type SessionContextItem, type SessionContextLane, type SessionDigestEntry } from 'cogmem'; import { accessSync, constants as fsConstants, readdirSync, statSync } from 'node:fs'; import { join } from 'node:path';
import type { AgentMessage } from '../state/agent-loop.ts';
import { accountRequest, TOOL_RESULT_RESERVE, type ToolDeclaration } from '../state/context-budget.ts';
import type { NativePlugin } from './host.ts';
export interface SessionContextPluginConfig {
  agentId: string;
  projectId: string;
  workspaceId?: string;
  sessionId: string;
  previousSessionId?: () => string | undefined;
  targetTokens: () => number;
  memoryTokens?: () => number | undefined;
  calibrationFactor?: (model?: string) => number;
  clock: () => { now: number; timeZone?: string };
  tailTurns: number;
  pinned: () => string[];
  profile: () => string[];
  workingSet?: () => string[];
  openLoops?: (query?: string, toolNames?: readonly string[], runId?: string) => SessionContextItem[];
  variablePrompt: () => string;
  digestStubs?: () => readonly SessionDigestEntry[];
  ledgerSeq: () => number;
  onAssembly?: (assembly: SessionContextAssembly) => void;
  onAssemblyFailure?: (message: string) => void;
  onAssemblySuccess?: () => void;
  recallLimit?: number | (() => number);
  sedimentEnabled?: boolean | (() => boolean);
  candidateBudget?: () => number;
  excludedRecallEventIds?: (query?: string) => readonly string[];
  dataDir?: string;
}
export function sessionContextPlugin(config: SessionContextPluginConfig): NativePlugin {
  return {
    name: 'session-context',
    inject: ['eventBus', 'memory', 'kernel'],
    provide: ['session-context'],
    apply(ctx) {
      const backend = ctx.getService<KernelAgentMemoryBackend>('memory');
      let pendingBlock = '';
      const heatedAtlasIds = new Map<string, Set<string>>();
      let turn:
        | { runId?: string; seq: number; query?: string; scopeKey: string; recent: string[]; recall: SessionContextItem[]; sediment: SessionContextItem[]; toolNames: string[]; assembly: SessionContextAssembly; pendingBlock: string; stablePrompt: string; atlasIdsByItem: Map<string, Set<string>>; deliveredAtlasIds: string[] }
        | undefined;
      const assemble = (recall: SessionContextItem[], recent: string[], runId?: string, cachedDigest?: SessionContextAssembly['digest'], query?: string, toolNames?: readonly string[], toolTokens = 0, model?: string, sediment: SessionContextItem[] = []): SessionContextAssembly => {
        const factor = config.calibrationFactor?.(model) ?? 1;
        const memoryBase = config.memoryTokens?.();
        const laneTarget = memoryBase !== undefined
          ? Math.max(1, Math.floor(memoryBase / (factor > 0 ? factor : 1)))
          : Math.max(1, Math.floor(config.targetTokens() / (factor > 0 ? factor : 1)) - toolTokens - TOOL_RESULT_RESERVE);
        const previousSessionId = config.previousSessionId?.();
        return backend.assembleSessionContext({
          projectId: config.projectId,
          agentId: config.agentId,
          sessionId: config.sessionId,
          ...(previousSessionId ? { previousSessionId } : {}),
          targetTokens: laneTarget,
          tailTurns: config.tailTurns,
          excludeTurnIds: runId ? [`${runId}:0`] : undefined,
          pinned: config.pinned(),
          profile: config.profile(),
          workingSet: config.workingSet?.() ?? [],
          openLoops: config.openLoops?.(query, toolNames, runId) ?? [],
          recall,
          sediment,
          digestStubs: config.digestStubs?.() ?? [],
          recentText: recent,
          ...(cachedDigest ? { cachedDigest } : {}),
        });
      };
      const accept = (assembly: SessionContextAssembly): string => {
        config.onAssembly?.(assembly);
        pendingBlock = assembly.lanes
          .filter((lane) => !lane.stable)
          .map(requestLaneText)
          .filter(Boolean)
          .join('\n');
        config.onAssemblySuccess?.();
        return stableSystemPrompt(assembly);
      };
      ctx.on('prepareRequest', (value: unknown, busCtx?: { runId?: string }) => {
        if (!value || typeof value !== 'object') return value;
        const request = value as { messages?: AgentMessage[]; systemPrompt?: string; [key: string]: unknown };
        const messages = Array.isArray(request.messages) ? request.messages : [];
        pendingBlock = '';
        const query = newestUserText(messages);
        const toolNames = requestToolNames(messages);
        const tools = Array.isArray(request.tools) ? request.tools as ToolDeclaration[] : [];
        const toolTokens = accountRequest({ messages: [], systemPrompt: '', tools }).toolTokens;
        const model = typeof request.model === 'string' ? request.model : undefined;
        const recent = recentText(messages);
        const seq = config.ledgerSeq();
        const excludedIds = config.excludedRecallEventIds?.(query) ?? [];
        const excludedRecall = new Set(excludedIds);
        const workspaceId = config.workspaceId ?? config.projectId;
        const revision = 'memoryScopeRevision' in backend && typeof backend.memoryScopeRevision === 'function'
          ? backend.memoryScopeRevision()
          : '';
        const scopeKey = `${config.projectId}\u0000${workspaceId}\u0000${config.sessionId}\u0000${revision}\u0000${excludedIds.join('\u0000')}`;
        try {
          if (busCtx?.runId && turn && turn.runId === busCtx.runId && turn.query === query && turn.seq === seq && turn.scopeKey === scopeKey) {
            if (turn.recent.join('\n') !== recent.join('\n') || turn.toolNames.join(',') !== toolNames.join(',')) {
              const assembly = assemble(turn.recall, recent, busCtx?.runId, turn.assembly.digest, query, toolNames, toolTokens, model, turn.sediment);
              turn.assembly = assembly;
              turn.deliveredAtlasIds = deliveredAtlasCanonicalIds(assembly, turn.atlasIdsByItem);
              turn.recent = recent;
              turn.toolNames = toolNames;
              turn.stablePrompt = accept(assembly);
              turn.pendingBlock = pendingBlock;
            }
            pendingBlock = turn.pendingBlock;
            return {
              ...request,
              systemPrompt: turn.stablePrompt,
            };
          }
          const stableLaneLines = [...config.pinned(), ...config.profile()].flatMap((entry) => entry.split('\n')).map((entry) => entry.replace(/\s+/gu, ' ').trim()).filter(Boolean);
          const recallResult = query
            ? backend.recall({
                agentId: config.agentId,
                projectId: config.projectId,
                workspaceId, ...(config.workspaceId ? {} : { includeLegacyUnlabelledWorkspace: true }),
                query,
                recordBackReferenceAnchor: true,
                deferAtlasHeat: true,
                excludeSessionId: config.sessionId,
                excludeSessionTailTurns: config.tailTurns,
                limit: typeof config.recallLimit === 'function' ? config.recallLimit() : config.recallLimit ?? 3,
                ...(typeof config.candidateBudget === 'function' ? { candidateBudget: config.candidateBudget() } : {}),
                ...config.clock(),
                includeProfileLane: false,
              })
            : undefined;
          const atlasIdsByItem = new Map<string, Set<string>>();
          const recall = (recallResult?.items ?? [])
            .filter((item) => !item.sourceAnchor?.eventId || !excludedRecall.has(item.sourceAnchor.eventId))
            .filter((item) => { const pulse2 = item.pulseTrace?.some((entry) => entry.pulse === 2) === true; const text = item.text.replace(/\s+/gu, ' ').trim(); if (!pulse2 || text.length < 8) return true; return !stableLaneLines.some((line) => { const idx = line.indexOf(text); if (idx < 0) return false; const before = idx === 0 ? '' : line[idx - 1]!; const after = idx + text.length >= line.length ? '' : line[idx + text.length]!; return !/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after); }); })
            .map((item) => {
              const contextItem = toContextItem(item, config.dataDir);
              if (item.canonicalId && item.tags.some((tag) => tag === 'atlas_node' || tag === 'facet_graph' || tag === 'atlas_path')) {
                const ids = atlasIdsByItem.get(contextItem.id) ?? new Set<string>();
                ids.add(item.canonicalId);
                atlasIdsByItem.set(contextItem.id, ids);
              }
              return contextItem;
            });
          const sedEnabled = typeof config.sedimentEnabled === 'function' ? config.sedimentEnabled() : (config.sedimentEnabled ?? true);
          const sediment = sedEnabled && (backend as any).sediments ? (backend as any).sediments({ projectId: config.projectId, query, limit: typeof config.recallLimit === 'function' ? config.recallLimit() : config.recallLimit ?? 3 }) : [];
          const assembly = assemble(recall, recent, busCtx?.runId, undefined, query, toolNames, toolTokens, model, sediment);
          const deliveredAtlasIds = deliveredAtlasCanonicalIds(assembly, atlasIdsByItem);
          const stablePrompt = accept(assembly);
          const finalRevision = 'memoryScopeRevision' in backend && typeof backend.memoryScopeRevision === 'function'
            ? backend.memoryScopeRevision()
            : '';
          const finalScopeKey = `${config.projectId}\u0000${workspaceId}\u0000${config.sessionId}\u0000${finalRevision}\u0000${excludedIds.join('\u0000')}`;
          turn = busCtx?.runId
            ? { runId: busCtx.runId, seq, query, scopeKey: finalScopeKey, recent, recall, sediment, toolNames, assembly, pendingBlock, stablePrompt, atlasIdsByItem, deliveredAtlasIds }
            : undefined;
          return {
            ...request,
            systemPrompt: stablePrompt,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          ctx.logger.error('context_lanes_failed', { message });
          config.onAssemblyFailure?.(message);
          return value;
        }
      });
      ctx.on('transformContext', (value: unknown) => {
        const variable = config.variablePrompt();
        if (!Array.isArray(value) || (!pendingBlock && !variable)) return value;
        const messages = value as AgentMessage[];
        const index = newestUserIndex(messages);
        const block: AgentMessage = {
          role: 'system',
          content: [pendingBlock, variable].filter(Boolean).join('\n'),
        };
        return index >= 0 ? [...messages.slice(0, index), block, ...messages.slice(index)] : [...messages, block];
      });
      ctx.on('provider_request_succeeded', (event: { turnIndex?: number } | undefined, busCtx?: { runId?: string }) => {
        if (event?.turnIndex !== 1 || !busCtx?.runId || !turn || turn.runId !== busCtx.runId) return;
        const heated = heatedAtlasIds.get(busCtx.runId) ?? new Set<string>();
        const nodeIds = turn.deliveredAtlasIds.filter((id) => !heated.has(id));
        if (nodeIds.length === 0) return;
        const kernel = ctx.getService<MemoryKernel>('kernel');
        try {
          kernel.touchMemoryAtlas({ projectId: config.projectId, nodeIds, reason: 'recall_hit', query: String(turn.query ?? '') });
          for (const id of nodeIds) heated.add(id);
          heatedAtlasIds.set(busCtx.runId, heated);
        } catch (error) {
          kernel.pipelineMetrics.recordNonFatal('memory_atlas_recall_touch_failed', {
            projectId: config.projectId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
      ctx.on('agent_end', (_event: unknown, busCtx?: { runId?: string }) => {
        if (busCtx?.runId) heatedAtlasIds.delete(busCtx.runId);
      });
    },
  };
}
function deliveredAtlasCanonicalIds(assembly: SessionContextAssembly, atlasIdsByItem: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  const delivered = new Set<string>();
  for (const lane of assembly.lanes) {
    if (lane.stable || lane.status !== 'included') continue;
    for (const item of lane.items) {
      for (const canonicalId of atlasIdsByItem.get(item.id) ?? []) delivered.add(canonicalId);
    }
  }
  return [...delivered];
}
function newestUserIndex(messages: readonly AgentMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return index;
  }
  return -1;
}
function newestUserText(messages: readonly AgentMessage[]): string | undefined {
  const index = newestUserIndex(messages);
  const text = index >= 0 ? messages[index].content.trim() : '';
  return text === '' ? undefined : text;
}
function requestToolNames(messages: readonly AgentMessage[]): string[] {
  return messages.flatMap((message) => [
    ...(message.toolCalls ?? []).map((call) => call.toolName),
    ...(message.toolName ? [message.toolName] : []),
  ]);
}
function recentText(messages: readonly AgentMessage[]): string[] {
  const texts: string[] = [];
  const user = newestUserText(messages);
  if (user) texts.push(user);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role !== 'assistant') continue;
    const text = messages[index].content.trim();
    if (text !== '') {
      texts.push(text);
      break;
    }
  }
  return texts;
}
function attachmentStatusNotes(text: string, dataDir: string | undefined): string { if (!dataDir || !text.includes('attachment:')) return ''; const notes: string[] = []; const seen = new Set<string>(); let files: string[] | undefined; const loadFiles = () => { if (files === undefined) { try { files = readdirSync(join(dataDir, 'attachments')); } catch { files = []; } } return files; }; const imageExt = (name: string, id: string) => (name === id ? '' : name.slice(id.length + 1).toLowerCase()); for (const match of text.matchAll(/attachment:([a-f0-9]{24})/gu)) { const id = match[1]!; if (seen.has(id)) continue; seen.add(id); const start = match.index ?? 0; const before = text.slice(Math.max(0, start - 12), start); const rest = text.slice(start + match[0].length, start + match[0].length + 120); const meta = rest.match(/(?:（|\()\s*([^，,）)]+)[，,]\s*(\d+)\s*(?:字节|bytes)/u); const kind = meta?.[1]?.trim() ?? ''; if (before.includes('语音引用') || /(?:^audio\/|ogg|opus|mp3|m4a|wav)/iu.test(kind)) continue; const expected = meta ? Number(meta[2]) : undefined; const matches = loadFiles().filter((candidate) => candidate === id || candidate.startsWith(`${id}.`)); if (matches.length === 0) { notes.push(`attachment:${id} 文件缺失（已被删除）`); continue; } const supported = matches.filter((name) => ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(imageExt(name, id))); if (supported.length === 0) { notes.push(`attachment:${id} 文件存在但类型不支持或无法核验（非缺失）`); continue; } const dir = join(dataDir, 'attachments'); const ordered = supported.slice().sort((left, right) => { try { const l = statSync(join(dir, left)); const r = statSync(join(dir, right)); return r.mtimeMs - l.mtimeMs || r.size - l.size || left.localeCompare(right); } catch { return left.localeCompare(right); } }); let failure = ''; let valid = false; for (const name of ordered) { const file = join(dir, name); try { const size = statSync(file).size; if (expected !== undefined && size !== expected) { failure ||= 'truncated'; continue; } accessSync(file, fsConstants.R_OK); valid = true; break; } catch { failure ||= 'unreadable'; } } if (!valid) notes.push(`attachment:${id} ${failure === 'unreadable' ? '文件权限不可读' : '文件截断或大小不符'}`); } return notes.length > 0 ? `\n[附件状态] ${notes.join('；')}（没有像素内容；请诚实说明文件不在或读不了，仍可复述主人当初的文字说明并标明来源）` : ''; }
function toContextItem(item: AgentRecallItem, dataDir?: string): SessionContextItem {
  const eventId = item.sourceAnchor?.eventId;
  const sourceLocator = eventId === undefined ? undefined : `read mem:${eventId}`;
  const sourceEvent = item.sourceContext?.event;
  const verbatim = Boolean(sourceEvent && item.text === sourceEvent.text);
  const historical = Boolean(item.correctionSuperseded === true && sourceEvent?.text && item.text !== sourceEvent.text);
  const role = verbatim ? item.sourceAnchor?.role ?? sourceEvent?.role : undefined;
  const localDate = verbatim ? item.sourceAnchor?.localDate ?? sourceEvent?.localDate : undefined;
  const originalRole = historical ? item.sourceAnchor?.role ?? sourceEvent?.role : undefined;
  const originalLocalDate = historical ? item.sourceAnchor?.localDate ?? sourceEvent?.localDate : undefined;
  const pairedEvidence = item.pairedEvidence?.length
    ? item.pairedEvidence.map((paired) => ({
        eventId: paired.eventId,
        text: paired.text,
        ...(paired.role ? { role: paired.role } : {}),
        ...(paired.localDate ? { localDate: paired.localDate } : {}),
      }))
    : undefined;
  return {
    id: eventId ?? item.id,
    text: item.text + attachmentStatusNotes(item.text, dataDir),
    ...(role === undefined ? {} : { role }),
    ...(localDate === undefined ? {} : { localDate }),
    ...(pairedEvidence === undefined ? {} : { pairedEvidence }),
    ...(item.sourceContext?.event?.text === undefined ? {} : { originalText: historical ? `[历史原话·已被后续更正覆盖，非当前有效] ${item.sourceContext.event.text}` : item.sourceContext.event.text }),
    ...(historical ? { historical: true } : {}),
    ...(originalRole === undefined ? {} : { originalRole }),
    ...(originalLocalDate === undefined ? {} : { originalLocalDate }),
    ...(eventId === undefined ? {} : { sourceRefs: [eventId], anchorEvent: eventId }),
    ...(sourceLocator === undefined ? {} : { sourceLocator }),
    ...(item.whyMatched === undefined ? {} : { whyMatched: item.whyMatched }),
    ...(item.pulseTrace?.length ? { pulseTrace: item.pulseTrace } : {}),
    ...(item.trust === undefined ? {} : { trust: item.trust }),
  };
}
function requestLaneText(lane: SessionContextLane): string {
  return lane.text || (lane.status === 'downgraded' && lane.browseIds.length > 0
    ? renderBrowseStub(lane.lane, lane.browseIds)
    : '');
}
function stableSystemPrompt(assembly: SessionContextAssembly): string {
  const pinned = assembly.lanes.find((lane) => lane.lane === 'pinned');
  const profile = assembly.lanes.find((lane) => lane.lane === 'profile');
  return [
    pinned ? pinned.items.map((item) => item.text).join('\n\n') : '',
    profile?.text ?? '',
  ].filter(Boolean).join('\n\n');
}
