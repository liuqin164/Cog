import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { AttachClient } from '../src/attach/client.ts';
import type { AttachServerMessage, AttachSnapshot } from '../src/attach/server.ts';
import { availableCoreCommand } from '../src/commands.ts';
import {
  CommandProposals,
  MAX_SETTLED_PROPOSALS,
  PROPOSABLE_COMMANDS,
  SETTLED_PROPOSAL_TTL_MS,
  executeProposal,
  isProposableCommand,
  type CommandProposal,
  type ProposalConfirmation,
} from '../src/proposals.ts';
import { TuiView, flattenEntry, type TranscriptEntry } from '../src/tui/view.ts';
import { defaultRenderEnv } from '../src/tui/frame.ts';
import { paletteCommands } from '../src/tui/commands.ts';
import { ScriptedProvider, makeShell, makeTempDir, recordEvents } from './helpers.ts';

const NO_DREAM = { windowStartHour: 0, windowEndHour: 1, runKernelNight: false, maxEpisodes: 5 };

function offering(command: string, reason: string, args = ''): ScriptedProvider {
  return new ScriptedProvider([
    { text: '', toolCalls: [{ toolCallId: 'c1', toolName: 'propose_command', input: { command, args, reason } }] },
    { text: '我把这个命令递给你。', toolCalls: [] },
  ]);
}

function proposalsIn(view: TuiView): Array<Extract<TranscriptEntry, { kind: 'proposal' }>> {
  return view.entries.filter((entry): entry is Extract<TranscriptEntry, { kind: 'proposal' }> => entry.kind === 'proposal');
}

function rendered(entry: TranscriptEntry, width = 80): string {
  return flattenEntry(entry, width, defaultRenderEnv({ TERM: 'dumb', LANG: 'C' } as NodeJS.ProcessEnv))
    .map((row) => row.map((segment) => segment.text).join(''))
    .join('\n');
}

function traceKinds(shell: ReturnType<typeof makeShell>, kind: string): Array<Record<string, unknown>> {
  return shell.trace.read().filter((record) => record.kind === kind);
}

describe('an agent-offered command is an executable element, not a message', () => {
  test('a /pause offer renders as a proposal; only the confirmation pauses; a second confirm is refused', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, offering('pause', '你刚说今天很累'), { dream: NO_DREAM });
    const events = recordEvents(shell.host.bus, ['companion_command_proposal']);
    await shell.start();
    try {
      await shell.runCommand('approvals', 'on');
      await shell.submit('我累了');

      // The offer exists, is pending, and has not run anything.
      const pending = shell.currentProposals();
      expect(pending).toHaveLength(1);
      expect(pending[0].command).toBe('pause');
      expect(pending[0].reason).toBe('你刚说今天很累');
      expect(shell.capturePaused).toBe(false);
      const proposalId = pending[0].id;

      // It reaches the view as its own entry kind (the receipt family), not as assistant text.
      const view = new TuiView();
      for (const event of events) view.applyEvent({ name: event.name, payload: event.payload });
      const element = proposalsIn(view);
      expect(element).toHaveLength(1);
      expect(view.pendingProposal()?.proposal.id).toBe(proposalId);
      const text = rendered(element[0]);
      expect(text).toContain('提议 /pause');
      expect(text).toContain('你刚说今天很累');
      expect(text).toContain('Enter 执行');
      expect(text).toContain('尚未执行');
      // The assistant said nothing about a command in its own message; the offer is not a message.
      expect(view.entries.some((entry) => entry.kind === 'assistant' && entry.text.includes('/pause'))).toBe(false);

      // The confirmation is the only thing that runs it, and it runs through the same dispatch.
      const confirmed = await shell.confirmProposal(proposalId);
      expect(confirmed.ok).toBe(true);
      expect(shell.capturePaused).toBe(true);
      expect(traceKinds(shell, 'command_proposal_confirmed')).toHaveLength(1);
      expect(traceKinds(shell, 'command_proposal_executed')).toHaveLength(1);
      expect(traceKinds(shell, 'capture_paused_command')).toHaveLength(1);

      // One-shot: the same proposal cannot run a second time.
      const again = await shell.confirmProposal(proposalId);
      expect(again.ok).toBe(false);
      expect(again.reason).toBe('proposal_not_pending: executed');
      expect(traceKinds(shell, 'capture_paused_command')).toHaveLength(1);
      expect(traceKinds(shell, 'command_proposal_executed')).toHaveLength(1);

      // The element now reads as a settled receipt with the command's own answer.
      view.applyEvent({ name: 'companion_command_proposal', payload: { proposal: again.proposal } });
      expect(rendered(proposalsIn(view)[0])).toContain('已执行');
    } finally {
      await shell.stop();
    }
  });

  test('discarding an offer does nothing and can never be confirmed afterwards', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, offering('pause', '随便提一句'), { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.runCommand('approvals', 'on');
      await shell.submit('好');
      const id = shell.currentProposals()[0].id;
      const discarded = shell.discardProposal(id);
      expect(discarded?.status).toBe('discarded');
      expect(shell.capturePaused).toBe(false);
      expect(traceKinds(shell, 'command_proposal_discarded')).toHaveLength(1);

      const refused = await shell.confirmProposal(id);
      expect(refused.ok).toBe(false);
      expect(refused.reason).toBe('proposal_not_pending: discarded');
      expect(shell.capturePaused).toBe(false);
      expect(traceKinds(shell, 'capture_paused_command')).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  });
});

