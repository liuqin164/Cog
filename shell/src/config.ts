import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { localDateFor } from 'cogmem';
import { readPluginRegistry } from './plugins/registry.ts';
import { readPetMode } from './pet.ts';
import { DEFAULT_MAX_IDLE_TURNS } from './state/agent-loop.ts';
import { normalizeCompanionName } from './companion-name.ts';
import { readApprovalMode, type ApprovalMode } from './approvals.ts';
import { DEFAULT_PROACTIVITY_LEVEL, PROACTIVITY_LEVELS } from './proactivity.ts';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  EMBEDDING_QUERY_PREFIX,
  REMOTE_EMBEDDING_DEFAULTS,
  type EmbeddingConfig,
} from './embedding/model.ts';
export { DEFAULT_MAX_IDLE_TURNS };
export function sessionLaneId(baseSessionId: string, now: number, timeZone: string): string {
  return `${baseSessionId}:${localDateFor(now, timeZone)}`;
}
export function previousSessionLaneId(sessionId: string): string | undefined {
  const index = sessionId.lastIndexOf(':');
  if (index <= 0) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(sessionId.slice(index + 1));
  if (!match) return undefined;
  const previous = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - 1));
  return `${sessionId.slice(0, index)}:${previous.toISOString().slice(0, 10)}`;
}
export interface RunBudget {
  maxTurnsPerRun: number;
  maxTokensPerRun: number;
}
export interface DailyBudget {
  maxTokensPerDay: number;
}
export interface NightBudget {
  maxTokensPerNight: number;
}
export interface ShellConfig {
  workspaceRoot: string;
  projectId: string;
  agentId: string;
  companionName: string;
  sessionId: string;
  dbPath: string;
  dataDir: string;
  timeZone: string;
  model: { baseUrl: string; apiKey: string; model: string; timeoutMs: number; contextWindow?: number; maxOutputTokens?: number };
  contextSweetSpot: number;
  contextSweetSpotExplicit: boolean;
  tailTurns: number;
  budgets: RunBudget & { toolWhitelist: string[] | null };
  workBudget: RunBudget;
  runBudgetEnabled: boolean;
  dailyBudget: DailyBudget;
  nightBudget: NightBudget;
  maxIdleTurns: number;
  dream: { windowStartHour: number; windowEndHour: number; runKernelNight: boolean; maxEpisodes: number };
  quiet?: { startHour: number; endHour: number };
  idleWakeIntervalMs: number;
  tickIntervalMs: number;
  freshness: { intervalMs: number; embeddingBatch: number; bindingBatch: number };
  http: { enabled: boolean; port: number; hostname: string };
  plugins: string[];
  terminalEnabled: boolean;
  receipts: boolean;
  petMode: boolean;
  embedding: EmbeddingConfig;
  attach: { enabled: boolean; socketPath?: string };
  approvalMode: ApprovalMode;
  proactivityLevel: number;
}
function env(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === '' ? undefined : value;
}
function envAllowEmpty(name: string): string | undefined {
  return process.env[name];
}
function envInt(name: string, fallback: number, min: number, max: number): number { const raw = env(name); if (raw === undefined) return fallback; const value = Number(raw); if (!/^\d+$/.test(raw) || !Number.isInteger(value) || value < min || value > max) throw new Error(`invalid_env_integer: ${name}=${raw}; expected integer ${min}-${max}`); return value; }
function envPositiveInt(names: readonly string[]): number | undefined {
  for (const name of names) {
    const raw = env(name);
    if (raw === undefined) continue;
    const value = Number(raw);
    if (!/^\d+$/u.test(raw) || !Number.isInteger(value) || value <= 0) throw new Error(`invalid_env_integer: ${name}=${raw}; expected positive integer`);
    return value;
  }
  return undefined;
}
function envBool(name: string, fallback: boolean): boolean { const raw = env(name); if (raw === undefined) return fallback; const value = raw.toLowerCase(); if (value === 'on' || value === 'true' || value === '1') return true; if (value === 'off' || value === 'false' || value === '0') return false; throw new Error(`invalid_env_boolean: ${name}=${raw}; expected on|off|true|false|1|0`); }
function tailTurnsFromEnv(): number {
  const raw = env('COG_TAIL_TURNS');
  if (raw === undefined) return 8;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`invalid_tail_turns: COG_TAIL_TURNS=${raw}`);
  return value;
}
function embeddingFromEnv(): EmbeddingConfig {
  const raw = env('COGMEM_EMBEDDING_PROVIDER');
  if (raw === undefined || raw === 'local') {
    return {
      provider: 'local',
      baseUrl: '',
      model: EMBEDDING_MODEL,
      dimensions: EMBEDDING_DIMENSIONS,
      queryPrefix: envAllowEmpty('COGMEM_EMBEDDING_QUERY_PREFIX') ?? EMBEDDING_QUERY_PREFIX,
    };
  }
  if (raw !== 'ollama' && raw !== 'openai') {
    throw new Error(`invalid_embedding_provider: COGMEM_EMBEDDING_PROVIDER=${raw}; expected local, ollama or openai`);
  }
  const defaults = REMOTE_EMBEDDING_DEFAULTS[raw];
  const model = env('COGMEM_EMBEDDING_MODEL');
  if (model === undefined) throw new Error('invalid_embedding_config: COGMEM_EMBEDDING_MODEL is required for a remote provider');
  const dimensions = embeddingDimensionsFromEnv();
  return {
    provider: raw,
    baseUrl: env('COGMEM_EMBEDDING_BASE_URL') ?? defaults.baseUrl,
    model,
    ...(dimensions === undefined ? {} : { dimensions }),
    queryPrefix: envAllowEmpty('COGMEM_EMBEDDING_QUERY_PREFIX') ?? '',
  };
}
function embeddingDimensionsFromEnv(): number | undefined {
  const raw = env('COGMEM_EMBEDDING_DIMENSIONS');
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`invalid_embedding_dimensions: COGMEM_EMBEDDING_DIMENSIONS=${raw}`);
  }
  return value;
}
function quietFromEnv(): ShellConfig['quiet'] {
  const start = env('COG_QUIET_START');
  const end = env('COG_QUIET_END');
  if (start === undefined && end === undefined) return undefined;
  const startHour = Number(start);
  const endHour = Number(end);
  if (
    start === undefined || end === undefined
    || !Number.isInteger(startHour) || startHour < 0 || startHour > 23
    || !Number.isInteger(endHour) || endHour < 0 || endHour > 23
    || startHour === endHour
  ) {
    throw new Error(`invalid_quiet_window: COG_QUIET_START=${start ?? ''} COG_QUIET_END=${end ?? ''}; both hours are required, 0-23, and must differ`);
  }
  return { startHour, endHour };
}
function readBudgetConfig(dataDir: string): { work?: Partial<RunBudget>; autonomous?: Partial<RunBudget>; daily?: Partial<DailyBudget>; night?: Partial<NightBudget>; maxIdleTurns?: number; runBudgetEnabled?: boolean; proactivityLevel?: number } {
  const path = join(dataDir, 'budgets.json');
  if (!existsSync(path)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`invalid_budgets_config: ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`invalid_budgets_config: ${path}: expected an object`);
  const record = parsed as Record<string, unknown>;
  return {
    ...(record.work === undefined ? {} : { work: budgetTier(record.work, path, 'work') }),
    ...(record.autonomous === undefined ? {} : { autonomous: budgetTier(record.autonomous, path, 'autonomous') }),
    ...(record.maxTokensPerDay === undefined ? {} : { daily: dailyBudget(record.maxTokensPerDay, path) }),
    ...(record.maxTokensPerNight === undefined ? {} : { night: nightBudget(record.maxTokensPerNight, path) }),
    ...(record.maxIdleTurns === undefined ? {} : { maxIdleTurns: positiveInteger(record.maxIdleTurns, path, 'maxIdleTurns') }),
    ...(record.runBudgetEnabled === undefined ? {} : { runBudgetEnabled: booleanValue(record.runBudgetEnabled, path, 'runBudgetEnabled') }),
    ...(record.proactivityLevel === undefined ? {} : { proactivityLevel: proactivityLevel(record.proactivityLevel, path) }),
  };
}
function proactivityLevel(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= PROACTIVITY_LEVELS.length) {
    throw new Error(`invalid_budgets_config: ${path}: proactivityLevel must be an integer 0-${PROACTIVITY_LEVELS.length - 1}`);
  }
  return value;
}
function persistBudgetField(dataDir: string, field: string, value: unknown): void {
  const path = join(dataDir, 'budgets.json');
  const raw = existsSync(path) ? readFileSync(path, 'utf8') : '{}';
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`invalid_budgets_config: ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  writeFileSync(path, `${JSON.stringify({ ...parsed, [field]: value }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}
export function persistProactivityLevel(dataDir: string, level: number): void {
  persistBudgetField(dataDir, 'proactivityLevel', proactivityLevel(level, join(dataDir, 'budgets.json')));
}
function booleanValue(value: unknown, path: string, name: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`invalid_budgets_config: ${path}: ${name} must be a boolean`);
  return value;
}
export function persistRunBudgetEnabled(dataDir: string, enabled: boolean): void {
  persistBudgetField(dataDir, 'runBudgetEnabled', enabled);
}
function positiveInteger(value: unknown, path: string, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`invalid_budgets_config: ${path}: ${name} must be a positive integer`);
  }
  return value;
}
function dailyBudget(value: unknown, path: string): Partial<DailyBudget> {
  return { maxTokensPerDay: positiveInteger(value, path, 'maxTokensPerDay') };
}
function nightBudget(value: unknown, path: string): Partial<NightBudget> {
  return { maxTokensPerNight: positiveInteger(value, path, 'maxTokensPerNight') };
}
function budgetTier(value: unknown, path: string, name: string): Partial<RunBudget> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`invalid_budgets_config: ${path}: ${name} must be an object`);
  const record = value as Record<string, unknown>;
  const out: Partial<RunBudget> = {};
  for (const key of ['maxTurnsPerRun', 'maxTokensPerRun'] as const) {
    const raw = record[key];
    if (raw === undefined) continue;
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
      throw new Error(`invalid_budgets_config: ${path}: ${name}.${key} must be a positive integer`);
    }
    out[key] = raw;
  }
  return out;
}
export const DEFAULT_AUTONOMOUS_BUDGET: RunBudget = { maxTurnsPerRun: 6, maxTokensPerRun: 20_000 };
export const DEFAULT_WORK_BUDGET: RunBudget = { maxTurnsPerRun: 32, maxTokensPerRun: 400_000 };
export const DEFAULT_DAILY_BUDGET: DailyBudget = { maxTokensPerDay: 2_000_000 };
export const DEFAULT_NIGHT_BUDGET: NightBudget = { maxTokensPerNight: 200_000 };
function installedCompanion(): { dataDir: string; choices: Record<string, unknown> } | undefined {
  const dataDir = join(homedir(), '.cogmem', 'companion');
  try {
    const state = JSON.parse(readFileSync(join(dataDir, 'install.json'), 'utf8')) as { choices?: Record<string, unknown> };
    return { dataDir, choices: state.choices ?? {} };
  } catch {
    return undefined;
  }
}
export function defaultShellConfig(overrides: Partial<ShellConfig> = {}): ShellConfig {
  const explicitData = overrides.dataDir ?? env('COG_DATA');
  const installed = explicitData ? undefined : installedCompanion();
  const choices = installed?.choices ?? {};
  const workspaceRoot = overrides.workspaceRoot ?? env('COG_WORKSPACE') ?? (typeof choices.workspaceRoot === 'string' ? choices.workspaceRoot : undefined) ?? process.cwd();
  const dataDir = explicitData ?? installed?.dataDir ?? `${workspaceRoot}/.cogmem-shell`;
  const operating = readBudgetConfig(dataDir);
  const autonomous: RunBudget = { ...DEFAULT_AUTONOMOUS_BUDGET, ...operating.autonomous };
  const work: RunBudget = { ...DEFAULT_WORK_BUDGET, ...operating.work };
  const daily: DailyBudget = { ...DEFAULT_DAILY_BUDGET, ...operating.daily };
  const night: NightBudget = { ...DEFAULT_NIGHT_BUDGET, ...operating.night };
  const maxIdleTurns = overrides.maxIdleTurns ?? operating.maxIdleTurns ?? DEFAULT_MAX_IDLE_TURNS;
  const dream = overrides.dream ?? {
    windowStartHour: envInt('COG_DREAM_START', 2, 0, 23),
    windowEndHour: envInt('COG_DREAM_END', 5, 0, 23),
    runKernelNight: envBool('COG_DREAM_KERNEL', true),
    maxEpisodes: envInt('COG_DREAM_MAX_EPISODES', 25, 1, Number.MAX_SAFE_INTEGER),
  };
  if (dream.windowStartHour === dream.windowEndHour) {
    throw new Error(`invalid_dream_window: start ${dream.windowStartHour} equals end ${dream.windowEndHour}; a zero-length window never runs Dream`);
  }
  const registryPlugins = readPluginRegistry(dataDir);
  return {
    workspaceRoot,
    projectId: overrides.projectId ?? env('COG_PROJECT') ?? (typeof choices.projectId === 'string' ? choices.projectId : undefined) ?? 'companion',
    agentId: overrides.agentId ?? env('COG_AGENT') ?? (typeof choices.agentId === 'string' ? choices.agentId : undefined) ?? 'cogmem-companion',
    companionName: overrides.companionName ?? normalizeCompanionName(choices.companionName),
    sessionId: overrides.sessionId ?? env('COG_SESSION') ?? 'session-default',
    dbPath: overrides.dbPath ?? env('COG_DB') ?? `${dataDir}/memory.sqlite`,
    dataDir,
    timeZone: overrides.timeZone ?? env('COG_TZ') ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC',
    model: overrides.model ?? {
      baseUrl: env('MG_BASE_URL') ?? 'http://127.0.0.1:3425/v1',
      apiKey: env('MG_API_KEY') ?? 'magpie',
      model: env('MG_MODEL') ?? 'auto/deepseek-v4.1-flash',
      timeoutMs: 120_000,
      ...(envPositiveInt(['COG_MODEL_CONTEXT_WINDOW', 'COG_CONTEXT_WINDOW']) !== undefined ? { contextWindow: envPositiveInt(['COG_MODEL_CONTEXT_WINDOW', 'COG_CONTEXT_WINDOW'])! } : {}),
      ...(envPositiveInt(['COG_MODEL_MAX_OUTPUT_TOKENS', 'COG_MAX_OUTPUT_TOKENS']) !== undefined ? { maxOutputTokens: envPositiveInt(['COG_MODEL_MAX_OUTPUT_TOKENS', 'COG_MAX_OUTPUT_TOKENS'])! } : {}),
    },
    budgets: overrides.budgets ?? {
      ...autonomous,
      toolWhitelist: ['read', 'write', 'edit', 'bash', 'http_request', 'browser_fetch', 'browser_screenshot', 'delegate_acp', 'propose_command', 'request_credential', 'propose_soul_edit', 'propose_plugin', 'plugin_proposal_status', 'installed_plugins', 'ask_user', 'declare_task', 'memory'],
    },
    workBudget: overrides.workBudget ?? work,
    runBudgetEnabled: overrides.runBudgetEnabled ?? operating.runBudgetEnabled ?? true,
    dailyBudget: overrides.dailyBudget ?? daily,
    nightBudget: overrides.nightBudget ?? night,
    maxIdleTurns,
    quiet: overrides.quiet ?? quietFromEnv(),
    contextSweetSpot: overrides.contextSweetSpot ?? 10_800,
    contextSweetSpotExplicit: overrides.contextSweetSpot !== undefined,
    tailTurns: overrides.tailTurns ?? tailTurnsFromEnv(),
    dream,
    idleWakeIntervalMs: overrides.idleWakeIntervalMs ?? 30 * 60_000,
    tickIntervalMs: overrides.tickIntervalMs ?? 30_000,
    freshness: overrides.freshness ?? { intervalMs: 60_000, embeddingBatch: 16, bindingBatch: 50 },
    http: overrides.http ?? {
      enabled: envBool('COG_HTTP', true),
      port: envInt('COG_HTTP_PORT', typeof choices.httpPort === 'number' ? choices.httpPort : 7338, 0, 65535),
      hostname: '127.0.0.1',
    },
    plugins: overrides.plugins ?? registryPlugins,
    terminalEnabled: overrides.terminalEnabled ?? envBool('COG_TERMINAL', true),
    receipts: overrides.receipts ?? envBool('COG_RECEIPTS', true),
    petMode: overrides.petMode ?? readPetMode(dataDir),
    embedding: overrides.embedding ?? embeddingFromEnv(),
    attach: overrides.attach ?? {
      enabled: envBool('COG_ATTACH', false),
      socketPath: env('COG_ATTACH_SOCKET'),
    },
    approvalMode: overrides.approvalMode ?? readApprovalMode(dataDir),
    proactivityLevel: overrides.proactivityLevel ?? operating.proactivityLevel ?? DEFAULT_PROACTIVITY_LEVEL,
  };
}
