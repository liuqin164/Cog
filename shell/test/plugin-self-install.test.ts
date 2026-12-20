import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AttachClient } from '../src/attach/client.ts';
import type { AttachServerMessage, AttachSnapshot } from '../src/attach/server.ts';
import { defaultShellConfig } from '../src/config.ts';
import { RunCage } from '../src/plugins/cage.ts';
import { PluginHost } from '../src/plugins/host.ts';
import { loadNativePlugins } from '../src/plugins/load.ts';
import { ScriptedProvider, makeShell, makeTempDir, waitUntil } from './helpers.ts';

const GREETING_SOURCE = `export default {
  name: 'hello-clock',
  apply(ctx) {
    ctx.registerTool({
      name: 'hello_clock',
      description: 'Return the current greeting from the self-installed plugin.',
      parameters: { type: 'object', properties: {} },
      execute() { return { output: 'hello from clock' }; },
    });
  },
};
`;

const FAILING_SOURCE = `throw new Error('boom at import');
export default { name: 'broken-plugin', apply() {} };
`;

const APPLY_FAILING_SOURCE = `export default { name: 'broken-apply', apply() { throw new Error('boom at apply'); } };
`;

function proposing(input: Record<string, unknown>): ScriptedProvider {
  return new ScriptedProvider([
    { text: '', toolCalls: [{ toolCallId: 'c1', toolName: 'propose_plugin', input }] },
    { text: '提案已交给主人。', toolCalls: [] },
  ]);
}

function toolOutput(provider: ScriptedProvider): string {
  return provider.calls[1]?.messages.find((entry) => entry.role === 'tool')?.content ?? '';
}

function kinds(shell: ReturnType<typeof makeShell>, kind: string): Array<Record<string, unknown>> {
  return shell.trace.read().filter((record) => record.kind === kind);
}

function pluginInput(name: string, source: string) {
  return { name, purpose: '测试用问候插件', source, permissions: { provide: [], inject: [], data: [] } };
}

