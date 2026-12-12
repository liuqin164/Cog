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
  onMemoryRead?: (eventId: string) => void;
}

const SEARCH_LIMIT = 5;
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
      'Cogmem memory. action="search" query returns up to 5 lane-matched entries with mem:<eventId>. action="read" eventId opens that ledger row. action="recent" n returns this session\'s newest turns. action="procedure" query returns compiled steps/tools; use it for "how did you do X". action="calc" with expression and optional chainId evaluates arithmetic and records the step; action="calc_history" with chainId recaps it. Use search when the lane missed; say whether it found the memory.',
    replay: 'safe',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'read', 'recent', 'procedure', 'calc', 'calc_history'] },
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
      if (action === 'search') {
        const query = requiredText(args, 'query');
        const result = backend.recall({
          agentId: config.agentId,
          projectId: config.projectId,
          query,
          excludeSessionId: config.sessionId,
          excludeSessionTailTurns: config.tailTurns,
          limit: SEARCH_LIMIT,
        });
        // "变过吗/改过吗" is a question about a change, not a content term; the marker alone can
        // make a direct lexical hit miss (2026-12-11 32-turn probe). Retry once without it.
        const withoutChange = query
          .replace(/(变过吗|改过吗|变了吗|改了吗|有没有变过?|有变化吗|有什么变化|变过|改过)/gu, ' ')
          .replace(/\s+/gu, ' ')
          .trim();
        let items = result.items;
        if (items.length === 0 && withoutChange !== '' && withoutChange !== query) {
          items = backend.recall({
            agentId: config.agentId,
            projectId: config.projectId,
            query: withoutChange,
            excludeSessionId: config.sessionId,
            excludeSessionTailTurns: config.tailTurns,
            limit: SEARCH_LIMIT,
          }).items;
        }
        const lines = entryLines(items);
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
        if (lines.length === 0 && procedureLines.length === 0) return '[memory search: no matching memory]';
        return [`[memory search: ${lines.length} turn(s), ${procedureLines.length} procedure(s)]`, ...procedureLines, ...lines].join('\n');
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
        const rows = kernel.eventStore.getDatabase().query("SELECT payload_json FROM memory_events WHERE project_id = ? AND payload_json LIKE ? ORDER BY rowid ASC").all(config.projectId, '%"calculation"%') as Array<{ payload_json: string }>;
        const steps = rows.map((row) => JSON.parse(row.payload_json) as { metadata?: { calculation?: { chainId: string; step: number; expression: string; result: number } } }).map((payload) => payload.metadata?.calculation).filter((calc): calc is { chainId: string; step: number; expression: string; result: number } => calc != null && (chainId === undefined || calc.chainId === chainId));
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
