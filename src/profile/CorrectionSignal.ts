import { profileCues } from './ProfileCompiler.js';
import type { EventStore } from '../store/EventStore.js';
import type { MemorySourceRef } from '../types/index.js';

export interface ProfileCorrectionSignal {
  projectId: string;
  entryId: string;
  ledger?: string;
  key: string;
  value: string;
  previousValue?: string;
  previousSourceRefs: MemorySourceRef[];
  correctionEventId?: string;
  occurredAt: number;
}

const LEDGER_PAGE_SIZE = 500;

export function profileCorrectionSignals(events: EventStore, projectId: string): ProfileCorrectionSignal[] {
  const rows: ProfileCorrectionSignal[] = [];
  const filters = {
    projectId: [projectId],
    eventType: ['PROFILE_ENTRY_CORRECTED' as const],
    order: 'asc' as const,
  };
  for (let page = 1; ; page += 1) {
    const result = events.queryEvents(page, LEDGER_PAGE_SIZE, filters);
    if (result.records.length === 0) break;
    for (const event of result.records) {
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      const entryId = typeof payload.entryId === 'string' ? payload.entryId : '';
      const key = typeof payload.key === 'string' ? payload.key : '';
      const value = typeof payload.value === 'string' ? payload.value : '';
      if (!entryId || !key || !value) continue;
      const sourceRefs = Array.isArray(payload.sourceRefs) ? payload.sourceRefs as MemorySourceRef[] : [];
      const correctionEventId = typeof payload.correctionEventId === 'string'
        ? payload.correctionEventId
        : sourceRefs[sourceRefs.length - 1]?.eventId;
      rows.push({
        projectId,
        entryId,
        ledger: typeof payload.ledger === 'string' ? payload.ledger : undefined,
        key,
        value,
        previousValue: typeof payload.previousValue === 'string' ? payload.previousValue : undefined,
        previousSourceRefs: Array.isArray(payload.previousSourceRefs)
          ? payload.previousSourceRefs as MemorySourceRef[]
          : sourceRefs.filter((ref) => ref.eventId !== correctionEventId),
        correctionEventId,
        occurredAt: event.occurredAt,
      });
    }
    if (rows.length >= result.total) break;
  }
  return rows;
}

export function supersededSourceEventIds(signals: readonly ProfileCorrectionSignal[]): Set<string> {
  const ids = new Set<string>();
  for (const signal of signals) {
    for (const ref of signal.previousSourceRefs) if (ref.eventId) ids.add(ref.eventId);
  }
  return ids;
}

export function correctionAffects(
  signal: ProfileCorrectionSignal,
  input: { text?: string; sourceRefs?: MemorySourceRef[]; recordedAt?: number },
): boolean {
  if (input.recordedAt !== undefined && input.recordedAt >= signal.occurredAt) return false;
  const oldIds = new Set(signal.previousSourceRefs.map((ref) => ref.eventId).filter((id): id is string => Boolean(id)));
  if (input.sourceRefs?.some((ref) => ref.eventId && oldIds.has(ref.eventId))) return true;
  if (!signal.previousValue || !input.text) return false;
  const old = signal.previousValue.trim().toLowerCase();
  const text = input.text.toLowerCase();
  if (old && text.includes(old)) return true;
  const cues = profileCues(signal.previousValue);
  if (cues.length === 0) return false;
  const hits = cues.filter((cue) => text.includes(cue.toLowerCase())).length;
  return hits >= Math.min(2, cues.length);
}
