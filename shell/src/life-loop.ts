import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { localDateFor } from 'cogmem';
import { advanceActiveGoals } from './plugins/goal-autonomy.ts';
import type { CompanionShell } from './app.ts';
export interface LifeEntry {
  at: number;
  item: 'diary' | 'memory-review' | 'notes' | 'external';
  summary: string;
  source?: string;
  tokens: number;
  outcome?: string;
}
interface LifeState {
  lastRunAt: number;
  cursor: number;
  entries: LifeEntry[];
  day: string;
  spent: number;
  sourceIndex: number;
  goalStatus?: Record<string, { at: number; outcome: string; delivered: boolean; note: string }>; goalHistory?: Array<{ goalId: string; at: number; outcome: string; delivered: boolean; note: string }>;
}
const ITEMS: LifeEntry['item'][] = ['diary', 'memory-review', 'notes', 'external'];
const QUIET_ITEMS: LifeEntry['item'][] = ['diary', 'notes'];
const RUN_EVERY_MS = 6 * 60 * 60_000;
const MAX_ENTRIES = 100;
const DAILY_TOKEN_BUDGET = 400;
function publicUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') || host === '0.0.0.0' || host === '::1' || host.startsWith('127.') || host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('169.254.') || /^172\.(1[6-9]|2\d|3[01])\./u.test(host)) return undefined;
    return url;
  } catch { return undefined; }
}
export class LifeLoop {
  private readonly path: string;
  constructor(private readonly shell: CompanionShell) {
    this.path = join(shell.config.dataDir, 'life.json');
  }
  enabled(): boolean {
    return process.env.COG_LIFE_LOOP !== 'off';
  }
  entries(limit = 20): LifeEntry[] {
    return this.read().entries.slice(-limit).reverse();
  }
  async tick(at = this.shell.now()): Promise<void> {
    if (!this.enabled() || this.shell.machine.state !== 'IDLE') return;
    const state = this.read();
    if (at - state.lastRunAt < RUN_EVERY_MS) return;
    const quiet = this.quiet(at);
    const day = localDateFor(at, this.shell.config.timeZone);
    if (state.day !== day) { state.day = day; state.spent = 0; }
    const item = (quiet ? QUIET_ITEMS : ITEMS)[state.cursor % (quiet ? QUIET_ITEMS.length : ITEMS.length)]!;
    state.cursor += 1;
    state.lastRunAt = at; const goalDecisions = await this.advanceGoals(at, state);
    if (state.spent >= DAILY_TOKEN_BUDGET) { state.entries.push({ at, item, summary: '生活记录：今天的预算用完了，这项跳过。', tokens: 0 }); this.write(state); return; }
    try {
      if (item === 'diary') await this.diary(state, at);
      else if (item === 'memory-review') await this.memoryReview(state, at);
      else if (item === 'notes') this.notes(state, at);
      else await this.external(state, at);
    } catch (error) {
      this.shell.trace.append('life_item_failed', { item, message: error instanceof Error ? error.message : String(error) }, at);
    }
    state.spent += state.entries.at(-1)?.tokens ?? 0;
    state.entries = state.entries.slice(-MAX_ENTRIES);
    this.write(state);
  }
  private async diary(state: LifeState, at: number): Promise<void> {
    const open = this.shell.kernel.commitments.list({ projectId: this.shell.config.projectId, now: at, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
    const fallback = `生活记录：今天有 ${open.length} 件未完成的事，我先整理自己的笔记。`;
    let summary = fallback;
    let tokens = 0;
    if (this.shell.modelRouter && this.shell.modelRouter.name !== 'scripted' && state.spent < DAILY_TOKEN_BUDGET) {
      try {
        const turn = await this.shell.modelRouter.complete({ messages: [{ role: 'user', content: `你是住在主人电脑里的伙伴。写一段 2-3 句的中文生活日记，只写你此刻在整理的记忆与感受，不编造主人的新事实。已知未完成事项 ${open.length} 件。` }], tools: [], systemPrompt: '你是主人的长期伙伴，写自己的日记，不冒充主人，不编造事实。', model: this.shell.modelRouter.model, signal: AbortSignal.timeout(8_000) });
        const text = turn.text.trim().slice(0, 200);
        if (text) summary = text;
        tokens = ((turn.usage?.input ?? 0) + (turn.usage?.output ?? 0)) || Math.ceil(text.length / 2);
      } catch (error) {
        this.shell.trace.append('life_diary_fallback', { message: error instanceof Error ? error.message : String(error) }, at);
      }
    }
    this.shell.backend.recordRuntimeText({ projectId: this.shell.config.projectId, kind: 'life.diary', text: summary });
    state.entries.push({ at, item: 'diary', summary, tokens: tokens || Math.ceil(summary.length / 2) });
    this.shell.trace.append('life_diary', { projectId: this.shell.config.projectId, summary }, at);
  }
  private notes(state: LifeState, at: number): void { const summary = '生活记录：把最近的线索按人物、地点、时间重新摆了一遍。'; this.shell.backend.recordRuntimeText({ projectId: this.shell.config.projectId, kind: 'life.note', text: summary }); state.entries.push({ at, item: 'notes', summary, tokens: Math.ceil(summary.length / 2) }); this.shell.trace.append('life_notes', { projectId: this.shell.config.projectId }, at); }
  private async memoryReview(state: LifeState, at: number): Promise<void> {
    const due = this.shell.kernel.commitments.list({ projectId: this.shell.config.projectId, now: at, limit: 20, statuses: ['due_soon', 'overdue'] }).filter((entry) => entry.surfacedAt === undefined);
    if (due.length === 0) {
      state.entries.push({ at, item: 'memory-review', summary: '生活记录：翻了一遍记忆，没有快到期的承诺。', tokens: 16 });
      return;
    }
    const target = due[0]!;
    const text = `我翻记忆时看到「${target.content}」${target.status === 'overdue' ? '已经过期' : '快到期了'}，要不要先处理？`;
    const gated = await this.shell.proactivity.admit([{ id: `life:commitment:${target.commitmentId}`, text, reason: '生活清单发现可帮忙的事', source: 'commitment', urgent: true, observedAt: at }], at);
    const outcome = gated.outcomes[0]?.outcome ?? 'suppressed';
    state.entries.push({ at, item: 'memory-review', summary: outcome === 'delivered' ? text : `生活记录：发现「${target.content}」，但${outcome === 'quiet' ? '现在是静默时段' : '过滤后没有打扰主人'}。`, tokens: 24, outcome, ...(target.sourceRefs?.[0]?.eventId ? { source: target.sourceRefs[0].eventId } : {}) });
    if (gated.admitted.length > 0) {
      for (const candidate of gated.admitted) {
        void this.shell.host.bus.emit('companion_emergence', { id: candidate.id, reason: '生活清单', text: candidate.text, strength: 'proactive', channelId: this.shell.currentChannelId() });
      }
    }
    this.shell.trace.append('life_memory_review', { projectId: this.shell.config.projectId, outcome, commitmentId: target.commitmentId }, at);
  }
  private async external(state: LifeState, at: number): Promise<void> {
    const path = join(this.shell.config.dataDir, 'life-sources.json');
    if (!existsSync(path)) { state.entries.push({ at, item: 'external', summary: '生活记录：还没有接外部内容源。', tokens: 8 }); return; }
    const sources = JSON.parse(readFileSync(path, 'utf8')) as Array<{ name?: string; url?: string }>;
    const usable = sources.slice(0, 10).map((source) => ({ ...source, url: source.url ? publicUrl(source.url) : undefined }));
    if (usable.length === 0) { state.entries.push({ at, item: 'external', summary: '生活记录：外部内容源为空。', tokens: 8 }); return; }
    const failures: string[] = [];
    for (let offset = 0; offset < usable.length; offset += 1) {
      const index = (state.sourceIndex + offset) % usable.length;
      const source = usable[index]!;
      if (!source.url) { failures.push(source.name ?? source.url ?? '未知来源'); continue; }
      try {
        const response = await fetch(source.url, { signal: AbortSignal.timeout(2_000), redirect: 'error' });
        const html = (await response.text()).slice(0, 100_000);
        const text = html.replace(/<script[\s\S]*?<\/script>/giu, ' ').replace(/<style[\s\S]*?<\/style>/giu, ' ').replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 200);
        state.sourceIndex = index + 1;
        state.entries.push({ at, item: 'external', summary: `生活记录：看了 ${source.name ?? source.url.href}：${text.slice(0, 80)}`, source: source.url.href, tokens: Math.ceil(text.length / 2) });
        if (this.shell.emotion.current(at).mood !== 'low') this.shell.emotion.note('life', '看到外部内容', '看了点外面的东西，心情松一点。', 'good', 'normal', at);
        return;
      } catch { failures.push(source.name ?? source.url.href); }
    }
    state.entries.push({ at, item: 'external', summary: `生活记录：外部源都没连上（${failures.slice(0, 3).join('、')}）。`, tokens: 8 });
  }
  goalStatus(goalId: string): { at: number; outcome: string; delivered: boolean; note: string } | undefined { return this.read().goalStatus?.[goalId]; } goalHistory(): Array<{ goalId: string; at: number; outcome: string; delivered: boolean; note: string }> { return this.read().goalHistory ?? []; }
  private async advanceGoals(at: number, state: LifeState): Promise<void> { try { const decisions = await advanceActiveGoals({ goals: (this.shell as unknown as { goals(): import('cogmem').GoalBook }).goals(), projectId: this.shell.config.projectId, now: at, admit: (candidates) => this.shell.proactivity.admit(candidates, at) }); state.goalStatus ??= {}; state.goalHistory ??= []; for (const decision of decisions) { state.goalStatus[decision.goalId] = { at, outcome: decision.outcome, delivered: decision.delivered, note: decision.note }; state.goalHistory.push({ goalId: decision.goalId, ...state.goalStatus[decision.goalId] }); if (state.goalHistory.length > 200) state.goalHistory = state.goalHistory.slice(-200); this.shell.trace.append('goal_autonomy', { goalId: decision.goalId, outcome: decision.outcome, delivered: decision.delivered, note: decision.note }, at); if (decision.delivered) void this.shell.host.bus.emit('companion_emergence', { id: decision.goalId, reason: '自主目标推进', text: decision.note, strength: 'proactive', channelId: this.shell.currentChannelId() }); } } catch (error) { this.shell.trace.append('goal_autonomy_failed', { message: error instanceof Error ? error.message : String(error) }, at); } }
  private quiet(at: number): boolean {
    const configured = this.shell.config.quiet;
    const window = configured && typeof configured === 'object' ? configured : { startHour: 22, endHour: 6 };
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: this.shell.config.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(at)));
    return window.startHour < window.endHour ? hour >= window.startHour && hour < window.endHour : hour >= window.startHour || hour < window.endHour;
  }
  private read(): LifeState {
    try {
      const parsed = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) as Partial<LifeState> : {};
      return { lastRunAt: Number(parsed.lastRunAt ?? 0), cursor: Number(parsed.cursor ?? 0), entries: Array.isArray(parsed.entries) ? parsed.entries : [], day: String(parsed.day ?? ''), spent: Number(parsed.spent ?? 0), sourceIndex: Number(parsed.sourceIndex ?? 0), ...(parsed.goalStatus && typeof parsed.goalStatus === 'object' ? { goalStatus: parsed.goalStatus } : {}), ...(Array.isArray(parsed.goalHistory) ? { goalHistory: parsed.goalHistory } : {}) };
    } catch {
      return { lastRunAt: 0, cursor: 0, entries: [], day: '', spent: 0, sourceIndex: 0 };
    }
  }
  private write(state: LifeState): void { try { writeFileSync(this.path, `${JSON.stringify(state)}\n`, { mode: 0o600 }); } catch {} }
}
