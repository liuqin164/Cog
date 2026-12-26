import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMemoryKernel, KernelAgentMemoryBackend } from '../../src/public.ts';
import { isCorrection } from '../../src/sediment/SedimentCompiler.ts';
import { buildTurns, EVAL_START, EVAL_DAYS, DAY_MS, AGENT_ID } from '../extraction-recall/corpus.ts';

const strict = process.argv.includes('--strict');
const outIndex = process.argv.indexOf('--out');
const outFile = outIndex >= 0 ? process.argv[outIndex + 1] : undefined;
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 0, 1);
const MIXED_TEXT = '旧项目由陈默负责';

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'cog-627-repro-'));
  const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
  const store = kernel.sedimentStore;
  const append = (projectId: string, role: 'user' | 'assistant', text: string, at: number) => kernel.recordRawEvent({
    projectId,
    workspaceId: 'w',
    threadId: 't',
    sessionId: 's',
    role,
    content: text,
    occurredAt: at,
    sourceId: 'probe-627-repro',
  });
  try {
    const mixedProject = 'repro-mixed-anchor-627';
    const oldEvent = append(mixedProject, 'user', MIXED_TEXT, T0);
    await kernel.sedimentCompiler.run({ projectId: mixedProject, eventIds: [oldEvent.eventId], now: T0, mode: 'rules' });
    store.decay(T0 + 40 * DAY);
    const freshEvent = append(mixedProject, 'user', MIXED_TEXT, T0 + 41 * DAY);
    await kernel.sedimentCompiler.run({ projectId: mixedProject, eventIds: [freshEvent.eventId], now: T0 + 41 * DAY, mode: 'rules' });
    const beforeFull = store.listAll({ projectId: mixedProject, limit: 100 });
    const freshNode = beforeFull.find((record) => record.layer === 'node' && record.status === 'active');
    const freshTopic = beforeFull.find((record) => record.layer === 'topic' && record.status === 'active');
    const archivedBefore = beforeFull.filter((record) => record.status === 'archived');
    await kernel.sedimentCompiler.run({ projectId: mixedProject, now: T0 + 41 * DAY + 1000, mode: 'rules' });
    const afterFull = store.listAll({ projectId: mixedProject, limit: 100 });
    const mixedNode = afterFull.find((record) => record.layer === 'node' && record.status === 'active');
    const mixedTopic = afterFull.find((record) => record.layer === 'topic' && record.status === 'active');
    const anchorsOf = (record: typeof mixedNode) => record?.anchors.map((anchor) => anchor.eventId) ?? [];
    const archivedKept = archivedBefore.every((archived) => {
      const current = afterFull.find((record) => record.sedimentId === archived.sedimentId);
      return current?.status === 'archived' && current.text === MIXED_TEXT && current.anchors.some((anchor) => anchor.eventId === oldEvent.eventId);
    });
    const oldPayload = kernel.eventStore.getEvent(oldEvent.eventId)?.payload as { text?: unknown } | undefined;
    const freshPayload = kernel.eventStore.getEvent(freshEvent.eventId)?.payload as { text?: unknown } | undefined;

    const pureProject = 'repro-pure-old-627';
    const pureEvent = append(pureProject, 'user', '纯旧项目由周予安负责', T0);
    await kernel.sedimentCompiler.run({ projectId: pureProject, eventIds: [pureEvent.eventId], now: T0, mode: 'rules' });
    store.decay(T0 + 40 * DAY);
    await kernel.sedimentCompiler.run({ projectId: pureProject, now: T0 + 41 * DAY, mode: 'rules' });
    const pureActiveNodes = store.listAll({ projectId: pureProject, layer: 'node', status: 'active' });
    const pureArchivedNodes = store.listAll({ projectId: pureProject, layer: 'node', status: 'archived' });

    const segmentProject = 'repro-segment-support-627';
    const oldSegment = append(segmentProject, 'user', MIXED_TEXT, T0);
    await kernel.sedimentCompiler.run({ projectId: segmentProject, eventIds: [oldSegment.eventId], now: T0, mode: 'rules' });
    store.decay(T0 + 40 * DAY);
    const freshSegment = append(segmentProject, 'user', MIXED_TEXT, T0 + 41 * DAY);
    const otherSegment = append(segmentProject, 'user', '新项目由苏晚晴负责', T0 + 41 * DAY + 1);
    await kernel.sedimentCompiler.run({ projectId: segmentProject, now: T0 + 41 * DAY + 1000, mode: 'rules' });
    const segmentNode = store.listAll({ projectId: segmentProject, layer: 'node', status: 'active' })
      .find((record) => record.text.includes(MIXED_TEXT) && record.text.includes('新项目由苏晚晴负责'));

    const correctionText = '不对，云栖计划的负责人不是周予安，是苏晚晴';
    const userCorrection = append('repro-corr-user-627', 'user', correctionText, T0);
    await kernel.sedimentCompiler.run({ projectId: 'repro-corr-user-627', eventIds: [userCorrection.eventId], now: T0 + 1, mode: 'rules' });
    const userOnlyTopics = store.listAll({ projectId: 'repro-corr-user-627', layer: 'topic', status: 'active', limit: 100 });

    const assistantCorrection = append('repro-corr-assistant-627', 'user', correctionText, T0);
    const assistantReply = append('repro-corr-assistant-627', 'assistant', '好的，已记录更正。', T0 + 1);
    await kernel.sedimentCompiler.run({ projectId: 'repro-corr-assistant-627', eventIds: [assistantCorrection.eventId, assistantReply.eventId], now: T0 + 2, mode: 'rules' });
    const assistantTopics = store.listAll({ projectId: 'repro-corr-assistant-627', layer: 'topic', status: 'active', limit: 100 });

    append('repro-corr-full-627', 'user', correctionText, T0);
    append('repro-corr-full-627', 'assistant', '好的，已记录更正。', T0 + 1);
    await kernel.sedimentCompiler.run({ projectId: 'repro-corr-full-627', now: T0 + 2, mode: 'rules' });
    const fullAssistantTopics = store.listAll({ projectId: 'repro-corr-full-627', layer: 'topic', status: 'active', limit: 100 });
    const fullAssistantNodes = store.listAll({ projectId: 'repro-corr-full-627', layer: 'node', status: 'active', limit: 100 });

    const designEvent = append('repro-corr-mixed-627', 'user', '设计组林知夏负责新版视觉规范', T0);
    const mixedCorrection = append('repro-corr-mixed-627', 'user', correctionText, T0 + 1);
    const mixedReply = append('repro-corr-mixed-627', 'assistant', '好的，已记录更正。', T0 + 2);
    await kernel.sedimentCompiler.run({ projectId: 'repro-corr-mixed-627', eventIds: [designEvent.eventId, mixedCorrection.eventId, mixedReply.eventId], now: T0 + 3, mode: 'rules' });
    const mixedCorrectionTopics = store.listAll({ projectId: 'repro-corr-mixed-627', layer: 'topic', status: 'active', limit: 100 });
    const mixedCorrectionNode = store.listAll({ projectId: 'repro-corr-mixed-627', layer: 'node', status: 'active', limit: 100 })[0];

    const ninetyProject = 'repro-ninety-627';
    const ninetyBackend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT_ID });
    const turns = buildTurns();
    const byDay = new Map<number, typeof turns>();
    for (const turn of turns) {
      const list = byDay.get(turn.day) ?? [];
      list.push(turn);
      byDay.set(turn.day, list);
    }
    let ingestSeq = 0;
    for (let day = 0; day < EVAL_DAYS; day += 1) {
      for (const turn of byDay.get(day) ?? []) {
        const at = EVAL_START + day * DAY_MS + ingestSeq * 3 * 60_000;
        ingestSeq += 1;
        await ninetyBackend.rememberTurnWithResult({
          agentId: AGENT_ID,
          projectId: ninetyProject,
          sessionId: `day-${day}`,
          threadId: `day-${day}`,
          userText: turn.text,
          assistantText: turn.assistantText ?? '嗯。',
          timestamp: at,
          timeZone: 'UTC',
          projectTimeZone: 'UTC',
          ingestMode: 'selective_compile',
        });
      }
    }
    const ninetyNow = EVAL_START + (EVAL_DAYS - 1) * DAY_MS + 23 * 60 * 60_000;
    const ninetyCompile = await kernel.sedimentCompiler.run({ projectId: ninetyProject, now: ninetyNow, mode: 'rules' });
    const ninetyRecords = store.listAll({ projectId: ninetyProject, limit: 1000 });
    const ninetyTopics = ninetyRecords.filter((record) => record.layer === 'topic' && record.status === 'active');
    const ninetyRaw = kernel.eventStore.listRawEventsAfterGlobalSeq({ projectId: ninetyProject, afterGlobalSeq: -1, limit: 5000 });
    const correctionRuns = new Set(ninetyRaw.flatMap((event) => {
      const payload = event.payload;
      const text = payload && typeof payload === 'object' && 'text' in payload && typeof payload.text === 'string' ? payload.text : '';
      if (event.role !== 'user' || !isCorrection(text)) return [];
      return text.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
    }));

    const checks = {
      mixedNodeActiveWithoutDuplicate: Boolean(mixedNode) && mixedNode!.text.split(MIXED_TEXT).length - 1 === 1,
      mixedTopicActiveWithoutDuplicate: Boolean(mixedTopic) && mixedTopic!.text.split(MIXED_TEXT).length - 1 === 1,
      freshNodeKeptNotSuperseded: Boolean(freshNode) && mixedNode?.sedimentId === freshNode!.sedimentId && mixedNode?.status === 'active',
      freshTopicKeptNotSuperseded: Boolean(freshTopic) && mixedTopic?.sedimentId === freshTopic!.sedimentId && mixedTopic?.status === 'active',
      mixedAnchorsBothKept: anchorsOf(mixedNode).includes(oldEvent.eventId) && anchorsOf(mixedNode).includes(freshEvent.eventId) && anchorsOf(mixedTopic).includes(oldEvent.eventId) && anchorsOf(mixedTopic).includes(freshEvent.eventId),
      oldArchivedSourcePreserved: archivedKept,
      originalLedgerPreserved: oldPayload?.text === MIXED_TEXT && freshPayload?.text === MIXED_TEXT,
      pureOldParentArchived: pureActiveNodes.length === 0 && pureArchivedNodes.some((record) => record.text === '纯旧项目由周予安负责' && record.anchors.some((anchor) => anchor.eventId === pureEvent.eventId)),
      freshSegmentSupportPreserved: Boolean(segmentNode) && segmentNode!.text.split(MIXED_TEXT).length - 1 === 1 && segmentNode!.anchors.some((anchor) => anchor.eventId === freshSegment.eventId) && segmentNode!.anchors.some((anchor) => anchor.eventId === otherSegment.eventId),
      correctionUserOnlyNoTopics: userOnlyTopics.length === 0,
      correctionAssistantNoTopics: assistantTopics.length === 0,
      correctionFullAssistantNoTopics: fullAssistantTopics.length === 0 && fullAssistantNodes.length > 0,
      correctionMixedKeepsHistoryTopic: mixedCorrectionTopics.some((record) => record.text.includes('视觉规范') && record.anchors.some((anchor) => anchor.eventId === designEvent.eventId)),
      correctionMixedSkipsCorrectionTopics: mixedCorrectionTopics.every((record) => !/不对|不是周予安|是苏晚晴/u.test(record.scopeKey)),
      correctionMixedNodeKeepsBoth: Boolean(mixedCorrectionNode) && mixedCorrectionNode!.text.includes('视觉规范') && mixedCorrectionNode!.text.includes('苏晚晴'),
      ninetyCompileRowsRestored: ninetyCompile.created === 27 && ninetyRecords.length === 27,
      ninetyHistoricalTopicsFull: ninetyTopics.length === 24,
      ninetyCorrectionOnlyTopicsSkipped: ninetyTopics.every((record) => !correctionRuns.has(record.scopeKey)),
      ninetyProjectTopicCovered: ninetyTopics.some((record) => record.scopeKey.includes('云栖计划') || record.scopeKey.includes('云计划')),
      ninetyTimelineCorrectionCovered: ninetyRecords.some((record) => record.status === 'active' && record.text.includes('报价单') && record.text.includes('周三') && record.text.includes('三点')),
    };
    const report = {
      at: new Date().toISOString(),
      gitHead: Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe' }).stdout.toString().trim(),
      mixed: {
        oldEvent: oldEvent.eventId,
        freshEvent: freshEvent.eventId,
        freshNodeId: freshNode?.sedimentId ?? null,
        freshTopicId: freshTopic?.sedimentId ?? null,
        activeNode: mixedNode ? { id: mixedNode.sedimentId, text: mixedNode.text, anchors: anchorsOf(mixedNode) } : null,
        activeTopic: mixedTopic ? { id: mixedTopic.sedimentId, text: mixedTopic.text, anchors: anchorsOf(mixedTopic) } : null,
        archived: afterFull.filter((record) => record.status === 'archived').map((record) => ({ id: record.sedimentId, layer: record.layer, text: record.text, anchors: anchorsOf(record) })),
        ledger: { old: typeof oldPayload?.text === 'string' ? oldPayload.text : null, fresh: typeof freshPayload?.text === 'string' ? freshPayload.text : null },
        pureOld: { activeNodes: pureActiveNodes.length, archivedNodes: pureArchivedNodes.map((record) => ({ id: record.sedimentId, text: record.text, anchors: anchorsOf(record) })) },
        segmentNode: segmentNode ? { id: segmentNode.sedimentId, text: segmentNode.text, anchors: anchorsOf(segmentNode) } : null,
      },
      correction: {
        userOnlyTopics: userOnlyTopics.map((record) => ({ scopeKey: record.scopeKey, text: record.text })),
        assistantTopics: assistantTopics.map((record) => ({ scopeKey: record.scopeKey, text: record.text })),
        fullAssistantTopics: fullAssistantTopics.map((record) => ({ scopeKey: record.scopeKey, text: record.text })),
        fullAssistantNodes: fullAssistantNodes.map((record) => ({ id: record.sedimentId, text: record.text })),
        mixedTopics: mixedCorrectionTopics.map((record) => ({ scopeKey: record.scopeKey, text: record.text, anchors: anchorsOf(record) })),
        mixedNode: mixedCorrectionNode ? { id: mixedCorrectionNode.sedimentId, text: mixedCorrectionNode.text } : null,
      },
      ninetyDay: {
        compile: { created: ninetyCompile.created, processedEvents: ninetyCompile.processedEvents },
        records: ninetyRecords.length,
        activeTopics: ninetyTopics.map((record) => ({ scopeKey: record.scopeKey, text: record.text })),
        correctionOnlyScopes: ninetyTopics.filter((record) => correctionRuns.has(record.scopeKey)).map((record) => record.scopeKey),
      },
      checks,
      ok: Object.values(checks).every(Boolean),
    };
    if (outFile) writeFileSync(resolve(outFile), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ ok: report.ok, checks }, null, 2));
    if (strict && !report.ok) process.exitCode = 1;
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

await main();
