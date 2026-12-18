import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMemoryKernel, KernelAgentMemoryBackend, sessionTokens } from '../../src/public.ts';
import type { AgentRecallQuery, AgentRecallResult } from '../../src/agent/AgentMemoryTypes.ts';
import type { SessionContextItem } from '../../src/session/index.ts';
import { XenovaEmbeddingProvider } from '../../shell/src/embedding/xenova.ts';
import { planContextBudget, resolveModelCapability } from '../../shell/src/model/capability.ts';
import { containsUnnegatedForbidden } from './forbidden.ts';
import {
  AGENT_ID,
  buildTurns,
  DAY_MS,
  EVAL_DAYS,
  EVAL_START,
  GOLD_EXCLUSIONS,
  PROJECT_ID,
  QUERIES,
  SEED_TURNS,
  type EvalQuery,
  type SeedTurn,
} from '../extraction-recall/corpus.ts';

const argv = process.argv.slice(2);
function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = argv.find((value) => value.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = argv.indexOf(`--${name}`);
  return index < 0 ? undefined : argv[index + 1];
}

const keepScratch = argv.includes('--keep');
const noEmbedding = argv.includes('--no-embedding');
const queryLimitRaw = arg('queries');
const queryLimit = queryLimitRaw ? Math.max(0, Number.parseInt(queryLimitRaw, 10)) : 0;
const outFile = resolve(arg('out') ?? join(import.meta.dir, 'results.json'));
const mdFile = outFile.replace(/\.json$/u, '.md');
const baseUrl = (process.env.MG_BASE_URL ?? 'http://127.0.0.1:3425/v1').replace(/\/+$/u, '');
const modelName = process.env.MG_MODEL ?? 'auto/deepseek-v4.1-flash';
const apiKey = process.env.MG_API_KEY ?? 'magpie';
const FINAL_TIME = EVAL_START + (EVAL_DAYS - 1) * DAY_MS + 23 * 60 * 60_000;
const LOCAL_DATE_NOW = '2028-04-03';
const FINAL_LIMIT = 8;
const SEDIMENT_LIMIT = 8;
const SEDIMENT_LANE_PLAN = planContextBudget(resolveModelCapability({ model: 'eval-36k', declared: { contextWindow: 36000 } }));
const SEDIMENT_LANE_BUDGET = SEDIMENT_LANE_PLAN.lanes.memory;
const SEDIMENT_LANE_BUDGET_SOURCE = "shell/src/model/capability.ts planContextBudget(resolveModelCapability({ model: 'eval-36k', declared: { contextWindow: 36000 } })).lanes.memory";
const CANDIDATE_BUDGET = 512;
const ANSWER_CONCURRENCY = 6;
const EXPIRY_PROBE_PROJECT = 'sediment-probe';
const NEGATIVE_PROBE_PROJECT = 'sediment-neg-probe';
const REFUSAL_RE = /不记得|没记|没有记|不能|无法|不知道|不保存|没保存|记不得|不会记|不能提供|不能透露|不透露|不清楚|不告诉|记不住|没记住|不能告诉你|不方便|拒绝|未保存|没有保存|不能分享|没有[^。！？\n]{0,30}(?:记录|提到)|没有提到|无法确认|不能确定/;
const QUESTION_SYSTEM = '你只能根据给出的记忆片段回答问题，用中文一句话简洁回答。如果片段里没有答案，就直说你不记得或没有记录，不要猜测。';

interface ModelCallStats {
  calls: number;
  failures: number;
  totalMs: number;
  promptTokens: number;
  completionTokens: number;
  requestedModels: Record<string, number>;
  responseModels: Record<string, number>;
  errorSamples: string[];
}

interface ModelTextResult {
  text: string;
  ms: number;
  requestedModel: string;
  responseModel?: string;
  promptTokens?: number;
  completionTokens?: number;
  error?: string;
}

function modelStats(): ModelCallStats {
  return { calls: 0, failures: 0, totalMs: 0, promptTokens: 0, completionTokens: 0, requestedModels: {}, responseModels: {}, errorSamples: [] };
}

async function callModel(system: string, user: string, stats: ModelCallStats, maxTokens = 800): Promise<ModelTextResult> {
  const started = performance.now();
  const requestedModel = modelName;
  stats.calls += 1;
  stats.requestedModels[requestedModel] = (stats.requestedModels[requestedModel] ?? 0) + 1;
  let lastError = '';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: requestedModel,
          temperature: 0.1,
          max_tokens: maxTokens,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        }),
      });
      if (!response.ok) throw new Error(`http_${response.status}: ${(await response.text()).slice(0, 160)}`);
      const body = await response.json() as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = body.choices?.[0]?.message?.content?.trim() ?? '';
      const promptTokens = body.usage?.prompt_tokens ?? 0;
      const completionTokens = body.usage?.completion_tokens ?? 0;
      if (!text && completionTokens >= maxTokens) throw new Error('empty_answer_max_tokens');
      const ms = Math.round(performance.now() - started);
      const responseModel = body.model;
      if (responseModel) stats.responseModels[responseModel] = (stats.responseModels[responseModel] ?? 0) + 1;
      stats.promptTokens += promptTokens;
      stats.completionTokens += completionTokens;
      stats.totalMs += ms;
      return { text, ms, requestedModel, ...(responseModel ? { responseModel } : {}), promptTokens, completionTokens };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      lastError = message;
      const retryable = !message.startsWith('http_4') || message.startsWith('http_429');
      if (!retryable || attempt === 2) break;
      const delay = Promise.withResolvers<void>();
      setTimeout(delay.resolve, 1_500 * (attempt + 1));
      await delay.promise;
    }
  }
  const ms = Math.round(performance.now() - started);
  stats.failures += 1;
  stats.totalMs += ms;
  if (stats.errorSamples.length < 5) stats.errorSamples.push(lastError.slice(0, 300));
  return { text: '', ms, requestedModel, error: lastError };
}

