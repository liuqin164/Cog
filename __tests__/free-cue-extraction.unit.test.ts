import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMemoryKernel } from '../src/factory.js';
import { extractEntityCues } from '../src/utils/EntityCueExtractor.js';
import { makeTempDir } from './helpers/tmp.js';

describe('free statement cue extraction', () => {
  test('extracts Chinese people and project topics from free statements', () => {
    expect(extractEntityCues('陈思远负责蓝鲸项目的采购编号0确认。').map((cue) => cue.label)).toEqual(['陈思远', '蓝鲸项目']);
    expect(extractEntityCues('周敏说海豚计划的预算要下周再核对。').map((cue) => cue.label)).toEqual(['周敏', '海豚计划']);
    expect(extractEntityCues('林晓负责极光相机的采购编号2确认。').map((cue) => cue.label)).toEqual(['林晓', '极光相机']);
  });

  test('does not extract pronouns, verbs, or generic nouns', () => {
    for (const text of ['我们明天讨论一下方案。', '这个项目需要重新排期。', '预算确认后再发报告。', '这是一个好计划。', '公司负责采购。', '预算有限但计划可行。']) {
      expect(extractEntityCues(text)).toEqual([]);
    }
  });

  test('keeps excluded content out of entity edges and correction removes old labels', () => {
    const dir = makeTempDir('free-cues-');
    const dbPath = join(dir, 'memory.sqlite');
    const kernel = createMemoryKernel({ dbPath, vectorBackend: 'sqlite-vec' });
    try {
      const now = Date.parse('2027-02-10T01:00:00Z');
      let session = 0;
      const append = (projectId: string, text: string, at: number, metadata: Record<string, unknown> = {}) => {
        const sessionId = `s-${projectId}-${++session}`;
        const event = kernel.eventStore.append({ streamId: sessionId, streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId, sessionId, threadId: sessionId, role: 'user', sourceId: 'a:1', occurredAt: at, payload: { text, metadata: { sourceAgent: 'a', ...metadata } } });
        kernel.appendRawEventToEpisode(event, { projectId, sessionId, sourceAgent: 'a', now: at });
        return event;
      };
      const edges = (projectId: string) => kernel.eventStore.getDatabase().query("SELECT relation_type,target_id FROM memory_edges WHERE project_id=? AND source_type='episode' AND relation_type IN ('INVOLVES_ENTITY','ABOUT_TOPIC') ORDER BY relation_type,target_id").all(projectId) as Array<{ relation_type: string; target_id: string }>;
      append('excluded', '林晓负责蓝鲸项目的预算确认。', now, { memoryExcluded: true });
      kernel.rebuildMemoryAtlas({ projectId: 'excluded' });
      expect(edges('excluded')).toEqual([]);
      append('corrected', '林晓负责蓝鲸项目的预算确认。', now - 86_400_000);
      append('corrected', '不对，不是林晓负责蓝鲸项目，是周敏负责海豚计划。', now);
      kernel.rebuildMemoryAtlas({ projectId: 'corrected' });
      expect(edges('corrected').map((edge) => `${edge.relation_type}:${edge.target_id}`).sort()).toEqual([
        'ABOUT_TOPIC:PROJECT/corrected/海豚计划',
        'INVOLVES_ENTITY:facet:周敏',
        'INVOLVES_ENTITY:facet:海豚计划',
      ]);
    } finally {
      kernel.close();
    }
  });
});
