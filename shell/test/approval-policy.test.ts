import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isReadOnlyCommand, parseApprovalSwitch, requiresCommandApproval } from '../src/approvals.ts';
import { ScriptedProvider, makeShell, makeTempDir, recordEvents } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };

function offering(command: string, args = '', reason = '测试'): ScriptedProvider {
  return new ScriptedProvider([
    { text: '', toolCalls: [{ toolCallId: 'c1', toolName: 'propose_command', input: { command, args, reason } }] },
    { text: '好了。', toolCalls: [] },
  ]);
}

describe('approval policy', () => {
  test('read-only commands never need approval, in either mode', () => {
    expect(isReadOnlyCommand('status')).toBe(true);
    expect(isReadOnlyCommand('/status')).toBe(true);
    expect(isReadOnlyCommand('status', 'budget on')).toBe(false);
    expect(isReadOnlyCommand('context')).toBe(true);
    expect(isReadOnlyCommand('help')).toBe(true);
    expect(isReadOnlyCommand('soul')).toBe(true);
    expect(isReadOnlyCommand('soul', 'rename 小虾')).toBe(false);
    expect(isReadOnlyCommand('model')).toBe(true);
    expect(isReadOnlyCommand('model', 'fast')).toBe(false);
    expect(isReadOnlyCommand('commitments')).toBe(true);
    expect(isReadOnlyCommand('commitments', 'page 1')).toBe(true);
    expect(isReadOnlyCommand('commitments', 'cancel foo')).toBe(false);
    expect(isReadOnlyCommand('commitments', '2026-12-20T10:00:00Z foo')).toBe(false);
    expect(isReadOnlyCommand('pause')).toBe(false);
    expect(requiresCommandApproval('pause', '', 'free')).toBe(false);
    expect(requiresCommandApproval('status', '', 'ask')).toBe(false);
    expect(requiresCommandApproval('pause', '', 'ask')).toBe(true);
  });

  test('natural one-sentence switches read free and ask', () => {
    expect(parseApprovalSwitch('关掉其余全部批准')).toBe('free');
    expect(parseApprovalSwitch('不用批准了')).toBe('free');
    expect(parseApprovalSwitch('以后直接做')).toBe('free');
    expect(parseApprovalSwitch('打开批准')).toBe('ask');
    expect(parseApprovalSwitch('以后操作前先问我')).toBe('ask');
    expect(parseApprovalSwitch('今天天气怎么样')).toBeNull();
  });

  test('default free mode executes an owner status request directly with no card and no token or path noise', async () => {
    const provider = offering('status', '', '查看状态');
    const shell = makeShell(makeTempDir('approval-free-status-'), provider, { dream: NO_DREAM });
    const events = recordEvents(shell.host.bus, ['companion_command_proposal']);
    await shell.start();
    try {
      expect(shell.approvalMode()).toBe('free');
      await shell.submit('看一下你现在状态');
      expect(shell.currentProposals()).toHaveLength(0);
      expect(events.filter((event) => event.payload?.proposal?.status === 'pending')).toHaveLength(0);
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'command_auto_executed', command: 'status', ok: true }));
      const toolMessage = provider.calls[1]?.messages.find((message) => message.role === 'tool')?.content ?? '';
      expect(toolMessage).toContain('bash');
      expect(toolMessage).not.toContain(' token');
      expect(toolMessage).not.toContain('数据库');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('default free mode executes a mutating owner action directly', async () => {
    const provider = offering('pause', '', '主人累了');
    const shell = makeShell(makeTempDir('approval-free-pause-'), provider, { dream: NO_DREAM });
    const events = recordEvents(shell.host.bus, ['companion_command_proposal']);
    await shell.start();
    try {
      await shell.submit('我累了');
      expect(shell.capturePaused).toBe(true);
      expect(shell.currentProposals()).toHaveLength(0);
      expect(events).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('ask mode still executes read-only commands directly and asks only for the rest', async () => {
    const readProvider = offering('status', '', '查看状态');
    const readShell = makeShell(makeTempDir('approval-ask-read-'), readProvider, { dream: NO_DREAM });
    await readShell.start();
    try {
      await readShell.runCommand('approvals', 'on');
      expect(readShell.approvalMode()).toBe('ask');
      await readShell.submit('看一下状态');
      expect(readShell.currentProposals()).toHaveLength(0);
      expect(readShell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'command_auto_executed', command: 'status', ok: true }));
    } finally {
      await readShell.stop();
    }

    const pauseProvider = offering('pause', '', '主人累了');
    const pauseShell = makeShell(makeTempDir('approval-ask-pause-'), pauseProvider, { dream: NO_DREAM });
    const events = recordEvents(pauseShell.host.bus, ['companion_command_proposal']);
    await pauseShell.start();
    try {
      await pauseShell.runCommand('approvals', 'on');
      await pauseShell.submit('我累了');
      expect(pauseShell.currentProposals()).toHaveLength(1);
      expect(events.some((event) => event.payload?.proposal?.status === 'pending')).toBe(true);
      expect(pauseShell.capturePaused).toBe(false);
      expect((await pauseShell.confirmProposal(pauseShell.currentProposals()[0]!.id)).ok).toBe(true);
      expect(pauseShell.capturePaused).toBe(true);
    } finally {
      await pauseShell.stop();
    }
  }, 30_000);

  test('one sentence turns the remaining approvals off, persists free mode, and the switch command works both ways', async () => {
    const provider = offering('pause', '', '主人累了');
    const shell = makeShell(makeTempDir('approval-switch-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.runCommand('approvals', 'on');
      const switched = await shell.submit('关掉其余全部批准');
      expect(switched?.assistantText).toContain('之后直接做');
      expect(shell.approvalMode()).toBe('free');
      expect((JSON.parse(readFileSync(join(shell.config.dataDir, 'approvals.json'), 'utf8')) as { mode: string }).mode).toBe('free');
      await shell.submit('我累了');
      expect(shell.capturePaused).toBe(true);
      expect(shell.currentProposals()).toHaveLength(0);

      await shell.runCommand('approvals', 'on');
      expect(shell.approvalMode()).toBe('ask');
      expect((JSON.parse(readFileSync(join(shell.config.dataDir, 'approvals.json'), 'utf8')) as { mode: string }).mode).toBe('ask');
      await shell.runCommand('approvals', 'off');
      expect(shell.approvalMode()).toBe('free');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('red lines stay gated in free mode: plugin, soul and credentials still wait for the host surface', async () => {
    const pluginSource = `export default { name: 'hello-clock', apply() {} };`;
    const pluginProvider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 'p1', toolName: 'propose_plugin', input: { name: 'hello-clock', purpose: '测试', source: pluginSource, permissions: { provide: [], inject: [], data: [] } } }] },
      { text: '已提案。', toolCalls: [] },
    ]);
    const pluginShell = makeShell(makeTempDir('approval-redline-plugin-'), pluginProvider, { dream: NO_DREAM });
    await pluginShell.start();
    try {
      await pluginShell.submit('写一个插件');
      expect(pluginShell.pluginProposals.pending()).toHaveLength(1);
      expect(pluginProvider.calls[1]?.messages.find((message) => message.role === 'tool')?.content).toContain('等待主人批准');
      expect(pluginShell.trace.read().some((record) => record.kind === 'plugin_approved')).toBe(false);
    } finally {
      await pluginShell.stop();
    }

    const original = 'soul v0：先做自己。\n';
    const soulProvider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 's1', toolName: 'propose_soul_edit', input: { content: 'soul v1：短一点。\n', reason: '主人要求', sourceRefs: ['evt-1'], counterexample: '主人也说过喜欢长版本。' } }] },
      { text: '草稿好了。', toolCalls: [] },
    ]);
    const soulShell = makeShell(makeTempDir('approval-redline-soul-'), soulProvider, { dream: NO_DREAM });
    await soulShell.start();
    try {
      soulShell.kernel.soul.ensureDefault(soulShell.config.agentId, original);
      await soulShell.submit('soul 短一点');
      expect(soulShell.backend.soul().current?.content).toBe(original);
      expect(soulShell.backend.soul().proposal?.content).toBe('soul v1：短一点。\n');
      expect(soulShell.backend.soul().versions.map((version) => version.version)).toEqual([0]);
    } finally {
      await soulShell.stop();
    }

    const credentialShell = makeShell(makeTempDir('approval-redline-credential-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dream: NO_DREAM });
    await credentialShell.start();
    try {
      const pending = credentialShell.credentials.requestForOwner({
        service: 'demo-api',
        purpose: '测试',
        fields: [{ name: 'token', secret: true }],
        allowedOrigins: ['https://example.com'],
      });
      expect(credentialShell.credentials.pending()).toHaveLength(1);
      expect(credentialShell.currentProposals()).toHaveLength(1);
      const id = credentialShell.credentials.pending()[0]!.id;
      credentialShell.credentials.cancel(id, 'web');
      expect((await pending).outcome).toBe('cancelled');
    } finally {
      await credentialShell.stop();
    }
  }, 30_000);
});
