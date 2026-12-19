import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pluginWorkspaceDir } from '../src/plugins/self-install.ts';
import { readPluginRegistry, writePluginRegistry } from '../src/plugins/registry.ts';
import type { ChannelRegistry } from '../src/channels/registry.ts';
import type { ModelProvider } from '../src/state/agent-loop.ts';
import { humanizeReply } from '../src/channels/telegram.ts';
import { ScriptedProvider, makeShell, makeTempDir, waitUntil } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
const TOKEN = '123456:fake-token';
const OBSERVATORY_TOKEN = 'telegram-observatory-token';
const OWNER = 9001;
const STRANGER = 9002;
const TABLE = '| 项目 | 状态 |\n| --- | --- |\n| 部署 | 周二 |';

interface Sent {
  method: string;
  body: any;
  messageId?: number;
}

function deliveryText(entry: Sent): string | undefined {
  return entry.method === 'sendMessage'
    ? entry.body.text
    : entry.method === 'editMessageText'
      ? entry.body.text
      : entry.method === 'sendRichMessage'
        ? entry.body.rich_message?.markdown
        : undefined;
}

function richText(body: Record<string, unknown>): string {
  const rich = body.rich_message;
  return rich && typeof rich === 'object' && 'markdown' in rich && typeof rich.markdown === 'string' ? rich.markdown : '';
}

function startFakeTelegram(options: { richError?: string; richErrorFor?: (text: string) => string | undefined; editErrorFor?: (text: string) => string | undefined } = {}) {
  const sent: Sent[] = [];
  const updates: any[] = [];
  let calls = 0;
  let nextMessageId = 100;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      const method = url.pathname.split('/').pop() ?? '';
      const body = request.method === 'POST' ? await request.json() as Record<string, unknown> : {};
      calls += 1;
      if (method === 'getUpdates') {
        const offset = Number(body.offset ?? 0);
        if (!updates.some((update) => update.update_id >= offset)) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return Response.json({ ok: true, result: updates.filter((update) => update.update_id >= offset) });
      }
      sent.push({ method, body });
      if (method === 'sendRichMessage') {
        const fault = options.richError ?? options.richErrorFor?.(richText(body));
        if (fault) return Response.json({ ok: false, description: fault }, { status: 400 });
      }
      if (method === 'editMessageText') {
        const fault = options.editErrorFor?.(String(body.text));
        if (fault) return Response.json({ ok: false, description: fault }, { status: 400 });
      }
      if (method === 'sendMessage' || method === 'sendRichMessage') {
        const messageId = nextMessageId++;
        const entry = sent[sent.length - 1]!;
        entry.messageId = messageId;
        return Response.json({ ok: true, result: { message_id: messageId } });
      }
      return Response.json({ ok: true, result: true });
    },
  });
  return {
    base: `http://127.0.0.1:${server.port}`,
    sent,
    push(update: Record<string, unknown>): void {
      updates.push(update);
    },
    clear(): void {
      updates.length = 0;
    },
    calls: () => calls,
    stop: () => server.stop(true),
  };
}

function writeConfig(dataDir: string, apiBase: string): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(dataDir, 'telegram-channel.json'),
    JSON.stringify({ apiBase }),
    { mode: 0o600 },
  );
  writeFileSync(join(dataDir, 'observatory-token'), `${OBSERVATORY_TOKEN}\n`, { mode: 0o600 });
}

function writeConnectedConfig(dataDir: string, apiBase = 'https://api.telegram.org'): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(dataDir, 'telegram-channel.json'),
    JSON.stringify({ apiBase, credential: 'telegram-bot', ownerId: String(OWNER) }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(dataDir, 'credentials.json'),
    JSON.stringify({
      version: 1,
      entries: [{
        ref: 'telegram-bot',
        service: 'telegram-bot',
        createdAt: 1,
        allowedOrigins: ['https://api.telegram.org'],
        values: { token: TOKEN },
      }],
    }),
    { mode: 0o600 },
  );
}

function makeTelegramShell(dir: string, provider: ModelProvider, dataDir: string, extra: Record<string, unknown> = {}, options: any = {}) {
  return makeShell(dir, provider, {
    dataDir,
    dbPath: join(dataDir, 'memory.sqlite'),
    plugins: ['builtin:telegram-channel'],
    dream: NO_DREAM,
    http: { enabled: true, port: 0, hostname: '127.0.0.1' },
    ...extra,
  }, options);
}

async function startConnectedTelegram(fake: ReturnType<typeof startFakeTelegram>, provider: ModelProvider, prefix: string) {
  const dir = makeTempDir(prefix);
  const dataDir = join(dir, 'data');
  writeConnectedConfig(dataDir, fake.base);
  const shell = makeTelegramShell(dir, provider, dataDir);
  await shell.start();
  return { shell };
}

function post(base: string, path: string, body: unknown, token = OBSERVATORY_TOKEN): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-observatory-token': token },
    body: JSON.stringify(body),
  });
}

