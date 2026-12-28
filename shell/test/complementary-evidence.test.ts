import { describe, expect, test } from 'bun:test';

import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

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
});
