import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import {
  SURFACING_FEEDBACK_API_METHODS,
  SURFACING_FEEDBACK_AUDIT_FIELDS,
  SURFACING_FEEDBACK_CONTRACT_VERSION,
  SURFACING_FEEDBACK_ERROR_CODES,
  SURFACING_FEEDBACK_EVENT_FIELDS,
  SURFACING_FEEDBACK_EVENT_TYPES,
  SURFACING_FEEDBACK_OUTCOMES,
  SURFACING_FEEDBACK_RESUME_FIELDS,
  SURFACING_FEEDBACK_RULES,
  SURFACING_FEEDBACK_RULE_FIELDS,
  SURFACING_FEEDBACK_STATE_FIELDS,
  SURFACING_FEEDBACK_TYPES,
  SURFACING_FEEDBACK_TYPE_FIELDS,
  SURFACING_SOURCES,
  SurfacingCandidates,
} from '../src/surfacing/index.js';
import { makeTempDir } from './helpers/tmp.js';

/**
 * The F7 surfacing-feedback contract (#161).
 *
 * The behaviour tests are the ticket's acceptance: three consecutive ignores measurably reduce that
 * type's proactive frequency (and removing the feedback port restores it), a stop holds the type at
 * zero until an explicit resume, throttling does not touch another type, the state reads back and
 * reconciles with the ledger audit, and the frozen rules are readable in the state.
 */

const scratch = makeTempDir('cogmem-surfacing-feedback-');
const dbPath = join(scratch, 'memory.db');
let kernel: MemoryKernel;
let backend: KernelAgentMemoryBackend;

const now = Date.UTC(2026, 10, 14, 12, 0, 0);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

beforeAll(() => {
  kernel = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
  backend = new KernelAgentMemoryBackend(kernel);
});

afterAll(() => {
  kernel.close();
});

let seq = 0;
function writeTurn(projectId: string, content: string, occurredAt = now - 60_000) {
  seq += 1;
  return kernel.recordRawEvent({
    threadId: `thread-${projectId}-${seq}`,
    sessionId: `session-${projectId}-${seq}`,
    projectId,
    role: 'user',
    content,
    occurredAt,
  });
}

async function seedProfile(projectId: string): Promise<void> {
  await kernel.ingest({ content: '我喜欢喝乌龙茶。', projectId });
  kernel.profile.compile({ projectId });
}

function proactive(projectId: string, at: number) {
  return backend.surfacingCandidates({ projectId, channel: 'proactive', now: at, limit: 50 });
}

function count(result: ReturnType<typeof proactive>, source: (typeof SURFACING_SOURCES)[number]): number {
  return result.candidates.filter((candidate) => candidate.source === source).length;
}

function candidateOf(result: ReturnType<typeof proactive>, source: (typeof SURFACING_SOURCES)[number]) {
  const candidate = result.candidates.find((entry) => entry.source === source);
  if (!candidate) throw new Error(`no ${source} candidate`);
  return candidate;
}

