import { describe, expect, test } from 'bun:test';
import { EventStore } from '../src/store/EventStore.js';
import { GoalBook } from '../src/goal/GoalBook.js';

function book(): { events: EventStore; goals: GoalBook } {
  const events = new EventStore(':memory:');
  return { events, goals: new GoalBook(events) };
}

describe('goal book', () => {
  test('open, progress, pause and owner confirmation', () => {
    const { goals } = book();
    const goal = goals.open({ projectId: 'p', objective: 'ship v1', criteria: 'owner sees the release' });
    expect(goals.active('p')?.status).toBe('active');
    expect(goals.progress({ projectId: 'p', goalId: goal.goalId, note: 'draft ready' }).progress).toHaveLength(1);
    expect(goals.setStatus({ projectId: 'p', goalId: goal.goalId, status: 'paused' }).status).toBe('paused');
    expect(goals.setStatus({ projectId: 'p', goalId: goal.goalId, status: 'active' }).status).toBe('active');
    const done = goals.confirmDone({ projectId: 'p', goalId: goal.goalId });
    expect(done.status).toBe('done');
    expect(done.confirmedByOwner).toBe(true);
    expect(goals.active('p')).toBeUndefined();
  });

  test('repeating the same goal does not create a second one', () => {
    const { goals } = book();
    const a = goals.open({ projectId: 'p', objective: 'same', criteria: 'same' });
    const b = goals.open({ projectId: 'p', objective: 'same', criteria: 'same' });
    expect(b.goalId).toBe(a.goalId);
    expect(goals.list('p')).toHaveLength(1);
    const other = goals.open({ projectId: 'p', objective: 'other', criteria: 'other' });
    const again = goals.open({ projectId: 'p', objective: 'same', criteria: 'same' });
    expect(again.goalId).toBe(a.goalId);
    expect(again.goalId).not.toBe(other.goalId);
    expect(goals.list('p')).toHaveLength(2);
  });

  test('evidence completion needs a real ledger event', () => {
    const { events, goals } = book();
    const goal = goals.open({ projectId: 'p', objective: 'ship', criteria: 'evidence' });
    expect(() => goals.completeWithEvidence({ projectId: 'p', goalId: goal.goalId, evidenceEventId: 'evt-missing' })).toThrow('goal_evidence_not_found');
    const evidence = events.append({ streamId: 'evidence:1', streamType: 'system', eventType: 'RAW_EVENT_RECORDED', projectId: 'p', role: 'system', payload: { text: 'release published' } });
    expect(goals.completeWithEvidence({ projectId: 'p', goalId: goal.goalId, evidenceEventId: evidence.eventId }).status).toBe('done');
  });

  test('an empty objective is refused', () => {
    const { goals } = book();
    expect(() => goals.open({ projectId: 'p', objective: ' ', criteria: 'x' })).toThrow('goal_objective_required');
  });
});
