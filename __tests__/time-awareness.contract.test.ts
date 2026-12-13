import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import {
  ANCHOR_KINDS,
  DAY_PHASES,
  DENSITY_LABELS,
  RHYTHM_PHASES,
  TEMPORAL_CONTEXT_FIELDS,
  TIME_AWARENESS_CONTRACT_VERSION,
  WAKE_INTENTION_EVENT_TYPES,
  WAKE_INTENTION_STATUSES,
} from '../src/temporal/index.js';
import { makeTempDir } from './helpers/tmp.js';

/** The F2 time-awareness contract (#156). */

const scratch = makeTempDir('cogmem-time-awareness-contract-');
const dbPath = join(scratch, 'memory.db');
let kernel: MemoryKernel;

beforeAll(() => {
  kernel = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
});

afterAll(() => {
  kernel.close();
});

describe('the frozen lists carry their defined values', () => {
  test('TEMPORAL_CONTEXT_FIELDS is the frozen field set, in order', () => {
    expect([...TEMPORAL_CONTEXT_FIELDS]).toEqual([
      'now',
      'timeZone',
      'localDate',
      'localTime',
      'weekday',
      'hourOfDay',
      'dayPhase',
      'weekPhase',
      'lastInteractionAt',
      'sinceLastInteractionMs',
      'silenceMs',
      'density',
      'rhythm',
      'nearestAnchor',
    ]);
  });

  test('DAY_PHASES is the frozen list, in order', () => {
    expect([...DAY_PHASES]).toEqual(['night', 'morning', 'afternoon', 'evening']);
  });

  test('DENSITY_LABELS is the frozen list, in order', () => {
    expect([...DENSITY_LABELS]).toEqual(['blank', 'quiet', 'steady', 'busy']);
  });

  test('RHYTHM_PHASES is the frozen list, in order', () => {
    expect([...RHYTHM_PHASES]).toEqual(['active', 'quiet']);
  });

  test('ANCHOR_KINDS is the frozen list, in order', () => {
    expect([...ANCHOR_KINDS]).toEqual(['wake-intention', 'prospective-memory']);
  });

  test('WAKE_INTENTION_STATUSES is the frozen list, in order', () => {
    expect([...WAKE_INTENTION_STATUSES]).toEqual(['pending', 'fired', 'cancelled']);
  });

  test('WAKE_INTENTION_EVENT_TYPES is the frozen list, in order', () => {
    expect([...WAKE_INTENTION_EVENT_TYPES]).toEqual([
      'WAKE_INTENTION_SET',
      'WAKE_INTENTION_CANCELLED',
      'WAKE_INTENTION_FIRED',
    ]);
  });

  test('the version constant is 1', () => {
    expect(TIME_AWARENESS_CONTRACT_VERSION).toBe(1);
  });
});

describe('the computed block has exactly the frozen fields', () => {
  test('Object.keys(temporalContext(...)) equals TEMPORAL_CONTEXT_FIELDS', () => {
    const now = Date.UTC(2026, 10, 10, 9, 0, 0);
    const block = kernel.temporalContext({ projectId: 'contract', now });
    expect(Object.keys(block)).toEqual([...TEMPORAL_CONTEXT_FIELDS]);
  });
});
