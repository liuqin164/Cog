import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMemoryKernel, KernelAgentMemoryBackend } from '../../src/public.ts';
import { sedimentTextRelated } from '../../src/store/SedimentStore.ts';

const strict = process.argv.includes('--strict');
const outIndex = process.argv.indexOf('--out');
const outFile = outIndex >= 0 ? process.argv[outIndex + 1] : undefined;
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 0, 1);

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'cog-627-shape-'));
  const kernel = createMemoryKernel({ dbPath: join(dir, 'brain.db') });
  const backend = new KernelAgentMemoryBackend(kernel);
  const store = kernel.sedimentStore;
  try {
    const add = async (projectId: string, text: string, at: number) => {
      const event = kernel.recordRawEvent({ projectId, workspaceId: 'w', threadId: 't', sessionId: 's', role: 'user', content: text, occurredAt: at, sourceId: 'probe-627' });
      await kernel.sedimentCompiler.run({ projectId, eventIds: [event.eventId], now: at });
      return event;
    };
    const archiveProject = 'shape-archive-627';
    const oldEvent = await add(archiveProject, '旧项目由陈默负责', T0);
    store.decay(T0 + 40 * DAY);
    const archivedOld = store.listAll({ projectId: archiveProject, limit: 100 }).find((record) => record.status === 'archived' && record.text === '旧项目由陈默负责');
    const freshEvent = await add(archiveProject, '旧项目由陈默负责', T0 + 41 * DAY);
    const afterFresh = store.listAll({ projectId: archiveProject, limit: 100 });
    const oldPayload = kernel.eventStore.getEvent(oldEvent.eventId)?.payload as { text?: unknown } | undefined;
    const freshPayload = kernel.eventStore.getEvent(freshEvent.eventId)?.payload as { text?: unknown } | undefined;
    const freshActive = afterFresh.filter((record) => record.status === 'active' && record.anchors.some((anchor) => anchor.eventId === freshEvent.eventId));
    const oldActive = afterFresh.filter((record) => record.status === 'active' && record.anchors.some((anchor) => anchor.eventId === oldEvent.eventId));
    const oldArchiveKept = Boolean(archivedOld && afterFresh.some((record) => record.sedimentId === archivedOld.sedimentId && record.status === 'archived' && record.text === '旧项目由陈默负责' && record.anchors.some((anchor) => anchor.eventId === oldEvent.eventId)));
    const recalled = backend.sediments({ projectId: archiveProject, query: '旧项目谁负责', limit: 3 });
    const freshRecalled = recalled.some((item) => (item.sourceRefs ?? []).includes(freshEvent.eventId) && item.text.includes('旧项目'));

    const otherProject = 'shape-other-627';
    const otherProjectEvent = await add(otherProject, '旧项目由陈默负责', T0 + 41 * DAY);
    store.decay(T0 + 41 * DAY);
    const otherProjectActive = store.listAll({ projectId: otherProject, limit: 100 }).some((record) => record.status === 'active' && record.anchors.some((anchor) => anchor.eventId === otherProjectEvent.eventId));

    const statusProject = 'shape-status-627';
    const pushEvent = await add(statusProject, '任务推进', T0);
    const doneEvent = await add(statusProject, '任务完成', T0 + 1000);
    const fullDoneEvent = await add(statusProject, '任务推进完成', T0 + 2000);
    const statusRecords = store.listAll({ projectId: statusProject, status: 'active', limit: 100 });
    const statusTopics = statusRecords.filter((record) => record.layer === 'topic');
    const topicFor = (eventId: string) => statusTopics.find((record) => record.anchors.some((anchor) => anchor.eventId === eventId));
    const pushTopic = topicFor(pushEvent.eventId);
    const doneTopic = topicFor(doneEvent.eventId);
    const fullDoneTopic = topicFor(fullDoneEvent.eventId);
    const statusSeparate = Boolean(
      pushTopic && doneTopic && fullDoneTopic
      && pushTopic.sedimentId !== doneTopic.sedimentId
      && pushTopic.sedimentId !== fullDoneTopic.sedimentId
      && doneTopic.sedimentId !== fullDoneTopic.sedimentId
      && pushTopic.text === '任务推进' && doneTopic.text === '任务完成' && fullDoneTopic.text === '任务推进完成',
    );
    const noStatusSupersede = statusRecords.every((record) => record.confidence >= 0.8);

    const checks = {
      archivedOldRecordKept: Boolean(archivedOld) && oldArchiveKept,
      freshConfirmationActive: freshActive.length > 0 && freshActive.some((record) => record.layer === 'node'),
      archivedSourceNotActive: oldActive.length === 0,
      freshConfirmationRecalled: freshRecalled,
      originalLedgerPreserved: oldPayload?.text === '旧项目由陈默负责' && freshPayload?.text === '旧项目由陈默负责',
      otherProjectUnaffected: otherProjectActive,
      statusChangeNotDeduped: !sedimentTextRelated('任务推进', '任务完成') && !sedimentTextRelated('任务推进', '任务推进完成') && !sedimentTextRelated('任务处理', '任务处理完成'),
      statusTopicsDistinct: statusSeparate && noStatusSupersede,
    };
    const report = {
      at: new Date().toISOString(),
      gitHead: Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe' }).stdout.toString().trim(),
      archive: {
        oldEvent: oldEvent.eventId,
        freshEvent: freshEvent.eventId,
        archivedRecordId: archivedOld?.sedimentId ?? null,
        freshActive: freshActive.map((record) => ({ id: record.sedimentId, layer: record.layer, text: record.text, anchors: record.anchors.map((anchor) => anchor.eventId) })),
        oldActive: oldActive.map((record) => record.sedimentId),
        recalled: recalled.map((item) => ({ id: item.id, text: item.text, refs: item.sourceRefs ?? [] })),
        ledger: { old: typeof oldPayload?.text === 'string' ? oldPayload.text : null, fresh: typeof freshPayload?.text === 'string' ? freshPayload.text : null },
      },
      status: {
        events: [pushEvent.eventId, doneEvent.eventId, fullDoneEvent.eventId],
        topics: [pushTopic, doneTopic, fullDoneTopic].map((record) => record ? ({ id: record.sedimentId, text: record.text, anchors: record.anchors.map((anchor) => anchor.eventId) }) : null),
        records: statusRecords.map((record) => ({ id: record.sedimentId, layer: record.layer, text: record.text, status: record.status })),
      },
      checks,
      ok: Object.values(checks).every(Boolean),
    };
    if (outFile) writeFileSync(resolve(outFile), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ ok: report.ok, checks, archive: { freshActiveLayers: freshActive.map((record) => record.layer), recalled: recalled.length }, status: { topics: [pushTopic?.text ?? null, doneTopic?.text ?? null, fullDoneTopic?.text ?? null] } }, null, 2));
    if (strict && !report.ok) process.exitCode = 1;
  } finally {
    kernel.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

await main();
