import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentTurnReceipt, ChannelContract, ChannelSession } from 'cogmem';
import { coreCommandFor } from '../commands.ts';
import type { CredentialService } from '../credentials.ts';
import type { NativePlugin } from '../plugins/host.ts';
import type { TraceLog } from '../trace.ts';
import type { ChannelRegistry } from './registry.ts';
import type { AttachmentInput } from './multimodal.ts';
import { transcribeAudio } from './asr.ts';
import { toolStageLabel } from './progress.ts';
export interface TelegramShell {
  submit(text: string, channel?: string, onRunStart?: (runId: string) => void): Promise<unknown>; submitWithAttachments?(text: string, attachments: AttachmentInput[], channel?: string, onRunStart?: (runId: string) => void): Promise<unknown>;
  runCommand(name: string, args?: string): Promise<{ text: string }>;
  resendFailedInbound?(id?: string, onRunStart?: (runId: string) => void): { ok: boolean; text: string };
  confirmProposal(id: string): Promise<{ ok: boolean; reason?: string; proposal?: { resultText?: string } }>;
  discardProposal(id: string): unknown;
  reviewCommitmentReceipt(input: {
    sourceEventId: string;
    action: 'confirm' | 'intention' | 'forget';
  }): { text: string };
}
interface TelegramClock {
  now(): number;
  quietWindowOpen(at?: number): boolean;
}
export interface TelegramChannelOptions {
  shell: TelegramShell;
  contract: ChannelContract;
  credentials: Pick<CredentialService, 'use' | 'revoke' | 'requestForOwner' | 'pending' | 'refs'>;
  clock: TelegramClock;
  trace: TraceLog;
  dataDir: string;
}
export interface TelegramChannelPluginOptions {
  contract: ChannelContract;
  dataDir: string;
}
export type TelegramChannelState = 'disconnected' | 'pairing' | 'connected' | 'error';
export interface TelegramChannelStatus {
  state: TelegramChannelState;
  detail?: string;
  pairingCode?: string;
}
interface TelegramConfig {
  credential?: string;
  ownerId?: string;
  apiBase: string;
}
interface TelegramMessage {
  text?: string; caption?: string; photo?: Array<{ file_id?: string; file_size?: number }>; voice?: { file_id?: string; file_size?: number; mime_type?: string };
  chat?: { id?: number | string; type?: string };
  from?: { id?: number | string };
}
interface TelegramCallbackQuery {
  id: string;
  data?: string;
  from?: { id?: number | string };
}
interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}
interface LiveMessage {
  runId: string;
  chatId: string;
  messageId?: number;
  ready: Promise<void>;
  desired: string;
  stages: string[];
  sent?: string;
  failedText?: string;
  lastEditAt: number;
  force: boolean;
  pumping: boolean;
  timer?: ReturnType<typeof setTimeout>;
  wake?: () => void;
  closed: boolean;
  chain: Promise<void>;
}
const DEFAULT_API_BASE = 'https://api.telegram.org';
const PAIRING_TTL_MS = 10 * 60 * 1000;
const POLL_FAILURE_LIMIT = 3;
const EDIT_THROTTLE_MS = 1_000;
const TYPING_INTERVAL_MS = 3_000;
const MAX_MESSAGE_TEXT = 4_096;
const THINKING_TEXT = '正在想…';
const FINALIZING_TEXT = '正在整理回答…';
const BUBBLE_MIN_CHARS = 80;
const BUBBLE_MAX = 4;
const BUBBLE_PAUSE_MS = 600;
const HAS_EMOJI = /\p{Extended_Pictographic}/u;
const EMOJI_CUES: ReadonlyArray<{ pattern: RegExp; emoji: string }> = [
  { pattern: /(?:晚安|睡啦|梦里|困了)/u, emoji: '🌙' },
  { pattern: /(?:谢谢|喜欢|开心|高兴|好呀|哈哈|笑)/u, emoji: '😊' },
  { pattern: /(?:累|难过|抱歉|对不起|哭|疼|失败)/u, emoji: '🥺' },
  { pattern: /(?:吃|饭|饿|喝)/u, emoji: '🍚' },
];
function sentenceUnits(text: string): string[] {
  const paragraphs = text.split(/\n{2,}/u).map((part) => part.trim()).filter(Boolean);
  if (paragraphs.length > 1) return paragraphs;
  return text.split(/(?<=[。！？!?…])|(?<=[.!?])\s+/u).map((part) => part.trim()).filter(Boolean);
}
export function humanizeReply(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed.length < BUBBLE_MIN_CHARS) return [trimmed];
  const units = sentenceUnits(trimmed);
  if (units.length < 2) return [trimmed];
  const target = Math.min(BUBBLE_MAX, Math.max(2, Math.ceil(trimmed.length / 80)));
  const per = Math.ceil(trimmed.length / target);
  // No sticker assets ship with the shell; the only visual is one emoji picked from the reply text.
  const bubbles: string[] = [];
  let current = '';
  for (const unit of units) {
    const joined = current === '' ? unit : current + (/^[A-Za-z0-9]/u.test(unit) && /[A-Za-z0-9.!?]$/u.test(current) ? ' ' : '') + unit;
    if (current !== '' && joined.length > per && bubbles.length < target - 1) {
      bubbles.push(current);
      current = unit;
    } else {
      current = joined;
    }
  }
  if (current !== '') bubbles.push(current);
  if (bubbles.length < 2) return [trimmed];
  if (!HAS_EMOJI.test(trimmed)) {
    const cue = EMOJI_CUES.find(({ pattern }) => pattern.test(trimmed));
    if (cue) bubbles[bubbles.length - 1] = `${bubbles[bubbles.length - 1]} ${cue.emoji}`;
  }
  return bubbles;
}
function field(value: unknown): string | undefined {
  const result = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
  return result === '' ? undefined : result;
}
function readTelegramConfig(dataDir: string): TelegramConfig | undefined {
  const path = join(dataDir, 'telegram-channel.json');
  if (!existsSync(path)) return undefined;
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch (error) { throw new Error(`invalid_telegram_config: ${path}: ${error instanceof Error ? error.message : String(error)}`); }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`invalid_telegram_config: ${path}: expected an object`);
  if (parsed.apiBase !== undefined && typeof parsed.apiBase !== 'string') throw new Error(`invalid_telegram_config: ${path}: apiBase must be a string`);
  const credential = field(parsed.credential);
  const ownerId = field(parsed.ownerId);
  if (ownerId && !credential) throw new Error(`invalid_telegram_config: ${path}: ownerId requires credential`);
  return {
    ...(credential ? { credential } : {}),
    ...(ownerId ? { ownerId } : {}),
    apiBase: (field(parsed.apiBase) ?? DEFAULT_API_BASE).replace(/\/+$/u, ''),
  };
}
class TelegramApi {
  constructor(
    private readonly config: TelegramConfig,
    private readonly token: () => string,
  ) {}
  private async call(method: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.config.apiBase}/bot${this.token()}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      });
    } catch {
      throw new Error(`telegram_${method}_failed: network`);
    }
    const body = await response.json() as { ok?: boolean; result?: unknown; description?: string };
    if (!response.ok || body.ok !== true) throw new Error(`telegram_${method}_failed: ${body.description ?? response.status}`);
    return body.result;
  }
  async getFile(fileId: string): Promise<{ file_path?: string }> { return await this.call('getFile', { file_id: fileId }) as { file_path?: string }; }
  async downloadFile(filePath: string): Promise<Uint8Array> { const response = await fetch(`${this.config.apiBase}/file/bot${this.token()}/${filePath}`); if (!response.ok) throw new Error(`telegram_download_failed: ${response.status}`); return new Uint8Array(await response.arrayBuffer()); }
  async getUpdates(offset: number, signal: AbortSignal): Promise<TelegramUpdate[]> {
    return await this.call('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] }, signal) as TelegramUpdate[];
  }
  async sendMessage(chatId: string, text: string, replyMarkup?: unknown, effectId?: string): Promise<unknown> {
    return await this.call('sendMessage', { chat_id: chatId, text, ...(replyMarkup === undefined ? {} : { reply_markup: replyMarkup }), ...(effectId === undefined ? {} : { message_effect_id: effectId }) });
  }
  async sendRichMessage(chatId: string, markdown: string, replyMarkup?: unknown, effectId?: string): Promise<unknown> {
    return await this.call('sendRichMessage', { chat_id: chatId, rich_message: { markdown }, ...(replyMarkup === undefined ? {} : { reply_markup: replyMarkup }), ...(effectId === undefined ? {} : { message_effect_id: effectId }) });
  }
  async editMessageText(chatId: string, messageId: number, text: string): Promise<void> {
    await this.call('editMessageText', { chat_id: chatId, message_id: messageId, text });
  }
  async sendChatAction(chatId: string, action = 'typing'): Promise<void> {
    await this.call('sendChatAction', { chat_id: chatId, action });
  }
  async deleteMessage(chatId: string, messageId: number): Promise<void> {
    await this.call('deleteMessage', { chat_id: chatId, message_id: messageId });
  }
  async answerCallbackQuery(id: string, text: string): Promise<void> {
    await this.call('answerCallbackQuery', { callback_query_id: id, text });
  }
}
export class TelegramChannel {
  private readonly configPath: string;
  private readonly api: TelegramApi;
  private config: TelegramConfig;
  private session?: ChannelSession;
  private state: TelegramChannelState;
  private pairingCode?: string;
  private pairingExpiresAt = 0;
  private poll?: AbortController;
  private disposed = false;
  private offset = 0;
  private replyRuns = new Set<string>();
  private runChats = new Map<string, string>();
  private live?: LiveMessage;
  private typingChat?: string;
  private typingTimer?: ReturnType<typeof setInterval>;
  private failures = 0;
  private lastError?: string;
  constructor(
    private readonly options: TelegramChannelOptions,
    config?: TelegramConfig,
    initialError?: string,
  ) {
    this.configPath = join(options.dataDir, 'telegram-channel.json');
    this.config = config ?? { apiBase: DEFAULT_API_BASE };
    this.api = new TelegramApi(this.config, () => this.token());
    if (initialError) {
      this.state = 'error';
      this.lastError = initialError;
    } else if (!this.config.credential) {
      this.state = 'disconnected';
    } else if (this.config.ownerId) {
      this.state = 'connected';
      this.registerSession();
    } else {
      this.state = 'pairing';
      this.newPairingCode();
    }
  }
  start(): void {
    if (this.state === 'connected' || this.state === 'pairing') this.startPolling();
  }
  stop(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.discardLive();
    this.stopTyping();
    this.stopPolling();
    this.setOffline();
  }
  card(): TelegramChannelStatus {
    const detail = this.state === 'connected'
      ? `owner ${this.config.ownerId}`
      : this.state === 'pairing'
        ? '把配对码发给 bot'
        : this.state === 'error'
          ? (this.lastError ?? '连接异常')
          : '未填写 Bot Token';
    return {
      state: this.state,
      detail,
      ...(this.state === 'pairing' && this.pairingCode ? { pairingCode: this.pairingCode } : {}),
    };
  }
  beginConnect(credential: string): TelegramChannelStatus {
    this.stopPolling();
    this.setOffline();
    const previous = this.config.credential;
    if (previous && previous !== credential) this.options.credentials.revoke(previous);
    this.session = undefined;
    this.replyRuns.clear();
    this.runChats.clear();
    this.discardLive();
    this.stopTyping();
    this.config = { apiBase: this.config.apiBase, credential };
    this.persist();
    this.state = 'pairing';
    this.lastError = undefined;
    this.failures = 0;
    this.newPairingCode();
    this.startPolling();
    this.options.trace.append('telegram_connect_started', { credential });
    return this.card();
  }
  disconnect(): TelegramChannelStatus {
    this.stopPolling();
    this.setOffline();
    if (this.config.credential) this.options.credentials.revoke(this.config.credential);
    this.session = undefined;
    this.replyRuns.clear();
    this.runChats.clear();
    this.discardLive();
    this.stopTyping();
    this.pairingCode = undefined;
    this.pairingExpiresAt = 0;
    this.state = 'disconnected';
    this.lastError = undefined;
    this.failures = 0;
    this.config = { apiBase: this.config.apiBase };
    this.persist();
    this.options.trace.append('telegram_disconnected', {});
    return this.card();
  }
  onBusEvent(name: string, payload: any, ctx?: { runId?: string }): void {
    if (name === 'agent_start') {
      const runId = ctx?.runId;
      const chatId = typeof runId === 'string' ? this.runChats.get(runId) : undefined;
      if (typeof runId === 'string' && chatId) {
        this.startTyping(chatId);
        this.openLive(runId, chatId);
      }
      return;
    }
    if (name === 'tool_execution_start') {
      const runId = ctx?.runId;
      if (typeof runId === 'string') this.setLiveStage(runId, toolStageLabel(payload?.toolName));
      return;
    }
    if (name === 'tool_execution_end') {
      const runId = ctx?.runId;
      if (typeof runId === 'string') this.setLiveStage(runId, FINALIZING_TEXT);
      return;
    }
    if (name === 'message_update') {
      const runId = ctx?.runId;
      const text = payload?.message?.content;
      if (typeof runId === 'string' && payload?.message?.role === 'assistant' && typeof text === 'string' && text !== '') this.updateLiveBody(runId, text);
      return;
    }
    if (name === 'agent_end') {
      const runId = ctx?.runId;
      if (runId !== undefined) {
        const chatId = this.runChats.get(runId);
        this.runChats.delete(runId);
        if (chatId) this.stopTypingIfIdle(chatId);
      }
      if (typeof runId === 'string') this.replyRuns.delete(runId);
      if (typeof runId === 'string') this.finishLive(runId, payload?.summary);
      return;
    }
    if (name === 'companion_inbound_failed') {
      if (payload?.channel !== this.session?.channelId || typeof payload?.id !== 'string') return;
      this.stopTypingIfIdle(undefined);
      const reason = typeof payload.error === 'string' && payload.error !== '' ? `原因：${payload.error.slice(0, 200)}` : '';
      void this.send(`模型线路故障，这句我没回答。${reason}`, { inline_keyboard: [[{ text: '重发', callback_data: `resend:${payload.id}` }]] });
      return;
    }
    if (name === 'companion_command_proposal') {
      this.onProposal(payload?.proposal);
      return;
    }
    if (name === 'companion_notice' && typeof payload?.text === 'string' && payload.text !== '') return void this.send(payload.text);
    if (name === 'companion_emergence') void this.onEmergence(payload);
  }
  private startTyping(chatId: string): void {
    if (this.disposed || this.state !== 'connected') return;
    if (this.typingChat !== chatId) {
      this.stopTyping();
      this.typingChat = chatId;
    }
    if (this.typingTimer) return;
    this.sendTyping();
    this.typingTimer = setInterval(() => this.sendTyping(), TYPING_INTERVAL_MS);
    this.typingTimer.unref?.();
  }
  private sendTyping(): void {
    const chatId = this.typingChat;
    if (!chatId) return;
    void this.api.sendChatAction(chatId, 'typing').catch((error) => {
      this.options.trace.append('telegram_typing_failed', { message: error instanceof Error ? error.message : String(error) });
    });
  }
  private stopTyping(chatId?: string): void {
    if (chatId && this.typingChat !== chatId) return;
    if (this.typingTimer) clearInterval(this.typingTimer);
    this.typingTimer = undefined;
    this.typingChat = undefined;
  }
  private stopTypingIfIdle(chatId: string | undefined): void {
    if (chatId && [...this.runChats.values()].includes(chatId)) return;
    if (this.runChats.size > 0) return;
    this.stopTyping();
  }
  private openLive(runId: string, chatId: string): void {
    this.discardLive();
    if (this.disposed || this.state !== 'connected') return;
    const live: LiveMessage = {
      runId, chatId, desired: THINKING_TEXT, stages: [], lastEditAt: 0, force: true, pumping: false, closed: false, chain: Promise.resolve(),
      ready: Promise.resolve(),
    };
    this.live = live;
    live.ready = (async () => {
      try {
        const sent = await this.api.sendMessage(chatId, THINKING_TEXT);
        const id = sent && typeof sent === 'object' && 'message_id' in sent ? sent.message_id : undefined;
        live.messageId = typeof id === 'number' ? id : 1;
        live.sent = THINKING_TEXT;
        live.lastEditAt = 0;
      } catch (error) {
        live.closed = true;
        this.options.trace.append('telegram_status_failed', { message: error instanceof Error ? error.message : String(error) });
      }
    })();
  }
  private setLiveStage(runId: string, text: string): void {
    const live = this.live;
    if (!live || live.runId !== runId) return;
    live.stages.push(text);
    live.desired = text;
    this.wakeLive(live);
    this.startLivePump(live);
  }
  private updateLiveBody(runId: string, text: string): void {
    const live = this.live;
    if (!live || live.runId !== runId) return;
    live.desired = text.slice(0, MAX_MESSAGE_TEXT);
    this.startLivePump(live);
  }
  private scheduleLiveEdit(live: LiveMessage, text: string, force = false): void {
    if (live.closed) return;
    live.desired = text.slice(0, MAX_MESSAGE_TEXT);
    if (force) {
      live.force = true;
      this.wakeLive(live);
    }
    this.startLivePump(live);
  }
  private wakeLive(live: LiveMessage): void {
    clearTimeout(live.timer);
    live.timer = undefined;
    const wake = live.wake;
    live.wake = undefined;
    wake?.();
  }
  private startLivePump(live: LiveMessage): void {
    if (live.closed || live.pumping) return;
    live.pumping = true;
    live.chain = live.chain.then(async () => {
      try {
        await live.ready;
        if (live.messageId === undefined) return;
        while (!live.closed) {
          if (live.stages.length === 0 && !live.force && live.desired === live.sent) break;
          const wait = Math.max(0, EDIT_THROTTLE_MS - (Date.now() - live.lastEditAt));
          if (wait > 0) {
            await new Promise<void>((resolve) => {
              live.wake = resolve;
              live.timer = setTimeout(() => {
                live.timer = undefined;
                live.wake = undefined;
                resolve();
              }, wait);
              live.timer.unref?.();
            });
            continue;
          }
          let next: string;
          if (live.stages.length > 0) {
            next = live.stages.shift()!;
          } else {
            live.force = false;
            next = live.desired;
          }
          if (next === live.sent) continue;
          live.sent = next;
          live.lastEditAt = Date.now();
          try {
            await this.api.editMessageText(live.chatId, live.messageId!, next);
            live.failedText = undefined;
          } catch (error) {
            live.failedText = next;
            this.options.trace.append('telegram_edit_failed', { message: error instanceof Error ? error.message : String(error) });
          }
        }
      } finally {
        live.pumping = false;
      }
    });
  }
  private finishLive(runId: string, summary: any): void {
    const live = this.live;
    if (!live || live.runId !== runId) return;
    this.live = undefined;
    this.wakeLive(live);
    const failed = summary?.stopReason === 'run_error' || summary?.stopReason === 'run_aborted';
    const text = typeof summary?.lastAssistantText === 'string' ? summary.lastAssistantText : typeof summary?.assistantText === 'string' ? summary.assistantText : '';
    if (failed || text.trim() === '') {
      live.closed = true;
      void live.ready.then(async () => {
        if (live.messageId === undefined) return;
        try {
          await this.api.deleteMessage(live.chatId, live.messageId);
        } catch (error) {
          this.options.trace.append('telegram_status_delete_failed', { message: error instanceof Error ? error.message : String(error) });
        }
      });
      return;
    }
    if (text.length > MAX_MESSAGE_TEXT) {
      live.closed = true;
      void live.ready.then(async () => {
        if (live.messageId !== undefined) {
          try { await this.api.deleteMessage(live.chatId, live.messageId); } catch {}
        }
        await this.send(text);
      });
      return;
    }
    const bubbles = humanizeReply(text);
    void live.ready.then(() => {
      if (live.messageId === undefined) {
        void this.send(text);
        return;
      }
      this.scheduleLiveEdit(live, bubbles[0]!, true);
      void live.chain.then(async () => {
        live.closed = true;
        if (live.failedText === bubbles[0]) {
          try {
            await this.api.deleteMessage(live.chatId, live.messageId!);
          } catch {}
          await this.send(bubbles[0]!);
        }
        if (bubbles.length > 1) void this.sendBubbles(bubbles.slice(1));
      });
    });
  }
  private async sendBubbles(bubbles: string[]): Promise<void> {
    const chatId = this.config.ownerId;
    if (!chatId) return;
    for (const [index, bubble] of bubbles.entries()) {
      try {
        await this.api.sendChatAction(chatId, 'typing');
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, BUBBLE_PAUSE_MS));
      try {
        await this.api.sendRichMessage(chatId, bubble);
      } catch (error) {
        this.options.trace.append('telegram_bubble_fallback', { message: error instanceof Error ? error.message : String(error), remaining: bubbles.length - index });
        await this.send(bubbles.slice(index).join('\n\n'));
        return;
      }
    }
  }
  private discardLive(): void {
    const live = this.live;
    if (!live) return;
    live.closed = true;
    this.wakeLive(live);
    this.live = undefined;
  }
  private token(): string {
    if (!this.config.credential) throw new Error('telegram_credential_missing');
    const token = this.options.credentials.use(this.config.credential, 'telegram-channel').token;
    if (!token) throw new Error(`credential_field_missing: ${this.config.credential} has no token`);
    return token;
  }
  private newPairingCode(): void {
    this.pairingCode = randomBytes(3).toString('hex').toUpperCase();
    this.pairingExpiresAt = this.options.clock.now() + PAIRING_TTL_MS;
  }
  private persist(): void {
    mkdirSync(dirname(this.configPath), { recursive: true, mode: 0o700 });
    const data: Record<string, string> = { apiBase: this.config.apiBase };
    if (this.config.credential) data.credential = this.config.credential;
    if (this.config.ownerId) data.ownerId = this.config.ownerId;
    writeFileSync(this.configPath, `${JSON.stringify(data)}\n`, { mode: 0o600 });
    chmodSync(this.configPath, 0o600);
  }
  private registerSession(): void {
    const ownerId = this.config.ownerId;
    if (!ownerId) return;
    this.session = this.options.contract.register({
      channelId: `telegram:${ownerId}`,
      occasion: 'private',
      accounts: [{ accountId: ownerId, role: 'owner' }],
      reachability: 'online',
      interruptibility: 'normal',
    });
    this.options.contract.presence(this.session, { reachability: 'online', ownerActivity: 'idle' });
  }
  private setOnline(): void {
    if (this.session) this.options.contract.presence(this.session, { reachability: 'online', ownerActivity: 'idle' });
  }
  private setOffline(): void {
    if (!this.session) return;
    try {
      this.options.contract.presence(this.session, { reachability: 'offline', ownerActivity: 'away' });
    } catch {}
  }
  private startPolling(): void {
    if (this.disposed || this.poll || !this.config.credential) return;
    this.poll = new AbortController();
    void this.pollLoop(this.poll.signal);
  }
  private stopPolling(): void {
    this.poll?.abort();
    this.poll = undefined;
  }
  private async pollLoop(signal: AbortSignal): Promise<void> {
    while (!this.disposed && !signal.aborted) {
      try {
        const updates = await this.api.getUpdates(this.offset, signal);
        for (const update of updates) {
          this.offset = Math.max(this.offset, update.update_id + 1);
          await this.handleUpdate(update);
        }
        this.failures = 0;
        this.lastError = undefined;
        if (this.state === 'error') {
          this.state = this.config.ownerId ? 'connected' : 'pairing';
          this.setOnline();
        }
      } catch (error) {
        if (this.disposed || signal.aborted) return;
        this.failures += 1;
        this.lastError = error instanceof Error ? error.message : String(error);
        this.options.trace.append('telegram_poll_failed', { message: this.lastError });
        if (this.failures >= POLL_FAILURE_LIMIT) {
          this.state = 'error';
          this.setOffline();
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1_000);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
      }
    }
  }
  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.callback_query) {
      if (this.state === 'connected') await this.onCallback(update.callback_query);
      return;
    }
    const message = update.message; if (!message || message.chat?.id === undefined || message.from?.id === undefined) return; const hasPhoto = Array.isArray(message.photo) && message.photo.length > 0; const hasVoice = message.voice !== undefined; if (!message.text && !hasPhoto && !hasVoice) return;
    const chatId = String(message.chat.id);
    if (message.chat.type !== 'private' || (this.state === 'connected' && chatId !== this.config.ownerId)) {
      return void this.options.trace.append('telegram_chat_refused', { chatId, reason: message.chat.type !== 'private' ? 'not_private' : 'not_owner' });
    }
    if (this.state === 'pairing') { if (message.text) this.tryPair(message); return; }
    if (this.state !== 'connected' || !this.session) return;
    const accountId = String(message.from.id); if (hasVoice) return void await this.handleVoice(message, accountId, chatId); if (hasPhoto) return void await this.handlePhoto(message, accountId, chatId); if (!message.text) return;
    let ingress: { role?: string; text?: string };
    try {
      ingress = this.options.contract.ingest(this.session, { accountId, text: message.text, at: this.options.clock.now() });
    } catch (error) {
      this.options.trace.append('telegram_ingress_failed', { message: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (ingress.role !== 'owner' || !ingress.text) {
      this.options.trace.append('telegram_message_refused', { accountId, chatId });
      return;
    }
    this.options.contract.presence(this.session, { reachability: 'online', ownerActivity: 'active' });
    const [name = '', ...rest] = ingress.text.startsWith('/') ? ingress.text.slice(1).split(/\s+/u) : [];
    if (coreCommandFor(name, 'resident')) {
      this.startTyping(chatId);
      try {
        await this.send((await this.options.shell.runCommand(name, rest.join(' '))).text);
      } finally {
        this.stopTypingIfIdle(chatId);
      }
      return;
    }
    this.submitText(ingress.text, this.session.channelId, chatId);
  }
  private async handleVoice(message: TelegramMessage, accountId: string, chatId: string): Promise<void> { const voice = message.voice; const size = voice?.file_size ?? 0; if (!voice?.file_id || size <= 0) { this.options.trace.append('telegram_voice_empty', { chatId }); await this.send('这段语音是空的或无法读取，我听不了。请重新发一段语音，或者把内容打成文字发给我。'); return; } const mime = voice.mime_type ?? 'audio/ogg'; try { const file = await this.api.getFile(voice.file_id); if (!file.file_path) throw new Error('telegram_getfile_no_path'); const bytes = await this.api.downloadFile(file.file_path); if (bytes.length === 0) throw new Error('empty_voice'); const ref = `attachment:${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}`; const seenDb = (this.options.shell as unknown as { kernel?: { eventStore: { getDatabase(): { query(sql: string): { get(...args: unknown[]): unknown } } } } }).kernel?.eventStore.getDatabase(); const seenProject = (this.options.shell as unknown as { config?: { projectId?: string } }).config?.projectId ?? ''; if (seenProject && seenDb?.query("SELECT 1 AS hit FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND role = 'user' AND payload_json LIKE ? AND payload_json NOT LIKE '%转写失败%' LIMIT 1").get(seenProject, `%${ref}%`)) { this.options.trace.append('telegram_voice_duplicate', { chatId, ref, bytes: bytes.length }); await this.send('这条语音和之前那条相同，已经记过了，不重复入账。'); return; } let transcript = ''; let failure = ''; try { transcript = await transcribeAudio(bytes, mime, (state) => this.options.trace.append('telegram_voice_pregate', { chatId, state })); if (!transcript.trim()) throw new Error('asr_empty'); } catch (error) { failure = error instanceof Error ? error.message : String(error); } const failed = failure !== ''; const text = failed ? `（收到一条语音消息，但转写失败：${failure}。我没有听清内容，不会编造）` : transcript.trim(); this.options.trace.append(failed ? 'telegram_voice_transcription_failed' : 'telegram_voice_transcribed', { chatId, bytes: bytes.length, ...(failed ? { reason: failure } : { chars: text.length }) }); let ingress: { role?: string; text?: string }; try { ingress = this.options.contract.ingest(this.session!, { accountId, text, at: this.options.clock.now() }); } catch (error) { this.options.trace.append('telegram_ingress_failed', { message: error instanceof Error ? error.message : String(error) }); return; } if (ingress.role !== 'owner' || !ingress.text) return; this.options.contract.presence(this.session!, { reachability: 'online', ownerActivity: 'active' }); this.submitAttachments(ingress.text, [{ kind: 'voice', mime, bytes, ...(failed ? {} : { transcript: text }) }], this.session!.channelId, chatId); if (failed) await this.send('这段语音转写失败了，保留了语音引用，但不知道内容，不会编造。请重发语音或把内容打成文字发给我。'); } catch (error) { this.options.trace.append('telegram_voice_failed', { chatId, message: error instanceof Error ? error.message : String(error) }); await this.send('这段语音我下载不了或读取失败，没有记入，也不会编造内容。请重发语音或把内容打成文字发给我。'); } }
  private async handlePhoto(message: TelegramMessage, accountId: string, chatId: string): Promise<void> { const photos = message.photo ?? []; const pick = photos[photos.length - 1]; if (!pick?.file_id) return; try { const file = await this.api.getFile(pick.file_id); if (!file.file_path) throw new Error('telegram_getfile_no_path'); const bytes = await this.api.downloadFile(file.file_path); const caption = (message.caption ?? '').trim() || '请看我发的这张图片'; let ingress: { role?: string; text?: string }; try { ingress = this.options.contract.ingest(this.session!, { accountId, text: caption, at: this.options.clock.now() }); } catch (error) { this.options.trace.append('telegram_ingress_failed', { message: error instanceof Error ? error.message : String(error) }); return; } if (ingress.role !== 'owner' || !ingress.text) return; this.options.contract.presence(this.session!, { reachability: 'online', ownerActivity: 'active' }); this.submitAttachments(ingress.text, [{ kind: 'image', mime: 'image/jpeg', bytes }], this.session!.channelId, chatId); } catch (error) { this.options.trace.append('telegram_photo_failed', { chatId, message: error instanceof Error ? error.message : String(error) }); await this.send('这张图片无法读取或已损坏，我没有记入。'); } }
  private submitAttachments(text: string, attachments: AttachmentInput[], channelId: string, chatId: string): void { if (!this.options.shell.submitWithAttachments) { void this.send('当前渠道不支持图片附件。'); return; } this.startTyping(chatId); let runId: string | undefined; void this.options.shell.submitWithAttachments(text, attachments, channelId, (started) => { runId = started; this.replyRuns.add(started); this.runChats.set(started, chatId); }).then(() => this.stopTypingIfIdle(chatId), (error) => { if (runId) { this.replyRuns.delete(runId); this.runChats.delete(runId); } this.stopTypingIfIdle(chatId); const message = error instanceof Error ? error.message : String(error); this.options.trace.append('telegram_attachment_rejected', { chatId, message }); void this.send('这张图片无法识别、格式不支持或已损坏，我没有记入。请重新选择图片再发。'); }); }
  private submitText(text: string, channelId: string, chatId: string): void {
    this.startTyping(chatId);
    let runId: string | undefined;
    void this.options.shell.submit(text, channelId, (started) => {
      runId = started;
      this.replyRuns.add(started);
      this.runChats.set(started, chatId);
    }).then(() => this.stopTypingIfIdle(chatId), (error) => {
      if (runId) {
        this.replyRuns.delete(runId);
        this.runChats.delete(runId);
      }
      this.stopTypingIfIdle(chatId);
      this.options.trace.append('telegram_submit_failed', { message: error instanceof Error ? error.message : String(error) });
    });
  }
  private tryPair(message: TelegramMessage): void {
    const text = message.text?.trim().toUpperCase() ?? '';
    const ownerId = String(message.from?.id ?? '');
    const chatId = String(message.chat?.id ?? '');
    if (!this.pairingCode || !ownerId || !chatId) {
      this.options.trace.append('telegram_pairing_refused', { reason: 'unavailable' });
      return;
    }
    if (this.options.clock.now() > this.pairingExpiresAt) {
      this.newPairingCode();
      this.options.trace.append('telegram_pairing_expired', {});
      return;
    }
    if (text !== this.pairingCode) {
      this.options.trace.append('telegram_pairing_refused', { reason: 'code_mismatch', accountId: ownerId });
      return;
    }
    this.config = { ...this.config, ownerId };
    this.persist();
    this.pairingCode = undefined;
    this.pairingExpiresAt = 0;
    this.state = 'connected';
    this.lastError = undefined;
    this.registerSession();
    this.options.trace.append('telegram_paired', { ownerId, chatId });
    void this.send('已绑定。现在可以直接和同伴对话。');
  }
  private onProposal(proposal: any): void {
    if (this.state !== 'connected' || !proposal || proposal.status !== 'pending' || typeof proposal.id !== 'string') return;
    if (proposal.kind === 'credential') {
      void this.send(`凭据请求：${proposal.reason ?? proposal.id}\n请在终端或星海的保密输入面填写。`);
      return;
    }
    if (proposal.kind === 'plugin') {
      void this.send(`插件提案：${proposal.name ?? proposal.id}\n${proposal.purpose ?? proposal.reason ?? ''}\n请到终端或星海批准。`);
      return;
    }
    const title = `提案：/${proposal.command ?? ''} ${proposal.args ?? ''}`.trim();
    void this.send(
      `${title}\n${proposal.purpose ?? proposal.reason ?? ''}`,
      { inline_keyboard: [[
        { text: '批准', callback_data: `confirm:${proposal.id}` },
        { text: '作废', callback_data: `discard:${proposal.id}` },
      ]] },
    );
  }
  private async onCallback(query: TelegramCallbackQuery): Promise<void> {
    const accountId = String(query.from?.id ?? '');
    const receipt = (query.data ?? '').split('|');
    if (receipt[0] === 'receipt' && receipt.length === 3) {
      const action = receipt[2];
      if (accountId !== this.config.ownerId || (action !== 'confirm' && action !== 'intention' && action !== 'forget')) {
        await this.answer(query.id, '拒绝：仅登记的 owner 可确认回执。');
        return;
      }
      const result = this.options.shell.reviewCommitmentReceipt({ sourceEventId: receipt[1]!, action });
      this.options.trace.append('telegram_receipt', { accountId, action, ok: true });
      await this.answer(query.id, result.text);
      await this.send(result.text);
      return;
    }
    const [action, id] = (query.data ?? '').split(':');
    if (accountId !== this.config.ownerId || !id || (action !== 'confirm' && action !== 'discard' && action !== 'resend')) {
      this.options.trace.append('telegram_approval_refused', { accountId, data: query.data ?? '' });
      await this.answer(query.id, '拒绝：仅登记的 owner 可批准。');
      return;
    }
    if (action === 'resend') {
      const result = this.options.shell.resendFailedInbound?.(id, (runId) => {
        this.replyRuns.add(runId);
        this.runChats.set(runId, this.config.ownerId!);
      }) ?? { ok: false, text: '没有可重发的原文。' };
      this.options.trace.append('telegram_resend', { accountId, id, ok: result.ok });
      await this.answer(query.id, result.ok ? '重发中。' : result.text);
      return;
    }
    let text: string;
    let ok = true;
    if (action === 'discard') {
      this.options.shell.discardProposal(id);
      text = '已作废。';
    } else {
      const result = await this.options.shell.confirmProposal(id);
      ok = result.ok;
      text = result.ok ? (result.proposal?.resultText ?? '已执行。') : (result.reason ?? '未执行。');
    }
    this.options.trace.append('telegram_approval', { accountId, id, action, ok });
    await this.answer(query.id, text);
    await this.send(text);
  }
  private async onEmergence(payload: any): Promise<void> {
    if (this.state !== 'connected' || typeof payload?.id !== 'string' || typeof payload?.text !== 'string' || payload.text === '') return;
    if (payload.channelId !== undefined && payload.channelId !== this.session?.channelId) return;
    if (this.options.clock.quietWindowOpen(this.options.clock.now())) {
      this.options.trace.append('telegram_surfacing_quiet', { candidateId: payload.id });
      return;
    }
    if (!this.session) return;
    if (payload.strength === 'incidental') {
      this.options.trace.append('telegram_surfacing_incidental', { candidateId: payload.id });
      return;
    }
    const delivery = this.options.contract.deliver(this.session, {
      candidateId: payload.id,
      strength: payload.strength === 'incidental' ? 'incidental' : 'proactive',
      text: payload.text,
      ...(typeof payload.reason === 'string' ? { reason: payload.reason } : {}),
    });
    this.options.trace.append('telegram_surfacing', { candidateId: payload.id, outcome: delivery.outcome });
    if (delivery.outcome === 'delivered') await this.send(payload.text);
  }
  onReceipt(receipt: AgentTurnReceipt): void {
    if (this.state !== 'connected' || !receipt?.sourceEventId) return;
    void this.send(receipt.text, {
      inline_keyboard: [[
        { text: '对', callback_data: `receipt|${receipt.sourceEventId}|confirm` },
        { text: '只是打算，不用提醒', callback_data: `receipt|${receipt.sourceEventId}|intention` },
        { text: '别记', callback_data: `receipt|${receipt.sourceEventId}|forget` },
      ]],
    });
  }
  private async answer(callbackId: string, text: string): Promise<void> {
    try {
      await this.api.answerCallbackQuery(callbackId, text);
    } catch (error) {
      this.options.trace.append('telegram_callback_failed', { message: error instanceof Error ? error.message : String(error) });
    }
  }
  private async send(text: string, replyMarkup?: unknown, effectId?: string): Promise<void> {
    if (this.disposed || this.state !== 'connected' || !this.config.ownerId) return;
    if (text.length <= 32768) {
      try {
        await this.api.sendRichMessage(this.config.ownerId, text, replyMarkup, effectId);
        return;
      } catch (error) {
        this.options.trace.append('telegram_rich_fallback', { message: error instanceof Error ? error.message : String(error) });
      }
    }
    try {
      await this.api.sendMessage(this.config.ownerId, text, replyMarkup, effectId);
    } catch (error) {
      this.options.trace.append('telegram_send_failed', { message: error instanceof Error ? error.message : String(error) });
    }
  }
}
export function telegramChannelPlugin(options: TelegramChannelPluginOptions): NativePlugin {
  return {
    name: 'telegram-channel',
    inject: ['shell', 'credentials', 'clock', 'trace', 'channelRegistry', 'eventBus'],
    apply(ctx) {
      let config: TelegramConfig | undefined;
      let error: string | undefined;
      try {
        config = readTelegramConfig(options.dataDir);
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
        ctx.getService<TraceLog>('trace').append('telegram_config_invalid', { message: error });
      }
      const credentials = ctx.getService<Pick<CredentialService, 'use' | 'revoke' | 'requestForOwner' | 'pending' | 'refs'>>('credentials');
      const channel = new TelegramChannel({
        shell: ctx.getService<TelegramShell>('shell'),
        contract: options.contract,
        credentials,
        clock: ctx.getService<TelegramClock>('clock'),
        trace: ctx.getService<TraceLog>('trace'),
        dataDir: options.dataDir,
      }, config, error);
      ctx.provide('telegramChannel', channel);
      ctx.on('commitment_receipt', (receipt: AgentTurnReceipt) => channel.onReceipt(receipt));
      const configFields = [{ name: 'token', label: 'Bot Token', secret: true }];
      const allowedOrigins = ['https://api.telegram.org'];
      const unregister = ctx.getService<ChannelRegistry>('channelRegistry').register({
        id: 'telegram',
        name: 'Telegram',
        config: configFields,
        allowedOrigins,
        status: () => channel.card(),
        begin: () => {
          const before = new Set(credentials.pending().map((entry) => entry.id));
          void credentials.requestForOwner({
            service: 'telegram-bot',
            purpose: '连接 Telegram 渠道',
            requestedBy: 'web:channels',
            fields: configFields,
            allowedOrigins,
          });
          const request = credentials.pending().find((entry) => !before.has(entry.id));
          return request ? { ok: true, requestId: request.id } : { ok: false, error: 'credential_request_failed' };
        },
        start: (ref) => {
          const value = ref.trim();
          if (!value || !credentials.refs().some((entry) => entry.ref === value && entry.service === 'telegram-bot')) {
            return { ok: false, error: 'credential_not_found' };
          }
          channel.beginConnect(value);
          return { ok: true };
        },
        disconnect: () => {
          channel.disconnect();
          return { ok: true };
        },
      });
      for (const name of ['agent_start', 'tool_execution_start', 'tool_execution_end', 'message_update', 'agent_end', 'companion_inbound_failed', 'companion_command_proposal', 'companion_notice', 'companion_emergence']) {
        ctx.on(name, (payload: any, busCtx?: { runId?: string }) => channel.onBusEvent(name, payload, busCtx));
      }
      channel.start();
      ctx.dispose(() => {
        unregister();
        channel.stop();
      });
    },
  };
}