describe('a duplicate offer is reused and a delivered result is remembered', () => {
  test('an identical pending offer is returned instead of stacked, and the tool result says so', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      {
        text: '',
        toolCalls: [
          { toolCallId: 'dup-1', toolName: 'propose_command', input: { command: 'pause', args: '', reason: '先递一次' } },
          { toolCallId: 'dup-2', toolName: 'propose_command', input: { command: '/pause', args: '', reason: '再递一次' } },
        ],
      },
      { text: '只递了一次。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.runCommand('approvals', 'on');
      await shell.submit('我累了');
      const pending = shell.currentProposals();
      expect(pending).toHaveLength(1);
      const results = provider.calls.at(-1)!.messages.filter((message) => message.role === 'tool');
      expect(results.find((message) => message.toolCallId === 'dup-1')?.content).toContain('proposal_offered');
      const second = results.find((message) => message.toolCallId === 'dup-2')?.content ?? '';
      expect(second).toContain('proposal_already_pending');
      expect(second).toContain(pending[0]!.id);
      expect(traceKinds(shell, 'command_proposed')).toHaveLength(1);
      expect(traceKinds(shell, 'command_proposal_reused')).toHaveLength(1);
    } finally {
      await shell.stop();
    }
  });

  test('a confirmed command result is the companion’s own turn and reaches the next request', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: '我把用法递给你。', toolCalls: [] },
      { text: '刚才那份用法我看到了。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('怎么用？');
      const proposal = shell.proposals.propose({ command: 'help', args: '', reason: '给你看用法' });
      const confirmed = await shell.confirmProposal(proposal.proposal.id);
      expect(confirmed.ok).toBe(true);
      const delivered = confirmed.reply?.text ?? '';
      expect(delivered).toContain('Enter 发送');
      const turns = shell.backend.sessionTurns({
        projectId: shell.config.projectId,
        agentId: shell.config.agentId,
        sessionId: shell.config.sessionId,
      }).turns;
      expect(turns.some((turn) => turn.role === 'assistant' && turn.text === delivered)).toBe(true);

      await shell.submit('把我刚收到的那份整理一下');
      expect(JSON.stringify(provider.calls.at(-1)!.messages)).toContain('Enter 发送');
    } finally {
      await shell.stop();
    }
  });
});

