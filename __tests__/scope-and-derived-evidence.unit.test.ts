import { expect, test } from 'bun:test';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { EventStore } from '../src/store/EventStore.js';
import { createMemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

function appendWorkspaceEvent(store: EventStore, input: { projectId: string; workspaceId?: string; sessionId: string; text: string; occurredAt: number }): string {
  return store.append({
    streamType: 'thread',
    streamId: input.sessionId,
    eventType: 'RAW_EVENT_RECORDED',
    rawEventType: 'message',
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    threadId: input.sessionId,
    sessionId: input.sessionId,
    role: 'user',
    sourceId: 'a',
    occurredAt: input.occurredAt,
    payload: { text: input.text },
  }).eventId;
}

function sortedIds(values: readonly string[]): string[] {
  return [...values].sort();
}

test('EventStore workspace filters are strict across projects and exclude unlabelled rows', () => {
  const store = new EventStore(':memory:', undefined, 'UTC');
  try {
    const base = 1_700_000_000_000;
    const pA = appendWorkspaceEvent(store, { projectId: 'p-a', workspaceId: 'w-a', sessionId: 'sess-a', text: 'alpha workspace local', occurredAt: base });
    const pALegacy = appendWorkspaceEvent(store, { projectId: 'p-a', sessionId: 'sess-legacy', text: 'alpha legacy local', occurredAt: base + 1 });
    const pAOther = appendWorkspaceEvent(store, { projectId: 'p-a', workspaceId: 'w-b', sessionId: 'sess-other', text: 'alpha other local', occurredAt: base + 2 });
    const pB = appendWorkspaceEvent(store, { projectId: 'p-b', workspaceId: 'w-a', sessionId: 'sess-b', text: 'alpha workspace foreign', occurredAt: base + 3 });
    const pBLegacy = appendWorkspaceEvent(store, { projectId: 'p-b', sessionId: 'sess-legacy-b', text: 'alpha legacy foreign', occurredAt: base + 4 });

    expect(sortedIds(store.queryEvents(1, 50, { workspaceId: ['w-a'] }).records.map((event) => event.eventId))).toEqual(sortedIds([pA, pB]));
    expect(sortedIds(store.queryEvents(1, 50, { projectId: ['p-a'], workspaceId: ['w-a'] }).records.map((event) => event.eventId))).toEqual([pA]);
    expect(sortedIds(store.queryEvents(1, 50, { projectId: ['p-a'] }).records.map((event) => event.eventId))).toEqual(sortedIds([pA, pALegacy, pAOther]));

    expect(sortedIds(store.searchRawEvents('alpha', { workspaceId: 'w-a' }).map((event) => event.eventId))).toEqual(sortedIds([pA, pB]));
    expect(sortedIds(store.searchRawEvents('alpha', { projectId: 'p-a', workspaceId: 'w-a' }).map((event) => event.eventId))).toEqual([pA]);
    expect(sortedIds(store.searchRawEvents('alpha', { projectId: 'p-a' }).map((event) => event.eventId))).toEqual(sortedIds([pA, pALegacy, pAOther]));
    expect(store.countRawEventMatches('alpha', { workspaceId: 'w-a' })).toBe(2);
    expect(store.countRawEventMatches('alpha', { projectId: 'p-a', workspaceId: 'w-a' })).toBe(1);

    expect(sortedIds(store.getLatestSessionIds({ workspaceId: 'w-a' }, 20))).toEqual(sortedIds(['sess-a', 'sess-b']));
    expect(store.getLatestSessionIds({ projectId: 'p-a', workspaceId: 'w-a' }, 20)).toEqual(['sess-a']);
    expect(sortedIds(store.getLatestSessionIds({ projectId: 'p-a' }, 20))).toEqual(sortedIds(['sess-a', 'sess-legacy', 'sess-other']));

    expect(sortedIds(store.listRawEventsAfterGlobalSeq({ workspaceId: 'w-a' }).map((event) => event.eventId))).toEqual(sortedIds([pA, pB]));
    expect(sortedIds(store.listRawEventsAfterGlobalSeq({ projectId: 'p-a', workspaceId: 'w-a' }).map((event) => event.eventId))).toEqual([pA]);
    expect(sortedIds(store.listRawEventsAfterGlobalSeq({ projectId: 'p-a' }).map((event) => event.eventId))).toEqual(sortedIds([pA, pALegacy, pAOther]));
    expect(pBLegacy).toBeString();
  } finally {
    store.close();
  }
});

test('legacy unlabelled workspace compatibility is opt-in, same-project and default-range only', () => {
  const store = new EventStore(':memory:', undefined, 'UTC');
  try {
    const base = 1_700_000_000_000;
    const defaultA = appendWorkspaceEvent(store, { projectId: 'p-a', workspaceId: 'p-a', sessionId: 'sess-default', text: 'alpha default local', occurredAt: base });
    const legacyA = appendWorkspaceEvent(store, { projectId: 'p-a', sessionId: 'sess-legacy', text: 'alpha legacy local', occurredAt: base + 1 });
    const otherA = appendWorkspaceEvent(store, { projectId: 'p-a', workspaceId: 'w-b', sessionId: 'sess-other', text: 'alpha other local', occurredAt: base + 2 });
    const legacyB = appendWorkspaceEvent(store, { projectId: 'p-b', sessionId: 'sess-legacy-b', text: 'alpha legacy foreign', occurredAt: base + 3 });

    expect(sortedIds(store.searchRawEvents('alpha', { workspaceId: 'p-a', includeLegacyUnlabelledWorkspace: true }).map((event) => event.eventId))).toEqual([defaultA]);
    expect(sortedIds(store.searchRawEvents('alpha', { projectId: 'p-a', workspaceId: 'p-a' }).map((event) => event.eventId))).toEqual([defaultA]);
    expect(sortedIds(store.searchRawEvents('alpha', { projectId: 'p-a', workspaceId: 'p-a', includeLegacyUnlabelledWorkspace: true }).map((event) => event.eventId))).toEqual(sortedIds([defaultA, legacyA]));
    expect(sortedIds(store.searchRawEvents('alpha', { projectId: 'p-a', workspaceId: 'p-a', includeLegacyUnlabelledWorkspace: true, startTime: base + 1, endTime: base + 10 }).map((event) => event.eventId))).toEqual([legacyA]);
    expect(sortedIds(store.queryEvents(1, 50, { projectId: ['p-a'], workspaceId: ['p-a'], includeLegacyUnlabelledWorkspace: true }).records.map((event) => event.eventId))).toEqual(sortedIds([defaultA, legacyA]));
    expect(sortedIds(store.queryEvents(1, 50, { projectId: ['p-a'], workspaceId: ['p-a'], includeLegacyUnlabelledWorkspace: true, startTime: base + 1, endTime: base + 10 }).records.map((event) => event.eventId))).toEqual([legacyA]);
    expect(sortedIds(store.getLatestSessionIds({ projectId: 'p-a', workspaceId: 'p-a', includeLegacyUnlabelledWorkspace: true }, 20))).toEqual(sortedIds(['sess-default', 'sess-legacy']));
    expect(otherA).toBeString();
    expect(legacyB).toBeString();
  } finally {
    store.close();
  }
});

function setupBackend(prefix: string) {
  const dir = makeTempDir(prefix);
  const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db'), projectTimeZone: 'UTC' });
  const backend = new KernelAgentMemoryBackend(kernel, {
    binding: kernel.occasionScope.register({ channelId: prefix, occasion: 'private' }),
  });
  return { kernel, backend };
}

test('recall keeps legacy unlabelled workspace history only through the scoped default-workspace opt-in', async () => {
  const { kernel, backend } = setupBackend('recall-workspace-compat-');
  try {
    const projectId = 'p-compat';
    const base = 1_700_000_000_000;
    await backend.rememberTurnWithResult({ agentId: 'a', projectId, workspaceId: projectId, sessionId: 's-default', threadId: 's-default', userText: '青岚项目的负责人是顾北。', assistantText: '好。', timestamp: base, timeZone: 'UTC', ingestMode: 'raw_archive_only' });
    await backend.rememberTurnWithResult({ agentId: 'a', projectId, sessionId: 's-legacy', threadId: 's-legacy', userText: '青岚项目的备用负责人是沈南。', assistantText: '记下了。', timestamp: base + 1_000, timeZone: 'UTC', ingestMode: 'raw_archive_only' });
    await backend.rememberTurnWithResult({ agentId: 'a', projectId, workspaceId: 'ws-other', sessionId: 's-other', threadId: 's-other', userText: '青岚项目的外部负责人是周北。', assistantText: '收到。', timestamp: base + 2_000, timeZone: 'UTC', ingestMode: 'raw_archive_only' });
    const query = '青岚项目 负责人';
    const compat = backend.recall({ agentId: 'a', projectId, workspaceId: projectId, includeLegacyUnlabelledWorkspace: true, query, limit: 8, now: base + 60_000, timeZone: 'UTC' });
    expect(compat.items.some((item) => item.text.includes('沈南'))).toBe(true);
    expect(compat.items.some((item) => item.text.includes('周北'))).toBe(false);
    const strict = backend.recall({ agentId: 'a', projectId, workspaceId: projectId, query, limit: 8, now: base + 60_000, timeZone: 'UTC' });
    expect(strict.items.some((item) => item.text.includes('沈南'))).toBe(false);
    expect(strict.items.some((item) => item.text.includes('顾北'))).toBe(true);
    const ranged = backend.recall({ agentId: 'a', projectId, workspaceId: projectId, includeLegacyUnlabelledWorkspace: true, startTime: base + 2_000, endTime: base + 60_000, query, limit: 8, now: base + 60_000, timeZone: 'UTC' });
    expect(ranged.items.some((item) => item.text.includes('沈南'))).toBe(false);
  } finally {
    kernel.close();
  }
});

test('mixed workspace and excluded atlas evidence is conservatively dropped while clean evidence is retained', () => {
  const { kernel, backend } = setupBackend('atlas-mixed-workspace-');
  try {
    const projectId = 'p-mixed-atlas';
    const base = Date.UTC(2028, 0, 5, 2, 0, 0);
    const visibleWorkspace = kernel.recordRawEvent({ projectId, workspaceId: 'w-a', threadId: 't-a', sessionId: 's-a', role: 'user', content: '基础的锚点记录一。', occurredAt: base, sourceId: 'a' });
    const visibleExcluded = kernel.recordRawEvent({ projectId, workspaceId: 'w-a', threadId: 't-a', sessionId: 's-a', role: 'user', content: '基础的锚点记录二。', occurredAt: base + 1, sourceId: 'a' });
    const visibleMissing = kernel.recordRawEvent({ projectId, workspaceId: 'w-a', threadId: 't-a', sessionId: 's-a', role: 'user', content: '基础的锚点记录三。', occurredAt: base + 2, sourceId: 'a' });
    const visibleClean = kernel.recordRawEvent({ projectId, workspaceId: 'w-a', threadId: 't-a', sessionId: 's-a', role: 'user', content: '基础的锚点记录四。', occurredAt: base + 3, sourceId: 'a' });
    const foreign = kernel.recordRawEvent({ projectId, workspaceId: 'w-b', threadId: 't-b', sessionId: 's-b', role: 'user', content: 'MOONFALL foreign marker', occurredAt: base + 4, sourceId: 'a' });
    const excluded = kernel.recordRawEvent({ projectId, workspaceId: 'w-a', threadId: 't-a', sessionId: 's-a', role: 'user', content: 'EXCLUDED marker', occurredAt: base + 5, sourceId: 'a' });
    kernel.eventStore.setMemoryExcluded(excluded.eventId, true);
    kernel.memoryAtlasStore.upsertDocument({ id: 'episode:mixed-workspace', projectId, nodeType: 'episode', sourceId: 'mixed-workspace', label: '蓝湾 MOONFALL', summary: '蓝湾负责人 MOONFALL foreign summary', confidence: 0.9, supportCount: 2, status: 'active', evidenceEventIds: [visibleWorkspace.eventId, foreign.eventId] });
    kernel.memoryAtlasStore.upsertDocument({ id: 'episode:mixed-excluded', projectId, nodeType: 'episode', sourceId: 'mixed-excluded', label: '蓝湾 EXCLUDED', summary: '蓝湾负责人 EXCLUDED summary', confidence: 0.9, supportCount: 2, status: 'active', evidenceEventIds: [visibleExcluded.eventId, excluded.eventId] });
    kernel.memoryAtlasStore.upsertDocument({ id: 'episode:mixed-missing', projectId, nodeType: 'episode', sourceId: 'mixed-missing', label: '蓝湾 MISSING', summary: '蓝湾负责人 MISSING summary', confidence: 0.9, supportCount: 2, status: 'active', evidenceEventIds: [visibleMissing.eventId, 'evt-missing-dependency'] });
    kernel.memoryAtlasStore.upsertDocument({ id: 'episode:clean-visible', projectId, nodeType: 'episode', sourceId: 'clean-visible', label: '蓝湾 CLEANSUMMARY', summary: '蓝湾负责人 顾北 CLEANSUMMARY', confidence: 0.9, supportCount: 1, status: 'active', evidenceEventIds: [visibleClean.eventId] });
    kernel.memoryAtlasStore.markProjectionClean(projectId);
    const result = backend.recall({ agentId: 'a', projectId, workspaceId: 'w-a', query: '蓝湾 负责人', limit: 10, now: base + 60_000, timeZone: 'UTC' });
    expect(JSON.stringify(result.items)).not.toContain('MOONFALL');
    expect(JSON.stringify(result.items)).not.toContain('EXCLUDED');
    expect(JSON.stringify(result.items)).not.toContain('MISSING');
    expect(result.items.some((item) => item.canonicalId === 'episode:mixed-workspace')).toBe(false);
    expect(result.items.some((item) => item.canonicalId === 'episode:mixed-excluded')).toBe(false);
    expect(result.items.some((item) => item.canonicalId === 'episode:mixed-missing')).toBe(false);
    expect(result.items.some((item) => item.canonicalId === 'episode:clean-visible')).toBe(true);
  } finally {
    kernel.close();
  }
});

test('real atlas generation hides mixed workspace summaries while whole-project visible coverage remains', async () => {
  const { kernel, backend } = setupBackend('atlas-mixed-generated-');
  try {
    const projectId = 'p-generated-mixed';
    const base = Date.UTC(2028, 0, 6, 2, 0, 0);
    const hidden = kernel.recordRawEvent({ projectId, workspaceId: 'w-b', threadId: 's-gen', sessionId: 's-gen', role: 'user', content: 'MOONFALL memory drift note.', occurredAt: base, sourceId: 'a', metadata: { sourceAgent: 'a' } });
    kernel.appendRawEventToEpisode(hidden, { projectId, sessionId: 's-gen', sourceAgent: 'a', now: base });
    const visible = kernel.recordRawEvent({ projectId, workspaceId: 'w-a', threadId: 's-gen', sessionId: 's-gen', role: 'assistant', content: '蓝湾工程负责人是顾北。', occurredAt: base + 1_000, sourceId: 'a', metadata: { sourceAgent: 'a' }, parentEventId: hidden.eventId, prevEventId: hidden.eventId, causalityType: 'replies_to' });
    kernel.appendRawEventToEpisode(visible, { projectId, sessionId: 's-gen', sourceAgent: 'a', now: base + 1_000 });
    const hiddenId = hidden.eventId;
    const episodeId = kernel.episodeStore.getEventLink(hiddenId)?.episodeId;
    expect(episodeId).toBe(kernel.episodeStore.getEventLink(visible.eventId)?.episodeId);
    kernel.rebuildMemoryAtlas({ projectId });
    const doc = kernel.memoryAtlasStore.getNode(`episode:${episodeId}`, projectId);
    expect(doc?.label ?? '').toContain('MOONFALL');
    const cardQuery = '2028-01-06 MOONFALL memory';
    const cards = kernel.graphExplore(cardQuery, { projectId, includeEvidence: true, limit: 10, now: base + 60_000, timeZone: 'UTC' }).cards ?? [];
    expect(cards.some((card) => card.canonicalId === `episode:${episodeId}`)).toBe(true);
    const direct = backend.recall({ agentId: 'a', projectId, workspaceId: 'w-a', query: cardQuery, limit: 8, now: base + 60_000, timeZone: 'UTC' });
    expect(JSON.stringify(direct.items)).not.toContain('MOONFALL');
    expect(direct.items.some((item) => item.canonicalId === `episode:${episodeId}`)).toBe(false);
    const historical = backend.recall({ agentId: 'a', projectId, workspaceId: 'w-a', query: `还记得 ${cardQuery}`, limit: 8, now: base + 60_000, timeZone: 'UTC' });
    expect(JSON.stringify(historical.items)).not.toContain('MOONFALL');
    expect(JSON.stringify(historical.atlasCards ?? [])).not.toContain('MOONFALL');
    const wholeProject = backend.recall({ agentId: 'a', projectId, query: `还记得 ${cardQuery}`, limit: 8, now: base + 60_000, timeZone: 'UTC' });
    expect(wholeProject.atlasCards?.some((card) => card.canonicalId === `episode:${episodeId}`)).toBe(true);
    expect(JSON.stringify(wholeProject.items)).toContain('MOONFALL');
  } finally {
    kernel.close();
  }
});

test('mixed secret and life atlas evidence is suppressed without exposing hidden ids in items', () => {
  const { kernel, backend } = setupBackend('atlas-mixed-private-');
  try {
    const projectId = 'p-mixed-private';
    const base = Date.UTC(2028, 0, 7, 2, 0, 0);
    const anchor = kernel.recordRawEvent({ projectId, workspaceId: 'w-a', threadId: 't-a', sessionId: 's-a', role: 'user', content: 'penguin walrus anchor note', occurredAt: base, sourceId: 'a' });
    const secret = kernel.recordRawEvent({ projectId, workspaceId: 'w-a', threadId: 't-a', sessionId: 's-a', role: 'user', content: 'vault item zephyr ghp_abcdefghijklmnopqrstuvwx', occurredAt: base + 1, sourceId: 'a' });
    const life = kernel.recordRawEvent({ projectId, workspaceId: 'w-a', threadId: 't-a', sessionId: 's-a', role: 'user', content: 'life hidden marker 我的过敏记录在档案里', occurredAt: base + 2, sourceId: 'a' });
    kernel.memoryAtlasStore.upsertDocument({ id: 'event:penguin-secret-mixed', projectId, nodeType: 'event', sourceId: 'penguin-secret-mixed', label: 'penguin secret mixed', summary: 'penguin secret mixed vault item zephyr', confidence: 0.9, supportCount: 2, status: 'active', evidenceEventIds: [anchor.eventId, secret.eventId] });
    kernel.memoryAtlasStore.upsertDocument({ id: 'event:walrus-life-mixed', projectId, nodeType: 'event', sourceId: 'walrus-life-mixed', label: 'walrus life mixed', summary: 'walrus life mixed life hidden marker', confidence: 0.9, supportCount: 2, status: 'active', evidenceEventIds: [anchor.eventId, life.eventId] });
    kernel.memoryAtlasStore.markProjectionClean(projectId);
    const secretResult = backend.recall({ agentId: 'a', projectId, workspaceId: 'w-a', query: 'penguin secret', limit: 10, now: base + 60_000, timeZone: 'UTC' });
    const lifeResult = backend.recall({ agentId: 'a', projectId, workspaceId: 'w-a', query: 'walrus life', limit: 10, now: base + 60_000, timeZone: 'UTC' });
    const itemsJson = JSON.stringify([...secretResult.items, ...lifeResult.items]);
    expect(itemsJson).not.toContain('vault item zephyr');
    expect(itemsJson).not.toContain('life hidden marker');
    expect(itemsJson).not.toContain(secret.eventId);
    expect(itemsJson).not.toContain(life.eventId);
    expect(secretResult.items.some((item) => item.canonicalId === 'event:penguin-secret-mixed')).toBe(false);
    expect(lifeResult.items.some((item) => item.canonicalId === 'event:walrus-life-mixed')).toBe(false);
    expect(secretResult.decisionTrace?.suppressed).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: 'secret_bearing_withheld' }),
    ]));
    expect(lifeResult.decisionTrace?.suppressed).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: 'life_sensitivity_withheld' }),
    ]));
  } finally {
    kernel.close();
  }
});
