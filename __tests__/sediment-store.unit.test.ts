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
  it('decays unrecoled sediments into warm and archive tiers and drops archived rows from recall', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const fresh = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'fresh note', confidence: 0.9, anchors: [{ eventId: 'e1', at: 1 }], createdAt: now - 2 * day });
    const warm = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'warm note', confidence: 0.9, anchors: [{ eventId: 'e2', at: 2 }], createdAt: now - 10 * day });
    const stale = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'stale note', confidence: 0.9, anchors: [{ eventId: 'e3', at: 3 }], createdAt: now - 40 * day });
    const recalled = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'recalled note', confidence: 0.9, anchors: [{ eventId: 'e4', at: 4 }], createdAt: now - 40 * day });
    expect(s.findRelevant('recalled', 'p1', 5).map((record) => record.sedimentId)).toEqual([recalled.sedimentId]);
    expect(s.getById(recalled.sedimentId)?.lastRecalledAt).toBeUndefined();
    s.touchRecalled([recalled.sedimentId]);
    expect(s.getById(recalled.sedimentId)?.lastRecalledAt).toBeGreaterThan(0);
    expect(s.decay(now)).toEqual({ hot: 2, warm: 1, archived: 1 });
    expect(s.getById(fresh.sedimentId)?.tier).toBe('hot');
    expect(s.getById(warm.sedimentId)?.tier).toBe('warm');
    expect(s.getById(stale.sedimentId)).toMatchObject({ tier: 'archive', status: 'archived', text: 'stale note', anchors: [{ eventId: 'e3', at: 3 }] });
    expect(s.getById(recalled.sedimentId)?.status).toBe('active');
    expect(s.findRelevant('stale', 'p1', 5)).toHaveLength(0);
    const activeIds = s.listByScope('node', 'p1').map((record) => record.sedimentId);
    expect(activeIds).toHaveLength(3);
    expect(activeIds).not.toContain(stale.sedimentId);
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
  it('searches beyond 100 active rows and dedups near duplicates before applying the limit', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    for (let index = 0; index < 120; index += 1) {
      s.insert({ layer: 'topic', kind: 'conclusion', scopeKey: `unrelated-${index}`, projectId: 'p1', text: `无关记录${index}`, confidence: 0.8, anchors: [{ eventId: `e-${index}`, at: index }], createdAt: index, updatedAt: index });
    }
    const target = s.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'target', projectId: 'p1', text: '隐藏目标由苏晚晴负责', confidence: 0.8, anchors: [{ eventId: 'e-target', at: 200 }], createdAt: 200, updatedAt: 200 });
    expect(s.findRelevant('隐藏目标谁负责', 'p1', 3).map((record) => record.sedimentId)).toEqual([target.sedimentId]);
    const first = s.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'a', projectId: 'p1', text: '云栖计划由苏晚晴负责', confidence: 0.8, anchors: [{ eventId: 'e-a', at: 1 }] });
    const second = s.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'b', projectId: 'p1', text: '云栖计划目前由苏晚晴负责', confidence: 0.8, anchors: [{ eventId: 'e-b', at: 2 }] });
    const found = s.findRelevant('云栖计划谁负责', 'p1', 5).filter((record) => record.sedimentId === first.sedimentId || record.sedimentId === second.sedimentId);
    expect(found).toHaveLength(1);
    expect(found[0]?.anchors.map((anchor) => anchor.eventId).sort()).toEqual(['e-a', 'e-b']);
    expect(s.findRelevant('云栖计划谁负责', 'p1', 1)).toHaveLength(1);
    db.close();
  });
  it('prunes archived text from active node/global parents and restores archived records', () => {
    const db = new Database(':memory:');
    const s = new SedimentStore(db);
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const old = s.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'old', projectId: 'p1', text: '旧项目由陈默负责', confidence: 0.8, anchors: [{ eventId: 'e-old', at: 1 }], createdAt: now - 40 * day, updatedAt: now - 40 * day });
    const parent = s.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: '旧项目由陈默负责 新项目由苏晚晴负责', confidence: 0.8, anchors: [{ eventId: 'e-old', at: 1 }, { eventId: 'e-new', at: 2 }], createdAt: now, updatedAt: now });
    expect(s.decay(now).archived).toBe(1);
    expect(s.getById(old.sedimentId)).toMatchObject({ status: 'archived', tier: 'archive', text: '旧项目由陈默负责' });
    expect(s.getById(parent.sedimentId)?.text).toBe('新项目由苏晚晴负责');
    expect(s.restore(old.sedimentId, now)).toMatchObject({ status: 'active', tier: 'hot', text: '旧项目由陈默负责' });
    expect(s.findRelevant('旧项目谁负责', 'p1', 5).map((record) => record.sedimentId)).toContain(old.sedimentId);
    expect(s.decay(now + 1).archived).toBe(0);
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