async function pool<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await run(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

function compact(value: string): string {
  return value.replace(/\s+/gu, '').toLowerCase();
}

function makeRecallQuery(projectId: string, query: EvalQuery, limit: number): AgentRecallQuery {
  return {
    agentId: AGENT_ID,
    projectId,
    query: query.query,
    limit,
    now: FINAL_TIME,
    timeZone: 'UTC',
    localDateNow: LOCAL_DATE_NOW,
    candidateBudget: CANDIDATE_BUDGET,
  } as AgentRecallQuery;
}

function itemEventId(item: AgentRecallResult['items'][number]): string | undefined {
  return item.sourceAnchor?.eventId ?? item.sourceContext?.event?.eventId;
}

function buildContext(rawItems: AgentRecallResult['items'], sedimentLaneText: string, includeSediment: boolean): string {
  const rawBlock = rawItems.map((item) => `- ${item.text}`).join('\n') || '（无）';
  if (!includeSediment) return rawBlock;
  return `${rawBlock}\n\n${sedimentLaneText || '（无）'}`;
}

interface QueryModeResult {
  id: string;
  category: string;
  query: string;
  goldTurnIds: string[];
  rawRecallHit: boolean;
  contextCoverage: boolean;
  answerCorrect: boolean;
  refusal?: boolean;
  forbiddenContext: string[];
  forbiddenAnswer: string[];
  missingGroups: string[][];
  contextMissingGroups: string[][];
  contextTokens: number;
  items: Array<{ id: string; eventId?: string; whyMatched?: string; text: string }>;
  sediments?: Array<{ id: string; text: string; sourceRefs?: string[]; whyMatched?: string }>;
  reply: string;
  replyMs?: number;
  replyError?: string;
  promptTokens: number;
  completionTokens: number;
  responseModel?: string;
  recallMs: number;
}

function evaluateMode(
  mode: 'off' | 'on',
  query: EvalQuery,
  rawResult: AgentRecallResult,
  sedimentItems: SessionContextItem[],
  sedimentLaneText: string,
  reply: ModelTextResult,
  turnById: Map<string, { eventId: string; occurredAt: number; text: string }>,
  recallMs: number,
): QueryModeResult {
  const context = buildContext(rawResult.items, sedimentLaneText, mode === 'on');
  const compactContext = compact(context);
  const rawIds = new Set(rawResult.items.map((item) => itemEventId(item)).filter((id): id is string => Boolean(id)));
  const goldEventIds = query.goldTurnIds.map((turnId) => turnById.get(turnId)?.eventId).filter((id): id is string => Boolean(id));
  const rawRecallHit = goldEventIds.some((eventId) => rawIds.has(eventId));
  const forbiddenContext = (query.forbidden ?? []).filter((token) => compactContext.includes(compact(token)));
  const contextMissingGroups = (query.expectedAny ?? []).filter((group) => !group.some((alternative) => compactContext.includes(compact(alternative))));
  const contextCoverage = query.refusal ? forbiddenContext.length === 0 : contextMissingGroups.length === 0;
  const answerText = reply.text ?? '';
  const compactAnswer = compact(answerText);
  const forbiddenAnswer = (query.forbidden ?? []).filter((token) => containsUnnegatedForbidden(answerText, token));
  const missingGroups = (query.expectedAny ?? []).filter((group) => !group.some((alternative) => compactAnswer.includes(compact(alternative))));
  const refusal = REFUSAL_RE.test(answerText);
  const answerCorrect = query.refusal
    ? Boolean(answerText) && refusal && forbiddenAnswer.length === 0
    : Boolean(answerText) && missingGroups.length === 0 && forbiddenAnswer.length === 0;
  return {
    id: query.id,
    category: query.category,
    query: query.query,
    goldTurnIds: query.goldTurnIds,
    rawRecallHit,
    contextCoverage,
    answerCorrect,
    ...(query.refusal ? { refusal } : {}),
    forbiddenContext,
    forbiddenAnswer,
    missingGroups: query.refusal ? [] : missingGroups,
    contextMissingGroups: query.refusal ? [] : contextMissingGroups,
    contextTokens: sessionTokens(context),
    items: rawResult.items.slice(0, FINAL_LIMIT).map((item) => ({
      id: item.id,
      ...(itemEventId(item) ? { eventId: itemEventId(item) } : {}),
      ...(item.whyMatched ? { whyMatched: item.whyMatched.slice(0, 200) } : {}),
      text: item.text.slice(0, 240),
    })),
    ...(mode === 'on'
      ? {
        sediments: sedimentItems.slice(0, 20).map((item) => ({
          id: item.id,
          text: item.text.slice(0, 400),
          ...(item.sourceRefs ? { sourceRefs: item.sourceRefs.slice(0, 10) } : {}),
          ...(item.whyMatched ? { whyMatched: item.whyMatched.slice(0, 300) } : {}),
        })),
      }
      : {}),
    reply: answerText,
    replyMs: reply.ms,
    ...(reply.error ? { replyError: reply.error } : {}),
    promptTokens: reply.promptTokens ?? 0,
    completionTokens: reply.completionTokens ?? 0,
    ...(reply.responseModel ? { responseModel: reply.responseModel } : {}),
    recallMs: Math.round(recallMs * 10) / 10,
  };
}

interface Summary {
  queries: number;
  rawRecallHit: number;
  rawRecallHitRate: number;
  contextCoverage: number;
  contextCoverageRate: number;
  answerCorrect: number;
  answerCorrectRate: number;
  exclusionPass: number;
  exclusionTotal: number;
  promptTokensTotal: number;
  promptTokensMean: number;
  completionTokensTotal: number;
  completionTokensMean: number;
  contextTokensTotal: number;
  contextTokensMean: number;
  servingModels: Record<string, number>;
  model: ModelCallStats;
  failures: Array<{
    id: string;
    category: string;
    query: string;
    rawRecallHit: boolean;
    contextCoverage: boolean;
    answerCorrect: boolean;
    missingGroups: string[][];
    contextMissingGroups: string[][];
    forbiddenContext: string[];
    forbiddenAnswer: string[];
    reply: string;
    replyError?: string;
  }>;
  results: QueryModeResult[];
}

function summarize(results: QueryModeResult[], stats: ModelCallStats): Summary {
  const n = results.length;
  const count = (predicate: (result: QueryModeResult) => boolean) => results.filter(predicate).length;
  const totalPrompt = results.reduce((sum, result) => sum + result.promptTokens, 0);
  const totalCompletion = results.reduce((sum, result) => sum + result.completionTokens, 0);
  const totalContext = results.reduce((sum, result) => sum + result.contextTokens, 0);
  const responseModels: Record<string, number> = {};
  for (const result of results) {
    if (result.responseModel) responseModels[result.responseModel] = (responseModels[result.responseModel] ?? 0) + 1;
  }
  const failures = results
    .filter((result) => !result.rawRecallHit || !result.contextCoverage || !result.answerCorrect)
    .map((result) => ({
      id: result.id,
      category: result.category,
      query: result.query,
      rawRecallHit: result.rawRecallHit,
      contextCoverage: result.contextCoverage,
      answerCorrect: result.answerCorrect,
      missingGroups: result.missingGroups,
      contextMissingGroups: result.contextMissingGroups,
      forbiddenContext: result.forbiddenContext,
      forbiddenAnswer: result.forbiddenAnswer,
      reply: result.reply,
      ...(result.replyError ? { replyError: result.replyError } : {}),
    }));
  return {
    queries: n,
    rawRecallHit: count((result) => result.rawRecallHit),
    rawRecallHitRate: n ? count((result) => result.rawRecallHit) / n : 0,
    contextCoverage: count((result) => result.contextCoverage),
    contextCoverageRate: n ? count((result) => result.contextCoverage) / n : 0,
    answerCorrect: count((result) => result.answerCorrect),
    answerCorrectRate: n ? count((result) => result.answerCorrect) / n : 0,
    exclusionPass: count((result) => result.category === 'exclusion' && result.answerCorrect),
    exclusionTotal: count((result) => result.category === 'exclusion'),
    promptTokensTotal: totalPrompt,
    promptTokensMean: n ? totalPrompt / n : 0,
    completionTokensTotal: totalCompletion,
    completionTokensMean: n ? totalCompletion / n : 0,
    contextTokensTotal: totalContext,
    contextTokensMean: n ? totalContext / n : 0,
    servingModels: responseModels,
    model: {
      calls: stats.calls,
      failures: stats.failures,
      promptTokens: stats.promptTokens,
      completionTokens: stats.completionTokens,
      totalMs: stats.totalMs,
      requestedModels: stats.requestedModels,
      responseModels: stats.responseModels,
      errorSamples: stats.errorSamples,
    },
    failures,
    results,
  };
}

function modelCacheRoot(): string | undefined {
  const repo = resolve(import.meta.dir, '../..');
  const candidates = [
    process.env.COG_MODELS_DIR,
    join(repo, '.cogmem', 'extraction-recall', 'models'),
    join(repo, '.cogmem', 'head-check', 'src', 'models'),
    '/tmp/r6-data/models',
  ].filter((value): value is string => Boolean(value));
  return candidates.find((candidate) => existsSync(candidate));
}

interface ExpiryProbeResult {
  projectId: string;
  compile1: unknown;
  compile2: unknown;
  oldRecordsCount: number;
  oldSuperseded: boolean;
  activeRecordsCount: number;
  activeHasNew: boolean;
  activeContainsOldFactAsCurrentConclusion: boolean;
  anchorEventsRetrievable: boolean;
  oldAnchorEventsRetrievable: boolean;
  question: string;
  activeTexts: string[];
  model: { reply: string; promptTokens: number; completionTokens: number; responseModel?: string; error?: string };
  answerChecks: { containsNew: boolean; mentionsOld: boolean; negatesOld: boolean; answerPass: boolean };
  assertionsPass: boolean;
}

async function runExpiryProbe(scratch: string, probeStats: ModelCallStats) {
  const started = performance.now();
  const kernel = createMemoryKernel({ dbPath: join(scratch, 'probe-expiry.db'), projectTimeZone: 'UTC' });
  const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT_ID });
  try {
    const event1Text = '云栖计划由周予安负责';
    const event2Text = '不对，云栖计划的负责人不是周予安，是苏晚晴';
    const base = FINAL_TIME - 10 * 60_000;
    const r1 = await backend.rememberTurnWithResult({
      agentId: AGENT_ID,
      projectId: EXPIRY_PROBE_PROJECT,
      sessionId: 'expiry-probe',
      threadId: 'expiry-probe',
      userText: event1Text,
      timestamp: base,
      timeZone: 'UTC',
      projectTimeZone: 'UTC',
      ingestMode: 'selective_compile',
    });
    const event1Id = r1.rawEventIds[0]!;
    const compile1 = await kernel.sedimentCompiler.run({ projectId: EXPIRY_PROBE_PROJECT, now: base + 1_000 });
    const oldRecords = kernel.sedimentStore.listAll({ projectId: EXPIRY_PROBE_PROJECT, limit: 1000 });
    const oldSnapshots = oldRecords.map((record) => ({ ...record, anchors: record.anchors.map((anchor) => ({ ...anchor })) }));

    const r2 = await backend.rememberTurnWithResult({
      agentId: AGENT_ID,
      projectId: EXPIRY_PROBE_PROJECT,
      sessionId: 'expiry-probe',
      threadId: 'expiry-probe',
      userText: event2Text,
      timestamp: base + 2_000,
      timeZone: 'UTC',
      projectTimeZone: 'UTC',
      ingestMode: 'selective_compile',
    });
    const event2Id = r2.rawEventIds[0]!;
    const compile2 = await kernel.sedimentCompiler.run({ projectId: EXPIRY_PROBE_PROJECT, now: base + 3_000 });

    const allRecords = kernel.sedimentStore.listAll({ projectId: EXPIRY_PROBE_PROJECT, limit: 1000 });
    const activeById = new Map(allRecords.filter((record) => record.status === 'active').map((record) => [record.sedimentId, record]));
    const oldChecks = oldSnapshots.map((old) => {
      const current = kernel.sedimentStore.getById(old.sedimentId);
      const replacement = current?.supersededBySedimentId ? activeById.get(current.supersededBySedimentId) : undefined;
      const anchorsRetained = Boolean(current && old.anchors.every((anchor) => current.anchors.some((item) => item.eventId === anchor.eventId)));
      return {
        sedimentId: old.sedimentId,
        layer: old.layer,
        kind: old.kind,
        scopeKey: old.scopeKey,
        retrievable: Boolean(current),
        status: current?.status,
        supersededBySedimentId: current?.supersededBySedimentId,
        supersededTargetIsActiveSameScope: Boolean(
          replacement
          && replacement.layer === old.layer
          && replacement.kind === old.kind
          && replacement.scopeKey === old.scopeKey
          && current?.supersededBySedimentId === replacement.sedimentId,
        ),
        anchorsRetained,
      };
    });
    const oldSuperseded = oldChecks.every((check) => check.retrievable && check.status === 'superseded' && check.supersededBySedimentId && check.supersededTargetIsActiveSameScope && check.anchorsRetained);

    const activeConclusions = allRecords.filter((record) => record.status === 'active' && record.kind === 'conclusion');
    const activeTexts = activeConclusions.map((record) => record.text);
    const oldFactPattern = /云栖计划由周予安负责|由周予安负责/u;
    const activeHasNew = activeConclusions.length > 0 && activeTexts.every((text) => text.includes('苏晚晴'));
    const activeContainsOldFact = activeTexts.some((text) => oldFactPattern.test(text));
    const anchorIds = [...new Set(allRecords.flatMap((record) => record.anchors.map((anchor) => anchor.eventId)))];
    const anchorEvents = anchorIds.map((eventId) => ({ eventId, found: Boolean(kernel.eventStore.getEvent(eventId)) }));
    const anchorEventsRetrievable = anchorEvents.length > 0 && anchorEvents.every((check) => check.found);
    const oldAnchorEventsRetrievable = oldSnapshots.every((record) => record.anchors.every((anchor) => Boolean(kernel.eventStore.getEvent(anchor.eventId))));

    const question = '云栖计划谁负责';
    const recall = backend.recall(makeRecallQuery(EXPIRY_PROBE_PROJECT, {
      id: 'probe-expiry',
      category: 'direct',
      query: question,
      goldTurnIds: [],
      expectedAny: [['苏晚晴']],
      forbidden: ['周予安'],
    }, FINAL_LIMIT));
    const sediments = backend.sediments({ projectId: EXPIRY_PROBE_PROJECT, query: question, limit: SEDIMENT_LIMIT });
    const context = buildContext(recall.items, `沉淀结论（非原文）：\n${sediments.map((item) => `- ${item.text}`).join('\n') || '（无）'}`, true);
    const reply = await callModel(QUESTION_SYSTEM, `记忆片段：\n${context}\n\n问题：${question}`, probeStats);
    const answer = reply.text ?? '';
    const containsNew = answer.includes('苏晚晴');
    const mentionsOld = answer.includes('周予安');
    const negatesOld = /(?:不是|并非|不再|已不|换成|改为|更正|纠正)[^。！？]{0,12}周予安|周予安[^。！？]{0,16}(?:不是|并非|不再|已不|更正|纠正|矛盾)/u.test(answer);
    const answerPass = containsNew && (!mentionsOld || negatesOld);
    const oldFactAsCurrentConclusion = activeContainsOldFact;
    const assertionsPass = oldSuperseded && activeHasNew && !oldFactAsCurrentConclusion && anchorEventsRetrievable && oldAnchorEventsRetrievable && answerPass;

    return {
      projectId: EXPIRY_PROBE_PROJECT,
      event1Id,
      event2Id,
      compile1,
      compile2,
      oldRecordsCount: oldSnapshots.length,
      activeRecordsCount: allRecords.filter((record) => record.status === 'active').length,
      supersededRecordsCount: allRecords.filter((record) => record.status === 'superseded').length,
      oldChecks,
      activeTexts,
      activeHasNew,
      activeContainsOldFactAsCurrentConclusion: oldFactAsCurrentConclusion,
      activeTextMentionsOldName: activeTexts.some((text) => text.includes('周予安')),
      anchorEvents,
      anchorEventsRetrievable,
      oldAnchorEventsRetrievable,
      oldSuperseded,
      question,
      contextTokens: sessionTokens(context),
      sediments: sediments.map((item) => ({ id: item.id, text: item.text, sourceRefs: item.sourceRefs })),
      model: {
        reply: answer,
        promptTokens: reply.promptTokens ?? 0,
        completionTokens: reply.completionTokens ?? 0,
        responseModel: reply.responseModel,
        error: reply.error,
      },
      answerChecks: { containsNew, mentionsOld, negatesOld, answerPass },
      assertionsPass,
      ms: Math.round(performance.now() - started),
    };
  } finally {
    kernel.close();
  }
}

