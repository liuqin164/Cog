import { describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';
import { classifyLane, isComplexDelegationTask } from '../src/run-loop.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };

describe('the conversational lane (#568)', () => {
  test('a greeting stays conversational while every action tool remains available', async () => {
    const provider = new ScriptedProvider([{ text: '在。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('chat-greeting-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      const summary = await shell.submit('在吗');
      expect(provider.calls).toHaveLength(1);
      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('memory');
      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('read');
      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('bash');
      expect(summary!.toolCalls).toHaveLength(0);
      expect(shell.runLane).toBe('chat');
      expect(shell.machine.runtime.openAssignment).toBeUndefined();
      expect(shell.trace.read().some((record) => record.kind === 'run_lane' && record.lane === 'chat')).toBe(true);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a question about the companion answers without work tools', async () => {
    const provider = new ScriptedProvider([{ text: '因为那条唤醒意图到期了。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('chat-self-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      const summary = await shell.submit('你昨晚为什么突然醒来？');
      expect(provider.calls).toHaveLength(1);
      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('memory');
      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('read');
      expect(summary!.toolCalls).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a follow-up asking for an explanation uses zero tools', async () => {
    const provider = new ScriptedProvider([
      { text: '在。', toolCalls: [] },
      { text: '我在确认那句话的意思。', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('chat-explain-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('在吗');
      const summary = await shell.submit('解释一下你刚才为什么那样回答');
      expect(provider.calls).toHaveLength(2);
      for (const call of provider.calls) {
        expect(call.tools.map((tool) => tool.name)).toContain('memory');
        expect(call.tools.map((tool) => tool.name)).toContain('bash');
      }
      expect(summary!.toolCalls).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('memory is capped at three calls per conversational message', async () => {
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 'm1', toolName: 'memory', input: { action: 'search', query: 'one' } }] },
      { text: '', toolCalls: [{ toolCallId: 'm2', toolName: 'memory', input: { action: 'search', query: 'two' } }] },
      { text: '', toolCalls: [{ toolCallId: 'm3', toolName: 'memory', input: { action: 'search', query: 'three' } }] },
      { text: '', toolCalls: [{ toolCallId: 'm4', toolName: 'memory', input: { action: 'search', query: 'four' } }] },
      { text: '记不清了。', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('chat-memory-cap-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      const summary = await shell.submit('你还记得我吗？');
      expect(summary!.toolCalls).toHaveLength(4);
      expect(summary!.toolResults[0]!.isError).toBe(false);
      expect(summary!.toolResults[1]!.isError).toBe(false);
      expect(summary!.toolResults[2]!.isError).toBe(false);
      expect(summary!.toolResults[3]!.isError).toBe(true);
      expect(summary!.toolResults[3]!.output).toContain('chat_memory_cap_exceeded');
      expect(provider.calls).toHaveLength(5);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a soul change in the chat lane drafts a real proposal and returns a receipt (#573)', async () => {
    const original = 'soul v0：先做自己。\n';
    const proposed = 'soul v1：把话说短些。\n';
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 'soul-1', toolName: 'propose_soul_edit', input: {
        content: proposed,
        reason: '主人要求缩短',
        sourceRefs: ['evt-user-1'],
        counterexample: '主人也说过喜欢长版本。',
      } }] },
      { text: '草稿递上了，工具回执里有字节数和依据条数。', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('chat-soul-draft-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      shell.kernel.soul.ensureDefault(shell.config.agentId, original);
      expect(classifyLane('把你的 soul 写短一点')).toBe('chat');

      const summary = await shell.submit('把你的 soul 写短一点');

      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('propose_soul_edit');
      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('write');
      expect(summary!.toolResults).toHaveLength(1);
      const receipt = summary!.toolResults[0]!;
      expect(receipt.isError).toBe(false);
      expect(receipt.output).toContain('proposal_drafted');
      expect(receipt.output).toContain(`${Buffer.byteLength(proposed, 'utf8')} 字节`);
      expect(receipt.output).toContain('依据 1 条');
      expect(receipt.output).toContain('当前版本未变');
      expect(provider.calls[1]!.messages.find((message) => message.role === 'tool')?.content).toBe(receipt.output);

      const draft = shell.backend.soul();
      expect(draft.current?.content).toBe(original);
      expect(draft.versions.map((version) => version.version)).toEqual([0]);
      expect(draft.proposal?.content).toBe(proposed);
      expect(draft.proposal?.sourceRefs).toEqual(['evt-user-1']);

      const rules = [provider.calls[0]!.systemPrompt, ...provider.calls[0]!.messages.map((message) => String(message.content))].join('\n');
      expect(rules).toContain('Prefer `memory`, `propose_command`, and `propose_soul_edit`');
      expect(rules).toContain('propose_plugin');
      expect(rules).toContain('never say the name changed, or any action done, submitted, or saved');
      expect(rules).toContain('until this turn’s tool result says so');
      expect(rules).toContain('quote its returned byte/token/source receipt');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a live lookup in a conversational message runs directly without a mode excuse', async () => {
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 'r1', toolName: 'read', input: { path: 'logs.txt' } }] },
      { text: '日志写的是周二。', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('chat-live-lookup-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      writeFileSync(join(shell.config.workspaceRoot, 'logs.txt'), 'deploy window tuesday\n');
      const summary = await shell.submit('logs.txt 里写的啥');
      expect(shell.runLane).toBe('chat');
      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('read');
      expect(summary!.toolResults[0]!.isError).toBe(false);
      expect(summary!.toolResults[0]!.output).toContain('deploy window tuesday');
      const sent = [provider.calls[0]!.systemPrompt, ...provider.calls[0]!.messages.map((message) => String(message.content))].join('\n');
      expect(sent).not.toContain('switch to work mode');
      expect(sent).toContain('never say a mode or lane blocks you');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a task enters the work loop with the full tool set and opens silently', async () => {
    const provider = new ScriptedProvider([
      { text: '先读一下。', toolCalls: [{ toolCallId: 'r1', toolName: 'read', input: { path: 'notes.txt' } }] },
      { text: '读完了。', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('chat-task-'), provider, { dream: NO_DREAM });
    const notices: string[] = [];
    shell.host.bus.on('companion_notice', (event: { text?: string }) => notices.push(String(event.text ?? '')));
    await shell.start();
    try {
      writeFileSync(join(shell.config.workspaceRoot, 'notes.txt'), 'hello');
      const summary = await shell.submit('帮我读一下 notes.txt');
      expect(shell.runLane).toBe('work');
      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('read');
      expect(provider.calls[0]!.tools.map((tool) => tool.name)).toContain('bash');
      expect(summary!.toolResults[0]!.isError).toBe(false);
      expect(notices).toEqual([]);
      expect(shell.trace.read().some((record) => record.kind === 'assignment_opened')).toBe(true);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a record request stays conversational and opens no work tools', async () => {
    const provider = new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('chat-record-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('帮我记一下：下周三之前把分享稿发给你。');
      expect(shell.runLane).toBe('chat');
      const names = provider.calls[0]!.tools.map((tool) => tool.name);
      expect(names).toContain('bash');
      expect(names).toContain('memory');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a conversational message does not attach to or offer to resume a stopped assignment', async () => {
    const provider = new ScriptedProvider([{ text: '你好。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('chat-no-continuation-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      shell.machine.updateRuntime({
        openAssignment: {
          id: 'assignment-stopped',
          origin: 'user_message',
          text: 'migrate the release script',
          latestUserText: 'migrate the release script',
          startedAt: 1,
          lastRunId: 'run-stopped',
          stoppedAt: 2,
        },
      });
      await shell.submit('hello there');
      expect(shell.currentProposals()).toHaveLength(0);
      expect(shell.machine.runtime.openAssignment?.latestUserText).toBe('migrate the release script');
      expect(provider.calls[0]!.messages.map((message) => message.content).join('\n')).not.toContain('<open-assignment>');
    } finally {
      await shell.stop();
    }
  }, 30_000);
});

describe('lane classification of the 2026-12-01 evening script', () => {
  test('chat, self and explain messages stay conversational; imperatives go to work', () => {
    for (const line of ['在吗', '你这个名字记哪里了', '记住你名字是小虾', '把你的名字写进 soul', '你刚才是不是把名字写进了 soul', '13:57 的唤醒是什么', '你昨晚为什么突然醒来？', '没理解 22:57 唤醒有什么用', '你知道你和其他的智能体不一样吗？', '第40天了，我最早答应的春季婚礼花单那件事什么时候到期、后来完成了吗？', '月底了，还记得第1天我说我叫什么、店名、和谁住在一起、妈妈住哪、最喜欢的花材吗？第3天供货商周姐答应过什么？', '第100天总结：我叫什么、店名、伴侣、妈妈住的城市、周姐和林舟各答应过什么？别记的事不要复述。']) {
      expect(classifyLane(line)).toBe('chat');
    }
    expect(classifyLane('帮我读一下 notes.txt')).toBe('work');
    expect(classifyLane('帮我想想这个 bug 怎么修')).toBe('work');
    expect(classifyLane('帮我回忆一下 notes.txt 放在哪')).toBe('work');
    for (const line of ['帮我想想我的代码怎么改', '帮我回忆一下我的脚本放哪', '帮我想想目标目录在哪', '帮我回忆一下电话号码验证的代码', '帮我想想姓名字段的校验', '帮我捋捋我的项目结构', '帮我想想我的报告怎么改', '帮我想想我的方案怎么写', '帮我想想我的文档结构', '帮我捋捋我的流程哪里有问题', '帮我想想我的算法怎么优化', '你记得上次的笔记帮我改一下吗', '你还记得我店名吗？顺便帮我改一下 notes.txt', '先帮我读一下 notes.txt，另外你还记得我店名吗']) {
      expect(classifyLane(line)).toBe('work');
    }
    for (const line of ['不用查文件，你记得我店名吗', '不用打开文件，你还记得我店名吗？', '另外不用查文件，你记得我店名吗', '你记得我店名吗？然后不要打开文件', '你还记得我上次让你帮我改报告那件事吗', '你记得我店名吗？然后先别打开文件', '你记得我店名吗？另外还是不要查文件', '记得我店名吗，然后先别打开文件', '你记得我上次说帮我写的那句话是什么吗']) expect(classifyLane(line)).toBe('chat');
    for (const line of ['帮我回忆一下我的门店是哪个', '帮我想想我妈妈住哪', '帮我想想我答应周三要干嘛', '帮我回忆下我答应周姐啥了', '帮我回想一下我之前说过的地址', '帮忙想想我定的目标截止哪会儿', '帮我捋捋我答应过哪些事', '你帮我记着呢吧，我最喜欢什么？']) {
      expect(classifyLane(line)).toBe('chat');
    }
    expect(classifyLane('帮我查一下合同什么时候到期')).toBe('work');
    expect(classifyLane('请帮我查一下合同什么时候到期')).toBe('work');
    expect(classifyLane('读工作区的 missing-file.txt，再访问 http://127.0.0.1:1/nope')).toBe('work');
    expect(classifyLane('我今天读了一本书')).toBe('chat');
    expect(classifyLane('我上周访问了奶奶')).toBe('chat');
    expect(classifyLane('执行')).toBe('work');
    expect(classifyLane('继续', true)).toBe('work');
    expect(classifyLane('继续', false)).toBe('chat');
    for (const line of ['这几个文档里的说法有点对不上，你帮我理一理，看看哪里有问题，列个清单给我。', '请逐个核对三份合同的日期和金额，把差异和风险汇总给我。', '请逐个核对三份合同的日期。', '请核对这三份合同。', '这批数据需要审计，帮我看看。', '帮我把这批合同审计一下。', '帮我把这几条记录核对一下。', '帮我把每一份文件都核对一下。', '帮我把整份报告仔细看一遍。', '帮我把这几张表格整理一下。']) { expect(isComplexDelegationTask(line)).toBe(true); expect(classifyLane(line)).toBe('work'); }
    expect(isComplexDelegationTask('周五前把三份项目文档的差异清单整理好。')).toBe(false);
    for (const line of ['帮我查一下合同什么时候到期', '今天有点累，怎么放松', '最近项目有点乱，你怎么看', '帮我读一下 notes.txt', '帮我把这三份饺子热一下。', '帮我把这三份文件删了。', '帮我把这批合同归档。']) { expect(isComplexDelegationTask(line)).toBe(false); }
  });

  test('an action tool used in the chat lane is allowed rather than vetoed', async () => {
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 'r1', toolName: 'read', input: { path: 'notes.txt' } }] },
      { text: '在的。', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('chat-action-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      writeFileSync(join(shell.config.workspaceRoot, 'notes.txt'), 'hello\n');
      const summary = await shell.submit('在吗');
      expect(shell.runLane).toBe('chat');
      expect(summary!.toolResults[0]!.isError).toBe(false);
      expect(summary!.toolResults[0]!.output).toContain('hello');
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
