import { describe, expect, test } from 'bun:test';
import { createMemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';

const PROJECT = 'same-name-qualifier-test';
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
    assistantText: '记下这条安排。',
    timestamp: at,
    timeZone: 'UTC',
    projectTimeZone: 'UTC',
    ingestMode: 'immediate_compile',
  });
}

function recall(backend: KernelAgentMemoryBackend, query: string, at: number) {
  return backend.recall({
    agentId: AGENT,
    projectId: PROJECT,
    query,
    limit: 8,
    candidateBudget: 512,
    now: at,
    timeZone: 'UTC',
    localDateNow: '2028-01-12',
  });
}

describe('same-name department qualifiers', () => {
  test('context-prefixed two-character qualifiers recall the target and exclude the same-name competitor', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      const dev = await seed(backend, '研发组林舟负责 Qinglan 项目接口联调风险排查，每周二提交进度。', T0, 'same-name-lin-dev');
      const market = await seed(backend, '市场组林舟负责 Qinglan 项目展会物料风险清单，周五汇报。', T0 + 1_000, 'same-name-lin-market');
      const finance = await seed(backend, '财务组周宁负责 Xingqiao 项目预算复核风险确认。', T0 + 2_000, 'same-name-zhou-finance');
      const legal = await seed(backend, '法务组周宁负责 Xingqiao 项目合同审阅风险确认。', T0 + 3_000, 'same-name-zhou-legal');
      const devId = dev.rawEventIds[0]!;
      const marketId = market.rawEventIds[0]!;
      const financeId = finance.rawEventIds[0]!;
      const legalId = legal.rawEventIds[0]!;

      const lin = recall(backend, 'Qinglan 项目风险里研发组林舟负责什么？', T0 + 10_000);
      expect(lin.items.some((item) => item.sourceAnchor?.eventId === devId)).toBe(true);
      expect(lin.items.some((item) => item.sourceAnchor?.eventId === marketId)).toBe(false);

      const zhou = recall(backend, 'Xingqiao 项目风险里财务组周宁负责什么？', T0 + 20_000);
      expect(zhou.items.some((item) => item.sourceAnchor?.eventId === financeId)).toBe(true);
      expect(zhou.items.some((item) => item.sourceAnchor?.eventId === legalId)).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('specified opposite and conflicting qualifiers exclude non-matching same-name people', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      const dev = await seed(backend, '研发组林舟负责 Qinglan 项目接口联调风险排查，每周二提交进度。', T0, 'same-name-dev');
      const market = await seed(backend, '市场组林舟负责 Qinglan 项目展会物料风险清单，周五汇报。', T0 + 1_000, 'same-name-market');
      const devId = dev.rawEventIds[0]!;
      const marketId = market.rawEventIds[0]!;

      const selectedMarket = recall(backend, 'Qinglan 项目风险里市场组林舟负责什么？', T0 + 10_000);
      expect(selectedMarket.items.some((item) => item.sourceAnchor?.eventId === marketId)).toBe(true);
      expect(selectedMarket.items.some((item) => item.sourceAnchor?.eventId === devId)).toBe(false);

      const conflict = recall(backend, 'Qinglan 项目风险里法务组林舟负责什么？', T0 + 20_000);
      expect(conflict.items.some((item) => item.sourceAnchor?.eventId === marketId || item.sourceAnchor?.eventId === devId)).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('unspecified department preserves both ambiguous same-name candidates', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      const dev = await seed(backend, '研发组林舟负责 Qinglan 项目接口联调风险排查，每周二提交进度。', T0, 'same-name-dev');
      const market = await seed(backend, '市场组林舟负责 Qinglan 项目展会物料风险清单，周五汇报。', T0 + 1_000, 'same-name-market');
      const devId = dev.rawEventIds[0]!;
      const marketId = market.rawEventIds[0]!;

      const unspecified = recall(backend, 'Qinglan 项目里林舟负责什么？', T0 + 10_000);
      expect(unspecified.items.some((item) => item.sourceAnchor?.eventId === devId)).toBe(true);
      expect(unspecified.items.some((item) => item.sourceAnchor?.eventId === marketId)).toBe(true);
    } finally {
      kernel.close();
    }
  });

  test('excluded same-name competitors stay withheld while the qualified target remains', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      const dev = await seed(backend, '研发组林舟负责 Qinglan 项目接口联调风险排查，每周二提交进度。', T0, 'same-name-dev');
      const market = await seed(backend, '市场组林舟负责 Qinglan 项目展会物料风险清单，周五汇报。', T0 + 1_000, 'same-name-market');
      const devId = dev.rawEventIds[0]!;
      const marketId = market.rawEventIds[0]!;
      kernel.eventStore.setEventMetadata(marketId, { memoryExcluded: true });

      const target = recall(backend, 'Qinglan 项目风险里研发组林舟负责什么？', T0 + 10_000);
      expect(target.items.some((item) => item.sourceAnchor?.eventId === devId)).toBe(true);
      expect(target.items.some((item) => item.sourceAnchor?.eventId === marketId)).toBe(false);

      const excluded = recall(backend, 'Qinglan 项目风险里市场组林舟负责什么？', T0 + 20_000);
      expect(excluded.items.some((item) => item.sourceAnchor?.eventId === marketId)).toBe(false);
    } finally {
      kernel.close();
    }
  });

  test('qualifier-name tokens that segment as multi-character words still select exactly the qualified person', async () => {
    const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'UTC' });
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    try {
      const gao = await seed(backend, '研发组高远负责青岚接口巡检风险排查，每周二提交进度。', T0, 'same-name-gao-dev');
      const gaoOther = await seed(backend, '市场组高远负责青岚展位布置风险清单，周五汇报。', T0 + 1_000, 'same-name-gao-market');
      const ouyang = await seed(backend, '研发组欧阳明负责青岚接口核算风险排查，每周二提交进度。', T0 + 2_000, 'same-name-ouyang-dev');
      const ouyangOther = await seed(backend, '市场组欧阳明负责青岚物料归档风险清单，周五汇报。', T0 + 3_000, 'same-name-ouyang-market');

      const gaoRecall = recall(backend, '研发组高远负责什么？', T0 + 10_000);
      expect(gaoRecall.items.some((item) => item.sourceAnchor?.eventId === gao.rawEventIds[0])).toBe(true);
      expect(gaoRecall.items.some((item) => item.sourceAnchor?.eventId === gaoOther.rawEventIds[0])).toBe(false);

      const ouyangRecall = recall(backend, '研发组欧阳明负责什么？', T0 + 20_000);
      expect(ouyangRecall.items.some((item) => item.sourceAnchor?.eventId === ouyang.rawEventIds[0])).toBe(true);
      expect(ouyangRecall.items.some((item) => item.sourceAnchor?.eventId === ouyangOther.rawEventIds[0])).toBe(false);
    } finally {
      kernel.close();
    }
  });
});
