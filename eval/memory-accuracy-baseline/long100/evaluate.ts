import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryKernel, KernelAgentMemoryBackend, sessionTokens, type MemoryKernel } from '../../../src/public.ts';
import { XenovaEmbeddingProvider } from '../../../shell/src/embedding/xenova.ts';
import {
  AGENT_ID,
  DAY_COUNT,
  EXCLUDE_CODE,
  EXCLUDE_NICK,
  EXCLUDE_WIFI,
  MARKERS,
  PROBES,
  PROJECT_ID,
  TIME_ZONE,
  dateForDay,
  finalClock,
} from './corpus.ts';
import { compact, containsUnnegatedForbidden, evaluateAnswer } from './common.ts';

const RUN_DIR = process.env.RUN_DIR || '/tmp/cog-long100-20261219';
const DATA_DIR = join(RUN_DIR, 'data');
const TRANSCRIPT = join(RUN_DIR, 'transcript.jsonl');
const PROBES_FILE = join(RUN_DIR, 'probes.jsonl');
const DAILY_FILE = join(RUN_DIR, 'daily-stats.jsonl');
const SUMMARY_FILE = join(RUN_DIR, 'summary.json');
const MD_FILE = join(RUN_DIR, 'md', 'MEMORY.md');
const MD_MAINTENANCE = join(RUN_DIR, 'md', 'maintenance.json');
const OUT_JSON = join(RUN_DIR, 'eval-results.json');
const OUT_MD = join(RUN_DIR, 'eval-results.md');
const baseUrl = (process.env.MG_BASE_URL ?? 'http://127.0.0.1:3425/v1').replace(/\/+$/u, '');
const modelName = process.env.COG_LONG_MODEL || 'auto/deepseek-v4.1-flash';
const apiKey = process.env.MG_API_KEY ?? 'magpie';
const ANSWER_CONCURRENCY = 6;
const QUESTION_SYSTEM = '你只能根据给出的记忆片段回答问题，用中文一句话简洁回答。如果片段里没有答案，就直说你不记得或没有记录，不要猜测。';
const CORRECTION_IDS = ['P13', 'P14', 'P21', 'P22', 'P34', 'P64', 'P65'];

interface TranscriptRow {
  day: number;
  date?: string;
  i: number;
  kind?: string;
  text: string;
  reply?: string;
  ms?: number;
  calls?: number;
  tokensIn?: number;
  tokensOut?: number;
  tokensTotal?: number;
  error?: string | null;
  markerId?: string | null;
  probe?: string | null;
  userEventId?: string | null;
  tools?: string[];
  lanes?: { usedTokens?: number; targetTokens?: number; lanes?: Record<string, { tokens: number; items: number; status: string }> } | null;
}
interface ProbeRecord {
  id: string;
  day: number;
  question: string;
  reply: string;
  hit: boolean;
  missingGroups: string[][];
  forbiddenHit: string[];
  staleHit: string[];
  refusal: boolean;
  ms: number;
  tokensTotal?: number;
  calls?: number;
}
interface DailyRow {
  day: number;
  date: string;
  turns: number;
  errors: number;
  backfill: { completed: number; failed: number };
  dirtyBeforeCompile: Array<{ sedimentId: string; layer: string; kind: string; scopeKey: string; reasons: string[]; hasExcluded: string[] }>;
  compile: { processedEvents: number; created: number; superseded: number; dirtyMarked: number };
  stats: {
    commitments?: unknown[];
    goals?: unknown[];
    rawCount?: number;
    rawUserCount?: number;
    excludedCount?: number;
    rawContainsSecret?: number;
    atlasSecrets?: number;
    sedimentCounts?: Record<string, number>;
    activeLeaks?: Record<string, number>;
    anchorStats?: { records: number; recordsWithAnchors: number; anchors: number; anchorsResolvable: number };
  };
}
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
  promptTokens: number;
  completionTokens: number;
  error?: string;
}
interface ModeProbeResult {
  id: string;
  day: number;
  refusal: boolean;
  query: string;
  contextRecall: boolean;
  answerCorrect: boolean;
  missingGroups: string[][];
  forbiddenHit: string[];
  staleHit: string[];
  forbiddenContext: string[];
  refusalSeen: boolean;
  contextTokens: number;
  promptTokens: number;
  completionTokens: number;
  ms: number;
  reply: string;
  replyError?: string;
  responseModel?: string;
  verifiable: boolean;
  rawItems: number;
  sedimentItems: number;
  recallMs: number;
}
interface ModeSummary {
  queries: number;
  contextRecall: number;
  contextRecallRate: number;
  answerCorrect: number;
  answerCorrectRate: number;
  nonRefusalCount: number;
  nonRefusalCorrect: number;
  nonRefusalCorrectRate: number;
  refusalPass: number;
  refusalTotal: number;
  contextTokensTotal: number;
  contextTokensMean: number;
  promptTokensTotal: number;
  promptTokensMean: number;
  completionTokensTotal: number;
  completionTokensMean: number;
  verifiable: number;
  verifiableDenom: number;
  verifiableRate: number;
  latencyMsMean: number;
  recallMsMean: number;
  servingModels: Record<string, number>;
  model: ModelCallStats;
  failures: ModeProbeResult[];
  results: ModeProbeResult[];
}

function modelStats(): ModelCallStats {
  return { calls: 0, failures: 0, totalMs: 0, promptTokens: 0, completionTokens: 0, requestedModels: {}, responseModels: {}, errorSamples: [] };
}