describe('the frozen lists carry their defined values', () => {
  test('SURFACING_FEEDBACK_TYPES is the frozen list, in order, and matches SURFACING_SOURCES', () => {
    expect([...SURFACING_FEEDBACK_TYPES]).toEqual([
      'wake-intention',
      'prospective-memory',
      'profile',
      'procedure',
      'commitment',
      'ledger',
      'proactivity-summary',
    ]);
    expect(SURFACING_FEEDBACK_TYPES).toEqual([...SURFACING_SOURCES]);
  });

  test('SURFACING_FEEDBACK_OUTCOMES and SURFACING_FEEDBACK_EVENT_TYPES are the frozen lists, in order', () => {
    expect([...SURFACING_FEEDBACK_OUTCOMES]).toEqual(['engaged', 'ignored', 'stopped', 'snoozed']);
    expect([...SURFACING_FEEDBACK_EVENT_TYPES]).toEqual([
      'SURFACING_DELIVERED',
      'SURFACING_FEEDBACK_RECORDED',
      'SURFACING_TYPE_RESUMED',
    ]);
  });

  test('the feedback-event, resume-event and audit field sets are frozen, in order', () => {
    expect([...SURFACING_FEEDBACK_EVENT_FIELDS]).toEqual([
      'eventId',
      'projectId',
      'candidateId',
      'type',
      'outcome',
      'sourceRefs',
      'occurredAt',
    ]);
    expect([...SURFACING_FEEDBACK_RESUME_FIELDS]).toEqual(['eventId', 'projectId', 'type', 'occurredAt']);
    expect([...SURFACING_FEEDBACK_AUDIT_FIELDS]).toEqual([
      'eventId',
      'eventType',
      'type',
      'candidateId',
      'outcome',
      'sourceRefs',
      'occurredAt',
    ]);
  });

  test('SURFACING_FEEDBACK_RULES and its field list are frozen', () => {
    expect([...SURFACING_FEEDBACK_RULE_FIELDS]).toEqual([
      'ignoredThreshold',
      'maxLevel',
      'baseCooldownMs',
      'ignoreAfterMs',
    ]);
    expect(SURFACING_FEEDBACK_RULES).toEqual({
      ignoredThreshold: 3,
      maxLevel: 3,
      baseCooldownMs: 21_600_000,
      ignoreAfterMs: 86_400_000,
    });
  });

  test('the state, type-state, API and error field sets are frozen, in order', () => {
    expect([...SURFACING_FEEDBACK_STATE_FIELDS]).toEqual(['projectId', 'now', 'rules', 'types', 'stoppedTypes']);
    expect([...SURFACING_FEEDBACK_TYPE_FIELDS]).toEqual([
      'type',
      'consecutiveIgnored',
      'level',
      'ignoredCount',
      'engagedCount',
      'stopped',
      'stoppedAt',
      'lastIgnoredAt',
      'cooldownUntil',
    ]);
    expect([...SURFACING_FEEDBACK_API_METHODS]).toEqual(['record', 'state', 'resume', 'audit', 'deliver', 'pending']);
    expect([...SURFACING_FEEDBACK_ERROR_CODES]).toEqual([
      'project_id_required',
      'surfacing_candidate_id_required',
      'invalid_surfacing_feedback_type',
      'invalid_surfacing_feedback_outcome',
      'invalid_surfacing_feedback_now',
      'invalid_surfacing_feedback_source_refs',
    ]);
    expect(SURFACING_FEEDBACK_CONTRACT_VERSION).toBe(1);
  });
});

describe('a reaction is a ledger row', () => {
  test('the event carries the candidate id, its type and its source refs', () => {
    const projectId = 'feedback-record';
    writeTurn(projectId, '今天下午喝了一杯咖啡。');
    const candidate = candidateOf(proactive(projectId, now), 'ledger');

    const record = backend.recordSurfacingFeedback({
      projectId,
      candidateId: candidate.candidateId,
      outcome: 'ignored',
      sourceRefs: candidate.sourceRefs,
      now,
    });

    expect(Object.keys(record)).toEqual([...SURFACING_FEEDBACK_EVENT_FIELDS]);
    expect(record.type).toBe('ledger');
    expect(record.outcome).toBe('ignored');
    expect(record.candidateId).toBe(candidate.candidateId);
    expect(record.sourceRefs).toEqual(candidate.sourceRefs);

    const audit = kernel.surfacingFeedback.audit({ projectId });
    expect(audit.length).toBe(1);
    expect(Object.keys(audit[0]!)).toEqual([...SURFACING_FEEDBACK_AUDIT_FIELDS]);
    expect(audit[0]!.candidateId).toBe(candidate.candidateId);
    expect(audit[0]!.type).toBe('ledger');
    expect(audit[0]!.sourceRefs).toEqual(candidate.sourceRefs);
    expect(audit[0]!.occurredAt).toBe(now);
  });
});

