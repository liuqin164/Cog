import { describe, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ChannelContract, OccasionScope } from 'cogmem';
import type { CompanionShell } from '../src/app.ts';
import { TelegramChannel, type TelegramShell } from '../src/channels/telegram.ts';
import { RouteStore } from '../src/model/routes.ts';
import { TraceLog } from '../src/trace.ts';
import { ScriptedProvider, makeShell, makeTempDir, waitUntil } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
const TOKEN = '123456:fake-token';
const OWNER = 9001;
const STRANGER = 9002;
const CUSTOM = { name: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', model: 'deepseek-chat' };

interface SentCall {
  method: string;
  body: Record<string, any>;
}

function fakeTelegramFetch(): { sent: SentCall[]; restore(): void } {
  const sent: SentCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = url.split('/').pop() ?? '';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, any> : {};
    sent.push({ method, body });
    return Response.json({ ok: true, result: true });
  }) as typeof fetch;
  return { sent, restore: () => { globalThis.fetch = original; } };
}

function channelFor(shell: TelegramShell, dataDir: string) {
  const channel = new TelegramChannel({
    shell,
    contract: new ChannelContract(new OccasionScope()),
    credentials: {
      use: () => ({ token: TOKEN }),
      revoke: () => true,
      requestForOwner: async () => ({ outcome: 'cancelled' }),
      pending: () => [],
      refs: () => [],
    },
    clock: { now: () => Date.now(), quietWindowOpen: () => false },
    trace: new TraceLog(dataDir),
    dataDir,
  }, { apiBase: 'https://api.telegram.org', credential: 'telegram-bot', ownerId: String(OWNER) });
  let updateId = 1;
  return {
    channel,
    send: (text: string, from = OWNER, chatId = OWNER): Promise<void> =>
      (channel as unknown as { handleUpdate(update: unknown): Promise<void> }).handleUpdate({
        update_id: updateId++,
        message: { text, chat: { id: chatId, type: 'private' }, from: { id: from } },
      }),
  };
}

function recordingShell(shell: CompanionShell, submitted: string[], commands: string[]): TelegramShell {
  return {
    submit: async (text: string) => { submitted.push(text); },
    runCommand: (name: string, args?: string) => {
      commands.push(name);
      return shell.runCommand(name, args);
    },
    confirmProposal: (id: string) => shell.confirmProposal(id),
    discardProposal: (id: string) => shell.discardProposal(id),
    reviewCommitmentReceipt: (input) => shell.reviewCommitmentReceipt(input),
  };
}

function liveShell(shell: CompanionShell, commands: string[]): TelegramShell {
  return {
    submit: (text: string, channel?: string, onRunStart?: (runId: string) => void) => shell.submit(text, channel, onRunStart),
    runCommand: (name: string, args?: string) => {
      commands.push(name);
      return shell.runCommand(name, args);
    },
    confirmProposal: (id: string) => shell.confirmProposal(id),
    discardProposal: (id: string) => shell.discardProposal(id),
    reviewCommitmentReceipt: (input) => shell.reviewCommitmentReceipt(input),
  };
}

function routes(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true });
  const store = new RouteStore(join(dataDir, 'routes.json')).load();
  store.add(CUSTOM);
  store.setActive('deepseek');
}

