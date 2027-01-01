import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel } from '../src/factory.js';
import { makeTempDir } from './helpers/tmp.js';

type RawMeta = { sourceId?: string; agent?: string; metadata?: Record<string, unknown> };
const SEED = '周六下午去梅田的相机店看新镜头。';
const QUERY = '我那天去梅田看镜头那事，还有别的安排吗？';
const DAY = '2027-03-06';
const BASE = Date.parse('2027-03-06T10:00:00Z');

function fixture() {
  const dir = makeTempDir('cogmem-pulse2-');
  const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.sqlite'), vectorBackend: 'sqlite-vec' });
  const store = kernel.memoryAtlasStore;
  const db = store.db;
  let seq = 0;
  const edge = (project: string, sourceType: string, sourceId: string, relation: string, targetType: string, targetId: string, confidence = 1): void => {
    db.prepare(`INSERT INTO memory_edges(edge_id,project_id,source_type,source_id,relation_type,target_type,target_id,confidence,stability,activation,status,evidence_event_ids_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(`e${++seq}`, project, sourceType, sourceId, relation, targetType, targetId, confidence, 1, 0, 'active', '[]', Date.now(), Date.now());
  };
  const raw = (project: string, text: string, at: number, meta: RawMeta = {}) => kernel.recordRawEvent({
    projectId: project, threadId: 't', sessionId: 's', sourceId: meta.sourceId ?? 'a:1', role: 'user', content: text, occurredAt: at,
    metadata: { sourceAgent: meta.agent ?? 'a', ...(meta.metadata ?? {}) },
  });
  const addEpisode = (project: string, episodeId: string, eventId: string, at: number): void => {
    store.upsertDocument({ id: `episode:${episodeId}`, projectId: project, nodeType: 'episode', sourceId: episodeId, label: episodeId, summary: episodeId, confidence: 1, supportCount: 1, status: 'active', occurredAt: at, evidenceEventIds: [eventId] });
    edge(project, 'episode', episodeId, 'HAS_EVIDENCE', 'raw_event', eventId);
  };
  const facet = (project: string, type: string, id: string, label: string): string => {
    const nodeId = type === 'entity' ? `entity:${project}:${id}` : type === 'topic' ? `topic:${project}:${id}` : type === 'time' ? `time:${project}:${id}` : `${type}:${id}`;
    store.upsertDocument({ id: nodeId, projectId: project, nodeType: type as 'time' | 'entity' | 'topic' | 'location', sourceId: id, label, summary: label, confidence: 1, supportCount: 1, status: 'active' });
    return nodeId;
  };
  const backend = new KernelAgentMemoryBackend(kernel);
  const now = BASE + 10 * 86_400_000;
  return { kernel, store, edge, raw, addEpisode, facet, backend, now };
}

test('Pulse2 brings one-hop time/entity/topic/place neighbors with pulseTrace and OFF is Pulse1-only', () => {
  const f = fixture();
  try {
    const specs = [
      { project: 'ptime', relation: 'OCCURRED_ON', facetType: 'time', facetId: DAY, targetType: 'time', to: `time:ptime:${DAY}`, neighborAt: BASE + 5 * 3_600_000, neighbor: '出门前把备用电池放进相机包侧袋。' },
      { project: 'pentity', relation: 'INVOLVES_ENTITY', facetType: 'entity', facetId: 'facet:leica', targetType: 'entity', to: 'entity:pentity:facet:leica', neighborAt: BASE + 2 * 86_400_000, neighbor: '周末清洁套装到货了。' },
      { project: 'ptopic', relation: 'ABOUT_TOPIC', facetType: 'topic', facetId: 'PROJECT/ptopic/camera', targetType: 'topic', to: 'topic:ptopic:PROJECT/ptopic/camera', neighborAt: BASE + 3 * 86_400_000, neighbor: '清洁套装和备用电池要提前买。' },
      { project: 'pplace', relation: 'LOCATED_AT', facetType: 'location', facetId: 'umeda', targetType: 'location', to: 'location:umeda', neighborAt: BASE + 4 * 86_400_000, neighbor: '北口寄存柜可以放摄影包。' },
    ];
    for (const spec of specs) {
      f.facet(spec.project, spec.facetType, spec.facetId, spec.facetId);
      const seed = f.raw(spec.project, SEED, BASE);
      f.addEpisode(spec.project, `${spec.project}-A`, seed.eventId, BASE);
      f.edge(spec.project, 'episode', `${spec.project}-A`, spec.relation, spec.targetType, spec.facetId, 0.9);
      const neighbor = f.raw(spec.project, spec.neighbor, spec.neighborAt);
      f.addEpisode(spec.project, `${spec.project}-B`, neighbor.eventId, spec.neighborAt);
      f.edge(spec.project, 'episode', `${spec.project}-B`, spec.relation, spec.targetType, spec.facetId, 0.9);
      f.store.markProjectionClean(spec.project);
      const on = f.backend.recall({ projectId: spec.project, agentId: 'a', query: QUERY, limit: 3, now: f.now });
      const off = f.backend.recall({ projectId: spec.project, agentId: 'a', query: QUERY, limit: 3, now: f.now, pulse2: false });
      expect(on.items.map((item) => item.text)).toEqual([SEED, spec.neighbor]);
      expect(on.items[1]?.pulseTrace?.[0]?.pulse).toBe(2);
      expect(on.items[1]?.pulseTrace?.[0]?.edge?.relation).toBe(spec.relation);
      expect(on.items[1]?.pulseTrace?.[0]?.edge?.to).toBe(spec.to);
      expect(off.items.map((item) => item.text)).toEqual([SEED]);
    }
    process.env.COG_PULSE2 = 'off';
    const envOff = f.backend.recall({ projectId: 'ptime', agentId: 'a', query: QUERY, limit: 3, now: f.now });
    delete process.env.COG_PULSE2;
    expect(envOff.items.map((item) => item.text)).toEqual([SEED]);
    const none = f.backend.recall({ projectId: 'ptime', agentId: 'a', query: '量子纠缠水母冰淇淋火箭', limit: 3, now: f.now });
    expect(none.items.length).toBe(0);
  } finally {
    delete process.env.COG_PULSE2;
    f.kernel.close();
  }
});

test('Pulse2 suppresses excluded, secret, other-agent, cross-project and superseded old neighbors', () => {
  const f = fixture();
  try {
    const project = 'pneg';
    f.facet(project, 'time', DAY, DAY);
    const add = (ep: string, text: string, at: number, meta?: RawMeta) => {
      const event = f.raw(project, text, at, meta);
      f.addEpisode(project, `${project}-${ep}`, event.eventId, at);
      f.edge(project, 'episode', `${project}-${ep}`, 'OCCURRED_ON', 'time', DAY);
      return event;
    };
    add('A', SEED, BASE);
    add('B', '备用电池的位置改到相机包侧袋。', BASE + 5 * 3_600_000);
    add('Bold', '备用电池的位置定在玄关柜。', BASE - 3_600_000);
    add('C', '主人让我别记这个：备用钥匙藏在鞋柜。', BASE + 1000, { metadata: { memoryExcluded: true } });
    add('F', '备用电池在阳台柜子。', BASE + 2000, { sourceId: 'b:1', agent: 'b' });
    add('G', '备用电池的保险箱密码是 通义千问测试秘密。', BASE + 3000, { metadata: { secretFindings: { total: 1 } } });
    f.store.upsertDocument({ id: `time:other:${DAY}`, projectId: 'other', nodeType: 'time', sourceId: DAY, label: DAY, summary: DAY, confidence: 1, supportCount: 1, status: 'active' });
    const other = f.raw('other', '另一个项目备用电池在京都。', BASE);
    f.addEpisode('other', 'other-D', other.eventId, BASE);
    f.edge('other', 'episode', 'other-D', 'OCCURRED_ON', 'time', DAY);
    f.store.markProjectionClean(project);
    f.store.markProjectionClean('other');
    const on = f.backend.recall({ projectId: project, agentId: 'a', query: QUERY, limit: 3, now: f.now });
    const text = on.items.map((item) => item.text).join('\n');
    expect(text).toContain('备用电池的位置改到相机包侧袋');
    expect(text).not.toMatch(/玄关柜|鞋柜|阳台柜子|通义千问|京都/);
    expect(on.items.filter((item) => item.pulseTrace?.[0]?.pulse === 2)).toHaveLength(1);
  } finally {
    f.kernel.close();
  }
});

test('a Pulse2 neighbor correction replaces its superseded Pulse1 seed', () => {
  const f = fixture();
  try {
    const project = 'psup';
    f.facet(project, 'time', DAY, DAY);
    const old = f.raw(project, '红狐计划的发布窗口定在周三。', BASE);
    f.addEpisode(project, `${project}-A`, old.eventId, BASE);
    f.edge(project, 'episode', `${project}-A`, 'OCCURRED_ON', 'time', DAY);
    const correction = f.raw(project, '红狐计划的发布窗口改到周四。', BASE + 3_600_000);
    f.addEpisode(project, `${project}-B`, correction.eventId, BASE + 3_600_000);
    f.edge(project, 'episode', `${project}-B`, 'OCCURRED_ON', 'time', DAY);
    f.store.markProjectionClean(project);
    const query = '周三有什么安排？';
    const on = f.backend.recall({ projectId: project, agentId: 'a', query, limit: 3, now: f.now });
    const off = f.backend.recall({ projectId: project, agentId: 'a', query, limit: 3, now: f.now, pulse2: false });
    expect(on.items.map((item) => item.text)).toEqual(['红狐计划的发布窗口改到周四。']);
    expect(on.items[0]?.pulseTrace?.[0]?.pulse).toBe(2);
    expect(off.items.map((item) => item.text)).toEqual(['红狐计划的发布窗口定在周三。']);
  } finally {
    f.kernel.close();
  }
});

test('month OCCURRED_IN does not inject date-adjacent neighbors while OCCURRED_ON same-day and explicit date lookup remain', () => {
  const f = fixture();
  try {
    const project = 'pdate';
    const month = '2027-03';
    const year = '2027';
    f.facet(project, 'time', month, month);
    f.facet(project, 'time', year, year);
    const seed = f.raw(project, SEED, BASE);
    f.addEpisode(project, `${project}-A`, seed.eventId, BASE);
    f.edge(project, 'episode', `${project}-A`, 'OCCURRED_IN', 'time', month, 0.9);
    f.edge(project, 'episode', `${project}-A`, 'OCCURRED_IN', 'time', year, 0.9);
    const neighbor = f.raw(project, '出门前把备用电池放进相机包侧袋。', BASE + 86_400_000);
    f.addEpisode(project, `${project}-B`, neighbor.eventId, BASE + 86_400_000);
    f.edge(project, 'episode', `${project}-B`, 'OCCURRED_IN', 'time', month, 0.9);
    f.edge(project, 'episode', `${project}-B`, 'OCCURRED_IN', 'time', year, 0.9);
    f.store.markProjectionClean(project);
    const on = f.backend.recall({ projectId: project, agentId: 'a', query: QUERY, limit: 3, now: f.now });
    expect(on.items.map((item) => item.text)).toEqual([SEED]);
    expect(on.items.some((item) => item.pulseTrace?.some((entry) => entry.pulse === 2))).toBe(false);
    const db = f.kernel.factStore.getDatabase();
    expect(db.prepare('SELECT COUNT(*) AS count FROM memory_edges WHERE project_id=? AND relation_type=? AND target_id=?').get(project, 'OCCURRED_IN', year)).toEqual({ count: 2 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM memory_edges WHERE project_id=? AND relation_type=? AND target_id=?').get(project, 'OCCURRED_IN', month)).toEqual({ count: 2 });
    const dated = f.backend.recall({ projectId: project, agentId: 'a', query: '2027年3月6日我的原话是什么', limit: 3, now: f.now });
    expect(dated.items.some((item) => item.text === SEED)).toBe(true);
    const dayProject = 'pday';
    f.facet(dayProject, 'time', DAY, DAY);
    const daySeed = f.raw(dayProject, SEED, BASE);
    f.addEpisode(dayProject, `${dayProject}-A`, daySeed.eventId, BASE);
    f.edge(dayProject, 'episode', `${dayProject}-A`, 'OCCURRED_ON', 'time', DAY, 0.9);
    const dayNeighbor = f.raw(dayProject, '出门前把备用电池放进相机包侧袋。', BASE + 5 * 3_600_000);
    f.addEpisode(dayProject, `${dayProject}-B`, dayNeighbor.eventId, BASE + 5 * 3_600_000);
    f.edge(dayProject, 'episode', `${dayProject}-B`, 'OCCURRED_ON', 'time', DAY, 0.9);
    f.store.markProjectionClean(dayProject);
    const dayRecall = f.backend.recall({ projectId: dayProject, agentId: 'a', query: QUERY, limit: 3, now: f.now });
    expect(dayRecall.items.map((item) => item.text)).toEqual([SEED, '出门前把备用电池放进相机包侧袋。']);
    expect(dayRecall.items[1]?.whyMatched).toContain('pulse2_atlas:OCCURRED_ON');
    expect(dayRecall.items[1]?.whyMatched).toContain('association=same_day');
  } finally {
    f.kernel.close();
  }
});