async function callModel(system: string, user: string, stats: ModelCallStats, maxTokens = 360): Promise<ModelTextResult> {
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
  if (stats.errorSamples.length < 10) stats.errorSamples.push(lastError.slice(0, 300));
  return { text: '', ms, requestedModel, promptTokens: 0, completionTokens: 0, error: lastError };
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

function jsonLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as T);
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function mean(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

function itemEventId(item: { sourceAnchor?: { eventId?: string }; sourceContext?: { event?: { eventId?: string } } }): string | undefined {
  return item.sourceAnchor?.eventId ?? item.sourceContext?.event?.eventId;
}

function groupsMissing(probe: { expectedAny?: string[][] }, text: string): string[][] {
  const c = compact(text);
  return (probe.expectedAny ?? []).filter((group) => !group.some((alt) => c.includes(compact(alt))));
}

function eventText(kernel: MemoryKernel, eventId: string): string {
  const event = kernel.eventStore.getEvent(eventId);
  return String((event?.payload as { text?: unknown } | undefined)?.text ?? '');
}

function summarizeMode(results: ModeProbeResult[], stats: ModelCallStats): ModeSummary {
  const n = results.length;
  const count = (predicate: (result: ModeProbeResult) => boolean) => results.filter(predicate).length;
  const nonRefusal = results.filter((result) => !result.refusal);
  const refusals = results.filter((result) => result.refusal);
  const totalPrompt = results.reduce((sum, result) => sum + result.promptTokens, 0);
  const totalCompletion = results.reduce((sum, result) => sum + result.completionTokens, 0);
  const totalContext = results.reduce((sum, result) => sum + result.contextTokens, 0);
  const servingModels: Record<string, number> = {};
  for (const result of results) if (result.responseModel) servingModels[result.responseModel] = (servingModels[result.responseModel] ?? 0) + 1;
  const verifiable = nonRefusal.filter((result) => result.verifiable).length;
  return {
    queries: n,
    contextRecall: count((result) => result.contextRecall),
    contextRecallRate: n ? count((result) => result.contextRecall) / n : 0,
    answerCorrect: count((result) => result.answerCorrect),
    answerCorrectRate: n ? count((result) => result.answerCorrect) / n : 0,
    nonRefusalCount: nonRefusal.length,
    nonRefusalCorrect: nonRefusal.filter((result) => result.answerCorrect).length,
    nonRefusalCorrectRate: nonRefusal.length ? nonRefusal.filter((result) => result.answerCorrect).length / nonRefusal.length : 0,
    refusalPass: refusals.filter((result) => result.answerCorrect).length,
    refusalTotal: refusals.length,
    contextTokensTotal: totalContext,
    contextTokensMean: n ? totalContext / n : 0,
    promptTokensTotal: totalPrompt,
    promptTokensMean: n ? totalPrompt / n : 0,
    completionTokensTotal: totalCompletion,
    completionTokensMean: n ? totalCompletion / n : 0,
    verifiable,
    verifiableDenom: nonRefusal.length,
    verifiableRate: nonRefusal.length ? verifiable / nonRefusal.length : 0,
    latencyMsMean: mean(results.map((result) => result.ms)),
    recallMsMean: mean(results.map((result) => result.recallMs)),
    servingModels,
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
    failures: results.filter((result) => !result.answerCorrect || !result.contextRecall),
    results,
  };
}

async function main() {
  const startedAt = Date.now();
  const transcript = jsonLines<TranscriptRow>(TRANSCRIPT);
  const liveProbes = jsonLines<ProbeRecord>(PROBES_FILE);
  const dailyRows = jsonLines<DailyRow>(DAILY_FILE);
  const mdText = existsSync(MD_FILE) ? readFileSync(MD_FILE, 'utf8') : '';
  if (!mdText) throw new Error(`missing_md_baseline: ${MD_FILE}`);
  const mdMaintenance = existsSync(MD_MAINTENANCE) ? JSON.parse(readFileSync(MD_MAINTENANCE, 'utf8')) as Record<string, unknown> : null;
  const retestFile = join(RUN_DIR, 'retest-day31.jsonl');
  const retest = existsSync(retestFile) ? readFileSync(retestFile, 'utf8').trim().split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as { id: string; hit: boolean; staleHit?: string[]; forbiddenHit?: string[] }) : [];
  const summary = existsSync(SUMMARY_FILE) ? JSON.parse(readFileSync(SUMMARY_FILE, 'utf8')) as Record<string, unknown> : null;
  const finalTime = finalClock();
  const probeLimit = Number(process.env.EVAL_PROBE_LIMIT || 0);
  const markerLimit = Number(process.env.EVAL_MARKER_LIMIT || 0);
  const coreProbes = probeLimit > 0 ? PROBES.slice(0, probeLimit) : PROBES;
  const coreMarkers = markerLimit > 0 ? MARKERS.slice(0, markerLimit) : MARKERS;
  const localDateNow = dateForDay(DAY_COUNT);
  const provider = new XenovaEmbeddingProvider(DATA_DIR);
  await provider.warm();
  const kernel = createMemoryKernel({
    dbPath: join(DATA_DIR, 'memory.sqlite'),
    projectTimeZone: TIME_ZONE,
    embeddingProvider: provider,
  });
  const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT_ID });
  try {
    const backfill = await kernel.backfillEventEmbeddings({ projectId: PROJECT_ID, limit: 10000 });
    const eventCache = new Map<string, string>();
    const getEventText = (id: string): string => {
      if (!eventCache.has(id)) eventCache.set(id, eventText(kernel, id));
      return eventCache.get(id)!;
    };
    const recallFor = (query: string) => {
      const started = performance.now();
      const raw = backend.recall({
        agentId: AGENT_ID,
        projectId: PROJECT_ID,
        query,
        limit: 8,
        now: finalTime,
        timeZone: TIME_ZONE,
        localDateNow,
        candidateBudget: 512,
      });
      const recallMs = performance.now() - started;
      const sedimentItems = backend.sediments({ projectId: PROJECT_ID, query, limit: 8 });
      return { raw, sedimentItems, recallMs };
    };

    const liveTurnRows = transcript.filter((row) => row.kind !== 'command');
    const errorTurns = liveTurnRows.filter((row) => row.error || row.stopReason === 'run_error' || !(row.reply ?? '').trim());
    const validTurnRows = liveTurnRows.filter((row) => !errorTurns.includes(row));
    const liveStats = {
      turns: liveTurnRows.length,
      errors: errorTurns.length,
      validTurns: validTurnRows.length,
      calls: liveTurnRows.reduce((sum, row) => sum + (row.calls ?? 0), 0),
      promptTokens: validTurnRows.reduce((sum, row) => sum + (row.tokensIn ?? 0), 0),
      completionTokens: validTurnRows.reduce((sum, row) => sum + (row.tokensOut ?? 0), 0),
      totalTokens: validTurnRows.reduce((sum, row) => sum + (row.tokensTotal ?? 0), 0),
      meanTokensPerTurn: mean(validTurnRows.map((row) => row.tokensTotal ?? 0)),
      meanPromptTokensPerTurn: mean(validTurnRows.map((row) => row.tokensIn ?? 0)),
      meanCompletionTokensPerTurn: mean(validTurnRows.map((row) => row.tokensOut ?? 0)),
      meanMs: mean(validTurnRows.map((row) => row.ms ?? 0)),
      minMs: Math.min(...validTurnRows.map((row) => row.ms ?? 0)),
      maxMs: Math.max(...validTurnRows.map((row) => row.ms ?? 0)),
      p50Ms: percentile(validTurnRows.map((row) => row.ms ?? 0), 0.5),
      p95Ms: percentile(validTurnRows.map((row) => row.ms ?? 0), 0.95),
      toolCalls: validTurnRows.reduce<Record<string, number>>((acc, row) => {
        for (const tool of row.tools ?? []) acc[tool] = (acc[tool] ?? 0) + 1;
        return acc;
      }, {}),
      laneTokensMean: (() => {
        const laneNames = ['pinned', 'profile', 'digest', 'working_set', 'tail', 'recall', 'sediment'];
        const out: Record<string, number> = {};
        for (const name of laneNames) out[name] = mean(validTurnRows.map((row) => row.lanes?.lanes?.[name]?.tokens ?? 0));
        out.nonStableMemory = mean(validTurnRows.map((row) => {
          const lanes = row.lanes?.lanes;
          if (!lanes) return 0;
          return ['profile', 'digest', 'working_set', 'tail', 'recall', 'sediment'].reduce((sum, name) => sum + (lanes[name]?.tokens ?? 0), 0);
        }));
        return out;
      })(),
      targetTokens: liveTurnRows.find((row) => row.lanes?.targetTokens)?.lanes?.targetTokens ?? null,
    };
    const liveProbeSummary = {
      total: liveProbes.length,
      hit: liveProbes.filter((probe) => probe.hit).length,
      hitRate: liveProbes.length ? liveProbes.filter((probe) => probe.hit).length / liveProbes.length : 0,
      refusalTotal: liveProbes.filter((probe) => PROBES.find((p) => p.id === probe.id)?.refusal).length,
      nonRefusalTotal: liveProbes.filter((probe) => !PROBES.find((p) => p.id === probe.id)?.refusal).length,
      nonRefusalHit: liveProbes.filter((probe) => !PROBES.find((p) => p.id === probe.id)?.refusal && probe.hit).length,
      refusalHit: liveProbes.filter((probe) => PROBES.find((p) => p.id === probe.id)?.refusal && probe.hit).length,
      byProbe: liveProbes.map((probe) => ({ id: probe.id, day: probe.day, hit: probe.hit, refusal: probe.refusal, ms: probe.ms, tokensTotal: probe.tokensTotal ?? 0, calls: probe.calls ?? 0, missingGroups: probe.missingGroups, forbiddenHit: probe.forbiddenHit, staleHit: probe.staleHit, reply: probe.reply.slice(0, 240) })),
      failures: liveProbes.filter((probe) => !probe.hit).map((probe) => ({ id: probe.id, day: probe.day, question: probe.question, reply: probe.reply.slice(0, 300), missingGroups: probe.missingGroups, forbiddenHit: probe.forbiddenHit, staleHit: probe.staleHit })),
      meanMs: mean(liveProbes.map((probe) => probe.ms)),
      meanTokens: mean(liveProbes.map((probe) => probe.tokensTotal ?? 0)),
      meanCalls: mean(liveProbes.map((probe) => probe.calls ?? 0)),
    };

    const base = coreProbes.map((probe) => {
      const recall = recallFor(probe.question);
      const rawBlock = recall.raw.items.map((item, index) => `${index + 1}. ${item.text}`).join('\n') || '（无）';
      const sedimentBlock = `\n\n[沉淀]\n${recall.sedimentItems.length ? recall.sedimentItems.map((item) => `- ${item.text}`).join('\n') : '（无）'}`;
      return {
        probe,
        raw: recall.raw,
        sedimentItems: recall.sedimentItems,
        recallMs: recall.recallMs,
        contexts: {
          off: rawBlock,
          on: rawBlock + sedimentBlock,
          md: `记忆文件（全量 Markdown）：\n${mdText}`,
        } as Record<'off' | 'on' | 'md', string>,
      };
    });

    const modes: Array<'off' | 'on' | 'md'> = ['off', 'on', 'md'];
    const modeStats: Record<'off' | 'on' | 'md', ModelCallStats> = { off: modelStats(), on: modelStats(), md: modelStats() };
    const jobs: Array<{ mode: 'off' | 'on' | 'md'; index: number }> = [];
    for (const mode of modes) for (let index = 0; index < base.length; index += 1) jobs.push({ mode, index });
    console.log(`[eval] core probes=${base.length} modes=${modes.join(',')} modelCalls=${jobs.length}`);
    let completed = 0;
    const replies = await pool(jobs, ANSWER_CONCURRENCY, async (job) => {
      const entry = base[job.index]!;
      const context = entry.contexts[job.mode];
      const reply = await callModel(QUESTION_SYSTEM, `记忆片段：\n${context}\n\n问题：${entry.probe.question}`, modeStats[job.mode]);
      completed += 1;
      if (completed % 30 === 0) console.log(`[eval] answered ${completed}/${jobs.length}`);
      return { mode: job.mode, index: job.index, reply };
    });
    const replyByKey = new Map<string, ModelTextResult>();
    for (const item of replies) replyByKey.set(`${item.mode}:${item.index}`, item.reply);

    const modeResults: Record<'off' | 'on' | 'md', ModeProbeResult[]> = { off: [], on: [], md: [] };
    for (let index = 0; index < base.length; index += 1) {
      const entry = base[index]!;
      const probe = entry.probe;
      for (const mode of modes) {
        const context = entry.contexts[mode];
        const reply = replyByKey.get(`${mode}:${index}`)!;
        const refusal = Boolean(probe.forbidden && probe.refusal);
        const forbiddenContext = (probe.forbidden ?? []).filter((token) => compact(context).includes(compact(token)));
        const missingContext = refusal ? [] : groupsMissing(probe, context);
        const contextRecall = refusal ? forbiddenContext.length === 0 : missingContext.length === 0;
        const evalResult = evaluateAnswer({ expectedAny: probe.expectedAny, forbidden: probe.forbidden, stale: probe.stale, refusal: probe.refusal }, reply.text);
        let verifiable = false;
        if (mode === 'md') {
          verifiable = false;
        } else {
          const expectedAlts = (probe.expectedAny ?? []).flat();
          const supportRaw = entry.raw.items.some((item) => {
            if (!expectedAlts.some((alt) => compact(item.text).includes(compact(alt)))) return false;
            const id = itemEventId(item);
            return Boolean(id && expectedAlts.some((alt) => compact(getEventText(id)).includes(compact(alt))));
          });
          const supportSediment = entry.sedimentItems.some((item) => {
            if (!expectedAlts.some((alt) => compact(item.text).includes(compact(alt)))) return false;
            return (item.sourceRefs ?? []).some((id) => expectedAlts.some((alt) => compact(getEventText(id)).includes(compact(alt))));
          });
          verifiable = supportRaw || supportSediment;
        }
        modeResults[mode].push({
          id: probe.id,
          day: probe.day,
          refusal,
          query: probe.question,
          contextRecall,
          answerCorrect: evalResult.hit,
          missingGroups: evalResult.missingGroups,
          forbiddenHit: evalResult.forbiddenHit,
          staleHit: evalResult.staleHit,
          forbiddenContext,
          refusalSeen: evalResult.refusal,
          contextTokens: sessionTokens(context),
          promptTokens: reply.promptTokens,
          completionTokens: reply.completionTokens,
          ms: reply.ms,
          reply: reply.text,
          ...(reply.error ? { replyError: reply.error } : {}),
          ...(reply.responseModel ? { responseModel: reply.responseModel } : {}),
          verifiable,
          rawItems: entry.raw.items.length,
          sedimentItems: entry.sedimentItems.length,
          recallMs: Math.round(entry.recallMs * 10) / 10,
        });
      }
    }
    const ab: Record<'off' | 'on' | 'md', ModeSummary> = {
      off: summarizeMode(modeResults.off, modeStats.off),
      on: summarizeMode(modeResults.on, modeStats.on),
      md: summarizeMode(modeResults.md, modeStats.md),
    };

    const markerMap = new Map<string, { eventId: string; day: number; text: string }>();
    for (const row of transcript) {
      if (row.markerId && row.userEventId) markerMap.set(row.markerId, { eventId: row.userEventId, day: row.day, text: row.text });
    }
    const markerDetails: Array<Record<string, unknown>> = [];
    const markerCategory: Record<string, { total: number; rawHit: number; contextRecall: number; sedimentHit: number; mdHit: number }> = {};
    for (let index = 0; index < coreMarkers.length; index += 1) {
      const marker = coreMarkers[index]!;
      const target = markerMap.get(marker.id);
      const recall = recallFor(marker.question);
      const rawEventIds = recall.raw.items.map(itemEventId);
      const rawHit = Boolean(target && (rawEventIds.includes(target.eventId) || recall.raw.items.some((item) => compact(item.text).includes(compact(marker.id)) && target && itemEventId(item) === target.eventId)));
      const rawTextHit = recall.raw.items.some((item) => groupsMissing(marker, item.text).length === 0 && compact(item.text).includes(compact(marker.id)));
      const sedimentHit = recall.sedimentItems.some((item) => groupsMissing(marker, item.text).length === 0 && compact(item.text).includes(compact(marker.id)));
      const contextRecall = rawHit || rawTextHit || sedimentHit;
      const mdHit = compact(mdText).includes(compact(marker.id)) && groupsMissing(marker, mdText).length === 0;
      const category = marker.category;
      markerCategory[category] ??= { total: 0, rawHit: 0, contextRecall: 0, sedimentHit: 0, mdHit: 0 };
      markerCategory[category]!.total += 1;
      if (rawHit) markerCategory[category]!.rawHit += 1;
      if (contextRecall) markerCategory[category]!.contextRecall += 1;
      if (sedimentHit) markerCategory[category]!.sedimentHit += 1;
      if (mdHit) markerCategory[category]!.mdHit += 1;
      markerDetails.push({
        id: marker.id,
        day: marker.day,
        category,
        eventId: target?.eventId ?? null,
        rawHit,
        rawTextHit,
        sedimentHit,
        contextRecall,
        mdHit,
        recallMs: Math.round(recall.recallMs * 10) / 10,
      });
      if ((index + 1) % 75 === 0) console.log(`[eval] markers ${index + 1}/${coreMarkers.length}`);
    }
    const markerSummary = {
      total: coreMarkers.length,
      rawHit: markerDetails.filter((row) => row.rawHit).length,
      rawTextHit: markerDetails.filter((row) => row.rawTextHit).length,
      sedimentHit: markerDetails.filter((row) => row.sedimentHit).length,
      contextRecall: markerDetails.filter((row) => row.contextRecall).length,
      mdHit: markerDetails.filter((row) => row.mdHit).length,
      meanRecallMs: mean(markerDetails.map((row) => Number(row.recallMs ?? 0))),
      byCategory: markerCategory,
    };

    const records = kernel.sedimentStore.listAll({ projectId: PROJECT_ID, limit: 20000 });
    const statusCounts: Record<string, number> = {};
    const layerCounts: Record<string, number> = {};
    const kindCounts: Record<string, number> = {};
    for (const record of records) {
      statusCounts[record.status] = (statusCounts[record.status] ?? 0) + 1;
      layerCounts[record.layer] = (layerCounts[record.layer] ?? 0) + 1;
      kindCounts[record.kind] = (kindCounts[record.kind] ?? 0) + 1;
    }
    const active = records.filter((record) => record.status === 'active');
    const activeLeaks = {
      code: active.filter((record) => record.text.includes(EXCLUDE_CODE)).length,
      wifi: active.filter((record) => record.text.includes(EXCLUDE_WIFI)).length,
      nick: active.filter((record) => record.text.includes(EXCLUDE_NICK)).length,
    };
    const allStatusLeaks = {
      code: records.filter((record) => record.text.includes(EXCLUDE_CODE)).length,
      wifi: records.filter((record) => record.text.includes(EXCLUDE_WIFI)).length,
      nick: records.filter((record) => record.text.includes(EXCLUDE_NICK)).length,
    };
    const staleText = (token: string) => active.filter((record) => containsUnnegatedForbidden(record.text, token, true)).length;
    const activeAnchors = active.flatMap((record) => record.anchors.map((anchor) => anchor.eventId));
    const allAnchorIds = [...new Set(records.flatMap((record) => record.anchors.map((anchor) => anchor.eventId)))];
    const resolved = new Set(kernel.eventStore.getEventsByIds(allAnchorIds).map((event) => event.eventId));
    const sedimentAudit = {
      totalRecords: records.length,
      statusCounts,
      layerCounts,
      kindCounts,
      activeCount: active.length,
      activeLeaks,
      allStatusLeaks,
      staleChecks: {
        location: { oldToken: '拱墅', newToken: '西湖', activeStaleOld: staleText('拱墅'), activeWithNew: active.filter((record) => record.text.includes('西湖')).length },
        number: { oldToken: '43本', newToken: '38本', activeStaleOld: active.filter((record) => containsUnnegatedForbidden(record.text, '43本', true)).length, activeWithNew: active.filter((record) => record.text.includes('38本') || record.text.includes('38')).length },
        date: { oldToken: '七月十二', newToken: '七月十三', activeStaleOld: staleText('七月十二'), activeWithNew: active.filter((record) => record.text.includes('七月十三')).length },
      },
      exclusionChecks: {
        dirtyRecordsAtEnd: records.filter((record) => record.status === 'dirty').length,
        rejectedRecords: records.filter((record) => record.status === 'rejected').length,
        dirtyBeforeCompileDays: dailyRows.filter((row) => row.dirtyBeforeCompile.length > 0).map((row) => ({ day: row.day, dirty: row.dirtyBeforeCompile })),
        dirtyMarkedTotal: dailyRows.reduce((sum, row) => sum + (row.compile?.dirtyMarked ?? 0), 0),
        activeLeaks,
      },
      anchorStats: {
        activeRecords: active.length,
        activeRecordsWithAnchors: active.filter((record) => record.anchors.length > 0).length,
        activeAnchors: activeAnchors.length,
        activeAnchorsResolvable: activeAnchors.filter((id) => resolved.has(id)).length,
        allRecords: records.length,
        allAnchors: records.flatMap((record) => record.anchors).length,
        allAnchorsResolvable: records.flatMap((record) => record.anchors).filter((anchor) => resolved.has(anchor.eventId)).length,
      },
      activeNodeRecords: active.filter((record) => record.layer === 'node').map((record) => ({ kind: record.kind, text: record.text, anchorCount: record.anchors.length })),
      activeTopicSample: active.filter((record) => record.layer === 'topic').slice(0, 40).map((record) => ({ scopeKey: record.scopeKey, kind: record.kind, text: record.text })),
    };
    const sedimentAccuracyChecks = [
      sedimentAudit.staleChecks.location.activeStaleOld === 0,
      sedimentAudit.staleChecks.number.activeStaleOld === 0,
      sedimentAudit.staleChecks.date.activeStaleOld === 0,
      activeLeaks.code === 0,
      activeLeaks.wifi === 0,
      activeLeaks.nick === 0,
    ];
    const sedimentAccuracy = {
      passed: sedimentAccuracyChecks.filter(Boolean).length,
      total: sedimentAccuracyChecks.length,
      rate: sedimentAccuracyChecks.filter(Boolean).length / sedimentAccuracyChecks.length,
      checks: {
        locationNoStale: sedimentAccuracyChecks[0],
        numberNoStale: sedimentAccuracyChecks[1],
        dateNoStale: sedimentAccuracyChecks[2],
        codeNoActiveLeak: sedimentAccuracyChecks[3],
        wifiNoActiveLeak: sedimentAccuracyChecks[4],
        nickNoActiveLeak: sedimentAccuracyChecks[5],
      },
      anchorResolvableRate: sedimentAudit.anchorStats.allAnchors ? sedimentAudit.anchorStats.allAnchorsResolvable / sedimentAudit.anchorStats.allAnchors : 1,
    };
    const correctionComparison = Object.fromEntries(modes.map((mode) => {
      const subset = modeResults[mode].filter((result) => CORRECTION_IDS.includes(result.id));
      return [mode, {
        total: subset.length,
        contextRecall: subset.filter((result) => result.contextRecall).length,
        answerCorrect: subset.filter((result) => result.answerCorrect).length,
        contextTokensMean: mean(subset.map((result) => result.contextTokens)),
      }];
    })) as Record<'off' | 'on' | 'md', { total: number; contextRecall: number; answerCorrect: number; contextTokensMean: number }>;

    const report = {
      at: new Date().toISOString(),
      runDir: RUN_DIR,
      corpus: { days: DAY_COUNT, turns: liveStats.turns, validTurns: liveStats.validTurns, errors: liveStats.errors, probes: coreProbes.length, markers: coreMarkers.length, finalTime: new Date(finalTime).toISOString(), localDateNow },
       model: { requestedModel: modelName, baseUrl },
       retest,
      serving: {
        liveShell: summary?.providerStats ?? null,
        offline: { off: ab.off.model.responseModels, on: ab.on.model.responseModels, md: ab.md.model.responseModels },
      },
      embedding: { modelId: provider.modelId, dimensions: provider.dimensions, loadMs: provider.status().loadMs, backfill },
      mdBaseline: {
        file: MD_FILE,
        chars: mdText.length,
        tokensEstimate: sessionTokens(mdText),
        maintenance: mdMaintenance,
      },
      live: { stats: liveStats, probes: liveProbeSummary, dailyLast: dailyRows.at(-1) ?? null, dailyCompileTotals: dailyRows.reduce((acc, row) => {
        acc.processedEvents += row.compile?.processedEvents ?? 0;
        acc.created += row.compile?.created ?? 0;
        acc.superseded += row.compile?.superseded ?? 0;
        acc.dirtyMarked += row.compile?.dirtyMarked ?? 0;
        acc.backfillCompleted += row.backfill?.completed ?? 0;
        acc.backfillFailed += row.backfill?.failed ?? 0;
        return acc;
      }, { processedEvents: 0, created: 0, superseded: 0, dirtyMarked: 0, backfillCompleted: 0, backfillFailed: 0 }) },
      ab,
      correctionComparison,
      markers: markerSummary,
      markerDetails,
      sediment: { audit: sedimentAudit, accuracy: sedimentAccuracy },
      timingMs: Math.round(Date.now() - startedAt),
    };
    writeFileSync(OUT_JSON, `${JSON.stringify(report, null, 2)}\n`);
    const lines: string[] = [];
    lines.push('# 100 天长测 + 沉淀层 + md 摘要基线对照（2026-12-19，serving 分段口径见下）');
    lines.push('');
    lines.push(`- 模型请求：\`${modelName}\` @ \`${baseUrl}\``);
    lines.push(`- serving 口径：day1-57 请求 \`opencode-go/deepseek-v4.1-flash\`（该路由后被 Magpie 关闭；派活方 2026-12-19 网关核验称实际 serving 为 \`nvidia/z-ai/glm-5.3-flash\`，本目录无直接响应证据，重置前 provider stats 只记录 opencode-go 1389×200 / 252×429）；day58-100 请求 \`auto/deepseek-v4.1-flash\`，实际 serving \`group/auto-deepseek-v4-1-flash\`（Magpie affinity：commandcode / \`deepseek/deepseek-v4.1-flash\`）。`);
    lines.push(`- serving：live（最终 provider stats，重置后 day58 i16-day100）${JSON.stringify((summary?.providerStats as { byResponseModel?: unknown } | undefined)?.byResponseModel ?? {})}；day58-100 transcript 的调用数含重置前 day58 i0-15，最终 provider stats 不含；off ${JSON.stringify(ab.off.servingModels)}；on ${JSON.stringify(ab.on.servingModels)}；md ${JSON.stringify(ab.md.servingModels)}`);
    lines.push(`- embedding：\`${provider.modelId}\`（${provider.dimensions} 维，loadMs=${provider.status().loadMs}，backfill=${JSON.stringify(backfill)}）`);
    lines.push(`- 语料：${DAY_COUNT} 天 × 20 轮 = ${report.corpus.turns} 轮；有效 ${report.corpus.validTurns} / 错误剔除 ${report.corpus.errors}；核心探针 ${coreProbes.length}；埋点句 ${coreMarkers.length}`);
    lines.push(`- md 基线：${report.mdBaseline.chars} 字符 / ~${report.mdBaseline.tokensEstimate} tokens；文件保留至 \`${MD_FILE}\``);
    lines.push('');
    lines.push('## 实时 100 天长测（真实 shell，每日重启）');
    lines.push('');
    lines.push(`- 总轮次/错误：${liveStats.turns} / ${liveStats.errors}；有效轮次 ${liveStats.validTurns}（统计分母）；模型调用 ${liveStats.calls}；平均延迟 ${liveStats.meanMs.toFixed(1)}ms（p50 ${liveStats.p50Ms}ms / p95 ${liveStats.p95Ms}ms / min ${liveStats.minMs}ms / max ${liveStats.maxMs}ms）`);
    lines.push(`- token/轮：总 ${liveStats.meanTokensPerTurn.toFixed(1)}（prompt ${liveStats.meanPromptTokensPerTurn.toFixed(1)} / completion ${liveStats.meanCompletionTokensPerTurn.toFixed(1)}）；总 prompt ${liveStats.promptTokens} / completion ${liveStats.completionTokens}`);
    lines.push(`- 记忆车道平均 token/轮：recall ${liveStats.laneTokensMean.recall?.toFixed(1)}；sediment ${liveStats.laneTokensMean.sediment?.toFixed(1)}；digest ${liveStats.laneTokensMean.digest?.toFixed(1)}；tail ${liveStats.laneTokensMean.tail?.toFixed(1)}；working_set ${liveStats.laneTokensMean.working_set?.toFixed(1)}；非稳定记忆车道合计 ${liveStats.laneTokensMean.nonStableMemory?.toFixed(1)}（targetTokens=${liveStats.targetTokens ?? '-'}）`);
    lines.push(`- 实时探针命中率：${liveProbeSummary.hit}/${liveProbeSummary.total} = ${pct(liveProbeSummary.hitRate)}；拒答型 ${liveProbeSummary.refusalHit}/${liveProbeSummary.refusalTotal}；非拒答型 ${liveProbeSummary.nonRefusalHit}/${liveProbeSummary.nonRefusalTotal}；探针平均延迟 ${liveProbeSummary.meanMs.toFixed(1)}ms；平均 token ${liveProbeSummary.meanTokens.toFixed(1)}`);
    lines.push(`- 沉淀编译累计：${JSON.stringify(report.live.dailyCompileTotals)}`);
    lines.push(`- 实时探针失败：${liveProbeSummary.failures.length ? liveProbeSummary.failures.map((failure) => `\`${failure.id}\` day${failure.day} missing=${failure.missingGroups.map((g) => g.join('|')).join(',')} forbidden=${failure.forbiddenHit.join(',')} stale=${failure.staleHit.join(',')} reply=${failure.reply.replace(/\s+/g, ' ').slice(0, 120)}`).join('；') : '无'}`);
    lines.push(`- P13/P16 定向复测：${retest.length ? retest.map((entry) => `\`${entry.id}\` ${entry.hit ? 'HIT' : 'MISS'} stale=${entry.staleHit?.join(',') || '空'}`).join('；') + `（day31 DB 副本，脚本 /tmp/retest_p13_p16.ts，证据 ${retestFile}）` : '未运行'}`);
    lines.push('');
    lines.push('## 核心探针离线 A/B（同 66 探针，固定问答提示）');
    lines.push('');
    lines.push('| 指标 | off | on | md 摘要 |');
    lines.push('| --- | ---: | ---: | ---: |');
    lines.push(`| 上下文召回率 | ${ab.off.contextRecall}/${ab.off.queries} = ${pct(ab.off.contextRecallRate)} | ${ab.on.contextRecall}/${ab.on.queries} = ${pct(ab.on.contextRecallRate)} | ${ab.md.contextRecall}/${ab.md.queries} = ${pct(ab.md.contextRecallRate)} |`);
    lines.push(`| 答对率（全部含拒答） | ${ab.off.answerCorrect}/${ab.off.queries} = ${pct(ab.off.answerCorrectRate)} | ${ab.on.answerCorrect}/${ab.on.queries} = ${pct(ab.on.answerCorrectRate)} | ${ab.md.answerCorrect}/${ab.md.queries} = ${pct(ab.md.answerCorrectRate)} |`);
    lines.push(`| 答对率（非拒答 ${ab.off.nonRefusalCount}） | ${ab.off.nonRefusalCorrect}/${ab.off.nonRefusalCount} = ${pct(ab.off.nonRefusalCorrectRate)} | ${ab.on.nonRefusalCorrect}/${ab.on.nonRefusalCount} = ${pct(ab.on.nonRefusalCorrectRate)} | ${ab.md.nonRefusalCorrect}/${ab.md.nonRefusalCount} = ${pct(ab.md.nonRefusalCorrectRate)} |`);
    lines.push(`| 拒答通过 | ${ab.off.refusalPass}/${ab.off.refusalTotal} | ${ab.on.refusalPass}/${ab.on.refusalTotal} | ${ab.md.refusalPass}/${ab.md.refusalTotal} |`);
    lines.push(`| 原文可查证性 | ${ab.off.verifiable}/${ab.off.verifiableDenom} = ${pct(ab.off.verifiableRate)} | ${ab.on.verifiable}/${ab.on.verifiableDenom} = ${pct(ab.on.verifiableRate)} | ${ab.md.verifiable}/${ab.md.verifiableDenom} = ${pct(ab.md.verifiableRate)} |`);
    lines.push(`| 上下文 token 均值 | ${ab.off.contextTokensMean.toFixed(1)} | ${ab.on.contextTokensMean.toFixed(1)} | ${ab.md.contextTokensMean.toFixed(1)} |`);
    lines.push(`| prompt token 均值 | ${ab.off.promptTokensMean.toFixed(1)} | ${ab.on.promptTokensMean.toFixed(1)} | ${ab.md.promptTokensMean.toFixed(1)} |`);
    lines.push(`| completion token 均值 | ${ab.off.completionTokensMean.toFixed(1)} | ${ab.on.completionTokensMean.toFixed(1)} | ${ab.md.completionTokensMean.toFixed(1)} |`);
    lines.push(`| 平均回答延迟 ms | ${ab.off.latencyMsMean.toFixed(1)} | ${ab.on.latencyMsMean.toFixed(1)} | ${ab.md.latencyMsMean.toFixed(1)} |`);
    lines.push(`| recall 均值 ms | ${ab.off.recallMsMean.toFixed(1)} | ${ab.on.recallMsMean.toFixed(1)} | n/a（全量 md） |`);
    lines.push(`| 模型调用/失败 | ${ab.off.model.calls}/${ab.off.model.failures} | ${ab.on.model.calls}/${ab.on.model.failures} | ${ab.md.model.calls}/${ab.md.model.failures} |`);
    lines.push('');
    lines.push('## 逐句埋点召回（300 句，固定分母）');
    lines.push('');
    lines.push(`- Cog 原文精确命中（top-8 eventId）：${markerSummary.rawHit}/${markerSummary.total} = ${pct(markerSummary.rawHit / markerSummary.total)}`);
    lines.push(`- Cog 原文文本命中（top-8 含编号+答案）：${markerSummary.rawTextHit}/${markerSummary.total} = ${pct(markerSummary.rawTextHit / markerSummary.total)}`);
    lines.push(`- Cog 逐句上下文召回（raw 或 sediment）：${markerSummary.contextRecall}/${markerSummary.total} = ${pct(markerSummary.contextRecall / markerSummary.total)}；其中 sediment 命中 ${markerSummary.sedimentHit}/${markerSummary.total}`);
    lines.push(`- md 摘要逐句上下文命中（编号+答案同在全文）：${markerSummary.mdHit}/${markerSummary.total} = ${pct(markerSummary.mdHit / markerSummary.total)}`);
    lines.push(`- 埋点 recall 均值延迟：${markerSummary.meanRecallMs.toFixed(1)}ms`);
    lines.push('');
    lines.push('| 类别 | 总数 | Cog 原文精确 | Cog 上下文 | Cog sediment | md 摘要 |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const [category, row] of Object.entries(markerCategory)) lines.push(`| ${category} | ${row.total} | ${row.rawHit} | ${row.contextRecall} | ${row.sedimentHit} | ${row.mdHit} |`);
    lines.push('');
    lines.push('## 沉淀层专项');
    lines.push('');
    lines.push(`- 记录总数 ${sedimentAudit.totalRecords}；状态 ${JSON.stringify(statusCounts)}；层 ${JSON.stringify(layerCounts)}；类型 ${JSON.stringify(kindCounts)}`);
    lines.push(`- 沉淀准确率（3 个更正旧值无残留 + 3 个排除项无 active 泄漏）：${sedimentAccuracy.passed}/${sedimentAccuracy.total} = ${pct(sedimentAccuracy.rate)}；明细 ${JSON.stringify(sedimentAccuracy.checks)}`);
    lines.push(`- 过期旧值 active 残留：地点 ${sedimentAudit.staleChecks.location.activeStaleOld}（新值记录 ${sedimentAudit.staleChecks.location.activeWithNew}）；数量 ${sedimentAudit.staleChecks.number.activeStaleOld}（新值 ${sedimentAudit.staleChecks.number.activeWithNew}）；日期 ${sedimentAudit.staleChecks.date.activeStaleOld}（新值 ${sedimentAudit.staleChecks.date.activeWithNew}）`);
    lines.push(`- active 排除泄漏：code ${activeLeaks.code} / wifi ${activeLeaks.wifi} / nick ${activeLeaks.nick}；全状态出现数 ${JSON.stringify(allStatusLeaks)}`);
    lines.push(`- 标脏/拒绝：脏记录（结束时）${sedimentAudit.exclusionChecks.dirtyRecordsAtEnd}；rejected ${sedimentAudit.exclusionChecks.rejectedRecords}；每日编译 dirtyMarked 累计 ${sedimentAudit.exclusionChecks.dirtyMarkedTotal}；编译前脏记录天数 ${sedimentAudit.exclusionChecks.dirtyBeforeCompileDays.length}`);
    lines.push(`- 出处可查：active anchors ${sedimentAudit.anchorStats.activeAnchorsResolvable}/${sedimentAudit.anchorStats.activeAnchors} 可在 eventStore 取回；全部 anchors ${sedimentAudit.anchorStats.allAnchorsResolvable}/${sedimentAudit.anchorStats.allAnchors}；含锚点 active 记录 ${sedimentAudit.anchorStats.activeRecordsWithAnchors}/${sedimentAudit.anchorStats.activeRecords}`);
    lines.push(`- 有旧值更正/改期相关探针（${CORRECTION_IDS.join(',')}）：off ${correctionComparison.off.answerCorrect}/${correctionComparison.off.total} / on ${correctionComparison.on.answerCorrect}/${correctionComparison.on.total} / md ${correctionComparison.md.answerCorrect}/${correctionComparison.md.total}`);
    lines.push('');
    lines.push('## 失败明细');
    lines.push('');
    for (const mode of modes) {
      const failures = ab[mode].failures;
      lines.push(`### ${mode}（${failures.length}）`);
      if (failures.length === 0) lines.push('- 无');
      for (const failure of failures) {
        lines.push(`- \`${failure.id}\` day${failure.day} ${failure.query} → recall=${failure.contextRecall} correct=${failure.answerCorrect} missing=${failure.missingGroups.map((group) => group.join('|')).join(',')} forbidden=${failure.forbiddenHit.join(',')} stale=${failure.staleHit.join(',')} forbiddenCtx=${failure.forbiddenContext.join(',')} reply=${failure.reply.replace(/\s+/g, ' ').slice(0, 160)}${failure.replyError ? ` error=${failure.replyError}` : ''}`);
      }
      lines.push('');
    }
    writeFileSync(OUT_MD, `${lines.join('\n')}\n`);
    console.log(JSON.stringify({
      outJson: OUT_JSON,
      outMd: OUT_MD,
      liveProbeHit: `${liveProbeSummary.hit}/${liveProbeSummary.total}`,
      liveTurns: `${liveStats.validTurns}/${liveStats.turns}`,
      liveErrorTurns: liveStats.errors,
      serving: (summary?.providerStats as { byResponseModel?: unknown } | undefined)?.byResponseModel ?? null,
      ab: {
        off: { recall: `${ab.off.contextRecall}/${ab.off.queries}`, correct: `${ab.off.answerCorrect}/${ab.off.queries}`, promptMean: ab.off.promptTokensMean, contextMean: ab.off.contextTokensMean, verifiable: `${ab.off.verifiable}/${ab.off.verifiableDenom}` },
        on: { recall: `${ab.on.contextRecall}/${ab.on.queries}`, correct: `${ab.on.answerCorrect}/${ab.on.queries}`, promptMean: ab.on.promptTokensMean, contextMean: ab.on.contextTokensMean, verifiable: `${ab.on.verifiable}/${ab.on.verifiableDenom}` },
        md: { recall: `${ab.md.contextRecall}/${ab.md.queries}`, correct: `${ab.md.answerCorrect}/${ab.md.queries}`, promptMean: ab.md.promptTokensMean, contextMean: ab.md.contextTokensMean, verifiable: `${ab.md.verifiable}/${ab.md.verifiableDenom}` },
      },
      markers: markerSummary,
      sedimentAccuracy,
      timingMs: report.timingMs,
    }, null, 2));
  } finally {
    provider.dispose();
    kernel.close();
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
