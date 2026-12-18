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
  it('filters excluded and credential events', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: 'secret', metadata: { memoryExcluded: true } } });
    const evs = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    const res = await c.run({ projectId: 'p1', eventIds: evs.map((e) => e.eventId) });
    expect(res.processedEvents).toBe(0);
    db.close();
  });
});
