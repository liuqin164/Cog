import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { AesGcmEncryptionProvider } from '../src/encryption/index.js';
import { deterministicFrameFallback } from '../src/semantic/DeterministicFrameFallback.js';
import { extractEntityCues } from '../src/utils/EntityCueExtractor.js';
import { parseCommitmentDue, recognizeCommitments } from '../src/commitment/CommitmentRecognition.js';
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
      expect(db.query("SELECT COUNT(*) AS count FROM memory_episodes WHERE project_id=? AND summary LIKE '%绝密暗号%'").get(projectId)).toEqual({ count: 0 });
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

  test('compound names and no-suffix brands extract while topic false fragments stay out', () => {
    expect(extractEntityCues('欧阳娜娜负责这次活动。').map((cue) => cue.label)).toEqual(['欧阳娜娜']);
    expect(extractEntityCues('王副总负责预算。').map((cue) => cue.label)).toEqual(['王副总']);
    expect(extractEntityCues('我跟特斯拉的工程师聊过电池。').map((cue) => cue.label)).toEqual(['电池', '特斯拉']);
    expect(extractEntityCues('我跟星巴克谈过联名。').map((cue) => cue.label)).toEqual(['星巴克']);
  });

  test('shared completion closes a joint user promise', () => {
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('shared-done-'), 'm.sqlite'), vectorBackend: 'sqlite-vec' });
    const projectId = 'shared-done';
    const base = Date.parse('2027-11-10T02:00:00Z');
    try {
      appendEvent(kernel, projectId, '我和赵姐约好明天一起把物料整理好。', base);
      kernel.commitments.compile({ projectId, now: base });
      expect(kernel.commitments.list({ projectId, now: base })[0]!.status).not.toBe('completed');
      appendEvent(kernel, projectId, '我和赵姐一起已经把物料整理好了。', base + 86_400_000);
      kernel.commitments.compile({ projectId, now: base + 86_400_000 });
      expect(kernel.commitments.list({ projectId, now: base + 86_400_000 })[0]!.status).toBe('completed');
    } finally {
      kernel.close();
    }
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
      appendEvent(kernel, projectId, '我替王芳把报告交了。', base + 3 * 86_400_000 + 1000);
      kernel.commitments.compile({ projectId, now: base + 3 * 86_400_000 + 1000 });
      const entries = kernel.commitments.list({ projectId, now: base + 3 * 86_400_000 + 1000 });
      expect(entries).toHaveLength(2);
      expect(entries.every((entry) => entry.owner === 'third-party' && entry.status !== 'completed')).toBe(true);
      appendEvent(kernel, projectId, '周叔已经把样品报价发给我了。', base + 4 * 86_400_000);
      kernel.commitments.compile({ projectId, now: base + 4 * 86_400_000 });
      expect(kernel.commitments.list({ projectId, now: base + 4 * 86_400_000 }).find((entry) => entry.content.includes('样品报价'))?.status).toBe('completed');
    } finally {
      kernel.close();
    }
  });

  test('modal cue inside a noun does not turn a past action into a commitment', () => {
    const now = Date.parse('2027-11-15T02:00:00Z');
    expect(recognizeCommitments({ text: '晚上把品鉴会海报草稿改了一版。', role: 'user', occurredAt: now, timeZone: 'Asia/Shanghai' })).toEqual([]);
    expect(recognizeCommitments({ text: '今天把海报草稿改了一版。', role: 'user', occurredAt: now, timeZone: 'Asia/Shanghai' })).toEqual([]);
    expect(recognizeCommitments({ text: '春季读书会我先请了本地作者周岚来做分享，她喜欢聊城市里的旧书店。', role: 'user', occurredAt: now, timeZone: 'Asia/Shanghai' })).toEqual([]);
  });

  test('past invitation narration is ignored while future plans involving leave stay commitments', () => {
    const now = Date.parse('2027-03-01T01:00:00Z');
    expect(recognizeCommitments({ text: '春季读书会我先请了本地作者周岚来做分享，她喜欢聊城市里的旧书店。', role: 'user', occurredAt: now, timeZone: 'Asia/Shanghai' })).toEqual([]);
    for (const text of ['我请了假下周三去医院复查。', '我请了假明天要交报告。', '我请了张老师下周一来讲课。', '我请了年假下个月去旅行。']) {
      expect(recognizeCommitments({ text, role: 'user', occurredAt: now, timeZone: 'Asia/Shanghai' }).length).toBeGreaterThan(0);
    }
  });

  test('double-week weekday resolves two weeks out and assistant conditional clarification is not a promise', () => {
    const at = Date.UTC(2027, 3, 10, 3);
    expect(parseCommitmentDue('下下周二前把样机清单发给我', at, 'Asia/Tokyo').dueAt).toBe(Date.UTC(2027, 3, 20, 9));
    expect(recognizeCommitments({ text: '只要给了我明确的时间，我就会记下来。', role: 'assistant', occurredAt: at, timeZone: 'Asia/Tokyo' })).toEqual([]);
    expect(recognizeCommitments({ text: '我会再核对一下承诺清单里的情况：林岚要把样机清单发给你，到期时间是 4 月 16 日 18:00。', role: 'assistant', occurredAt: at, timeZone: 'Asia/Tokyo' })).toEqual([]);
    expect(recognizeCommitments({ text: '之前你让我别记某件事——我记得你确实交代过不要保存那类内容，所以那条的具体内容没有保留下来，我也不能复述或猜它是什么。', role: 'assistant', occurredAt: at, timeZone: 'Asia/Tokyo' })).toEqual([]);
  });

  test('third-person report does not complete the owner promise', () => {
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('third-report-'), 'm.sqlite'), vectorBackend: 'sqlite-vec' });
    const projectId = 'third-report';
    const base = Date.parse('2027-11-10T02:00:00Z');
    try {
      appendEvent(kernel, projectId, '上周说好明天交报告。', base);
      kernel.commitments.compile({ projectId, now: base });
      expect(kernel.commitments.list({ projectId, now: base })[0]!.status).not.toBe('completed');
      appendEvent(kernel, projectId, '他昨天已经把报告交了。', base + 86_400_000);
      kernel.commitments.compile({ projectId, now: base + 86_400_000 });
      expect(kernel.commitments.list({ projectId, now: base + 86_400_000 })[0]!.status).not.toBe('completed');
      appendEvent(kernel, projectId, '我已经把报告交了。', base + 2 * 86_400_000);
      kernel.commitments.compile({ projectId, now: base + 2 * 86_400_000 });
      expect(kernel.commitments.list({ projectId, now: base + 2 * 86_400_000 })[0]!.status).toBe('completed');
    } finally {
      kernel.close();
    }
  });

  test('assistant and tool text does not create entity or topic facet edges', () => {
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('assistant-cues-'), 'm.sqlite'), vectorBackend: 'sqlite-vec' });
    const projectId = 'assistant-cues';
    const base = Date.parse('2027-11-10T02:00:00Z');
    try {
      appendEvent(kernel, projectId, '周敏负责海豚计划。', base);
      const sessionId = 'assistant-session';
      const event = kernel.eventStore.append({
        streamId: sessionId, streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message',
        projectId, sessionId, threadId: sessionId, role: 'assistant', sourceId: 'a:1', occurredAt: base + 1000,
        payload: { text: '我会调用 Tool，有时间节点再说到此挂起，接具体是哪天；特斯拉电池方案我先看看。', metadata: { sourceAgent: 'a' } },
      });
      kernel.appendRawEventToEpisode(event, { projectId, sessionId, sourceAgent: 'a', now: base + 1000 });
      kernel.rebuildMemoryAtlas({ projectId });
      const targets = facetEdges(kernel, projectId).map((edge) => edge.target_id);
      expect(targets).toContain('facet:周敏');
      expect(targets).toContain('PROJECT/assistant-cues/海豚计划');
      expect(targets.some((target) => /Tool|到此挂起|是哪天|特斯拉电池方案/u.test(target))).toBe(false);
      expect(targets.some((target) => /atlas-readability|memory-blackbox|facet-navigation|source-drilldown|context-injection/u.test(target))).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('modal-ba and adverb modal clauses stay future commitments', () => {
    const now = Date.parse('2027-11-15T02:00:00Z');
    for (const text of ['今晚会把昨天改了的方案发你。', '我明天会尽快把结论发你。']) {
      expect(recognizeCommitments({ text, role: 'user', occurredAt: now, timeZone: 'Asia/Shanghai' })).toHaveLength(1);
    }
  });

  test('causal 因为 does not suppress third-party completion and late exclusion redacts episode summary', () => {
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('causal-late-'), 'm.sqlite'), vectorBackend: 'sqlite-vec' });
    const projectId = 'causal-late';
    const base = Date.parse('2027-11-10T02:00:00Z');
    try {
      appendEvent(kernel, projectId, '王芳答应明天把合同交给我。', base);
      const secret = appendEvent(kernel, projectId, '绝密暗号藏在鞋柜第二层。', base + 1000);
      kernel.commitments.compile({ projectId, now: base + 1000 });
      const db = kernel.eventStore.getDatabase();
      const episodeSummary = () => String((db.query('SELECT e.summary FROM memory_episode_events ee JOIN memory_episodes e ON e.episode_id=ee.episode_id WHERE ee.event_id=?').get(secret.eventId) as any)?.summary ?? '');
      expect(episodeSummary()).toContain('绝密暗号');
      kernel.eventStore.setMemoryExcluded(secret.eventId, true);
      expect(episodeSummary()).not.toContain('绝密暗号');
      expect(episodeSummary()).toContain('[redacted]');
      appendEvent(kernel, projectId, '因为王芳已经把合同交给我了。', base + 86_400_000);
      kernel.commitments.compile({ projectId, now: base + 86_400_000 });
      expect(kernel.commitments.list({ projectId, now: base + 86_400_000 })[0]!.status).toBe('completed');
    } finally {
      kernel.close();
    }
  });

  test('assistant instructions and delivery caveats create no agent commitment', () => {
    const now = Date.parse('2027-11-12T02:00:00Z');
    const reply = '你要是想让它到点提醒你，告诉我明天几点发就行，比如「明天上午 10 点提醒我发材料」，我会记下这个时间。不过现在还没接通知渠道，到点了它只会在我们下回说话的时候出现，不一定准点提醒你。';
    expect(recognizeCommitments({ text: reply, role: 'assistant', occurredAt: now, timeZone: 'Asia/Shanghai' })).toEqual([]);
    expect(recognizeCommitments({ text: '明天交报告的事我还记着（11月13日18:00）。', role: 'assistant', occurredAt: now, timeZone: 'Asia/Shanghai' })).toEqual([]);
    expect(recognizeCommitments({ text: '我下周三之前把上线报告发你。', role: 'assistant', occurredAt: now, timeZone: 'Asia/Shanghai' })).toHaveLength(1);
    for (const text of ['我明天把结论记下来发你。', '我明天会记得把报告发你。']) {
      expect(recognizeCommitments({ text, role: 'assistant', occurredAt: now, timeZone: 'Asia/Shanghai' })).toHaveLength(1);
    }
  });

  test('a district correction hides the stale place in recall and surfaces the correction', () => {
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('district-place-'), 'm.sqlite'), vectorBackend: 'sqlite-vec' });
    const projectId = 'district-place';
    const base = Date.parse('2028-05-01T01:00:00Z');
    try {
      appendEvent(kernel, projectId, '书店现在在湖里区，店面不大，堆满了旧书。', base);
      appendEvent(kernel, projectId, '我之前说错了，不是湖里区店，是思明区店。', base + 11 * 86_400_000);
      const recall = new KernelAgentMemoryBackend(kernel).recall({ agentId: 'a', sessionId: 'fresh', projectId, query: '我现在在哪个区的店打理书店？', limit: 5 });
      const text = recall.items.map((item) => item.text).join('\n');
      expect(text).toContain('思明区');
      expect(text).not.toContain('书店现在在湖里区');
    } finally {
      kernel.close();
    }
  });
});
