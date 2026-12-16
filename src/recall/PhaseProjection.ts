
import { discriminativeProbesOf } from '../agent/AgentRecallText.js';

export type MemoryPhase = 'protected' | 'detail' | 'gist' | 'dormant';

type PhaseCategory = 'scenario' | 'fact' | 'relation';

export interface PhaseThresholds {
  scenarioDetailDays: number;
  scenarioDormantDays: number;
  factDetailDays: number;
  factDormantDays: number;
  relationDormantDays: number;
}

export const PROVISIONAL_PHASE_THRESHOLDS: PhaseThresholds = {
  scenarioDetailDays: 7,
  scenarioDormantDays: 60,
  factDetailDays: 30,
  factDormantDays: 180,
  relationDormantDays: 90,
};

export interface PhaseInput {
  occurredAt?: number | string;
  category: PhaseCategory;
  protection?: 'stated_preference' | 'unfinished_goal' | 'verified_attempt';
}

const DAY_MS = 86_400_000;

function toMillis(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function phaseFor(input: PhaseInput, now: number, thresholds: PhaseThresholds = PROVISIONAL_PHASE_THRESHOLDS): MemoryPhase {
  if (input.protection) return 'protected';
  const occurredAt = toMillis(input.occurredAt);
  if (occurredAt === undefined) return 'detail';
  const ageDays = (now - occurredAt) / DAY_MS;
  if (!Number.isFinite(ageDays) || ageDays < 0) return 'detail';
  const detailDays = input.category === 'scenario' ? thresholds.scenarioDetailDays
    : input.category === 'fact' ? thresholds.factDetailDays
    : 0;
  const dormantDays = input.category === 'scenario' ? thresholds.scenarioDormantDays
    : input.category === 'fact' ? thresholds.factDormantDays
    : thresholds.relationDormantDays;
  if (ageDays <= detailDays) return 'detail';
  return ageDays <= dormantDays ? 'gist' : 'dormant';
}

export function phaseGist(item: Record<string, unknown>): Record<string, unknown> {
  const anchor = (item.sourceAnchor ?? {}) as Record<string, unknown>;
  const gist: Record<string, unknown> = {
    id: item.id ?? item.canonicalId ?? 'unknown',
    sourceType: item.sourceType ?? 'compiled_memory',
    phase: 'gist',
  };
  const title = item.displayTitle;
  if (typeof title === 'string' && title.trim()) gist.displayTitle = title;
  if (Number.isFinite(anchor.occurredAt)) gist.occurredAt = anchor.occurredAt;
  if (typeof anchor.eventId === 'string') gist.sourceAnchor = { eventId: anchor.eventId };
  if (typeof item.sourceLocator === 'string') gist.sourceLocator = item.sourceLocator;
  gist.agent_interpretation_not_fact = typeof item.text === 'string'
    ? String(item.text).slice(0, 120)
    : undefined;
  return gist;
}

function gistItem<T>(item: T): T {
  return phaseGist(item as Record<string, unknown>) as unknown as T;
}

interface PhaseProjectable {
  text?: unknown;
  displayTitle?: unknown;
  sourceType?: unknown;
  sourceAnchor?: { occurredAt?: unknown } | undefined;
}

interface PhaseProjectionOutcome<T> {
  items: T[];
  dormant: number;
  gist: number;
}

function phaseCategory(sourceType: string): PhaseCategory {
  return sourceType.startsWith('raw_ledger') ? 'scenario'
    : sourceType === 'compiled_memory' || sourceType === 'imported_summary' ? 'fact'
    : 'relation';
}

function queryTerms(text: string): string[] {
  return discriminativeProbesOf(text);
}

function searchableText(item: unknown): string {
  const value = item as PhaseProjectable;
  const text = typeof value.text === 'string' ? value.text : '';
  const title = typeof value.displayTitle === 'string' ? value.displayTitle : '';
  return `${text} ${title}`.toLowerCase();
}

export function projectPhaseItems<T>(items: readonly T[], queryText: string, now: number): PhaseProjectionOutcome<T> {
  const terms = queryTerms(queryText);
  const presence = new Map<string, number>();
  for (const item of items) {
    const text = searchableText(item);
    for (const term of terms) {
      if (text.includes(term)) presence.set(term, (presence.get(term) ?? 0) + 1);
    }
  }
  const rarityCut = Math.max(1, Math.floor(items.length / 2));
  const namesMemory = (item: T): boolean => {
    const text = searchableText(item);
    return terms.some((term) => text.includes(term) && (presence.get(term) ?? 0) <= rarityCut);
  };

  const kept: T[] = [];
  let dormant = 0;
  let gist = 0;
  for (const item of items) {
    const value = item as PhaseProjectable;
    const phase = phaseFor({ occurredAt: toMillis(value.sourceAnchor?.occurredAt), category: phaseCategory(String(value.sourceType ?? '')) }, now);
    if (phase === 'dormant') {
      if (!namesMemory(item)) { dormant += 1; continue; }
      kept.push(item);
      continue;
    }
    if (phase === 'gist') { gist += 1; kept.push(gistItem(item)); continue; }
    kept.push(item);
  }
  return { items: kept, dormant, gist };
}
