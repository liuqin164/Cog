import { describe, expect, it } from 'bun:test';
import Database from 'bun:sqlite';
import { SedimentStore } from '../src/store/SedimentStore.js';

describe('SedimentStore', () => {
  it('inserts, lists by scope, supersede, dirty by anchor', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    const r = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'e1', projectId: 'p1', text: 'node conclusion', confidence: 0.9, anchors: [{ eventId: 'ev1', at: 1 }] });
    expect(s.getById(r.sedimentId)?.text).toContain('conclusion');
    expect(s.listByScope('node', 'e1')).toHaveLength(1);
    s.supersede(r.sedimentId);
    expect(s.listByScope('node', 'e1')).toHaveLength(0);
    const r2 = s.insert({ layer: 'node', kind: 'decision', scopeKey: 'e1', projectId: 'p1', text: 'decision', confidence: 0.8, anchors: [{ eventId: 'ev2', at: 2 }] });
    expect(s.markDirtyByAnchor('ev2', 'source corrected')).toBe(1);
    expect(s.getById(r2.sedimentId)?.status).toBe('dirty');
    expect(s.listDirty()).toHaveLength(1);
    db.close();
  });
  it('global list and relevant search', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    s.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', text: 'owner prefers concise replies', confidence: 0.95, anchors: [{ eventId: 'ev0', at: 0 }] });
    expect(s.listGlobal()).toHaveLength(1);
    expect(s.findRelevant('concise', 'p1', 3)).toHaveLength(1);
    db.close();
  });
});
