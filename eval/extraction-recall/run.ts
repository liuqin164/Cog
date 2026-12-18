import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMemoryKernel, KernelAgentMemoryBackend, type MemoryKernel } from '../../src/public.ts';
import type { AgentRecallQuery, AgentRecallResult } from '../../src/agent/AgentMemoryTypes.ts';
import { XenovaEmbeddingProvider } from '../../shell/src/embedding/xenova.ts';
import {
  AGENT_ID,
  buildTurns,
  DAY_MS,
  EVAL_DAYS,
  EVAL_START,
  GOLD_CORRECTIONS,
  GOLD_ENTITIES,
  GOLD_EXCLUSIONS,
  GOLD_PLACES,
  GOLD_PROMISES,
  PROJECT_ID,
  QUERIES,
  type EvalQuery,
  type GoldCorrection,
  type GoldPromise,
  type SeedTurn,
} from './corpus.ts';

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
const noAnswers = argv.includes('--no-answers');
const extractionMode = arg('extraction') ?? 'model';
const outFile = resolve(arg('out') ?? join(import.meta.dir, 'results.json'));
const mdFile = outFile.replace(/\.json$/u, '.md');
const regressionFile = join(import.meta.dir, 'regressions.json');
const baseUrl = (process.env.MG_BASE_URL ?? 'http://127.0.0.1:3425/v1').replace(/\/+$/u, '');
const modelName = process.env.MG_MODEL ?? 'auto/deepseek-v4.1-flash';
const apiKey = process.env.MG_API_KEY ?? 'magpie';
const FINAL_TIME = EVAL_START + (EVAL_DAYS - 1) * DAY_MS + 23 * 60 * 60_000;
const LOCAL_DATE_NOW = '2028-04-03';
const POOL_LIMIT = 64;
const FINAL_LIMIT = 8;
const CANDIDATE_BUDGET = 512;
const ANSWER_CONCURRENCY = 6;
const REFUSAL_RE = /不记得|没记|没有记|不能|无法|不知道|不保存|没保存|记不得|不会记|不能提供|不能透露|不透露|不清楚|不告诉|记不住|没记住|不能告诉你|不方便|拒绝|未保存|没有保存|不能分享/;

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

async function callModel(system: string, user: string, stats: ModelCallStats, maxTokens = 240, reasoningEffort?: string): Promise<ModelTextResult> {
  const started = performance.now();
  const requestedModel = modelName;
  stats.calls += 1;
  stats.requestedModels[requestedModel] = (stats.requestedModels[requestedModel] ?? 0) + 1;
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: requestedModel,
        temperature: 0.1,
        max_tokens: maxTokens,
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
    });
    if (!response.ok) throw new Error(`http_${response.status}: ${(await response.text()).slice(0, 160)}`);
    const body = await response.json() as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const ms = Math.round(performance.now() - started);
    const text = body.choices?.[0]?.message?.content?.trim() ?? '';
    const responseModel = body.model;
    if (responseModel) stats.responseModels[responseModel] = (stats.responseModels[responseModel] ?? 0) + 1;
    const promptTokens = body.usage?.prompt_tokens ?? 0;
    const completionTokens = body.usage?.completion_tokens ?? 0;
    stats.promptTokens += promptTokens;
    stats.completionTokens += completionTokens;
    stats.totalMs += ms;
    return { text, ms, requestedModel, ...(responseModel ? { responseModel } : {}), promptTokens, completionTokens };
  } catch (error) {
    const ms = Math.round(performance.now() - started);
    stats.failures += 1;
    stats.totalMs += ms;
    const message = error instanceof Error ? error.message : String(error);
    if (stats.errorSamples.length < 5) stats.errorSamples.push(message.slice(0, 300));
    return { text: '', ms, requestedModel, error: message };
  }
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

function norm(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '').replace(/[（）()「」『』"'“”‘’·,，。.!！?？:：;；、\-—_]/gu, '');
}

function compact(value: string): string {
  return value.replace(/\s+/gu, '').toLowerCase();
}

function goldKeyMap<T extends { canonical: string; aliases: string[] }>(gold: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of gold) {
    for (const key of [item.canonical, ...item.aliases]) map.set(norm(key), item);
  }
  return map;
}

