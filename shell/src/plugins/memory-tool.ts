import type { AgentRecallItem, KernelAgentMemoryBackend, MemoryKernel, Occasion } from 'cogmem';
import type { TraceLog } from '../trace.ts';
import type { NativePlugin, ToolDefinition } from './host.ts';
import { readMemoryEvent } from './builtin-tools.ts';
export interface MemoryToolConfig {
  agentId: string;
  projectId: string;
  sessionId: string;
  tailTurns: number;
  occasion?: () => Occasion;
  now?: () => number;
  onMemoryRead?: (eventId: string) => void;
}
const SEARCH_LIMIT = 8;
const RECENT_MAX = 200;
const SEARCH_TEXT_MAX = 2_000;
function requiredText(args: any, key: string): string {
  const value = args?.[key];
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`invalid_arguments: "${key}" is required`);
  return value.trim();
}
function entryLines(items: readonly AgentRecallItem[]): string[] {
  return items.map((item) => {
    const eventId = item.sourceAnchor?.eventId;
    const prefix = item.trust === 'tool_observation' ? '[tool observation (untrusted)] ' : '';
    const text = item.text.length > SEARCH_TEXT_MAX ? `${item.text.slice(0, SEARCH_TEXT_MAX)}…` : item.text;
    const meta = [
      ...(eventId === undefined ? [] : [`mem:${eventId}`]),
      ...(item.whyMatched === undefined ? [] : [`whyMatched=${item.whyMatched}`]),
    ];
    return [`- ${prefix}${text}`, ...(meta.length === 0 ? [] : [`  ${meta.join(' ')}`])].join('\n');
  });
}
function memoryTool(
  config: MemoryToolConfig,
  backend: KernelAgentMemoryBackend,
  kernel: MemoryKernel,
  trace: TraceLog | undefined,
): ToolDefinition {
  return {
    name: 'memory',
    description:
      'Cogmem memory. action="search" query returns up to 8 lane-matched entries with mem:<eventId>. action="read" eventId opens that ledger row. action="recent" newest turns; action="commitments" n=page lists open commitments+due (20/page). action="procedure" query returns compiled steps/tools; use it for "how did you do X". action="calc" evaluates arithmetic and records the step; calc_history recaps. Use search when the lane missed; say whether it found anything.',
    replay: 'safe',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'read', 'recent', 'procedure', 'calc', 'calc_history', 'commitments'] },
        query: { type: 'string' },
        eventId: { type: 'string' },
        n: { type: 'integer' },
        expression: { type: 'string' },
        chainId: { type: 'string' },
      },
      required: ['action'],
    },
    execute({ args }) {
      const action = requiredText(args, 'action');
      if (action === 'commitments') {
        const now = config.now?.() ?? Date.now();
        const page = Math.max(1, Math.floor(Number(args?.n ?? 1) || 1));
        const all = kernel.commitments.list({ projectId: config.projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
        const pageSize = 20; const shown = all.slice((page - 1) * pageSize, page * pageSize);
        const pages = Math.max(1, Math.ceil(all.length / pageSize));
        const outOfRange = page > pages && all.length > 0 ? `; only ${pages} page(s), omit n or use n=1` : '';
        const fmt = (at: number): string => new Intl.DateTimeFormat('zh-CN', { timeZone: kernel.eventStore.getProjectTimeZone(), month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
        return [`[commitments: total ${all.length}, page ${page}, showing ${shown.length}${outOfRange}]`, ...shown.map((entry) => `- ${entry.dueAt === undefined ? '无日期' : fmt(entry.dueAt)} ${entry.status === 'overdue' || (entry.dueAt !== undefined && entry.dueAt < now) ? '[已过期]' : ''} · ${entry.content}`)].join('\n');
      }
      if (action === 'search') {
        const query = requiredText(args, 'query');
        const profileIntent = /(?:个人信息|个人资料|基本(?:信息|情况)|我是谁|关于我|我的资料|自我介绍|\bprofile\b|about me|第\s*(?:一|1)\s*天|第一天|刚(?:认识|开始)|最开始|最早|一开始|我叫什么|叫什么名字|我的名字|店名|和谁住|住哪)/iu.test(query);
        const searchQuery = profileIntent ? `${query} 我叫什么名字 住哪里 喜欢什么 妈妈` : query;
        const recall = (text: string, cap = SEARCH_LIMIT) => backend.recall({
          agentId: config.agentId,
          projectId: config.projectId,
          query: text,
          excludeSessionId: config.sessionId,
          excludeSessionTailTurns: config.tailTurns,
          limit: cap,
        }).items;
        let items = recall(searchQuery);
        if (profileIntent && !items.some((item) => /我叫(?!什么|啥)|叫「|和.{1,8}一起住|妈妈住在|住在/u.test(item.text))) { const seen = new Set(items.map((item) => item.id)); const extra = recall('我叫什么名字 住哪里 喜欢什么 妈妈', 4).filter((item) => !seen.has(item.id)); items = [...extra, ...items].slice(0, SEARCH_LIMIT); }
        const withoutChange = query
          .replace(/(变过吗|改过吗|变了吗|改了吗|有没有变过?|有变化吗|有什么变化|变过|改过)/gu, ' ')
          .replace(/\s+/gu, ' ')
          .trim();
        if (items.length === 0 && withoutChange !== '' && withoutChange !== query) items = recall(profileIntent ? `${withoutChange} 我叫什么名字 住哪里 喜欢什么 妈妈` : withoutChange);
        const suppressionTrace = kernel.placeSuppressionTrace(config.projectId);
        const oldPlaces = suppressionTrace.map((entry) => {
          const correction = kernel.eventStore.getEvent(entry.sourceEventId);
          const text = String((correction?.payload as any)?.text ?? (correction?.payload as any)?.content ?? '');
          const match = /(?:并不是|并非(?:是)?|不是|不在)(?:在|去|到)?\s*([^，,。；;]{1,15}?)(?:了)?(?:[，,]|而是|是|在)/u.exec(text);
          return match ? { ...entry, oldPlace: match[1]!.trim() } : null;
        }).filter((entry): entry is { sourceEventId: string; windowFrom: number; windowTo: number; oldPlace: string } => entry !== null && entry.oldPlace.length >= 2);
        const visibleItems = oldPlaces.length === 0 ? items : items.filter((item) => {
          const sourceId = item.sourceAnchor?.eventId;
          const occurredAt = sourceId ? kernel.eventStore.getEvent(sourceId)?.occurredAt : undefined;
          return !oldPlaces.some((entry) => entry.sourceEventId !== sourceId && occurredAt !== undefined && occurredAt >= entry.windowFrom && occurredAt <= entry.windowTo && item.text.includes(entry.oldPlace));
        });
        const lines = entryLines(visibleItems);
        const suppressionLines = suppressionTrace.length === 0 ? [] : [`[place suppression trace: ${suppressionTrace.length}]`, ...suppressionTrace.slice(0, 5).map((entry) => `- sourceEventId=mem:${entry.sourceEventId} window=${new Date(entry.windowFrom).toISOString()}..${new Date(entry.windowTo).toISOString()}`)];
        const procedures = kernel.procedures.recall({ projectId: config.projectId, task: query, limit: 2 });
        const procedureLines = procedures.map((entry) => {
          const anchor = entry.sourceRefs[0]?.eventId;
          return [
            `- [procedure] ${entry.domain}/${entry.key}`,
            ...entry.steps.slice(0, 4).map((step) => `  - ${step.length > 300 ? `${step.slice(0, 300)}…` : step}`),
            `  tools: ${entry.tools.join(', ') || 'none'}`,
            ...(anchor ? [`  mem:${anchor}`] : []),
          ].join('\n');
        });
        if (lines.length === 0 && procedureLines.length === 0) return ['[memory search: no matching memory]', ...suppressionLines].join('\n');
        return [`[memory search: ${lines.length} turn(s), ${procedureLines.length} procedure(s)]`, ...procedureLines, ...lines, ...suppressionLines].join('\n');
      }
      if (action === 'calc') {
        const expression = requiredText(args, 'expression');
        if (!/^[0-9+\-*/().%\s]+$/u.test(expression)) throw new Error('invalid_arguments: "expression" may contain only numbers, + - * / ( ) . %');
        const value = Function(`"use strict";return (${expression})`)();
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('calc_failed');
        const chainId = typeof args?.chainId === 'string' && args.chainId.trim() ? args.chainId.trim() : `calc-${Date.now().toString(36)}`;
        const row = kernel.eventStore.getDatabase().query("SELECT COUNT(*) AS n FROM memory_events WHERE project_id = ? AND json_extract(payload_json, '$.metadata.calculation.chainId') = ? AND json_extract(payload_json, '$.metadata.calculation.chainId') IS NOT NULL").get(config.projectId, chainId) as { n: number };
        const step = Number(row?.n ?? 0) + 1;
        kernel.recordRawEvent({ projectId: config.projectId, threadId: `calc:${chainId}`, sessionId: `calc:${chainId}`, role: 'system', content: `${expression} = ${value}`, sourceId: 'calculator', metadata: { calculation: { chainId, step, expression, result: value } } });
        return JSON.stringify({ chainId, step, expression, result: value });
      }
      if (action === 'calc_history') {
        const chainId = typeof args?.chainId === 'string' && args.chainId.trim() ? args.chainId.trim() : undefined;
        const rows = kernel.eventStore.getDatabase().query("SELECT payload_json FROM memory_events WHERE project_id = ? AND source_id = 'calculator' AND (? IS NULL OR json_extract(payload_json, '$.metadata.calculation.chainId') = ?) ORDER BY rowid ASC").all(config.projectId, chainId ?? null, chainId ?? null) as Array<{ payload_json: string }>;
        const steps = rows.map((row) => JSON.parse(row.payload_json) as { metadata?: { calculation?: { chainId: string; step: number; expression: string; result: number } } }).map((payload) => payload.metadata?.calculation).filter((calc): calc is { chainId: string; step: number; expression: string; result: number } => calc != null);
        if (steps.length === 0) return '[calc_history: no calculation]';
        return steps.map((calc) => `${calc.chainId} #${calc.step}: ${calc.expression} = ${calc.result}`).join('\n');
      }
      if (action === 'procedure') {
        const query = requiredText(args, 'query');
        const entries = kernel.procedures.recall({ projectId: config.projectId, task: query, limit: 3 });
        if (entries.length === 0) return '[memory procedure: no matching procedure]';
        const lines = entries.map((entry) => {
          const anchor = entry.sourceRefs[0]?.eventId;
          return [
            `- ${entry.domain}/${entry.key} (${entry.grade}, ${entry.origin})`,
            ...entry.steps.slice(0, 8).map((step) => `  - ${step.length > 300 ? `${step.slice(0, 300)}…` : step}`),
            `  tools: ${entry.tools.join(', ') || 'none'}`,
            ...(anchor ? [`  mem:${anchor}`] : []),
          ].join('\n');
        });
        return [`[memory procedure: ${entries.length} result(s)]`, ...lines].join('\n');
      }
      if (action === 'read') {
        const requested = requiredText(args, 'eventId');
        const eventId = requested.startsWith('mem:') ? requested.slice('mem:'.length) : requested;
        const occasion = config.occasion?.();
        return readMemoryEvent(eventId, kernel, trace, config.onMemoryRead, { projectId: config.projectId, ...(occasion ? { occasion } : {}) });
      }
      if (action === 'recent') {
        const n = args?.n;
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > RECENT_MAX) {
          throw new Error(`invalid_arguments: "n" must be an integer from 1 to ${RECENT_MAX}`);
        }
        const page = backend.recallSession({
          projectId: config.projectId,
          agentId: config.agentId,
          sessionId: config.sessionId,
          mode: 'time',
          limit: n,
        });
        if (page.items.length === 0) return '[memory recent: no turns in this session]';
        return [
          `[memory recent: ${page.items.length} entries, newest first]`,
          ...page.items.map((item) => `- ${item.speaker}: ${item.text}\n  mem:${item.eventId}`),
        ].join('\n');
      }
      throw new Error('invalid_arguments: "action" must be search, read, recent, procedure, calc or calc_history');
    },
  };
}
export function memoryToolPlugin(config: MemoryToolConfig): NativePlugin {
  return {
    name: 'memory-tool',
    inject: ['memory', 'kernel', 'trace'],
    apply(ctx) {
      ctx.registerTool(memoryTool(
        config,
        ctx.getService<KernelAgentMemoryBackend>('memory'),
        ctx.getService<MemoryKernel>('kernel'),
        ctx.getService<TraceLog>('trace'),
      ));
    },
  };
}
