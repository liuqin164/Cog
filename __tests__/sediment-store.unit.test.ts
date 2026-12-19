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
  it('downgrades a superseded record and exposes the supersede chain with anchors', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    const old = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'old', confidence: 0.9, anchors: [{ eventId: 'ev1', at: 1 }] });
    const next = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'new', confidence: 0.9, anchors: [{ eventId: 'ev2', at: 2 }] });
    s.supersede(old.sedimentId, next.sedimentId);
    const downgraded = s.getById(old.sedimentId)!;
    expect(downgraded.status).toBe('superseded');
    expect(downgraded.confidence).toBeLessThanOrEqual(0.3);
    expect(downgraded.anchors).toEqual([{ eventId: 'ev1', at: 1 }]);
    expect(s.supersedeChain(old.sedimentId).map((record) => record.sedimentId)).toEqual([old.sedimentId, next.sedimentId]);
    expect(s.supersedeChain(next.sedimentId).map((record) => record.sedimentId)).toEqual([next.sedimentId]);
    db.close();
  });
  it('markDirtyByContent dirties active matching text with a generic reason', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    const target = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'cloud plan owner is zhou', confidence: 0.9, anchors: [{ eventId: 'e1', at: 1 }] });
    const other = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'unrelated note', confidence: 0.9, anchors: [{ eventId: 'e2', at: 2 }] });
    const otherProject = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p2', projectId: 'p2', text: 'cloud plan owner is zhou', confidence: 0.9, anchors: [{ eventId: 'e3', at: 3 }] });
    const reason = 'source excluded';
    expect(s.markDirtyByContent('p1', 'cloud plan', reason)).toBe(1);
    expect(s.getById(target.sedimentId)?.status).toBe('dirty');
    expect(s.getById(target.sedimentId)?.dirtyReason).toBe(reason);
    expect(s.getById(other.sedimentId)?.status).toBe('active');
    expect(s.getById(otherProject.sedimentId)?.status).toBe('active');
    db.close();
  });
  it('listByScope filters by projectId when provided', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    const p1 = s.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: 'p1 global', confidence: 0.9, anchors: [{ eventId: 'e1', at: 1 }] });
    s.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p2', text: 'p2 global', confidence: 0.9, anchors: [{ eventId: 'e2', at: 2 }] });
    expect(s.listByScope('global', 'global', { projectId: 'p1' }).map((record) => record.sedimentId)).toEqual([p1.sedimentId]);
    expect(s.listByScope('global', 'global')).toHaveLength(2);
    db.close();
  });
  it('findRelevant matches Chinese query grams and stays active and project-scoped', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    const active = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: '不对，云栖计划的负责人不是周予安，是苏晚晴', confidence: 0.9, anchors: [{ eventId: 'ev1', at: 1 }] });
    s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p2', projectId: 'p2', text: '不对，云栖计划的负责人不是周予安，是苏晚晴', confidence: 0.9, anchors: [{ eventId: 'ev2', at: 2 }] });
    s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1-old', projectId: 'p1', text: '不对，云栖计划的负责人不是周予安，是苏晚晴', confidence: 0.9, status: 'superseded', anchors: [{ eventId: 'ev3', at: 3 }] });
    expect(s.findRelevant('云栖计划谁负责', 'p1', 5).map((record) => record.sedimentId)).toEqual([active.sedimentId]);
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
  it('relevant search fallback stays project-scoped and active-only when FTS fails', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    const own = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'alpha target own', confidence: 0.9, anchors: [{ eventId: 'ev1', at: 1 }] });
    s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p2', projectId: 'p2', text: 'alpha target other project', confidence: 0.9, anchors: [{ eventId: 'ev2', at: 2 }] });
    s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1-dirty', projectId: 'p1', text: 'alpha target dirty', confidence: 0.9, status: 'dirty', anchors: [{ eventId: 'ev3', at: 3 }] });
    s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1-superseded', projectId: 'p1', text: 'alpha target superseded', confidence: 0.9, status: 'superseded', anchors: [{ eventId: 'ev4', at: 4 }] });
    db.exec('DROP TRIGGER sediments_ai; DROP TRIGGER sediments_ad; DROP TRIGGER sediments_au; DROP TABLE sediments_fts;');
    const found = s.findRelevant('alpha', 'p1', 10);
    expect(found.map((record) => record.sedimentId)).toEqual([own.sedimentId]);
    const allProjects = s.findRelevant('alpha', undefined, 10);
    expect(allProjects).toHaveLength(2);
    expect(allProjects.every((record) => record.status === 'active')).toBe(true);
    db.close();
  });
});