describe('a delivery is a pending ledger row', () => {
  test('it survives a second reader, is resolved by feedback, and snoozed is not ignored', () => {
    const projectId = 'feedback-pending';
    const candidateId = 'surfacing:commitment:bread-address';
    backend.deliverSurfacing({ projectId, candidateId, content: '把面包店地址发你', now });

    expect(backend.surfacingPending({ projectId })).toEqual([
      { candidateId, type: 'commitment', content: '把面包店地址发你', sourceRefs: [], deliveredAt: now },
    ]);
    expect(new KernelAgentMemoryBackend(kernel).surfacingPending({ projectId })).toHaveLength(1);

    backend.recordSurfacingFeedback({ projectId, candidateId, outcome: 'snoozed', now: now + 1 });
    const commitment = backend.surfacingFeedbackState({ projectId, now: now + 1 })
      .types.find((entry) => entry.type === 'commitment')!;
    expect(commitment.ignoredCount).toBe(0);
    expect(commitment.consecutiveIgnored).toBe(0);
    expect(commitment.engagedCount).toBe(0);
    expect(backend.surfacingPending({ projectId })).toHaveLength(0);
    expect(kernel.surfacingFeedback.audit({ projectId }).map((row) => row.eventType)).toEqual([
      'SURFACING_DELIVERED',
      'SURFACING_FEEDBACK_RECORDED',
    ]);
  });
});

describe('three consecutive ignores reduce that type’s proactive frequency', () => {
  test('the measured appearance count drops to zero, and removing the feedback port restores it', () => {
    const projectId = 'feedback-throttle';
    writeTurn(projectId, '今天下午喝了一杯咖啡。');
    const instants = [now + 3 * HOUR, now + 4 * HOUR, now + 5 * HOUR];
    const baseline = instants.map((at) => count(proactive(projectId, at), 'ledger'));
    expect(baseline.every((value) => value > 0)).toBe(true);

    const candidate = candidateOf(proactive(projectId, now), 'ledger');
    for (let index = 0; index < 3; index += 1) {
      backend.recordSurfacingFeedback({
        projectId,
        candidateId: candidate.candidateId,
        outcome: 'ignored',
        now: now + index * HOUR,
      });
    }

    const after = instants.map((at) => count(proactive(projectId, at), 'ledger'));
    expect(after).toEqual([0, 0, 0]);
    expect(baseline.reduce((sum, value) => sum + value, 0)).toBeGreaterThan(after.reduce((sum, value) => sum + value, 0));

    // The withhold is visible with its reason, not silently dropped.
    const withheld = proactive(projectId, instants[0]!).withheld.find((entry) => entry.source === 'ledger');
    expect(withheld?.reason).toContain('modulation=throttled');
    expect(withheld?.reason).toContain('channel=withheld:modulation');
    const step = withheld?.decisionTrace.steps.find((entry) => entry.rule === 'modulation');
    expect(step?.outcome).toBe('throttled');
    expect(step?.detail.type).toBe('ledger');
    expect(step?.detail.level).toBe(1);

    // Removing the feedback port is removing the modulation: the same instants surface again.
    const unmodulated = new SurfacingCandidates({
      events: kernel.eventStore,
      profile: kernel.profile,
      wakeIntentions: kernel.wakeIntentions,
      prospectiveMemories: kernel.prospectiveMemoryService,
      occasionScope: kernel.occasionScope,
    });
    expect(instants.map((at) => unmodulated.candidates({ projectId, channel: 'proactive', now: at, limit: 50 })
      .candidates.filter((entry) => entry.source === 'ledger').length)).toEqual(baseline);
  });

  test('an engaged reaction restores the frequency after the ignores', () => {
    const projectId = 'feedback-engaged';
    writeTurn(projectId, '今天下午喝了一杯咖啡。');
    const candidate = candidateOf(proactive(projectId, now), 'ledger');
    for (let index = 0; index < 3; index += 1) {
      backend.recordSurfacingFeedback({
        projectId,
        candidateId: candidate.candidateId,
        outcome: 'ignored',
        now: now + index * HOUR,
      });
    }
    expect(count(proactive(projectId, now + 3 * HOUR), 'ledger')).toBe(0);

    backend.recordSurfacingFeedback({
      projectId,
      candidateId: candidate.candidateId,
      outcome: 'engaged',
      now: now + 3 * HOUR,
    });
    const state = kernel.surfacingFeedback.state({ projectId, now: now + 4 * HOUR });
    const ledger = state.types.find((entry) => entry.type === 'ledger')!;
    expect(ledger.consecutiveIgnored).toBe(0);
    expect(ledger.level).toBe(0);
    expect(ledger.cooldownUntil).toBeNull();
    expect(count(proactive(projectId, now + 4 * HOUR), 'ledger')).toBeGreaterThan(0);
  });
});

