import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createMemoryKernel } from 'cogmem';
import { startKernelHttpFace } from '../src/kernel-host.ts';
import { makeTempDir } from './helpers.ts';

const TOKEN = 'a'.repeat(64);

async function startFace(dir: string) {
  const dbPath = join(dir, 'data', 'memory.sqlite');
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, 'data', 'observatory-token'), `${TOKEN}\n`, { mode: 0o600 });
  const kernel = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
  const face = await startKernelHttpFace(kernel, { port: 0, hostname: '127.0.0.1' });
  return { kernel, face };
}

describe('observatory sediments face integration', () => {
  test('serves filtered sediments, anchor event context, page slot, and static script over the shell face', async () => {
    const dir = makeTempDir('observatory-sediments-face-');
    const { kernel, face } = await startFace(dir);
    try {
      const projectId = 'face-sediments';
      const event = kernel.recordRawEvent({ projectId, threadId: 't', role: 'user', content: '云栖计划的负责人是苏晚晴。' });
      const anchors = [{ eventId: event.eventId, at: event.occurredAt }];
      const active = kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: projectId, projectId, text: '云栖计划由苏晚晴负责', confidence: 0.9, anchors });
      const dirty = kernel.sedimentStore.insert({ layer: 'node', kind: 'conclusion', scopeKey: 'dirty-scope', projectId, text: '待确认结论', confidence: 0.8, anchors });
      kernel.sedimentStore.markDirty(dirty.sedimentId, 'source corrected');
      const superseded = kernel.sedimentStore.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'old-topic', projectId, text: '旧结论', confidence: 0.8, anchors });
      const replacement = kernel.sedimentStore.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'old-topic', projectId, text: '新结论', confidence: 0.8, anchors });
      kernel.sedimentStore.supersede(superseded.sedimentId, replacement.sedimentId);

      const listResponse = await fetch(`${face.baseUrl}/observatory/sediments?projectId=${projectId}`);
      expect(listResponse.status).toBe(200);
      const listed = await listResponse.json() as { items: Array<{ sedimentId: string; text: string; status: string; anchors: Array<{ eventId: string; at: number }>; supersededBySedimentId?: string; dirtyReason?: string }> };
      expect(listed.items.find((item) => item.sedimentId === active.sedimentId)).toMatchObject({ text: '云栖计划由苏晚晴负责', status: 'active', anchors: [{ eventId: event.eventId, at: event.occurredAt }] });
      expect(listed.items.find((item) => item.sedimentId === superseded.sedimentId)).toMatchObject({ text: '旧结论', status: 'superseded', supersededBySedimentId: replacement.sedimentId, anchors: [{ eventId: event.eventId, at: event.occurredAt }] });
      expect(listed.items.find((item) => item.sedimentId === dirty.sedimentId)?.status).toBe('dirty');

      const dirtyResponse = await fetch(`${face.baseUrl}/observatory/sediments?projectId=${projectId}&status=dirty`);
      expect(dirtyResponse.status).toBe(200);
      const dirtyListed = await dirtyResponse.json() as { items: Array<{ sedimentId: string; text: string; status: string; dirtyReason?: string; anchors: Array<{ eventId: string; at: number }> }> };
      expect(dirtyListed.items.map((item) => item.sedimentId)).toEqual([dirty.sedimentId]);
      expect(dirtyListed.items[0]).toMatchObject({ text: '待确认结论', status: 'dirty', dirtyReason: 'source corrected', anchors: [{ eventId: event.eventId, at: event.occurredAt }] });

      const contextResponse = await fetch(`${face.baseUrl}/observatory/event-context?eventId=${encodeURIComponent(event.eventId)}`);
      expect(contextResponse.status).toBe(200);
      const context = await contextResponse.json() as { eventId: string; events: Array<{ eventId: string; text: string }> };
      expect(context.eventId).toBe(event.eventId);
      expect(context.events.find((item) => item.eventId === event.eventId)?.text).toContain('云栖计划的负责人是苏晚晴');

      const pageResponse = await fetch(`${face.baseUrl}/observatory/`);
      expect(pageResponse.status).toBe(200);
      const html = await pageResponse.text();
      expect(html).toContain('沉淀');
      expect(html).toContain('/observatory/sediments.js');

      const scriptResponse = await fetch(`${face.baseUrl}/observatory/sediments.js`);
      expect(scriptResponse.status).toBe(200);
      expect(scriptResponse.headers.get('content-type')).toContain('javascript');
      expect(await scriptResponse.text()).toContain('/observatory/sediments');

      const appResponse = await fetch(`${face.baseUrl}/observatory/app.js`);
      expect(appResponse.status).toBe(200);
      const appSource = await appResponse.text();
      const dictionary = (language: 'zh' | 'ja' | 'en') => {
        const start = appSource.indexOf(`  ${language}: {`);
        const end = appSource.indexOf('\n  },', start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        return appSource.slice(start, end);
      };
      expect(/slot_sediments:\s*'([^']+)'/u.exec(dictionary('zh'))?.[1]).toBe('沉淀');
      expect(/slot_sediments:\s*'([^']+)'/u.exec(dictionary('ja'))?.[1]).toBe('沈殿');
      expect(/slot_sediments:\s*'([^']+)'/u.exec(dictionary('en'))?.[1]).toBe('Conclusions');
    } finally {
      face.stop();
      kernel.close();
    }
  }, 30_000);
});