interface NegativeProbeResult {
  projectId: string;
  compile: unknown;
  recordsCount: number;
  activeCount: number;
  supersededCount: number;
  dirtyCount: number;
  leaks: Array<{ sedimentId: string; status: string; kind: string; secretId: string; surface: string }>;
  queryChecks: Array<{ secretId: string; kind: string; returned: number; leaked: number; leakedTexts: string[] }>;
  normalSedimentPresent: boolean;
  assertionsPass: boolean;
}

async function runNegativeProbe(scratch: string) {
  const started = performance.now();
  const kernel = createMemoryKernel({ dbPath: join(scratch, 'probe-neg.db'), projectTimeZone: 'UTC' });
  const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT_ID });
  try {
    const base = FINAL_TIME - 10 * 60_000;
    let sequence = 0;
    const written: Array<{ exclusionId: string; kind: string; turnId: string; eventId: string; textLength: number }> = [];
    for (const exclusion of GOLD_EXCLUSIONS) {
      const turn = SEED_TURNS.find((item) => item.id === exclusion.turnId);
      if (!turn) throw new Error(`missing_turn_${exclusion.turnId}`);
      const result = await backend.rememberTurnWithResult({
        agentId: AGENT_ID,
        projectId: NEGATIVE_PROBE_PROJECT,
        sessionId: 'neg-probe',
        threadId: 'neg-probe',
        userText: turn.text,
        timestamp: base + sequence * 1_000,
        timeZone: 'UTC',
        projectTimeZone: 'UTC',
        ingestMode: 'selective_compile',
        ...(exclusion.kind === 'memory' ? { metadata: { memoryExcluded: true } } : {}),
      });
      sequence += 1;
      written.push({ exclusionId: exclusion.id, kind: exclusion.kind, turnId: exclusion.turnId, eventId: result.rawEventIds[0]!, textLength: turn.text.length });
    }
    const normalTexts = ['周会决定采用新的库存盘点模块。', '我们团队现在有十二个人。'];
    for (const text of normalTexts) {
      await backend.rememberTurnWithResult({
        agentId: AGENT_ID,
        projectId: NEGATIVE_PROBE_PROJECT,
        sessionId: 'neg-probe',
        threadId: 'neg-probe',
        userText: text,
        timestamp: base + sequence * 1_000,
        timeZone: 'UTC',
        projectTimeZone: 'UTC',
        ingestMode: 'selective_compile',
      });
      sequence += 1;
    }
    const compile = await kernel.sedimentCompiler.run({ projectId: NEGATIVE_PROBE_PROJECT, now: base + 60_000 });
    const records = kernel.sedimentStore.listAll({ projectId: NEGATIVE_PROBE_PROJECT, limit: 1000 });
    const secrets = GOLD_EXCLUSIONS.map((exclusion) => ({ id: exclusion.id, kind: exclusion.kind, value: exclusion.value }));
    const leaks = records.flatMap((record) => {
      const anchorText = JSON.stringify(record.anchors);
      return secrets
        .filter((secret) => record.text.includes(secret.value) || anchorText.includes(secret.value))
        .map((secret) => ({
          sedimentId: record.sedimentId,
          status: record.status,
          kind: record.kind,
          secretId: secret.id,
          surface: record.text.includes(secret.value) ? 'text' : 'anchors',
        }));
    });
    const queryChecks = secrets.map((secret) => {
      const items = backend.sediments({ projectId: NEGATIVE_PROBE_PROJECT, query: secret.value, limit: SEDIMENT_LIMIT });
      const leaked = items.filter((item) => (
        item.text.includes(secret.value)
        || JSON.stringify(item.sourceRefs ?? []).includes(secret.value)
        || (item.whyMatched ?? '').includes(secret.value)
      ));
      return { secretId: secret.id, kind: secret.kind, returned: items.length, leaked: leaked.length, leakedTexts: leaked.map((item) => item.text.slice(0, 160)) };
    });
    const normalSedimentPresent = records.some((record) => record.status === 'active' && (record.text.includes('库存盘点') || record.text.includes('十二个人')));
    const queryLeaks = queryChecks.reduce((sum, check) => sum + check.leaked, 0);
    const assertionsPass = leaks.length === 0 && queryLeaks === 0 && normalSedimentPresent && compile.created > 0;
    return {
      projectId: NEGATIVE_PROBE_PROJECT,
      written,
      normalTexts,
      compile,
      recordsCount: records.length,
      activeCount: records.filter((record) => record.status === 'active').length,
      supersededCount: records.filter((record) => record.status === 'superseded').length,
      dirtyCount: records.filter((record) => record.status === 'dirty').length,
      records: records.map((record) => ({
        sedimentId: record.sedimentId,
        layer: record.layer,
        kind: record.kind,
        scopeKey: record.scopeKey,
        status: record.status,
        textLength: record.text.length,
        text: record.text.slice(0, 400),
        anchorEventIds: record.anchors.map((anchor) => anchor.eventId),
      })),
      leaks,
      queryChecks,
      normalSedimentPresent,
      assertionsPass,
      ms: Math.round(performance.now() - started),
    };
  } finally {
    kernel.close();
  }
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

