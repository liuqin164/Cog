import { describe, expect, test } from 'bun:test';

import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';
import { sessionContextPlugin } from '../src/plugins/session-context.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 28, 10, 0, 0);
const OLD = NOW - 180 * DAY;
const LOCAL_DATE = new Date(OLD).toISOString().slice(0, 10);
const QUERY = '我大概半年前给你发过一个 GitHub 链接，是一个跟记忆有关的开源项目，你还记得叫什么吗？';
const USER_TEXT = '帮我看看 https://github.com/example/BirchDock';
const ASSISTANT_TEXT = '这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。';

function requestText(call: { systemPrompt?: string; messages: Array<{ content?: unknown }> }): string {
  return [call.systemPrompt ?? '', ...call.messages.map((message) => String(message.content ?? ''))].filter(Boolean).join('\n');
}

function lineWith(text: string, needle: string): string {
  return text.split('\n').find((line) => line.startsWith('- ') && line.includes(needle)) ?? '';
}

function recallBlocks(text: string): string[] {
  const start = text.indexOf('<COGMEM_RECALL_CONTEXT');
  if (start < 0) return [];
  const end = text.indexOf('</COGMEM_RECALL_CONTEXT>', start);
  const surface = text.slice(start, end < 0 ? undefined : end);
  const blocks: string[] = [];
  let current: string[] | null = null;
  for (const line of surface.split('\n')) {
    if (line.startsWith('- ')) {
      if (current) blocks.push(current.join('\n'));
      current = [line];
    } else if (current && /^[ \t]+\S/u.test(line)) {
      current.push(line);
    } else if (current) {
      blocks.push(current.join('\n'));
      current = null;
    }
  }
  if (current) blocks.push(current.join('\n'));
  return blocks;
}

