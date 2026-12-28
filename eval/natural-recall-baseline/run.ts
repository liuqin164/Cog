#!/usr/bin/env bun
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { join, resolve } from 'node:path';

import { CompanionShell } from '../../shell/src/app.ts';
import { sessionContextPlugin } from '../../shell/src/plugins/session-context.ts';
import { accountRequest } from '../../shell/src/state/context-budget.ts';
import type { ModelCompletionInput, ModelProvider, ModelTurn } from '../../shell/src/state/agent-loop.ts';
import { ModelRegistry } from '../../src/models/ModelRegistry.ts';
import { sessionTokens } from '../../src/public.ts';
import {
  BASELINE_SHA,
  CRITERIA_VERSION,
  DAY_MS,
  SEED,
  TIME_ZONE,
  VIRTUAL_NOW,
  VIRTUAL_NOW_ISO,
  buildCorpus,
  hashCorpus,
  validateCorpus,
  type Corpus,
  type QuerySpec,
  type Role,
  type ScenarioSpec,
  type Split,
  type TurnSpec,
} from './corpus.ts';

process.env.COG_LIFE_LOOP = 'off';

const PROJECT_ID = 'eval-natural-recall';
const AGENT_ID = 'eval-agent';
const MEMORY_BUDGET = 6000;
const CANDIDATE_BUDGET = 256;
const K_VALUES = [3, 8];
const TAIL_TURNS = 8;
const LAYER_ORDER = ['write', 'candidate', 'same_turn_dedup', 'budget', 'first_input'] as const;

const repoRoot = resolve(import.meta.dir, '../..');
const workRoot = resolve(argument('work-dir') ?? join(repoRoot, '.cogmem', 'natural-recall-baseline'));
const outDir = resolve(argument('out-dir') ?? import.meta.dir);
const keepScratch = process.argv.includes('--keep');
const includeHeldOut = process.argv.includes('--held-out');
const only = argument('only');
mkdirSync(workRoot, { recursive: true });
process.env.TMPDIR ??= workRoot;
const runRoot = mkdtempSync(join(workRoot, 'run-'));

let networkCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (...input: Parameters<typeof fetch>) => {
  networkCalls += 1;
  throw new Error(`network_disabled: ${String(input[0])}`);
}) as typeof fetch;

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

function gitHead(): string {
  try {
    return execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]!;
}

class RecordingProvider implements ModelProvider {
  readonly name = 'local-recording';
  readonly model = 'local/recording';
  readonly calls: ModelCompletionInput[] = [];
  constructor(private readonly reply = '本地记录回答，不进行真实推理。') {}
  async complete(input: ModelCompletionInput): Promise<ModelTurn> {
    this.calls.push(input);
    return { text: this.reply, toolCalls: [] };
  }
}

type ArmName = 'selective' | 'immediate' | 'atlas';

interface ArmSpec {
  name: ArmName;
  ingestMode: 'selective_compile' | 'immediate_compile';
  atlas: boolean;
}

const ARMS: ArmSpec[] = [
  { name: 'selective', ingestMode: 'selective_compile', atlas: false },
  { name: 'immediate', ingestMode: 'immediate_compile', atlas: false },
  { name: 'atlas', ingestMode: 'selective_compile', atlas: true },
];

interface StoredEvent {
  eventKey: string;
  role: Role;
  eventId: string;
  text: string;
  localDate: string;
  occurredAt: number;
  turnId: string;
  sessionId: string;
}

type TurnEventMap = Record<string, Partial<Record<Role, StoredEvent>>>;

interface SeedResult {
  writes: Array<{
    turnKey: string;
    sessionId: string;
    rawEventIds: string[];
    compiled: boolean;
    reason: string;
    mode: string;
    ms: number;
  }>;
  events: TurnEventMap;
  atlasResult: unknown;
  atlasDocuments: number;
  seedMs: number;
}

interface EvaluationResult {
  requiredEvents: Array<{
    turnKey: string;
    role: Role;
    purpose: string;
    eventId: string | null;
    roleInLedger: Role | null;
    inRecall: boolean;
    siblingInRecall: boolean;
    inAssembly: boolean;
    textPresentInFinalInput: boolean;
    lossLayer: string | null;
  }>;
  requiredTextAllPresent: boolean;
  datePresent: boolean | null;
  senderLabelPresent: boolean | null;
  evidenceComplete: boolean;
  missedRecall: boolean;
  attributionMisjudgment: boolean;
  roleMissing: boolean;
  wrongSenderTokens: string[];
  unrelatedInjected: boolean;
  injectedTokens: string[];
  lossLayers: string[];
  primaryLossLayer: string | null;
  answer: { realModelCalled: false; answerHit: null; localProviderCalls: number };
}

interface HookRun {
  kind: 'hook';
  scenarioId: string;
  family: string;
  queryId: string;
  type: string;
  query: string;
  split: Split;
  arm: ArmName;
  k: number;
  recallMode: string;
  semanticIndex: boolean;
  queryPlanIntent: string | null;
  candidateCounts: Record<string, unknown> | null;
  selectedCount: number;
  recallEventIds: string[];
  recallItems: Array<{ text: string; role: string | null; eventId: string | null; whyMatched: string | null; sourceType: string | null }>;
  assembly: {
    usedTokens: number;
    targetTokens: number;
    lanes: Array<{ lane: string; status: string; tokens: number; itemIds: string[]; itemTexts: string[] }>;
    decisions: unknown[];
  } | null;
  assemblyRecallEventIds: string[];
  finalInputTextMasked: string;
  recallContextMasked: string;
  finalInputSha256: string;
  finalInputAnchorIds: string[];
  finalInputTokens: number;
  recallMs: number;
  pluginMs: number;
  totalMs: number;
  providerCalls: number;
  networkCalls: number;
  evaluation: EvaluationResult;
}

interface ShellRun {
  kind: 'shell';
  scenarioId: string;
  family: string;
  queryId: string;
  type: string;
  query: string;
  split: Split;
  arm: ArmName;
  k: number;
  recallLimit: number;
  providerCalls: number;
  networkCalls: number;
  firstRequestTokens: number;
  toolsCount: number;
  recallContextMasked: string;
  finalInputSha256: string;
  finalInputAnchorIds: string[];
  assembly: {
    usedTokens: number | null;
    targetTokens: number | null;
    lanes: Array<{ lane: string; status: string; tokens: number; itemIds: string[] }>;
  } | null;
  shellSummary: { stopReason: string | null; turns: number | null; error: string | null };
  latencyMs: number;
  evaluation: EvaluationResult;
}

interface CounterfactualNameResult {
  variantId: string;
  name: string;
  arm: ArmName;
  k: number;
  finalInputTextMasked: string;
  recallContextMasked: string;
  finalInputSha256: string;
  namePresent: boolean;
  userOriginalPresent: boolean;
  assistantExplanationPresent: boolean;
  evaluation: EvaluationResult;
}

interface CounterfactualSenderResult {
  historyId: string;
  sharedRole: Role;
  queryId: string;
  askedSender: Role;
  finalInputTextMasked: string;
  recallContextMasked: string;
  finalInputSha256: string;
  roleLabelPresent: boolean;
  sharedTextPresent: boolean;
  attributionOk: boolean;
  evaluation: EvaluationResult;
}

interface TypeSummaryRow {
  type: string;
  n: number;
  evidenceComplete: number;
  evidenceCompleteRate: number;
  attributionMisjudgment: number;
  attributionMisjudgmentRate: number;
  unrelatedInjected: number;
  unrelatedInjectionRate: number;
  missedRecall: number;
  missedRecallRate: number;
  answerHit: string;
  tokensAvg: number;
  tokensP95: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
}

interface ArmKSummaryRow {
  kind: string;
  arm: string;
  k: string;
  n: number;
  evidenceCompleteRate: number;
  attributionMisjudgmentRate: number;
  unrelatedInjectionRate: number;
  missedRecallRate: number;
  tokensAvg: number;
  tokensP95: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
}

interface FailureRow {
  layer: string;
  scenarioId: string;
  queryId: string;
  type: string;
  arm: string;
  k: number;
  missing: string[];
  injected: string[];
  wrongSenderTokens: string[];
  datePresent: boolean | null;
  senderLabelPresent: boolean | null;
  evidenceComplete: boolean;
}

