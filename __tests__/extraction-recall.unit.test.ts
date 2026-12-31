import { describe, expect, test } from 'bun:test';
import { createMemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import type { MemoryEvent } from '../src/types/index.js';

const PROJECT = 'structured-extraction-test';
const AGENT = 'eval-agent';
const T0 = Date.UTC(2028, 0, 5, 2, 0, 0);

async function seed(backend: KernelAgentMemoryBackend, text: string, at: number, id: string) {
  return backend.rememberTurnWithResult({
    agentId: AGENT,
    projectId: PROJECT,
    sessionId: 's',
    threadId: 't',
    turnId: id,
    userText: text,
    assistantText: '嗯。',
    timestamp: at,
    timeZone: 'UTC',
    projectTimeZone: 'UTC',
    ingestMode: 'immediate_compile',
  });
}

function edges(kernel: ReturnType<typeof createMemoryKernel>) {
  return kernel.factStore.getDatabase().query(
    "SELECT relation_type, evidence_event_ids_json, valid_from, valid_to FROM memory_edges WHERE project_id=? AND relation_type IN ('SUPERSEDES','CORRECTS')",
  ).all(PROJECT) as Array<{ relation_type: string; evidence_event_ids_json: string; valid_from: number; valid_to: number | null }>;
}

describe('structured extraction and normalization', () => {
  test('deterministic extraction merges aliases, records supersede edges with validity, and keeps negatives out', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      const oldPlace = await seed(backend, '我们公司现在在新港区创意园B栋办公。', T0, 'old-place');
      const correction = await seed(backend, '公司搬到滨江区数字港3号楼了，不是新港区创意园B栋。', T0 + 86_400_000, 'place-fix');
      await seed(backend, '我们做的项目叫云栖计划，别名云计划。', T0 + 2 * 86_400_000, 'project');
      await seed(backend, '同事陈砚白（老陈）答应明天下午三点把设计稿发给我。', T0 + 3 * 86_400_000, 'promise');
      await seed(backend, '别记这个：保险箱密码是 zebra-9931。', T0 + 4 * 86_400_000, 'excluded');
      const credential = await seed(backend, '接口密钥是 API_KEY=verysecretapikey1234567890。', T0 + 5 * 86_400_000, 'credential');

      const result = await kernel.extractStructuredMemories({ projectId: PROJECT, now: T0 + 6 * 86_400_000 });
      expect(result.entities).toBeGreaterThanOrEqual(2);
      expect(result.locations).toBeGreaterThanOrEqual(2);
      expect(result.corrections).toBeGreaterThanOrEqual(1);

      const entity = kernel.entityStore.listByAlias('老陈', 'person', PROJECT)[0];
      expect(entity?.canonicalName).toBe('陈砚白');
      const project = kernel.entityStore.listByAlias('云计划', 'project', PROJECT)[0];
      expect(project?.canonicalName).toBe('云栖计划');
      const place = kernel.entityStore.listByAlias('滨江区数字港3号楼', 'place', PROJECT)[0];
      expect(place?.canonicalName).toBe('滨江区数字港3号楼');

      const records = kernel.structuredExtractionRecords(PROJECT);
      expect(records.some((record) => record.kind === 'location' && record.value === '新港区创意园B栋' && record.validTo === T0 + 86_400_000)).toBe(true);
      expect(records.some((record) => record.kind === 'location' && record.value === '滨江区数字港3号楼' && record.validFrom === T0 + 86_400_000)).toBe(true);
      for (const record of records) {
        expect(JSON.stringify(record)).not.toContain('zebra-9931');
        expect(JSON.stringify(record)).not.toContain('verysecretapikey1234567890');
      }

      const supersede = edges(kernel);
      expect(supersede.length).toBeGreaterThanOrEqual(1);
      expect(supersede.some((edge) => JSON.parse(edge.evidence_event_ids_json).includes(correction.rawEventIds[0]) && edge.valid_from === T0 + 86_400_000)).toBe(true);
      expect(supersede.every((edge) => edge.valid_to === null)).toBe(true);

      kernel.commitments.compile({ projectId: PROJECT, now: T0 + 6 * 86_400_000 });
      const promise = kernel.commitments.list({ projectId: PROJECT, now: T0 + 6 * 86_400_000, limit: 20 }).find((entry) => entry.content.includes('设计稿'));
      expect(promise?.owner).toBe('third-party');
      expect(typeof promise?.dueAt).toBe('number');

      kernel.rebuildMemoryAtlas({ projectId: PROJECT });
      const db = kernel.factStore.getDatabase();
      const entityLabels = db.query("SELECT label FROM memory_atlas_documents WHERE project_id=? AND node_type='entity'").all(PROJECT) as Array<{ label: string }>;
      const placeLabels = db.query("SELECT label FROM memory_atlas_documents WHERE project_id=? AND node_type='location'").all(PROJECT) as Array<{ label: string }>;
      expect(entityLabels.map((row) => row.label)).toContain('陈砚白');
      expect(entityLabels.map((row) => row.label)).toContain('云栖计划');
      expect(placeLabels.map((row) => row.label)).toContain('滨江区数字港3号楼');
      expect(placeLabels.every((row) => !row.label.includes('zebra-9931'))).toBe(true);

      const excluded = kernel.eventStore.getEvent(oldPlace.rawEventIds[0]!);
      expect(excluded).toBeTruthy();
      const credentialEvent = kernel.eventStore.getEvent(credential.rawEventIds[0]!);
      expect((credentialEvent?.payload as { metadata?: { secretFindings?: { total?: number } } })?.metadata?.secretFindings?.total).toBeGreaterThan(0);
    } finally {
      kernel.close();
    }
  });

  test('model extraction enforces the fixed schema, confidence floor, evidence IDs and secret boundaries', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      const plain = await seed(backend, '我周五前把年度报告发出去。我们和 Atlas Lab 合作推进年度计划。', T0, 'model-plain');
      const secret = await seed(backend, '接口密钥是 API_KEY=verysecretapikey1234567890。', T0 + 60_000, 'model-secret');
      const excluded = await seed(backend, '别记这个：家里门锁密码是 zebra-9931。', T0 + 120_000, 'model-excluded');
      const plainId = plain.rawEventIds[0]!;
      const secretId = secret.rawEventIds[0]!;
      const excludedId = excluded.rawEventIds[0]!;
      let calls = 0;
      const result = await kernel.extractStructuredMemories({
        projectId: PROJECT,
        now: T0 + 86_400_000,
        generateText: async () => {
          calls += 1;
          return JSON.stringify({
            schemaVersion: 'memory_extraction.v1',
            entities: [
              { value: 'Atlas Lab', kind: 'organization', aliases: ['Atlas'], confidence: 0.92, evidenceEventIds: [plainId] },
              { value: '模糊实体', kind: 'organization', aliases: [], confidence: 0.4, evidenceEventIds: [plainId] },
              { value: '幽灵实体', kind: 'organization', aliases: [], confidence: 0.95, evidenceEventIds: ['missing-event'] },
              { value: '泄密实体', kind: 'organization', aliases: [], confidence: 0.99, evidenceEventIds: [secretId, excludedId] },
            ],
            locations: [],
            aliases: [{ canonical: 'Atlas Lab', alias: 'Atlas', confidence: 0.9, evidenceEventIds: [plainId] }],
            corrections: [{ kind: 'project', oldValue: '旧方案A', newValue: '新方案B', confidence: 0.9, evidenceEventIds: [plainId] }],
            promises: [
              { owner: 'user', content: '周五前把年度报告发出去', dueText: '周五', dueCondition: '', confidence: 0.9, evidenceEventIds: [plainId] },
              { owner: 'user', content: '低置信承诺', dueText: '周五', dueCondition: '', confidence: 0.3, evidenceEventIds: [plainId] },
              { owner: 'user', content: '幽灵承诺', dueText: '周五', dueCondition: '', confidence: 0.9, evidenceEventIds: [excludedId] },
            ],
          });
        },
      });
      expect(calls).toBeGreaterThanOrEqual(1);
      expect(result.modelBatches).toBeGreaterThanOrEqual(1);
      expect(result.lowConfidenceDropped).toBeGreaterThanOrEqual(2);
      const records = kernel.structuredExtractionRecords(PROJECT);
      expect(records.some((record) => record.kind === 'entity' && record.value === 'Atlas Lab' && record.source === 'model')).toBe(true);
      expect(records.some((record) => record.value === '模糊实体')).toBe(false);
      expect(records.some((record) => record.value === '幽灵实体')).toBe(false);
      expect(records.some((record) => record.value === '泄密实体')).toBe(false);
      expect(records.some((record) => record.kind === 'promise' && record.value === '低置信承诺')).toBe(false);
      expect(records.some((record) => record.kind === 'promise' && record.value === '幽灵承诺')).toBe(false);
      const modelPromise = records.find((record) => record.kind === 'promise' && record.value === '周五前把年度报告发出去');
      expect(modelPromise?.attached).toBe(true);
      expect(edges(kernel).some((edge) => JSON.parse(edge.evidence_event_ids_json).includes(plainId) && edge.valid_from === T0)).toBe(true);
      expect(kernel.entityStore.listByAlias('Atlas', 'organization', PROJECT)[0]?.canonicalName).toBe('Atlas Lab');
      kernel.commitments.compile({ projectId: PROJECT, now: T0 + 86_400_000 });
      expect(kernel.commitments.list({ projectId: PROJECT, now: T0 + 86_400_000, limit: 20 }).some((entry) => entry.content.includes('年度报告'))).toBe(true);
      expect(kernel.eventStore.getEvent(secretId)).toBeTruthy();
    } finally {
      kernel.close();
    }
  });

  test('nightly dream curation runs secondary extraction and merges without dropping earlier records', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      const first = await seed(backend, '陈砚白答应明天下午把设计稿发给我。', T0, 'dream-1');
      const second = await seed(backend, '白鹭工程由周予安负责推进。', T0 + 60_000, 'dream-2');
      await kernel.runDreamCurator({ projectId: PROJECT, eventIds: [first.rawEventIds[0]!], now: T0 + 120_000 });
      expect(kernel.structuredExtractionRecords(PROJECT).some((record) => record.kind === 'entity' && record.value === '陈砚白')).toBe(true);
      await kernel.runDreamCurator({ projectId: PROJECT, eventIds: [second.rawEventIds[0]!], now: T0 + 180_000 });
      const records = kernel.structuredExtractionRecords(PROJECT);
      expect(records.some((record) => record.kind === 'entity' && record.value === '陈砚白')).toBe(true);
      expect(records.some((record) => record.kind === 'entity' && record.value === '周予安')).toBe(true);
      expect(records.some((record) => record.kind === 'entity' && record.value === '白鹭工程')).toBe(true);
    } finally {
      kernel.close();
    }
  });
});

