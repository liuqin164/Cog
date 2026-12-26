import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryKernel, KernelAgentMemoryBackend, sessionTokens } from '../../src/public.ts';

const strict = process.argv.includes('--strict');
const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.now();
const PROJECT = 'sediment-accumulation-probe';

function norm(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').replace(/(?:目前|现在|已经|正在|的)/gu, '');
}

function duplicates(values: string[]): number {
  const seen = new Set<string>();
  let dup = 0;
  for (const value of values) {
    const key = norm(value);
    if (seen.has(key)) dup += 1;
    else seen.add(key);
  }
  return dup;
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'sediment-accumulation-'));
  const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
  const backend = new KernelAgentMemoryBackend(kernel);
  const store = kernel.sedimentStore;
  const add = async (text: string, at: number, compile = true) => {
    const event = kernel.recordRawEvent({ projectId: PROJECT, workspaceId: 'w', threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: at, sourceId: 'probe' });
    if (compile) await kernel.sedimentCompiler.run({ projectId: PROJECT, eventIds: [event.eventId], now: at });
    return event;
  };

  const staleAt = BASE - 40 * DAY;
  const staleEvent = await add('旧项目由陈默负责', staleAt, false);
  await kernel.sedimentCompiler.run({ projectId: PROJECT, eventIds: [staleEvent.eventId], now: staleAt });

  const dupTexts = [
    '云栖计划由苏晚晴负责',
    '云栖计划目前由苏晚晴负责',
    '云栖计划由苏晚晴负责推进',
    '云栖计划现在由苏晚晴负责',
  ];
  for (const [index, text] of dupTexts.entries()) await add(text, BASE + index * 1000);
  await add('云栖计划预算三十万', BASE + 10_000);
  await add('云栖计划周五演示收银流程', BASE + 11_000);
  await add('青禾计划由林知远负责', BASE + 12_000);
  await add('青禾计划预算五十万', BASE + 13_000);
  await add('青禾计划周五演示库存清单', BASE + 14_000);
  const oldFactEvent = await add('星河计划由周予安负责', BASE + 20_000);
  const fixEvent = await add('不对，星河计划的负责人不是周予安，是苏晚晴', BASE + 21_000);

  const repeatEvent = kernel.recordRawEvent({ projectId: PROJECT, workspaceId: 'w', threadId: 't', sessionId: 's', role: 'user', content: '重复编译事件由苏晚晴确认', occurredAt: BASE + 22_000, sourceId: 'probe' });
  await kernel.sedimentCompiler.run({ projectId: PROJECT, eventIds: [repeatEvent.eventId], now: BASE + 22_000 });
  const poolBeforeRecompile = store.listAll({ projectId: PROJECT, limit: 10000 }).length;
  await kernel.sedimentCompiler.run({ projectId: PROJECT, eventIds: [repeatEvent.eventId], now: BASE + 22_001 });
  const recompileGrowth = store.listAll({ projectId: PROJECT, limit: 10000 }).length - poolBeforeRecompile;

  const now = BASE + 30_000;
  store.decay(now);

  const all = store.listAll({ projectId: PROJECT, limit: 10000 });
  const byStatus: Record<string, number> = {};
  const byLayer: Record<string, number> = {};
  for (const record of all) {
    byStatus[record.status] = (byStatus[record.status] ?? 0) + 1;
    byLayer[`${record.layer}:${record.status}`] = (byLayer[`${record.layer}:${record.status}`] ?? 0) + 1;
  }
  const activeTopics = all.filter((record) => record.status === 'active' && record.layer === 'topic');
  const activeTopicKeys = activeTopics.map((record) => norm(record.text));
  const duplicateTopicRows = activeTopics.length - new Set(activeTopicKeys).size;

  const queries = [
    { id: 'yunqi-owner', query: '云栖计划谁负责', expect: ['苏晚晴'], forbid: ['周予安', '青禾', '星河', '旧项目', '陈默', '预算三十万', '演示'] },
    { id: 'yunqi-budget', query: '云栖计划预算多少', expect: ['三十万'], forbid: ['周予安', '青禾', '星河', '旧项目', '陈默', '收银流程'] },
    { id: 'yunqi-demo', query: '云栖计划什么时候演示', expect: ['周五'], forbid: ['周予安', '青禾', '星河', '旧项目', '陈默', '预算三十万'] },
    { id: 'qinghe-owner', query: '青禾计划谁负责', expect: ['林知远'], forbid: ['苏晚晴', '周予安', '旧项目', '陈默', '五十万', '库存清单'] },
    { id: 'qinghe-budget', query: '青禾计划预算多少', expect: ['五十万'], forbid: ['三十万', '林知远', '周予安', '旧项目', '陈默', '库存清单'] },
    { id: 'qinghe-demo', query: '青禾计划周五演示什么', expect: ['库存清单'], forbid: ['收银', '林知远', '五十万', '周予安', '旧项目', '陈默'] },
    { id: 'xinghe-correction', query: '星河计划谁负责', expect: ['苏晚晴'], forbid: ['由周予安负责', '周予安负责', '青禾', '旧项目', '陈默', '预算'] },
    { id: 'stale-archive', query: '旧项目谁负责', expect: [], forbid: ['旧项目', '陈默'] },
  ];
  let queryPass = 0;
  let duplicateInjected = 0;
  let tokenTotal = 0;
  let tokenMax = 0;
  let msTotal = 0;
  let msMax = 0;
  const queryResults: unknown[] = [];
  let correctionInjectedOld = false;
  backend.sediments({ projectId: PROJECT, query: '云栖计划谁负责', limit: 3 });
  for (const spec of queries) {
    const started = performance.now();
    const items = backend.sediments({ projectId: PROJECT, query: spec.query, limit: 3 });
    const ms = performance.now() - started;
    msTotal += ms;
    msMax = Math.max(msMax, ms);
    const texts = items.map((item) => item.text.replace(/^\[[^\]]+\]\s*/u, ''));
    const tokens = texts.reduce((sum, text) => sum + sessionTokens(text), 0);
    tokenTotal += tokens;
    tokenMax = Math.max(tokenMax, tokens);
    const joined = texts.join('\n');
    const expectOk = spec.expect.every((value) => joined.includes(value));
    const forbidHit = spec.forbid.filter((value) => joined.includes(value));
    const pass = expectOk && forbidHit.length === 0 && items.length <= 3;
    if (pass) queryPass += 1;
    const dup = duplicates(texts);
    duplicateInjected += dup;
    if (spec.id === 'xinghe-correction') {
      const old = all.find((record) => record.status !== 'active' && record.text.includes('星河计划由周予安负责'));
      correctionInjectedOld = Boolean(old && items.some((item) => item.id === old.sedimentId));
    }
    queryResults.push({ id: spec.id, query: spec.query, items: items.length, tokens, ms: Number(ms.toFixed(3)), dup, expectOk, forbidHit, pass, texts });
  }

  const oldRecord = all.find((record) => record.status === 'superseded' && record.text.includes('星河计划由周予安负责'));
  const chain = oldRecord ? store.supersedeChain(oldRecord.sedimentId) : [];
  const terminal = chain.at(-1);
  const correction = {
    oldStatus: oldRecord?.status ?? null,
    oldConfidence: oldRecord?.confidence ?? null,
    supersededByActive: Boolean(oldRecord?.supersededBySedimentId && chain.length >= 2 && terminal?.status === 'active'),
    oldAnchorsKept: Boolean(oldRecord?.anchors.some((anchor) => anchor.eventId === oldFactEvent.eventId)),
    terminalAnchors: terminal?.anchors.map((anchor) => anchor.eventId) ?? [],
    chainLength: chain.length,
    oldRecordInjected: correctionInjectedOld,
  };

  const staleRecord = all.find((record) => record.text.includes('旧项目由陈默负责') && record.status === 'archived');
  const staleEventStored = kernel.eventStore.getEvent(staleEvent.eventId);
  const stalePayload = staleEventStored?.payload && typeof staleEventStored.payload === 'object' && 'text' in staleEventStored.payload && typeof staleEventStored.payload.text === 'string' ? staleEventStored.payload.text : undefined;
  let restore: { method: boolean; active: boolean; staysActive: boolean; recalledAfterRestore: boolean } = { method: false, active: false, staysActive: false, recalledAfterRestore: false };
  if (staleRecord && typeof store.restore === 'function') {
    const restored = store.restore(staleRecord.sedimentId, now);
    const afterRestore = store.getById(staleRecord.sedimentId);
    const decayed = store.decay(now + 1);
    const staysActive = decayed.archived === 0 && store.getById(staleRecord.sedimentId)?.status === 'active';
    const items = backend.sediments({ projectId: PROJECT, query: '旧项目谁负责', limit: 3 });
    const recalledAfterRestore = items.some((item) => item.id === staleRecord.sedimentId);
    restore = {
      method: true,
      active: restored?.status === 'active' && afterRestore?.status === 'active',
      staysActive,
      recalledAfterRestore,
    };
  }
  const archive = {
    archivedRecord: Boolean(staleRecord),
    archivedStatus: staleRecord?.status ?? null,
    archivedTier: staleRecord?.tier ?? null,
    ledgerIntact: stalePayload === '旧项目由陈默负责',
    ledgerEventExists: Boolean(staleEventStored),
    injectedWhileArchived: queryResults.some((result) => {
      const item = result as { id: string; forbidHit: string[] };
      return item.id === 'stale-archive' && item.forbidHit.length > 0;
    }),
    restore,
  };

  const activeTopicTexts = activeTopics.map((record) => record.text);
  const negatives = {
    differentEntitiesSeparate: activeTopicTexts.some((text) => text.includes('云栖') && text.includes('苏晚晴') && !text.includes('青禾')) && activeTopicTexts.some((text) => text.includes('青禾') && text.includes('林知远') && !text.includes('云栖')),
    sameNameDifferentTopicsKept: activeTopicTexts.some((text) => text.includes('青禾计划预算五十万')) && activeTopicTexts.some((text) => text.includes('青禾计划周五演示库存清单')),
  };

  const scaleDir = mkdtempSync(join(tmpdir(), 'sediment-accumulation-scale-'));
  const scaleKernel = createMemoryKernel({ dbPath: join(scaleDir, 'brain.db') });
  const scaleBackend = new KernelAgentMemoryBackend(scaleKernel);
  const scaleStore = scaleKernel.sedimentStore;
  try {
    for (let index = 0; index < 120; index += 1) {
      scaleStore.insert({ layer: 'topic', kind: 'conclusion', scopeKey: `unrelated-${index}`, projectId: 'scale', text: `无关主题记录${index}`, confidence: 0.8, anchors: [{ eventId: `evt-scale-${index}`, at: index }], createdAt: index, updatedAt: index });
    }
    const target = scaleStore.insert({ layer: 'topic', kind: 'conclusion', scopeKey: 'target', projectId: 'scale', text: '隐藏目标由苏晚晴负责', confidence: 0.8, anchors: [{ eventId: 'evt-scale-target', at: 999 }], createdAt: 200, updatedAt: 200 });
    const scaleStarted = performance.now();
    const scaleItems = scaleBackend.sediments({ projectId: 'scale', query: '隐藏目标谁负责', limit: 3 });
    const scaleMs = performance.now() - scaleStarted;
    const scale = {
      activePool: scaleStore.listAll({ projectId: 'scale', status: 'active', limit: 1000 }).length,
      targetFound: scaleItems.some((item) => item.id === target.sedimentId),
      latencyMs: Number(scaleMs.toFixed(3)),
    };
    const checks = {
      recompileNoGrowth: recompileGrowth === 0,
      duplicateTopicRowsCollapsed: duplicateTopicRows === 0,
      duplicateInjectedZero: duplicateInjected === 0,
      allQueriesPass: queryPass === queries.length,
      correctionDowngraded: correction.oldStatus === 'superseded' && (correction.oldConfidence ?? 1) <= 0.3 && correction.supersededByActive && correction.oldAnchorsKept && correction.chainLength >= 2 && !correction.oldRecordInjected,
      archivedNotInjected: archive.archivedRecord && archive.archivedTier === 'archive' && archive.ledgerIntact && archive.ledgerEventExists && !archive.injectedWhileArchived,
      archiveRestorable: archive.restore.method && archive.restore.active && archive.restore.staysActive && archive.restore.recalledAfterRestore,
      negativesKeptSeparate: negatives.differentEntitiesSeparate && negatives.sameNameDifferentTopicsKept,
      scaleRecallFindsTarget: scale.targetFound,
    };
    const report = {
      pool: { total: all.length, byStatus, byLayer, activeTopics: activeTopics.length, duplicateTopicRows },
      recompileGrowth,
      queries: { passed: queryPass, total: queries.length, duplicateInjected, tokenTotal, tokenMax, avgTokens: Number((tokenTotal / queries.length).toFixed(2)), avgMs: Number((msTotal / queries.length).toFixed(3)), maxMs: Number(msMax.toFixed(3)), results: queryResults },
      correction,
      archive,
      negatives,
      scale,
      checks,
      ok: Object.values(checks).every(Boolean),
    };
    console.log(JSON.stringify(report, null, 2));
    if (strict && !report.ok) process.exitCode = 1;
  } finally {
    scaleKernel.close();
    rmSync(scaleDir, { recursive: true, force: true });
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

await main();
