import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMemoryKernel } from '../src/factory.js';
import { extractEntityCues, freeCorrectionRemovedLabels } from '../src/utils/EntityCueExtractor.js';
import { makeTempDir } from './helpers/tmp.js';

describe('free statement cue extraction', () => {
  test('extracts Chinese people and project topics from free statements', () => {
    expect(extractEntityCues('陈思远负责蓝鲸项目的采购编号0确认。').map((cue) => cue.label)).toEqual(['陈思远', '蓝鲸项目']);
    expect(extractEntityCues('周敏说海豚计划的预算要下周再核对。').map((cue) => cue.label)).toEqual(['周敏', '海豚计划']);
    expect(extractEntityCues('林晓负责极光相机的采购编号2确认。').map((cue) => cue.label)).toEqual(['林晓', '极光相机']);
  });

  test('does not extract pronouns, verbs, or generic nouns', () => {
    for (const text of ['我们明天讨论一下方案。', '这个项目需要重新排期。', '预算确认后再发报告。', '这是一个好计划。', '公司负责采购。', '预算有限但计划可行。', '我最近在考虑未来几个月的计划，公司楼下新开了一家普通的咖啡店。', '这款精华为您准备。', '他的才华为何这么高？', '饭盒马上要洗。', '祥瑞幸福。']) {
      expect(extractEntityCues(text)).toEqual([]);
    }
  });

  test('extracts conservative no-suffix brands and rejects common-word lookalikes', () => {
    expect(extractEntityCues('我最近常喝星巴克的美式。').map((cue) => cue.label)).toEqual(['星巴克']);
    expect(extractEntityCues('周末去试驾了蔚来，觉得内饰不错。').map((cue) => cue.label)).toEqual(['蔚来']);
    expect(extractEntityCues('我的华为平板用了两年，平时主要看资料。').map((cue) => cue.label)).toEqual(['华为']);
    expect(extractEntityCues('朋友推荐了特斯拉的充电方案。').map((cue) => cue.label)).toEqual(['特斯拉', '充电方案']);
    expect(extractEntityCues('我月底前把一万五千块货款结给许姨。').map((cue) => cue.label)).toEqual(['许姨']);
    expect(extractEntityCues('不是林晓，是周敏。不是蓝鲸项目，是海豚计划。').map((cue) => cue.label)).toEqual(['周敏', '海豚计划']);
    expect(freeCorrectionRemovedLabels('不是林晓，是周敏。不是蓝鲸项目，是海豚计划。').sort()).toEqual(['林晓', '蓝鲸项目'].sort());
  });

  test('context-cued brands extract without generic nouns', () => {
    expect(extractEntityCues('我在松岚买的台灯。').map((cue) => cue.label)).toEqual(['松岚']);
    expect(extractEntityCues('松岚买的台灯。').map((cue) => cue.label)).toEqual(['松岚']);
    expect(extractEntityCues('我在听雨买的茶具。').map((cue) => cue.label)).toEqual(['听雨']);
    expect(extractEntityCues('听雨的新款耳机。').map((cue) => cue.label)).toEqual(['听雨']);
    expect(extractEntityCues('见山出了新款茶具。').map((cue) => cue.label)).toEqual(['见山']);
    expect(extractEntityCues('朋友说鹿野的新款耳机不错。').map((cue) => cue.label)).toEqual(['鹿野']);
    expect(extractEntityCues('澄湖出了新款背包。').map((cue) => cue.label)).toEqual(['澄湖']);
    expect(extractEntityCues('在未见买的本子。').map((cue) => cue.label)).toEqual(['未见']);
    expect(extractEntityCues('从未来买的杯子。').map((cue) => cue.label)).toEqual(['未来']);
    expect(extractEntityCues('在青柚家买的台灯。').map((cue) => cue.label)).toEqual(['青柚']);
    expect(extractEntityCues('在青柚那里买的耳机。').map((cue) => cue.label)).toEqual(['青柚']);
    for (const text of ['我在门口的便利店买的牛奶。', '我在朋友的店里买的礼物。', '在医院买的药。', '在老家买的茶叶。', '同事推荐的新款耳机。']) expect(extractEntityCues(text)).toEqual([]);
    for (const text of ['我在楼下超市买的牛奶。', '这个手机的新款发布了。', '普通品牌的新款。', '在附近小店买的杯子。', '今年出了新款背包。', '看看新款手机怎么样。', '我在北京买的特产。', '我喜欢的新款耳机。', '他买的新款手机。', '同事推荐的新款耳机。', '刚出的新款耳机。', '听到买的新款。', '想到买的新款。', '遇到买的新款。', '买到买的新款。', '出差买的新款。']) expect(extractEntityCues(text)).toEqual([]);
  });

  test('new negative controls stay empty while release phrasing keeps the brand', () => {
    expect(extractEntityCues('青柚发布的新品。').map((cue) => cue.label)).toEqual(['青柚']);
    expect(extractEntityCues('听雨发布的新品。').map((cue) => cue.label)).toEqual(['听雨']);
    expect(extractEntityCues('我平时爱喝云苓白茶，也常买白露的新款花瓶。').map((cue) => cue.label)).toEqual(['白露']);
    expect(extractEntityCues('我也买听雨的新款茶具。').map((cue) => cue.label)).toEqual(['听雨']);
    for (const text of ['公司发的新款电脑。', '公开的新品发布会。', '公平的新款分配方案。', '公园里的新款健身器材。', '经理买的新款手机。', '老板买的新款电脑。', '学生买的新款耳机。', '时间安排的新款方案。', '在平台买的新款。', '在公园买的新款。', '在食堂买的新款。', '星期天买的新款。', '月底买的新款。', '和平时一样买的新款。', '办公室里的新款。', '方案里的新款。', '牛奶的新款包装。', '马路的新款路灯。', '夏天的新款裙子。', '关于新款手机的消息。']) expect(extractEntityCues(text)).toEqual([]);
  });

  test('no-suffix brands project to entity facets while generic negations stay empty', () => {
    const kernel = createMemoryKernel({ dbPath: join(makeTempDir('brand-cues-'), 'memory.sqlite'), vectorBackend: 'sqlite-vec' });
    const projectId = 'brand-cues';
    const base = Date.parse('2027-06-01T01:00:00Z');
    try {
      const texts = ['我喜欢星巴克的美式。', '周末去试驾了蔚来。', '我最近在考虑未来几个月的计划，平时主要看资料。'];
      texts.forEach((text, index) => {
        const sessionId = `brand-${index}`;
        const event = kernel.eventStore.append({ streamId: sessionId, streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId, sessionId, threadId: sessionId, role: 'user', sourceId: 'a:1', occurredAt: base + index * 86_400_000, payload: { text, metadata: { sourceAgent: 'a' } } });
        kernel.appendRawEventToEpisode(event, { projectId, sessionId, sourceAgent: 'a', now: base + index * 86_400_000 });
      });
      kernel.rebuildMemoryAtlas({ projectId });
      const targets = kernel.eventStore.getDatabase().query("SELECT target_id FROM memory_edges WHERE project_id=? AND relation_type='INVOLVES_ENTITY' ORDER BY target_id").all(projectId).map((row: any) => row.target_id);
      expect(targets).toEqual(['facet:星巴克', 'facet:蔚来']);
    } finally {
      kernel.close();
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
