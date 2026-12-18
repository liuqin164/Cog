import { describe, expect, it } from 'bun:test';
import Database from 'bun:sqlite';
import { EventStore } from '../src/store/EventStore.js';
import { SedimentStore } from '../src/store/SedimentStore.js';
import { SedimentCompiler } from '../src/sediment/SedimentCompiler.js';

describe('SedimentCompiler', () => {
  it('incremental compile creates node/global/topic sediments with anchors', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '项目 Atlas 进度讨论 主题 认证' } });
    const evs = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    const res = await c.run({ projectId: 'p1', eventIds: evs.map((e) => e.eventId) });
    expect(res.created).toBeGreaterThan(0);
    const node = ss.listByScope('node', 'p1');
    expect(node.length).toBe(1);
    expect(node[0].anchors.length).toBeGreaterThan(0);
    expect(ss.listGlobal().length).toBe(1);
    db.close();
  });
  it('supersedes old conclusion on recompile', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: 'first' } });
    const evs1 = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    await c.run({ projectId: 'p1', eventIds: evs1.map((e) => e.eventId) });
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: 'second' } });
    const evs2 = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    await c.run({ projectId: 'p1', eventIds: evs2.map((e) => e.eventId) });
    expect(ss.listByScope('node', 'p1').length).toBe(1);
    const activeId = ss.listByScope('node', 'p1')[0].sedimentId;
    const all = ss.listByScope('node','p1', { includeDirty: true });
    expect(all.length).toBe(2);
    const superseded = all.find((r) => r.status === 'superseded');
    expect(superseded?.supersededBySedimentId).toBe(activeId);
    db.close();
  });
  it('correction batch drops stale facts from active conclusions and old topics', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    const oldRecords = ss.listAll({ projectId: 'p1', limit: 100 });
    const oldIds = oldRecords.map((record) => record.sedimentId);
    expect(oldIds.length).toBeGreaterThan(0);
    const correctionEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴' } });
    const allEvents = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    await c.run({ projectId: 'p1', eventIds: allEvents.map((e) => e.eventId) });
    const all = ss.listAll({ projectId: 'p1', limit: 100 });
    const activeConclusions = all.filter((record) => record.status === 'active' && record.kind === 'conclusion');
    expect(activeConclusions.length).toBeGreaterThan(0);
    for (const record of activeConclusions) {
      expect(record.text).toContain('苏晚晴');
      expect(record.text).not.toContain('由周予安负责');
      expect(record.anchors.map((anchor) => anchor.eventId)).toContain(correctionEvent.eventId);
    }
    expect((es.getEvent(oldEvent.eventId)?.payload as { text?: string } | undefined)?.text).toBe('云栖计划由周予安负责');
    expect((es.getEvent(correctionEvent.eventId)?.payload as { text?: string } | undefined)?.text).toContain('苏晚晴');
    for (const id of oldIds) {
      const old = ss.getById(id);
      expect(old?.status).toBe('superseded');
      expect(old?.anchors.map((anchor) => anchor.eventId)).toContain(oldEvent.eventId);
      const target = old?.supersededBySedimentId ? ss.getById(old.supersededBySedimentId) : null;
      expect(target?.status).toBe('active');
      expect(target?.layer).toBe(old?.layer);
      expect(target?.scopeKey).toBe(old?.scopeKey);
      expect(target?.kind).toBe(old?.kind);
      expect(target?.text).toContain('苏晚晴');
      expect(target?.text).not.toContain('由周予安负责');
      for (const anchor of old?.anchors ?? []) expect(es.getEvent(anchor.eventId)).not.toBeNull();
      for (const anchor of target?.anchors ?? []) expect(es.getEvent(anchor.eventId)).not.toBeNull();
    }
    db.close();
  });
  it('correction batch leaves unrelated topic scopes untouched', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const unrelatedEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '青禾项目主要是收银系统' } });
    await c.run({ projectId: 'p1', eventIds: [unrelatedEvent.eventId] });
    const unrelatedTopics = ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active', limit: 100 });
    expect(unrelatedTopics.length).toBeGreaterThan(0);
    const snapshots = unrelatedTopics.map((record) => ({ id: record.sedimentId, text: record.text }));
    const correctionEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴' } });
    const allEvents = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    await c.run({ projectId: 'p1', eventIds: allEvents.map((e) => e.eventId) });
    expect(ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active', limit: 100 }).filter((record) => record.anchors.some((anchor) => anchor.eventId === correctionEvent.eventId)).every((record) => record.text.includes('苏晚晴'))).toBe(true);
    for (const snapshot of snapshots) {
      const record = ss.getById(snapshot.id);
      expect(record?.status).toBe('active');
      expect(record?.text).toBe(snapshot.text);
    }
    db.close();
  });
  it('recompiling an unrelated fact keeps superseded history out of active text and preserves the chain', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    const oldIds = ss.listAll({ projectId: 'p1', limit: 100 }).map((record) => record.sedimentId);
    const correctionEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId, correctionEvent.eventId] });
    const activeAfterCorrection = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 });
    const successors = new Map<string, string>();
    for (const oldId of oldIds) {
      const old = ss.getById(oldId);
      expect(old?.status).toBe('superseded');
      const successor = old?.supersededBySedimentId ?? '';
      expect(activeAfterCorrection.some((record) => record.sedimentId === successor)).toBe(true);
      successors.set(oldId, successor);
    }
    const rejected = ss.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: '云栖计划由周予安负责 rejected stale', confidence: 0.5, status: 'rejected', anchors: [{ eventId: oldEvent.eventId, at: 1 }] });
    const unrelatedEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 3, payload: { text: '青禾项目周五演示收银流程' } });
    await c.run({ projectId: 'p1', eventIds: [unrelatedEvent.eventId] });
    const activeConclusions = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).filter((record) => record.kind === 'conclusion');
    expect(activeConclusions.length).toBeGreaterThan(0);
    for (const record of activeConclusions) {
      expect(record.text).not.toContain('由周予安负责');
      expect(record.text).not.toContain('rejected stale');
    }
    for (const [oldId, successor] of successors) {
      const old = ss.getById(oldId);
      expect(old?.status).toBe('superseded');
      expect(old?.supersededBySedimentId).toBe(successor);
      const mid = ss.getById(successor);
      expect(mid).not.toBeNull();
      if (mid?.status === 'superseded') expect(mid.supersededBySedimentId).toBeTruthy();
    }
    expect(ss.getById(rejected.sedimentId)?.status).toBe('rejected');
    db.close();
  });
  it('non-correction incremental compile keeps unrelated kinds untouched', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const decisionEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '周会决定采用新的库存盘点模块' } });
    await c.run({ projectId: 'p1', eventIds: [decisionEvent.eventId] });
    const decisionBefore = ss.listByScope('node', 'p1').find((record) => record.kind === 'decision');
    expect(decisionBefore).toBeDefined();
    const conclusionEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '今天天气不错' } });
    await c.run({ projectId: 'p1', eventIds: [conclusionEvent.eventId] });
    const decisionAfter = ss.getById(decisionBefore!.sedimentId);
    expect(decisionAfter?.status).toBe('active');
    expect(decisionAfter?.text).toBe(decisionBefore!.text);
    expect(decisionAfter?.anchors.map((anchor) => anchor.eventId)).toEqual([decisionEvent.eventId]);
    expect(ss.listByScope('node', 'p1', { includeDirty: true, kind: 'decision' }).length).toBe(1);
    expect(ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')?.text).toContain('今天天气不错');
    db.close();
  });
  it('filters excluded and credential events', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: 'secret', metadata: { memoryExcluded: true } } });
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: `接口密钥是 ${['sk', 'abcdefghijklmnopqrstuvwx'].join('-')}` } });
    const evs = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    const res = await c.run({ projectId: 'p1', eventIds: evs.map((e) => e.eventId) });
    expect(res.processedEvents).toBe(0);
    expect(ss.listAll({ projectId: 'p1', limit: 100 }).length).toBe(0);
    db.close();
  });
});
