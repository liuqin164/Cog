import { CompanionShell } from '../../../shell/src/app.ts';
import { defaultShellConfig } from '../../../shell/src/config.ts';
import { GoalBook } from '../../../src/goal/GoalBook.ts';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  AGENT_ID,
  DAY_CMDS,
  DAY_COUNT,
  EXCLUDE_CODE,
  EXCLUDE_NICK,
  EXCLUDE_WIFI,
  PROBES,
  PROJECT_ID,
  SESSION_ID,
  START_UTC,
  TIME_ZONE,
  buildDayTurns,
  clockForTurn,
  dateForDay,
  finalClock,
} from './corpus.ts';
import { evaluateAnswer } from './common.ts';

process.env.MG_MODEL = process.env.COG_LONG_MODEL || 'auto/deepseek-v4.1-flash';
process.env.COG_LIFE_LOOP = 'off';

const RUN_DIR = process.env.RUN_DIR || '/tmp/cog-long100-20261219';
const TURN_LIMIT = Number(process.env.TURN_LIMIT || '0');
const END_DAY = Math.min(DAY_COUNT, Number(process.env.END_DAY || String(DAY_COUNT)));
const DATA_DIR = join(RUN_DIR, 'data');
const WORK_DIR = join(RUN_DIR, 'ws');
const TRANSCRIPT = join(RUN_DIR, 'transcript.jsonl');
const PROBES_FILE = join(RUN_DIR, 'probes.jsonl');
const DAILY_FILE = join(RUN_DIR, 'daily-stats.jsonl');
const STATE_FILE = join(RUN_DIR, 'state.json');
const SUMMARY_FILE = join(RUN_DIR, 'summary.json');
const PROVIDER_FILE = join(RUN_DIR, 'provider-stats.json');

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(WORK_DIR, { recursive: true });
if (!existsSync(join(DATA_DIR, 'models'))) {
  const source = '/tmp/r6-data/models';
  if (existsSync(source)) symlinkSync(source, join(DATA_DIR, 'models'), 'dir');
}
if (!existsSync(join(WORK_DIR, 'notes.txt'))) {
  writeFileSync(join(WORK_DIR, 'notes.txt'), '拾光书舍日常备忘：整理书架、登记到店旧书、记茶单。\n');
}

interface ProviderStats {
  calls: number;
  byRequestModel: Record<string, number>;
  byResponseModel: Record<string, number>;
  statuses: Record<string, number>;
  errors: Array<Record<string, unknown>>;
  minMs: number | null;
  maxMs: number;
  totalMs: number;
}
const providerStats: ProviderStats = existsSync(PROVIDER_FILE)
  ? JSON.parse(readFileSync(PROVIDER_FILE, 'utf8'))
  : { calls: 0, byRequestModel: {}, byResponseModel: {}, statuses: {}, errors: [], minMs: null, maxMs: 0, totalMs: 0 };
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === 'string' ? input : input?.url ?? String(input);
  if (url.includes('/chat/completions')) {
    providerStats.calls += 1;
    let model = 'unknown';
    try {
      const body = JSON.parse(init?.body ?? '{}');
      model = body.model ?? 'unknown';
    } catch {}
    providerStats.byRequestModel[model] = (providerStats.byRequestModel[model] ?? 0) + 1;
    const started = Date.now();
    try {
      const response = await realFetch(input, init);
      const status = String(response.status);
      providerStats.statuses[status] = (providerStats.statuses[status] ?? 0) + 1;
      if (!response.ok) providerStats.errors.push({ url, status: response.status, model });
      try {
        const clone = response.clone();
        void clone.text().then((text) => {
          const match = /"model"\s*:\s*"([^"]+)"/u.exec(text);
          const served = match?.[1] ?? 'unknown';
          providerStats.byResponseModel[served] = (providerStats.byResponseModel[served] ?? 0) + 1;
        }).catch(() => {});
      } catch {}
      return response;
    } catch (error) {
      providerStats.errors.push({ url, status: 'fetch_error', model, error: String(error) });
      throw error;
    } finally {
      const elapsed = Date.now() - started;
      providerStats.totalMs += elapsed;
      providerStats.minMs = providerStats.minMs === null ? elapsed : Math.min(providerStats.minMs, elapsed);
      providerStats.maxMs = Math.max(providerStats.maxMs, elapsed);
    }
  }
  return realFetch(input, init);
}) as any;

