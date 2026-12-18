import { describe, expect, test } from 'bun:test';
import Database from 'bun:sqlite';

import { createObservatoryRoutes } from '../src/observatory/routes.js';
import { SedimentStore } from '../src/store/SedimentStore.js';

describe('observatory sediments face', () => {
  test('without a sediment face the endpoint returns 404 and the script remains static', async () => {
    const handle = createObservatoryRoutes({} as never, {} as never, undefined, {});
    const missing = await handle(new Request('http://127.0.0.1:7338/observatory/sediments'), '127.0.0.1');
    expect(missing?.status).toBe(404);
    expect(await missing!.json()).toEqual({ error: 'sediments_unavailable' });
    const script = await handle(new Request('http://127.0.0.1:7338/observatory/sediments.js'), '127.0.0.1');
    expect(script?.status).toBe(200);
    expect(script?.headers.get('content-type')).toContain('javascript');
    expect(await script!.text()).toContain('/observatory/sediments');
  });

  test('filters by projectId, layer, status, scope and returns anchor and status fields', async () => {
    const db = new Database(':memory:');
    const store = new SedimentStore(db);
    const wanted = store.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'wanted', confidence: 0.9, anchors: [{ eventId: 'evt-1', at: 1000 }] });
    store.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'other', projectId: 'p1', text: 'scope mismatch', confidence: 0.9, anchors: [{ eventId: 'evt-6', at: 6000 }] });
    store.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'status mismatch', confidence: 0.9, status: 'dirty', anchors: [{ eventId: 'evt-7', at: 7000 }] });
    store.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'layer mismatch', confidence: 0.9, anchors: [{ eventId: 'evt-8', at: 8000 }] });
    store.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p2', text: 'project mismatch', confidence: 0.9, anchors: [{ eventId: 'evt-5', at: 5000 }] });
    const dirty = store.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: 'dirty item', confidence: 0.9, anchors: [{ eventId: 'evt-2', at: 2000 }] });
    store.markDirty(dirty.sedimentId, 'source corrected');
    const old = store.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'alpha', projectId: 'p1', text: 'old topic', confidence: 0.9, anchors: [{ eventId: 'evt-3', at: 3000 }] });
    const replacement = store.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'alpha', projectId: 'p1', text: 'new topic', confidence: 0.9, anchors: [{ eventId: 'evt-4', at: 4000 }] });
    store.supersede(old.sedimentId, replacement.sedimentId);
    const handle = createObservatoryRoutes({} as never, {} as never, undefined, { sediments: { list: (input) => store.listAll(input) } });
    const get = async (query: string) => {
      const response = await handle(new Request(`http://127.0.0.1:7338/observatory/sediments?${query}`), '127.0.0.1');
      expect(response?.status).toBe(200);
      return await response!.json() as { items: Array<Record<string, unknown>> };
    };
    const filtered = await get('projectId=p1&layer=node&status=active&scope=p1&limit=5');
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]).toMatchObject({ sedimentId: wanted.sedimentId, status: 'active', anchors: [{ eventId: 'evt-1', at: 1000 }] });
    const dirtyResult = await get('projectId=p1&layer=global&status=dirty&scope=global');
    expect(dirtyResult.items).toHaveLength(1);
    expect(dirtyResult.items[0]).toMatchObject({ sedimentId: dirty.sedimentId, status: 'dirty', dirtyReason: 'source corrected', anchors: [{ eventId: 'evt-2', at: 2000 }] });
    const supersededResult = await get('projectId=p1&layer=topic&status=superseded&scope=alpha');
    expect(supersededResult.items).toHaveLength(1);
    expect(supersededResult.items[0]).toMatchObject({ sedimentId: old.sedimentId, status: 'superseded', supersededBySedimentId: replacement.sedimentId, anchors: [{ eventId: 'evt-3', at: 3000 }] });
    db.close();
  });
});