async function channelCards(base: string): Promise<Array<{ id: string; state: string; pairingCode?: string; config: Array<{ name: string; label?: string; secret?: boolean }>; allowedOrigins?: string[] }>> {
  const response = await fetch(`${base}/observatory/channels`, { headers: { 'x-observatory-token': OBSERVATORY_TOKEN } });
  const body = await response.json() as { channels: Array<{ id: string; state: string; pairingCode?: string; config: Array<{ name: string; label?: string; secret?: boolean }>; allowedOrigins?: string[] }> };
  return body.channels;
}

async function channelState(base: string): Promise<{ state: string; pairingCode?: string; config: Array<{ name: string; label?: string; secret?: boolean }>; allowedOrigins?: string[] }> {
  return (await channelCards(base)).find((entry) => entry.id === 'telegram')!;
}

async function waitChannelState(base: string, wanted: string): Promise<{ state: string; pairingCode?: string }> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const card = await channelState(base);
    if (card.state === wanted) return card;
    if (Date.now() > deadline) throw new Error(`timeout waiting for channel state ${wanted}; saw ${card.state}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function connectTelegram(base: string, fake: ReturnType<typeof startFakeTelegram>, updateId = 1): Promise<void> {
  const begun = await post(base, '/observatory/channels/telegram/begin', {});
  expect(begun.status).toBe(200);
  const { requestId } = await begun.json() as { requestId: string };
  const card = await channelState(base);
  expect(card.config).toEqual([{ name: 'token', label: 'Bot Token', secret: true }]);
  expect(card.allowedOrigins).toEqual(['https://api.telegram.org']);
  const submitted = await post(base, '/observatory/credentials/submit', { id: requestId, values: { token: TOKEN }, allowedOrigins: card.allowedOrigins });
  expect(submitted.status).toBe(200);
  const saved = await submitted.json() as { ok: boolean; ref: string };
  expect(saved.ok).toBe(true);
  const started = await post(base, '/observatory/channels/telegram/start', { ref: saved.ref });
  expect(started.status).toBe(200);
  const startedBody = await started.json() as { ok: boolean };
  expect(startedBody.ok).toBe(true);
  const pairing = await waitChannelState(base, 'pairing');
  const code = pairing.pairingCode!;
  fake.push({ update_id: updateId, message: { text: code, chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
  await waitChannelState(base, 'connected');
}

describe('telegram channel plugin (F12)', () => {
  test('the Web channel card carries preset origins and the server refuses submissions without origins', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-origins-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    const shell = makeTelegramShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), dataDir);
    await shell.start();
    const base = shell.httpUrl!;
    try {
      const card = await channelState(base);
      expect(card.allowedOrigins).toEqual(['https://api.telegram.org']);
      const begun = await post(base, '/observatory/channels/telegram/begin', {});
      const { requestId } = await begun.json() as { requestId: string };
      const missing = await post(base, '/observatory/credentials/submit', { id: requestId, values: { token: TOKEN } });
      expect(missing.status).toBe(400);
      expect(await missing.json()).toEqual({ ok: false, error: 'credential_origin_required' });
      const savedResponse = await post(base, '/observatory/credentials/submit', { id: requestId, values: { token: TOKEN }, allowedOrigins: card.allowedOrigins });
      expect(savedResponse.status).toBe(200);
      const saved = await savedResponse.json() as { ok: boolean; ref: string };
      expect(saved.ok).toBe(true);
      const started = await post(base, '/observatory/channels/telegram/start', { ref: saved.ref });
      expect(started.status).toBe(200);
      expect(await started.json()).toEqual({ ok: true });
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('connect through the Web channel page, pair the owner, talk, disconnect, and reconnect', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-channel-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    const provider = new ScriptedProvider([{ text: '你好', toolCalls: [] }, { text: '又见面了', toolCalls: [] }]);
    const shell = makeTelegramShell(dir, provider, dataDir);
    await shell.start();
    const base = shell.httpUrl!;
    try {
      expect((await channelState(base)).state).toBe('disconnected');
      expect((await fetch(`${base}/observatory/channels`)).status).toBe(403);
      expect(await (await fetch(`${base}/observatory/`)).text()).toContain('id="tab-channels"');
      expect((await post(base, '/observatory/channels/telegram/begin', {}, '')).status).toBe(403);

      await connectTelegram(base, fake);
      fake.push({ update_id: 2, message: { text: '你好', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => deliveryText(entry) === '你好'));
      expect(shell.trace.read().some((record) => record.kind === 'telegram_ingress_failed')).toBe(false);

      const storage = join(dataDir, 'credentials.json');
      expect(readFileSync(storage, 'utf8')).toContain(TOKEN);
      expect(statSync(storage).mode & 0o777).toBe(0o600);
      expect(readFileSync(join(dataDir, 'telegram-channel.json'), 'utf8')).not.toContain(TOKEN);
      expect(JSON.stringify(shell.trace.read())).not.toContain(TOKEN);
      expect(JSON.stringify(provider.calls)).not.toContain(TOKEN);
      const ledgerText = (shell.kernel as any).eventStore.queryEvents(1, 1000, { projectId: [shell.config.projectId] })
        .records.map((record: any) => JSON.stringify(record.payload ?? {})).join('\n');
      expect(ledgerText).not.toContain(TOKEN);
      expect(await (await fetch(`${base}/observatory/channels`)).text()).not.toContain(TOKEN);
      expect(await (await fetch(`${base}/observatory/app.js`)).text()).not.toContain(TOKEN);

      const ledgerBefore = (shell.kernel as any).eventStore.queryEvents(1, 1, { projectId: [shell.config.projectId] }).total;
      expect((await post(base, '/observatory/channels/telegram/disconnect', {})).status).toBe(200);
      expect((await channelState(base)).state).toBe('disconnected');
      expect(readFileSync(storage, 'utf8')).not.toContain(TOKEN);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const callsAfterStop = fake.calls();
      const sentAfterStop = fake.sent.length;
      fake.push({ update_id: 3, message: { text: '还在吗', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(fake.calls()).toBe(callsAfterStop);
      expect(fake.sent.length).toBe(sentAfterStop);
      const ledgerAfter = (shell.kernel as any).eventStore.queryEvents(1, 1, { projectId: [shell.config.projectId] }).total;
      expect(ledgerAfter).toBe(ledgerBefore);

      await connectTelegram(base, fake, 100);
      fake.push({ update_id: 101, message: { text: '重连了吗', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => deliveryText(entry) === '又见面了'));
      expect(readPluginRegistry(dataDir)).toContain('builtin:telegram-channel');

      expect((await (await fetch(`${base}/observatory/app.js`)).text()).toLowerCase()).not.toContain('telegram');
      const pageHtml = (await (await fetch(`${base}/observatory/`)).text()).toLowerCase()
        .replace(/window\.__cogmem_companion__=\{[^<]*/u, '');
      expect(pageHtml).not.toContain('telegram');
      const registry = shell.host.getService<ChannelRegistry>('channelRegistry');
      const unregister = registry.register({
        id: 'fake-channel',
        name: 'Fake',
        config: [{ name: 'apiKey', label: 'API Key', secret: true }],
        status: () => ({ state: 'connected', detail: 'fake' }),
        begin: () => ({ ok: true, requestId: 'request-1' }),
        start: () => ({ ok: true }),
        disconnect: () => ({ ok: true }),
      });
      expect((await channelCards(base)).find((card) => card.id === 'fake-channel')?.config).toEqual([{ name: 'apiKey', label: 'API Key', secret: true }]);
      unregister();
      expect((await channelCards(base)).some((card) => card.id === 'fake-channel')).toBe(false);

      await shell.pluginsAdmin.removePlugin('builtin:telegram-channel');
      await waitUntil(() => shell.trace.read().some((record) => record.kind === 'plugin_removed'));
      expect((await channelCards(base)).some((card) => card.id === 'telegram')).toBe(false);
      expect(await (await fetch(`${base}/observatory/`)).text()).toContain('id="tab-channels"');
    } finally {
      await shell.stop();
    }

    fake.clear();
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    const reinstalled = makeTelegramShell(dir, new ScriptedProvider([{ text: 'unused', toolCalls: [] }]), dataDir);
    await reinstalled.start();
    try {
      expect((await channelCards(reinstalled.httpUrl!)).some((card) => card.id === 'telegram')).toBe(true);
      expect((await channelState(reinstalled.httpUrl!)).state).toBe('connected');
    } finally {
      await reinstalled.stop();
      fake.stop();
    }
  }, 60_000);

  test('only the configured owner callback approves; a stranger callback is refused and recorded', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-approval-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    const shell = makeTelegramShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), dataDir);
    await shell.start();
    const base = shell.httpUrl!;
    try {
      await connectTelegram(base, fake);
      const proposal = shell.proposals.propose({ command: 'status', reason: '测试提案卡' });
      expect(proposal.accepted).toBe(true);
      const id = proposal.proposal!.id;
      await waitUntil(() => fake.sent.some((entry) => (entry.method === 'sendMessage' || entry.method === 'sendRichMessage') && Array.isArray(entry.body.reply_markup?.inline_keyboard)));

      fake.push({ update_id: 2, callback_query: { id: 'cb-stranger', data: `confirm:${id}`, from: { id: STRANGER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'answerCallbackQuery' && entry.body.callback_query_id === 'cb-stranger'));
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'telegram_approval_refused', accountId: String(STRANGER), data: `confirm:${id}` }));

      fake.push({ update_id: 3, callback_query: { id: 'cb-owner', data: `confirm:${id}`, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'answerCallbackQuery' && entry.body.callback_query_id === 'cb-owner'));
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'telegram_approval', accountId: String(OWNER), id, action: 'confirm', ok: true }));
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a plugin proposal is a notification without approval buttons', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-plugin-proposal-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    const shell = makeTelegramShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), dataDir);
    await shell.start();
    const base = shell.httpUrl!;
    try {
      await connectTelegram(base, fake);
      const sourcePath = join(pluginWorkspaceDir(dataDir), 'echo', 'index.ts');
      mkdirSync(dirname(sourcePath), { recursive: true });
      writeFileSync(sourcePath, "export default { name: 'echo-plugin', apply() {} };\n");
      const proposal = shell.pluginProposals.propose({
        name: 'echo-plugin',
        purpose: '测试提案卡',
        permissions: { provide: [], inject: [], data: [] },
        sourcePath,
      });
      expect(proposal.accepted).toBe(true);
      await waitUntil(() => fake.sent.some((entry) => String(deliveryText(entry)).includes('请到终端或星海批准')));
      const sent = fake.sent.find((entry) => String(deliveryText(entry)).includes('测试提案卡'))!;
      expect(deliveryText(sent)).toContain('插件提案：echo-plugin');
      expect(sent.body.reply_markup).toBeUndefined();
      expect(readPluginRegistry(dataDir)).toEqual(['builtin:telegram-channel']);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('pairing and conversation stay in the owner private chat; group chats are refused and traced', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-private-only-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    const provider = new ScriptedProvider([{ text: '不该出现。', toolCalls: [] }]);
    const shell = makeTelegramShell(dir, provider, dataDir);
    await shell.start();
    const base = shell.httpUrl!;
    try {
      const begun = await post(base, '/observatory/channels/telegram/begin', {});
      const { requestId } = await begun.json() as { requestId: string };
      const submitted = await post(base, '/observatory/credentials/submit', { id: requestId, values: { token: TOKEN }, allowedOrigins: ['https://api.telegram.org'] });
      const saved = await submitted.json() as { ref: string };
      await post(base, '/observatory/channels/telegram/start', { ref: saved.ref });
      const pairing = await waitChannelState(base, 'pairing');

      fake.push({ update_id: 1, message: { text: pairing.pairingCode!, chat: { id: -1001, type: 'group' }, from: { id: OWNER } } });
      await waitUntil(() => shell.trace.read().some((record) => record.kind === 'telegram_chat_refused' && record.reason === 'not_private'));
      expect((await channelState(base)).state).toBe('pairing');

      fake.push({ update_id: 2, message: { text: pairing.pairingCode!, chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitChannelState(base, 'connected');

      fake.push({ update_id: 3, message: { text: '群里说一句', chat: { id: -1001, type: 'group' }, from: { id: OWNER } } });
      await waitUntil(() => shell.trace.read().filter((record) => record.kind === 'telegram_chat_refused' && record.reason === 'not_private').length === 2);
      fake.push({ update_id: 4, message: { text: '陌生人私聊', chat: { id: STRANGER, type: 'private' }, from: { id: STRANGER } } });
      await waitUntil(() => shell.trace.read().some((record) => record.kind === 'telegram_chat_refused' && record.reason === 'not_owner'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(provider.calls).toHaveLength(0);
      expect(fake.sent.some((entry) => deliveryText(entry) === '不该出现。')).toBe(false);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a tool round sends only the final answer, and a Web run sends nothing to Telegram', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-tool-round-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    mkdirSync(join(dir, 'ws'), { recursive: true });
    writeFileSync(join(dir, 'ws', 'notes.txt'), '部署窗口：周二。\n');
    const provider = new ScriptedProvider([
      { text: '我先查一下文件。', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'notes.txt' } }] },
      { text: '结论：周二。', toolCalls: [] },
      { text: 'Web 答案。', toolCalls: [] },
    ]);
    const shell = makeTelegramShell(dir, provider, dataDir);
    await shell.start();
    const base = shell.httpUrl!;
    try {
      await connectTelegram(base, fake);
      fake.push({ update_id: 2, message: { text: '帮我查一下部署窗口', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'editMessageText' && entry.body.text === '结论：周二。'));
      expect(fake.sent.some((entry) => (entry.method === 'sendMessage' || entry.method === 'sendRichMessage') && deliveryText(entry) === '我先查一下文件。')).toBe(false);

      const sentBeforeWeb = fake.sent.length;
      const answer = await shell.submit('Web 问一句。', 'web');
      expect(answer?.lastAssistantText).toBe('Web 答案。');
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fake.sent.length).toBe(sentBeforeWeb);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('an autonomous run after a Telegram turn is not answered to Telegram', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-autonomous-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    const provider = new ScriptedProvider([
      { text: '来自 Telegram 的答复。', toolCalls: [] },
      { text: '自主回答。', toolCalls: [] },
    ]);
    const shell = makeTelegramShell(dir, provider, dataDir);
    await shell.start();
    const base = shell.httpUrl!;
    try {
      await connectTelegram(base, fake);
      fake.push({ update_id: 2, message: { text: '帮我看看。', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => deliveryText(entry) === '来自 Telegram 的答复。'));

      const summary = await shell.runLoop.executeRun('自主检查。', 'message_received', 'assignment_resume');
      expect(summary.lastAssistantText).toBe('自主回答。');
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fake.sent.some((entry) => deliveryText(entry) === '自主回答。')).toBe(false);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a run_error sends a failure notice and only the owner can resend', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-run-error-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    const provider = new ScriptedProvider([
      () => {
        throw new Error('mg_gateway_error: 503 provider down');
      },
      { text: '重发成功。', toolCalls: [] },
    ]);
    const shell = makeTelegramShell(dir, provider, dataDir);
    await shell.start();
    const base = shell.httpUrl!;
    try {
      await connectTelegram(base, fake);
      fake.push({ update_id: 2, message: { text: '这句要重发。', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => String(deliveryText(entry)).includes('模型线路故障')));
      const failure = fake.sent.find((entry) => String(deliveryText(entry)).includes('模型线路故障'))!;
      expect(deliveryText(failure)).toContain('这句我没回答');
      const resend = failure.body.reply_markup.inline_keyboard[0][0];
      expect(resend.text).toBe('重发');
      expect(resend.callback_data).toMatch(/^resend:inbound-/);
      const failed = shell.machine.runtime.inboundQueue?.filter((entry) => entry.status === 'failed') ?? [];
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({ text: '这句要重发。', channel: `telegram:${OWNER}`, status: 'failed' });
      expect(resend.callback_data).toBe(`resend:${failed[0]!.id}`);

      const callsBeforeStranger = provider.calls.length;
      fake.push({ update_id: 3, callback_query: { id: 'cb-stranger-resend', data: resend.callback_data, from: { id: STRANGER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'answerCallbackQuery' && entry.body.callback_query_id === 'cb-stranger-resend'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(provider.calls.length).toBe(callsBeforeStranger);
      expect(fake.sent.some((entry) => deliveryText(entry) === '重发成功。')).toBe(false);

      fake.push({ update_id: 4, callback_query: { id: 'cb-owner-resend', data: resend.callback_data, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => deliveryText(entry) === '重发成功。'));
      expect(provider.calls).toHaveLength(2);

      fake.push({ update_id: 5, callback_query: { id: 'cb-owner-resend-again', data: resend.callback_data, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'answerCallbackQuery' && entry.body.callback_query_id === 'cb-owner-resend-again'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(provider.calls).toHaveLength(2);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a budget pause reaches Telegram as one offer with the cap and resume path', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-budget-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    const tight = { maxTurnsPerRun: 5, maxTokensPerRun: 1_000, toolWhitelist: null };
    const shell = makeTelegramShell(dir, new ScriptedProvider([
      { text: 'working', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'missing.txt' } }], usage: { input: 1_500, output: 1 } },
    ]), dataDir, { budgets: tight, workBudget: tight });
    await shell.start();
    const base = shell.httpUrl!;
    try {
      await connectTelegram(base, fake);
      fake.push({ update_id: 2, message: { text: 'do the thing', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => String(deliveryText(entry)).includes('token 预算到顶')));
      const offer = fake.sent.find((entry) => String(deliveryText(entry)).includes('token 预算到顶'))!;
      expect(deliveryText(offer)).toContain('do the thing');
      expect(deliveryText(offer)).toContain('1501 token');
      expect(deliveryText(offer)).toContain('/continue');
      expect(offer.body.reply_markup.inline_keyboard[0][0].text).toBe('批准');
      expect(shell.machine.runtime.suspension?.kind).toBe('budget');
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('surfacing is delivered through the channel and stays silent inside the quiet window', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-surfacing-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:telegram-channel']);
    let now = Date.UTC(2026, 0, 1, 12, 0);
    const shell = makeTelegramShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), dataDir, {
      quiet: { startHour: 23, endHour: 7 },
    }, { now: () => now });
    await shell.start();
    const base = shell.httpUrl!;
    try {
      await connectTelegram(base, fake);
      await shell.host.bus.emit('companion_emergence', { id: 'surfacing:commitment:day', text: '该交周报了', reason: '承诺到期' });
      await waitUntil(() => fake.sent.some((entry) => deliveryText(entry) === '该交周报了'));

      now = Date.UTC(2026, 0, 1, 23, 30);
      await shell.host.bus.emit('companion_emergence', { id: 'surfacing:commitment:night', text: '夜里不说', reason: '承诺到期' });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fake.sent.some((entry) => deliveryText(entry) === '夜里不说')).toBe(false);
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'telegram_surfacing_quiet', candidateId: 'surfacing:commitment:night' }));
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('one delivery reaches the current channel only: Web wins, Telegram pushes alone, incidental stays silent', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-routing-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:web-channel', 'builtin:telegram-channel']);
    let now = Date.UTC(2026, 0, 1, 12, 0);
    const shell = makeTelegramShell(dir, new ScriptedProvider([
      { text: '一', toolCalls: [] },
      { text: '二', toolCalls: [] },
    ]), dataDir, {
      plugins: ['builtin:web-channel', 'builtin:telegram-channel'],
      quiet: { startHour: 23, endHour: 7 },
    }, { now: () => now });
    await shell.start();
    const base = shell.httpUrl!;
    try {
      await connectTelegram(base, fake);
      const baseline = fake.sent.length;
      const emerged: any[] = [];
      shell.host.bus.on('companion_emergence', (payload: any) => emerged.push(payload));

      const web = shell.host.getService<any>('webChannel');
      const stream = (await web.handle(new Request('http://127.0.0.1/channel/web/events'), '127.0.0.1')).body!.getReader();
      await shell.runCommand('wake', '1 第一件事');
      now += 60_000;
      await shell.tick(now);
      expect(emerged.at(-1)).toMatchObject({ channelId: 'web', strength: 'proactive' });
      expect(fake.sent.length).toBe(baseline);
      await stream.cancel();

      await shell.runCommand('wake', '1 第二件事');
      now += 60_000;
      await shell.tick(now);
      await waitUntil(() => fake.sent.some((entry) => deliveryText(entry) === '第二件事'));
      const telegramChannelId = emerged.at(-1).channelId;
      expect(emerged.at(-1)).toMatchObject({ strength: 'proactive' });
      expect(telegramChannelId.startsWith('telegram:')).toBe(true);

      const sentBefore = fake.sent.length;
      await shell.host.bus.emit('companion_emergence', { id: 'surfacing:incidental', text: '顺带一提', channelId: telegramChannelId, strength: 'incidental' });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fake.sent.length).toBe(sentBefore);
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'telegram_surfacing_incidental', candidateId: 'surfacing:incidental' }));

      now = Date.UTC(2026, 0, 1, 23, 30);
      await shell.host.bus.emit('companion_emergence', { id: 'surfacing:quiet', text: '夜里不说', channelId: telegramChannelId, strength: 'proactive' });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fake.sent.length).toBe(sentBefore);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('Telegram turns carry their channel id and a Web turn recaps them as telegram', async () => {
    const fake = startFakeTelegram();
    const dir = makeTempDir('telegram-recap-');
    const dataDir = join(dir, 'data');
    writeConfig(dataDir, fake.base);
    writePluginRegistry(dataDir, ['builtin:web-channel', 'builtin:telegram-channel']);
    const seen: string[] = [];
    const provider = new ScriptedProvider([
      { text: '记下了。', toolCalls: [] },
      (input: any) => {
        const text = input.messages.map((message: any) => message.content).join('\n');
        seen.push(text);
        return {
          text: text.includes('<channel-recap channel="web">') && text.includes(`telegram:${OWNER}`) ? '部署窗口是周二。' : '没有记录。',
          toolCalls: [],
        };
      },
    ]);
    const shell = makeTelegramShell(dir, provider, dataDir, { plugins: ['builtin:web-channel', 'builtin:telegram-channel'] });
    await shell.start();
    const base = shell.httpUrl!;
    try {
      await connectTelegram(base, fake);
      fake.push({ update_id: 10, message: { text: '记一下：部署窗口是周二。', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => deliveryText(entry) === '记下了。'));

      const turns = shell.backend.sessionTurns({
        projectId: shell.config.projectId,
        agentId: shell.config.agentId,
        sessionId: shell.config.sessionId,
        limit: 50,
      }).turns.filter((turn) => turn.text === '记一下：部署窗口是周二。' || turn.text === '记下了。');
      expect(turns.map((turn) => turn.channel)).toEqual([`telegram:${OWNER}`, `telegram:${OWNER}`]);

      const answer = await shell.submit('部署窗口是哪天？', 'web');
      expect(seen.at(-1)).toContain('<channel-recap channel="web">');
      expect(seen.at(-1)).toContain(`telegram:${OWNER}`);
      expect(answer?.assistantText).toBe('部署窗口是周二。');
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a markdown table reply is finalized in the same status message', async () => {
    const fake = startFakeTelegram();
    const { shell } = await startConnectedTelegram(fake, new ScriptedProvider([{ text: TABLE, toolCalls: [] }]), 'telegram-table-final-');
    try {
      fake.push({ update_id: 1, message: { text: '用表格回答', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'editMessageText' && entry.body.text === TABLE));
      const edits = fake.sent.filter((entry) => entry.method === 'editMessageText');
      expect(edits.every((entry) => entry.body.chat_id === String(OWNER))).toBe(true);
      expect(new Set(edits.map((entry) => entry.body.message_id)).size).toBe(1);
      expect(fake.sent.some((entry) => entry.method === 'sendRichMessageDraft' || entry.method === 'sendMessageDraft')).toBe(false);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a rich notice goes out as a rich message, and a rich failure falls back to plain text', async () => {
    const fake = startFakeTelegram({ richError: 'rich unavailable' });
    const { shell } = await startConnectedTelegram(fake, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), 'telegram-rich-fallback-');
    try {
      await shell.host.bus.emit('companion_notice', { text: TABLE });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'sendMessage' && entry.body.text === TABLE));
      expect(fake.sent.some((entry) => entry.method === 'sendRichMessage')).toBe(true);
      const fallback = shell.trace.read().find((record) => record.kind === 'telegram_rich_fallback');
      expect(fallback).toBeDefined();
      expect(String(fallback?.message)).toContain('rich unavailable');
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('reply markup rides on the rich call', async () => {
    const fake = startFakeTelegram();
    const { shell } = await startConnectedTelegram(fake, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), 'telegram-rich-markup-');
    const markup = { inline_keyboard: [[{ text: '批准', callback_data: 'confirm:p1' }, { text: '作废', callback_data: 'discard:p1' }]] };
    try {
      await shell.host.bus.emit('companion_command_proposal', {
        proposal: { id: 'p1', status: 'pending', kind: 'command', command: 'status', args: '', purpose: '测试' },
      });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'sendRichMessage' && entry.body.reply_markup !== undefined));
      const rich = fake.sent.find((entry) => entry.method === 'sendRichMessage')!;
      expect(rich.body.reply_markup).toEqual(markup);
      expect(fake.sent.some((entry) => entry.method === 'sendMessage')).toBe(false);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('text over the rich limit goes out as plain text only', async () => {
    const fake = startFakeTelegram();
    const text = 'x'.repeat(32_769);
    const { shell } = await startConnectedTelegram(fake, new ScriptedProvider([{ text, toolCalls: [] }]), 'telegram-rich-limit-');
    try {
      fake.push({ update_id: 1, message: { text: '长文', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'sendMessage' && entry.body.text === text), 15_000);
      expect(fake.sent.some((entry) => entry.method === 'sendRichMessage')).toBe(false);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a streaming run edits one status message through real stages and finalizes in place', async () => {
    const fake = startFakeTelegram();
    let releaseFirst = () => {};
    const firstSeen = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let releaseSecond = () => {};
    const secondSeen = new Promise<void>((resolve) => { releaseSecond = resolve; });
    let call = 0;
    const provider: ModelProvider = {
      name: 'streaming',
      model: 'streaming/test',
      async complete(input) {
        call += 1;
        if (call === 1) return { text: '', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'notes.txt' } }] };
        await input.onDelta?.('第一段');
        await firstSeen;
        await input.onDelta?.('，第二段');
        await secondSeen;
        return { text: '第一段，第二段。', toolCalls: [], streamed: true };
      },
    };
    const { shell } = await startConnectedTelegram(fake, provider, 'telegram-stream-stages-');
    try {
      writeFileSync(join(shell.config.workspaceRoot, 'notes.txt'), 'deploy window tuesday\n');
      fake.push({ update_id: 1, message: { text: '读一下 notes.txt', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'sendChatAction' && entry.body.chat_id === String(OWNER) && entry.body.action === 'typing'));
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'sendMessage' && entry.body.text === '正在想…'));
      const status = fake.sent.find((entry) => entry.method === 'sendMessage' && entry.body.text === '正在想…')!;
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'editMessageText' && entry.body.text === '正在看文件…'));
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'editMessageText' && entry.body.text === '第一段'));
      releaseFirst();
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'editMessageText' && entry.body.text === '第一段，第二段'));
      releaseSecond();
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'editMessageText' && entry.body.text === '第一段，第二段。'));
      const edits = fake.sent.filter((entry) => entry.method === 'editMessageText');
      expect(edits.length).toBeGreaterThanOrEqual(4);
      expect(edits.every((entry) => entry.body.chat_id === String(OWNER) && entry.body.message_id === status.messageId)).toBe(true);
      expect(edits.some((entry) => entry.body.text === '正在看文件…')).toBe(true);
      for (const entry of fake.sent) {
        if (typeof entry.body.text !== 'string') continue;
        expect(entry.body.text).not.toBe('');
        expect(entry.body.text).not.toContain(' token');
        expect(entry.body.text).not.toContain('数据库');
        expect(entry.body.text).not.toContain('/home/');
      }
      expect(fake.sent.some((entry) => entry.method === 'sendRichMessageDraft' || entry.method === 'sendMessageDraft')).toBe(false);
      expect(fake.sent.some((entry) => entry.method === 'sendRichMessage')).toBe(false);
    } finally {
      releaseFirst();
      releaseSecond();
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('typing is sent immediately and renewed while the run is still going', async () => {
    const fake = startFakeTelegram();
    let release = () => {};
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const provider: ModelProvider = {
      name: 'slow',
      model: 'slow/test',
      async complete() {
        await hold;
        return { text: '好了。', toolCalls: [] };
      },
    };
    const { shell } = await startConnectedTelegram(fake, provider, 'telegram-typing-renew-');
    try {
      fake.push({ update_id: 1, message: { text: '慢慢来', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.filter((entry) => entry.method === 'sendChatAction' && entry.body.action === 'typing').length >= 2, 10_000);
      release();
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'editMessageText' && entry.body.text === '好了。'));
      const actions = fake.sent.filter((entry) => entry.method === 'sendChatAction');
      expect(actions.length).toBeGreaterThanOrEqual(2);
      expect(actions.every((entry) => entry.body.chat_id === String(OWNER) && entry.body.action === 'typing')).toBe(true);
    } finally {
      release();
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a failed run removes its status message and leaves the failure notice last', async () => {
    const fake = startFakeTelegram();
    const provider: ModelProvider = {
      name: 'failing',
      model: 'failing/test',
      async complete(input) {
        await input.onDelta?.('第一段');
        throw new Error('mg_gateway_error: 503 provider down');
      },
    };
    const { shell } = await startConnectedTelegram(fake, provider, 'telegram-stream-fail-');
    try {
      fake.push({ update_id: 1, message: { text: '帮我查一下部署窗口', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'deleteMessage'));
      const status = fake.sent.find((entry) => entry.method === 'sendMessage' && entry.body.text === '正在想…')!;
      expect(fake.sent.some((entry) => entry.method === 'deleteMessage' && entry.body.message_id === status.messageId)).toBe(true);
      await waitUntil(() => fake.sent.some((entry) => (entry.method === 'sendRichMessage' && String(entry.body.rich_message?.markdown).includes('模型线路故障')) || (entry.method === 'sendMessage' && String(entry.body.text).includes('模型线路故障'))), 10_000);
      const deliveries = fake.sent.filter((entry) => ['sendMessage', 'sendRichMessage', 'editMessageText'].includes(entry.method));
      expect(deliveryText(deliveries.at(-1)!)).toContain('模型线路故障');
      expect(fake.sent.some((entry) => entry.method === 'sendRichMessageDraft' || entry.method === 'sendMessageDraft')).toBe(false);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a status request executes without an approval card and carries no token or database path', async () => {
    const fake = startFakeTelegram();
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 's1', toolName: 'propose_command', input: { command: 'status', args: '', reason: '查看状态' } }] },
      { text: '看过状态了。', toolCalls: [] },
    ]);
    const { shell } = await startConnectedTelegram(fake, provider, 'telegram-status-free-');
    try {
      fake.push({ update_id: 1, message: { text: '你现在什么状态', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'editMessageText' && entry.body.text === '看过状态了。'));
      expect(shell.currentProposals()).toHaveLength(0);
      expect(fake.sent.every((entry) => !entry.body.reply_markup?.inline_keyboard)).toBe(true);
      const toolMessage = provider.calls[1]?.messages.find((message) => message.role === 'tool')?.content ?? '';
      expect(toolMessage).not.toContain(' token');
      expect(toolMessage).not.toContain('数据库');
      expect(toolMessage).not.toContain('/home/');
      const texts = fake.sent.filter((entry) => typeof entry.body.text === 'string').map((entry) => entry.body.text).join('\n');
      expect(texts).not.toContain(' token');
      expect(texts).not.toContain('数据库');
      expect(texts).not.toContain('/home/');
      expect(shell.trace.read().some((record) => record.kind === 'command_auto_executed' && record.ok === true)).toBe(true);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);
});

describe('telegram reply bubbles', () => {
  const LONG = '明天的会改到下午三点了，你上午可以慢慢来，不用赶。我把周四那份表格先整理出来，顺手把上周的数字也对了一遍。你回来以后我们再一起过，哪一行不确定就留着，明天问清楚再填。对了，窗台那盆绿萝我挪到有光的地方了，浇水的日子我贴在冰箱上。';

  test('a long reply goes out as ordered bubbles with typing between them', async () => {
    const fake = startFakeTelegram();
    const { shell } = await startConnectedTelegram(fake, new ScriptedProvider([{ text: LONG, toolCalls: [] }]), 'telegram-bubbles-');
    try {
      const expected = humanizeReply(LONG);
      expect(expected.length).toBeGreaterThan(1);
      fake.push({ update_id: 1, message: { text: '说说明天', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'sendRichMessage' && richText(entry.body) === expected.at(-1)));
      const edits = fake.sent.filter((entry) => entry.method === 'editMessageText');
      expect(edits.at(-1)!.body.text).toBe(expected[0]);
      const delivered = fake.sent.filter((entry) => entry.method === 'sendRichMessage' && expected.includes(richText(entry.body)));
      expect(delivered.map((entry) => richText(entry.body))).toEqual(expected.slice(1));
      const finalEditAt = fake.sent.findIndex((entry) => entry.method === 'editMessageText' && entry.body.text === expected[0]);
      expect(fake.sent.slice(finalEditAt).some((entry) => entry.method === 'sendChatAction' && entry.body.action === 'typing')).toBe(true);
      expect(new Set(delivered.map((entry) => entry.messageId)).size).toBe(delivered.length);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a failed first-bubble edit falls back to sending it, so the opening segment is not lost', async () => {
    const reply = '结论：周二。';
    const fake = startFakeTelegram({ editErrorFor: (text) => (text === reply ? 'message is not modified' : undefined) });
    const { shell } = await startConnectedTelegram(fake, new ScriptedProvider([{ text: reply, toolCalls: [] }]), 'telegram-first-edit-fallback-');
    try {
      fake.push({ update_id: 1, message: { text: '定在哪天', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'sendRichMessage' && richText(entry.body) === reply));
      const status = fake.sent.find((entry) => entry.method === 'sendMessage' && entry.body.text === '正在想…')!;
      expect(fake.sent.some((entry) => entry.method === 'deleteMessage' && entry.body.message_id === status.messageId)).toBe(true);
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'telegram_edit_failed' }));
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);

  test('a failed bubble falls back to one message with the rest of the reply', async () => {
    const expected = humanizeReply(LONG);
    const second = expected[1]!;
    const fake = startFakeTelegram({ richErrorFor: (text) => (text === second ? 'bubble rejected' : undefined) });
    const { shell } = await startConnectedTelegram(fake, new ScriptedProvider([{ text: LONG, toolCalls: [] }]), 'telegram-bubbles-fallback-');
    try {
      fake.push({ update_id: 1, message: { text: '说说明天', chat: { id: OWNER, type: 'private' }, from: { id: OWNER } } });
      await waitUntil(() => fake.sent.some((entry) => entry.method === 'sendMessage' && entry.body.text === second));
      expect(fake.sent.some((entry) => entry.method === 'sendRichMessage' && richText(entry.body) === second)).toBe(true);
      expect(shell.trace.read()).toContainEqual(expect.objectContaining({ kind: 'telegram_bubble_fallback', remaining: 1 }));
      expect(fake.sent.some((entry) => entry.method === 'editMessageText' && entry.body.text === expected[0])).toBe(true);
    } finally {
      await shell.stop();
      fake.stop();
    }
  }, 60_000);
});
