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
