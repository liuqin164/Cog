import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMemoryKernel } from '../src/factory.js';
import { AesGcmEncryptionProvider } from '../src/encryption/index.js';
import { deterministicFrameFallback } from '../src/semantic/DeterministicFrameFallback.js';
import { extractEntityCues } from '../src/utils/EntityCueExtractor.js';
import { makeTempDir } from './helpers/tmp.js';

function appendEvent(kernel: any, projectId: string, text: string, at: number, metadata: Record<string, unknown> = {}) {
  const sessionId = `s-${Math.random().toString(36).slice(2)}`;
  const event = kernel.eventStore.append({
    streamId: sessionId, streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message',
    projectId, sessionId, threadId: sessionId, role: 'user', sourceId: 'a:1', occurredAt: at,
    payload: { text, metadata: { sourceAgent: 'a', ...metadata } },
  });
  kernel.appendRawEventToEpisode(event, { projectId, sessionId, sourceAgent: 'a', now: at });
  return event;
}

function facetEdges(kernel: any, projectId: string) {
  return kernel.eventStore.getDatabase().query(
    "SELECT relation_type,target_id,source_authority FROM memory_edges WHERE project_id=? AND relation_type IN ('INVOLVES_ENTITY','ABOUT_TOPIC','LOCATED_AT') AND status IN ('active','weak') ORDER BY relation_type,target_id,source_authority",
  ).all(projectId) as Array<{ relation_type: string; target_id: string; source_authority: string }>;
}