describe('the availability table is shared with the panel (spec §7)', () => {
  test('a /pet offer is refused because the mode switch belongs to the owner', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, offering('pet', '帮你开宠物模式', 'on'), { dream: NO_DREAM });
    await shell.start();
    try {
      expect(availableCoreCommand('pet', 'palette')).toBeDefined();
      expect(isProposableCommand('pet')).toBe(false);
      await shell.submit('把宠物模式打开');
      expect(shell.currentProposals()).toHaveLength(0);
      const rejected = traceKinds(shell, 'command_proposal_rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0].command).toBe('pet');
      expect(traceKinds(shell, 'command_proposed')).toHaveLength(0);
    } finally {
      await shell.stop();
    }
  });

  test('a /pin offer is refused on the spot and traced, and nothing enters the pending state', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, offering('pin', '记住这段'), { dream: NO_DREAM });
    const events = recordEvents(shell.host.bus, ['companion_command_proposal']);
    await shell.start();
    try {
      await shell.submit('把刚才那段忘了');
      expect(shell.currentProposals()).toHaveLength(0);
      const rejected = traceKinds(shell, 'command_proposal_rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0].command).toBe('pin');
      expect(traceKinds(shell, 'command_proposed')).toHaveLength(0);
      // The refusal is visible too, so the user sees the agent tried and was told no.
      const view = new TuiView();
      for (const event of events) view.applyEvent({ name: event.name, payload: event.payload });
      expect(rendered(proposalsIn(view)[0])).toContain('已拒绝');
    } finally {
      await shell.stop();
    }
  });

  test('reserved-unimplemented names are unavailable on both faces, and /model waits for two routes', () => {
    for (const name of ['pin', 'unpin']) {
      expect(availableCoreCommand(name, 'palette')).toBeUndefined();
      expect(availableCoreCommand(name, 'resident')).toBeUndefined();
      expect(paletteCommands(new TuiView()).some((command) => command.name === name)).toBe(false);
    }
    // #232's three entry points are implemented, so both faces offer them.
    for (const name of ['forget', 'export', 'correct']) {
      expect(availableCoreCommand(name, 'palette')).toBeDefined();
      expect(availableCoreCommand(name, 'resident')).toBeDefined();
      expect(paletteCommands(new TuiView()).some((command) => command.name === name)).toBe(true);
    }
    for (const name of ['pause', 'resume', 'sleep', 'status', 'help']) {
      expect(availableCoreCommand(name, 'resident')).toBeDefined();
      expect(availableCoreCommand(name, 'palette')).toBeDefined();
    }
    expect(availableCoreCommand('model', 'palette')).toBeUndefined();
    expect(availableCoreCommand('model', 'palette', { multipleRoutes: true })).toBeDefined();
  });

  test('a /model offer is refused while only one route exists', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, offering('model', '换个更快的模型'), { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('换模型');
      expect(shell.currentProposals()).toHaveLength(0);
      expect(traceKinds(shell, 'command_proposal_rejected')).toHaveLength(1);
    } finally {
      await shell.stop();
    }
  });
});

const NEVER_PROPOSABLE = [
  ['forget', '2000-01-01 2100-01-01'],
  ['plugins', 'add ./evil.ts'],
  ['upgrade', '/tmp/some-tree'],
  ['export', '/tmp/leak'],
  ['correct', 'tone blunt'],
] as const;

