import { describe, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { settingsView } from '../src/settings.ts';
import { DEFAULT_PROACTIVITY_LEVEL, PROACTIVITY_LEVELS } from '../src/proactivity.ts';
import { RouteStore } from '../src/model/routes.ts';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const SNAPSHOT = {
  approvalMode: 'free',
  petMode: false,
  proactivityLevel: DEFAULT_PROACTIVITY_LEVEL,
  runBudgetEnabled: true,
  quiet: { startHour: 23, endHour: 7 },
  dream: { windowStartHour: 2, windowEndHour: 5 },
  model: 'auto/deepseek-v4.1-flash',
  embeddingModel: 'bge-base-zh-v1.5',
};

function toolOutput(provider: ScriptedProvider): string {
  const message = provider.calls[1]?.messages.find((entry) => entry.role === 'tool');
  return message?.content ?? '';
}

function proposing(command: string, args = ''): ScriptedProvider {
  return new ScriptedProvider([
    { text: '', toolCalls: [{ toolCallId: 'c1', toolName: 'propose_command', input: { command, args, reason: '查看或改设置' } }] },
    { text: '好了。', toolCalls: [] },
  ]);
}

async function shellWithRoutes() {
  const dir = makeTempDir();
  mkdirSync(join(dir, 'data'), { recursive: true });
  const store = new RouteStore(join(dir, 'data', 'routes.json')).load();
  store.add({ name: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-route-test', model: 'deepseek-chat' });
  const shell = makeShell(dir, undefined);
  await shell.start();
  return shell;
}

describe('settings view answers from the live schema', () => {
  test('current values and shipped defaults come out of the config, not a prompt copy', () => {
    const entries = settingsView(SNAPSHOT);
    const byKey = new Map(entries.map((entry) => [entry.key, entry]));
    expect(byKey.get('proactivityLevel')?.value).toBe(`${PROACTIVITY_LEVELS[DEFAULT_PROACTIVITY_LEVEL]!.name}（${DEFAULT_PROACTIVITY_LEVEL}）`);
    expect(byKey.get('proactivityLevel')?.defaultValue).toBe(byKey.get('proactivityLevel')?.value);
    expect(byKey.get('proactivityLevel')?.command).toBe('/proactivity <0-4>');
    expect(byKey.get('runBudgetEnabled')?.command).toBe('/status budget on|off');
    expect(byKey.get('model')?.command).toBe('/model <名称>');
    expect(byKey.get('approvalMode')?.value).toBe('自由执行');
    expect(byKey.get('approvalMode')?.command).toBeUndefined();
    expect(byKey.get('petMode')?.value).toBe('机器人');
    expect(byKey.get('petMode')?.command).toBeUndefined();
    expect(byKey.get('quietWindow')?.value).toBe('23:00-07:00');
    expect(byKey.get('dreamWindow')?.value).toBe('02:00-05:00');
    for (const entry of entries) expect(entry.doc).not.toBe('');
    expect(byKey.get('proactivityLevel')?.doc).toContain('proactivityLevel');
    expect(byKey.get('petMode')?.doc).toContain('/pet on|off');
  });
});

describe('settings through the existing command and proposal paths', () => {
  test('three real questions are answered from the running config', async () => {
    const provider = proposing('settings');
    const shell = makeShell(makeTempDir(), provider);
    await shell.start();
    try {
      await shell.submit('主动性现在多少？批准策略默认是什么？宠物模式是开着的吗？');
      const output = toolOutput(provider);
      expect(output).toContain(`proactivityLevel（主动性档位）：现在 ${PROACTIVITY_LEVELS[shell.config.proactivityLevel]!.name}（${shell.config.proactivityLevel}）`);
      expect(output).toContain(`approvalMode（批准策略）：现在 ${shell.config.approvalMode === 'ask' ? '非只读先询问' : '自由执行'}；默认 自由执行`);
      expect(output).toContain(`petMode（宠物模式）：现在 ${shell.config.petMode ? '宠物' : '机器人'}；默认 机器人`);
      expect(output).toContain('说明书：');
      expect(output).not.toContain('待确认');
    } finally {
      await shell.stop();
    }
  });

  test('a safe change waits for the owner: confirm writes, cancel writes nothing', async () => {
    const provider = proposing('proactivity', '粘人');
    const shell = makeShell(makeTempDir(), provider);
    await shell.start();
    try {
      await shell.submit('帮我改主动性为粘人');
      expect(toolOutput(provider)).toContain('proposal_offered: /proactivity 粘人');
      expect(shell.config.proactivityLevel).toBe(DEFAULT_PROACTIVITY_LEVEL);
      const proposal = shell.currentProposals()[0]!;
      expect(proposal.command).toBe('proactivity');
      expect(await shell.confirmProposal(proposal.id)).toMatchObject({ ok: true });
      expect(shell.config.proactivityLevel).toBe(4);
      expect(shell.proactivity.level).toBe(4);
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'proactivity_level_switch', level: 4 }));

      const cancelled = shell.proposals.propose({ command: 'status', args: 'budget off', reason: '设置问答：把运行预算笼关掉' });
      expect(cancelled.accepted).toBe(true);
      shell.discardProposal(cancelled.proposal.id);
      expect(shell.config.runBudgetEnabled).toBe(true);
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'command_proposal_discarded' }));
    } finally {
      await shell.stop();
    }
  });

  test('a model route switch waits for the owner: unconfirmed and cancelled change nothing, confirmed switches', async () => {
    const shell = await shellWithRoutes();
    try {
      const before = shell.currentStatus().model;
      expect(shell.modelRoutes()).toHaveLength(2);
      const offered = await shell.proposals.offer({ command: 'model', args: 'deepseek', reason: '换个更快的模型' });
      expect(offered.autoExecuted).toBeUndefined();
      expect(offered.created).toBe(true);
      expect(shell.currentStatus().model).toBe(before);
      shell.discardProposal(offered.proposal.id);
      expect(shell.currentStatus().model).toBe(before);
      expect(shell.trace.read().some((record) => record.kind === 'command_auto_executed' && record.command === 'model')).toBe(false);

      const again = await shell.proposals.offer({ command: 'model', args: 'deepseek', reason: '换个更快的模型' });
      expect(again.created).toBe(true);
      const confirmed = await shell.confirmProposal(again.proposal.id);
      expect(confirmed.ok).toBe(true);
      expect(confirmed.reply?.text).toContain('已切到路线「deepseek」');
      expect(shell.currentStatus().model).toBe('deepseek/deepseek-chat');
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'command_proposal_confirmed', command: 'model', args: 'deepseek' }));
    } finally {
      await shell.stop();
    }
  });

  test('complex or dangerous settings are marked explain-only', async () => {
    const provider = proposing('settings', 'quietWindow');
    const shell = makeShell(makeTempDir(), provider);
    await shell.start();
    try {
      await shell.submit('勿扰窗怎么改？');
      const output = toolOutput(provider);
      expect(output).toContain('quietWindow');
      expect(output).toContain('只能讲，不能在对话里改');
      expect(shell.currentProposals()).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  });
});