interface NameSwapSummaryRow {
  arm: string;
  k: number;
  distinguishable: boolean;
  birchNamePresent: boolean;
  elmNamePresent: boolean;
  expectedDistinguishable: boolean;
  primaryLossLayer: string | null;
}

interface SenderSwapSummary {
  directionSensitiveByHistory: Record<string, boolean>;
  historyDistinguishableByQuery: Record<string, boolean>;
  roleLabelPresentAny: boolean;
}

interface TicketRunSummary {
  queryId: string;
  type: string;
  evidenceComplete: boolean;
  missedRecall: boolean;
  attributionMisjudgment: boolean;
  unrelatedInjected: boolean;
  injectedTokens: string[];
  wrongSenderTokens: string[];
  datePresent: boolean | null;
  senderLabelPresent: boolean | null;
  primaryLossLayer: string | null;
  lossLayers: string[];
  recallTexts: string[];
  finalInputTokens: number;
  totalMs: number;
}

interface TicketSummary {
  nameSwap: { expectedDistinguishable: boolean; selectiveK3: NameSwapSummaryRow | null };
  senderDirection: {
    publicMemoryBlockUnchanged: boolean;
    publicMemoryBlockSha256: { userQuestion: string | null; assistantQuestion: string | null };
    publicQueries: { userQuestion: TicketRunSummary | null; assistantQuestion: TicketRunSummary | null };
  };
  senderSwap: SenderSwapSummary;
  fullEpisodeGaps: {
    publicUserQuestion: TicketRunSummary | null;
    publicAssistantQuestion: TicketRunSummary | null;
    fileHandoff: TicketRunSummary | null;
    projectResume: TicketRunSummary | null;
  };
  sameDayAdjacentUnrelated: TicketRunSummary | null;
  actual217Days: TicketRunSummary | null;
  implicitClueOnly: {
    publicTable: TicketRunSummary | null;
    fileHandoff: TicketRunSummary | null;
    crossLanguage: Array<TicketRunSummary | null>;
  };
}

interface MarkdownResult {
  meta: {
    baselineSha: string;
    head: string;
    mainShaAtExecution: string | null;
    bun: string;
    platform: string;
    corpusHash: string;
    networkCalls: number;
    model: string;
  };
  counterfactuals: {
    nameSwap: CounterfactualNameResult[];
    nameSwapSummary: NameSwapSummaryRow[];
    senderSwap: CounterfactualSenderResult[];
    senderSwapSummary: SenderSwapSummary;
  };
  ticketCounterexamples: TicketSummary;
  hook: {
    summaryByType: TypeSummaryRow[];
    summaryByArmK: ArmKSummaryRow[];
    failures: FailureRow[];
    primaryRuns: HookRun[];
  };
  shell: {
    runs: ShellRun[];
    summaryByType: TypeSummaryRow[];
  };
  heldOut: {
    families: string[];
    hash: string;
    evaluated: boolean;
    note: string;
  };
}

function makeShell(dir: string, sessionId: string, provider: ModelProvider, contextSweetSpot = MEMORY_BUDGET): CompanionShell {
  return new CompanionShell({
    config: {
      workspaceRoot: join(dir, 'ws'),
      dataDir: join(dir, 'data'),
      dbPath: join(dir, 'data', 'memory.sqlite'),
      timeZone: TIME_ZONE,
      projectId: PROJECT_ID,
      agentId: AGENT_ID,
      sessionId,
      contextSweetSpot,
      terminalEnabled: false,
      http: { enabled: false, port: 0, hostname: '127.0.0.1' },
      plugins: [],
      dream: { windowStartHour: 0, windowEndHour: 1, runKernelNight: false, maxEpisodes: 5 },
      model: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'eval', model: 'local/recording', timeoutMs: 1000 },
    },
    modelProvider: provider,
    modelRegistry: ModelRegistry.defaults(),
    tick: false,
    now: () => VIRTUAL_NOW,
  });
}

function copyDataDir(seedDir: string, runDir: string): void {
  mkdirSync(join(runDir, 'data'), { recursive: true });
  for (const name of ['memory.sqlite', 'memory.sqlite-wal', 'memory.sqlite-shm']) {
    const source = join(seedDir, 'data', name);
    if (existsSync(source)) cpSync(source, join(runDir, 'data', name));
  }
}

async function seedTurns(seedDir: string, turns: TurnSpec[], arm: ArmSpec): Promise<SeedResult> {
  const provider = new RecordingProvider();
  const shell = makeShell(seedDir, `seed-${arm.name}`, provider);
  const started = performance.now();
  await shell.start();
  const writes: SeedResult['writes'] = [];
  const events: TurnEventMap = {};
  try {
    for (let index = 0; index < turns.length; index += 1) {
      const turn = turns[index]!;
      const timestamp = VIRTUAL_NOW - turn.daysAgo * DAY_MS + (turn.offsetMs ?? 0);
      const writeStarted = performance.now();
      const result = await shell.backend.rememberTurnWithResult({
        agentId: AGENT_ID,
        projectId: PROJECT_ID,
        sessionId: turn.sessionId,
        threadId: turn.sessionId,
        userText: turn.userText,
        assistantText: turn.assistantText,
        timestamp,
        timeZone: TIME_ZONE,
        ingestMode: arm.ingestMode,
      });
      const ms = performance.now() - writeStarted;
      writes.push({
        turnKey: turn.key,
        sessionId: turn.sessionId,
        rawEventIds: result.rawEventIds,
        compiled: result.compiled,
        reason: result.reason,
        mode: result.mode,
        ms,
      });
      const turnEvents: Partial<Record<Role, StoredEvent>> = {};
      for (const eventId of result.rawEventIds) {
        const event = shell.kernel.eventStore.getEvent(eventId);
        if (!event) throw new Error(`missing stored event ${eventId}`);
        const role: Role = event.role === 'assistant' ? 'assistant' : 'user';
        const text = String((event.payload as { text?: unknown }).text ?? '');
        const stored: StoredEvent = {
          eventKey: turn.key,
          role,
          eventId: event.eventId,
          text,
          localDate: event.localDate ?? '',
          occurredAt: event.occurredAt,
          turnId: event.turnId ?? `${turn.sessionId}:${index}`,
          sessionId: turn.sessionId,
        };
        turnEvents[role] = stored;
      }
      events[turn.key] = turnEvents;
    }
    let atlasResult: unknown = null;
    if (arm.atlas) atlasResult = shell.kernel.rebuildMemoryAtlas({ projectId: PROJECT_ID });
    const atlasDocuments = (shell.kernel as unknown as { memoryAtlasStore: { countDocuments(projectId: string): number } }).memoryAtlasStore.countDocuments(PROJECT_ID);
    if (provider.calls.length !== 0) throw new Error(`unexpected model call during seed: ${provider.calls.length}`);
    return { writes, events, atlasResult, atlasDocuments, seedMs: performance.now() - started };
  } finally {
    await shell.stop();
  }
}

function normalizeText(value: string): string {
  return value.replace(/\s+/gu, ' ').trim().toLowerCase();
}

function includesExact(haystack: string, needle: string): boolean {
  const normalizedNeedle = normalizeText(needle);
  if (!normalizedNeedle) return false;
  return normalizeText(haystack).includes(normalizedNeedle);
}

function includesToken(haystack: string, token: string): boolean {
  return normalizeText(haystack).includes(normalizeText(token));
}

function maskRandomIds(value: string): string {
  return value
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, 'ID')
    .replace(/evt-ID/gu, 'evt-ID')
    .replace(/episode-ID/gu, 'episode-ID');
}

function roleMarkerMatches(value: string, role: Role): boolean {
  const name = role === 'user' ? '(?:user|owner|用户|主人)' : '(?:assistant|助手)';
  return new RegExp(`(?:^|\\n)\\s*(?:[-*]\\s*)?${name}\\s*[:：]`, 'iu').test(value)
    || new RegExp(`(?:role|sender|speaker)\\s*[=:]\\s*${role}`, 'iu').test(value);
}

