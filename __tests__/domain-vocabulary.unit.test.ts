import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { productFacetFor } from '../src/atlas/ProductFacet.js';
import { createMemoryKernel } from '../src/factory.js';
import { MEMORY_DIMENSIONS } from '../src/semantic/MemoryFrameSchema.js';
import { makeTempDir } from './helpers/tmp.js';

const root = join(import.meta.dir, '..');
const read = (file: string): string => readFileSync(join(root, file), 'utf8');
const rootDocs = readdirSync(root).filter((file) => file.endsWith('.md'));

/** Phrases the vocabulary change retired. A new document may not reintroduce them. */
const RETIRED_PHRASES = ['structure-first pulse navigation', 'pulse activation', 'pulse-activated'];

describe('domain vocabulary in code', () => {
  test('the six product facets and the thirteen storage dimensions are constants', () => {
    expect(MEMORY_DIMENSIONS).toEqual([
      'actor', 'entity', 'project', 'topic', 'issue', 'event', 'raw_event',
      'episode', 'task', 'object', 'location', 'time', 'state',
    ]);
    expect(MEMORY_DIMENSIONS).toHaveLength(13);
    expect(new Set(MEMORY_DIMENSIONS).size).toBe(13);

    const facets = [
      productFacetFor('time', '2026-06'),
      productFacetFor('entity', 'facet:person'),
      productFacetFor('location', 'tokyo'),
      productFacetFor('memoryKind', 'event'),
      productFacetFor('topic', 'PROJECT/x/deploy'),
      productFacetFor('state', 'sqlite'),
    ];
    expect([...new Set(facets)].sort()).toEqual(['event', 'person', 'place', 'state', 'time', 'topic']);
  });

  test('Facet is reserved for the six; internal entrances stay internal', () => {
    expect(productFacetFor('actor', 'zhang')).toBe('person');
    expect(productFacetFor('place', 'tokyo')).toBe('place');
    for (const [type, value] of [
      ['session', 's1'],
      ['thread', 't1'],
      ['actionKind', 'started'],
      ['issue', 'atlas-readability'],
      ['project', 'cogmem'],
      ['memoryKind', 'decision'],
    ] as const) {
      expect(productFacetFor(type, value)).toBeUndefined();
    }
  });

  test('one recall carries the raw-ledger wave and the Atlas wave', () => {
    const dir = makeTempDir('cogmem-domain-waves-');
    const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.db'), vectorBackend: 'sqlite-vec' });
    try {
      const event = kernel.appendEpisodeMessage({
        projectId: 'p', sessionId: 's', sourceAgent: 'a', role: 'user',
        text: 'The deploy window is Tuesday.', timestamp: Date.now() - 7_200_000,
      });
      kernel.memoryAtlasStore.upsertDocument({
        id: 'episode:domain-wave', projectId: 'p', nodeType: 'episode', sourceId: 'domain-wave',
        label: 'deploy window', summary: 'Deployment planning context', confidence: 0.9,
        supportCount: 1, status: 'active', evidenceEventIds: [event.eventId],
      });
      kernel.memoryAtlasStore.markProjectionClean('p');

      const result = new KernelAgentMemoryBackend(kernel).recall({
        agentId: 'a', projectId: 'p', query: 'deploy window', limit: 5, now: Date.now(),
      });
      const counts = (result as unknown as { decisionTrace: { candidateCounts: Record<string, number> } })
        .decisionTrace.candidateCounts;

      expect(counts.rawLedger).toBeGreaterThan(0);
      expect(counts.atlas).toBeGreaterThan(0);
      expect(result.items.some((item) => item.tags?.includes('raw_ledger') && item.tags.includes('atlas_node'))).toBe(true);
    } finally {
      kernel.close();
    }
  });

  test('no root document reintroduces a retired phrase', () => {
    for (const file of rootDocs) {
      for (const phrase of RETIRED_PHRASES) {
        expect(read(file), `${file} must not say "${phrase}"`).not.toContain(phrase);
      }
    }
  });
});