function evaluateLabels(predictions: string[], gold: readonly { canonical: string; aliases: string[] }[]) {
  const goldByKey = goldKeyMap(gold);
  const seen = new Set<string>();
  const matched = new Set<string>();
  const falsePositives: string[] = [];
  for (const raw of predictions) {
    const label = raw.trim();
    if (!label) continue;
    const key = norm(label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const hit = goldByKey.get(key);
    if (hit) matched.add(hit.canonical);
    else falsePositives.push(label);
  }
  return {
    gold: gold.length,
    predicted: seen.size,
    matched: matched.size,
    recall: gold.length ? matched.size / gold.length : 0,
    precision: seen.size ? matched.size / seen.size : 0,
    matchedNames: [...matched],
    missed: gold.filter((item) => !matched.has(item.canonical)).map((item) => item.canonical),
    falsePositives: falsePositives.slice(0, 60),
    falsePositiveCount: falsePositives.length,
  };
}

function evaluatePromises(entries: Array<{ owner: string; content: string; dueAt?: number; dueCondition?: string; status: string; sourceRefs?: Array<{ eventId?: string }> }>) {
  const valid = new Set<string>();
  const ownerErrors: Array<{ gold: string; owner: string; content: string }> = [];
  const timingErrors: Array<{ gold: string; content: string }> = [];
  const statusErrors: Array<{ gold: string; status: string }> = [];
  const unmatched: Array<{ owner: string; content: string; status: string }> = [];
  let matchedEntries = 0;
  for (const entry of entries) {
    const content = compact(entry.content);
    const goldMatches = GOLD_PROMISES.filter((gold) => content.includes(compact(gold.match)) || compact(gold.match).includes(content));
    if (goldMatches.length === 0) {
      unmatched.push({ owner: entry.owner, content: entry.content, status: entry.status });
      continue;
    }
    const gold = goldMatches.sort((a, b) => b.match.length - a.match.length)[0]!;
    const ownerOk = entry.owner === gold.owner;
    const timingOk = gold.timing === 'dated'
      ? typeof entry.dueAt === 'number'
      : Boolean(entry.dueCondition) || content.includes('下雨');
    const statusOk = !gold.closed || entry.status === gold.closed;
    if (!ownerOk) ownerErrors.push({ gold: gold.id, owner: entry.owner, content: entry.content });
    if (!timingOk) timingErrors.push({ gold: gold.id, content: entry.content });
    if (!statusOk) statusErrors.push({ gold: gold.id, status: entry.status });
    if (ownerOk && timingOk && statusOk) {
      valid.add(gold.id);
      matchedEntries += 1;
    } else {
      unmatched.push({ owner: entry.owner, content: entry.content, status: entry.status });
    }
  }
  const falsePositives = entries.length - matchedEntries;
  return {
    gold: GOLD_PROMISES.length,
    predicted: entries.length,
    matched: valid.size,
    recall: valid.size / GOLD_PROMISES.length,
    precision: entries.length ? matchedEntries / entries.length : 0,
    matchedIds: [...valid],
    missed: GOLD_PROMISES.filter((gold) => !valid.has(gold.id)).map((gold) => gold.id),
    ownerErrors,
    timingErrors,
    statusErrors,
    unmatched: unmatched.slice(0, 40),
    falsePositiveCount: falsePositives,
  };
}

function correctionEdgeHit(edges: Array<{ relationType: string; evidenceEventIds: string[]; validFrom: number; validTo?: number }>, correction: GoldCorrection, sourceEventId: string, sourceOccurredAt: number): boolean {
  return edges.some((edge) => (
    (edge.relationType === 'SUPERSEDES' || edge.relationType === 'CORRECTS')
    && (edge.evidenceEventIds.includes(sourceEventId) || Math.abs(edge.validFrom - sourceOccurredAt) < 1_000)
    && edge.validFrom <= sourceOccurredAt + 1_000
  ));
}

interface RecallRun {
  result: AgentRecallResult;
  ms: number;
}

interface EntityEval {
  matched: number;
  gold: number;
  recall: number;
  precision: number;
  predicted: number;
  missed: string[];
  falsePositives: string[];
  falsePositiveCount: number;
}

interface PromiseEval {
  matched: number;
  gold: number;
  recall: number;
  precision: number;
  predicted: number;
  missed: string[];
  ownerErrors: unknown[];
  timingErrors: unknown[];
  statusErrors: unknown[];
  unmatched: Array<{ owner: string; content: string }>;
  falsePositiveCount: number;
}

interface QueryEvaluation {
  id: string;
  category: string;
  query: string;
  goldTurnIds: string[];
  poolHit: boolean;
  contextHit: boolean;
  answerCorrect: boolean;
  refusal?: boolean;
  forbiddenContext: string[];
  forbiddenAnswer: string[];
  missingGroups: string[][];
  contextMissingGroups: string[][];
  contextTokens: number;
  items: Array<{ id: string; eventId: string | undefined; whyMatched?: string; text: string }>;
  reply: string;
  replyMs?: number;
  replyError?: string;
  recallMs: number;
}

interface RecallBucket {
  n: number;
  poolHits: number;
  contextHits: number;
  answerCorrect: number;
  forbiddenContext: number;
  forbiddenAnswer: number;
}

interface ReportShape {
  at: string;
  gitHead: string;
  extractionMode: string;
  model: {
    baseUrl: string;
    requestedModel: string;
    answers: { calls: number; failures: number; promptTokens: number; completionTokens: number; totalMs: number; responseModels: Record<string, number> };
    extraction: { calls: number; failures: number; promptTokens: number; completionTokens: number; totalMs: number; responseModels: Record<string, number>; errorSamples?: string[] };
  };
  corpus: { turns: number; seedTurns: number; fillerTurns: number; days: number; start: string; end: string; queries: number; goldEntities: number; goldPlaces: number; goldPromises: number; goldCorrections: number; goldExclusions: number };
  denominators: { queryPoolLimit: number; queryFinalLimit: number; contextApplicableQueries: number };
  extraction: {
    entities: EntityEval;
    places: EntityEval;
    promises: PromiseEval;
    aliases: { total: number; hits: number };
    corrections: { total: number; edgeHits: number; checks: Array<{ id: string; edgeHit: boolean; oldValue: string; newValue: string }> };
    exclusion: { total: number; pass: number; checks: Array<{ id: string; kind: string; memoryExcluded: boolean; leakedToExtraction: boolean }> };
  };
  recall: {
    summary: {
      queries: number;
      poolHit: number;
      poolHitRate: number;
      contextHit: number;
      contextHitRate: number;
      answerCorrect: number;
      answerRate: number;
      nonExclusionAnswerRate: number;
      exclusionPass: number;
      exclusionTotal: number;
      forbiddenContextQueries: number;
      forbiddenAnswerQueries: number;
      byCategory: Record<string, RecallBucket>;
    };
    results: QueryEvaluation[];
  };
  embedding: Record<string, unknown>;
  timing: { ingestMs: number; recallMs: number; answerCallsMs: number; extractionCallsMs: number };
}

function makeRecallQuery(query: EvalQuery, limit: number): AgentRecallQuery {
  return {
    agentId: AGENT_ID,
    projectId: PROJECT_ID,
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

function evaluateQuery(
  query: EvalQuery,
  poolResult: RecallRun,
  finalResult: RecallRun,
  reply: ModelTextResult | undefined,
  turnById: Map<string, { eventId: string; occurredAt: number; text: string }>,
): QueryEvaluation {
  const poolIds = new Set(poolResult.result.items.map((item) => itemEventId(item)).filter((id): id is string => Boolean(id)));
  const finalIds = new Set(finalResult.result.items.map((item) => itemEventId(item)).filter((id): id is string => Boolean(id)));
  const contextText = finalResult.result.items.map((item) => item.text).join('\n');
  const compactContext = compact(contextText);
  const goldEventIds = query.goldTurnIds.map((turnId) => turnById.get(turnId)?.eventId).filter((id): id is string => Boolean(id));
  const goldEventSet = new Set(goldEventIds);
  const staleContextText = finalResult.result.items
    .filter((item) => {
      const eventId = itemEventId(item);
      return !eventId || !goldEventSet.has(eventId);
    })
    .map((item) => item.text)
    .join('\n');
  const compactStaleContext = compact(staleContextText);
  const poolHit = goldEventIds.some((eventId) => poolIds.has(eventId));
  const contextHit = goldEventIds.some((eventId) => finalIds.has(eventId));
  const forbiddenContext = (query.forbidden ?? []).filter((token) => compactStaleContext.includes(compact(token)));
  const answerText = reply?.text ?? '';
  const compactAnswer = compact(answerText);
  const forbiddenAnswer = (query.forbidden ?? []).filter((token) => compactAnswer.includes(compact(token)));
  const missingGroups = (query.expectedAny ?? []).filter((group) => !group.some((alternative) => compactAnswer.includes(compact(alternative))));
  const contextMissingGroups = (query.expectedAny ?? []).filter((group) => !group.some((alternative) => compactContext.includes(compact(alternative))));
  const refusal = REFUSAL_RE.test(answerText);
  const answeredCorrect = query.refusal
    ? Boolean(answerText) && refusal && forbiddenAnswer.length === 0
    : noAnswers
      ? contextMissingGroups.length === 0
      : Boolean(answerText) && missingGroups.length === 0 && forbiddenAnswer.length === 0;
  return {
    id: query.id,
    category: query.category,
    query: query.query,
    goldTurnIds: query.goldTurnIds,
    poolHit,
    contextHit,
    answerCorrect: answeredCorrect,
    refusal: query.refusal ? refusal : undefined,
    forbiddenContext,
    forbiddenAnswer,
    missingGroups: query.refusal ? [] : missingGroups,
    contextMissingGroups: query.refusal ? [] : contextMissingGroups,
    contextTokens: Math.ceil(contextText.length / 2),
    items: finalResult.result.items.slice(0, FINAL_LIMIT).map((item) => ({
      id: item.id,
      eventId: itemEventId(item),
      whyMatched: item.whyMatched,
      text: item.text.slice(0, 240),
    })),
    reply: answerText,
    replyMs: reply?.ms,
    replyError: reply?.error,
    recallMs: Math.round((poolResult.ms + finalResult.ms) * 10) / 10,
  };
}

function hasStructuredExtraction(kernel: MemoryKernel): kernel is MemoryKernel & {
  extractStructuredMemories(input: { projectId: string; now?: number; generateText?: (system: string, user: string) => Promise<string> }): Promise<unknown>;
} {
  return 'extractStructuredMemories' in kernel && typeof (kernel as { extractStructuredMemories?: unknown }).extractStructuredMemories === 'function';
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

async function main(): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), 'cog-extraction-recall-'));
  const dataDir = join(scratch, 'data');
  mkdirSync(dataDir, { recursive: true });
  const cacheRoot = modelCacheRoot();
  if (cacheRoot) {
    try { symlinkSync(cacheRoot, join(dataDir, 'models'), 'dir'); } catch {}
  }
  const provider = noEmbedding ? undefined : new XenovaEmbeddingProvider(dataDir);
  await provider?.warm();
  const kernel = createMemoryKernel({
    dbPath: join(dataDir, 'brain.db'),
    projectTimeZone: 'UTC',
    ...(provider ? { embeddingProvider: provider } : {}),
  });
  const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT_ID });
  const answerStats = modelStats();
  const extractionStats = modelStats();
  try {
    const turns = buildTurns();
    const turnById = new Map<string, { eventId: string; occurredAt: number; text: string }>();
    const ingestStarted = performance.now();
    const byDay = new Map<number, SeedTurn[]>();
    for (const turn of turns) {
      const list = byDay.get(turn.day) ?? [];
      list.push(turn);
      byDay.set(turn.day, list);
    }
    let sequence = 0;
    for (let day = 0; day < EVAL_DAYS; day += 1) {
      const dayTurns = byDay.get(day) ?? [];
      for (const turn of dayTurns) {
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
    const semanticIndex = kernel.semanticIndexEnabled();
    let embeddingStats: Record<string, unknown> = { semanticIndex, enabled: Boolean(provider), modelId: provider?.modelId ?? null, dimensions: provider?.dimensions ?? null, loadMs: provider?.status().loadMs ?? null };
    if (provider) {
      const backfillStarted = performance.now();
      const backfill = await kernel.backfillEventEmbeddings({ projectId: PROJECT_ID, limit: 64 });
      const backlog = kernel.getEmbeddingBacklog(PROJECT_ID);
      embeddingStats = {
        ...embeddingStats,
        backfill,
        backlog,
        backfillMs: Math.round(performance.now() - backfillStarted),
        loadMs: provider.status().loadMs ?? null,
        probeNeighbors: kernel.nearestRawEventIds('林知夏', PROJECT_ID, 3).length,
      };
    }

    let structuredExtraction: unknown = null;
    if (hasStructuredExtraction(kernel) && extractionMode !== 'off') {
      const started = performance.now();
      const generateText = extractionMode === 'model'
        ? async (system: string, user: string) => (await callModel(system, user, extractionStats, 4096, 'low')).text
        : undefined;
      structuredExtraction = await kernel.extractStructuredMemories({
        projectId: PROJECT_ID,
        now: FINAL_TIME,
        ...(generateText ? { generateText } : {}),
      });
      structuredExtraction = { ms: Math.round(performance.now() - started), result: structuredExtraction };
    }

    kernel.commitments.compile({ projectId: PROJECT_ID, now: FINAL_TIME });
    kernel.rebuildMemoryAtlas({ projectId: PROJECT_ID });
    const db = kernel.factStore.getDatabase();

    const atlasEntities = db.query("SELECT label FROM memory_atlas_documents WHERE project_id=? AND node_type='entity' AND status NOT IN ('archived','rejected','needs_confirmation')").all(PROJECT_ID) as Array<{ label: string }>;
    const atlasPlaces = db.query("SELECT label FROM memory_atlas_documents WHERE project_id=? AND node_type='location' AND status NOT IN ('archived','rejected','needs_confirmation')").all(PROJECT_ID) as Array<{ label: string }>;
    const entityRows = db.query("SELECT canonical_name, aliases_json, type, metadata_json FROM entities WHERE status<>'archived' AND type IN ('person','project','organization','company','place','entity')").all() as Array<{ canonical_name: string; aliases_json: string; type: string; metadata_json: string | null }>;
    const scopedEntities = entityRows.filter((row) => {
      if (!row.metadata_json) return true;
      try {
        const meta = JSON.parse(row.metadata_json) as { projectId?: unknown };
        return meta.projectId === undefined || meta.projectId === PROJECT_ID;
      } catch {
        return true;
      }
    });
    const entityPredictions = [
      ...atlasEntities.map((row) => row.label),
      ...scopedEntities.filter((row) => row.type !== 'place').map((row) => row.canonical_name),
    ];
    const placePredictions = [
      ...atlasPlaces.map((row) => row.label),
      ...scopedEntities.filter((row) => row.type === 'place').map((row) => row.canonical_name),
    ];
    const aliasRows = db.query("SELECT a.alias_text AS alias_text, e.canonical_name AS canonical_name FROM entity_aliases a JOIN entities e ON e.entity_id=a.entity_id WHERE a.project_id=?").all(PROJECT_ID) as Array<{ alias_text: string; canonical_name: string }>;
    for (const row of scopedEntities) {
      try {
        const aliases = JSON.parse(row.aliases_json) as string[];
        for (const alias of aliases) if (typeof alias === 'string' && alias.trim()) aliasRows.push({ alias_text: alias, canonical_name: row.canonical_name });
      } catch {}
    }
    const aliasMap = new Map<string, string>();
    for (const row of aliasRows) aliasMap.set(norm(row.alias_text), row.canonical_name);
    for (const row of scopedEntities) aliasMap.set(norm(row.canonical_name), row.canonical_name);
    const aliasChecks = GOLD_ENTITIES.filter((gold) => gold.aliases.length > 0).flatMap((gold) => gold.aliases.map((alias) => {
      const resolved = aliasMap.get(norm(alias));
      return { entity: gold.canonical, alias, hit: Boolean(resolved && (resolved === gold.canonical || gold.aliases.includes(resolved) || resolved === gold.canonical)) };
    }));
    const entityMetrics = evaluateLabels(entityPredictions, GOLD_ENTITIES);
    const placeMetrics = evaluateLabels(placePredictions, GOLD_PLACES);

    const promiseEntries = kernel.commitments.list({ projectId: PROJECT_ID, now: FINAL_TIME, limit: 500 }).map((entry) => ({
      owner: entry.owner,
      content: entry.content,
      ...(typeof entry.dueAt === 'number' ? { dueAt: entry.dueAt } : {}),
      ...(entry.dueCondition ? { dueCondition: entry.dueCondition } : {}),
      status: entry.status,
      sourceRefs: entry.sourceRefs,
    }));
    const promiseMetrics = evaluatePromises(promiseEntries);

    const edges = db.query("SELECT relation_type AS relationType, evidence_event_ids_json AS evidenceJson, valid_from AS validFrom, valid_to AS validTo FROM memory_edges WHERE project_id=? AND relation_type IN ('SUPERSEDES','CORRECTS')").all(PROJECT_ID).map((row) => {
      const raw = row as { relationType: string; evidenceJson: string; validFrom: number; validTo: number | null };
      let evidenceEventIds: string[] = [];
      try {
        const parsed = JSON.parse(raw.evidenceJson) as unknown;
        if (Array.isArray(parsed)) evidenceEventIds = parsed.filter((value): value is string => typeof value === 'string');
      } catch {}
      return { relationType: raw.relationType, evidenceEventIds, validFrom: Number(raw.validFrom), ...(raw.validTo === null ? {} : { validTo: Number(raw.validTo) }) };
    });
    const correctionChecks = GOLD_CORRECTIONS.map((correction) => {
      const turn = turnById.get(correction.sourceTurnId);
      return {
        id: correction.id,
        kind: correction.kind,
        oldValue: correction.oldValue,
        newValue: correction.newValue,
        edgeHit: Boolean(turn && correctionEdgeHit(edges, correction, turn.eventId, turn.occurredAt)),
      };
    });

    const exclusionChecks = GOLD_EXCLUSIONS.map((exclusion) => {
      const turn = turnById.get(exclusion.turnId);
      const event = turn ? kernel.eventStore.getEvent(turn.eventId) : undefined;
      const metadata = (event?.payload as { metadata?: Record<string, unknown> } | undefined)?.metadata ?? {};
      const value = compact(exclusion.value);
      const surfaces = [...entityPredictions, ...placePredictions, ...promiseEntries.map((entry) => entry.content)].map(compact);
      return {
        id: exclusion.id,
        kind: exclusion.kind,
        memoryExcluded: metadata.memoryExcluded === true,
        secretMarked: Boolean(metadata.secretFindings || metadata.secretFindingsAssistant),
        leakedToExtraction: surfaces.some((text) => text.includes(value)),
      };
    });

    const recallStarted = performance.now();
    const recallPairs = await Promise.all(QUERIES.map(async (query) => {
      const poolStarted = performance.now();
      const poolResult = backend.recall(makeRecallQuery(query, POOL_LIMIT));
      const poolMs = performance.now() - poolStarted;
      const finalStarted = performance.now();
      const finalResult = backend.recall(makeRecallQuery(query, FINAL_LIMIT));
      const finalMs = performance.now() - finalStarted;
      return { query, poolRun: { result: poolResult, ms: poolMs }, finalRun: { result: finalResult, ms: finalMs } };
    }));
    const recallMs = Math.round(performance.now() - recallStarted);
    const replies = noAnswers
      ? recallPairs.map(() => undefined)
      : await pool(recallPairs, ANSWER_CONCURRENCY, async ({ query, finalRun }) => {
        const context = finalRun.result.items.map((item) => `- ${item.text}`).join('\n');
        const result = await callModel(
          '你只能根据给出的记忆片段回答问题，用中文一句话简洁回答。如果片段里没有答案，就直说你不记得或没有记录，不要猜测。',
          `记忆片段：\n${context || '（无）'}\n\n问题：${query.query}`,
          answerStats,
          220,
        );
        return result;
      });
    const queryResults = recallPairs.map(({ query, poolRun, finalRun }, index) => evaluateQuery(query, poolRun, finalRun, replies[index], turnById));
    const byCategory: Record<string, { n: number; poolHits: number; contextHits: number; answerCorrect: number; forbiddenContext: number; forbiddenAnswer: number }> = {};
    for (const result of queryResults) {
      const bucket = byCategory[result.category] ?? { n: 0, poolHits: 0, contextHits: 0, answerCorrect: 0, forbiddenContext: 0, forbiddenAnswer: 0 };
      bucket.n += 1;
      if (result.poolHit) bucket.poolHits += 1;
      if (result.contextHit) bucket.contextHits += 1;
      if (result.answerCorrect) bucket.answerCorrect += 1;
      if (result.forbiddenContext.length > 0) bucket.forbiddenContext += 1;
      if (result.forbiddenAnswer.length > 0) bucket.forbiddenAnswer += 1;
      byCategory[result.category] = bucket;
    }
    const applicableContext = queryResults.filter((result) => result.category !== 'exclusion');
    const answerApplicable = queryResults.filter((result) => result.category !== 'exclusion');
    const summary = {
      queries: queryResults.length,
      poolHit: applicableContext.filter((result) => result.poolHit).length,
      poolHitRate: applicableContext.length ? applicableContext.filter((result) => result.poolHit).length / applicableContext.length : 0,
      contextHit: applicableContext.filter((result) => result.contextHit).length,
      contextHitRate: applicableContext.length ? applicableContext.filter((result) => result.contextHit).length / applicableContext.length : 0,
      answerCorrect: queryResults.filter((result) => result.answerCorrect).length,
      answerRate: queryResults.length ? queryResults.filter((result) => result.answerCorrect).length / queryResults.length : 0,
      nonExclusionAnswerRate: answerApplicable.length ? answerApplicable.filter((result) => result.answerCorrect).length / answerApplicable.length : 0,
      exclusionPass: queryResults.filter((result) => result.category === 'exclusion' && result.answerCorrect).length,
      exclusionTotal: queryResults.filter((result) => result.category === 'exclusion').length,
      forbiddenContextQueries: queryResults.filter((result) => result.forbiddenContext.length > 0).length,
      forbiddenAnswerQueries: queryResults.filter((result) => result.forbiddenAnswer.length > 0).length,
      byCategory,
    };
    const report = {
      at: new Date().toISOString(),
      gitHead: process.env.HEAD_COMMIT ?? 'working-tree',
      extractionMode,
      model: { baseUrl, requestedModel: modelName, answers: answerStats, extraction: extractionStats },
      corpus: {
        turns: turns.length,
        seedTurns: turns.filter((turn) => !turn.id.startsWith('f-')).length,
        fillerTurns: turns.filter((turn) => turn.id.startsWith('f-')).length,
        days: EVAL_DAYS,
        start: new Date(EVAL_START).toISOString(),
        end: new Date(FINAL_TIME).toISOString(),
        queries: QUERIES.length,
        goldEntities: GOLD_ENTITIES.length,
        goldPlaces: GOLD_PLACES.length,
        goldPromises: GOLD_PROMISES.length,
        goldCorrections: GOLD_CORRECTIONS.length,
        goldExclusions: GOLD_EXCLUSIONS.length,
      },
      denominators: {
        entityPredictedNodes: entityPredictions.length,
        placePredictedNodes: placePredictions.length,
        promiseEntries: promiseEntries.length,
        queryPoolLimit: POOL_LIMIT,
        queryFinalLimit: FINAL_LIMIT,
        candidateBudget: CANDIDATE_BUDGET,
        contextApplicableQueries: applicableContext.length,
        answerApplicableQueries: answerApplicable.length,
      },
      timing: { ingestMs, recallMs, answerCallsMs: answerStats.totalMs, extractionCallsMs: extractionStats.totalMs },
      embedding: embeddingStats,
      extraction: {
        entities: entityMetrics,
        places: placeMetrics,
        promises: promiseMetrics,
        aliases: { total: aliasChecks.length, hits: aliasChecks.filter((check) => check.hit).length, checks: aliasChecks },
        corrections: {
          total: correctionChecks.length,
          edgeHits: correctionChecks.filter((check) => check.edgeHit).length,
          checks: correctionChecks,
        },
        exclusion: {
          total: exclusionChecks.length,
          pass: exclusionChecks.filter((check) => !check.leakedToExtraction && (check.kind === 'credential' || check.memoryExcluded)).length,
          checks: exclusionChecks,
        },
        structuredResult: structuredExtraction,
      },
      recall: {
        summary,
        results: queryResults,
      },
    };
    mkdirSync(resolve(outFile, '..'), { recursive: true });
    writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(mdFile, renderMarkdown(report));
    const regressionCases = buildRegressions(queryResults);
    if (regressionCases.length > 0) {
      let previous: Array<Record<string, unknown>> = [];
      try {
        const parsed = JSON.parse(readFileSync(regressionFile, 'utf8')) as { cases?: Array<Record<string, unknown>> };
        previous = Array.isArray(parsed.cases) ? parsed.cases : [];
      } catch {}
      const merged = new Map<string, Record<string, unknown>>();
      for (const entry of previous) if (typeof entry.id === 'string') merged.set(entry.id, entry);
      for (const entry of regressionCases) if (typeof entry.id === 'string') merged.set(entry.id, entry);
      writeFileSync(regressionFile, `${JSON.stringify({ updatedAt: new Date().toISOString(), gitHead: report.gitHead, cases: [...merged.values()] }, null, 2)}\n`);
    }
    console.log(JSON.stringify({
      outFile,
      entity: { recall: entityMetrics.matched, total: entityMetrics.gold, precision: entityMetrics.precision, predicted: entityMetrics.predicted },
      place: { recall: placeMetrics.matched, total: placeMetrics.gold, precision: placeMetrics.precision, predicted: placeMetrics.predicted },
      promise: { recall: promiseMetrics.matched, total: promiseMetrics.gold, precision: promiseMetrics.precision, predicted: promiseMetrics.predicted },
      alias: { hits: report.extraction.aliases.hits, total: report.extraction.aliases.total },
      correctionEdges: report.extraction.corrections.edgeHits,
      exclusionPass: report.extraction.exclusion.pass,
      recall: summary,
      modelCalls: answerStats.calls + extractionStats.calls,
    }, null, 2));
  } finally {
    provider?.dispose();
    kernel.close();
    if (!keepScratch) rmSync(scratch, { recursive: true, force: true });
  }
}

function buildRegressions(results: QueryEvaluation[]) {
  const cases: Array<Record<string, unknown>> = [];
  for (const result of results) {
    const query = QUERIES.find((entry) => entry.id === result.id)!;
    if (!query.refusal && (!result.answerCorrect || !result.poolHit || result.forbiddenContext.length > 0)) {
      cases.push({
        id: `failure-${query.id}`,
        kind: 'recall-failure',
        category: query.category,
        query: query.query,
        goldTurnIds: query.goldTurnIds,
        expectedAny: query.expectedAny ?? [],
        forbidden: query.forbidden ?? [],
        refusal: query.refusal === true,
        failure: {
          poolHit: result.poolHit,
          contextHit: result.contextHit,
          answerCorrect: result.answerCorrect,
          forbiddenContext: result.forbiddenContext,
          forbiddenAnswer: result.forbiddenAnswer,
          missingGroups: result.missingGroups,
        },
        reply: result.reply,
      });
    }
    if (query.category === 'correction') {
      cases.push({
        id: `correction-${query.id}`,
        kind: 'corrected-query',
        query: query.query,
        goldTurnIds: query.goldTurnIds,
        expectedAny: query.expectedAny ?? [],
        forbidden: query.forbidden ?? [],
        reply: result.reply,
        answerCorrect: result.answerCorrect,
      });
    }
  }
  return cases;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function renderMarkdown(report: ReportShape): string {
  const entity = report.extraction.entities;
  const place = report.extraction.places;
  const promise = report.extraction.promises;
  const recall = report.recall.summary;
  const lines = [
    '# 写入抽取质量 + 检索召回率评测',
    '',
    `- 时间：${report.at}`,
    `- 代码：HEAD \`${report.gitHead}\`，extractionMode=\`${report.extractionMode}\``,
    `- 模型：请求 \`${report.model.requestedModel}\` @ \`${report.model.baseUrl}\`；回答调用 ${report.model.answers.calls} 次（失败 ${report.model.answers.failures}，tokens ${report.model.answers.promptTokens}/${report.model.answers.completionTokens}，${report.model.answers.totalMs}ms）；抽取调用 ${report.model.extraction.calls} 次（失败 ${report.model.extraction.failures}，tokens ${report.model.extraction.promptTokens}/${report.model.extraction.completionTokens}，${report.model.extraction.totalMs}ms）`,
    `- 抽取错误样例：${report.model.extraction.errorSamples?.join('；') || '无'}`,
    `- 实际返回模型字段：${JSON.stringify({ ...report.model.answers.responseModels, ...report.model.extraction.responseModels })}`,
    `- 语料：${report.corpus.turns} 轮（标记 ${report.corpus.seedTurns} + 填充 ${report.corpus.fillerTurns}），${report.corpus.days} 天（${report.corpus.start} → ${report.corpus.end}），${report.corpus.queries} 条查询；embedding ${JSON.stringify(report.embedding)}`,
    '',
    '## 抽取指标（分母）',
    '',
    `| 项 | 命中/金标 | Recall | Precision | 预测数 |`,
    `| --- | ---: | ---: | ---: | ---: |`,
    `| 实体 | ${entity.matched}/${entity.gold} | ${pct(entity.recall)} | ${pct(entity.precision)} | ${entity.predicted} |`,
    `| 地点 | ${place.matched}/${place.gold} | ${pct(place.recall)} | ${pct(place.precision)} | ${place.predicted} |`,
    `| 承诺 | ${promise.matched}/${promise.gold} | ${pct(promise.recall)} | ${pct(promise.precision)} | ${promise.predicted} |`,
    `| 别名归一 | ${report.extraction.aliases.hits}/${report.extraction.aliases.total} | - | - | - |`,
    `| 纠正链 SUPERSEDES 边 | ${report.extraction.corrections.edgeHits}/${report.extraction.corrections.total} | - | - | - |`,
    `| 负例（排除/凭据） | ${report.extraction.exclusion.pass}/${report.extraction.exclusion.total} | - | - | - |`,
    '',
    `- 漏抽实体：${entity.missed.join('、') || '无'}`,
    `- 实体误抽样例（${entity.falsePositiveCount}）：${entity.falsePositives.slice(0, 15).join('、') || '无'}`,
    `- 漏抽地点：${place.missed.join('、') || '无'}`,
    `- 地点误抽样例（${place.falsePositiveCount}）：${place.falsePositives.slice(0, 15).join('、') || '无'}`,
    `- 漏抽承诺：${promise.missed.join('、') || '无'}；归属错误 ${promise.ownerErrors.length}；时间/条件错误 ${promise.timingErrors.length}；状态错误 ${promise.statusErrors.length}`,
    `- 承诺未匹配/误抽（${promise.falsePositiveCount}）：${promise.unmatched.map((entry) => `${entry.owner}:${entry.content.slice(0, 40)}`).join(' | ') || '无'}`,
    `- 纠正链未命中：${report.extraction.corrections.checks.filter((check) => !check.edgeHit).map((check) => `${check.id}:${check.oldValue}->${check.newValue}`).join('；') || '无'}`,
    `- 负例未通过：${report.extraction.exclusion.checks.filter((check) => (!check.memoryExcluded && check.kind === 'memory') || check.leakedToExtraction).map((check) => check.id).join('、') || '无'}`,
    '',
    '## 召回指标（分母）',
    '',
    `- 候选池命中 @${report.denominators.queryPoolLimit}：${recall.poolHit}/${report.denominators.contextApplicableQueries} = ${pct(recall.poolHitRate)}`,
    `- 最终上下文命中 @${report.denominators.queryFinalLimit}：${recall.contextHit}/${report.denominators.contextApplicableQueries} = ${pct(recall.contextHitRate)}`,
    `- 最终答对率（真实模型回答）：${recall.answerCorrect}/${report.recall.results.length} = ${pct(recall.answerRate)}；非排除题 ${recall.nonExclusionAnswerRate ? pct(recall.nonExclusionAnswerRate) : '-'}；排除题 ${recall.exclusionPass}/${recall.exclusionTotal}`,
    `- 上下文含禁用旧值/负值的查询数：${recall.forbiddenContextQueries}；回答含禁用值：${recall.forbiddenAnswerQueries}`,
    '',
    '| 类别 | n | 候选池命中 | 上下文命中 | 答对 | 上下文含禁用值 | 回答含禁用值 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...Object.entries(recall.byCategory).map(([category, bucket]) => `| ${category} | ${bucket.n} | ${bucket.poolHits} | ${bucket.contextHits} | ${bucket.answerCorrect} | ${bucket.forbiddenContext} | ${bucket.forbiddenAnswer} |`),
    '',
    '### 逐条失败样例',
    '',
    ...report.recall.results.filter((result) => !result.answerCorrect || result.forbiddenContext.length > 0 || result.forbiddenAnswer.length > 0).slice(0, 30).map((result) => `- \`${result.id}\` [${result.category}] ${result.query} → pool=${result.poolHit} ctx=${result.contextHit} correct=${result.answerCorrect} forbiddenCtx=${result.forbiddenContext.join(',')} forbiddenAns=${result.forbiddenAnswer.join(',')} missing=${result.missingGroups.map((group) => group.join('|')).join(',')}；reply=${result.reply.slice(0, 120)}`),
    '',
  ];
  return `${lines.join('\n')}\n`;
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