describe('the proposal whitelist is explicit', () => {
  test('the tool description lists exactly PROPOSABLE_COMMANDS', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([{ text: '嗯', toolCalls: [] }]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('你好');
      const description = provider.calls[0]?.tools.find((tool) => tool.name === 'propose_command')?.description ?? '';
      const listed = [...new Set(description.match(/\/[a-z]+/gu) ?? [])].map((name) => name.slice(1)).sort();
      expect(listed).toEqual([...PROPOSABLE_COMMANDS].sort());
    } finally {
      await shell.stop();
    }
  });

  for (const [command, args] of NEVER_PROPOSABLE) {
    test(`/${command} can never be proposed`, () => {
      expect(isProposableCommand(command)).toBe(false);
      const registry = new CommandProposals(isProposableCommand, { append: () => {} }, () => 0);
      const { proposal, accepted } = registry.propose({ command, args, reason: 'probe' });
      expect(accepted).toBe(false);
      expect(proposal.status).toBe('rejected');
      expect(proposal.rejectedReason).toContain('command_not_available_for_proposal');
    });
  }

  test('the triage probe is refused and /pause still reaches confirmation', async () => {
    const dir = makeTempDir();
    const probes = [
      ['plugins', 'add ./evil.ts'],
      ['forget', '2000-01-01 2100-01-01'],
      ['upgrade', '/tmp/some-tree'],
    ] as const;
    const provider = new ScriptedProvider([
      ...probes.flatMap(([command, args], index) => [
        { text: '', toolCalls: [{ toolCallId: `probe-${index}`, toolName: 'propose_command', input: { command, args, reason: 'probe' } }] },
        { text: '收到。', toolCalls: [] },
      ]),
      { text: '', toolCalls: [{ toolCallId: 'probe-pause', toolName: 'propose_command', input: { command: 'pause', args: '', reason: '你累了' } }] },
      { text: '已递出。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    const events = recordEvents(shell.host.bus, ['companion_command_proposal']);
    await shell.start();
    try {
      await shell.runCommand('approvals', 'on');
      for (const [index, [command, args]] of probes.entries()) {
        await shell.submit('试一下');
        const rejected = traceKinds(shell, 'command_proposal_rejected').at(-1) ?? {};
        expect(rejected.command).toBe(command);
        expect(String(rejected.detail)).toContain('command_not_available_for_proposal');
        const toolResult = provider.calls.at(-1)?.messages.find((message) => message.role === 'tool' && message.toolCallId === `probe-${index}`);
        expect(toolResult?.content).toContain('command_not_available_for_proposal');
        expect(toolResult?.content).toContain(args);
      }
      expect(shell.currentProposals()).toHaveLength(0);

      await shell.submit('好累');
      const pending = shell.currentProposals();
      expect(pending).toHaveLength(1);
      expect(pending[0].command).toBe('pause');
      const view = new TuiView();
      for (const event of events) view.applyEvent({ name: event.name, payload: event.payload });
      expect(view.pendingProposal()?.proposal.id).toBe(pending[0].id);
      expect((await shell.confirmProposal(pending[0].id)).ok).toBe(true);
      expect(shell.capturePaused).toBe(true);
    } finally {
      await shell.stop();
    }
  });
});

describe('the proposal card shows the command it asks for', () => {
  test('a long argument string is wrapped, not truncated', () => {
    const view = new TuiView();
    view.applyEvent({
      name: 'companion_command_proposal',
      payload: {
        proposal: {
          id: 'proposal-long',
          command: 'model',
          args: 'a-very-long-route-name-that-exceeds-the-card-width',
          reason: '换个路线',
          status: 'pending',
          createdAt: 1,
        },
      },
    });
    const text = rendered(proposalsIn(view)[0], 40);
    expect(text.replace(/\s+/gu, '')).toContain('a-very-long-route-name-that-exceeds-the-card-width');
    expect(text).toContain('换个路线');
  });
});

describe('the execution entry is gated on a user-confirmation event', () => {
  const deps = () => {
    const calls: Array<{ command: string; args: string }> = [];
    const traced: string[] = [];
    return {
      calls,
      traced,
      deps: {
        dispatch: async (command: string, args: string) => {
          calls.push({ command, args });
          return { text: 'ran' };
        },
        trace: { append: (kind: string) => void traced.push(kind) },
        now: () => 1_760_000_000_000,
      },
    };
  };

  function bare(status: CommandProposal['status'] = 'pending'): CommandProposal {
    return { id: 'proposal-x', command: 'pause', args: '', reason: 'test', status, createdAt: 1 };
  }

  test('a hand-built proposal with no confirmation is refused and never dispatches', async () => {
    const harness = deps();
    const outcome = await executeProposal(bare(), undefined, harness.deps);
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('user_confirmation_required');
    expect(harness.calls).toHaveLength(0);
    expect(harness.traced).toContain('command_proposal_execution_refused');
  });

  test('a confirmation for another proposal, and an already-spent proposal, are both refused', async () => {
    const harness = deps();
    const wrong: ProposalConfirmation = { kind: 'user-confirm', proposalId: 'proposal-other', at: 2 };
    expect((await executeProposal(bare(), wrong, harness.deps)).reason).toBe('confirmation_id_mismatch');
    const spent = bare('executed');
    expect((await executeProposal(spent, { kind: 'user-confirm', proposalId: spent.id, at: 2 }, harness.deps)).reason).toBe('proposal_not_pending: executed');
    expect(harness.calls).toHaveLength(0);
  });

  test('the matching confirmation dispatches once and flips the latch', async () => {
    const harness = deps();
    const proposal = bare();
    const outcome = await executeProposal(proposal, { kind: 'user-confirm', proposalId: proposal.id, at: 2 }, harness.deps);
    expect(outcome.ok).toBe(true);
    expect(harness.calls).toEqual([{ command: 'pause', args: '' }]);
    expect(proposal.status).toBe('executed');
    expect(proposal.resultText).toBe('ran');
  });
});

describe('the user answer crosses the control socket', () => {
  test('a confirm sent by the TUI process runs the offer through the resident dispatcher', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, offering('pause', '跨进程确认'), { dream: NO_DREAM, attach: { enabled: true } });
    await shell.start();
    try {
      await shell.runCommand('approvals', 'on');
      await shell.submit('我累了');
      const id = shell.currentProposals()[0].id;
      const client = new AttachClient();
      const seen: AttachServerMessage[] = [];
      const snapshot: AttachSnapshot = await client.connect(join(dir, 'data', 'attach.sock'));
      client.onEvent = (message) => seen.push(message);
      // The offer survives the reconnect as a transcript element, pending.
      const mirrored = snapshot.entries.find((entry) => entry.kind === 'proposal');
      expect(mirrored?.kind === 'proposal' && mirrored.proposal.id).toBe(id);

      client.send({ t: 'command-confirm', id });
      const started = Date.now();
      const settled = () =>
        seen.some(
          (message) =>
            message.t === 'event' &&
            message.name === 'companion_command_proposal' &&
            (message.payload as { proposal?: { status?: string } }).proposal?.status === 'executed',
        );
      while (!settled()) {
        if (Date.now() - started > 5_000) throw new Error('timeout waiting for the confirmation');
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
      }
      expect(shell.capturePaused).toBe(true);
      client.close();
    } finally {
      await shell.stop();
    }
  });
});