function recallContextBlock(value: string): string {
  const start = value.indexOf('<COGMEM_RECALL_CONTEXT');
  if (start < 0) return '';
  const end = value.indexOf('</COGMEM_RECALL_CONTEXT>', start);
  return end < 0 ? value.slice(start) : value.slice(start, end + '</COGMEM_RECALL_CONTEXT>'.length);
}

function evidenceBlock(finalText: string, eventText: string): string {
  const index = finalText.indexOf(eventText);
  if (index < 0) return '';
  const lineStart = finalText.lastIndexOf('\n', index) + 1;
  const lines = finalText.slice(lineStart).split('\n');
  const block = [lines[0] ?? ''];
  for (let position = 1; position < lines.length; position += 1) {
    const line = lines[position] ?? '';
    if (!/^[ \t]+\S/u.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

function dateVariants(localDate: string): string[] {
  const [year, month, day] = localDate.split('-').map(Number);
  if (!year || !month || !day) return [];
  return [
    localDate,
    `${year}年${month}月${day}日`,
    `${month}月${day}日`,
    `${year}/${month}/${day}`,
  ];
}

function eventInList(event: StoredEvent, items: Array<{ sourceAnchor?: { eventId?: string }; evidenceEventIds?: string[]; id?: string; text?: string }>): boolean {
  return items.some((item) => item.sourceAnchor?.eventId === event.eventId
    || item.evidenceEventIds?.includes(event.eventId) === true
    || item.id === event.eventId
    || (item.text ? includesExact(item.text, event.text) : false));
}

function evaluateFinalInput(
  query: QuerySpec,
  finalText: string,
  turnEvents: TurnEventMap,
  recallItems: Array<{ sourceAnchor?: { eventId?: string }; evidenceEventIds?: string[]; id?: string; text?: string }>,
  assemblyRecallIds: string[],
  localProviderCalls: number,
): EvaluationResult {
  const requiredEvents: EvaluationResult['requiredEvents'] = query.requiredEvents.map((required) => {
    const info = turnEvents[required.turnKey]?.[required.role];
    if (!info) {
      return {
        turnKey: required.turnKey,
        role: required.role,
        purpose: required.purpose,
        eventId: null,
        roleInLedger: null,
        inRecall: false,
        siblingInRecall: false,
        inAssembly: false,
        textPresentInFinalInput: false,
        lossLayer: 'write',
      };
    }
    const siblingRole: Role = required.role === 'user' ? 'assistant' : 'user';
    const sibling = turnEvents[required.turnKey]?.[siblingRole];
    const inRecall = eventInList(info, recallItems);
    const siblingInRecall = sibling ? eventInList(sibling, recallItems) : false;
    const inAssembly = assemblyRecallIds.includes(info.eventId) || includesExact(finalText, info.text);
    const textPresentInFinalInput = includesExact(finalText, info.text);
    let lossLayer: string | null = null;
    if (!inRecall) lossLayer = siblingInRecall ? 'same_turn_dedup' : 'candidate';
    else if (!inAssembly) lossLayer = 'budget';
    else if (!textPresentInFinalInput) lossLayer = 'first_input';
    return {
      turnKey: required.turnKey,
      role: required.role,
      purpose: required.purpose,
      eventId: info.eventId,
      roleInLedger: info.role,
      inRecall,
      siblingInRecall,
      inAssembly,
      textPresentInFinalInput,
      lossLayer,
    };
  });
  const requiredTextAllPresent = requiredEvents.every((entry) => entry.textPresentInFinalInput);
  const requiredBlocks = query.requiredEvents.map((required) => {
    const stored = turnEvents[required.turnKey]?.[required.role];
    return { stored, block: stored ? evidenceBlock(finalText, stored.text) : '' };
  });
  const datePresent = query.requireDate
    ? requiredBlocks.some(({ stored, block }) => Boolean(stored && block && dateVariants(stored.localDate).some((variant) => includesToken(block, variant))))
    : null;
  const senderBlocks = requiredBlocks.filter(({ stored }) => stored && stored.role === (query.expectedSender ?? 'user'));
  const senderLabelPresent = query.requireSender
    ? senderBlocks.some(({ stored, block }) => Boolean(stored && block && roleMarkerMatches(block, stored.role)))
    : null;
  const missedRecall = requiredEvents.some((entry) => entry.eventId !== null && !entry.textPresentInFinalInput);
  const wrongSenderTokens = query.mustNotMisattribute.filter((token) => includesToken(finalText, token));
  const roleMissing = query.requireSender === true && senderLabelPresent === false;
  const anyRequiredTextPresent = requiredEvents.some((entry) => entry.textPresentInFinalInput);
  const attributionMisjudgment = wrongSenderTokens.length > 0 || (roleMissing && anyRequiredTextPresent);
  const injectedTokens = query.mustExclude.filter((token) => includesToken(finalText, token));
  const evidenceComplete = requiredEvents.length === 0
    ? injectedTokens.length === 0 && wrongSenderTokens.length === 0
    : requiredTextAllPresent
      && (!query.requireDate || datePresent === true)
      && (!query.requireSender || senderLabelPresent === true);
  const lossLayers = new Set<string>();
  for (const entry of requiredEvents) if (entry.lossLayer) lossLayers.add(entry.lossLayer);
  if (query.requireDate && datePresent === false && anyRequiredTextPresent) lossLayers.add('first_input');
  if (roleMissing && anyRequiredTextPresent) lossLayers.add('first_input');
  if (wrongSenderTokens.length > 0) lossLayers.add('first_input');
  if (injectedTokens.length > 0) lossLayers.add('first_input');
  const primaryLossLayer = LAYER_ORDER.find((layer) => lossLayers.has(layer)) ?? null;
  return {
    requiredEvents,
    requiredTextAllPresent,
    datePresent,
    senderLabelPresent,
    evidenceComplete,
    missedRecall,
    attributionMisjudgment,
    roleMissing,
    wrongSenderTokens,
    unrelatedInjected: injectedTokens.length > 0,
    injectedTokens,
    lossLayers: LAYER_ORDER.filter((layer) => lossLayers.has(layer)),
    primaryLossLayer,
    answer: { realModelCalled: false, answerHit: null, localProviderCalls },
  };
}

async function runHookQuery(
  seedDir: string,
  scenario: ScenarioSpec,
  query: QuerySpec,
  seed: SeedResult,
  arm: ArmSpec,
  k: number,
): Promise<HookRun> {
  const runDir = mkdtempSync(join(runRoot, 'hook-'));
  copyDataDir(seedDir, runDir);
  const provider = new RecordingProvider();
  const shell = makeShell(runDir, `hook-${query.id}-k${k}-${arm.name}`, provider);
  const networkBefore = networkCalls;
  const totalStarted = performance.now();
  try {
    await shell.start();
    const sessionId = shell.sessionId;
    const recallStarted = performance.now();
    const recall = shell.backend.recall({
      agentId: AGENT_ID,
      projectId: PROJECT_ID,
      query: query.query,
      recordBackReferenceAnchor: true,
      excludeSessionId: sessionId,
      excludeSessionTailTurns: TAIL_TURNS,
      limit: k,
      candidateBudget: CANDIDATE_BUDGET,
      now: VIRTUAL_NOW,
      timeZone: TIME_ZONE,
      includeProfileLane: false,
    });
    const recallMs = performance.now() - recallStarted;
    const handlers = new Map<string, (value: unknown, context?: { runId?: string }) => unknown>();
    let assembly: { usedTokens: number; targetTokens: number; lanes: Array<{ lane: string; status: string; tokens: number; items: Array<{ id: string; text: string; anchorEvent?: string; sourceRefs?: string[] }> }>; decisionTrace: unknown[] } | null = null;
    const pluginStarted = performance.now();
    let pluginError: string | null = null;
    sessionContextPlugin({
      agentId: AGENT_ID,
      projectId: PROJECT_ID,
      sessionId,
      previousSessionId: () => undefined,
      targetTokens: () => MEMORY_BUDGET,
      memoryTokens: () => MEMORY_BUDGET,
      calibrationFactor: () => 1,
      clock: () => ({ now: VIRTUAL_NOW, timeZone: TIME_ZONE }),
      tailTurns: TAIL_TURNS,
      pinned: () => [],
      profile: () => [],
      variablePrompt: () => '',
      ledgerSeq: () => shell.backend.latestEventSeq(),
      sedimentEnabled: () => true,
      recallLimit: k,
      candidateBudget: () => CANDIDATE_BUDGET,
      onAssembly: (value) => { assembly = value; },
      onAssemblyFailure: (message) => { pluginError = message; },
      dataDir: join(runDir, 'data'),
    } as never).apply({
      getService: () => shell.backend,
      on: (name: string, handler: (value: unknown, context?: { runId?: string }) => unknown) => {
        handlers.set(name, handler);
      },
      logger: { error: () => {} },
    } as never, {});
    const messages = [{ role: 'user', content: query.query }];
    const prepared = handlers.get('prepareRequest')!({
      messages,
      systemPrompt: '',
      tools: [],
      model: 'local/recording',
    }, { runId: `hook-${query.id}` }) as { systemPrompt?: string };
    const transformed = handlers.get('transformContext')!(messages, { runId: `hook-${query.id}` }) as Array<{ role: string; content: string }>;
    const pluginMs = performance.now() - pluginStarted;
    if (pluginError) throw new Error(`plugin assembly failed: ${pluginError}`);
    const finalMessages = { systemPrompt: prepared?.systemPrompt ?? '', messages: transformed };
    const finalText = [
      prepared?.systemPrompt ?? '',
      ...transformed.map((message) => message.content),
    ].filter(Boolean).join('\n');
    const finalInputTextMasked = maskRandomIds(finalText);
    const recallContextMasked = maskRandomIds(recallContextBlock(finalText));
    const finalInputAnchorIds = [...new Set([...JSON.stringify(finalMessages).matchAll(/evt-[0-9a-f-]{36}/gu)].map((match) => match[0]))];
    const assemblyRecallLane = assembly?.lanes.find((lane) => lane.lane === 'recall');
    const assemblyRecallIds = [...new Set((assemblyRecallLane?.items ?? []).flatMap((item) => [
      item.anchorEvent,
      item.id,
      ...(item.sourceRefs ?? []),
    ]).filter((value): value is string => typeof value === 'string' && value.startsWith('evt-')))];
    const evaluation = evaluateFinalInput(query, finalText, seed.events, recall.items, assemblyRecallIds, provider.calls.length);
    const totalMs = performance.now() - totalStarted;
    return {
      kind: 'hook',
      scenarioId: scenario.id,
      family: scenario.family,
      queryId: query.id,
      type: query.type,
      query: query.query,
      split: query.split,
      arm: arm.name,
      k,
      recallMode: recall.recallMode,
      semanticIndex: recall.semanticIndex,
      queryPlanIntent: recall.queryPlan?.intent ?? null,
      candidateCounts: (recall.decisionTrace?.candidateCounts as Record<string, unknown> | undefined) ?? null,
      selectedCount: recall.decisionTrace?.selectedCount ?? recall.items.length,
      recallEventIds: recall.items.map((item) => item.sourceAnchor?.eventId ?? item.id).filter((value): value is string => Boolean(value)),
      recallItems: recall.items.map((item) => ({
        text: item.text,
        role: item.sourceAnchor?.role ?? null,
        eventId: item.sourceAnchor?.eventId ?? null,
        whyMatched: item.whyMatched ?? null,
        sourceType: item.sourceType ?? null,
      })),
      assembly: assembly ? {
        usedTokens: assembly.usedTokens,
        targetTokens: assembly.targetTokens,
        lanes: assembly.lanes.map((lane) => ({
          lane: lane.lane,
          status: lane.status,
          tokens: lane.tokens,
          itemIds: lane.items.map((item) => item.id),
          itemTexts: lane.items.map((item) => item.text),
        })),
        decisions: assembly.decisionTrace,
      } : null,
      assemblyRecallEventIds: assemblyRecallIds,
      finalInputTextMasked,
      recallContextMasked,
      finalInputSha256: sha256(finalInputTextMasked),
      finalInputAnchorIds,
      finalInputTokens: sessionTokens(finalText),
      recallMs,
      pluginMs,
      totalMs,
      providerCalls: provider.calls.length,
      networkCalls: networkCalls - networkBefore,
      evaluation,
    };
  } finally {
    await shell.stop();
    if (!keepScratch) rmSync(runDir, { recursive: true, force: true });
  }
}

async function runShellSubmit(
  seedDir: string,
  scenario: ScenarioSpec,
  query: QuerySpec,
  seed: SeedResult,
  arm: ArmSpec,
): Promise<ShellRun> {
  const runDir = mkdtempSync(join(runRoot, 'shell-'));
  copyDataDir(seedDir, runDir);
  const provider = new RecordingProvider();
  const shell = makeShell(runDir, `shell-${query.id}-${arm.name}`, provider);
  const networkBefore = networkCalls;
  const started = performance.now();
  try {
    await shell.start();
    const recallLimit = shell.contextLanes.recallLimit();
    const summary = await shell.submit(query.query);
    const latencyMs = performance.now() - started;
    const first = provider.calls[0];
    if (!first) throw new Error(`shell produced no model request for ${query.id}`);
    const finalText = [
      first.systemPrompt,
      ...first.messages.map((message) => message.content),
    ].filter(Boolean).join('\n');
    const finalInputTextMasked = maskRandomIds(finalText);
    const recallContextMasked = maskRandomIds(recallContextBlock(finalText));
    const finalInputAnchorIds = [...new Set([...JSON.stringify(first.messages).matchAll(/evt-[0-9a-f-]{36}/gu)].map((match) => match[0]))];
    const assembly = shell.lastLaneAssembly;
    const assemblyRecallLane = assembly?.lanes.find((lane) => lane.lane === 'recall');
    const assemblyRecallIds = [...new Set((assemblyRecallLane?.items ?? []).flatMap((item) => [
      item.anchorEvent,
      item.id,
      ...(item.sourceRefs ?? []),
    ]).filter((value): value is string => typeof value === 'string' && value.startsWith('evt-')))];
    const shellRecallItems = (assemblyRecallLane?.items ?? []).map((item) => ({
      sourceAnchor: item.anchorEvent ? { eventId: item.anchorEvent } : undefined,
      evidenceEventIds: item.sourceRefs,
      id: item.id,
      text: item.text,
    }));
    const evaluation = evaluateFinalInput(query, finalText, seed.events, shellRecallItems, assemblyRecallIds, provider.calls.length);
    const firstAccount = accountRequest({ messages: first.messages, systemPrompt: first.systemPrompt, tools: first.tools });
    return {
      kind: 'shell',
      scenarioId: scenario.id,
      family: scenario.family,
      queryId: query.id,
      type: query.type,
      query: query.query,
      split: query.split,
      arm: arm.name,
      k: recallLimit,
      recallLimit,
      providerCalls: provider.calls.length,
      networkCalls: networkCalls - networkBefore,
      firstRequestTokens: firstAccount.totalTokens,
      toolsCount: first.tools.length,
      recallContextMasked,
      finalInputSha256: sha256(finalInputTextMasked),
      finalInputAnchorIds,
      assembly: assembly ? {
        usedTokens: assembly.usedTokens,
        targetTokens: assembly.targetTokens,
        lanes: assembly.lanes.map((lane) => ({
          lane: lane.lane,
          status: lane.status,
          tokens: lane.tokens,
          itemIds: lane.items.map((item) => item.id),
        })),
      } : null,
      shellSummary: {
        stopReason: summary?.stopReason ?? null,
        turns: summary?.turns ?? null,
        error: summary?.error ?? null,
      },
      latencyMs,
      evaluation,
    };
  } finally {
    await shell.stop();
    if (!keepScratch) rmSync(runDir, { recursive: true, force: true });
  }
}

function summarizeByType(runs: Array<{ type: string; evaluation: EvaluationResult; finalInputTokens?: number; firstRequestTokens?: number; latencyMs?: number; totalMs?: number }>): TypeSummaryRow[] {
  const map = new Map<string, typeof runs>();
  for (const run of runs) {
    const list = map.get(run.type) ?? [];
    list.push(run);
    map.set(run.type, list);
  }
  return [...map.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([type, list]) => {
    const tokens = list.map((run) => run.finalInputTokens ?? run.firstRequestTokens ?? 0);
    const latency = list.map((run) => run.latencyMs ?? run.totalMs ?? 0);
    const count = list.length;
    const countTrue = (predicate: (run: (typeof list)[number]) => boolean) => list.filter(predicate).length;
    return {
      type,
      n: count,
      evidenceComplete: countTrue((run) => run.evaluation.evidenceComplete),
      evidenceCompleteRate: count === 0 ? 0 : countTrue((run) => run.evaluation.evidenceComplete) / count,
      attributionMisjudgment: countTrue((run) => run.evaluation.attributionMisjudgment),
      attributionMisjudgmentRate: count === 0 ? 0 : countTrue((run) => run.evaluation.attributionMisjudgment) / count,
      unrelatedInjected: countTrue((run) => run.evaluation.unrelatedInjected),
      unrelatedInjectionRate: count === 0 ? 0 : countTrue((run) => run.evaluation.unrelatedInjected) / count,
      missedRecall: countTrue((run) => run.evaluation.missedRecall),
      missedRecallRate: count === 0 ? 0 : countTrue((run) => run.evaluation.missedRecall) / count,
      answerHit: 'not_run_no_real_model',
      tokensAvg: tokens.reduce((sum, value) => sum + value, 0) / count,
      tokensP95: percentile(tokens, 0.95),
      latencyP50Ms: percentile(latency, 0.5),
      latencyP95Ms: percentile(latency, 0.95),
    };
  });
}

function summarizeByArmK(runs: Array<HookRun | ShellRun>): ArmKSummaryRow[] {
  const map = new Map<string, Array<HookRun | ShellRun>>();
  for (const run of runs) {
    const key = `${run.kind}:${run.arm}:k=${run.k}`;
    const list = map.get(key) ?? [];
    list.push(run);
    map.set(key, list);
  }
  return [...map.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([key, list]) => {
    const [kind, arm, k] = key.split(':');
    const n = list.length;
    const rate = (predicate: (run: HookRun | ShellRun) => boolean) => n === 0 ? 0 : list.filter(predicate).length / n;
    const tokens = list.map((run) => run.kind === 'hook' ? run.finalInputTokens : run.firstRequestTokens);
    const latency = list.map((run) => run.kind === 'hook' ? run.totalMs : run.latencyMs);
    return {
      kind,
      arm,
      k,
      n,
      evidenceCompleteRate: rate((run) => run.evaluation.evidenceComplete),
      attributionMisjudgmentRate: rate((run) => run.evaluation.attributionMisjudgment),
      unrelatedInjectionRate: rate((run) => run.evaluation.unrelatedInjected),
      missedRecallRate: rate((run) => run.evaluation.missedRecall),
      tokensAvg: tokens.reduce((sum, value) => sum + value, 0) / n,
      tokensP95: percentile(tokens, 0.95),
      latencyP50Ms: percentile(latency, 0.5),
      latencyP95Ms: percentile(latency, 0.95),
    };
  });
}

function buildFailureList(runs: HookRun[]): FailureRow[] {
  return runs
    .filter((run) => run.evaluation.primaryLossLayer !== null)
    .map((run) => ({
      layer: run.evaluation.primaryLossLayer!,
      scenarioId: run.scenarioId,
      queryId: run.queryId,
      type: run.type,
      arm: run.arm,
      k: run.k,
      missing: run.evaluation.requiredEvents.filter((entry) => entry.lossLayer !== null).map((entry) => `${entry.turnKey}:${entry.role}`),
      injected: run.evaluation.injectedTokens,
      wrongSenderTokens: run.evaluation.wrongSenderTokens,
      datePresent: run.evaluation.datePresent,
      senderLabelPresent: run.evaluation.senderLabelPresent,
      evidenceComplete: run.evaluation.evidenceComplete,
    }))
    .sort((left, right) => LAYER_ORDER.indexOf(left.layer as (typeof LAYER_ORDER)[number]) - LAYER_ORDER.indexOf(right.layer as (typeof LAYER_ORDER)[number]) || left.queryId.localeCompare(right.queryId) || left.arm.localeCompare(right.arm) || left.k - right.k);
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function renderMarkdown(result: MarkdownResult): string {
  const lines: string[] = [];
  const meta = result.meta;
  lines.push('# Natural recall baseline (#638)', '');
  lines.push(`- baseline main: \`${meta.baselineSha}\``);
  lines.push(`- head: \`${meta.head}\``);
  lines.push(`- execution-time main SHA: \`${String(meta.mainShaAtExecution ?? 'not recorded')}\``);
  lines.push(`- virtual clock: ${VIRTUAL_NOW_ISO} (${TIME_ZONE})`);
  lines.push(`- seed: ${SEED}; criteria: ${CRITERIA_VERSION}; corpus sha256: \`${meta.corpusHash}\``);
  lines.push(`- bun: ${meta.bun}; platform: ${meta.platform}`);
  lines.push(`- embedding: disabled; real model called: no; network calls: ${meta.networkCalls}; model: ${meta.model}`);
  lines.push(`- arms: selective_compile / immediate_compile / selective_compile + rebuilt Atlas; k=3/8 in hook; memory budget ${MEMORY_BUDGET}; candidate budget ${CANDIDATE_BUDGET}; private binding; empty profile; new session`);
  lines.push('');
  const counter = result.counterfactuals;
  lines.push('## Ticket counterexamples', '');
  lines.push('| probe | arm | k | distinguishable | name present | observed evidence |');
  lines.push('| --- | --- | ---: | --- | --- | --- |');
  for (const row of counter.nameSwap) {
    lines.push(`| name-swap ${row.variantId} | ${row.arm} | ${row.k} | ${row.namePresent ? 'name' : 'no-name'} | ${row.namePresent} | user=${row.userOriginalPresent} assistant=${row.assistantExplanationPresent} complete=${row.evaluation.evidenceComplete} |`);
  }
  const nameSummary = counter.nameSwapSummary;
  for (const row of nameSummary) {
    lines.push(`| name-swap comparison | ${row.arm} | ${row.k} | ${row.distinguishable} | ${row.birchNamePresent}/${row.elmNamePresent} | expectedDistinguishable=${row.expectedDistinguishable} layer=${row.primaryLossLayer ?? 'none'} |`);
  }
  const sender = counter.senderSwap as CounterfactualSenderResult[];
  lines.push('');
  lines.push('| sender-swap history | shared role | query asked | role label | shared text present | attribution ok | final sha |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const row of sender) {
    lines.push(`| ${row.historyId} | ${row.sharedRole} | ${row.askedSender} | ${row.roleLabelPresent} | ${row.sharedTextPresent} | ${row.attributionOk} | ${row.finalInputSha256.slice(0, 12)} |`);
  }
  const senderSummary = counter.senderSwapSummary;
  lines.push('');
  lines.push(`- sender-swap memory-block change by history: ${JSON.stringify(senderSummary.directionSensitiveByHistory)}; history distinguishable by query: ${JSON.stringify(senderSummary.historyDistinguishableByQuery)}; role labels present: ${senderSummary.roleLabelPresentAny}`);
  const ticket = result.ticketCounterexamples;
  lines.push('');
  lines.push('| ticket counterexample | observed |');
  lines.push('| --- | --- |');
  lines.push(`| BirchDock/ElmHarbor name swap after masking IDs (selective k=3) | distinguishable=${ticket.nameSwap.selectiveK3?.distinguishable}; names=${ticket.nameSwap.selectiveK3?.birchNamePresent}/${ticket.nameSwap.selectiveK3?.elmNamePresent}; primaryLoss=${ticket.nameSwap.selectiveK3?.primaryLossLayer ?? 'none'} |`);
  lines.push(`| sender direction: public Q user vs assistant memory block | unchanged=${ticket.senderDirection.publicMemoryBlockUnchanged}; userLoss=${ticket.senderDirection.publicQueries.userQuestion?.primaryLossLayer ?? 'none'}; assistantLoss=${ticket.senderDirection.publicQueries.assistantQuestion?.primaryLossLayer ?? 'none'} |`);
  lines.push(`| full-episode evidence gaps | publicUser missing=${JSON.stringify(ticket.fullEpisodeGaps.publicUserQuestion?.primaryLossLayer)}; publicAssistant=${JSON.stringify(ticket.fullEpisodeGaps.publicAssistantQuestion?.primaryLossLayer)}; file=${JSON.stringify(ticket.fullEpisodeGaps.fileHandoff?.primaryLossLayer)}; projectResume=${JSON.stringify(ticket.fullEpisodeGaps.projectResume?.primaryLossLayer)} |`);
  lines.push(`| same-day adjacent unrelated link | injected=${ticket.sameDayAdjacentUnrelated?.unrelatedInjected}; tokens=${JSON.stringify(ticket.sameDayAdjacentUnrelated?.injectedTokens)}; primaryLoss=${ticket.sameDayAdjacentUnrelated?.primaryLossLayer ?? 'none'} |`);
  lines.push(`| actual 217 days | missedRecall=${ticket.actual217Days?.missedRecall}; datePresent=${ticket.actual217Days?.datePresent}; senderLabelPresent=${ticket.actual217Days?.senderLabelPresent}; primaryLoss=${ticket.actual217Days?.primaryLossLayer ?? 'none'} |`);
  lines.push(`| implicit-clue-only | public=${ticket.implicitClueOnly.publicTable?.missedRecall}/${ticket.implicitClueOnly.publicTable?.primaryLossLayer}; file=${ticket.implicitClueOnly.fileHandoff?.missedRecall}/${ticket.implicitClueOnly.fileHandoff?.primaryLossLayer}; crossLanguage=${JSON.stringify((ticket.implicitClueOnly.crossLanguage ?? []).map((row) => row?.missedRecall))} |`);
  const mainHook = result.hook;
  lines.push('', '## Question-type metrics (hook, selective, k=3)', '');
  lines.push('| type | n | evidence complete | attribution misjudgment | unrelated injection | missed recall | tokens avg/p95 | latency p50/p95 ms |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |');
  for (const row of mainHook.summaryByType) {
    lines.push(`| ${row.type} | ${row.n} | ${pct(row.evidenceCompleteRate)} | ${pct(row.attributionMisjudgmentRate)} | ${pct(row.unrelatedInjectionRate)} | ${pct(row.missedRecallRate)} | ${row.tokensAvg.toFixed(1)} / ${row.tokensP95.toFixed(1)} | ${row.latencyP50Ms.toFixed(1)} / ${row.latencyP95Ms.toFixed(1)} |`);
  }
  lines.push('', '## Arm comparison (hook)', '');
  lines.push('| arm | k | n | evidence complete | attribution misjudgment | unrelated injection | missed recall | tokens avg | latency p50 ms |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const row of mainHook.summaryByArmK) {
    lines.push(`| ${row.arm} | ${row.k} | ${row.n} | ${pct(row.evidenceCompleteRate)} | ${pct(row.attributionMisjudgmentRate)} | ${pct(row.unrelatedInjectionRate)} | ${pct(row.missedRecallRate)} | ${row.tokensAvg.toFixed(1)} | ${row.latencyP50Ms.toFixed(1)} |`);
  }
  const shell = result.shell;
  lines.push('', '## Real shell path (CompanionShell.submit, local recording provider)', '');
  lines.push('| arm | query | provider calls | first request tokens | tools | assembly used/target | evidence complete | missed recall | unrelated | latency ms |');
  lines.push('| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | ---: |');
  for (const row of shell.runs as ShellRun[]) {
    lines.push(`| ${row.arm} | ${row.queryId} | ${row.providerCalls} | ${row.firstRequestTokens} | ${row.toolsCount} | ${row.assembly?.usedTokens ?? 'n/a'}/${row.assembly?.targetTokens ?? 'n/a'} | ${row.evaluation.evidenceComplete} | ${row.evaluation.missedRecall} | ${row.evaluation.unrelatedInjected} | ${row.latencyMs.toFixed(1)} |`);
  }
  lines.push('', '### Shell question-type metrics (selective, default recallLimit)', '');
  lines.push('| type | n | evidence complete | attribution misjudgment | unrelated injection | missed recall | tokens avg/p95 | latency p50/p95 ms |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |');
  for (const row of shell.summaryByType) {
    lines.push(`| ${row.type} | ${row.n} | ${pct(row.evidenceCompleteRate)} | ${pct(row.attributionMisjudgmentRate)} | ${pct(row.unrelatedInjectionRate)} | ${pct(row.missedRecallRate)} | ${row.tokensAvg.toFixed(1)} / ${row.tokensP95.toFixed(1)} | ${row.latencyP50Ms.toFixed(1)} / ${row.latencyP95Ms.toFixed(1)} |`);
  }
  lines.push('', '## Failures ordered by loss layer (hook, selective, k=3)', '');
  const failures = mainHook.failures;
  for (const layer of LAYER_ORDER) {
    const rows = failures.filter((row) => row.layer === layer);
    if (rows.length === 0) continue;
    lines.push(`### ${layer} (${rows.length})`, '');
    for (const row of rows) {
      const pieces = [
        `- ${row.queryId} (${row.type})`,
        row.missing.length ? `missing=${row.missing.join(',')}` : '',
        row.injected.length ? `injected=${row.injected.join(',')}` : '',
        row.wrongSenderTokens.length ? `wrongSender=${row.wrongSenderTokens.join(',')}` : '',
        row.datePresent !== null ? `datePresent=${row.datePresent}` : '',
        row.senderLabelPresent !== null ? `senderLabelPresent=${row.senderLabelPresent}` : '',
      ].filter(Boolean);
      lines.push(pieces.join('; '));
    }
    lines.push('');
  }
  lines.push('## Per-case evidence IDs (hook selective k=3)', '');
  lines.push('| query | primary loss | written events | recall event IDs | assembly recall IDs | final input anchor IDs | evidence sha256 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const run of mainHook.primaryRuns) {
    const written = run.evaluation.requiredEvents.map((entry) => `${entry.turnKey}:${entry.role}=${entry.eventId ?? 'missing'}`);
    lines.push(`| ${run.queryId} | ${run.evaluation.primaryLossLayer ?? 'none'} | ${written.join('<br>')} | ${run.recallEventIds.join(', ')} | ${run.assemblyRecallEventIds.join(', ')} | ${run.finalInputAnchorIds.join(', ')} | ${run.finalInputSha256.slice(0, 16)} |`);
  }
  lines.push('', '## Held-out', '');
  const held = result.heldOut;
  lines.push(`- split: held-out families ${JSON.stringify(held.families)}`);
  lines.push(`- corpus sha256: \`${held.hash}\``);
  lines.push(`- evaluated in this run: ${held.evaluated}; ${held.note}`);
  lines.push('', '## Notes', '');
  lines.push('- No real answer model was called; answer-hit credit is null/not_run for every case.');
  lines.push('- Hook experiments use sessionContextPlugin prepareRequest/transformContext with exact memory budget 6000, candidate budget 256, k=3/8 and empty pinned/profile; shell results are reported separately with actual shell assembly target (tools and tool-result reserve reduce lane target).');
  lines.push('- Name-swap/sender-swap histories were isolated in separate SQLite databases; no real personal ledgers were read.');
  lines.push('');
  return lines.join('\n');
}

async function main(): Promise<void> {
  const corpus = buildCorpus(SEED);
  validateCorpus(corpus);
  if (hashCorpus(buildCorpus(SEED)) !== hashCorpus(corpus)) throw new Error('corpus generation is not deterministic');
  const devScenarios = corpus.scenarios.filter((scenario) => scenario.split === 'dev');
  const heldOutScenarios = corpus.scenarios.filter((scenario) => scenario.split === 'held-out');
  const activeScenarios = includeHeldOut ? corpus.scenarios : devScenarios;
  const filtered = only ? activeScenarios.map((scenario) => ({ ...scenario, queries: scenario.queries.filter((query) => query.id.includes(only) || scenario.id.includes(only)) })).filter((scenario) => scenario.queries.length > 0) : activeScenarios;
  if (filtered.length === 0) throw new Error(`no cases match ${only ?? 'selection'}`);
  const devHash = hashCorpus(devScenarios);
  const heldOutHash = hashCorpus(heldOutScenarios);
  const seeds = new Map<string, SeedResult>();
  for (const arm of ARMS) {
    for (const scenario of activeScenarios) {
      if (only && !filtered.some((entry) => entry.id === scenario.id)) continue;
      const seedDir = join(runRoot, 'seeds', arm.name, scenario.id);
      mkdirSync(seedDir, { recursive: true });
      seeds.set(`${arm.name}:${scenario.id}`, await seedTurns(seedDir, scenario.turns, arm));
    }
  }
  const hookRuns: HookRun[] = [];
  const shellRuns: ShellRun[] = [];
  const counterNameResults: CounterfactualNameResult[] = [];
  for (const arm of ARMS) {
    for (const scenario of filtered) {
      const seedDir = join(runRoot, 'seeds', arm.name, scenario.id);
      const seed = seeds.get(`${arm.name}:${scenario.id}`)!;
      for (const query of scenario.queries) {
        for (const k of K_VALUES) {
          hookRuns.push(await runHookQuery(seedDir, scenario, query, seed, arm, k));
        }
        shellRuns.push(await runShellSubmit(seedDir, scenario, query, seed, arm));
      }
    }
  }
  if (!only) {
    for (const arm of ARMS) {
      for (const variant of corpus.nameSwap.variants) {
        const seedDir = join(runRoot, 'seeds', `cf-name-${arm.name}-${variant.id}`);
        mkdirSync(seedDir, { recursive: true });
        const turns: TurnSpec[] = variant.turns;
        const seed = await seedTurns(seedDir, turns, arm);
        const scenario: ScenarioSpec = { id: `cf-name-${variant.id}`, split: 'dev', family: corpus.nameSwap.family, turns, queries: [] };
        const query: QuerySpec = {
          id: `cf-name-${variant.id}`,
          split: 'dev',
          family: corpus.nameSwap.family,
          type: 'implicit-clue',
          query: corpus.nameSwap.query,
          requiredEvents: [
            { turnKey: 'turn', role: 'user', purpose: '用户原话对象名' },
            { turnKey: 'turn', role: 'assistant', purpose: '用途说明' },
          ],
          requireDate: true,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [],
          mustNotMisattribute: [],
          expectedBehavior: corpus.nameSwap.expectedBehavior,
          minimalEvidence: 'user[turn] + assistant[turn] + date + sender=user',
        };
        const userEvent = seed.events.turn?.user;
        const assistantEvent = seed.events.turn?.assistant;
        for (const k of K_VALUES) {
          const run = await runHookQuery(seedDir, scenario, query, seed, arm, k);
          counterNameResults.push({
            variantId: variant.id,
            name: variant.name,
            arm: arm.name,
            k,
            finalInputTextMasked: run.finalInputTextMasked,
            recallContextMasked: run.recallContextMasked,
            finalInputSha256: run.finalInputSha256,
            namePresent: includesToken(run.finalInputTextMasked, variant.name),
            userOriginalPresent: Boolean(userEvent && includesExact(run.finalInputTextMasked, userEvent.text)),
            assistantExplanationPresent: Boolean(assistantEvent && includesExact(run.finalInputTextMasked, assistantEvent.text)),
            evaluation: run.evaluation,
          });
        }
      }
    }
  }
  const nameSwapSummary = ARMS.flatMap((arm) => K_VALUES.map((k) => {
    const birch = counterNameResults.find((row) => row.variantId === 'birch' && row.arm === arm.name && row.k === k);
    const elm = counterNameResults.find((row) => row.variantId === 'elm' && row.arm === arm.name && row.k === k);
    return {
      arm: arm.name,
      k,
      distinguishable: Boolean(birch && elm && birch.recallContextMasked !== elm.recallContextMasked),
      birchNamePresent: Boolean(birch?.namePresent),
      elmNamePresent: Boolean(elm?.namePresent),
      expectedDistinguishable: corpus.nameSwap.expectedDistinguishable,
      primaryLossLayer: birch?.evaluation.primaryLossLayer ?? null,
    };
  }));
  const counterSenderResults: CounterfactualSenderResult[] = [];
  if (!only) {
    for (const history of corpus.senderSwap.histories) {
      const arm = ARMS[0]!;
      const seedDir = join(runRoot, 'seeds', `cf-sender-${history.id}`);
      mkdirSync(seedDir, { recursive: true });
      const seed = await seedTurns(seedDir, history.turns, arm);
      const sharedEvent = seed.events.turn?.[history.sharedRole];
      const scenario: ScenarioSpec = { id: `cf-sender-${history.id}`, split: 'dev', family: history.family, turns: history.turns, queries: [] };
      for (const query of corpus.senderSwap.queries) {
        const spec: QuerySpec = {
          id: `${history.id}-${query.id}`,
          split: 'dev',
          family: history.family,
          type: 'sender-direction',
          query: query.query,
          requiredEvents: sharedEvent ? [{ turnKey: 'turn', role: history.sharedRole, purpose: '分享原话' }] : [],
          requireDate: true,
          requireSender: true,
          expectedSender: history.sharedRole,
          mustExclude: [],
          mustNotMisattribute: ['BirchDock'],
          expectedBehavior: corpus.senderSwap.expectedBehavior,
          minimalEvidence: `turn:${history.sharedRole} + date + sender=${history.sharedRole}`,
        };
        const run = await runHookQuery(seedDir, scenario, spec, seed, arm, 3);
        const sharedBlock = sharedEvent ? evidenceBlock(run.finalInputTextMasked, sharedEvent.text) : '';
        const roleLabelPresent = Boolean(sharedBlock && roleMarkerMatches(sharedBlock, history.sharedRole));
        const sharedTextPresent = Boolean(sharedEvent && includesExact(run.finalInputTextMasked, sharedEvent.text));
        const attributionOk = query.askedSender === history.sharedRole
          ? sharedTextPresent && roleLabelPresent
          : !sharedTextPresent || roleLabelPresent;
        counterSenderResults.push({
          historyId: history.id,
          sharedRole: history.sharedRole,
          queryId: query.id,
          askedSender: query.askedSender,
          finalInputTextMasked: run.finalInputTextMasked,
          recallContextMasked: run.recallContextMasked,
          finalInputSha256: run.finalInputSha256,
          roleLabelPresent,
          sharedTextPresent,
          attributionOk,
          evaluation: run.evaluation,
        });
      }
    }
  }
  const senderSwapSummary = {
    directionSensitiveByHistory: Object.fromEntries(corpus.senderSwap.histories.map((history) => {
      const askUser = counterSenderResults.find((row) => row.historyId === history.id && row.queryId === 'ask-user');
      const askAssistant = counterSenderResults.find((row) => row.historyId === history.id && row.queryId === 'ask-assistant');
      return [history.id, Boolean(askUser && askAssistant && askUser.recallContextMasked !== askAssistant.recallContextMasked)];
    })),
    historyDistinguishableByQuery: Object.fromEntries(corpus.senderSwap.queries.map((query) => {
      const userShared = counterSenderResults.find((row) => row.historyId === 'user-shared' && row.queryId === query.id);
      const assistantShared = counterSenderResults.find((row) => row.historyId === 'assistant-shared' && row.queryId === query.id);
      return [query.id, Boolean(userShared && assistantShared && userShared.recallContextMasked !== assistantShared.recallContextMasked)];
    })),
    roleLabelPresentAny: counterSenderResults.some((row) => row.roleLabelPresent),
  };
  const primaryHookRuns = hookRuns.filter((run) => run.arm === 'selective' && run.k === 3);
  const devHookRuns = hookRuns.filter((run) => run.split === 'dev');
  const selectiveHookK3 = devHookRuns.filter((run) => run.arm === 'selective' && run.k === 3);
  const selectiveHookK8 = devHookRuns.filter((run) => run.arm === 'selective' && run.k === 8);
  const devShellSelective = shellRuns.filter((run) => run.split === 'dev' && run.arm === 'selective');
  const summarizeRun = (run: HookRun | undefined): TicketRunSummary | null => run ? {
    queryId: run.queryId,
    type: run.type,
    evidenceComplete: run.evaluation.evidenceComplete,
    missedRecall: run.evaluation.missedRecall,
    attributionMisjudgment: run.evaluation.attributionMisjudgment,
    unrelatedInjected: run.evaluation.unrelatedInjected,
    injectedTokens: run.evaluation.injectedTokens,
    wrongSenderTokens: run.evaluation.wrongSenderTokens,
    datePresent: run.evaluation.datePresent,
    senderLabelPresent: run.evaluation.senderLabelPresent,
    primaryLossLayer: run.evaluation.primaryLossLayer,
    lossLayers: run.evaluation.lossLayers,
    recallTexts: run.recallItems.map((item) => item.text),
    finalInputTokens: run.finalInputTokens,
    totalMs: run.totalMs,
  } : null;
  const publicUserRun = selectiveHookK3.find((run) => run.queryId === 'q-half-year-user');
  const publicAssistantRun = selectiveHookK3.find((run) => run.queryId === 'q-half-year-assistant');
  const ticket: TicketSummary = {
    nameSwap: {
      expectedDistinguishable: corpus.nameSwap.expectedDistinguishable,
      selectiveK3: nameSwapSummary.find((row) => row.arm === 'selective' && row.k === 3) ?? null,
    },
    senderDirection: {
      publicMemoryBlockUnchanged: Boolean(publicUserRun && publicAssistantRun && publicUserRun.recallContextMasked === publicAssistantRun.recallContextMasked),
      publicMemoryBlockSha256: {
        userQuestion: publicUserRun ? sha256(publicUserRun.recallContextMasked) : null,
        assistantQuestion: publicAssistantRun ? sha256(publicAssistantRun.recallContextMasked) : null,
      },
      publicQueries: {
        userQuestion: summarizeRun(publicUserRun),
        assistantQuestion: summarizeRun(publicAssistantRun),
      },
    },
    senderSwap: senderSwapSummary,
    fullEpisodeGaps: {
      publicUserQuestion: summarizeRun(publicUserRun),
      publicAssistantQuestion: summarizeRun(publicAssistantRun),
      fileHandoff: summarizeRun(selectiveHookK3.find((run) => run.queryId === 'q-file-explicit')),
      projectResume: summarizeRun(selectiveHookK3.find((run) => run.queryId === 'q-project-resume')),
    },
    sameDayAdjacentUnrelated: summarizeRun(selectiveHookK3.find((run) => run.queryId === 'q-same-day')),
    actual217Days: summarizeRun(selectiveHookK3.find((run) => run.queryId === 'q-217')),
    implicitClueOnly: {
      publicTable: summarizeRun(selectiveHookK3.find((run) => run.queryId === 'q-implicit-clue')),
      fileHandoff: summarizeRun(selectiveHookK3.find((run) => run.queryId === 'q-file-implicit')),
      crossLanguage: selectiveHookK3.filter((run) => run.type === 'cross-language').map((run) => summarizeRun(run)),
    },
  };
  const meta = {
    generatedAt: new Date().toISOString(),
    issue: '#638',
    baselineSha: BASELINE_SHA,
    head: gitHead(),
    mainShaAtExecution: process.env.MAIN_SHA_AT_EXECUTION ?? null,
    bun: process.versions.bun ?? 'unknown',
    platform: `${process.platform}/${process.arch}`,
    seed: SEED,
    criteriaVersion: CRITERIA_VERSION,
    corpusHash: hashCorpus(corpus),
    devHash,
    heldOutHash,
    timeZone: TIME_ZONE,
    virtualNow: VIRTUAL_NOW_ISO,
    embedding: 'disabled',
    model: 'none (ModelRegistry rule_only; CompanionShell local request-recording provider)',
    realModelCalled: false,
    networkCalls,
    memoryBudget: MEMORY_BUDGET,
    candidateBudget: CANDIDATE_BUDGET,
    kValues: K_VALUES,
  };
  const result = {
    meta,
    corpus: {
      seed: SEED,
      scenarios: corpus.scenarios.map((scenario) => ({ id: scenario.id, split: scenario.split, family: scenario.family, turns: scenario.turns.length, queries: scenario.queries.map((query) => query.id) })),
      criteria: corpus.scenarios.flatMap((scenario) => scenario.queries.map((query) => ({
        id: query.id,
        split: query.split,
        family: query.family,
        type: query.type,
        query: query.query,
        minimalEvidence: query.minimalEvidence,
        requiredEvents: query.requiredEvents,
        requireDate: query.requireDate,
        requireSender: query.requireSender,
        expectedSender: query.expectedSender ?? null,
        mustExclude: query.mustExclude,
        mustNotMisattribute: query.mustNotMisattribute,
        expectedBehavior: query.expectedBehavior,
      }))),
      devFamilies: [...new Set(devScenarios.map((scenario) => scenario.family))],
      heldOutFamilies: [...new Set(heldOutScenarios.map((scenario) => scenario.family))],
      devQueryCount: devScenarios.reduce((sum, scenario) => sum + scenario.queries.length, 0),
      heldOutQueryCount: heldOutScenarios.reduce((sum, scenario) => sum + scenario.queries.length, 0),
    },
    seeds: [...seeds.entries()].map(([key, value]) => ({
      key,
      writes: value.writes,
      atlasResult: value.atlasResult,
      atlasDocuments: value.atlasDocuments,
      seedMs: value.seedMs,
    })),
    hook: {
      runs: hookRuns,
      summaryByType: summarizeByType(selectiveHookK3),
      summaryByTypeK8: summarizeByType(selectiveHookK8),
      summaryByArmK: summarizeByArmK(devHookRuns),
      failures: buildFailureList(selectiveHookK3),
      primaryRuns: primaryHookRuns,
    },
    shell: {
      runs: shellRuns,
      summaryByType: summarizeByType(devShellSelective),
      summaryByArmK: summarizeByArmK(shellRuns.filter((run) => run.split === 'dev')),
      failures: buildFailureList(devShellSelective as unknown as HookRun[]),
    },
    counterfactuals: {
      nameSwap: counterNameResults,
      nameSwapSummary,
      senderSwap: counterSenderResults,
      senderSwapSummary,
    },
    ticketCounterexamples: ticket,
    heldOut: {
      families: [...new Set(heldOutScenarios.map((scenario) => scenario.family))],
      hash: heldOutHash,
      evaluated: includeHeldOut,
      note: includeHeldOut ? 'evaluated in this run' : 'sealed; held-out results are for independent review after candidate freeze, rerun with --held-out',
    },
    resourceUse: {
      hookLatencyP50Ms: percentile(devHookRuns.map((run) => run.totalMs), 0.5),
      hookLatencyP95Ms: percentile(devHookRuns.map((run) => run.totalMs), 0.95),
      hookInputTokensAvg: devHookRuns.reduce((sum, run) => sum + run.finalInputTokens, 0) / Math.max(1, devHookRuns.length),
      shellLatencyP50Ms: percentile(shellRuns.map((run) => run.latencyMs), 0.5),
      shellLatencyP95Ms: percentile(shellRuns.map((run) => run.latencyMs), 0.95),
      shellInputTokensAvg: shellRuns.reduce((sum, run) => sum + run.firstRequestTokens, 0) / Math.max(1, shellRuns.length),
      networkCalls,
      realModelCalls: 0,
    },
    primary: {
      hookSelectiveK3: { n: selectiveHookK3.length, summaryByType: summarizeByType(selectiveHookK3) },
      shellSelective: { n: devShellSelective.length, summaryByType: summarizeByType(devShellSelective) },
    },
  };
  writeFileSync(join(outDir, 'results.json'), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(outDir, 'results.md'), renderMarkdown(result));
  const completeCount = selectiveHookK3.filter((run) => run.evaluation.evidenceComplete).length;
  const missCount = selectiveHookK3.filter((run) => run.evaluation.missedRecall).length;
  const unrelatedCount = selectiveHookK3.filter((run) => run.evaluation.unrelatedInjected).length;
  process.stdout.write(`natural-recall-baseline: ${devScenarios.length} dev scenarios, ${selectiveHookK3.length} primary hook runs; evidenceComplete=${completeCount}/${selectiveHookK3.length}, missedRecall=${missCount}/${selectiveHookK3.length}, unrelatedInjected=${unrelatedCount}/${selectiveHookK3.length}; layer failures=${buildFailureList(selectiveHookK3).length}; heldOut=${includeHeldOut ? 'evaluated' : 'sealed'}; networkCalls=${networkCalls}; realModelCalled=false\n`);
  if (!keepScratch) rmSync(runRoot, { recursive: true, force: true });
}

try {
  await main();
} finally {
  globalThis.fetch = originalFetch;
}
