import { randomUUID } from 'node:crypto';
import type { EventStore } from '../store/EventStore.js';
export type GoalStatus = 'active' | 'paused' | 'done';
export interface GoalProgress {
  note: string;
  at: number;
  eventId: string;
  completionProposed?: boolean;
}
export interface Goal { goalId: string; projectId: string; objective: string; criteria: string; status: GoalStatus; createdAt: number; updatedAt: number; confirmedByOwner: boolean; deadlineAt?: number; progress: GoalProgress[]; }
function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`goal_${field}_required`);
  return value.trim();
}
export class GoalBook {
  constructor(private readonly events: EventStore) {}
  open(input: { projectId: string; objective: string; criteria: string; deadlineAt?: number | null; now?: number }): Goal {
    const objective = text(input.objective, 'objective');
    const criteria = text(input.criteria, 'criteria');
    const existing = this.list(input.projectId).find((goal) => goal.status !== 'done' && goal.objective === objective && goal.criteria === criteria);
    if (existing && existing.objective === objective && existing.criteria === criteria) { if (input.deadlineAt !== undefined && existing.deadlineAt !== input.deadlineAt) { const at = input.now ?? Date.now(); this.events.append({ streamId: `goal:${existing.goalId}`, streamType: 'system', eventType: 'GOAL_UPDATED', projectId: input.projectId, role: 'system', occurredAt: at, payload: { deadlineAt: input.deadlineAt } }); return this.get(input.projectId, existing.goalId)!; } return existing; }
    const goalId = randomUUID();
    const now = input.now ?? Date.now();
    this.events.append({
      streamId: `goal:${goalId}`,
      streamType: 'system',
      eventType: 'GOAL_OPENED',
      projectId: input.projectId,
      role: 'system',
      occurredAt: now,
      payload: { goalId, objective, criteria, status: 'active', ...(typeof input.deadlineAt === 'number' ? { deadlineAt: input.deadlineAt } : {}) },
    });
    return this.get(input.projectId, goalId)!;
  }
  progress(input: { projectId: string; goalId: string; note: string; now?: number; completionProposed?: boolean }): Goal {
    const goal = this.require(input.projectId, input.goalId);
    if (goal.status === 'done') throw new Error('goal_already_done');
    this.events.append({
      streamId: `goal:${goal.goalId}`,
      streamType: 'system',
      eventType: 'GOAL_PROGRESS',
      projectId: input.projectId,
      role: 'system',
      occurredAt: input.now ?? Date.now(),
      payload: { note: text(input.note, 'note'), ...(input.completionProposed ? { completionProposed: true } : {}) },
    });
    return this.get(input.projectId, input.goalId)!;
  }
  setStatus(input: { projectId: string; goalId: string; status: 'active' | 'paused'; now?: number }): Goal {
    const goal = this.require(input.projectId, input.goalId);
    if (goal.status === 'done') throw new Error('goal_already_done');
    this.events.append({
      streamId: `goal:${goal.goalId}`,
      streamType: 'system',
      eventType: 'GOAL_UPDATED',
      projectId: input.projectId,
      role: 'system',
      occurredAt: input.now ?? Date.now(),
      payload: { status: input.status },
    });
    return this.get(input.projectId, input.goalId)!;
  }
  confirmDone(input: { projectId: string; goalId: string; now?: number }): Goal {
    return this.close(input.projectId, input.goalId, { confirmedByOwner: true }, input.now);
  }
  completeWithEvidence(input: { projectId: string; goalId: string; evidenceEventId: string; now?: number }): Goal {
    const evidence = this.events.getEvent(input.evidenceEventId);
    if (!evidence || evidence.projectId !== input.projectId) throw new Error('goal_evidence_not_found');
    return this.close(input.projectId, input.goalId, { confirmedByOwner: false, evidenceEventId: evidence.eventId }, input.now);
  }
  list(projectId: string): Goal[] {
    const rows = this.events.getDatabase().query(
      "SELECT DISTINCT stream_id FROM memory_events WHERE project_id = ? AND event_type = 'GOAL_OPENED' ORDER BY rowid DESC",
    ).all(projectId) as Array<{ stream_id: string }>;
    return rows.map((row) => this.get(projectId, row.stream_id.slice('goal:'.length))).filter((goal): goal is Goal => Boolean(goal));
  }
  active(projectId: string): Goal | undefined {
    return this.list(projectId).find((goal) => goal.status !== 'done');
  }
  get(projectId: string, goalId: string): Goal | undefined {
    const events = this.events.getEventsByStreamId(`goal:${goalId}`, projectId);
    const opened = events.find((event) => event.eventType === 'GOAL_OPENED');
    if (!opened) return undefined;
    const body = (event: (typeof events)[number]) => event.payload as Record<string, unknown>;
    const first = body(opened);
    if ((first.metadata as { memoryExcluded?: unknown } | undefined)?.memoryExcluded === true) return undefined;
    let status: GoalStatus = 'active';
    let deadlineAt: number | undefined;
    let deadlineCleared = false;
    let confirmedByOwner = false;
    const progress: GoalProgress[] = [];
    for (const event of events) {
      const payload = body(event);
      if ((payload.metadata as { memoryExcluded?: unknown } | undefined)?.memoryExcluded === true) continue;
      if (event.eventType === 'GOAL_UPDATED' && (payload.status === 'active' || payload.status === 'paused')) status = payload.status;
      if (event.eventType === 'GOAL_UPDATED' && payload.deadlineAt === null) { deadlineAt = undefined; deadlineCleared = true; }
      if (event.eventType === 'GOAL_UPDATED' && typeof payload.deadlineAt === 'number') deadlineAt = payload.deadlineAt;
      if (event.eventType === 'GOAL_PROGRESS') {
        progress.push({
          note: String(payload.note ?? ''),
          at: event.occurredAt,
          eventId: event.eventId,
          ...(payload.completionProposed === true ? { completionProposed: true } : {}),
        });
      }
      if (event.eventType === 'GOAL_CLOSED') {
        status = 'done';
        confirmedByOwner = payload.confirmedByOwner === true;
      }
    }
    return {
      goalId,
      projectId,
      objective: String(first.objective ?? ''),
      criteria: String(first.criteria ?? ''),
      status,
      createdAt: opened.occurredAt,
      updatedAt: events.at(-1)?.occurredAt ?? opened.occurredAt,
      confirmedByOwner,
      deadlineAt: deadlineCleared ? undefined : deadlineAt ?? (typeof first.deadlineAt === 'number' ? first.deadlineAt : undefined),
      progress,
    };
  }
  private close(projectId: string, goalId: string, close: { confirmedByOwner: boolean; evidenceEventId?: string }, now?: number): Goal {
    const goal = this.require(projectId, goalId);
    if (goal.status === 'done') return goal;
    this.events.append({
      streamId: `goal:${goal.goalId}`,
      streamType: 'system',
      eventType: 'GOAL_CLOSED',
      projectId,
      role: 'system',
      occurredAt: now ?? Date.now(),
      payload: { status: 'done', confirmedByOwner: close.confirmedByOwner, ...(close.evidenceEventId ? { evidenceEventId: close.evidenceEventId } : {}) },
    });
    return this.get(projectId, goalId)!;
  }
  private require(projectId: string, goalId: string): Goal {
    const goal = this.get(projectId, goalId);
    if (!goal) throw new Error('goal_not_found');
    return goal;
  }
}
