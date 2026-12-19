import type { AgentMessage } from './agent-loop.ts';
import { sessionTokens } from 'cogmem';
const CONTEXT_CALIBRATION_THRESHOLD = 0.2;
const CONTEXT_CALIBRATION_MIN = 0.5;
const CONTEXT_CALIBRATION_MAX = 2;
export interface ToolDeclaration {
  name: string;
  description: string;
  parameters: unknown;
}
export interface ContextAccount {
  totalTokens: number;
  systemTokens: number;
  toolTokens: number;
  messageTokens: number;
  toolOutputTokens: number;
  messages: number;
  byRole: Record<AgentMessage['role'], number>;
}
export interface ContextCalibration {
  factor: number;
  estimated: number;
  actual: number;
  adjusted: boolean;
}
export function estimateTokens(message: AgentMessage): number {
  let text = message.content;
  for (const call of message.toolCalls ?? []) {
    text += call.toolName + JSON.stringify(call.input ?? {});
  }
  if (message.toolsAdded) text += JSON.stringify(message.toolsAdded);
  if (message.toolsRemoved) text += JSON.stringify(message.toolsRemoved);
  return sessionTokens(text);
}
export function estimateMessagesTokens(messages: readonly AgentMessage[]): number {
  let tokens = 0;
  for (const message of messages) tokens += estimateTokens(message);
  return tokens;
}
export function accountRequest(input: {
  messages: readonly AgentMessage[];
  systemPrompt: string;
  tools: readonly ToolDeclaration[];
}): ContextAccount {
  const byRole: ContextAccount['byRole'] = { user: 0, assistant: 0, tool: 0, system: 0 };
  let messageTokens = 0;
  for (const message of input.messages) {
    const tokens = estimateTokens(message);
    messageTokens += tokens;
    byRole[message.role] += tokens;
  }
  const systemTokens = sessionTokens(input.systemPrompt);
  const toolTokens = input.tools.reduce(
    (sum, tool) => sum + sessionTokens(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters })),
    0,
  );
  return {
    totalTokens: systemTokens + toolTokens + messageTokens,
    systemTokens,
    toolTokens,
    messageTokens,
    toolOutputTokens: byRole.tool,
    messages: input.messages.length,
    byRole,
  };
}
export const TOOL_RESULT_TOKEN_LIMIT = 2_000;
const TOOL_OUTPUT_TOKEN_LIMIT = 4_000;
export const TOOL_RESULT_RESERVE = TOOL_RESULT_TOKEN_LIMIT;
export interface ToolOutputAccount {
  requestBudgetTokens?: number;
  rawTokens: number;
  toolOutputTokens: number;
  foldedResults: number;
  totalTokens: number;
  overBudgetTokens: number;
}
export interface FittedRequest {
  messages: AgentMessage[];
  toolOutput: ToolOutputAccount;
  historyTrimmed: number;
  folds: Array<{ toolCallId: string; content: string }>;
}
export function fitRequestToBudget(input: {
  messages: readonly AgentMessage[];
  systemPrompt: string;
  tools: readonly ToolDeclaration[];
  budgetTokens?: number;
  scale?: number;
  perResultTokens?: number;
  toolOutputTokens?: number;
  forceFoldToolResults?: boolean;
  historyTokens?: number;
}): FittedRequest {
  const perResult = input.perResultTokens ?? TOOL_RESULT_TOKEN_LIMIT;
  const turnLimit = input.toolOutputTokens ?? TOOL_OUTPUT_TOKEN_LIMIT;
  const scale = input.scale && input.scale > 0 ? input.scale : 1;
  const budget = input.budgetTokens === undefined ? undefined : input.budgetTokens / scale;
  const messages = [...input.messages];
  const folds: Array<{ toolCallId: string; content: string }> = [];
  const indexes = input.messages
    .map((message, index) => message.role === 'tool' ? index : -1)
    .filter((index) => index >= 0);
  let rawTokens = 0;
  for (const index of indexes) rawTokens += estimateTokens(input.messages[index]!);
  let folded = 0;
  if (indexes.length > 0) {
    const calls = new Map<string, unknown>();
    for (const message of input.messages) {
      for (const call of message.toolCalls ?? []) calls.set(call.toolCallId, call.input);
    }
    const stubs = new Map<number, { content: string; tokens: number }>();
    for (const index of indexes) {
      const message = input.messages[index]!;
      const content = foldStub(message, calls.get(message.toolCallId ?? ''));
      stubs.set(index, { content, tokens: sessionTokens(content) });
    }
    if (input.forceFoldToolResults) {
      for (const index of indexes) {
        const message = input.messages[index]!;
        if (isFoldStub(message.content)) continue;
        messages[index] = { ...message, content: stubs.get(index)!.content };
        if (message.toolCallId) folds.push({ toolCallId: message.toolCallId, content: stubs.get(index)!.content });
        folded += 1;
      }
    } else {
      const nonTool = accountRequest({
        messages: input.messages.filter((message) => message.role !== 'tool'),
        systemPrompt: input.systemPrompt,
        tools: input.tools,
      });
      const stubOverhead = [...stubs.values()].reduce((sum, stub) => sum + stub.tokens, 0);
      const bodyLimit = Math.max(0, turnLimit - stubOverhead);
      const ceiling = budget === undefined ? bodyLimit : Math.max(0, budget - nonTool.totalTokens - stubOverhead);
      let headRoom = Math.min(bodyLimit, ceiling);
      const newest = indexes.at(-1)!;
      for (const index of [...indexes].reverse()) {
        const message = input.messages[index]!;
        if (isFoldStub(message.content)) continue;
        const raw = estimateTokens(message);
        const allow = index === newest
          ? Math.min(perResult, raw)
          : Math.max(0, Math.min(perResult, headRoom));
        if (raw <= allow) {
          headRoom -= raw;
          continue;
        }
        const stub = stubs.get(index)!;
        if (stub.tokens >= raw) continue;
        const bodyBudget = Math.max(0, allow - stub.tokens);
        const tailBudget = message.content.includes('\n') ? Math.floor(bodyBudget * 0.2) : 0;
        const head = headToTokens(message.content, Math.max(0, bodyBudget - tailBudget - 2));
        const tail = tailBudget > 0 ? tailToTokens(message.content, tailBudget) : '';
        const foldedBody = tail === '' ? head : `${head}\n…\n${tail}`;
        const content = foldedBody.length === 0 ? stub.content : `${foldedBody}${stub.content}`;
        messages[index] = { ...message, content };
        if (message.toolCallId) folds.push({ toolCallId: message.toolCallId, content });
        headRoom = Math.max(0, headRoom - Math.min(raw, sessionTokens(foldedBody)));
        folded += 1;
      }
    }
  }
  let historyTrimmed = 0;
  if (input.historyTokens !== undefined) {
    const measure = () => {
      const account = accountRequest({ messages, systemPrompt: input.systemPrompt, tools: input.tools });
      return {
        total: account.totalTokens,
        history: account.byRole.user + account.byRole.assistant,
      };
    };
    let state = measure();
    while ((budget !== undefined && state.total > budget) || state.history > input.historyTokens) {
      const removed = removeOldestHistory(messages);
      if (removed === 0) break;
      historyTrimmed += removed;
      state = measure();
    }
  }
  const final = accountRequest({ messages, systemPrompt: input.systemPrompt, tools: input.tools });
  return {
    messages,
    historyTrimmed,
    folds,
    toolOutput: {
      ...(input.budgetTokens === undefined ? {} : { requestBudgetTokens: input.budgetTokens }),
      rawTokens,
      toolOutputTokens: final.toolOutputTokens,
      foldedResults: folded,
      totalTokens: final.totalTokens,
      overBudgetTokens: budget === undefined ? 0 : Math.max(0, Math.round(final.totalTokens * scale - input.budgetTokens!)),
    },
  };
}
function removeOldestHistory(messages: AgentMessage[]): number {
  let lastUser = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]!.role === 'user') { lastUser = index; break; }
  }
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (message.role === 'system' || message.role === 'tool') continue;
    if (message.role === 'user' && index === lastUser) continue;
    if (message.role === 'assistant' && (message.toolCalls?.length ?? 0) > 0) {
      const callIds = new Set(message.toolCalls!.map((call) => call.toolCallId));
      const removedTools = new Set<number>();
      for (let toolIndex = index + 1; toolIndex < messages.length; toolIndex += 1) {
        const tool = messages[toolIndex]!;
        if (tool.role === 'tool' && tool.toolCallId && callIds.has(tool.toolCallId)) removedTools.add(toolIndex);
      }
      messages.splice(index, 1);
      if (removedTools.size > 0) {
        const shift = (position: number) => position > index ? position - 1 : position;
        for (const position of [...removedTools].sort((a, b) => b - a)) messages.splice(shift(position), 1);
      }
      return 1;
    }
    messages.splice(index, 1);
    return 1;
  }
  return 0;
}
function isFoldStub(content: string): boolean {
  return content.includes('[tool output folded:');
}
function foldStub(message: AgentMessage, input: unknown): string {
  const text = message.content;
  const chars = [...text].length;
  const tokens = estimateTokens(message);
  const tool = message.toolName ?? 'tool';
  const call = message.toolCallId ?? '?';
  const key = foldKey(message, input);
  const address = key === undefined
    ? `key: tool_call:${call} (full text is not addressable from here)`
    : `key: ${key} (re-read with the read tool)`;
  const excerpt = text.replace(/\s+/gu, ' ').trim().slice(0, 80);
  const quote = excerpt === '' ? '' : `; 原文: ${excerpt}`;
  const marker = `[tool output folded: ${tool} ${call}; ${address}${quote}]`;
  if (tokens < 400) return `\n\n${marker}`;
  return `\n\n[tool output folded: ${tool} ${call}, ${chars} chars / ~${tokens} tokens; ${address}${quote}]`;
}
function foldKey(message: AgentMessage, input: unknown): string | undefined {
  const path = input && typeof input === 'object' && 'path' in input
    ? (input as { path?: unknown }).path
    : undefined;
  if (typeof path === 'string' && path.trim() !== '') return path.trim();
  if (message.toolName === 'bash') {
    const pointer = /full output: ([^\])]+)\]/u.exec(message.content);
    if (pointer) return pointer[1]!.trim();
  }
  return undefined;
}
function headToTokens(text: string, budget: number): string {
  if (budget <= 0) return '';
  let used = 0;
  let end = 0;
  for (const character of text) {
    const cost = character.codePointAt(0)! < 128 ? 0.25 : 0.64;
    if (Math.ceil(used + cost) > budget) break;
    used += cost;
    end += character.length;
  }
  return text.slice(0, end);
}
function tailToTokens(text: string, budget: number): string {
  if (budget <= 0) return '';
  let used = 0;
  let start = text.length;
  while (start > 0) {
    let size = 1;
    const code = text.charCodeAt(start - 1);
    if (code >= 0xdc00 && code <= 0xdfff && start >= 2) {
      const high = text.charCodeAt(start - 2);
      if (high >= 0xd800 && high <= 0xdbff) size = 2;
    }
    const codePoint = text.codePointAt(start - size)!;
    const cost = codePoint < 128 ? 0.25 : 0.64;
    if (Math.ceil(used + cost) > budget) break;
    used += cost;
    start -= size;
  }
  return text.slice(start);
}
export class ContextCalibrator {
  private readonly factors = new Map<string, number>();
  factor(model: string): number {
    return this.factors.get(model) ?? 1;
  }
  calibrate(model: string, account: ContextAccount): ContextAccount {
    const factor = this.factor(model);
    if (factor === 1) return account;
    const scale = (tokens: number) => Math.round(tokens * factor);
    const systemTokens = scale(account.systemTokens);
    const toolTokens = scale(account.toolTokens);
    const messageTokens = scale(account.messageTokens);
    return {
      totalTokens: systemTokens + toolTokens + messageTokens,
      systemTokens,
      toolTokens,
      messageTokens,
      toolOutputTokens: scale(account.toolOutputTokens),
      messages: account.messages,
      byRole: {
        user: scale(account.byRole.user),
        assistant: scale(account.byRole.assistant),
        tool: scale(account.byRole.tool),
        system: scale(account.byRole.system),
      },
    };
  }
  observe(model: string, estimated: number, actual: number | undefined): ContextCalibration | undefined {
    if (actual === undefined || actual <= 0 || estimated <= 0) return undefined;
    const factor = this.factor(model);
    const corrected = Math.round(estimated * factor);
    const deviation = Math.abs(actual - corrected) / Math.max(1, corrected);
    if (deviation <= CONTEXT_CALIBRATION_THRESHOLD) return undefined;
    const next = Math.min(CONTEXT_CALIBRATION_MAX, Math.max(CONTEXT_CALIBRATION_MIN, actual / estimated));
    this.factors.set(model, next);
    return { factor: next, estimated, actual, adjusted: true };
  }
}
