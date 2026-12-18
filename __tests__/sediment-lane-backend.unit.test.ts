import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel } from '../src/factory.js';
import { sessionTokens } from '../src/session/index.js';
import { makeTempDir } from './helpers/tmp.js';

describe('KernelAgentMemoryBackend sediments lane', () => {
  test('caps active globals at 300 tokens and labels anchors and source locator', () => {
    const dir = makeTempDir('sediment-lane-global-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const g1 = kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '云'.repeat(200), confidence: 0.9, anchors: [{ eventId: 'evt-g1', at: 1000 }], updatedAt: 300 });
      const g2 = kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '海'.repeat(200), confidence: 0.9, anchors: [{ eventId: 'evt-g2', at: 2000 }], updatedAt: 250 });
      kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '山'.repeat(200), confidence: 0.9, anchors: [{ eventId: 'evt-g3', at: 3000 }], updatedAt: 200 });
      kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '脏'.repeat(10), confidence: 0.9, status: 'dirty', anchors: [{ eventId: 'evt-gd', at: 4000 }], updatedAt: 500 });
      kernel.sedimentStore.insert({ layer: 'global', kind: 'conclusion', scopeKey: 'global', projectId: 'p1', text: '旧'.repeat(10), confidence: 0.9, status: 'superseded', anchors: [{ eventId: 'evt-gs', at: 5000 }], updatedAt: 600 });
      const items = backend.sediments({ projectId: 'p1' });
      expect(items.map((item) => item.id)).toEqual([g1.sedimentId, g2.sedimentId]);
      expect(items.reduce((sum, item) => sum + sessionTokens(item.text.replace('[沉淀结论（非原文）] ', '')), 0)).toBeLessThanOrEqual(300);
      expect(items[0]?.text).toBe(`[沉淀结论（非原文）] ${g1.text}`);
      expect(items[0]?.sourceRefs).toEqual(['evt-g1']);
      expect(items[0]?.anchorEvent).toBe('evt-g1');
      expect(items[0]?.sourceLocator).toBe('read mem:evt-g1');
      expect(items[0]?.whyMatched).toBe('anchors=evt-g1@1000');
    } finally {
      kernel.close();
    }
  });

  test('query returns only matching active records and excludes dirty and superseded rows', () => {
    const dir = makeTempDir('sediment-lane-relevant-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
    try {
      const backend = new KernelAgentMemoryBackend(kernel);
      const active = kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'alpha 项目负责人苏晚晴', confidence: 0.9, anchors: [{ eventId: 'evt-a1', at: 111 }, { eventId: 'evt-a2', at: 222 }] });
      kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'beta 咖啡店', confidence: 0.9, anchors: [{ eventId: 'evt-b1', at: 333 }] });
      kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'alpha 脏结论', confidence: 0.9, status: 'dirty', dirtyReason: 'source corrected', anchors: [{ eventId: 'evt-d1', at: 444 }] });
      kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p1', projectId: 'p1', text: 'alpha 被取代', confidence: 0.9, status: 'superseded', anchors: [{ eventId: 'evt-s1', at: 555 }] });
      kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'p2', projectId: 'p2', text: 'alpha 别的项目', confidence: 0.9, anchors: [{ eventId: 'evt-o1', at: 666 }] });
      const items = backend.sediments({ projectId: 'p1', query: 'alpha', limit: 10 });
      expect(items.map((item) => item.id)).toEqual([active.sedimentId]);
      expect(items[0]?.text).toBe('[沉淀结论（非原文）] alpha 项目负责人苏晚晴');
      expect(items[0]?.sourceRefs).toEqual(['evt-a1', 'evt-a2']);
      expect(items[0]?.anchorEvent).toBe('evt-a1');
      expect(items[0]?.whyMatched).toBe('anchors=evt-a1@111,evt-a2@222');
      expect(items[0]?.sourceLocator).toBe('read mem:evt-a1');
    } finally {
      kernel.close();
    }
  });
});
