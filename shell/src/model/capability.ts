export type CapabilitySource = 'declared' | 'probed' | 'default';
export type BudgetLaneName = 'system' | 'tools' | 'memory' | 'history' | 'toolResults';
export interface ModelProbeStatus {
  state: 'not_needed' | 'ok' | 'failed' | 'pending';
  attempts: number;
  at?: number;
  nextRetryAt?: number;
  error?: string;
}
export interface ModelCapability {
  model: string;
  contextWindow: number;
  maxOutputTokens: number;
  source: CapabilitySource;
  maxOutputSource: CapabilitySource;
  detail: string;
  probe?: ModelProbeStatus;
}
export interface ContextBudgetPlan {
  capability: ModelCapability;
  outputReserve: number;
  inputTokens: number;
  lanes: Record<BudgetLaneName, number>;
  perToolResultTokens: number;
  recallLimit: number;
}
export interface ContextLaneUsage {
  totalTokens: number;
  lanes: Record<BudgetLaneName, number>;
  percent: Record<BudgetLaneName, number>;
}
export interface ContextStatusView {
  mode?: 'adaptive' | 'explicit';
  explicitTarget?: number;
  probe?: ModelProbeStatus | null;
  model: string;
  requestedModel: string;
  window: number;
  maxOutputTokens: number;
  outputReserve: number;
  inputBudget: number;
  source: CapabilitySource;
  maxOutputSource: CapabilitySource;
  detail: string;
  recallLimit: number;
  perToolResultTokens: number;
  allocation: Record<BudgetLaneName, number>;
  actual: ContextLaneUsage | null;
}
export const DEFAULT_CONTEXT_WINDOW = 32_768;
export const DEFAULT_MAX_OUTPUT_TOKENS = 4_096;
const MAX_OUTPUT_RESERVE_RATIO = 0.4;
const LANE_SHARES: Record<'system' | 'tools', number> = { system: 0.14, tools: 0.14 };
const REMAINING_SHARES: Record<'memory' | 'history' | 'toolResults', number> = {
  memory: 0.30,
  history: 0.24,
  toolResults: 0.18,
};
const LANE_BOUNDS: Record<BudgetLaneName, { min: number; max: number }> = {
  system: { min: 2_048, max: 16_384 },
  tools: { min: 2_048, max: 32_768 },
  memory: { min: 2_048, max: 400_000 },
  history: { min: 2_048, max: 400_000 },
  toolResults: { min: 1_024, max: 250_000 },
};
const WINDOW_KEYS = ['context_window', 'context_length', 'max_context_length', 'max_model_len', 'max_sequence_length', 'max_seq_len', 'context_size', 'contextWindow', 'contextLength', 'max_input_tokens'];
const OUTPUT_KEYS = ['max_output_tokens', 'max_completion_tokens', 'max_output_len', 'max_output_length', 'output_token_limit', 'max_tokens', 'maxOutputTokens', 'max_output'];
export function capabilitySourceLabel(source: CapabilitySource): string {
  if (source === 'declared') return '声明';
  if (source === 'probed') return '探测';
  return '默认（推测值）';
}
function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}
function pickPositive(record: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = positiveInteger(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}
function entryContextWindow(entry: Record<string, unknown>): number | undefined {
  const direct = pickPositive(entry, WINDOW_KEYS);
  if (direct !== undefined) return direct;
  for (const nestedKey of ['top_provider', 'metadata', 'limits']) {
    const nested = entry[nestedKey];
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const value = pickPositive(nested as Record<string, unknown>, WINDOW_KEYS);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}
function entryMaxOutput(entry: Record<string, unknown>): number | undefined {
  const direct = pickPositive(entry, OUTPUT_KEYS);
  if (direct !== undefined) return direct;
  for (const nestedKey of ['top_provider', 'metadata', 'limits']) {
    const nested = entry[nestedKey];
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const value = pickPositive(nested as Record<string, unknown>, OUTPUT_KEYS);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}
function modelEntryId(entry: Record<string, unknown>): string {
  for (const key of ['id', 'model', 'name']) {
    if (typeof entry[key] === 'string') return (entry[key] as string).trim();
  }
  return '';
}
function findModelEntry(entries: readonly unknown[], model: string): Record<string, unknown> | undefined {
  const objects = entries.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry));
  const target = model.trim();
  const exact = objects.find((entry) => modelEntryId(entry) === target);
  if (exact) return exact;
  const lower = target.toLowerCase();
  const insensitive = objects.find((entry) => modelEntryId(entry).toLowerCase() === lower);
  if (insensitive) return insensitive;
  const suffixed = objects.filter((entry) => {
    const id = modelEntryId(entry).toLowerCase();
    if (!id || !lower) return false;
    return lower.endsWith(`/${id}`) || id.endsWith(`/${lower}`);
  });
  return suffixed.length === 1 ? suffixed[0] : undefined;
}
export function parseModelsResponse(body: unknown, model: string): { contextWindow?: number; maxOutputTokens?: number } | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const record = body as Record<string, unknown>;
  const list = Array.isArray(record.data) ? record.data
    : Array.isArray(record.models) ? record.models
      : Array.isArray(body) ? body
        : [];
  const entry = findModelEntry(list, model);
  if (!entry) return undefined;
  const contextWindow = entryContextWindow(entry);
  const maxOutputTokens = entryMaxOutput(entry);
  if (contextWindow === undefined && maxOutputTokens === undefined) return undefined;
  return {
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
  };
}
export async function probeModelMetadata(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ contextWindow?: number; maxOutputTokens?: number } | undefined> {
  const fetcher = input.fetchImpl ?? fetch;
  try {
    const url = `${input.baseUrl.replace(/\/+$/u, '')}/models`;
    const response = await fetcher(url, {
      method: 'GET',
      headers: { accept: 'application/json', ...(input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {}) },
      signal: AbortSignal.timeout(input.timeoutMs ?? 2_000),
    });
    if (!response.ok) return undefined;
    return parseModelsResponse(await response.json(), input.model);
  } catch {
    return undefined;
  }
}
export function resolveModelCapability(input: {
  model: string;
  declared?: { contextWindow?: number; maxOutputTokens?: number };
  probed?: { contextWindow?: number; maxOutputTokens?: number };
}): ModelCapability {
  const declaredWindow = positiveInteger(input.declared?.contextWindow);
  const probedWindow = positiveInteger(input.probed?.contextWindow);
  const declaredOutput = positiveInteger(input.declared?.maxOutputTokens);
  const probedOutput = positiveInteger(input.probed?.maxOutputTokens);
  const windowSource: CapabilitySource = declaredWindow !== undefined ? 'declared' : probedWindow !== undefined ? 'probed' : 'default';
  const outputSource: CapabilitySource = declaredOutput !== undefined ? 'declared' : probedOutput !== undefined ? 'probed' : 'default';
  const source = windowSource;
  const detail = windowSource === 'declared'
    ? 'route declaration'
    : windowSource === 'probed' ? 'provider /models' : 'conservative fallback';
  return {
    model: input.model,
    contextWindow: declaredWindow ?? probedWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens: declaredOutput ?? probedOutput ?? DEFAULT_MAX_OUTPUT_TOKENS,
    source,
    maxOutputSource: outputSource,
    detail,
  };
}
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
export function planContextBudget(capability: ModelCapability): ContextBudgetPlan {
  const window = capability.contextWindow;
  const maxReserve = Math.max(1, Math.min(Math.floor(window * MAX_OUTPUT_RESERVE_RATIO), Math.max(1, window - 1_024)));
  const outputReserve = Math.max(1, Math.min(capability.maxOutputTokens, maxReserve));
  const inputTokens = Math.max(1, window - outputReserve);
  const laneValue = (name: BudgetLaneName, desired: number): number => {
    const bounds = LANE_BOUNDS[name];
    return clamp(Math.floor(desired), Math.min(bounds.min, inputTokens), Math.min(bounds.max, inputTokens));
  };
  const system = laneValue('system', inputTokens * LANE_SHARES.system);
  const tools = laneValue('tools', inputTokens * LANE_SHARES.tools);
  const remaining = Math.max(0, inputTokens - system - tools);
  const remainingTotal = REMAINING_SHARES.memory + REMAINING_SHARES.history + REMAINING_SHARES.toolResults;
  let lanes: Record<BudgetLaneName, number> = {
    system,
    tools,
    memory: laneValue('memory', remaining * REMAINING_SHARES.memory / remainingTotal),
    history: laneValue('history', remaining * REMAINING_SHARES.history / remainingTotal),
    toolResults: laneValue('toolResults', remaining * REMAINING_SHARES.toolResults / remainingTotal),
  };
  const total = lanes.system + lanes.tools + lanes.memory + lanes.history + lanes.toolResults;
  if (total > inputTokens) {
    const variable = ['memory', 'history', 'toolResults'] as const;
    let excess = total - inputTokens;
    for (const name of variable) {
      if (excess <= 0) break;
      const room = Math.max(0, lanes[name] - Math.min(LANE_BOUNDS[name].min, inputTokens));
      const cut = Math.min(room, excess);
      lanes[name] -= cut;
      excess -= cut;
    }
  }
  return {
    capability,
    outputReserve,
    inputTokens,
    lanes,
    perToolResultTokens: clamp(Math.floor(inputTokens * 0.03), 2_000, 32_000),
    recallLimit: clamp(Math.floor(inputTokens / 12_000), 3, 64),
  };
}