describe('batch 0814 residuals', () => {
  test('incremental reindex clears stale free-removed entity and topic edges', () => {
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('inc-free-'), 'm.sqlite'), vectorBackend: 'sqlite-vec' });
    const projectId = 'inc-free';
    const base = Date.parse('2027-04-01T10:00:00Z');
    try {
      appendEvent(kernel, projectId, '林晓负责蓝鲸项目的预算确认。', base);
      kernel.rebuildMemoryAtlas({ projectId });
      expect(facetEdges(kernel, projectId).map((edge) => `${edge.relation_type}:${edge.target_id}`)).toEqual([
        'ABOUT_TOPIC:PROJECT/inc-free/蓝鲸项目',
        'INVOLVES_ENTITY:facet:林晓',
        'INVOLVES_ENTITY:facet:蓝鲸项目',
      ]);
      const correction = appendEvent(kernel, projectId, '不对，不是林晓负责蓝鲸项目，是周敏负责海豚计划。', base + 86_400_000);
      kernel.reindexMemoryAtlas({ projectId, eventId: correction.eventId });
      expect(facetEdges(kernel, projectId).map((edge) => `${edge.relation_type}:${edge.target_id}`)).toEqual([
        'ABOUT_TOPIC:PROJECT/inc-free/海豚计划',
        'INVOLVES_ENTITY:facet:周敏',
        'INVOLVES_ENTITY:facet:海豚计划',
      ]);
    } finally {
      kernel.close();
    }
  });

  test('encrypted project removes corrected labels and keeps excluded markers out of projections', () => {
    const kernel = createMemoryKernel({
      dbPath: join(makeTempDir('enc-free-'), 'm.sqlite'),
      vectorBackend: 'sqlite-vec',
      encryptionProvider: AesGcmEncryptionProvider.fromPassphrase('batch-0814-key'),
    });
    const projectId = 'enc-free';
    const base = Date.parse('2027-04-01T10:00:00Z');
    try {
      appendEvent(kernel, projectId, '林晓负责蓝鲸项目的预算确认。', base);
      kernel.rebuildMemoryAtlas({ projectId });
      appendEvent(kernel, projectId, '不对，不是林晓负责蓝鲸项目，是周敏负责海豚计划。', base + 86_400_000);
      appendEvent(kernel, projectId, '绝密暗号青龙帮别记这个。', base + 2 * 86_400_000, { memoryExcluded: true });
      kernel.rebuildMemoryAtlas({ projectId });
      expect(facetEdges(kernel, projectId).map((edge) => `${edge.relation_type}:${edge.target_id}`)).toEqual([
        'ABOUT_TOPIC:PROJECT/enc-free/海豚计划',
        'INVOLVES_ENTITY:facet:周敏',
        'INVOLVES_ENTITY:facet:海豚计划',
      ]);
      const db = kernel.eventStore.getDatabase();
      expect(db.query("SELECT COUNT(*) AS count FROM memory_events WHERE project_id=? AND (payload_json LIKE '%绝密暗号%' OR payload_json LIKE '%林晓%')").get(projectId)).toEqual({ count: 0 });
      expect(db.query("SELECT COUNT(*) AS count FROM memory_atlas_documents WHERE project_id=? AND (label LIKE '%绝密暗号%' OR summary LIKE '%绝密暗号%' OR metadata_json LIKE '%绝密暗号%')").get(projectId)).toEqual({ count: 0 });
    } finally {
      kernel.close();
    }
  });

  test('active legacy frame places do not survive correction or multiply within one episode', () => {
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('legacy-place-'), 'm.sqlite'), vectorBackend: 'sqlite-vec' });
    const projectId = 'legacy-place';
    const base = Date.parse('2027-04-01T10:00:00Z');
    const activateFrame = (episodeId: string) => {
      const episode = kernel.episodeStore.getEpisode(episodeId)!;
      const events = kernel.episodeStore.listEventLinks(episodeId).map((link) => kernel.eventStore.getEvent(link.eventId)!).filter(Boolean);
      const raw = deterministicFrameFallback({ projectId, episodeId, episodeType: episode.episodeType, events });
      const frame = { ...raw, sourceAuthority: 'processor' as const, needsReview: false, publishStatus: 'active' as const };
      const saved = kernel.memoryFrameStore.save({ frame, sourceFingerprint: `fp-${episodeId}`, status: 'active', publishStatus: 'active' });
      expect(kernel.memoryFrameStore.publish(saved.frameId, 'staged', 'active')).toBe(true);
    };
    try {
      appendEvent(kernel, projectId, '上午我在梅田办公室开会。', base);
      appendEvent(kernel, projectId, '下午我还在梅田办公室整理资料。', base + 1000);
      const oldEpisode = kernel.eventStore.getDatabase().query("SELECT episode_id FROM memory_episodes WHERE project_id=? ORDER BY started_at LIMIT 1").get(projectId) as { episode_id: string };
      activateFrame(oldEpisode.episode_id);
      kernel.rebuildMemoryAtlas({ projectId });
      const before = facetEdges(kernel, projectId).filter((edge) => edge.relation_type === 'LOCATED_AT' && edge.source_authority === 'memory_frame_projector');
      expect(before.length).toBe(1);
      const correction = appendEvent(kernel, projectId, '不对，不是在梅田办公室，是在难波会议室见客户。', base + 86_400_000);
      const correctionEpisode = kernel.eventStore.getDatabase().query("SELECT episode_id FROM memory_episode_events WHERE event_id=?").get(correction.eventId) as { episode_id: string };
      activateFrame(correctionEpisode.episode_id);
      kernel.rebuildMemoryAtlas({ projectId });
      const after = facetEdges(kernel, projectId).filter((edge) => edge.relation_type === 'LOCATED_AT');
      expect(after.filter((edge) => edge.source_authority === 'memory_frame_projector').map((edge) => edge.target_id)).toEqual(['难波会议室']);
      expect(after.filter((edge) => edge.source_authority === 'atlas_curator').map((edge) => edge.target_id)).toEqual([`${projectId}:难波会议室`]);
    } finally {
      kernel.close();
    }
  });

  test('compound names extract while brand and topic false fragments stay out', () => {
    expect(extractEntityCues('欧阳娜娜负责这次活动。').map((cue) => cue.label)).toEqual(['欧阳娜娜']);
    expect(extractEntityCues('王副总负责预算。').map((cue) => cue.label)).toEqual(['王副总']);
    expect(extractEntityCues('我跟特斯拉的工程师聊过电池。').map((cue) => cue.label)).toEqual(['电池']);
    expect(extractEntityCues('我跟星巴克谈过联名。')).toEqual([]);
  });

  test('user outbound action does not complete a third-party promise', () => {
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('third-party-actor-'), 'm.sqlite'), vectorBackend: 'sqlite-vec' });
    const projectId = 'third-party-actor';
    const base = Date.parse('2027-11-10T02:00:00Z');
    try {
      appendEvent(kernel, projectId, '周叔答应周四前把样品报价发给我。', base);
      appendEvent(kernel, projectId, '冬季新品清单已经发给周叔了。', base + 86_400_000);
      appendEvent(kernel, projectId, '我已经把样品报价发给了周叔了。', base + 2 * 86_400_000);
      appendEvent(kernel, projectId, '明天王芳答应交报告。', base + 2 * 86_400_000);
      appendEvent(kernel, projectId, '我把报告交给王芳了。', base + 3 * 86_400_000);
      kernel.commitments.compile({ projectId, now: base + 3 * 86_400_000 });
      const entries = kernel.commitments.list({ projectId, now: base + 3 * 86_400_000 });
      expect(entries).toHaveLength(2);
      expect(entries.every((entry) => entry.owner === 'third-party' && entry.status !== 'completed')).toBe(true);
      appendEvent(kernel, projectId, '周叔已经把样品报价发给我了。', base + 4 * 86_400_000);
      kernel.commitments.compile({ projectId, now: base + 4 * 86_400_000 });
      expect(kernel.commitments.list({ projectId, now: base + 4 * 86_400_000 }).find((entry) => entry.content.includes('样品报价'))?.status).toBe('completed');
    } finally {
      kernel.close();
    }
  });
});
