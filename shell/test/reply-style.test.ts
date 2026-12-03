import { describe, expect, test } from 'bun:test';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
const original = 'soul v0：先做自己。\n';

function contextOf(call: { systemPrompt: string; messages: Array<{ content: string }> }): string {
  return [call.systemPrompt, ...call.messages.map((message) => message.content)].join('\n');
}

function lastContext(provider: ScriptedProvider): string {
  return contextOf(provider.calls.at(-1)!);
}

function markerRows(shell: ReturnType<typeof makeShell>) {
  return shell.backend.soul().audit.filter((entry) => entry.reason?.startsWith('reply_style.repeated'));
}

describe('a repeated reply-style instruction becomes a hard constraint (#574)', () => {
  test('a single reply-style instruction is not persisted', async () => {
    const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('reply-style-once-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      shell.kernel.soul.ensureDefault(shell.config.agentId, original);
      await shell.submit('以后不要回复我这种模板了');
      expect(shell.backend.soul().proposal).toBeUndefined();
      expect(lastContext(provider)).not.toContain('<reply-style>');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a repeated reply-style instruction is proposed once and reaches later context', async () => {
    const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('reply-style-repeat-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      shell.kernel.soul.ensureDefault(shell.config.agentId, original);
      const pinned = shell.systemPromptSections().pinned;
      await shell.submit('以后不要回复我这种模板了');
      expect(shell.backend.soul().proposal).toBeUndefined();
      expect(shell.systemPromptSections().pinned).toBe(pinned);
      await shell.submit('回复简短一点，不要模板');
      const proposal = shell.backend.soul().proposal;
      expect(proposal?.reason).toContain('reply_style.repeated');
      expect(proposal?.reason).toContain('回复简短一点，不要模板');
      expect(markerRows(shell)).toHaveLength(1);
      expect(lastContext(provider)).toContain('<reply-style>');
      expect(lastContext(provider)).toContain('回复简短一点，不要模板');
      expect(shell.systemPromptSections().pinned).toBe(pinned);
      await shell.submit('以后回复别用标题和列表');
      await shell.submit('请用简短格式，不要分节');
      expect(markerRows(shell)).toHaveLength(1);
      expect(shell.systemPromptSections().pinned).toBe(pinned);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test("the ticket's third turn carries the recorded style after two instructions", async () => {
    const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('reply-style-third-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      shell.kernel.soul.ensureDefault(shell.config.agentId, original);
      await shell.submit('以后不要回复我这种模板了');
      await shell.submit('回复简短一点，不要模板');
      await shell.submit('你昨天为什么突然醒来？');
      expect(lastContext(provider)).toContain('<reply-style>');
      expect(lastContext(provider)).toContain('回复简短一点，不要模板');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a general "do not" instruction does not become a style rule', async () => {
    const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('reply-style-general-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      shell.kernel.soul.ensureDefault(shell.config.agentId, original);
      await shell.submit('不要碰我的杯子');
      await shell.submit('不要碰我的杯子');
      expect(shell.backend.soul().proposal).toBeUndefined();
      expect(markerRows(shell)).toHaveLength(0);
      expect(lastContext(provider)).not.toContain('<reply-style>');
    } finally {
      await shell.stop();
    }
  }, 30_000);
});

describe('questions and comments are not reply-style directives (#574)', () => {
  for (const directive of ['回答简短一点', '以后别用模板', '不要小标题，分节写']) {
    test(`the style directive "${directive}" persists after a second turn`, async () => {
      const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
      const shell = makeShell(makeTempDir('reply-style-question-positive-'), provider, { dream: NO_DREAM });
      await shell.start();
      try {
        shell.kernel.soul.ensureDefault(shell.config.agentId, original);
        const pinned = shell.systemPromptSections().pinned;
        await shell.submit(directive);
        expect(shell.backend.soul().proposal).toBeUndefined();
        expect(lastContext(provider)).not.toContain('<reply-style>');
        await shell.submit(directive);
        expect(shell.backend.soul().proposal?.reason).toContain(directive);
        expect(markerRows(shell)).toHaveLength(1);
        expect(lastContext(provider)).toContain('<reply-style>');
        expect(lastContext(provider)).toContain(directive);
        expect(shell.systemPromptSections().pinned).toBe(pinned);
      } finally {
        await shell.stop();
      }
    }, 30_000);
  }

  for (const question of ['为什么你的回答这么简短', '你为什么老用模板？', '回答能简短一点吗']) {
    test(`the question "${question}" is not persisted even when repeated`, async () => {
      const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
      const shell = makeShell(makeTempDir('reply-style-question-negative-'), provider, { dream: NO_DREAM });
      await shell.start();
      try {
        shell.kernel.soul.ensureDefault(shell.config.agentId, original);
        const pinned = shell.systemPromptSections().pinned;
        await shell.submit(question);
        await shell.submit(question);
        expect(shell.backend.soul().proposal).toBeUndefined();
        expect(markerRows(shell)).toHaveLength(0);
        expect(lastContext(provider)).not.toContain('<reply-style>');
        expect(shell.systemPromptSections().pinned).toBe(pinned);
      } finally {
        await shell.stop();
      }
    }, 30_000);
  }

  test('the comment "这个模板不错" is not persisted even when repeated', async () => {
    const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('reply-style-comment-negative-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      shell.kernel.soul.ensureDefault(shell.config.agentId, original);
      const pinned = shell.systemPromptSections().pinned;
      await shell.submit('这个模板不错');
      await shell.submit('这个模板不错');
      expect(shell.backend.soul().proposal).toBeUndefined();
      expect(markerRows(shell)).toHaveLength(0);
      expect(lastContext(provider)).not.toContain('<reply-style>');
      expect(shell.systemPromptSections().pinned).toBe(pinned);
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