describe('a stop holds the type until the owner resumes it', () => {
  test('zero for thirty days without a resume, restored by an explicit resume', async () => {
    const projectId = 'feedback-stop';
    await seedProfile(projectId);
    writeTurn(projectId, '今天下午喝了一杯咖啡。');
    const candidate = candidateOf(proactive(projectId, now), 'profile');
    backend.recordSurfacingFeedback({ projectId, candidateId: candidate.candidateId, outcome: 'stopped', now });

    const stopped = proactive(projectId, now + DAY);
    expect(count(stopped, 'profile')).toBe(0);
    expect(count(stopped, 'ledger')).toBeGreaterThan(0);
    expect(kernel.surfacingFeedback.state({ projectId, now: now + DAY }).stoppedTypes).toEqual(['profile']);
    expect(count(proactive(projectId, now + 30 * DAY), 'profile')).toBe(0);

    backend.resumeSurfacingType({ projectId, type: 'profile', now: now + 31 * DAY });
    expect(count(proactive(projectId, now + 32 * DAY), 'profile')).toBeGreaterThan(0);
    expect(kernel.surfacingFeedback.state({ projectId, now: now + 32 * DAY }).stoppedTypes).toEqual([]);
    const resumeRow = kernel.surfacingFeedback.audit({ projectId })
      .find((entry) => entry.eventType === 'SURFACING_TYPE_RESUMED')!;
    expect(Object.keys(resumeRow)).toEqual(['eventId', 'eventType', 'type', 'sourceRefs', 'occurredAt']);
  });
});

describe('throttling is per type', () => {
  test('ignoring the ledger type leaves the profile type surfacing', async () => {
    const projectId = 'feedback-isolation';
    await seedProfile(projectId);
    writeTurn(projectId, '今天下午喝了一杯咖啡。');
    const candidate = candidateOf(proactive(projectId, now), 'ledger');
    for (let index = 0; index < 3; index += 1) {
      backend.recordSurfacingFeedback({
        projectId,
        candidateId: candidate.candidateId,
        outcome: 'ignored',
        now: now + index * HOUR,
      });
    }

    const result = proactive(projectId, now + 3 * HOUR);
    expect(count(result, 'ledger')).toBe(0);
    expect(count(result, 'profile')).toBeGreaterThan(0);
    expect(result.withheld.some((entry) => entry.source === 'profile')).toBe(false);
  });
});

