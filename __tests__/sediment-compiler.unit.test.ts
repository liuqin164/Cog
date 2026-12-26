import { describe, expect, it, setSystemTime } from 'bun:test';
import Database from 'bun:sqlite';
import { join } from 'node:path';
import { EventStore } from '../src/store/EventStore.js';
import { SedimentStore } from '../src/store/SedimentStore.js';
import { createMemoryKernel } from '../src/factory.js';
import { ModelRegistry } from '../src/models/ModelRegistry.js';
import type { TextGenerateFn } from '../src/models/ModelRole.js';
import { isCorrection, SedimentCompiler } from '../src/sediment/SedimentCompiler.js';
import { makeTempDir } from './helpers/tmp.js';

describe('SedimentCompiler', () => {
  it('incremental compile creates node and topic sediments without global for ordinary chat', async () => {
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
    expect(ss.listGlobal().length).toBe(0);
    expect(ss.listByScope('topic', '认证').length).toBe(1);
    db.close();
  });
  it('only compiles global records from profile, principle, and goal cues with a 300-char cap', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const cue = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '我的长期目标是成为可靠工程师，必须坚持原则' } });
    const ordinary = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '今天午饭吃面' } });
    await c.run({ projectId: 'p1', eventIds: [cue.eventId, ordinary.eventId] });
    const globals = ss.listGlobal('p1');
    expect(globals).toHaveLength(1);
    expect(globals[0].text).toContain('长期目标');
    expect(globals[0].text).not.toContain('午饭');
    expect(globals[0].anchors.map((anchor) => anchor.eventId)).toEqual([cue.eventId]);
    const longCue = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p2', role: 'user', occurredAt: 3, payload: { text: `我的原则是${'甲'.repeat(400)}` } });
    await c.run({ projectId: 'p2', eventIds: [longCue.eventId] });
    const capped = ss.listGlobal('p2');
    expect(capped).toHaveLength(1);
    expect(capped[0].text.length).toBe(300);
    expect(capped[0].text.startsWith('我的原则是')).toBe(true);
    db.close();
  });
  it('isolates global and same-name topic scopes across projects', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const p1Event = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '青禾 我的原则是甲负责' } });
    await c.run({ projectId: 'p1', eventIds: [p1Event.eventId] });
    const p1Records = ss.listAll({ projectId: 'p1', limit: 100 });
    const p1Ids = p1Records.map((record) => record.sedimentId);
    const p1Global = ss.listGlobal('p1')[0];
    expect(p1Global?.text).toContain('甲');
    const p2Event = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p2', role: 'user', occurredAt: 2, payload: { text: '青禾 我的原则是乙负责' } });
    await c.run({ projectId: 'p2', eventIds: [p2Event.eventId] });
    for (const id of p1Ids) expect(ss.getById(id)?.status).toBe('active');
    const p1Globals = ss.listGlobal('p1');
    const p2Globals = ss.listGlobal('p2');
    expect(p1Globals).toHaveLength(1);
    expect(p2Globals).toHaveLength(1);
    expect(p1Globals[0].sedimentId).toBe(p1Global!.sedimentId);
    expect(p1Globals[0].text).toContain('甲');
    expect(p1Globals[0].text).not.toContain('乙');
    expect(p2Globals[0].text).toContain('乙');
    expect(p2Globals[0].text).not.toContain('甲');
    for (const record of ss.listAll({ projectId: 'p1', status: 'active', limit: 100 })) expect(record.text).not.toContain('乙');
    for (const record of ss.listAll({ projectId: 'p2', status: 'active', limit: 100 })) expect(record.text).not.toContain('甲');
    const p1Topics = ss.listByScope('topic', '青禾', { projectId: 'p1' });
    const p2Topics = ss.listByScope('topic', '青禾', { projectId: 'p2' });
    expect(p1Topics).toHaveLength(1);
    expect(p2Topics).toHaveLength(1);
    expect(p1Topics[0].status).toBe('active');
    expect(p2Topics[0].status).toBe('active');
    expect(p1Topics[0].text).toContain('甲');
    expect(p1Topics[0].text).not.toContain('乙');
    expect(p2Topics[0].text).toContain('乙');
    expect(p2Topics[0].text).not.toContain('甲');
    expect(p1Topics[0].anchors.map((anchor) => anchor.eventId)).toEqual([p1Event.eventId]);
    expect(p2Topics[0].anchors.map((anchor) => anchor.eventId)).toEqual([p2Event.eventId]);
    expect(ss.listAll({ projectId: 'p1', status: 'superseded', limit: 100 })).toHaveLength(0);
    expect(ss.listAll({ projectId: 'p2', status: 'superseded', limit: 100 })).toHaveLength(0);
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
    expect(superseded?.confidence).toBeLessThanOrEqual(0.3);
    expect(ss.supersedeChain(superseded!.sedimentId).map((record) => record.sedimentId)).toEqual([superseded!.sedimentId, activeId]);
    expect(superseded?.anchors.map((anchor) => anchor.eventId)).toHaveLength(1);
    db.close();
  });
  it('archives stale sediments overnight and rebuilds them from the ledger on recompile', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const event = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '青禾项目周五演示收银流程' } });
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const stale = ss.insert({ layer: 'topic', kind: 'conclusion', scopeKey: '旧话题', projectId: 'p1', text: '旧话题结论', confidence: 0.8, anchors: [{ eventId: event.eventId, at: 1 }], createdAt: now - 40 * day });
    await c.run({ projectId: 'p1', eventIds: [event.eventId], now });
    expect(ss.getById(stale.sedimentId)).toMatchObject({ status: 'archived', tier: 'archive', text: '旧话题结论' });
    const rebuilt = await c.run({ projectId: 'p1', eventIds: [event.eventId], now: now + 1 });
    expect(rebuilt.created).toBeGreaterThan(0);
    const restored = ss.listByScope('node', 'p1').find((record) => record.text.includes('青禾项目周五演示收银流程'));
    expect(restored?.status).toBe('active');
    expect(restored?.anchors.map((anchor) => anchor.eventId)).toContain(event.eventId);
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
    expect(ss.listAll({ projectId: 'p1', layer: 'global', limit: 100 })).toHaveLength(0);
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
  it('keeps only the newest correction in active text while the supersede chain keeps every anchor', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const original = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [original.eventId], now: 1 });
    const second = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴' } });
    await c.run({ projectId: 'p1', eventIds: [second.eventId], now: 2 });
    const third = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 3, payload: { text: '不对，云栖计划的负责人不是苏晚晴，是林知远' } });
    await c.run({ projectId: 'p1', eventIds: [third.eventId], now: 3 });
    const node = ss.listAll({ projectId: 'p1', layer: 'node', limit: 100 });
    const active = node.filter((record) => record.status === 'active');
    expect(active).toHaveLength(1);
    expect(active[0].text).toBe('不对，云栖计划的负责人不是苏晚晴，是林知远');
    expect(node.some((record) => ss.supersedeChain(record.sedimentId).length === 3)).toBe(true);
    for (const record of node) for (const anchor of record.anchors) expect(es.getEvent(anchor.eventId)).not.toBeNull();
    for (const record of ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).filter((item) => item.text.includes('云栖计划'))) {
      expect(record.text).not.toContain('不是周予安');
    }
    db.close();
  });
  it('keeps corrections of different attributes in the active text', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const original = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [original.eventId], now: 1 });
    const ownerFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴' } });
    await c.run({ projectId: 'p1', eventIds: [ownerFix.eventId], now: 2 });
    const budgetFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 3, payload: { text: '不对，云栖计划的预算不是三十万，是五十万' } });
    await c.run({ projectId: 'p1', eventIds: [budgetFix.eventId], now: 3 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toContain('苏晚晴');
    expect(node.text).toContain('五十万');
    expect(node.text).not.toContain('由周予安负责');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([ownerFix.eventId, budgetFix.eventId]));
    db.close();
  });
  it('keeps the newest same-attribute correction beside a different attribute', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const original = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [original.eventId], now: 1 });
    const oldId = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!.sedimentId;
    const firstFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴' } });
    await c.run({ projectId: 'p1', eventIds: [firstFix.eventId], now: 2 });
    const secondFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 3, payload: { text: '不对，云栖计划的负责人不是苏晚晴，是林知远' } });
    await c.run({ projectId: 'p1', eventIds: [secondFix.eventId], now: 3 });
    const budgetFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 4, payload: { text: '不对，云栖计划的预算不是二十万，是三十万' } });
    await c.run({ projectId: 'p1', eventIds: [budgetFix.eventId], now: 4 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toContain('林知远');
    expect(node.text).toContain('三十万');
    expect(node.text.split('不对，云栖计划的负责人不是周予安，是苏晚晴').length - 1).toBe(0);
    const chain = ss.supersedeChain(oldId);
    expect(chain.map((record) => record.status)).toEqual(['superseded', 'superseded', 'superseded', 'active']);
    expect(chain.at(-1)?.sedimentId).toBe(node.sedimentId);
    for (const record of chain) for (const anchor of record.anchors) expect(es.getEvent(anchor.eventId)).not.toBeNull();
    db.close();
  });
  it('keeps corrections for different entities that share the old value', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const yunqi = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由周予安负责' } });
    const qinghe = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '青禾计划由周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [yunqi.eventId, qinghe.eventId], now: 2 });
    const yunqiFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 3, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴' } });
    await c.run({ projectId: 'p1', eventIds: [yunqiFix.eventId], now: 3 });
    const qingheFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 4, payload: { text: '不对，青禾计划的负责人不是周予安，是林知远' } });
    await c.run({ projectId: 'p1', eventIds: [qingheFix.eventId], now: 4 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toContain('苏晚晴');
    expect(node.text).toContain('林知远');
    expect(node.text).not.toContain('由周予安负责');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([yunqiFix.eventId, qingheFix.eventId]));
    db.close();
  });
  it('does not chain a correction across different subjects', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const yunqiFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴' } });
    const qingheFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，青禾计划的负责人不是苏晚晴，是林知远' } });
    await c.run({ projectId: 'p1', eventIds: [yunqiFix.eventId, qingheFix.eventId], now: 2 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toContain('云栖计划的负责人不是周予安，是苏晚晴');
    expect(node.text).toContain('青禾计划的负责人不是苏晚晴，是林知远');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([yunqiFix.eventId, qingheFix.eventId]));
    db.close();
  });
  it('keeps an unrecognized-attribute correction beside a budget correction', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const bossFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '不对，云栖计划的老板不是张总，是李总' } });
    const budgetFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的预算不是三十万，是五十万' } });
    await c.run({ projectId: 'p1', eventIds: [bossFix.eventId, budgetFix.eventId], now: 2 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toContain('李总');
    expect(node.text).toContain('五十万');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([bossFix.eventId, budgetFix.eventId]));
    db.close();
  });
  it('chains budget and amount corrections through their values', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const budgetFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '不对，云栖计划的预算不是三十万，是五十万' } });
    await c.run({ projectId: 'p1', eventIds: [budgetFix.eventId], now: 1 });
    const amountFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的金额不是五十万，是六十万' } });
    await c.run({ projectId: 'p1', eventIds: [amountFix.eventId], now: 2 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toBe('不对，云栖计划的金额不是五十万，是六十万');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([budgetFix.eventId, amountFix.eventId]));
    db.close();
  });
  it('chains an owner correction that follows an unrelated sentence', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const firstFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '时间还没定，云栖计划的负责人不是周予安，是苏晚晴' } });
    await c.run({ projectId: 'p1', eventIds: [firstFix.eventId], now: 1 });
    const secondFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的负责人不是苏晚晴，是林知远' } });
    await c.run({ projectId: 'p1', eventIds: [secondFix.eventId], now: 2 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toBe('不对，云栖计划的负责人不是苏晚晴，是林知远');
    expect(node.text).not.toContain('时间还没定');
    db.close();
  });
  it('keeps time and location corrections apart', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const timeFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '不对，分享会的时间不是周三，是周四' } });
    const placeFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，分享会的地点不是拱墅区，是西湖区' } });
    await c.run({ projectId: 'p1', eventIds: [timeFix.eventId, placeFix.eventId], now: 2 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toContain('周四');
    expect(node.text).toContain('西湖区');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([timeFix.eventId, placeFix.eventId]));
    db.close();
  });
  it('chains corrections whose introduced value carries a trailing predicate', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const original = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [original.eventId], now: 1 });
    const firstFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴负责' } });
    await c.run({ projectId: 'p1', eventIds: [firstFix.eventId], now: 2 });
    const secondFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 3, payload: { text: '不对，云栖计划的负责人不是苏晚晴，是林知远' } });
    await c.run({ projectId: 'p1', eventIds: [secondFix.eventId], now: 3 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toBe('不对，云栖计划的负责人不是苏晚晴，是林知远');
    expect(node.text).not.toContain('苏晚晴负责');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([firstFix.eventId, secondFix.eventId]));
    db.close();
  });
  it('keeps budget and cost corrections apart when their values line up', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const budgetFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '不对，云栖计划的预算不是二十万，是三十万' } });
    await c.run({ projectId: 'p1', eventIds: [budgetFix.eventId], now: 1 });
    const costFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的成本不是三十万，是四十万' } });
    await c.run({ projectId: 'p1', eventIds: [costFix.eventId], now: 2 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toContain('不是二十万，是三十万');
    expect(node.text).toContain('不是三十万，是四十万');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([budgetFix.eventId, costFix.eventId]));
    db.close();
  });
  it('keeps corrections for entities whose subject has no 的', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const yunqiFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '不对，云栖计划负责人不是周予安，是苏晚晴' } });
    const qingheFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，青禾计划负责人不是苏晚晴，是林知远' } });
    await c.run({ projectId: 'p1', eventIds: [yunqiFix.eventId, qingheFix.eventId], now: 2 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toContain('云栖计划负责人不是周予安，是苏晚晴');
    expect(node.text).toContain('青禾计划负责人不是苏晚晴，是林知远');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([yunqiFix.eventId, qingheFix.eventId]));
    db.close();
  });
  it('keeps owner and place corrections apart', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const ownerFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '不对，分享会的负责人不是周予安，是苏晚晴' } });
    const placeFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，分享会的地点不是拱墅区，是西湖区' } });
    await c.run({ projectId: 'p1', eventIds: [ownerFix.eventId, placeFix.eventId], now: 2 });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(node.text).toContain('苏晚晴');
    expect(node.text).toContain('西湖区');
    expect(node.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([ownerFix.eventId, placeFix.eventId]));
    db.close();
  });
  it('merges restated sentences once across incremental recompiles', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const texts = ['云栖计划由苏晚晴负责。', '云栖计划由苏晚晴负责，预算三十万。', '云栖计划由苏晚晴负责，预算三十万元，周五演示收银流程。'];
    for (const [index, text] of texts.entries()) {
      const event = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: index + 1, payload: { text } });
      await c.run({ projectId: 'p1', eventIds: [event.eventId], now: index + 1 });
    }
    const node = ss.listByScope('node', 'p1');
    expect(node).toHaveLength(1);
    expect(node[0].text.split('云栖计划由苏晚晴负责').length - 1).toBe(1);
    expect(node[0].text).toContain('周五演示收银流程');
    db.close();
  });
  it('correction batch keeps global correction-only when the correction carries a global cue', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '我的原则是周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    const oldGlobal = ss.listGlobal('p1')[0];
    expect(oldGlobal).toBeDefined();
    const correctionEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，我的原则不是周予安，是苏晚晴负责' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId, correctionEvent.eventId] });
    const globals = ss.listGlobal('p1');
    expect(globals).toHaveLength(1);
    expect(globals[0].text).toContain('苏晚晴');
    expect(globals[0].text).not.toContain('由周予安负责');
    expect(globals[0].text).not.toContain('我的原则是周予安负责');
    expect(ss.getById(oldGlobal!.sedimentId)?.status).toBe('superseded');
    expect(ss.getById(oldGlobal!.sedimentId)?.supersededBySedimentId).toBe(globals[0].sedimentId);
    db.close();
  });
  it('full-history compile with a correction still creates historical topic scopes', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由周予安负责' } });
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，云栖计划的负责人不是周予安，是苏晚晴' } });
    const designEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 3, payload: { text: '设计组林知夏负责新版视觉规范' } });
    await c.run({ projectId: 'p1', now: 4, mode: 'rules' });
    const topics = ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active', limit: 100 });
    expect(topics.some((record) => record.text.includes('视觉规范') && record.anchors.some((anchor) => anchor.eventId === designEvent.eventId))).toBe(true);
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion');
    expect(node?.text).toContain('视觉规范');
    expect(node?.text).toContain('苏晚晴');
    db.close();
  });
  it('full-history compile merges archived and fresh anchors without archiving or duplicating the mixed parent', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const T = Date.UTC(2026, 0, 1);
    const DAY = 86_400_000;
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: T, payload: { text: '旧项目由陈默负责' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId], now: T, mode: 'rules' });
    ss.decay(T + 40 * DAY);
    expect(ss.listAll({ projectId: 'p1', layer: 'node', status: 'archived' }).length).toBeGreaterThan(0);
    const freshEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: T + 41 * DAY, payload: { text: '旧项目由陈默负责' } });
    await c.run({ projectId: 'p1', eventIds: [freshEvent.eventId], now: T + 41 * DAY, mode: 'rules' });
    const freshNode = ss.listAll({ projectId: 'p1', layer: 'node', status: 'active' })[0]!;
    const freshTopic = ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active' })[0]!;
    await c.run({ projectId: 'p1', now: T + 41 * DAY + 1000, mode: 'rules' });
    const activeNodes = ss.listAll({ projectId: 'p1', layer: 'node', status: 'active' });
    const activeTopics = ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active' });
    expect(activeNodes).toHaveLength(1);
    expect(activeTopics).toHaveLength(1);
    expect(activeNodes[0]!.sedimentId).toBe(freshNode.sedimentId);
    expect(activeNodes[0]!.status).toBe('active');
    expect(activeNodes[0]!.text.split('旧项目由陈默负责').length - 1).toBe(1);
    expect(activeNodes[0]!.anchors.map((anchor) => anchor.eventId).sort()).toEqual([oldEvent.eventId, freshEvent.eventId].sort());
    expect(activeTopics[0]!.sedimentId).toBe(freshTopic.sedimentId);
    expect(activeTopics[0]!.text.split('旧项目由陈默负责').length - 1).toBe(1);
    expect(activeTopics[0]!.anchors.map((anchor) => anchor.eventId).sort()).toEqual([oldEvent.eventId, freshEvent.eventId].sort());
    expect(ss.listAll({ projectId: 'p1', layer: 'node', status: 'archived' }).some((record) => record.anchors.some((anchor) => anchor.eventId === oldEvent.eventId))).toBe(true);
    expect((es.getEvent(oldEvent.eventId)?.payload as { text?: string } | undefined)?.text).toBe('旧项目由陈默负责');
    expect((es.getEvent(freshEvent.eventId)?.payload as { text?: string } | undefined)?.text).toBe('旧项目由陈默负责');
    const oldPure = es.append({ streamId: 's2', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p2', role: 'user', occurredAt: T, payload: { text: '旧项目由陈默负责' } });
    await c.run({ projectId: 'p2', eventIds: [oldPure.eventId], now: T, mode: 'rules' });
    ss.decay(T + 40 * DAY);
    await c.run({ projectId: 'p2', now: T + 41 * DAY, mode: 'rules' });
    expect(ss.listAll({ projectId: 'p2', layer: 'node', status: 'active' })).toHaveLength(0);
    expect(ss.listAll({ projectId: 'p2', layer: 'node', status: 'archived' }).some((record) => record.anchors.some((anchor) => anchor.eventId === oldPure.eventId))).toBe(true);
    const oldSegment = es.append({ streamId: 's3', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p3', role: 'user', occurredAt: T, payload: { text: '旧项目由陈默负责' } });
    await c.run({ projectId: 'p3', eventIds: [oldSegment.eventId], now: T, mode: 'rules' });
    ss.decay(T + 40 * DAY);
    const freshSegment = es.append({ streamId: 's3', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p3', role: 'user', occurredAt: T + 41 * DAY, payload: { text: '旧项目由陈默负责' } });
    const otherSegment = es.append({ streamId: 's3', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p3', role: 'user', occurredAt: T + 41 * DAY + 1, payload: { text: '新项目由苏晚晴负责' } });
    await c.run({ projectId: 'p3', now: T + 41 * DAY + 1000, mode: 'rules' });
    const segmentNode = ss.listAll({ projectId: 'p3', layer: 'node', status: 'active' }).find((record) => record.text.includes('旧项目由陈默负责') && record.text.includes('新项目由苏晚晴负责'));
    expect(segmentNode).toBeDefined();
    expect(segmentNode!.text.split('旧项目由陈默负责').length - 1).toBe(1);
    expect(segmentNode!.anchors.map((anchor) => anchor.eventId)).toContain(freshSegment.eventId);
    expect(segmentNode!.anchors.map((anchor) => anchor.eventId)).toContain(otherSegment.eventId);
    db.close();
  });
  it('correction batches with assistant or unmatched events skip correction-only topics while mixed batches keep historical topics', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const correctionText = '不对，云栖计划的负责人不是周予安，是苏晚晴';
    const append = (projectId: string, role: string, text: string, at: number) => es.append({ streamId: `s-${projectId}`, streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId, role, occurredAt: at, payload: { text } });
    const userOnly = append('p1', 'user', correctionText, 1);
    await c.run({ projectId: 'p1', eventIds: [userOnly.eventId], now: 2, mode: 'rules' });
    expect(ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active' })).toHaveLength(0);
    const withAssistant = append('p2', 'user', correctionText, 1);
    const assistant = append('p2', 'assistant', '好的，已记录更正。', 2);
    await c.run({ projectId: 'p2', eventIds: [withAssistant.eventId, assistant.eventId], now: 3, mode: 'rules' });
    expect(ss.listAll({ projectId: 'p2', layer: 'topic', status: 'active' })).toHaveLength(0);
    const fullCorrection = append('p3', 'user', correctionText, 1);
    const fullAssistant = append('p3', 'assistant', '好的，已记录更正。', 2);
    await c.run({ projectId: 'p3', now: 3, mode: 'rules' });
    expect(ss.listAll({ projectId: 'p3', layer: 'topic', status: 'active' })).toHaveLength(0);
    expect(ss.listAll({ projectId: 'p3', layer: 'node', status: 'active' }).length).toBeGreaterThan(0);
    const design = append('p4', 'user', '设计组林知夏负责新版视觉规范', 1);
    const mixedCorrection = append('p4', 'user', correctionText, 2);
    const mixedAssistant = append('p4', 'assistant', '好的，已记录更正。', 3);
    await c.run({ projectId: 'p4', eventIds: [design.eventId, mixedCorrection.eventId, mixedAssistant.eventId], now: 4, mode: 'rules' });
    const mixedTopics = ss.listAll({ projectId: 'p4', layer: 'topic', status: 'active', limit: 100 });
    expect(mixedTopics.some((record) => record.text.includes('视觉规范') && record.anchors.some((anchor) => anchor.eventId === design.eventId))).toBe(true);
    expect(mixedTopics.every((record) => !/不对|不是周予安|是苏晚晴/u.test(record.scopeKey))).toBe(true);
    const node = ss.listByScope('node', 'p4').find((record) => record.kind === 'conclusion');
    expect(node?.text).toContain('视觉规范');
    expect(node?.text).toContain('苏晚晴');
    expect(fullCorrection.eventId).toBeDefined();
    expect(fullAssistant.eventId).toBeDefined();
    db.close();
  });
  it('keeps in-progress and completed status facts as distinct topic scopes', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const first = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '任务推进' } });
    const second = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '任务完成' } });
    await c.run({ projectId: 'p1', eventIds: [first.eventId, second.eventId], now: 3, mode: 'rules' });
    const topics = ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active', limit: 100 });
    expect(topics.filter((record) => record.text === '任务推进' || record.text === '任务完成')).toHaveLength(2);
    expect(ss.listAll({ projectId: 'p1', layer: 'node', status: 'active' })[0]?.text).toContain('任务推进');
    expect(ss.listAll({ projectId: 'p1', layer: 'node', status: 'active' })[0]?.text).toContain('任务完成');
    db.close();
  });
  it('sequentially compiling an unrelated longer status keeps the earlier clause', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const first = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '任务推进' } });
    await c.run({ projectId: 'p1', eventIds: [first.eventId], now: 2, mode: 'rules' });
    const second = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '任务推进完成' } });
    await c.run({ projectId: 'p1', eventIds: [second.eventId], now: 3, mode: 'rules' });
    const activeNodes = ss.listAll({ projectId: 'p1', layer: 'node', status: 'active' });
    expect(activeNodes).toHaveLength(1);
    expect(activeNodes[0]!.text.split(' ')).toContain('任务推进');
    expect(activeNodes[0]!.text.split(' ')).toContain('任务推进完成');
    expect(activeNodes[0]!.anchors.map((anchor) => anchor.eventId).sort()).toEqual([first.eventId, second.eventId].sort());
    db.close();
  });
  it('prioritizes kept corrections inside long capped node and global text', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const append = (projectId: string, text: string, occurredAt: number) => es.append({ streamId: `s-${projectId}`, streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId, role: 'user', occurredAt, payload: { text } });
    const filler = (index: number) => `日常事项第${index}号：${'记'.repeat(90)}`;
    const before: string[] = [];
    for (let index = 0; index < 15; index += 1) before.push(append('p1', filler(index), index + 1).eventId);
    const correction = append('p1', '刚才那个给客户发报价单的提醒改到周三下午三点。', 50);
    const after: string[] = [];
    for (let index = 15; index < 30; index += 1) after.push(append('p1', filler(index), index + 60).eventId);
    await c.run({ projectId: 'p1', eventIds: [...before, correction.eventId, ...after], now: 100, mode: 'rules' });
    const node = ss.listAll({ projectId: 'p1', layer: 'node', status: 'active' }).find((record) => record.kind === 'conclusion');
    expect(node?.text).toContain('周三下午三点');
    expect(node?.text).toContain('报价单');
    expect(node!.text.length).toBeLessThanOrEqual(1200);
    expect(node!.anchors.some((anchor) => anchor.eventId === correction.eventId)).toBe(true);
    const tailIds: string[] = [];
    for (let index = 0; index < 15; index += 1) tailIds.push(append('p2', filler(index), 1).eventId);
    const tailCorrection = append('p2', '刚才那个给客户发报价单的提醒改到周三下午三点。', 1);
    tailIds.push(tailCorrection.eventId);
    await c.run({ projectId: 'p2', eventIds: tailIds, now: 100, mode: 'rules' });
    const tailNode = ss.listAll({ projectId: 'p2', layer: 'node', status: 'active' }).find((record) => record.kind === 'conclusion');
    expect(tailNode?.text).toContain('周三下午三点');
    expect(tailNode!.anchors.some((anchor) => anchor.eventId === tailCorrection.eventId)).toBe(true);
    const globalCorrection = append('p3', '我的目标不是学旧框架，而是学新框架。', 1);
    const globalIds = [globalCorrection.eventId];
    for (let index = 0; index < 6; index += 1) globalIds.push(append('p3', `我的习惯是每天记录普通事项第${index}号：${'记'.repeat(80)}`, index + 2).eventId);
    await c.run({ projectId: 'p3', eventIds: globalIds, now: 100, mode: 'rules' });
    const global = ss.listAll({ projectId: 'p3', layer: 'global', status: 'active' }).find((record) => record.kind === 'conclusion');
    expect(global?.text).toContain('新框架');
    expect(global!.text.length).toBeLessThanOrEqual(300);
    expect(global!.anchors.some((anchor) => anchor.eventId === globalCorrection.eventId)).toBe(true);
    db.close();
  });
  it('correction-only topics do not consume topic slots before historical topics', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划负责人苏晚晴，陈砚白设计稿，公司地址滨江数字港' } });
    const errorRuns = Array.from({ length: 30 }, (_, index) => String.fromCharCode(0x4e00 + index * 2) + String.fromCharCode(0x4e00 + index * 2 + 1));
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: `不对，${errorRuns.join('，')}` } });
    await c.run({ projectId: 'p1', now: 3, mode: 'rules' });
    const topics = ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active', limit: 100 });
    expect(topics.some((record) => record.scopeKey.includes('云栖计划'))).toBe(true);
    expect(topics.some((record) => record.scopeKey.includes('陈砚白'))).toBe(true);
    expect(topics.some((record) => record.scopeKey.includes('公司地址'))).toBe(true);
    expect(topics.every((record) => !errorRuns.includes(record.scopeKey))).toBe(true);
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
    const nodeAfterCorrection = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion');
    expect(nodeAfterCorrection?.text).toContain('青禾项目主要是收银系统');
    expect(nodeAfterCorrection?.text).toContain('苏晚晴');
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
  it('does not inherit dirty text or anchors and counts processed dirty records', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    ss.markDirtyByContent('p1', '云栖计划', 'source excluded');
    const dirtyBefore = ss.listAll({ projectId: 'p1', status: 'dirty', limit: 100 });
    expect(dirtyBefore.length).toBeGreaterThanOrEqual(2);
    const dirtyTopic = dirtyBefore.find((record) => record.layer === 'topic');
    const dangling = ss.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'missing-anchor', projectId: 'p1', text: '悬空记录', confidence: 0.8, status: 'dirty', anchors: [{ eventId: 'evt-missing', at: 99 }] });
    es.setEventMetadata(oldEvent.eventId, { memoryExcluded: true });
    const unrelated = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '青禾项目周五演示收银流程' } });
    const res = await c.run({ projectId: 'p1' });
    expect(res.processedEvents).toBe(1);
    expect(res.dirtyMarked).toBe(1);
    expect(res.superseded).toBe(1);
    const active = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 });
    expect(active.length).toBeGreaterThan(0);
    for (const record of active) {
      expect(record.text).toContain('青禾项目周五演示收银流程');
      expect(record.text).not.toContain('周予安');
      expect(record.anchors.map((anchor) => anchor.eventId)).toEqual([unrelated.eventId]);
    }
    expect(ss.getById(dirtyTopic!.sedimentId)?.status).toBe('rejected');
    expect(ss.getById(dangling.sedimentId)?.status).toBe('rejected');
    const excludedOnly = await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    expect(excludedOnly.processedEvents).toBe(0);
    expect(excludedOnly.created).toBe(0);
    expect(ss.getById(dirtyTopic!.sedimentId)?.status).toBe('rejected');
    expect(ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).every((record) => !record.text.includes('周予安'))).toBe(true);
    db.close();
  });
  it('keeps both weather and decision events in one batch and classifies decision kind', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const weather = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '今天天气不是很好' } });
    const decision = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '我们决定采用 PostgreSQL' } });
    await c.run({ projectId: 'p1', eventIds: [weather.eventId, decision.eventId] });
    const active = ss.listByScope('node', 'p1');
    const decisionRecord = active.find((record) => record.kind === 'decision');
    const conclusionRecord = active.find((record) => record.kind === 'conclusion');
    expect(decisionRecord?.text).toContain('PostgreSQL');
    expect(decisionRecord?.text).not.toContain('天气');
    expect(decisionRecord?.anchors.map((anchor) => anchor.eventId)).toEqual([decision.eventId]);
    expect(conclusionRecord?.text).toContain('今天天气不是很好');
    expect(conclusionRecord?.anchors.map((anchor) => anchor.eventId)).toEqual([weather.eventId]);
    db.close();
  });
  it('does not duplicate active text when the same event is compiled twice', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const event = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '今天天气不错' } });
    await c.run({ projectId: 'p1', eventIds: [event.eventId] });
    const first = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    await c.run({ projectId: 'p1', eventIds: [event.eventId] });
    const second = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!;
    expect(second.text).toBe(first.text);
    expect(second.text.split('今天天气不错').length - 1).toBe(1);
    expect(second.anchors.map((anchor) => anchor.eventId)).toEqual([event.eventId]);
    expect(ss.listAll({ projectId: 'p1', limit: 100 })).toHaveLength(2);
    expect(ss.listAll({ projectId: 'p1', status: 'superseded', limit: 100 })).toHaveLength(0);
    db.close();
  });
  it('merges duplicate topic restatements and keeps different entities and same-name topics apart', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const texts = ['云栖计划由苏晚晴负责', '云栖计划目前由苏晚晴负责', '云栖计划由苏晚晴负责推进', '青禾计划由林知远负责', '青禾计划预算五十万', '青禾计划周五演示库存清单'];
    for (const [index, text] of texts.entries()) {
      const event = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: index + 1, payload: { text } });
      await c.run({ projectId: 'p1', eventIds: [event.eventId], now: index + 1 });
    }
    const topics = ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active', limit: 100 });
    const yunqi = topics.filter((record) => record.kind === 'conclusion' && record.text.includes('云栖计划'));
    expect(yunqi).toHaveLength(1);
    expect(yunqi[0]?.text).toContain('苏晚晴');
    expect(yunqi[0]?.anchors.length).toBeGreaterThanOrEqual(3);
    const qinghe = topics.filter((record) => record.kind === 'conclusion' && record.text.includes('青禾计划'));
    expect(qinghe).toHaveLength(3);
    expect(qinghe.map((record) => record.text).join(' ')).not.toContain('云栖');
    expect(ss.listAll({ projectId: 'p1', layer: 'topic', status: 'superseded', limit: 100 })).toHaveLength(0);
    db.close();
  });
  it('keeps decimal amounts, negated facts and same-name topics separate', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const texts = ['云栖计划预算1.5万元', '云栖计划预算15万元', '云栖计划不是由苏晚晴负责', '云栖计划是由苏晚晴负责', '青禾计划', '青禾计划预算五十万', '青禾计划周五演示库存清单'];
    for (const [index, text] of texts.entries()) {
      const event = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: index + 1, payload: { text } });
      await c.run({ projectId: 'p1', eventIds: [event.eventId], now: index + 1 });
    }
    const nodeText = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion')!.text;
    const activeTopicText = ss.listAll({ projectId: 'p1', layer: 'topic', status: 'active', limit: 100 }).map((record) => record.text).join(' ');
    for (const text of texts) {
      expect(nodeText).toContain(text);
      expect(activeTopicText).toContain(text);
    }
    db.close();
  });
  it('does not treat 明天应该是晴天 as a correction and keeps older facts in node text', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '该是晴天了，项目用旧方案' } });
    const newEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '明天应该是晴天' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId, newEvent.eventId] });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion');
    expect(node?.text).toContain('明天应该是晴天');
    expect(node?.text).toContain('项目用旧方案');
    expect(node?.anchors.map((anchor) => anchor.eventId)).toEqual(expect.arrayContaining([oldEvent.eventId, newEvent.eventId]));
    db.close();
  });
  it('scopes each topic to its own events and keeps recent node/global text under caps', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const yunqi = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由苏晚晴负责' } });
    const qinghe = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '青禾项目待办：整理库存清单' } });
    await c.run({ projectId: 'p1', eventIds: [yunqi.eventId, qinghe.eventId] });
    const node = ss.listByScope('node', 'p1');
    const nodeConclusion = node.find((record) => record.kind === 'conclusion');
    const nodeResidual = node.find((record) => record.kind === 'residual');
    expect(nodeConclusion?.text).toContain('云栖计划由苏晚晴负责');
    expect(nodeConclusion?.text).not.toContain('青禾项目');
    expect(nodeResidual?.text).toContain('青禾项目待办');
    expect(nodeResidual?.text).not.toContain('云栖计划');
    const yunqiTopic = ss.listByScope('topic', '云栖计划由苏晚晴负责', { projectId: 'p1' }).find((record) => record.kind === 'conclusion');
    expect(yunqiTopic?.text).toContain('云栖计划由苏晚晴负责');
    expect(yunqiTopic?.text).not.toContain('青禾项目');
    expect(yunqiTopic?.text).not.toContain('整理库存清单');
    const qingheTopic = ss.listByScope('topic', '青禾项目待办', { projectId: 'p1' }).find((record) => record.kind === 'residual');
    expect(qingheTopic?.text).toContain('青禾项目待办');
    expect(qingheTopic?.text).not.toContain('云栖计划');
    expect(qingheTopic?.text).not.toContain('苏晚晴');
    const oldBig = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p2', role: 'user', occurredAt: 1, payload: { text: `旧事件${'甲'.repeat(1300)}` } });
    const newBig = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p2', role: 'user', occurredAt: 2, payload: { text: `新事件${'乙'.repeat(1300)}` } });
    await c.run({ projectId: 'p2', eventIds: [oldBig.eventId, newBig.eventId] });
    const recentNode = ss.listByScope('node', 'p2').find((record) => record.kind === 'conclusion');
    expect(recentNode?.text.startsWith('新事件')).toBe(true);
    expect(recentNode?.text).not.toContain('旧事件');
    expect(recentNode!.text.length).toBeLessThanOrEqual(1200);
    const oldCue = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p3', role: 'user', occurredAt: 1, payload: { text: `我的原则是旧原则${'丙'.repeat(400)}` } });
    const newCue = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p3', role: 'user', occurredAt: 2, payload: { text: `我的原则是新原则${'丁'.repeat(400)}` } });
    await c.run({ projectId: 'p3', eventIds: [oldCue.eventId, newCue.eventId] });
    const recentGlobal = ss.listGlobal('p3')[0];
    expect(recentGlobal?.text.startsWith('我的原则是新原则')).toBe(true);
    expect(recentGlobal?.text).not.toContain('旧原则');
    expect(recentGlobal!.text.length).toBeLessThanOrEqual(300);
    db.close();
  });
  it('keeps unrelated decision scope and topic intact while correcting stale conclusion', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const decision = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划采用旧方案' } });
    const conclusion = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '云栖计划由周予安负责' } });
    await c.run({ projectId: 'p1', eventIds: [decision.eventId, conclusion.eventId] });
    const decisionTopicBefore = ss.listByScope('topic', '云栖计划采用旧方案', { projectId: 'p1' }).find((record) => record.kind === 'decision');
    expect(decisionTopicBefore).toBeDefined();
    const correction = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 3, payload: { text: '不对，云栖计划负责人不是周予安，是苏晚晴' } });
    const allEvents = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    await c.run({ projectId: 'p1', eventIds: allEvents.map((event) => event.eventId) });
    const node = ss.listByScope('node', 'p1');
    const decisionActive = node.find((record) => record.kind === 'decision' && record.status === 'active');
    expect(decisionActive?.text).toBe('云栖计划采用旧方案');
    expect(decisionActive?.text).not.toContain('苏晚晴');
    const conclusionActive = node.find((record) => record.kind === 'conclusion' && record.status === 'active');
    expect(conclusionActive?.text).toContain('苏晚晴');
    expect(conclusionActive?.text).not.toContain('云栖计划由周予安负责');
    const decisionTopicAfter = ss.listByScope('topic', '云栖计划采用旧方案', { projectId: 'p1' }).find((record) => record.kind === 'decision');
    expect(decisionTopicAfter?.status).toBe('active');
    expect(decisionTopicAfter?.sedimentId).toBe(decisionTopicBefore?.sedimentId);
    expect(decisionTopicAfter?.text).toBe('云栖计划采用旧方案');
    const staleTopic = ss.listByScope('topic', '云栖计划由周予安负责', { projectId: 'p1' }).find((record) => record.kind === 'conclusion');
    expect(staleTopic?.status).toBe('active');
    expect(staleTopic?.text).toContain('苏晚晴');
    expect(staleTopic?.text).not.toContain('云栖计划由周予安负责');
    expect(correction.eventId).toBeTruthy();
    db.close();
  });
  it('ignores assistant advice that contains correction-like words', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '普通透明胶时间长了会发黄，胶还会渗进纸里。' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    const advice = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'assistant', occurredAt: 2, payload: { text: '普通透明胶时间长了会发黄，下次可以换成无酸纸胶带。' } });
    await c.run({ projectId: 'p1', eventIds: [advice.eventId] });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion' && record.status === 'active');
    expect(node?.text).toContain('普通透明胶时间长了会发黄');
    db.close();
  });
  it('drops stale date facts when a reschedule uses 改到', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '分享会定在七月十二号下午三点，我在日历上圈了出来。' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    const correctionEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '出版社的小顾说分享会改到七月十三号下午三点。' } });
    const allEvents = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    await c.run({ projectId: 'p1', eventIds: allEvents.map((event) => event.eventId) });
    expect(isCorrection('出版社的小顾说分享会改到七月十三号下午三点。')).toBe(true);
    const active = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 });
    expect(active.filter((record) => record.kind === 'conclusion').every((record) => record.text.includes('七月十三'))).toBe(true);
    expect(active.some((record) => record.text.includes('分享会定在七月十二号'))).toBe(false);
    expect(active.every((record) => !record.text.includes('分享会定在七月十二号'))).toBe(true);
    expect(active.some((record) => record.anchors.some((anchor) => anchor.eventId === correctionEvent.eventId))).toBe(true);
    db.close();
  });
  it('does not resurrect facts corrected in an earlier batch', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '分享会定在七月十二号下午三点，我在日历上圈了出来。' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    const firstFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '出版社的小顾说分享会改到七月十三号下午三点。' } });
    await c.run({ projectId: 'p1', eventIds: [firstFix.eventId] });
    const secondFix = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 3, payload: { text: '我把新书分享会的日期在小黑板上改成了七月十三号。' } });
    await c.run({ projectId: 'p1', eventIds: [secondFix.eventId] });
    const active = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 });
    expect(active.some((record) => record.text.includes('分享会定在七月十二号'))).toBe(false);
    expect(active.every((record) => !record.text.includes('分享会定在七月十二号'))).toBe(true);
    expect(active.filter((record) => record.kind === 'conclusion').every((record) => record.text.includes('七月十三'))).toBe(true);
    db.close();
  });
  it('drops stale location facts when the correction adds a venue suffix', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '书店现在在拱墅区，店面不大，堆满了旧书。' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    const correctionEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '我之前说错了，不是拱墅区店，是西湖区店。' } });
    const allEvents = es.listRawEventsAfterGlobalSeq({ projectId: 'p1', afterGlobalSeq: -1, limit: 10 });
    await c.run({ projectId: 'p1', eventIds: allEvents.map((event) => event.eventId) });
    const active = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 });
    expect(active.filter((record) => record.kind === 'conclusion').every((record) => record.text.includes('西湖区'))).toBe(true);
    expect(active.some((record) => record.text.includes('书店现在在拱墅区'))).toBe(false);
    const staleTopic = ss.listByScope('topic', '书店现在在拱墅区', { projectId: 'p1' }).find((record) => record.kind === 'conclusion');
    expect(staleTopic?.status).toBe('active');
    expect(staleTopic?.text).toContain('西湖区');
    expect(staleTopic?.text).not.toContain('书店现在在拱墅区');
    expect(staleTopic?.anchors.map((anchor) => anchor.eventId)).toContain(correctionEvent.eventId);
    db.close();
  });
  it('handles move corrections with old-value tokens and detects update expressions', async () => {
    expect(isCorrection('明天应该是晴天')).toBe(false);
    expect(isCorrection('搬到B了，不是A')).toBe(true);
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '办公室地址在A' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    const newEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '搬到B了，不是A' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId, newEvent.eventId] });
    const node = ss.listByScope('node', 'p1').find((record) => record.kind === 'conclusion');
    expect(node?.text).toBe('搬到B了，不是A');
    expect(node?.text).not.toContain('办公室地址在A');
    expect(node?.text.split('搬到B了，不是A').length - 1).toBe(1);
    expect(node?.anchors.map((anchor) => anchor.eventId)).toContain(newEvent.eventId);
    db.close();
  });
  it('replaces stale conclusion when the correction itself is classified as decision', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const c = new SedimentCompiler(es, ss);
    const oldEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '办公室地址在A' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId] });
    const oldRecords = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 });
    expect(oldRecords.length).toBeGreaterThan(0);
    const newEvent = es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: '不对，我决定搬到B了，不是A' } });
    await c.run({ projectId: 'p1', eventIds: [oldEvent.eventId, newEvent.eventId] });
    for (const old of oldRecords) {
      const current = ss.getById(old.sedimentId);
      expect(current?.status).toBe('superseded');
      const target = current?.supersededBySedimentId ? ss.getById(current.supersededBySedimentId) : null;
      expect(target?.status).toBe('active');
      expect(target?.text).toContain('搬到B了');
      expect(target?.text).not.toContain('办公室地址在A');
      for (const anchor of current?.anchors ?? []) expect(es.getEvent(anchor.eventId)).not.toBeNull();
    }
    const activeConclusions = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).filter((record) => record.kind === 'conclusion');
    expect(activeConclusions.length).toBeGreaterThan(0);
    for (const record of activeConclusions) {
      expect(record.text).toContain('搬到B了');
      expect(record.text).not.toContain('办公室地址在A');
    }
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