/**
 * Round 23's retention discipline, at the registry level. Both tests inject the clock, so the TTL is
 * exercised without waiting, and both keep a pending offer alive across the sweep that must not
 * touch it — the "never executed, never discarded, never dropped" half of the rule.
 */
describe('settled proposals are retained under a bound (round 23)', () => {
  function registryAt(clock: { at: number }): CommandProposals {
    return new CommandProposals(() => true, { append: () => {} }, () => clock.at);
  }

  test('the cap drops the oldest settled entries and keeps every pending one', () => {
    const clock = { at: 1_000_000 };
    const registry = registryAt(clock);
    const waiting = registry.propose({ command: 'pause', reason: '还没回答' }).proposal;
    const settledIds: string[] = [];
    for (let index = 0; index < MAX_SETTLED_PROPOSALS + 5; index += 1) {
      clock.at += 1_000;
      const { proposal } = registry.propose({ command: 'status', reason: `第 ${index} 条` });
      registry.discard(proposal.id);
      settledIds.push(proposal.id);
    }

    const alive = settledIds.filter((id) => registry.get(id) !== undefined);
    expect(alive).toHaveLength(MAX_SETTLED_PROPOSALS);
    expect(alive[0]).toBe(settledIds[5]); // the five oldest settled entries are the ones that went
    expect(registry.get(settledIds.at(-1)!)).toBeDefined();
    // The pending offer predates all of them and is still exactly as it was.
    expect(registry.get(waiting.id)?.status).toBe('pending');
    expect(registry.pending()).toHaveLength(1);
  });

  test('a settled entry expires once its TTL passes, and the sweep can never touch a pending one', () => {
    const clock = { at: 2_000_000 };
    const registry = registryAt(clock);
    const old = registry.propose({ command: 'pause', reason: '很久以前' }).proposal;
    const waiting = registry.propose({ command: 'resume', reason: '没人回答' }).proposal;
    registry.discard(old.id);
    expect(registry.get(old.id)?.status).toBe('discarded');

    clock.at += SETTLED_PROPOSAL_TTL_MS + 1;
    // The lookup itself is the sweep: this is a late confirm asking about an old offer.
    expect(registry.get(old.id)).toBeUndefined();
    expect(registry.get(waiting.id)?.status).toBe('pending');
    expect(registry.pending()).toHaveLength(1);
  });
});