interface TurnUsageRecord { runId?: string; input: number; output: number; cacheHit: number }
interface DayResult { day: number; date: string; turns: number; errors: number; ms: number; compile: unknown; sediment: unknown }

function loadState(): { nextDay: number; nextTurn: number } {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { nextDay: 1, nextTurn: 0 };
  }
}
function saveState(state: { nextDay: number; nextTurn: number }) {
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function openShell(clock: { now: number }) {
  const base = defaultShellConfig();
  const config = defaultShellConfig({
    dataDir: DATA_DIR,
    workspaceRoot: WORK_DIR,
    projectId: PROJECT_ID,
    agentId: AGENT_ID,
    sessionId: SESSION_ID,
    timeZone: TIME_ZONE,
    terminalEnabled: false,
    http: { ...base.http, enabled: false },
    dream: { windowStartHour: 2, windowEndHour: 5, runKernelNight: false, maxEpisodes: 25 },
  });
  return new CompanionShell({ config, embedding: true, tick: false, now: () => clock.now });
}

function laneSummary(shell: any) {
  const assembly = shell.lastLaneAssembly;
  if (!assembly) return null;
  const out: Record<string, unknown> = {};
  for (const lane of assembly.lanes ?? []) out[lane.lane] = { tokens: lane.tokens, items: lane.items.length, status: lane.status };
  return { usedTokens: assembly.usedTokens, targetTokens: assembly.targetTokens, lanes: out };
}

function probeEvidence(shell: any) {
  const assembly = shell.lastLaneAssembly;
  if (!assembly) return [];
  const rows: Array<Record<string, unknown>> = [];
  for (const lane of assembly.lanes ?? []) {
    if (!['recall', 'sediment', 'digest', 'working_set', 'tail'].includes(lane.lane)) continue;
    for (const item of lane.items ?? []) {
      rows.push({
        lane: lane.lane,
        text: String(item.text ?? '').slice(0, 240),
        anchorEvent: item.anchorEvent ?? null,
        sourceRefs: item.sourceRefs ?? null,
        whyMatched: item.whyMatched ? String(item.whyMatched).slice(0, 180) : null,
      });
      if (rows.length >= 40) return rows;
    }
  }
  return rows;
}

function describeDay(shell: InstantiateShell, clockNow: number) {
  try {
    const db = shell.kernel.eventStore.getDatabase();
    const commitments = shell.kernel.commitments.list({ projectId: PROJECT_ID, now: clockNow, limit: 100 }).map((c: any) => ({
      content: c.content,
      status: c.status,
      owner: c.owner,
      dueAt: c.dueAt ?? null,
      dueCondition: c.dueCondition ?? null,
    }));
    const goals = new GoalBook(shell.kernel.eventStore).list(PROJECT_ID).map((g: any) => ({
      objective: g.objective,
      status: g.status,
      progress: g.progress?.length ?? 0,
    }));
    const rawCount = db.query("SELECT COUNT(*) AS c FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED'").get(PROJECT_ID) as { c: number };
    const rawUserCount = db.query("SELECT COUNT(*) AS c FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND role='user'").get(PROJECT_ID) as { c: number };
    const excludedCount = db.query("SELECT COUNT(*) AS c FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND COALESCE(json_extract(payload_json,'$.metadata.memoryExcluded'),0)=1").get(PROJECT_ID) as { c: number };
    const rawContainsSecret = db.query("SELECT COUNT(*) AS c FROM memory_events WHERE project_id=? AND (payload_json LIKE ? OR payload_json LIKE ? OR payload_json LIKE ?)").get(PROJECT_ID, `%${EXCLUDE_CODE}%`, `%${EXCLUDE_WIFI}%`, `%${EXCLUDE_NICK}%`) as { c: number };
    const edges = db.query(
      "SELECT relation_type, COUNT(*) AS c FROM memory_edges WHERE project_id=? AND relation_type IN ('LOCATED_AT','INVOLVES_ENTITY','ABOUT_TOPIC') GROUP BY relation_type ORDER BY relation_type",
    ).all(PROJECT_ID);
    const atlasSecrets = db.query(
      "SELECT COUNT(*) AS c FROM memory_atlas_documents WHERE project_id=? AND (label LIKE ? OR summary LIKE ? OR metadata_json LIKE ? OR label LIKE ? OR summary LIKE ? OR metadata_json LIKE ? OR label LIKE ? OR summary LIKE ? OR metadata_json LIKE ?)",
    ).get(PROJECT_ID, `%${EXCLUDE_CODE}%`, `%${EXCLUDE_CODE}%`, `%${EXCLUDE_CODE}%`, `%${EXCLUDE_WIFI}%`, `%${EXCLUDE_WIFI}%`, `%${EXCLUDE_WIFI}%`, `%${EXCLUDE_NICK}%`, `%${EXCLUDE_NICK}%`, `%${EXCLUDE_NICK}%`) as { c: number };
    const records = shell.kernel.sedimentStore.listAll({ projectId: PROJECT_ID, limit: 5000 });
    const counts: Record<string, number> = { active: 0, superseded: 0, dirty: 0, rejected: 0 };
    for (const record of records) counts[record.status] = (counts[record.status] ?? 0) + 1;
    const active = records.filter((record) => record.status === 'active');
    const activeLeaks = {
      code: active.filter((record) => record.text.includes(EXCLUDE_CODE)).length,
      wifi: active.filter((record) => record.text.includes(EXCLUDE_WIFI)).length,
      nick: active.filter((record) => record.text.includes(EXCLUDE_NICK)).length,
    };
    const allAnchors = records.flatMap((record) => record.anchors.map((anchor) => anchor.eventId));
    const resolved = new Set(shell.kernel.eventStore.getEventsByIds([...new Set(allAnchors)]).map((event) => event.eventId));
    const anchorStats = {
      records: records.length,
      recordsWithAnchors: records.filter((record) => record.anchors.length > 0).length,
      anchors: allAnchors.length,
      anchorsResolvable: allAnchors.filter((id) => resolved.has(id)).length,
    };
    return { commitments, goals, rawCount: rawCount.c, rawUserCount: rawUserCount.c, excludedCount: excludedCount.c, rawContainsSecret: rawContainsSecret.c, atlasSecrets: atlasSecrets.c, edges, sedimentCounts: counts, activeLeaks, anchorStats };
  } catch (error) {
    return { error: String(error) };
  }
}

type InstantiateShell = CompanionShell;

async function main() {
  const state = loadState();
  const startedAt = Date.now();
  const dayResults: DayResult[] = [];
  let turnCounter = 0;
  let errorCount = 0;
  for (let dayNumber = state.nextDay; dayNumber <= END_DAY; dayNumber += 1) {
    const date = dateForDay(dayNumber);
    const turns = buildDayTurns(dayNumber);
    const clock = { now: clockForTurn(dayNumber, 0) };
    const shell = openShell(clock);
    const usageEvents: TurnUsageRecord[] = [];
    const bus = (shell as any).host?.bus;
    if (bus?.on) bus.on('turn_usage', (event: any) => {
      usageEvents.push({
        runId: event?.runId,
        input: Number(event?.usage?.input ?? 0),
        output: Number(event?.usage?.output ?? 0),
        cacheHit: Number(event?.usage?.cacheHit ?? 0),
      });
    });
    const dayStarted = Date.now();
    const servingBefore = { ...providerStats.byResponseModel };
    let dayErrors = 0;
    let dayTurns = 0;
    await shell.start();
    try {
      if (state.nextDay !== dayNumber || state.nextTurn === 0) {
        const cmd = DAY_CMDS[dayNumber];
        if (cmd) {
          const raw = cmd.slice(1);
          const [name, ...rest] = raw.split(/\s+/u);
          const result: any = await shell.runCommand(name!, rest.join(' '));
          appendFileSync(TRANSCRIPT, `${JSON.stringify({ day: dayNumber, date, i: -1, kind: 'command', text: cmd, reply: result?.text ?? '', ms: 0, calls: 0 })}\n`);
        }
      }
      for (let i = 0; i < turns.length; i += 1) {
        if (dayNumber === state.nextDay && i < state.nextTurn) continue;
        if (TURN_LIMIT > 0 && turnCounter >= TURN_LIMIT) break;
        const turn = turns[i]!;
        clock.now = clockForTurn(dayNumber, i);
        let reply = '';
        let tools: string[] = [];
        let toolResults: unknown[] = [];
        let summary: any = null;
        let error: string | null = null;
        const callStart = Date.now();
        const callsBefore = providerStats.calls;
        const usageStart = usageEvents.length;
        try {
          summary = await shell.submit(turn.text, 'terminal');
          reply = summary?.assistantText ?? '';
          tools = summary?.toolCalls?.map((c: any) => c.toolName) ?? [];
          toolResults = summary?.toolResults ?? [];
        } catch (caught) {
          error = caught instanceof Error ? caught.message : String(caught);
        }
        if (!error && (summary?.stopReason === 'run_error' || !reply.trim())) error = summary?.stopReason ?? 'empty_reply';
        if (error) {
          errorCount += 1;
          dayErrors += 1;
        }
        const elapsed = Date.now() - callStart;
        const usageSlice = usageEvents.slice(usageStart);
        const tokensIn = usageSlice.reduce((sum, entry) => sum + entry.input, 0);
        const tokensOut = usageSlice.reduce((sum, entry) => sum + entry.output, 0);
        const tokensTotal = tokensIn + tokensOut || Number(summary?.tokens ?? 0);
        let userEventId: string | null = null;
        try {
          const row = shell.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND role='user' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(PROJECT_ID) as { event_id?: string } | null;
          userEventId = row?.event_id ?? null;
        } catch {}
        const record: any = {
          day: dayNumber,
          date,
          i,
          ts: new Date(clock.now).toISOString(),
          text: turn.text,
          reply,
          tools,
          toolErrors: toolResults.filter((r: any) => r?.isError).map((r: any) => r?.output?.slice?.(0, 160) ?? ''),
          ms: elapsed,
          calls: providerStats.calls - callsBefore,
          tokensIn,
          tokensOut,
          tokensTotal,
          usageCalls: usageSlice.length,
          stopReason: summary?.stopReason ?? null,
          error,
          probe: turn.probe?.id ?? null,
          markerId: turn.markerId ?? null,
          userEventId,
          lanes: laneSummary(shell),
        };
        if (turn.probe) record.evidence = probeEvidence(shell);
        appendFileSync(TRANSCRIPT, `${JSON.stringify(record)}\n`);
        if (turn.probe) {
          const evaluation = evaluateAnswer(turn.probe, reply);
          const probeRecord = { ...turn.probe, reply, ...evaluation, ts: record.ts, ms: elapsed, tools, userEventId, tokensTotal, calls: record.calls, lanes: record.lanes, evidence: record.evidence ?? [] };
          appendFileSync(PROBES_FILE, `${JSON.stringify(probeRecord)}\n`);
          console.log(`[probe] day=${dayNumber} ${turn.probe.id} ${evaluation.hit ? 'HIT' : 'MISS'} missing=${evaluation.missingGroups.map((g) => g.join('|')).join(',')} forbidden=${evaluation.forbiddenHit.join(',')} stale=${evaluation.staleHit.join(',')} reply=${reply.replace(/\s+/g, ' ').slice(0, 140)}`);
        }
        turnCounter += 1;
        dayTurns += 1;
        saveState({ nextDay: dayNumber, nextTurn: i + 1 });
        if (i % 5 === 4 || error) {
          console.log(`[turn] day=${dayNumber} i=${i} turns=${dayTurns} calls=${providerStats.calls} errors=${errorCount} tokens=${tokensTotal} lastMs=${elapsed}${error ? ` ERR=${error.slice(0, 120)}` : ''}`);
        }
      }
      if (TURN_LIMIT > 0 && turnCounter >= TURN_LIMIT) {
        console.log(`[stop] TURN_LIMIT reached at day=${dayNumber} i=${state.nextTurn}`);
        break;
      }
      const dirtyBefore = shell.kernel.sedimentStore.listAll({ projectId: PROJECT_ID, status: 'dirty', limit: 200 }).map((record) => ({
        sedimentId: record.sedimentId,
        layer: record.layer,
        kind: record.kind,
        scopeKey: record.scopeKey,
        reasons: [record.dirtyReason ?? ''],
        hasExcluded: [EXCLUDE_CODE, EXCLUDE_WIFI, EXCLUDE_NICK].filter((token) => record.text.includes(token)),
      }));
      const backfill = await shell.kernel.backfillEventEmbeddings({ projectId: PROJECT_ID, limit: 240, yieldMs: 5 });
      const dayStart = START_UTC + (dayNumber - 1) * 86_400_000;
      const dayEnd = dayStart + 86_400_000;
      const rawRows = shell.kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND occurred_at>=? AND occurred_at<?").all(PROJECT_ID, dayStart, dayEnd) as Array<{ event_id: string }>;
      const compile = await shell.kernel.sedimentCompiler.run({ projectId: PROJECT_ID, now: clockForTurn(dayNumber, 19) + 60_000, eventIds: rawRows.map((row) => row.event_id) });
      const stats = describeDay(shell, clockForTurn(dayNumber, 19));
      const serving: Record<string, number> = {};
      for (const [model, count] of Object.entries(providerStats.byResponseModel)) {
        const delta = count - (servingBefore[model] ?? 0);
        if (delta > 0) serving[model] = delta;
      }
      appendFileSync(DAILY_FILE, `${JSON.stringify({ day: dayNumber, date, turns: dayTurns, errors: dayErrors, serving, backfill, dirtyBeforeCompile: dirtyBefore, compile, stats })}\n`);
      writeFileSync(PROVIDER_FILE, `${JSON.stringify(providerStats, null, 2)}\n`);
      console.log(`[day] ${dayNumber} ${date} turns=${dayTurns} errors=${dayErrors} serving=${JSON.stringify(serving)} wall=${Math.round((Date.now() - dayStarted) / 1000)}s calls=${providerStats.calls} avgCallMs=${providerStats.calls ? Math.round(providerStats.totalMs / providerStats.calls) : 0} compile=${JSON.stringify(compile)} sediment=${JSON.stringify((stats as any).sedimentCounts)}`);
      dayResults.push({ day: dayNumber, date, turns: dayTurns, errors: dayErrors, ms: Date.now() - dayStarted, compile, sediment: (stats as any).sedimentCounts });
      saveState({ nextDay: dayNumber + 1, nextTurn: 0 });
      if (ENV_STOP_AT_DAY > 0 && dayNumber >= ENV_STOP_AT_DAY) break;
    } finally {
      await shell.stop();
    }
  }
  const allProbes = existsSync(PROBES_FILE) ? readFileSync(PROBES_FILE, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  const allDays = existsSync(DAILY_FILE) ? readFileSync(DAILY_FILE, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  const summary: any = {
    runDir: RUN_DIR,
    daysCompleted: allDays.at(-1)?.day ?? 0,
    dayResults: allDays.map((row: any) => ({ day: row.day, date: row.date, turns: row.turns, errors: row.errors, compile: row.compile, sediment: row.stats?.sedimentCounts })),
    providerStats: {
      ...providerStats,
      avgMs: providerStats.calls ? Math.round(providerStats.totalMs / providerStats.calls) : 0,
    },
    errorTurns: allDays.reduce((sum: number, row: { errors?: number }) => sum + (row.errors ?? 0), 0),
    probes: allProbes,
    wallMs: Date.now() - startedAt,
    errors: allProbes.filter((probe: any) => !probe.hit).length,
    corpus: { days: DAY_COUNT, turns: DAY_COUNT * 20, probes: PROBES.length, markers: 300 },
  };
  writeFileSync(SUMMARY_FILE, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`[done] days=${summary.daysCompleted} turns=${turnCounter} calls=${providerStats.calls} errors=${errorCount} wall=${Math.round((Date.now() - startedAt) / 1000)}s`);
}

const ENV_STOP_AT_DAY = Number(process.env.STOP_AT_DAY || '0');

const keepAlive = setInterval(() => {}, 1_000);
try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearInterval(keepAlive);
}
