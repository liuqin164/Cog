import { describe, expect, test } from 'bun:test';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

describe('shell wiring', () => {
  test('a named workspace that does not exist yet is created before the tools run', async () => {
    const dir = makeTempDir();
    const workspace = join(dir, 'workspace-not-yet-created');
    const provider = new ScriptedProvider([
      { text: '先看一下。', toolCalls: [{ toolCallId: 'c1', toolName: 'bash', input: { command: 'echo workspace-ok' } }] },
      { text: '看完了。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { workspaceRoot: workspace });
    await shell.start();
    try {
      expect(existsSync(workspace)).toBe(true);
      await shell.submit('跑一下');
      const toolMessage = (provider.calls[1]?.messages ?? []).find((message) => message.role === 'tool');
      expect(toolMessage?.content).toContain('workspace-ok');
      expect(toolMessage?.isError).toBe(false);
    } finally {
      await shell.stop();
    }
  });
  test('a workspace removed mid-run is recreated before the next bash call', async () => {
    const dir = makeTempDir();
    const workspace = join(dir, 'workspace-deleted-mid-run');
    const provider = new ScriptedProvider([
      { text: '跑一下。', toolCalls: [{ toolCallId: 'c1', toolName: 'bash', input: { command: 'pwd' } }] },
      { text: '跑完了。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { workspaceRoot: workspace });
    await shell.start();
    try {
      rmSync(workspace, { recursive: true, force: true });
      await shell.submit('跑一下');
      const toolMessage = (provider.calls[1]?.messages ?? []).find((message) => message.role === 'tool');
      expect(toolMessage?.isError).toBe(false);
      expect(toolMessage?.content).toContain(workspace);
      expect(existsSync(workspace)).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('a workspace path that is a file is refused with a named error', async () => {
    const dir = makeTempDir();
    const workspace = join(dir, 'workspace-is-a-file');
    writeFileSync(workspace, 'not a directory\n');
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'x', toolCalls: [] }]), { workspaceRoot: workspace });
    await expect(shell.start()).rejects.toThrow(/workspace_path_is_file/);
  });

  test('transitions reach the plugin bus, the companion plugins are services, and WAKING injects the time block', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'x', toolCalls: [] }]));
    const transitions: Array<{ from: string; to: string; trigger: string }> = [];
    shell.host.bus.on('companion_transition', (record: { from: string; to: string; trigger: string }) => {
      transitions.push(record);
    });
    await shell.start();
    try {
      expect(transitions.map((record) => `${record.from}->${record.to}:${record.trigger}`)).toEqual([
        'DORMANT->WAKING:boot',
        'WAKING->IDLE:context_injected',
      ]);
      for (const service of ['clock', 'model', 'cage', 'builtinTools', 'capture', 'dream', 'emergence']) {
        expect(shell.host.hasService(service)).toBe(true);
      }
      expect(shell.host.tools.has('memory')).toBe(true);
      expect(shell.trace.read().some((record) => record.kind === 'time_context_injected' && String(record.block).includes('<time-context>'))).toBe(true);
      expect(shell.systemPrompt()).toContain('<time-context>');
    } finally {
      await shell.stop();
    }
  });

  test('a settle handler still sees RUNNING, and submit returns only after IDLE', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const seen: Array<{ state: string; aborted: boolean }> = [];
      shell.host.bus.on('agent_settled', (payload: { aborted?: boolean }) => {
        seen.push({ state: shell.state, aborted: payload.aborted === true });
      });
      await shell.submit('hello');
      // The boundary is settled, not end: the run is still RUNNING while its settle handler runs.
      expect(seen).toEqual([{ state: 'RUNNING', aborted: false }]);
      expect(shell.state).toBe('IDLE');
    } finally {
      await shell.stop();
    }
  });

  test('agent_end failing still reaches agent_settled and the machine leaves RUNNING', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]));
    await shell.start();
    try {
      const settled: string[] = [];
      shell.host.bus.on('agent_end', () => {
        throw new Error('ledger down');
      });
      shell.host.bus.on('agent_settled', () => {
        settled.push(shell.state);
      });
      const summary = await shell.submit('hello');
      expect(summary!.stopReason).toBe('run_error');
      expect(summary!.error).toContain('agent_end_hook_failed');
      expect(settled).toEqual(['RUNNING']);
      expect(shell.state).toBe('IDLE');
    } finally {
      await shell.stop();
    }
  });

  test('a model timeout calls the provider once and says so on both faces', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      () => {
        throw new Error('TimeoutError: The operation timed out.');
      },
    ]);
    const shell = makeShell(dir, provider);
    const notices: string[] = [];
    const printed: string[] = [];
    shell.host.bus.on('companion_notice', (event: { text?: string }) => notices.push(String(event.text)));
    shell.host.bus.on('terminal_print', (event: { text?: string }) => printed.push(String(event.text)));
    await shell.start();
    try {
      const summary = await shell.submit('hello');
      expect(provider.calls).toHaveLength(1);
      expect(summary!.stopReason).toBe('run_error');
      expect(summary!.error).toContain('model_timeout');
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain('模型超时');
      expect(notices[0]).toContain('120 秒');
      expect(notices[0]).toContain('The operation timed out.');
      expect(printed).toEqual([`${notices[0]}\n`]);
      expect(shell.state).toBe('IDLE');
    } finally {
      await shell.stop();
    }
  });

  test('a restart keeps the day and the last topic, and the next turn recalls the earlier one', async () => {
    const dir = makeTempDir();
    const first = makeShell(dir, new ScriptedProvider([{ text: '记下了。', toolCalls: [] }]));
    await first.start();
    await first.backend.rememberTurnWithResult({
      agentId: first.config.agentId,
      projectId: first.config.projectId,
      sessionId: 'seeded-elsewhere',
      turnId: 'continuity-seed',
      userText: '我常去街角那家蓝色遮阳篷的面包店买可颂',
      assistantText: '记下了：蓝色遮阳篷的面包店。',
      ingestMode: 'immediate_compile',
    });
    await first.submit('记一下：蓝色遮阳篷那家面包店');
    expect(first.machine.runtime.lastInteractionAt).toBeGreaterThan(0);
    await first.stop();
    expect(first.state).toBe('DORMANT');

    // A new process on the same data dir and database: this is what "会话恢复" is for a resident shell.
    const provider = new ScriptedProvider([{ text: '就是你上次说的那家。', toolCalls: [] }]);
    const second = makeShell(dir, provider);
    await second.start();
    try {
      expect(second.state).toBe('IDLE');
      // The runtime half of continuity survives: the last interaction time is still there for the emergence check.
      expect(second.machine.runtime.lastInteractionAt).toBeGreaterThan(0);
      // A clean restart boots; it is not a kill recovery.
      expect(second.trace.read().some((record) => record.kind === 'recovery')).toBe(false);

      await second.submit('我刚才说的那家店有什么特征？');
      const firstPrompt = provider.calls[0].messages.map((message) => message.content).join('\n');
      // The memory half: recall from the same database brings the earlier turn back into the prompt.
      expect(firstPrompt).toContain('<COGMEM_RECALL_CONTEXT');
      expect(firstPrompt).toContain('蓝色遮阳篷');
      expect(second.state).toBe('IDLE');
      expect(second.trace.read().some((record) => record.kind === 'illegal_transition')).toBe(false);
    } finally {
      await second.stop();
    }
  }, 30_000);
});