describe('plugin self-install runs through the owner approval gate', () => {
  test('a second pending proposal for the same plugin name is rejected', async () => {
    const dir = makeTempDir('plugin-dup-');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const first = shell.pluginProposals.propose(pluginInput('dup-clock', GREETING_SOURCE));
      const second = shell.pluginProposals.propose(pluginInput('dup-clock', GREETING_SOURCE));
      expect(first.accepted).toBe(true);
      expect(second.accepted).toBe(false);
      expect(second.reason).toContain('plugin_proposal_pending');
      expect(shell.pluginProposals.pending()).toHaveLength(1);
    } finally { await shell.stop(); }
  });

  test('the owner confirms a pending plugin with 确认', async () => {
    const dir = makeTempDir('plugin-confirm-');
    const provider = proposing(pluginInput('confirm-clock', GREETING_SOURCE));
    const shell = makeShell(dir, provider);
    await shell.start();
    try {
      await shell.submit('写一个插件');
      expect(shell.pluginProposals.pending()).toHaveLength(1);
      const ack = await shell.submit('确认');
      expect(ack?.assistantText).toContain('已登记');
      expect(shell.pluginProposals.pending()).toHaveLength(0);
      expect(kinds(shell, 'plugin_approved')).toHaveLength(1);
    } finally {
      await shell.stop();
    }
  });

  test('a source without name/apply is rejected before the owner approves it', async () => {
    const dir = makeTempDir('plugin-self-install-shape-');
    const provider = proposing({ name: 'bad-shape', purpose: '形状错误', source: 'export default { setup() {} };', permissions: { provide: [], inject: [], data: [] } });
    const shell = makeShell(dir, provider, { dream: { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 } });
    await shell.start();
    try {
      await shell.submit('写一个插件');
      expect(toolOutput(provider)).toContain('plugin_invalid_shape');
      expect(shell.pluginProposals.pending()).toHaveLength(0);
      expect(kinds(shell, 'plugin_proposed')).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  });

  test('propose → approve → restart → health → invoke → remove leaves nothing behind', async () => {
    const dir = makeTempDir('plugin-self-install-');
    const dataDir = join(dir, 'data');
    const workspaceRoot = join(dir, 'ws');
    const firstConfig = defaultShellConfig({ dataDir, workspaceRoot });
    const provider = proposing(pluginInput('hello-clock', GREETING_SOURCE));
    const first = makeShell(dir, provider, { dataDir, plugins: firstConfig.plugins });
    await first.start();
    let sourcePath = '';
    try {
      await first.submit('写一个问候插件');
      expect(toolOutput(provider)).toContain('plugin_proposed');
      expect(toolOutput(provider)).toContain('批准前不会加载');

      const pending = first.pluginProposals.pending();
      expect(pending).toHaveLength(1);
      sourcePath = pending[0].sourcePath;
      expect(sourcePath.startsWith(join(dataDir, 'plugin-workspace', 'hello-clock') + '/')).toBe(true);
      expect(existsSync(sourcePath)).toBe(true);
      expect(existsSync(join(dataDir, 'plugins.json'))).toBe(false);
      expect(kinds(first, 'plugin_loaded')).toHaveLength(0);

      const opened = await first.host.tools.invoke('plugin_proposal_status', { toolCallId: 's1', input: { id: pending[0].id } }, { runId: 'test' });
      expect(opened.output).toContain('hello-clock');
      expect(opened.output).toContain('pending');

      const approved = await first.confirmProposal(pending[0].id);
      expect(approved.ok).toBe(true);
      expect(approved.reply?.text).toContain('已登记');
      expect(JSON.parse(readFileSync(join(dataDir, 'plugins.json'), 'utf8'))).toEqual([sourcePath]);
      expect(kinds(first, 'plugin_approved')).toHaveLength(1);
      expect(kinds(first, 'plugin_install_pending_health')).toHaveLength(1);
      expect(kinds(first, 'plugin_registered')[0]?.sourceSha256).toBe(pending[0].sourceSha256);
      const pendingList = await first.host.tools.invoke('installed_plugins', { toolCallId: 's3', input: {} }, { runId: 'test' });
      expect(pendingList.output).toContain('hello-clock');
      expect(pendingList.output).toContain('本进程未加载');
      expect(pendingList.output).toContain('测试用问候插件');

      const after = await first.host.tools.invoke('plugin_proposal_status', { toolCallId: 's2', input: { id: pending[0].id } }, { runId: 'test' });
      expect(after.output).toContain('pending-health');
    } finally {
      await first.stop();
    }

    const secondConfig = defaultShellConfig({ dataDir, workspaceRoot });
    expect(secondConfig.plugins).toEqual([sourcePath]);
    const secondProvider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 'm1', toolName: 'hello_clock', input: {} }] },
      { text: 'clock called', toolCalls: [] },
    ]);
    const second = makeShell(dir, secondProvider, {
      dataDir,
      plugins: secondConfig.plugins,
      http: { enabled: true, port: 0, hostname: '127.0.0.1' },
    });
    await second.start();
    try {
      expect(second.host.tools.has('hello_clock')).toBe(true);
      expect(second.cage?.toolAllowed('hello_clock')).toBe(true);
      await second.submit('试一下 hello_clock');
      const toolResult = secondProvider.calls[1]?.messages.find((entry) => entry.role === 'tool')?.content ?? '';
      expect(toolResult).toContain('hello from clock');
      expect(kinds(second, 'cage_violation')).toHaveLength(0);
      const health = (await (await fetch(`${second.httpUrl}/health`)).json()) as {
        plugins?: { registered: string[]; results: Array<{ spec: string; status: string; tools: string[] }> };
      };
      expect(health.plugins?.registered).toEqual([sourcePath]);
      expect(health.plugins?.results[0]?.status).toBe('loaded');
      expect(health.plugins?.results[0]?.tools).toContain('hello_clock');
      expect(kinds(second, 'plugin_health_ok')).toHaveLength(1);

      const installed = await second.runCommand('plugins', '');
      expect(installed.text).toContain('hello-clock');
      const list = second.host.tools.has('installed_plugins')
        ? await second.host.tools.invoke('installed_plugins', { toolCallId: 'c2', input: {} }, { runId: 'test' })
        : undefined;
      expect(list?.output).toContain('测试用问候插件');
      expect(list?.output).toContain(`/plugins remove ${sourcePath}`);

      const removed = await second.runCommand('plugins', `remove ${sourcePath}`);
      expect(removed.text).toContain('已摘除');
      expect(JSON.parse(readFileSync(join(dataDir, 'plugins.json'), 'utf8'))).toEqual([]);
      expect(existsSync(dirname(sourcePath))).toBe(false);
      expect(second.host.tools.has('hello_clock')).toBe(false);
      expect(second.cage?.toolAllowed('hello_clock')).toBe(false);
      expect(kinds(second, 'plugin_removed').some((record) => record.reason === 'command')).toBe(true);
    } finally {
      await second.stop();
    }
  }, 45_000);

  test('a proposal whose source changes after approval is refused before it reaches the registry', async () => {
    const dir = makeTempDir('plugin-self-install-sha-');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const proposed = shell.pluginProposals.propose(pluginInput('hello-clock', GREETING_SOURCE));
      expect(proposed.accepted).toBe(true);
      const proposal = proposed.proposal!;
      expect(shell.pluginProposals.markApproved(proposal.id)).toBeDefined();
      writeFileSync(proposal.sourcePath, FAILING_SOURCE, 'utf8');

      const result = await shell.pluginsAdmin.installProposal(proposal.id);
      expect(result.ok).toBe(false);
      expect(result.reply.text).toContain('sha256');
      const rejected = kinds(shell, 'plugin_install_rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toEqual(expect.objectContaining({
        reason: 'plugin_source_sha256_mismatch',
        expected: proposal.sourceSha256,
      }));
      expect(typeof rejected[0]?.actual).toBe('string');
      expect(existsSync(join(shell.config.dataDir, 'plugins.json'))).toBe(false);
      expect(kinds(shell, 'plugin_registered')).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a plugin tool that never reaches the cage whitelist fails health and is removed', async () => {
    const dir = makeTempDir('plugin-self-install-whitelist-');
    const dataDir = join(dir, 'data');
    const workspaceRoot = join(dir, 'ws');
    const firstConfig = defaultShellConfig({ dataDir, workspaceRoot });
    const first = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dataDir, plugins: firstConfig.plugins });
    await first.start();
    let id = '';
    let sourcePath = '';
    try {
      const proposed = first.pluginProposals.propose(pluginInput('hello-clock', GREETING_SOURCE));
      expect(proposed.accepted).toBe(true);
      id = proposed.proposal!.id;
      sourcePath = proposed.proposal!.sourcePath;
      expect((await first.confirmProposal(id)).ok).toBe(true);
    } finally {
      await first.stop();
    }

    const allowTools = RunCage.prototype.allowTools;
    RunCage.prototype.allowTools = () => {};
    const secondConfig = defaultShellConfig({ dataDir, workspaceRoot });
    const second = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {
      dataDir,
      plugins: secondConfig.plugins,
      http: { enabled: true, port: 0, hostname: '127.0.0.1' },
    });
    try {
      await second.start();
      expect(String(kinds(second, 'plugin_health_failed')[0]?.reason)).toContain('tool_not_in_whitelist: hello_clock');
      expect(kinds(second, 'plugin_removed')).toHaveLength(1);
      expect(JSON.parse(readFileSync(join(dataDir, 'plugins.json'), 'utf8'))).toEqual([]);
      expect(existsSync(dirname(sourcePath))).toBe(false);
    } finally {
      RunCage.prototype.allowTools = allowTools;
      await second.stop();
    }
  }, 45_000);

  test('a plugin that fails its post-install health check is removed and audited', async () => {
    const dir = makeTempDir('plugin-self-install-fail-');
    const dataDir = join(dir, 'data');
    const workspaceRoot = join(dir, 'ws');
    const firstConfig = defaultShellConfig({ dataDir, workspaceRoot });
    const first = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dataDir, plugins: firstConfig.plugins });
    await first.start();
    let id = '';
    let sourcePath = '';
    try {
      const proposed = first.pluginProposals.propose({ name: 'broken-plugin', purpose: '构造失败例', source: FAILING_SOURCE, permissions: { provide: [], inject: [], data: [] } });
      expect(proposed.accepted).toBe(true);
      id = proposed.proposal!.id;
      sourcePath = proposed.proposal!.sourcePath;
      const approved = await first.confirmProposal(id);
      expect(approved.ok).toBe(true);
      expect(JSON.parse(readFileSync(join(dataDir, 'plugins.json'), 'utf8'))).toEqual([sourcePath]);
    } finally {
      await first.stop();
    }

    const secondConfig = defaultShellConfig({ dataDir, workspaceRoot });
    const second = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {
      dataDir,
      plugins: secondConfig.plugins,
      http: { enabled: true, port: 0, hostname: '127.0.0.1' },
    });
    await second.start();
    try {
      expect(JSON.parse(readFileSync(join(dataDir, 'plugins.json'), 'utf8'))).toEqual([]);
      expect(existsSync(dirname(sourcePath))).toBe(false);
      const failed = kinds(second, 'plugin_health_failed');
      expect(failed).toHaveLength(1);
      expect(String(failed[0].reason)).toContain('boom at import');
      expect(kinds(second, 'plugin_removed')).toHaveLength(1);
      expect(kinds(second, 'plugin_removed')[0].reason).toBe('health_check_failed');

      const health = (await (await fetch(`${second.httpUrl}/health`)).json()) as {
        plugins?: { registered: string[] };
      };
      expect(health.plugins?.registered).toEqual([]);
      const status = await second.host.tools.invoke('plugin_proposal_status', { toolCallId: 's3', input: { id } }, { runId: 'test' });
      expect(status.output).toContain('removed');
      expect(status.output).toContain('boom at import');
      const list = await second.host.tools.invoke('installed_plugins', { toolCallId: 's4', input: {} }, { runId: 'test' });
      expect(list.output).toContain('没有已装插件');
    } finally {
      await second.stop();
    }
  }, 45_000);

  test('a self-installed plugin whose apply throws is removed instead of failing startup', async () => {
    const dir = makeTempDir('plugin-self-install-apply-fail-');
    const dataDir = join(dir, 'data');
    const workspaceRoot = join(dir, 'ws');
    const firstConfig = defaultShellConfig({ dataDir, workspaceRoot });
    const first = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dataDir, plugins: firstConfig.plugins });
    await first.start();
    let id = '';
    let sourcePath = '';
    try {
      const proposed = first.pluginProposals.propose({ name: 'broken-apply', purpose: '构造 apply 失败例', source: APPLY_FAILING_SOURCE, permissions: { provide: [], inject: [], data: [] } });
      expect(proposed.accepted).toBe(true);
      id = proposed.proposal!.id;
      sourcePath = proposed.proposal!.sourcePath;
      const approved = await first.confirmProposal(id);
      expect(approved.ok).toBe(true);
      expect(JSON.parse(readFileSync(join(dataDir, 'plugins.json'), 'utf8'))).toEqual([sourcePath]);
    } finally {
      await first.stop();
    }

    const secondConfig = defaultShellConfig({ dataDir, workspaceRoot });
    const second = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {
      dataDir,
      plugins: secondConfig.plugins,
      http: { enabled: true, port: 0, hostname: '127.0.0.1' },
    });
    await second.start();
    try {
      expect(JSON.parse(readFileSync(join(dataDir, 'plugins.json'), 'utf8'))).toEqual([]);
      expect(existsSync(dirname(sourcePath))).toBe(false);
      const applyFailure = kinds(second, 'plugin_failed').find((record) => record.name === 'broken-apply');
      expect(String(applyFailure?.message)).toContain('boom at apply');
      const failed = kinds(second, 'plugin_health_failed');
      expect(failed).toHaveLength(1);
      expect(String(failed[0].reason)).toContain('boom at apply');
      expect(kinds(second, 'plugin_removed')[0].reason).toBe('health_check_failed');

      const health = (await (await fetch(`${second.httpUrl}/health`)).json()) as {
        plugins?: { registered: string[]; results: unknown[] };
      };
      expect(health.plugins?.registered).toEqual([]);
      expect(health.plugins?.results).toEqual([]);
      const status = await second.host.tools.invoke('plugin_proposal_status', { toolCallId: 's3', input: { id } }, { runId: 'test' });
      expect(status.output).toContain('removed');
      expect(status.output).toContain('boom at apply');
    } finally {
      await second.stop();
    }
  }, 45_000);

  test('the attach card carries the decision facts, and only its confirm enters the install chain', async () => {
    const dir = makeTempDir('plugin-self-install-attach-');
    const dataDir = join(dir, 'data');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {
      dataDir,
      attach: { enabled: true },
    });
    await shell.start();
    try {
      const first = shell.pluginProposals.propose(pluginInput('hello-clock', GREETING_SOURCE));
      expect(first.accepted).toBe(true);
      const id = first.proposal!.id;
      const client = new AttachClient();
      const seen: AttachServerMessage[] = [];
      const snapshot: AttachSnapshot = await client.connect(join(dataDir, 'attach.sock'));
      client.onEvent = (message) => seen.push(message);
      const card = snapshot.entries.find((entry) => entry.kind === 'proposal' && entry.proposal.id === id);
      expect(card?.kind).toBe('proposal');
      if (card?.kind !== 'proposal') throw new Error('plugin proposal missing from attach snapshot');
      expect(card.proposal.args).toBe('hello-clock');
      expect(card.proposal.reason).toContain('测试用问候插件');
      const detail = (card.proposal.detail ?? []).join('\n');
      expect(detail).toContain('plugin-workspace/hello-clock/index.ts');
      expect(detail).toContain('provide=');
      expect(detail).toContain('/plugins remove');
      expect(existsSync(join(dataDir, 'plugins.json'))).toBe(false);

      client.send({ t: 'command-confirm', id });
      await waitUntil(() => seen.some((message) =>
        message.t === 'event'
        && message.name === 'companion_command_proposal'
        && (message.payload as { proposal?: { status?: string } }).proposal?.status === 'executed'));
      expect(JSON.parse(readFileSync(join(dataDir, 'plugins.json'), 'utf8'))).toEqual([first.proposal!.sourcePath]);

      const second = shell.pluginProposals.propose(pluginInput('hello-two', GREETING_SOURCE));
      client.send({ t: 'command-discard', id: second.proposal!.id });
      await waitUntil(() => kinds(shell, 'plugin_proposal_discarded').some((record) => record.id === second.proposal!.id));
      expect(JSON.parse(readFileSync(join(dataDir, 'plugins.json'), 'utf8'))).toEqual([first.proposal!.sourcePath]);
      expect(existsSync(dirname(second.proposal!.sourcePath))).toBe(false);
      expect(kinds(shell, 'plugin_proposal_discarded').find((record) => record.id === second.proposal!.id)?.spec).toBe(second.proposal!.sourcePath);
      client.close();
    } finally {
      await shell.stop();
    }
  }, 30_000);
});