describe('telegram slash-command dispatch (#571)', () => {
  test('owner /model lists routes and switches the live route without a chat turn', async () => {
    const dir = makeTempDir('telegram-command-');
    const dataDir = join(dir, 'data');
    routes(dataDir);
    const shell = makeShell(dir, undefined, { dream: NO_DREAM });
    await shell.start();
    const submitted: string[] = [];
    const commands: string[] = [];
    const fake = fakeTelegramFetch();
    const { channel, send } = channelFor(recordingShell(shell, submitted, commands), dataDir);
    try {
      const runtime = shell.runtimeInstance;
      await send('/model');
      await waitUntil(() => fake.sent.some((call) => String(call.body.rich_message?.markdown ?? '').includes('当前路线：deepseek')));
      const listed = fake.sent.find((call) => String(call.body.rich_message?.markdown ?? '').includes('当前路线：deepseek'))!;
      expect(listed.method).toBe('sendRichMessage');
      expect(listed.body.rich_message.markdown).toContain('● deepseek');
      expect(submitted).toEqual([]);
      expect(commands).toEqual(['model']);

      await send('/model mg');
      await waitUntil(() => fake.sent.some((call) => String(call.body.rich_message?.markdown ?? '').includes('已切到路线「mg」')));
      expect(shell.currentStatus().model).toBe('mg/auto/deepseek-v4.1-flash');
      expect(shell.runtimeInstance).toBe(runtime);
      expect(shell.trace.read().some((record) => record.kind === 'run_lane')).toBe(false);
      expect(shell.machine.runtime.inboundQueue ?? []).toEqual([]);
    } finally {
      channel.stop();
      fake.restore();
      await shell.stop();
    }
  }, 30_000);

  test('a confirmed command result is delivered and remembered for the next turn', async () => {
    const dir = makeTempDir('telegram-result-');
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir, { recursive: true });
    const provider = new ScriptedProvider([{ text: '刚才那份用法我看到了。', toolCalls: [] }]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    const commands: string[] = [];
    const fake = fakeTelegramFetch();
    const { channel } = channelFor(liveShell(shell, commands), dataDir);
    const handleUpdate = (channel as unknown as { handleUpdate(update: unknown): Promise<void> }).handleUpdate.bind(channel);
    try {
      const { proposal } = shell.proposals.propose({ command: 'help', args: '', reason: '给你看用法' });
      await handleUpdate({ update_id: 1, callback_query: { id: 'cb-help', data: `confirm:${proposal.id}`, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((call) => String(call.body.rich_message?.markdown ?? '').includes('Enter 发送')));
      expect(shell.currentProposals()).toHaveLength(0);

      await handleUpdate({ update_id: 2, message: { text: '把我刚收到的那份整理一下', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => provider.calls.length === 1);
      expect(JSON.stringify(provider.calls[0]!.messages)).toContain('Enter 发送');
    } finally {
      fake.restore();
      await shell.stop();
    }
  }, 30_000);

  test('unknown /models falls through to the ordinary chat path', async () => {
    const dir = makeTempDir('telegram-unknown-command-');
    const dataDir = join(dir, 'data');
    const provider = new ScriptedProvider([{ text: '普通聊天。', toolCalls: [] }]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    const commands: string[] = [];
    const fake = fakeTelegramFetch();
    const { channel, send } = channelFor(liveShell(shell, commands), dataDir);
    try {
      await send('/models');
      await waitUntil(() => provider.calls.length === 1);
      expect(commands).toEqual([]);
      expect(provider.calls[0]!.messages.map((message) => message.content).join('\n')).toContain('/models');
    } finally {
      channel.stop();
      fake.restore();
      await shell.stop();
    }
  }, 30_000);

  test('an unbound sender gets no command, no chat turn and no delivery', async () => {
    const dir = makeTempDir('telegram-unbound-command-');
    const dataDir = join(dir, 'data');
    const provider = new ScriptedProvider([{ text: '不该出现。', toolCalls: [] }]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    const submitted: string[] = [];
    const commands: string[] = [];
    const fake = fakeTelegramFetch();
    const { channel, send } = channelFor(recordingShell(shell, submitted, commands), dataDir);
    try {
      await send('/model', STRANGER, STRANGER);
      await waitUntil(() => shell.trace.read().some((record) => record.kind === 'telegram_chat_refused' && record.chatId === String(STRANGER)));
      expect(commands).toEqual([]);
      expect(submitted).toEqual([]);
      expect(provider.calls).toHaveLength(0);
      expect(fake.sent).toEqual([]);
    } finally {
      channel.stop();
      fake.restore();
      await shell.stop();
    }
  }, 30_000);
});