describe('complementary evidence reaches the first model request', () => {
  test('the real first request carries the user original, assistant explanation, roles, date and anchors', async () => {
    const provider = new ScriptedProvider([{ text: '记得。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('complementary-first-'), provider, { dream: NO_DREAM }, { now: () => NOW });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'seeded-elsewhere',
        threadId: 'seeded-elsewhere',
        turnId: 't-birch',
        userText: USER_TEXT,
        assistantText: ASSISTANT_TEXT,
        timestamp: OLD,
        timeZone: 'UTC',
        ingestMode: 'selective_compile',
      });
      await shell.submit(QUERY);
      expect(provider.calls.length).toBeGreaterThan(0);
      const text = requestText(provider.calls[0]!);
      expect(text).toContain('<COGMEM_RECALL_CONTEXT');
      expect(lineWith(text, USER_TEXT).startsWith('- user: ')).toBe(true);
      expect(lineWith(text, ASSISTANT_TEXT).startsWith('- assistant: ')).toBe(true);
      expect(text).toContain('role=user');
      expect(text).toContain('role=assistant');
      expect(text).toContain(`localDate=${LOCAL_DATE}`);
      expect(text.match(/anchorEvent=evt-/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('two stores differing only in object name yield distinguishable correct evidence', async () => {
    async function promptFor(name: string): Promise<string> {
      const provider = new ScriptedProvider([{ text: '记得。', toolCalls: [] }]);
      const shell = makeShell(makeTempDir(`complementary-cf-${name}-`), provider, { dream: NO_DREAM }, { now: () => NOW });
      await shell.start();
      try {
        await shell.backend.rememberTurnWithResult({
          agentId: shell.config.agentId,
          projectId: shell.config.projectId,
          sessionId: 'seeded-elsewhere',
          threadId: 'seeded-elsewhere',
          turnId: `t-${name}`,
          userText: `帮我看看 https://github.com/example/${name}`,
          assistantText: ASSISTANT_TEXT,
          timestamp: OLD,
          timeZone: 'UTC',
          ingestMode: 'selective_compile',
        });
        await shell.submit(QUERY);
        return requestText(provider.calls[0]!);
      } finally {
        await shell.stop();
      }
    }
    const birch = await promptFor('BirchDock');
    const elm = await promptFor('ElmHarbor');
    expect(birch).toContain('BirchDock');
    expect(birch).not.toContain('ElmHarbor');
    expect(elm).toContain('ElmHarbor');
    expect(elm).not.toContain('BirchDock');
    expect(lineWith(birch, 'BirchDock').startsWith('- user: ')).toBe(true);
    expect(lineWith(elm, 'ElmHarbor').startsWith('- user: ')).toBe(true);
    expect(birch).toContain(`localDate=${LOCAL_DATE}`);
    expect(elm).toContain(`localDate=${LOCAL_DATE}`);
  }, 60_000);

  test('an object only recommended by the assistant is never labeled as user-shared', async () => {
    const provider = new ScriptedProvider([{ text: '是我推荐的。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('complementary-assistant-only-'), provider, { dream: NO_DREAM }, { now: () => NOW });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'seeded-elsewhere',
        threadId: 'seeded-elsewhere',
        turnId: 't-pine',
        userText: '还有其他方案吗？',
        assistantText: '推荐 GitHub 记忆项目 PineMaple，附对应链接 https://github.com/example/PineMaple，这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。',
        timestamp: OLD,
        timeZone: 'UTC',
        ingestMode: 'selective_compile',
      });
      await shell.submit(QUERY);
      const text = requestText(provider.calls[0]!);
      const pineLines = text.split('\n').filter((line) => line.startsWith('- ') && line.includes('PineMaple'));
      expect(pineLines.length).toBeGreaterThan(0);
      for (const line of pineLines) expect(line.startsWith('- assistant: ')).toBe(true);
      const userLine = lineWith(text, '还有其他方案吗');
      expect(userLine.startsWith('- user: ')).toBe(true);
      expect(userLine).not.toContain('PineMaple');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a compiled facet card keeps its source anchor without posing as verbatim user speech', async () => {
    const provider = new ScriptedProvider([{ text: '记得。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('complementary-compiled-role-'), provider, { dream: NO_DREAM }, { now: () => NOW });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'seeded-elsewhere',
        threadId: 'seeded-elsewhere',
        turnId: 't-facet',
        userText: '分享 GitHub 记忆项目 BirchDock，链接 https://github.com/example/BirchDock',
        assistantText: ASSISTANT_TEXT,
        timestamp: OLD,
        timeZone: 'UTC',
        ingestMode: 'selective_compile',
      });
      await shell.submit(QUERY);
      const blocks = recallBlocks(requestText(provider.calls[0]!));
      const facet = blocks.find((block) => block.includes('matched person:facet:github'));
      expect(facet).toBeDefined();
      expect(facet!.split('\n')[0]!.startsWith('- user: ')).toBe(false);
      expect(facet!.split('\n')[0]!.startsWith('- assistant: ')).toBe(false);
      expect(facet).not.toContain('role=user');
      expect(facet).not.toContain('role=assistant');
      expect(facet).toContain('anchorEvent=evt-');
      const original = blocks.find((block) => block.includes('分享 GitHub 记忆项目 BirchDock，链接 https://github.com/example/BirchDock'));
      expect(original).toBeDefined();
      expect(original!.split('\n')[0]!.startsWith('- user: ')).toBe(true);
      expect(original).toContain('role=user');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a rewritten corrected fragment does not borrow the user role while keeping the independent fact', async () => {
    const provider = new ScriptedProvider([{ text: '周予安负责后端研发。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('complementary-rewritten-role-'), provider, { dream: NO_DREAM }, { now: () => NOW });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'seeded-elsewhere',
        threadId: 'seeded-elsewhere',
        turnId: 't-multifact',
        userText: '云栖计划目前由周予安负责推进。周予安负责后端研发。',
        assistantText: '嗯。',
        timestamp: OLD,
        timeZone: 'UTC',
        ingestMode: 'raw_archive_only',
      });
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'seeded-elsewhere',
        threadId: 'seeded-elsewhere',
        turnId: 't-correction',
        userText: '云栖计划的负责人不是周予安，是苏晚晴。',
        assistantText: '好，按苏晚晴记。',
        timestamp: OLD + DAY,
        timeZone: 'UTC',
        ingestMode: 'raw_archive_only',
      });
      await shell.submit('周予安负责什么？');
      const text = requestText(provider.calls[0]!);
      const blocks = recallBlocks(text);
      const rewritten = blocks.find((block) => block.includes('周予安负责后端研发。'));
      expect(rewritten).toBeDefined();
      expect(rewritten!.split('\n')[0]!.startsWith('- user: ')).toBe(false);
      expect(rewritten).not.toContain('role=user');
      expect(rewritten).not.toContain('role=assistant');
      expect(rewritten).toContain('anchorEvent=evt-');
      expect(text).not.toContain('云栖计划目前由周予安负责推进');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a restarted shell keeps paired evidence in the first and post-tool second request', async () => {
    const dir = makeTempDir('complementary-restart-tool-');
    const first = makeShell(dir, new ScriptedProvider([{ text: '记下。', toolCalls: [] }]), { dream: NO_DREAM }, { now: () => NOW });
    await first.start();
    await first.backend.rememberTurnWithResult({
      agentId: first.config.agentId,
      projectId: first.config.projectId,
      sessionId: 'seeded-elsewhere',
      threadId: 'seeded-elsewhere',
      turnId: 't-restart',
      userText: USER_TEXT,
      assistantText: ASSISTANT_TEXT,
      timestamp: OLD,
      timeZone: 'UTC',
      ingestMode: 'selective_compile',
    });
    await first.stop();

    const provider = new ScriptedProvider([
      { text: '先看一下。', toolCalls: [{ toolCallId: 'c1', toolName: 'echo', input: { value: 1 } }] },
      { text: '看完了。', toolCalls: [] },
    ]);
    const second = makeShell(dir, provider, { dream: NO_DREAM, sessionId: 'restarted-session' }, { now: () => NOW });
    await second.start();
    try {
      await second.submit(QUERY);
      expect(provider.calls.length).toBeGreaterThanOrEqual(2);
      for (const call of provider.calls.slice(0, 2)) {
        const text = requestText(call);
        expect(lineWith(text, USER_TEXT).startsWith('- user: ')).toBe(true);
        expect(lineWith(text, ASSISTANT_TEXT).startsWith('- assistant: ')).toBe(true);
        expect(text).toContain(`localDate=${LOCAL_DATE}`);
        expect(text.match(/anchorEvent=evt-/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
      }
    } finally {
      await second.stop();
    }
  }, 60_000);

  test('the first request keeps explicit other workspaces out while unscoped history still recalls', async () => {
    const provider = new ScriptedProvider([{ text: '收到一。', toolCalls: [] }, { text: '收到二。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('correction-first-workspace-'), provider, { dream: NO_DREAM }, { now: () => NOW });
    await shell.start();
    try {
      const { agentId, projectId } = shell.config;
      await shell.backend.rememberTurnWithResult({
        agentId, projectId, workspaceId: 'ws-other', sessionId: 'seeded-other', threadId: 'seeded-other', turnId: 'ws-old',
        userText: '苍梧项目的负责人是顾北。', assistantText: '好。', timestamp: NOW - DAY, timeZone: 'UTC', ingestMode: 'raw_archive_only',
      });
      await shell.backend.rememberTurnWithResult({
        agentId, projectId, workspaceId: 'ws-other', sessionId: 'seeded-other', threadId: 'seeded-other', turnId: 'ws-corr',
        userText: '苍梧项目的负责人不是顾北，是沈南。', assistantText: '已更正。', timestamp: NOW - DAY + 3_600_000, timeZone: 'UTC', ingestMode: 'raw_archive_only',
      });
      await shell.backend.rememberTurnWithResult({
        agentId, projectId, sessionId: 'seeded-legacy', threadId: 'seeded-legacy', turnId: 'legacy-old',
        userText: '松柏项目的负责人是钱东。松柏项目的负责人前台在西门。', assistantText: '好。', timestamp: NOW - DAY, timeZone: 'UTC', ingestMode: 'raw_archive_only',
      });
      await shell.backend.rememberTurnWithResult({
        agentId, projectId, sessionId: 'seeded-legacy', threadId: 'seeded-legacy', turnId: 'legacy-corr',
        userText: '松柏项目的负责人不是钱东，是孙西。', assistantText: '已更正。', timestamp: NOW - DAY + 3_600_000, timeZone: 'UTC', ingestMode: 'raw_archive_only',
      });
      await shell.submit('苍梧项目 负责人');
      const foreign = requestText(provider.calls[0]!);
      expect(foreign).not.toContain('沈南');
      expect(foreign).not.toContain('苍梧项目的负责人是顾北');
      await shell.submit('松柏项目 负责人');
      const legacy = requestText(provider.calls[1]!);
      expect(legacy).toContain('孙西');
      expect(legacy).toContain('前台在西门');
      expect(legacy).not.toContain('松柏项目的负责人是钱东。');
    } finally {
      await shell.stop();
    }
  }, 60_000);

  test('an anchored historical original is labelled and keeps role, date and anchor', async () => {
    const provider = new ScriptedProvider([{ text: '收到。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('correction-historical-original-'), provider, { dream: NO_DREAM }, { now: () => NOW });
    await shell.start();
    try {
      const { agentId, projectId } = shell.config;
      const target = await shell.backend.rememberTurnWithResult({
        agentId, projectId, workspaceId: projectId, sessionId: 'seeded-elsewhere', threadId: 'seeded-elsewhere', turnId: 't-hist',
        userText: '北辰调度目前由顾行舟负责推进。顾行舟负责后端调度模块。', assistantText: '好。',
        timestamp: OLD, timeZone: 'UTC', ingestMode: 'raw_archive_only',
      });
      await shell.backend.rememberTurnWithResult({
        agentId, projectId, workspaceId: projectId, sessionId: 'seeded-elsewhere', threadId: 'seeded-elsewhere', turnId: 't-hist-corr',
        userText: '北辰调度的负责人不是顾行舟，是叶知秋。', assistantText: '已更正。',
        timestamp: OLD + DAY, timeZone: 'UTC', ingestMode: 'raw_archive_only',
      });
      const targetId = target.rawEventIds[0]!;
      await shell.submit(`read mem:${targetId} 北辰调度 负责人`);
      const text = requestText(provider.calls[0]!);
      const prefix = '[历史原话·已被后续更正覆盖，非当前有效] ';
      const stale = '北辰调度目前由顾行舟负责推进。';
      const at = text.indexOf(stale);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(text.slice(Math.max(0, at - prefix.length), at)).toBe(prefix);
      expect(text.indexOf(stale, at + stale.length)).toBe(-1);
      expect(text).toContain('顾行舟负责后端调度模块。');
      const working = text.slice(text.indexOf('[working_set]'), text.indexOf('<COGMEM_RECALL_CONTEXT'));
      expect(working).toContain(`${prefix}北辰调度目前由顾行舟负责推进。顾行舟负责后端调度模块。`);
      expect(working).toContain(`anchorEvent=${targetId}`);
      expect(working).toContain('role=user');
      expect(working).toContain(`localDate=${LOCAL_DATE}`);
    } finally {
      await shell.stop();
    }
  }, 60_000);

  test('the same-run session context cache rechecks exclusions before reuse', async () => {
    const shell = makeShell(makeTempDir('correction-context-cache-'), new ScriptedProvider([{ text: '收到。', toolCalls: [] }]), { dream: NO_DREAM }, { now: () => NOW });
    try {
      const backend = shell.backend;
      const { agentId, projectId } = shell.config;
      await backend.rememberTurnWithResult({
        agentId, projectId, sessionId: 'history', threadId: 'history', turnId: 'cache-t0', turnSeq: 0,
        userText: '蓝湾项目的负责人是顾行舟。', assistantText: '好。', timestamp: NOW - DAY, timeZone: 'UTC', ingestMode: 'raw_archive_only',
      });
      const correction = await backend.rememberTurnWithResult({
        agentId, projectId, sessionId: 'history', threadId: 'history', turnId: 'cache-t1', turnSeq: 1,
        userText: '蓝湾项目的负责人不是顾行舟，是叶知秋。', assistantText: '已更正。', timestamp: NOW - DAY + 3_600_000, timeZone: 'UTC', ingestMode: 'raw_archive_only',
      });
      const handlers = new Map<string, (value: unknown, context?: { runId?: string }) => unknown>();
      sessionContextPlugin({
        agentId,
        projectId,
        sessionId: 'live-session',
        targetTokens: () => 5_000,
        clock: () => ({ now: NOW, timeZone: 'UTC' }),
        tailTurns: 4,
        pinned: () => [],
        profile: () => [],
        variablePrompt: () => '',
        ledgerSeq: () => backend.latestEventSeq(),
      }).apply({
        getService: () => backend,
        on: (name: string, handler: (value: unknown, context?: { runId?: string }) => unknown) => {
          handlers.set(name, handler);
        },
        logger: { error: () => {} },
      } as never, {});
      const request = { messages: [{ role: 'user', content: '蓝湾项目 负责人' }], systemPrompt: 'SYS', tools: [] };
      const render = () => String((handlers.get('transformContext')!([{ role: 'user', content: '蓝湾项目 负责人' }]) as Array<{ content?: unknown }>)[0]?.content ?? '');
      handlers.get('prepareRequest')!(request, { runId: 'run-same-seq' });
      const first = render();
      expect(first).toContain('叶知秋');
      expect(first).not.toContain('蓝湾项目的负责人是顾行舟。');
      shell.kernel.eventStore.setMemoryExcluded(correction.rawEventIds[0]!, true);
      handlers.get('prepareRequest')!(request, { runId: 'run-same-seq' });
      const second = render();
      expect(second).not.toContain('叶知秋');
      expect(second).toContain('蓝湾项目的负责人是顾行舟。');
    } finally {
      shell.kernel.close();
    }
  });
});