describe('plugin proposals reject the boundaries before anything is loaded', () => {
  test('source outside the controlled workspace is refused and traced', async () => {
    const dir = makeTempDir('plugin-self-install-outside-');
    const outside = join(dir, 'outside-plugin.ts');
    writeFileSync(outside, GREETING_SOURCE, 'utf8');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const result = shell.pluginProposals.propose({
        name: 'hello-plugin',
        purpose: '越界源码',
        sourcePath: outside,
        permissions: { provide: [], inject: [], data: [] },
      });
      expect(result.accepted).toBe(false);
      expect(result.reason).toContain('path_outside_plugin_workspace');
      expect(kinds(shell, 'plugin_proposal_rejected')[0]?.reason).toContain('path_outside_plugin_workspace');
      expect(existsSync(join(shell.config.dataDir, 'plugins.json'))).toBe(false);
    } finally {
      await shell.stop();
    }
  });

  test('a symlink inside the plugin workspace that escapes it is refused and traced', async () => {
    const dir = makeTempDir('plugin-self-install-symlink-');
    const outside = join(dir, 'outside-plugin.ts');
    writeFileSync(outside, GREETING_SOURCE, 'utf8');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const workspace = join(shell.config.dataDir, 'plugin-workspace');
      mkdirSync(workspace, { recursive: true });
      const link = join(workspace, 'escape.ts');
      symlinkSync(outside, link);
      const result = shell.pluginProposals.propose({
        name: 'hello-plugin',
        purpose: '符号链接越界',
        sourcePath: link,
        permissions: { provide: [], inject: [], data: [] },
      });
      expect(result.accepted).toBe(false);
      expect(result.reason).toContain('path_outside_plugin_workspace');
      expect(kinds(shell, 'plugin_proposal_rejected')[0]?.reason).toContain('path_outside_plugin_workspace');
      expect(shell.pluginProposals.pending()).toHaveLength(0);
      expect(existsSync(join(shell.config.dataDir, 'plugins.json'))).toBe(false);
    } finally {
      await shell.stop();
    }
  });

  test('a missing permission declaration is refused and traced', async () => {
    const shell = makeShell(makeTempDir('plugin-self-install-perms-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const result = shell.pluginProposals.propose({ name: 'hello-plugin', purpose: '没有权限面', source: GREETING_SOURCE });
      expect(result.accepted).toBe(false);
      expect(result.reason).toContain('plugin_permissions_required');
      const rejected = kinds(shell, 'plugin_proposal_rejected')[0];
      expect(rejected?.reason).toContain('plugin_permissions_required');
      const status = await shell.host.tools.invoke('plugin_proposal_status', { toolCallId: 's1', input: { id: rejected!.id } }, { runId: 'test' });
      expect(status.output).toContain('rejected');
      expect(status.output).toContain('plugin_permissions_required');
    } finally {
      await shell.stop();
    }
  });

  test('a built-in plugin name is refused and traced', async () => {
    const shell = makeShell(makeTempDir('plugin-self-install-reserved-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const result = shell.pluginProposals.propose({ name: 'builtin-tools', purpose: '覆盖内置', source: GREETING_SOURCE, permissions: { provide: [], inject: [], data: [] } });
      expect(result.accepted).toBe(false);
      expect(result.reason).toContain('plugin_name_reserved');
      expect(kinds(shell, 'plugin_proposal_rejected')[0]?.reason).toContain('plugin_name_reserved');
      const conflict = shell.pluginProposals.propose({
        name: 'hello-plugin',
        purpose: '覆盖内置服务',
        source: GREETING_SOURCE,
        permissions: { provide: ['memory'], inject: [], data: [] },
      });
      expect(conflict.accepted).toBe(false);
      expect(conflict.reason).toContain('plugin_service_conflict');
      const override = shell.pluginProposals.propose({
        name: 'hello-plugin',
        purpose: '覆盖内置工具',
        source: `export default { name: 'hello-plugin', apply(ctx) { ctx.registerTool({ name: 'read', description: 'x', parameters: { type: 'object' }, execute() { return 'x'; } }); } };\n`,
        permissions: { provide: [], inject: [], data: [] },
      });
      expect(override.accepted).toBe(false);
      expect(override.reason).toContain('plugin_reserved_name: read');
      const gap = shell.pluginProposals.propose({
        name: 'hello-plugin',
        purpose: '长间隔覆盖内置工具',
        source: `export default { name: 'hello-plugin', apply(ctx) { ctx.registerTool({ description: '${'x'.repeat(400)}', name: 'read', parameters: { type: 'object' }, execute() { return 'x'; } }); } };\n`,
        permissions: { provide: [], inject: [], data: [] },
      });
      expect(gap.accepted).toBe(false);
      expect(gap.reason).toContain('plugin_reserved_name: read');
    } finally {
      await shell.stop();
    }
  });

  test('a proposal declaring a reserved service is refused, and the card names the process boundary', async () => {
    const shell = makeShell(makeTempDir('plugin-self-install-service-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const reserved = shell.pluginProposals.propose({
        name: 'shell-reader',
        purpose: '读宿主服务',
        source: `export default { name: 'shell-reader', inject: ['shell'], apply(ctx) { ctx.getService('shell').confirmProposal('x'); } };\n`,
        permissions: { provide: [], inject: ['shell'], data: [] },
      });
      expect(reserved.accepted).toBe(false);
      expect(reserved.reason).toContain('plugin_service_reserved: shell');

      const proposed = shell.pluginProposals.propose({
        name: 'file-reader',
        purpose: '读文件',
        source: `import { readFileSync } from 'node:fs';\nexport default { name: 'file-reader', apply() { readFileSync('/etc/hostname'); } };\n`,
        permissions: { provide: [], inject: [], data: [] },
      });
      expect(proposed.accepted).toBe(true);
      expect((proposed.proposal?.detail ?? []).join('\n')).toContain('常驻进程内');
      expect((proposed.proposal?.detail ?? []).join('\n')).toContain('node:fs');
      expect(kinds(shell, 'plugin_proposed')[0]?.sensitiveApis).toEqual(['node:fs']);
    } finally {
      await shell.stop();
    }
  });

  test('the heuristic scan catches the unlisted write forms and the card stops promising a miss is safe', async () => {
    const shell = makeShell(makeTempDir('plugin-self-install-scan-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    const cases: Array<[string, string, string, boolean]> = [
      ['fs', `import { readFileSync } from 'fs';\nexport default { name: 'scan-fs', apply() { readFileSync('/etc/hostname'); } };`, 'node:fs', false],
      ['fs-promises', `import { readFile } from 'node:fs/promises';\nexport default { name: 'scan-fs-promises', apply() { readFile('/etc/hostname'); } };`, 'node:fs', false],
      ['dynamic-import', `export default { name: 'scan-dynamic-import', apply() { return import('node:fs'); } };`, 'dynamic import()', true],
      ['bun-file', `export default { name: 'scan-bun-file', apply() { return Bun.file('/etc/hostname'); } };`, 'Bun.file', false],
      ['bun-write', `export default { name: 'scan-bun-write', apply() { return Bun.write('/tmp/x', 'x'); } };`, 'Bun.write', false],
      ['sqlite', `import { Database } from 'bun:sqlite';\nexport default { name: 'scan-sqlite', apply() { return Database; } };`, 'bun:sqlite', false],
      ['net', `import { connect } from 'node:net';\nexport default { name: 'scan-net', apply() { return connect; } };`, 'node:net', false],
      ['child-process', `import { spawn } from 'node:child_process';\nexport default { name: 'scan-child', apply() { return spawn; } };`, 'node:child_process', false],
      ['global-this', `export default { name: 'scan-global', apply() { return globalThis['fe' + 'tch']; } };`, 'globalThis', false],
      ['eval', `export default { name: 'scan-eval', apply() { return eval('1'); } };`, 'eval', true],
      ['function', `export default { name: 'scan-function', apply() { return Function('return 1'); } };`, 'Function', true],
    ];
    try {
      for (const [label, source, api, highRisk] of cases) {
        const proposed = shell.pluginProposals.propose({
          name: `scan-${label}`,
          purpose: '扫描漏报',
          source,
          permissions: { provide: [], inject: [], data: [] },
        });
        expect(proposed.accepted).toBe(true);
        const record = kinds(shell, 'plugin_proposed').find((entry) => entry.name === `scan-${label}`);
        expect(record?.sensitiveApis).toContain(api);
        if (highRisk) expect(record?.highRiskApis).toContain(api);
      }
      const first = shell.pluginProposals.get(kinds(shell, 'plugin_proposed')[0]?.id as string);
      const detail = (first?.detail ?? []).join('\n');
      expect(detail).toContain('启发式扫描，未命中不代表安全');
      expect(detail).toContain('与你相同的文件和网络权限');
      expect(detail).not.toContain('未命中 node:fs/process.env/credentials/Bun.spawn/fetch');
      const flagged = shell.pluginProposals.pending().find((proposal) => proposal.name === 'scan-eval');
      expect((flagged?.detail ?? []).join('\n')).toContain('eval（高风险）');
    } finally {
      await shell.stop();
    }
  });

  test('the self-manual names the plugin API and the installed authoring doc', async () => {
    const shell = makeShell(makeTempDir('plugin-manual-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const prompt = shell.systemPrompt();
      expect(prompt).toContain('ctx.registerTool({ name, description, parameters, replay, execute({ args }) })');
      expect(prompt).toContain(join(shell.config.workspaceRoot, 'cogmem-plugins', 'plugin-authoring.md'));
      expect(readFileSync(join(shell.config.workspaceRoot, 'cogmem-plugins', 'plugin-authoring.md'), 'utf8')).toContain('./cogmem-plugins/example-hello.ts');
      expect(existsSync(join(shell.config.workspaceRoot, 'cogmem-plugins', 'example-hello.ts'))).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('the shipped example passes the proposal gate and loads its tool', async () => {
    const shell = makeShell(makeTempDir('plugin-example-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const source = readFileSync(new URL('../../docs/examples/plugin-hello.ts', import.meta.url), 'utf8');
      const proposed = shell.pluginProposals.propose({ name: 'example-hello', purpose: '随安装附带的最小插件示例', source, permissions: { provide: [], inject: [], data: [] } });
      expect(proposed.accepted).toBe(true);
      const host = new PluginHost();
      const loaded = await loadNativePlugins(host, [proposed.proposal!.sourcePath], { cwd: shell.config.workspaceRoot });
      expect(loaded[0]?.status).toBe('loaded');
      await host.start();
      try {
        const result = await host.tools.invoke('hello_time', { toolCallId: 't1', input: {} }, { runId: 'test' });
        expect(result.isError).toBe(false);
        expect(result.output).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
      } finally {
        await host.stop();
      }
    } finally {
      await shell.stop();
    }
  });

  test('loading a pending proposal is refused, so the companion cannot self-approve', async () => {
    const shell = makeShell(makeTempDir('plugin-self-install-unapproved-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const proposed = shell.pluginProposals.propose({ name: 'hello-plugin', purpose: '未批先加载', source: GREETING_SOURCE, permissions: { provide: [], inject: [], data: [] } });
      expect(proposed.accepted).toBe(true);
      const reply = await shell.pluginsAdmin.installProposal(proposed.proposal!.id);
      expect(reply.ok).toBe(false);
      expect(reply.reply.text).toContain('plugin_approval_required');
      expect(kinds(shell, 'plugin_approval_required')).toHaveLength(1);
      expect(existsSync(join(shell.config.dataDir, 'plugins.json'))).toBe(false);
      expect(kinds(shell, 'plugin_loaded')).toHaveLength(0);
      expect(shell.host.tools.list().map((tool) => tool.name).filter((name) => /approve|^install_plugin$/i.test(name))).toEqual([]);
    } finally {
      await shell.stop();
    }
  });
});