describe('SedimentCompiler distillation', () => {
  const entriesJson = (entries: unknown[]) => JSON.stringify({ entries });
  const DISTILL_TEST_BATCH = 40;
  const DISTILL_TEST_MAX_BATCHES = 20;
  const append = (es: EventStore, text: string, occurredAt: number, projectId = 'p1') => es.append({
    streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId, role: 'user', occurredAt, payload: { text },
  });

  it('inserts a distilled entry with its anchor and verbatim quote', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const event = append(es, '云栖计划由苏晚晴负责推进', 1);
    const prompts: string[] = [];
    const c = new SedimentCompiler(es, ss, {
      distillationEnabled: true,
      generateText: () => async (_system, user) => {
        prompts.push(user);
        return entriesJson([{ kind: 'conclusion', text: '云栖计划由苏晚晴负责', quote: '云栖计划由苏晚晴负责推进', anchors: [event.eventId] }]);
      },
    });
    const res = await c.run({ projectId: 'p1', eventIds: [event.eventId] });
    expect(res).toMatchObject({ mode: 'model', distilled: 1, rejected: 0, created: 2 });
    const node = ss.listByScope('node', 'p1');
    expect(node).toHaveLength(1);
    expect(node[0].text).toBe('云栖计划由苏晚晴负责');
    expect(node[0].anchors[0]).toMatchObject({ eventId: event.eventId, quote: '云栖计划由苏晚晴负责推进' });
    expect(prompts[0]).toContain(event.eventId);
    db.close();
  });

  it('rejects entries with missing anchors, unknown anchors, or a quote absent from the anchored event', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const first = append(es, '云栖计划由苏晚晴负责推进', 1);
    const second = append(es, '青禾项目周五演示收银流程', 2);
    const c = new SedimentCompiler(es, ss, {
      distillationEnabled: true,
      generateText: () => async () => entriesJson([
        { kind: 'conclusion', text: '云栖计划负责人是苏晚晴', quote: '云栖计划由苏晚晴负责推进', anchors: [first.eventId] },
        { kind: 'conclusion', text: '无锚点结论', quote: '云栖计划', anchors: [] },
        { kind: 'conclusion', text: '未知锚点结论', quote: '云栖计划', anchors: ['evt-not-in-batch'] },
        { kind: 'conclusion', text: '混入未知锚点结论', quote: '云栖计划', anchors: [first.eventId, 'evt-not-in-batch'] },
        { kind: 'conclusion', text: '青禾项目周六演示', quote: '周六演示收银流程', anchors: [second.eventId] },
        { kind: 'decision', text: '青禾项目周五演示收银流程', quote: '周五演示收银流程', anchors: [second.eventId] },
      ]),
    });
    const res = await c.run({ projectId: 'p1', eventIds: [first.eventId, second.eventId] });
    expect(res).toMatchObject({ mode: 'model', distilled: 2, rejected: 4 });
    const texts = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).map((record) => record.text).join(' ');
    expect(texts).toContain('云栖计划负责人是苏晚晴');
    expect(texts).toContain('青禾项目周五演示收银流程');
    expect(texts).not.toContain('无锚点结论');
    expect(texts).not.toContain('未知锚点结论');
    expect(texts).not.toContain('混入未知锚点结论');
    expect(texts).not.toContain('周六演示');
    for (const anchor of ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).flatMap((record) => record.anchors)) {
      expect([first.eventId, second.eventId]).toContain(anchor.eventId);
      expect(es.getEvent(anchor.eventId)).not.toBeNull();
    }
    db.close();
  });

  it('falls back to rule concatenation when every model entry is rejected', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const event = append(es, '云栖计划由苏晚晴负责推进', 1);
    const c = new SedimentCompiler(es, ss, {
      distillationEnabled: true,
      generateText: () => async () => entriesJson([{ kind: 'conclusion', text: '无锚点结论', quote: '云栖计划', anchors: [] }]),
    });
    const res = await c.run({ projectId: 'p1', eventIds: [event.eventId] });
    expect(res).toMatchObject({ mode: 'rules', fallbackReason: 'no_anchored_entries', rejected: 1 });
    expect(res.created).toBeGreaterThan(0);
    const node = ss.listByScope('node', 'p1');
    expect(node[0].text).toContain('云栖计划由苏晚晴负责推进');
    expect(node[0].anchors[0].eventId).toBe(event.eventId);
    db.close();
  });

  it('rejects a short quote found in the source and keeps a long anchored quote', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const event = append(es, '云栖计划由苏晚晴负责推进', 1);
    const c = new SedimentCompiler(es, ss, {
      distillationEnabled: true,
      generateText: () => async () => entriesJson([
        { kind: 'conclusion', text: '短引文结论', quote: '计划', anchors: [event.eventId] },
        { kind: 'conclusion', text: '云栖计划负责人是苏晚晴', quote: '云栖计划由苏晚晴负责推进', anchors: [event.eventId] },
      ]),
    });
    const res = await c.run({ projectId: 'p1', eventIds: [event.eventId] });
    expect(res).toMatchObject({ mode: 'model', distilled: 1, rejected: 1 });
    const texts = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).map((record) => record.text).join(' ');
    expect(texts).toContain('云栖计划负责人是苏晚晴');
    expect(texts).not.toContain('短引文结论');
    db.close();
  });

  it('falls back to rules for the whole compile when one model batch fails', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const text = '这是一条普通的日常记录内容';
    const events = Array.from({ length: DISTILL_TEST_BATCH + 1 }, (_, index) => append(es, text, index + 1));
    let calls = 0;
    const c = new SedimentCompiler(es, ss, {
      distillationEnabled: true,
      generateText: () => async () => {
        calls += 1;
        if (calls === 1) throw new Error('batch failed');
        return entriesJson([{ kind: 'conclusion', text: '蒸馏不应写入', quote: text, anchors: [events.at(-1)!.eventId] }]);
      },
    });
    const res = await c.run({ projectId: 'p1' });
    expect(calls).toBe(2);
    expect(res).toMatchObject({ mode: 'rules', processedEvents: DISTILL_TEST_BATCH + 1, distilled: 0, fallbackReason: 'model_output_unavailable' });
    const texts = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).map((record) => record.text).join(' ');
    expect(texts).toContain(text);
    expect(texts).not.toContain('蒸馏不应写入');
    db.close();
  });

  it('skips model distillation when events exceed the distillation capacity', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const text = '这是一条普通的日常记录内容';
    const total = DISTILL_TEST_BATCH * DISTILL_TEST_MAX_BATCHES + 1;
    for (let index = 0; index < total; index += 1) append(es, text, index + 1);
    let calls = 0;
    const c = new SedimentCompiler(es, ss, {
      distillationEnabled: true,
      generateText: () => async () => {
        calls += 1;
        return entriesJson([]);
      },
    });
    const res = await c.run({ projectId: 'p1' });
    expect(calls).toBe(0);
    expect(res).toMatchObject({ mode: 'rules', processedEvents: total, fallbackReason: 'event_limit_exceeded' });
    expect(res.created).toBeGreaterThan(0);
    db.close();
  });

  it('stops calling the model after the distillation budget and falls back to rules', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const text = '这是一条普通的日常记录内容';
    const events = Array.from({ length: DISTILL_TEST_BATCH + 1 }, (_, index) => append(es, text, index + 1));
    setSystemTime(new Date('2030-01-01T00:00:00Z'));
    try {
      let calls = 0;
      const c = new SedimentCompiler(es, ss, {
        distillationEnabled: true,
        generateText: () => async () => {
          calls += 1;
          setSystemTime(new Date(Date.now() + 11 * 60 * 1000));
          return entriesJson([{ kind: 'conclusion', text: '预算内蒸馏', quote: text, anchors: [events[0]!.eventId] }]);
        },
      });
      const res = await c.run({ projectId: 'p1' });
      expect(calls).toBe(1);
      expect(res).toMatchObject({ mode: 'rules', processedEvents: DISTILL_TEST_BATCH + 1, fallbackReason: 'model_output_unavailable' });
      const texts = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).map((record) => record.text).join(' ');
      expect(texts).not.toContain('预算内蒸馏');
    } finally {
      setSystemTime();
    }
    db.close();
  });

  it('discards model entries when the final batch overruns the distillation budget', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const event = append(es, '这是一条普通的日常记录内容', 1);
    setSystemTime(new Date('2030-01-01T00:00:00Z'));
    try {
      let calls = 0;
      const c = new SedimentCompiler(es, ss, {
        distillationEnabled: true,
        generateText: () => async () => {
          calls += 1;
          setSystemTime(new Date(Date.now() + 11 * 60 * 1000));
          return entriesJson([{ kind: 'conclusion', text: '最终批超预算蒸馏', quote: '这是一条普通的日常记录内容', anchors: [event.eventId] }]);
        },
      });
      const res = await c.run({ projectId: 'p1', eventIds: [event.eventId] });
      expect(calls).toBe(1);
      expect(res).toMatchObject({ mode: 'rules', processedEvents: 1, distilled: 0, fallbackReason: 'model_output_unavailable' });
      const texts = ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).map((record) => record.text).join(' ');
      expect(texts).toContain('这是一条普通的日常记录内容');
      expect(texts).not.toContain('最终批超预算蒸馏');
    } finally {
      setSystemTime();
    }
    db.close();
  });

  it('falls back to rules for empty, unparseable, or throwing model output', async () => {
    for (const reply of ['', 'not json', undefined]) {
      const db = new Database(':memory:');
      const es = new EventStore(db);
      const ss = new SedimentStore(db);
      const event = append(es, '云栖计划由苏晚晴负责推进', 1);
      const compiler = new SedimentCompiler(es, ss, {
        distillationEnabled: true,
        generateText: () => async () => {
          if (reply === undefined) throw new Error('model down');
          return reply;
        },
      });
      const result = await compiler.run({ projectId: 'p1', eventIds: [event.eventId], now: 2 });
      expect(result.mode).toBe('rules');
      expect(result.fallbackReason).toBe('model_output_unavailable');
      expect(result.created).toBeGreaterThan(0);
      expect(ss.listAll({ projectId: 'p1', status: 'active', limit: 100 }).every((record) => record.anchors.length > 0)).toBe(true);
      db.close();
    }
  });

  it('completes the dream entry point on malformed model output', async () => {
    class BadModelRegistry extends ModelRegistry {
      constructor() { super(ModelRegistry.defaultConfig()); }
      override isRuleOnly(): boolean { return false; }
      override getTextGenerator(): TextGenerateFn { return async () => 'not json'; }
    }
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('cogmem-sediment-distill-'), 'brain.db'), modelRegistry: new BadModelRegistry(), sedimentDistillation: true });
    try {
      const event = kernel.eventStore.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text: '云栖计划由苏晚晴负责推进' } });
      const result = await kernel.runDreamCurator({ projectId: 'p1', eventIds: [event.eventId], now: 2 });
      expect(result.skipped).toBe(false);
      const records = kernel.sedimentStore.listAll({ projectId: 'p1', status: 'active', limit: 100 });
      expect(records.length).toBeGreaterThan(0);
      expect(records.every((record) => record.anchors.length > 0)).toBe(true);
    } finally {
      kernel.close();
    }
  });

  it('keeps the rule path by default and distills only when enabled', async () => {
    let reply = '';
    class CountingModelRegistry extends ModelRegistry {
      calls = 0;
      constructor() { super(ModelRegistry.defaultConfig()); }
      override isRuleOnly(): boolean { return false; }
      override getTextGenerator(): TextGenerateFn {
        return async () => {
          this.calls += 1;
          return reply;
        };
      }
    }
    const dir = makeTempDir('cogmem-sediment-switch-');
    const registry = new CountingModelRegistry();
    const text = '云栖计划由苏晚晴负责推进';
    const ruleKernel = createMemoryKernel({ dbPath: join(dir, 'rules.db'), modelRegistry: registry });
    try {
      const event = ruleKernel.eventStore.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text } });
      reply = entriesJson([{ kind: 'conclusion', text: '云栖计划由苏晚晴负责', quote: text, anchors: [event.eventId] }]);
      const rules = await ruleKernel.sedimentCompiler.run({ projectId: 'p1', eventIds: [event.eventId], now: 2 });
      expect(registry.calls).toBe(0);
      expect(rules).toMatchObject({ mode: 'rules', distilled: 0 });
      expect(ruleKernel.sedimentStore.listByScope('node', 'p1')[0].text).toContain(text);
      const forced = await ruleKernel.sedimentCompiler.run({ projectId: 'p1', eventIds: [event.eventId], now: 3, mode: 'model' });
      expect(registry.calls).toBe(1);
      expect(forced).toMatchObject({ mode: 'model', distilled: 1 });
    } finally {
      ruleKernel.close();
    }
    const modelKernel = createMemoryKernel({ dbPath: join(dir, 'model.db'), modelRegistry: registry, sedimentDistillation: true });
    try {
      const event = modelKernel.eventStore.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 1, payload: { text } });
      reply = entriesJson([{ kind: 'conclusion', text: '云栖计划由苏晚晴负责', quote: text, anchors: [event.eventId] }]);
      const model = await modelKernel.sedimentCompiler.run({ projectId: 'p1', eventIds: [event.eventId], now: 2 });
      expect(registry.calls).toBe(2);
      expect(model).toMatchObject({ mode: 'model', distilled: 1 });
      expect(modelKernel.sedimentStore.listByScope('node', 'p1')[0].text).toBe('云栖计划由苏晚晴负责');
    } finally {
      modelKernel.close();
    }
  });

  it('keeps #609 merge, supersede, decay, caps, and corrected values on distilled rows', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const oldFact = append(es, '云栖计划由周予安负责推进', 1);
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    let reply = entriesJson([{ kind: 'conclusion', text: '云栖计划由周予安负责', quote: '云栖计划由周予安负责推进', anchors: [oldFact.eventId] }]);
    const c = new SedimentCompiler(es, ss, { distillationEnabled: true, generateText: () => async () => reply });
    await c.run({ projectId: 'p1', eventIds: [oldFact.eventId], now });
    const oldRecord = ss.listByScope('node', 'p1', { kind: 'conclusion' })[0]!;
    const fix = append(es, '不对，云栖计划的负责人不是周予安，是苏晚晴', 2);
    reply = entriesJson([
      { kind: 'conclusion', text: '云栖计划由周予安负责', quote: '云栖计划由周予安负责推进', anchors: [oldFact.eventId] },
      { kind: 'conclusion', text: '云栖计划的负责人是苏晚晴', quote: '不是周予安，是苏晚晴', anchors: [fix.eventId] },
    ]);
    const second = await c.run({ projectId: 'p1', eventIds: [oldFact.eventId, fix.eventId], now: now + 1 });
    expect(second.superseded).toBe(1);
    const superseded = ss.getById(oldRecord.sedimentId);
    expect(superseded?.status).toBe('superseded');
    expect(superseded?.confidence).toBeLessThanOrEqual(0.3);
    const active = ss.listByScope('node', 'p1', { kind: 'conclusion' });
    expect(active).toHaveLength(1);
    expect(active[0].text).toContain('苏晚晴');
    expect(active[0].text).not.toContain('周予安');
    const before = active[0].text.split('云栖计划的负责人是苏晚晴').length - 1;
    expect(before).toBe(1);
    await c.run({ projectId: 'p1', eventIds: [oldFact.eventId, fix.eventId], now: now + 2 });
    const after = ss.listByScope('node', 'p1', { kind: 'conclusion' })[0]!;
    expect(after.text.split('云栖计划的负责人是苏晚晴').length - 1).toBe(1);

    const longEvent = append(es, `乙${'丙'.repeat(1500)}`, 3);
    reply = entriesJson([
      { kind: 'conclusion', text: `乙${'丙'.repeat(1499)}`, quote: `乙${'丙'.repeat(20)}`, anchors: [longEvent.eventId] },
      { kind: 'conclusion', text: `我的原则是${'丁'.repeat(400)}`, quote: `我的原则是${'丁'.repeat(400)}`, anchors: [longEvent.eventId] },
    ]);
    await c.run({ projectId: 'p1', eventIds: [longEvent.eventId], now: now + 3 });
    const longRecord = ss.listByScope('node', 'p1', { kind: 'conclusion' })[0]!;
    expect(longRecord.text.length).toBe(1200);

    await c.run({ projectId: 'p1', eventIds: [], now: now + 40 * day });
    expect(ss.getById(longRecord.sedimentId)?.status).toBe('archived');
    db.close();
  });

  it('enforces the global cap on distilled rows and never prompts with excluded or credential events', async () => {
    const db = new Database(':memory:');
    const es = new EventStore(db);
    const ss = new SedimentStore(db);
    const cue = append(es, `我的原则是${'甲'.repeat(400)}`, 1);
    es.append({ streamId: 's1', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p1', role: 'user', occurredAt: 2, payload: { text: `别记这个：书店保险箱密码是 ${['482913', '000'].join('')}`, metadata: { memoryExcluded: true } } });
    append(es, `接口密钥是 ${['sk', 'abcdefghijklmnopqrstuvwx'].join('-')}`, 3);
    const prompts: string[] = [];
    const c = new SedimentCompiler(es, ss, {
      distillationEnabled: true,
      generateText: () => async (_system, user) => {
        prompts.push(user);
        return entriesJson([{ kind: 'conclusion', text: `我的原则是${'甲'.repeat(400)}`, quote: `我的原则是${'甲'.repeat(20)}`, anchors: [cue.eventId] }]);
      },
    });
    const res = await c.run({ projectId: 'p1', now: 4 });
    expect(res.processedEvents).toBe(1);
    const globals = ss.listGlobal('p1');
    expect(globals).toHaveLength(1);
    expect(globals[0].text).toBe(`我的原则是${'甲'.repeat(295)}`);
    expect(globals[0].anchors[0]).toMatchObject({ eventId: cue.eventId, quote: `我的原则是${'甲'.repeat(20)}` });
    const prompt = prompts.join('\n');
    expect(prompt).toContain(cue.eventId);
    expect(prompt).not.toContain('482913000');
    expect(prompt).not.toContain(['sk', 'abcdefghijklmnopqrstuvwx'].join('-'));
    expect(prompt).not.toContain('别记这个');
    const rules = await c.run({ projectId: 'p1', now: 5, mode: 'rules' });
    expect(rules.mode).toBe('rules');
    expect(prompts).toHaveLength(1);
    db.close();
  });
});