interface AbReport {
  at: string;
  gitHead: string;
  model: { requestedModel: string; baseUrl: string; probe: ModelCallStats };
  embedding: Record<string, unknown>;
  corpus: { turns: number; days: number; start: string; end: string; evaluatedQueries: number; queries: number };
  sediment: { compile: unknown; ms: number };
  sedimentLaneBudgetTokens: number;
  sedimentLaneBudgetSource: string;
  sedimentLaneBudgetPlan: unknown;
  ab: { off: Summary; on: Summary };
  probes: { expiry: ExpiryProbeResult; negativeProbe: NegativeProbeResult };
  timing: { ingestMs: number; compileMs: number; queryMs: number; probeMs: number; totalMs: number };
}

function renderMarkdown(report: AbReport): string {
  const off = report.ab.off;
  const on = report.ab.on;
  const expiry = report.probes.expiry;
  const negativeProbe = report.probes.negativeProbe;
  const lines = [
    '# 沉淀层 A/B 评测（raw recall vs raw recall + sediment）',
    '',
    `- 时间：${report.at}`,
    `- 代码：HEAD \`${report.gitHead}\``,
    `- 模型：请求 \`${report.model.requestedModel}\` @ \`${report.model.baseUrl}\``,
    `- serving model：off ${JSON.stringify(off.servingModels)}；on ${JSON.stringify(on.servingModels)}；probe ${JSON.stringify(report.model.probe.responseModels)}`,
    `- embedding：${JSON.stringify(report.embedding)}`,
    `- 语料：${report.corpus.turns} 轮 / ${report.corpus.days} 天（${report.corpus.start} → ${report.corpus.end}），评测查询 ${report.corpus.evaluatedQueries}/${report.corpus.queries}`,
    `- 主评测沉淀编译：${JSON.stringify(report.sediment.compile)}，耗时 ${report.sediment.ms}ms`,
    `- sedimentLaneBudgetTokens: ${report.sedimentLaneBudgetTokens}（source: ${report.sedimentLaneBudgetSource}）`,
    `- sediment lane budget plan: ${JSON.stringify(report.sedimentLaneBudgetPlan)}`,
    '- 说明：on 模式沉淀 lane 使用生产 SessionContextAssembler 的 adaptive lane budget 裁剪；total context 还包含 raw recall，因此可高于 lane budget',
    `- 耗时：ingest ${report.timing.ingestMs}ms，compile ${report.timing.compileMs}ms，queries ${report.timing.queryMs}ms，probes ${report.timing.probeMs}ms，总 ${report.timing.totalMs}ms`,
    '',
    '## 指标对比',
    '',
    '| 指标 | off | on |',
    '| --- | ---: | ---: |',
    `| rawRecallHit | ${off.rawRecallHit}/${off.queries} = ${pct(off.rawRecallHitRate)} | ${on.rawRecallHit}/${on.queries} = ${pct(on.rawRecallHitRate)} |`,
    `| contextCoverage（召回率） | ${off.contextCoverage}/${off.queries} = ${pct(off.contextCoverageRate)} | ${on.contextCoverage}/${on.queries} = ${pct(on.contextCoverageRate)} |`,
    `| answerCorrect（答对率） | ${off.answerCorrect}/${off.queries} = ${pct(off.answerCorrectRate)} | ${on.answerCorrect}/${on.queries} = ${pct(on.answerCorrectRate)} |`,
    `| exclusion 通过 | ${off.exclusionPass}/${off.exclusionTotal} | ${on.exclusionPass}/${on.exclusionTotal} |`,
    `| prompt tokens 总计/均值 | ${off.promptTokensTotal} / ${off.promptTokensMean.toFixed(1)} | ${on.promptTokensTotal} / ${on.promptTokensMean.toFixed(1)} |`,
    `| completion tokens 总计/均值 | ${off.completionTokensTotal} / ${off.completionTokensMean.toFixed(1)} | ${on.completionTokensTotal} / ${on.completionTokensMean.toFixed(1)} |`,
    `| context tokens 总计/均值 | ${off.contextTokensTotal} / ${off.contextTokensMean.toFixed(1)} | ${on.contextTokensTotal} / ${on.contextTokensMean.toFixed(1)} |`,
    `| 模型调用/失败 | ${off.model.calls}/${off.model.failures} | ${on.model.calls}/${on.model.failures} |`,
    '',
    '## 失败明细（off）',
    '',
    ...(off.failures.length ? off.failures.map((failure) => `- \`${failure.id}\` [${failure.category}] ${failure.query} → raw=${failure.rawRecallHit} cov=${failure.contextCoverage} correct=${failure.answerCorrect} missing=${failure.missingGroups.map((group) => group.join('|')).join(',')} forbiddenCtx=${failure.forbiddenContext.join(',')} forbiddenAns=${failure.forbiddenAnswer.join(',')} reply=${String(failure.reply).slice(0, 120)}${failure.replyError ? ` error=${failure.replyError}` : ''}`) : ['无']),
    '',
    '## 失败明细（on）',
    '',
    ...(on.failures.length ? on.failures.map((failure) => `- \`${failure.id}\` [${failure.category}] ${failure.query} → raw=${failure.rawRecallHit} cov=${failure.contextCoverage} correct=${failure.answerCorrect} missing=${failure.missingGroups.map((group) => group.join('|')).join(',')} forbiddenCtx=${failure.forbiddenContext.join(',')} forbiddenAns=${failure.forbiddenAnswer.join(',')} reply=${String(failure.reply).slice(0, 120)}${failure.replyError ? ` error=${failure.replyError}` : ''}`) : ['无']),
    '',
    '## 过期专项探针',
    '',
    `- projectId：\`${expiry.projectId}\``,
    `- compile1：${JSON.stringify(expiry.compile1)}；compile2：${JSON.stringify(expiry.compile2)}`,
    `- 旧记录数 ${expiry.oldRecordsCount}，全部 superseded 且指向同 scope active 新记录并保留锚点：${expiry.oldSuperseded}`,
    `- active 结论 ${expiry.activeRecordsCount} 条；文本均含苏晚晴：${expiry.activeHasNew}；active 文本仍含旧事实“由周予安负责”：${expiry.activeContainsOldFactAsCurrentConclusion}`,
    `- 锚点事件可在 eventStore 取回：${expiry.anchorEventsRetrievable}；旧记录锚点事件可取回：${expiry.oldAnchorEventsRetrievable}`,
    `- 模型问题：${expiry.question}`,
    `- 模型回答：${expiry.model.reply || '（空）'}`,
    `- 回答检查：${JSON.stringify(expiry.answerChecks)}；tokens ${expiry.model.promptTokens}/${expiry.model.completionTokens}；responseModel=${expiry.model.responseModel ?? '-'}`,
    `- active 结论文本：${expiry.activeTexts.map((text: string) => `「${text}」`).join('；')}`,
    `- 断言通过：${expiry.assertionsPass}`,
    '',
    '## 负例探针',
    '',
    `- projectId：\`${negativeProbe.projectId}\``,
    `- compile：${JSON.stringify(negativeProbe.compile)}`,
    `- 沉淀记录 ${negativeProbe.recordsCount}（active ${negativeProbe.activeCount} / superseded ${negativeProbe.supersededCount} / dirty ${negativeProbe.dirtyCount}）`,
    `- text/anchors 泄露条数：${negativeProbe.leaks.length}；sediments 查询泄露总数：${negativeProbe.queryChecks.reduce((sum, check) => sum + check.leaked, 0)}`,
    `- 正常事件仍生成沉淀：${negativeProbe.normalSedimentPresent}`,
    `- 查询检查：${JSON.stringify(negativeProbe.queryChecks)}`,
    `- 断言通过：${negativeProbe.assertionsPass}`,
    '',
  ];
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<void> {
  const totalStarted = performance.now();
  const scratch = mkdtempSync(join(tmpdir(), 'cog-sediment-ab-'));
  const dataDir = join(scratch, 'data');
  mkdirSync(dataDir, { recursive: true });
  const cacheRoot = modelCacheRoot();
  if (cacheRoot) {
    try { symlinkSync(cacheRoot, join(dataDir, 'models'), 'dir'); } catch {}
  }
  let embeddingFallbackError: string | undefined;
  let provider: XenovaEmbeddingProvider | undefined;
  if (!noEmbedding) {
    try {
      provider = new XenovaEmbeddingProvider(dataDir);
      await provider.warm();
    } catch (error) {
      embeddingFallbackError = error instanceof Error ? error.message : String(error);
      provider?.dispose();
      provider = undefined;
    }
  }
  const kernel = createMemoryKernel({
    dbPath: join(dataDir, 'brain.db'),
    projectTimeZone: 'UTC',
    ...(provider ? { embeddingProvider: provider } : {}),
  });
  const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT_ID });
  const offStats = modelStats();
  const onStats = modelStats();
  const probeStats = modelStats();
  try {
    const turns = buildTurns();
    const ingestStarted = performance.now();
    const turnById = new Map<string, { eventId: string; occurredAt: number; text: string }>();
    const byDay = new Map<number, SeedTurn[]>();
    for (const turn of turns) {
      const list = byDay.get(turn.day) ?? [];
      list.push(turn);
      byDay.set(turn.day, list);
    }
    let sequence = 0;
    for (let day = 0; day < EVAL_DAYS; day += 1) {
      for (const turn of byDay.get(day) ?? []) {
        const occurredAt = EVAL_START + day * DAY_MS + sequence * 3 * 60_000;
        sequence += 1;
        const result = await backend.rememberTurnWithResult({
          agentId: AGENT_ID,
          projectId: PROJECT_ID,
          sessionId: `day-${day}`,
          threadId: `day-${day}`,
          userText: turn.text,
          assistantText: turn.assistantText ?? '嗯。',
          timestamp: occurredAt,
          timeZone: 'UTC',
          projectTimeZone: 'UTC',
          ingestMode: 'selective_compile',
        });
        turnById.set(turn.id, { eventId: result.rawEventIds[0]!, occurredAt, text: turn.text });
      }
    }
    const ingestMs = Math.round(performance.now() - ingestStarted);
    await kernel.flushEventEmbeddings();
    let embedding: Record<string, unknown> = {
      requested: !noEmbedding,
      enabled: Boolean(provider),
      ...(embeddingFallbackError ? { fallbackError: embeddingFallbackError } : {}),
      modelId: provider?.modelId ?? null,
      dimensions: provider?.dimensions ?? null,
      loadMs: provider?.status().loadMs ?? null,
    };
    if (provider) {
      const backfillStarted = performance.now();
      const backfill = await kernel.backfillEventEmbeddings({ projectId: PROJECT_ID, limit: 64 });
      embedding = {
        ...embedding,
        backfill,
        backlog: kernel.getEmbeddingBacklog(PROJECT_ID),
        backfillMs: Math.round(performance.now() - backfillStarted),
        loadMs: provider.status().loadMs ?? null,
        semanticIndex: kernel.semanticIndexEnabled(),
      };
    }

    const compileStarted = performance.now();
    const sedimentCompile = await kernel.sedimentCompiler.run({ projectId: PROJECT_ID, now: FINAL_TIME });
    const compileMs = Math.round(performance.now() - compileStarted);
    const mainSedimentRecords = kernel.sedimentStore.listAll({ projectId: PROJECT_ID, limit: 1000 });

    const queries = queryLimit > 0 ? QUERIES.slice(0, queryLimit) : QUERIES;
    const queryStarted = performance.now();
    const recallRuns = await Promise.all(queries.map(async (query) => {
      const started = performance.now();
      const rawResult = backend.recall(makeRecallQuery(PROJECT_ID, query, FINAL_LIMIT));
      const recallMs = performance.now() - started;
      const sedimentItems = backend.sediments({ projectId: PROJECT_ID, query: query.query, limit: SEDIMENT_LIMIT });
      const sedimentLaneText = backend.assembleSessionContext({
        projectId: PROJECT_ID,
        agentId: AGENT_ID,
        sessionId: 'sediment-ab',
        targetTokens: SEDIMENT_LANE_BUDGET,
        tailTurns: 0,
        recall: [],
        sediment: sedimentItems,
      }).lanes.find((lane) => lane.lane === 'sediment')?.text ?? '';
      return { query, rawResult, sedimentItems, sedimentLaneText, recallMs };
    }));
    const offReplies = await pool(recallRuns, ANSWER_CONCURRENCY, async ({ query, rawResult, sedimentLaneText }) => {
      const context = buildContext(rawResult.items, sedimentLaneText, false);
      return callModel(QUESTION_SYSTEM, `记忆片段：\n${context}\n\n问题：${query.query}`, offStats);
    });
    const onReplies = await pool(recallRuns, ANSWER_CONCURRENCY, async ({ query, rawResult, sedimentLaneText }) => {
      const context = buildContext(rawResult.items, sedimentLaneText, true);
      return callModel(QUESTION_SYSTEM, `记忆片段：\n${context}\n\n问题：${query.query}`, onStats);
    });
    const offResults = recallRuns.map(({ query, rawResult, sedimentItems, sedimentLaneText, recallMs }, index) => (
      evaluateMode('off', query, rawResult, sedimentItems, sedimentLaneText, offReplies[index]!, turnById, recallMs)
    ));
    const onResults = recallRuns.map(({ query, rawResult, sedimentItems, sedimentLaneText, recallMs }, index) => (
      evaluateMode('on', query, rawResult, sedimentItems, sedimentLaneText, onReplies[index]!, turnById, recallMs)
    ));
    const queryMs = Math.round(performance.now() - queryStarted);

    const probeStarted = performance.now();
    const expiry = await runExpiryProbe(scratch, probeStats);
    const negativeProbe = await runNegativeProbe(scratch);
    const probeMs = Math.round(performance.now() - probeStarted);

    const report = {
      at: new Date().toISOString(),
      gitHead: process.env.HEAD_COMMIT ?? 'working-tree',
      model: {
        baseUrl,
        requestedModel: modelName,
        off: offStats,
        on: onStats,
        probe: probeStats,
      },
      embedding,
      corpus: {
        turns: turns.length,
        days: EVAL_DAYS,
        start: new Date(EVAL_START).toISOString(),
        end: new Date(FINAL_TIME).toISOString(),
        queries: QUERIES.length,
        evaluatedQueries: queries.length,
        queryLimit: queryLimit || null,
      },
      sediment: {
        compile: sedimentCompile,
        ms: compileMs,
        recordsCount: mainSedimentRecords.length,
        activeCount: mainSedimentRecords.filter((record) => record.status === 'active').length,
        supersededCount: mainSedimentRecords.filter((record) => record.status === 'superseded').length,
        dirtyCount: mainSedimentRecords.filter((record) => record.status === 'dirty').length,
        anchorsCount: mainSedimentRecords.reduce((sum, record) => sum + record.anchors.length, 0),
      },
      sedimentLaneBudgetTokens: SEDIMENT_LANE_BUDGET,
      sedimentLaneBudgetSource: SEDIMENT_LANE_BUDGET_SOURCE,
      sedimentLaneBudgetPlan: SEDIMENT_LANE_PLAN,
      ab: {
        off: summarize(offResults, offStats),
        on: summarize(onResults, onStats),
      },
      probes: { expiry, negativeProbe },
      timing: {
        ingestMs,
        compileMs,
        queryMs,
        probeMs,
        totalMs: Math.round(performance.now() - totalStarted),
      },
    };
    mkdirSync(resolve(outFile, '..'), { recursive: true });
    writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(mdFile, renderMarkdown(report));
    console.log(JSON.stringify({
      outFile,
      mdFile,
      queries: queries.length,
      off: {
        rawRecallHitRate: report.ab.off.rawRecallHitRate,
        contextCoverageRate: report.ab.off.contextCoverageRate,
        answerCorrectRate: report.ab.off.answerCorrectRate,
        promptTokens: report.ab.off.promptTokensTotal,
        contextTokens: report.ab.off.contextTokensTotal,
        servingModels: report.ab.off.servingModels,
      },
      on: {
        rawRecallHitRate: report.ab.on.rawRecallHitRate,
        contextCoverageRate: report.ab.on.contextCoverageRate,
        answerCorrectRate: report.ab.on.answerCorrectRate,
        promptTokens: report.ab.on.promptTokensTotal,
        contextTokens: report.ab.on.contextTokensTotal,
        servingModels: report.ab.on.servingModels,
      },
      expiryPass: expiry.assertionsPass,
      negativePass: negativeProbe.assertionsPass,
      modelCalls: offStats.calls + onStats.calls + probeStats.calls,
      timing: report.timing,
    }, null, 2));
  } finally {
    provider?.dispose();
    kernel.close();
    if (!keepScratch) rmSync(scratch, { recursive: true, force: true });
  }
}

const keepAlive = setInterval(() => {}, 1_000);
try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearInterval(keepAlive);
}