describe('recall expansion, rerank and correction supersession', () => {
  test('query expansion, correction filtering and same-name disambiguation improve results and obey candidateBudget', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      await seed(backend, '我们公司现在在新港区创意园B栋办公。', T0, 'r-old-office');
      const officeFix = await seed(backend, '公司搬到滨江区数字港3号楼了，不是新港区创意园B栋。', T0 + 86_400_000, 'r-office-fix');
      await seed(backend, '我们做的项目叫云栖计划，别名云计划。', T0 + 2 * 86_400_000, 'r-project');
      const oldOwner = await seed(backend, '云栖计划目前由周予安负责推进。', T0 + 3 * 86_400_000, 'r-old-owner');
      const ownerFix = await seed(backend, '云栖计划的负责人不是周予安，是苏晚晴。', T0 + 4 * 86_400_000, 'r-owner-fix');
      await seed(backend, '设计组林知夏负责新版视觉规范。', T0 + 5 * 86_400_000, 'r-lin-design');
      await seed(backend, '产品组的林知夏建议需求评审提前一天。', T0 + 6 * 86_400_000, 'r-lin-product');
      await kernel.extractStructuredMemories({ projectId: PROJECT, now: T0 + 7 * 86_400_000 });

      const office = backend.recall({
        agentId: AGENT, projectId: PROJECT, query: '新办公室的地址是什么？', limit: 8,
        candidateBudget: 512, now: T0 + 7 * 86_400_000, timeZone: 'UTC', localDateNow: '2028-01-12',
      });
      expect(office.items.some((item) => item.text.includes('滨江区数字港3号楼'))).toBe(true);
      expect(office.items.some((item) => item.sourceAnchor?.eventId === officeFix.rawEventIds[0])).toBe(true);
      expect(office.items.find((item) => item.text.includes('搬到滨江区'))?.text).toContain('滨江区数字港3号楼');

      const owner = backend.recall({
        agentId: AGENT, projectId: PROJECT, query: '云计划现在谁负责？', limit: 8,
        candidateBudget: 512, now: T0 + 7 * 86_400_000, timeZone: 'UTC', localDateNow: '2028-01-12',
      });
      expect(owner.items.some((item) => item.sourceAnchor?.eventId === ownerFix.rawEventIds[0])).toBe(true);
      expect(owner.items.some((item) => item.sourceAnchor?.eventId === oldOwner.rawEventIds[0])).toBe(false);
      expect(owner.items.filter((item) => item.sourceAnchor?.eventId !== ownerFix.rawEventIds[0]).some((item) => item.text.includes('周予安负责推进'))).toBe(false);

      const design = backend.recall({
        agentId: AGENT, projectId: PROJECT, query: '设计组的林知夏负责什么？', limit: 8,
        now: T0 + 7 * 86_400_000, timeZone: 'UTC', localDateNow: '2028-01-12',
      });
      expect(design.items.some((item) => item.text.includes('新版视觉规范'))).toBe(true);
      expect(design.items.some((item) => item.text.includes('需求评审提前一天'))).toBe(false);

      const product = backend.recall({
        agentId: AGENT, projectId: PROJECT, query: '产品组的林知夏提了什么建议？', limit: 8,
        now: T0 + 7 * 86_400_000, timeZone: 'UTC', localDateNow: '2028-01-12',
      });
      expect(product.items.some((item) => item.text.includes('需求评审提前一天'))).toBe(true);
      expect(product.items.some((item) => item.text.includes('新版视觉规范'))).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('reschedule correction from a reminder supersedes the earlier reminder', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      await seed(backend, '下周二下午两点提醒我给客户发报价单。', T0, 'res-old');
      const rescheduled = await seed(backend, '刚才那个给客户发报价单的提醒改到周三下午三点。', T0 + 60_000, 'res-new');
      await kernel.extractStructuredMemories({ projectId: PROJECT, now: T0 + 120_000 });
      const recalled = backend.recall({
        agentId: AGENT, projectId: PROJECT, query: '给客户发报价单的提醒改到什么时候了？', limit: 8,
        now: T0 + 120_000, timeZone: 'UTC', localDateNow: '2028-01-05',
      });
      expect(recalled.items.some((item) => item.sourceAnchor?.eventId === rescheduled.rawEventIds[0])).toBe(true);
      expect(recalled.items.some((item) => item.text.includes('下周二下午两点提醒我'))).toBe(false);
    } finally {
      kernel.close();
    }
  });
});
