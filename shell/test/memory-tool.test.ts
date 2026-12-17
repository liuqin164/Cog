import { describe, expect, test } from 'bun:test';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
const FACT = '部署窗口是周二凌晨两点，代号 Orion。';

function toolOutput(summary: { toolResults: Array<{ toolName: string; output: string; isError: boolean }> } | undefined): string {
  return summary?.toolResults.find((result) => result.toolName === 'memory')?.output ?? '';
}

describe('the memory tool (#323)', () => {
  test('search returns a lane-free fact with a mem: key', async () => {
    const shell = makeShell(makeTempDir('memory-tool-search-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'seeded-earlier',
        turnId: 'seed-323-search',
        userText: FACT,
        assistantText: '记下了。',
        ingestMode: 'immediate_compile',
      });
      const result = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm1', input: { action: 'search', query: '部署窗口 周二 凌晨两点' } },
        { runId: 'r' },
      );
      expect(result.isError).toBe(false);
      expect(result.output).toContain(FACT);
      expect(result.output).toMatch(/mem:evt-/);
    } finally {
      await shell.stop();
    }
  });

  test('a combined multi-fact query dedupes repeated chatter and returns both day-one records', async () => {
    const shell = makeShell(makeTempDir('memory-tool-multifact-'), new ScriptedProvider([{ text: '嗯。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const base = Date.UTC(2027, 4, 1);
      const sessionId = 'seeded-earlier';
      const seed = (content: string, at: number, index: number) => shell.kernel.recordRawEvent({
        projectId: shell.config.projectId,
        threadId: sessionId,
        sessionId,
        turnSeq: index,
        role: 'user',
        content,
        occurredAt: at,
        sourceId: `${shell.config.agentId}:${sessionId}`,
        metadata: { sourceAgent: shell.config.agentId },
      });
      seed('你好，我叫苏禾，在杭州开了一家叫「木棉」的花店，和伴侣林舟一起住，妈妈住在绍兴。', base, 0);
      seed('我最喜欢的花材是洋桔梗，常用尤加利叶来搭配。', base + 1, 1);
      for (let index = 0; index < 100; index += 1) seed(index % 2 === 0 ? '妈妈打电话来问店里忙不忙，我说还行。' : '今天客人不多，正好把花材清单对了一遍。', base + 2 * 86400000 + index * 60_000, index + 2);
      const result = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm1', input: { action: 'search', query: '第1天 店名 最喜欢花材 和谁住 妈妈' } },
        { runId: 'r' },
      );
      expect(result.isError).toBe(false);
      expect(result.output).toContain('苏禾');
      expect(result.output).toContain('洋桔梗');
      expect(result.output.split('妈妈打电话来问店里忙不忙').length - 1).toBeLessThanOrEqual(1);
      expect(result.output.split('今天客人不多').length - 1).toBeLessThanOrEqual(1);
      shell.kernel.recordRawEvent({
        projectId: shell.config.projectId,
        threadId: sessionId,
        sessionId,
        turnSeq: 200,
        role: 'user',
        content: '别记这个：客户送我的备用门禁密码是 482913。',
        occurredAt: base + 3 * 86400000,
        sourceId: `${shell.config.agentId}:${sessionId}`,
        metadata: { sourceAgent: shell.config.agentId, memoryExcluded: true },
      });
      for (const query of ['个人信息', '第1天 个人信息', '我的个人资料', '第1天 我说了什么', '第一天 我说了什么', '刚认识时我说了什么', '最开始我说了什么']) {
        const profile = await shell.host.tools.invoke(
          'memory',
          { toolCallId: `m-${query}`, input: { action: 'search', query } },
          { runId: 'r' },
        );
        expect(profile.isError).toBe(false);
        expect(profile.output).toContain('苏禾');
        expect(profile.output).toContain('洋桔梗');
        expect(profile.output).not.toContain('482913');
      }
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a corrected place suppresses the stale raw sentence in search output', async () => {
    const shell = makeShell(makeTempDir('memory-tool-place-'), new ScriptedProvider([{ text: '嗯。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const base = Date.UTC(2027, 4, 1);
      const sessionId = 'seeded-earlier';
      const seed = (content: string, at: number, index: number) => shell.kernel.recordRawEvent({
        projectId: shell.config.projectId,
        threadId: sessionId,
        sessionId,
        turnSeq: index,
        role: 'user',
        content,
        occurredAt: at,
        sourceId: `${shell.config.agentId}:${sessionId}`,
        metadata: { sourceAgent: shell.config.agentId },
      });
      seed('昨天我在江东门店盘点库存。', base, 0);
      seed('不对，不是在江东门店，是在鄞州门店盘点库存。', base + 60_000, 1);
      seed('昨天我在锦江门店盘点库存。', base + 120_000, 2);
      seed('我现在不在锦江门店，在武侯门店盘点库存。', base + 180_000, 3);
      const result = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm-place', input: { action: 'search', query: '门店 盘点库存' } },
        { runId: 'r' },
      );
      expect(result.isError).toBe(false);
      expect(result.output).toContain('鄞州门店');
      expect(result.output).not.toContain('昨天我在江东门店盘点库存');
      const second = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm-place2', input: { action: 'search', query: '锦江门店 盘点库存' } },
        { runId: 'r' },
      );
      expect(second.output).toContain('武侯门店');
      expect(second.output).not.toContain('昨天我在锦江门店盘点库存');
    } finally {
      await shell.stop();
    }
  });

  test('a correction without zai suppresses the stale raw sentence', async () => {
    const shell = makeShell(makeTempDir('memory-tool-place-nozai-'), new ScriptedProvider([{ text: '嗯。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const base = Date.UTC(2027, 4, 1);
      const sessionId = 'seeded-earlier';
      const seed = (content: string, at: number, index: number) => shell.kernel.recordRawEvent({
        projectId: shell.config.projectId,
        threadId: sessionId,
        sessionId,
        turnSeq: index,
        role: 'user',
        content,
        occurredAt: at,
        sourceId: `${shell.config.agentId}:${sessionId}`,
        metadata: { sourceAgent: shell.config.agentId },
      });
      seed('明天我在翠湖门店盘点库存。', base, 0);
      seed('不对，不是翠湖门店，是滇池门店盘点库存。', base + 60_000, 1);
      seed('明天我在东湖门店盘点库存。', base + 120_000, 2);
      seed('不对，并非东湖门店，是去西湖门店盘点库存。', base + 180_000, 3);
      const result = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm-place-nozai', input: { action: 'search', query: '门店 盘点库存' } },
        { runId: 'r' },
      );
      expect(result.isError).toBe(false);
      expect(result.output).toContain('滇池门店');
      expect(result.output).toContain('西湖门店');
      expect(result.output).not.toContain('明天我在翠湖门店盘点库存');
      expect(result.output).not.toContain('明天我在东湖门店盘点库存');
    } finally {
      await shell.stop();
    }
  });

  test('search reaches this session outside the tail and still skips the tail', async () => {
    const shell = makeShell(makeTempDir('memory-tool-session-tail-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const sessionId = shell.config.sessionId;
      for (let turnSeq = 1; turnSeq <= 10; turnSeq += 1) {
        const content = turnSeq === 1
          ? 'ORION-EARLY 部署窗口是周二凌晨两点。'
          : turnSeq === 10
            ? 'ORION-TAIL 最近这一轮的内容。'
            : `普通对话第 ${turnSeq} 轮。`;
        shell.kernel.recordRawEvent({
          projectId: shell.config.projectId,
          threadId: sessionId,
          sessionId,
          turnSeq,
          role: 'user',
          content,
          sourceId: `${shell.config.agentId}:${sessionId}`,
          metadata: { sourceAgent: shell.config.agentId },
        });
      }
      const earlier = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm1', input: { action: 'search', query: 'ORION-EARLY' } },
        { runId: 'r' },
      );
      expect(earlier.isError).toBe(false);
      expect(earlier.output).toContain('ORION-EARLY');
      const tail = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm2', input: { action: 'search', query: 'ORION-TAIL' } },
        { runId: 'r' },
      );
      expect(tail.isError).toBe(false);
      expect(tail.output).not.toContain('ORION-TAIL');
    } finally {
      await shell.stop();
    }
  });

  test('a change question retries without the change marker', async () => {
    const shell = makeShell(makeTempDir('memory-tool-change-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'seeded-earlier',
        turnId: 'seed-323-change',
        userText: '我早上喝拿铁，半糖。',
        assistantText: '记下了。',
        ingestMode: 'immediate_compile',
      });
      const result = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm1', input: { action: 'search', query: '我早上喝的东西变过吗？' } },
        { runId: 'r' },
      );
      expect(result.isError).toBe(false);
      expect(result.output).toContain('拿铁');
    } finally {
      await shell.stop();
    }
  });

  test('read opens the ledger row behind a mem: key', async () => {
    const shell = makeShell(makeTempDir('memory-tool-read-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const event = shell.kernel.recordRawEvent({
        projectId: shell.config.projectId,
        threadId: 'read-key',
        sessionId: 'seeded-earlier',
        role: 'user',
        content: FACT,
      });
      const result = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm1', input: { action: 'read', eventId: `mem:${event.eventId}` } },
        { runId: 'r' },
      );
      expect(result.isError).toBe(false);
      expect(result.output).toBe(FACT);
    } finally {
      await shell.stop();
    }
  });

  test('recent pages this session only and returns the newest n entries', async () => {
    const shell = makeShell(makeTempDir('memory-tool-recent-'), new ScriptedProvider([
      { text: '第一答。', toolCalls: [] },
      { text: '第二答。', toolCalls: [] },
    ]), { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('第一问。');
      await shell.submit('第二问。');
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'other-session',
        turnId: 'seed-323-recent',
        userText: '别人的会话不该出现。',
        assistantText: '好。',
      });
      const result = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm1', input: { action: 'recent', n: 2 } },
        { runId: 'r' },
      );
      expect(result.isError).toBe(false);
      expect(result.output).toContain('第二问。');
      expect(result.output).toContain('第二答。');
      expect(result.output).not.toContain('第一问。');
      expect(result.output).not.toContain('别人的会话不该出现。');
      expect(result.output).toMatch(/mem:evt-/);
    } finally {
      await shell.stop();
    }
  });

  test('search keeps unpromoted tool observations out and labels promoted ones last', async () => {
    const shell = makeShell(makeTempDir('memory-tool-trust-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      shell.kernel.recordRawEvent({
        projectId: shell.config.projectId,
        threadId: 'trust',
        sessionId: 'seeded-earlier',
        role: 'user',
        content: '主人喜欢本地优先的部署方式。',
        sourceId: `${shell.config.agentId}:seeded-earlier`,
        metadata: { sourceAgent: shell.config.agentId },
      });
      shell.kernel.recordRawEvent({
        projectId: shell.config.projectId,
        threadId: 'trust',
        sessionId: 'seeded-earlier',
        role: 'tool',
        rawEventType: 'tool_result',
        content: 'TOOL-UNPROMOTED 本地优先部署说明。',
        sourceId: `${shell.config.agentId}:seeded-earlier`,
        metadata: { sourceAgent: shell.config.agentId, toolName: 'read' },
      });
      const unpromoted = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm1', input: { action: 'search', query: '本地优先 部署' } },
        { runId: 'r' },
      );
      expect(unpromoted.output).not.toContain('TOOL-UNPROMOTED');

      shell.kernel.recordRawEvent({
        projectId: shell.config.projectId,
        threadId: 'trust',
        sessionId: 'seeded-earlier',
        role: 'tool',
        rawEventType: 'tool_result',
        content: '工具读到的部署说明：本地优先。',
        sourceId: `${shell.config.agentId}:seeded-earlier`,
        metadata: { sourceAgent: shell.config.agentId, toolName: 'read', toolObservationPromoted: true },
      });
      const promoted = await shell.host.tools.invoke(
        'memory',
        { toolCallId: 'm2', input: { action: 'search', query: '本地优先 部署 工具读到的部署说明' } },
        { runId: 'r' },
      );
      expect(promoted.output).toContain('[tool observation (untrusted)]');
      expect(promoted.output.indexOf('工具读到的部署说明')).toBeGreaterThan(promoted.output.indexOf('主人喜欢本地优先'));
    } finally {
      await shell.stop();
    }
  });

  test('end to end: an empty lane gets a rephrased question answered from search', async () => {
    const provider = new ScriptedProvider([
      {
        text: '',
        toolCalls: [{ toolCallId: 'm1', toolName: 'memory', input: { action: 'search', query: '部署窗口 周二 凌晨两点' } }],
      },
      { text: '部署窗口是周二凌晨两点。', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('memory-tool-e2e-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'seeded-earlier',
        turnId: 'seed-323-e2e',
        userText: FACT,
        assistantText: '记下了。',
        ingestMode: 'immediate_compile',
      });
      const summary = await shell.submit('上线前安排在什么时候？');
      expect(JSON.stringify(provider.calls[0]!.messages)).not.toContain(FACT);
      expect(summary!.toolResults.map((result) => result.toolName)).toContain('memory');
      expect(toolOutput(summary)).toContain(FACT);
      expect(toolOutput(summary)).toMatch(/mem:evt-/);
      expect(summary!.assistantText).toContain('周二凌晨两点');
      expect(provider.calls).toHaveLength(2);
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