describe('the state is readable and reconciles with the ledger', () => {
  test('counts, level, cooldown and stopped list read back from the same rows', () => {
    const projectId = 'feedback-state';
    writeTurn(projectId, '今天下午喝了一杯咖啡。');
    const candidate = candidateOf(proactive(projectId, now), 'ledger');
    for (let index = 0; index < 3; index += 1) {
      backend.recordSurfacingFeedback({
        projectId,
        candidateId: candidate.candidateId,
        outcome: 'ignored',
        now: now + index * HOUR,
      });
    }

    const state = kernel.surfacingFeedback.state({ projectId, now: now + 3 * HOUR });
    expect(Object.keys(state)).toEqual([...SURFACING_FEEDBACK_STATE_FIELDS]);
    expect(state.types.map((entry) => entry.type)).toEqual([...SURFACING_FEEDBACK_TYPES]);
    for (const entry of state.types) expect(Object.keys(entry)).toEqual([...SURFACING_FEEDBACK_TYPE_FIELDS]);

    const ledger = state.types.find((entry) => entry.type === 'ledger')!;
    expect(ledger.ignoredCount).toBe(3);
    expect(ledger.consecutiveIgnored).toBe(3);
    expect(ledger.level).toBe(1);
    expect(ledger.lastIgnoredAt).toBe(now + 2 * HOUR);
    expect(ledger.cooldownUntil).toBe(now + 2 * HOUR + SURFACING_FEEDBACK_RULES.baseCooldownMs);
    expect(ledger.stopped).toBe(false);
    expect(state.stoppedTypes).toEqual([]);
    expect(state.rules).toEqual(SURFACING_FEEDBACK_RULES);

    const audit = kernel.surfacingFeedback.audit({ projectId });
    expect(audit.map((entry) => entry.occurredAt)).toEqual([now, now + HOUR, now + 2 * HOUR]);
    expect(audit.every((entry) => entry.outcome === 'ignored' && entry.type === 'ledger')).toBe(true);
    expect(audit.length).toBe(ledger.ignoredCount);
  });
});

describe('the asked channel is not modulated', () => {
  test('a stopped type still answers a question', () => {
    const projectId = 'feedback-asked';
    writeTurn(projectId, '今天下午喝了一杯咖啡。');
    const candidate = candidateOf(proactive(projectId, now), 'ledger');
    backend.recordSurfacingFeedback({ projectId, candidateId: candidate.candidateId, outcome: 'stopped', now });

    const asked = backend.surfacingCandidates({ projectId, channel: 'asked', now: now + HOUR, query: '咖啡' });
    const found = asked.candidates.find((entry) => entry.source === 'ledger');
    expect(found).toBeDefined();
    expect(found?.decisionTrace.steps.find((step) => step.rule === 'modulation')?.outcome).toBe('not-applicable');
  });
});

describe('the frozen errors are thrown', () => {
  test('each refusal names itself', () => {
    expect(() => kernel.surfacingFeedback.record({ projectId: '', candidateId: 'surfacing:ledger:x', outcome: 'ignored' }))
      .toThrow('project_id_required');
    expect(() => kernel.surfacingFeedback.record({ projectId: 'p', candidateId: '', outcome: 'ignored' }))
      .toThrow('surfacing_candidate_id_required');
    expect(() => kernel.surfacingFeedback.record({ projectId: 'p', candidateId: 'surfacing:topic:x', outcome: 'ignored' }))
      .toThrow('invalid_surfacing_feedback_type');
    expect(() => kernel.surfacingFeedback.record({ projectId: 'p', candidateId: 'surfacing:ledger:', outcome: 'ignored' }))
      .toThrow('invalid_surfacing_feedback_type');
    expect(() => kernel.surfacingFeedback.record({ projectId: 'p', candidateId: 'surfacing:ledger:x', outcome: 'maybe' as never }))
      .toThrow('invalid_surfacing_feedback_outcome');
    expect(() => kernel.surfacingFeedback.record({ projectId: 'p', candidateId: 'surfacing:ledger:x', outcome: 'ignored', now: Number.NaN }))
      .toThrow('invalid_surfacing_feedback_now');
    expect(() => kernel.surfacingFeedback.record({ projectId: 'p', candidateId: 'surfacing:ledger:x', outcome: 'ignored', sourceRefs: 'nope' as never }))
      .toThrow('invalid_surfacing_feedback_source_refs');
    expect(() => kernel.surfacingFeedback.resume({ projectId: 'p', type: 'topic' as never }))
      .toThrow('invalid_surfacing_feedback_type');
    expect(() => kernel.surfacingFeedback.resume({ projectId: '', type: 'ledger' }))
      .toThrow('project_id_required');
  });
});
