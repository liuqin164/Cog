import { describe, expect, test } from 'bun:test';
import { containsUnnegatedForbidden } from '../eval/sediment-ab/forbidden.js';

describe('sediment A/B forbidden token scoring', () => {
  test('ignores negated occurrences and flags unnegated ones', () => {
    expect(containsUnnegatedForbidden('目的地不是新港区创意园B栋。', '新港区创意园B栋')).toBe(false);
    expect(containsUnnegatedForbidden('目的地并非新港区创意园B栋。', '新港区创意园B栋')).toBe(false);
    expect(containsUnnegatedForbidden('现在已不再是新港区创意园B栋。', '新港区创意园B栋')).toBe(false);
    expect(containsUnnegatedForbidden('目的地在新港区创意园B栋。', '新港区创意园B栋')).toBe(true);
    expect(containsUnnegatedForbidden('不是新港区创意园B栋，而是新港区创意园B栋。', '新港区创意园B栋')).toBe(true);
    expect(containsUnnegatedForbidden('不是A而是A', 'A')).toBe(true);
    expect(containsUnnegatedForbidden('不是很好，在新港区创意园B栋', '新港区创意园B栋')).toBe(true);
    expect(containsUnnegatedForbidden('不是新港区创意园B栋', '新港区创意园B栋')).toBe(false);
    expect(containsUnnegatedForbidden('没有新港区创意园B栋', '新港区创意园B栋')).toBe(false);
  });
});
