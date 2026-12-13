import type Database from 'bun:sqlite';
import { TraceStore } from '../observability/TraceStore.js';
import { parseJsonObject, tableExists } from '../utils/Values.js';
export type RecallDecision = 'recall.request' | 'recall.result';
export interface ObservatoryRecall {
  recallId: string;
  taskId?: string;
  projectId?: string;
  startedAt: number;
  query?: string;
  decision: RecallDecision;
  payload: Record<string, unknown>;
}
export interface ObservatoryRecalls {
  source: 'live';
  generatedAt: number;
  watermark: number;
  projectId: string;
  agent: string | null;
  available: boolean;
  recalls: ObservatoryRecall[];
}
export interface ObservatoryRecallDetail extends ObservatoryRecall {
  chain: Array<{ id: string; eventType: string; timestamp: number; payload: Record<string, unknown> }>;
  chainTruncated: boolean;
  chainLimit: number;
}
export const RECALL_CHAIN_LIMIT = 32;
interface TraceRow {
  id: string;
  timestamp: number;
  task_id: string | null;
  project_id: string | null;
  event_type: string;
  payload: string;
  parent_event_id?: string | null;
}
function toRecall(row: TraceRow): ObservatoryRecall {
  const payload = parseJsonObject(row.payload);
  return {
    recallId: row.id,
    taskId: row.task_id ?? undefined,
    projectId: row.project_id ?? undefined,
    startedAt: Number(row.timestamp ?? 0),
    query: typeof payload.query === 'string' ? payload.query : undefined,
    decision: row.event_type === 'recall.result' ? 'recall.result' : 'recall.request',
    payload,
  };
}
function recallNamesAgent(payload: Record<string, unknown>, agent: string): boolean {
  const named = [payload.agentId, payload.agent, payload.sourceAgent]
    .filter((value): value is string => typeof value === 'string');
  return named.length === 0 || named.includes(agent);
}
const AGENT_SCOPE_SQL = `(? IS NULL OR CASE
    WHEN json_valid(payload) = 0 THEN 1
    WHEN json_type(payload,'$.agentId') = 'text'
      OR json_type(payload,'$.agent') = 'text'
      OR json_type(payload,'$.sourceAgent') = 'text'
    THEN (json_extract(payload,'$.agentId') = ?
       OR json_extract(payload,'$.agent') = ?
       OR json_extract(payload,'$.sourceAgent') = ?)
    ELSE 1
  END)`;
export function readRecalls(
  db: Database,
  options: { projectId: string; agent: string | null; limit: number; watermark: number; generatedAt: number },
): ObservatoryRecalls {
  const { projectId, agent } = options;
  const limit = Math.max(1, Math.min(Math.floor(options.limit), 500));
  const empty: ObservatoryRecalls = {
    source: 'live',
    generatedAt: options.generatedAt,
    watermark: options.watermark,
    projectId,
    agent,
    available: tableExists(db, 'trace_events'),
    recalls: [],
  };
  if (!empty.available || !projectId) return empty;
  const rows = db
    .query(`SELECT id, timestamp, task_id, project_id, event_type, payload FROM trace_events
            WHERE event_type IN ('recall.request','recall.result')
              AND (project_id IS NULL OR project_id = '' OR project_id = ?)
              AND ${AGENT_SCOPE_SQL}
            ORDER BY timestamp DESC, id ASC LIMIT ?`)
    .all(projectId, agent, agent, agent, agent, Math.min(limit * 2, 1000)) as TraceRow[];
  const seenTasks = new Set<string>();
  const recalls: ObservatoryRecall[] = [];
  for (const row of rows) {
    const recall = toRecall(row);
    const key = recall.taskId ?? recall.recallId;
    if (seenTasks.has(key)) continue;
    seenTasks.add(key);
    recalls.push(recall);
    if (recalls.length >= limit) break;
  }
  return { ...empty, recalls };
}
export function readRecall(
  db: Database,
  recallId: string,
  options: { projectId: string; agent: string | null },
): ObservatoryRecallDetail | null {
  if (!tableExists(db, 'trace_events')) return null;
  const row = db
    .query(`SELECT id, timestamp, task_id, project_id, event_type, payload, parent_event_id FROM trace_events WHERE id = ?`)
    .get(recallId) as TraceRow | null;
  if (!row) return null;
  if (row.project_id && options.projectId && row.project_id !== options.projectId) return null;
  const recall = toRecall(row);
  if (options.agent !== null && !recallNamesAgent(recall.payload, options.agent)) return null;
  const events = TraceStore.readOnly(db).getDecisionChain(row.id, RECALL_CHAIN_LIMIT);
  const chain = events.map((event) => ({
    id: event.id,
    eventType: event.eventType,
    timestamp: event.timestamp,
    payload: event.payload,
  }));
  const chainTruncated = events.length === RECALL_CHAIN_LIMIT && events[0]?.parentEventId !== undefined;
  return { ...recall, chain, chainTruncated, chainLimit: RECALL_CHAIN_LIMIT };
}