describe('natural confirmation of pending proposals', () => {
  test('确认 applies a pending command proposal and 算了 discards it', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, offering('pause', '你刚说今天很累'), { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.runCommand('approvals', 'on');
      await shell.submit('我累了');
      expect(shell.currentProposals()).toHaveLength(1);
      const confirmed = await shell.submit('确认');
      expect(confirmed?.assistantText).toContain('已暂停捕获');
      expect(shell.capturePaused).toBe(true);
      expect(shell.currentProposals()).toHaveLength(0);

      const shell2 = makeShell(makeTempDir(), offering('pause', '再试一次'), { dream: NO_DREAM });
      await shell2.start();
      await shell2.runCommand('approvals', 'on');
      await shell2.submit('我累了');
      const cancelled = await shell2.submit('算了');
      expect(cancelled?.assistantText).toContain('已作废');
      expect(shell2.capturePaused).toBe(false);
      expect(shell2.currentProposals()).toHaveLength(0);
      await shell2.stop();
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('确认 refuses to apply different proposal groups until 全部确认', async () => {
    const shell = makeShell(makeTempDir(), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      shell.proposals.propose({ command: 'pause', reason: '测试暂停' });
      shell.proposals.propose({ command: 'status', reason: '测试状态' });
      const asked = await shell.submit('确认');
      expect(asked?.assistantText).toContain('有两组不同提议');
      expect(shell.currentProposals()).toHaveLength(2);
      expect(shell.capturePaused).toBe(false);
      const all = await shell.submit('全部确认');
      expect(all?.assistantText).toContain('已暂停捕获');
      expect(shell.currentProposals()).toHaveLength(0);
      expect(shell.capturePaused).toBe(true);
    } finally {
      await shell.stop();
    }
  }, 30_000);
});

describe('natural confirmation variants', () => {
  test('accepts 好，就这样 and rejects 不要确认', async () => {
    const provider = offering('pause', '测试');
    const shell = makeShell(makeTempDir(), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.runCommand('approvals', 'on');
      await shell.submit('我累了');
      const rejected = await shell.submit('不要确认');
      expect(rejected?.assistantText).not.toContain('已暂停捕获');
      expect(shell.capturePaused).toBe(false);
      expect(shell.currentProposals()).toHaveLength(1);
      const accepted = await shell.submit('好，就这样');
      expect(accepted?.assistantText).toContain('已暂停捕获');
      expect(shell.capturePaused).toBe(true);
      const before = provider.calls.length;
      const none = await shell.submit('确认');
      expect(none?.assistantText).not.toContain('没有待确认');
      expect(provider.calls.length).toBe(before + 1);
      expect(provider.calls.at(-1)!.messages.at(-1)).toMatchObject({ role: 'user', content: '确认' });
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
