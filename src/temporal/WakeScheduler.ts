
import type { KernelEventStream } from '../events/index.js';
import type { ProspectiveMemoryRecord, ProspectiveMemoryStatus } from '../prospective/index.js';
import type { DreamWindow, DreamWindowEvaluation } from './TimeAwareness.js';
import { evaluateDreamWindow } from './TimeAwareness.js';
import type { WakeIntention, WakeIntentionService } from './WakeIntentionService.js';

export interface ProspectiveDueSource {
  listDue(input: { projectId: string; atTime?: number; limit?: number; excludeNotified?: boolean }): ProspectiveMemoryRecord[];
  list(input: { projectId: string; statuses?: ProspectiveMemoryStatus[]; limit?: number; excludeNotified?: boolean }): ProspectiveMemoryRecord[];
  markNotified(candidateId: string, projectId: string, now: number): void;
}

export interface WakeTickInput {
  projectId: string;
  now: number;
  agentId?: string;
  dreamWindow?: DreamWindow;
  timeZone?: string;
  prospectiveLimit?: number;
}

export interface WakeTickResult {
  now: number;
  firedWakeIntentions: WakeIntention[];
  prospectiveDue: Array<{ candidateId: string; candidateType: string; status: string; dueAt: number }>;
  emitted: number;
  dreamWindow?: DreamWindowEvaluation;
  nextWakeAt: number | null;
}

export interface WakeSchedulerDeps {
  events: KernelEventStream;
  wakeIntentions: WakeIntentionService;
  prospectiveMemories: ProspectiveDueSource;
}

const PROSPECTIVE_ANCHOR_STATUSES: readonly ProspectiveMemoryStatus[] = ['confirmed', 'deferred'];

export class WakeScheduler {
  constructor(private readonly deps: WakeSchedulerDeps) {}

  tick(input: WakeTickInput): WakeTickResult {
    const firedWakeIntentions = this.deps.wakeIntentions.claimDue({
      projectId: input.projectId,
      agentId: input.agentId,
      now: input.now,
    });
    for (const intention of firedWakeIntentions) {
      this.deps.events.emit({
        type: 'prospective-due',
        at: input.now,
        projectId: input.projectId,
        agentIds: [intention.agentId],
        payload: {
          kind: 'wake-intention',
          intentionId: intention.intentionId,
          agentId: intention.agentId,
          dueAt: intention.at,
          firedAt: intention.firedAt,
          missedByMs: intention.missedByMs ?? 0,
          reason: intention.reason,
        },
      });
    }

    const prospectiveDue: WakeTickResult['prospectiveDue'] = [];
    for (const memory of this.deps.prospectiveMemories.listDue({
      projectId: input.projectId,
      atTime: input.now,
      limit: input.prospectiveLimit ?? 20,
      excludeNotified: true,
    })) {
      const dueAt = effectiveDueAt(memory);
      if (dueAt === undefined) continue;
      this.deps.prospectiveMemories.markNotified(memory.candidateId, input.projectId, input.now);
      prospectiveDue.push({ candidateId: memory.candidateId, candidateType: memory.candidateType, status: memory.status, dueAt });
      this.deps.events.emit({
        type: 'prospective-due',
        at: input.now,
        projectId: input.projectId,
        payload: {
          kind: 'prospective-memory',
          candidateId: memory.candidateId,
          candidateType: memory.candidateType,
          status: memory.status,
          dueAt,
        },
      });
    }

    const dreamWindow = input.dreamWindow
      ? evaluateDreamWindow({ now: input.now, timeZone: input.timeZone ?? 'UTC', window: input.dreamWindow })
      : undefined;

    return {
      now: input.now,
      firedWakeIntentions,
      prospectiveDue,
      emitted: firedWakeIntentions.length + prospectiveDue.length,
      dreamWindow,
      nextWakeAt: this.nextWakeAt({ projectId: input.projectId, agentId: input.agentId, now: input.now }),
    };
  }

  nextWakeAt(input: { projectId: string; agentId?: string; now: number }): number | null {
    const instants: number[] = [];
    for (const intention of this.deps.wakeIntentions.list({ projectId: input.projectId, agentId: input.agentId, statuses: ['pending'] })) {
      instants.push(intention.at);
    }
    for (const memory of this.deps.prospectiveMemories.list({
      projectId: input.projectId, statuses: [...PROSPECTIVE_ANCHOR_STATUSES], excludeNotified: true,
    })) {
      const dueAt = effectiveDueAt(memory);
      if (dueAt !== undefined) instants.push(dueAt);
    }
    if (instants.length === 0) return null;
    const earliest = Math.min(...instants);
    return Math.max(input.now, earliest);
  }
}

function effectiveDueAt(memory: ProspectiveMemoryRecord): number | undefined {
  if (memory.status === 'deferred') return memory.deferredUntil;
  return memory.dueAt;
}
