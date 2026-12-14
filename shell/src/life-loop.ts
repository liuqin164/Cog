import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CompanionShell } from './app.ts';

export interface LifeEntry {
  at: number;
  item: 'diary' | 'memory-review' | 'notes' | 'external';
  summary: string;
  source?: string;
}

interface LifeState {
  lastRunAt: number;
  cursor: number;
  entries: LifeEntry[];
}

const ITEMS: LifeEntry['item'][] = ['diary', 'memory-review', 'notes', 'external'];
const QUIET_ITEMS: LifeEntry['item'][] = ['diary', 'notes'];
const RUN_EVERY_MS = 6 * 60 * 60_000;
const MAX_ENTRIES = 100;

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
    const quiet = this.shell.clock?.quietWindowOpen(at) ?? false;
    const item = (quiet ? QUIET_ITEMS : ITEMS)[state.cursor % (quiet ? QUIET_ITEMS.length : ITEMS.length)]!;
    state.cursor += 1;
    state.lastRunAt = at;
    try {
      if (item === 'diary') this.diary(state, at);
      else if (item === 'memory-review') await this.memoryReview(state, at);
      else if (item === 'notes') this.notes(state, at);
      else await this.external(state, at);
    } catch (error) {
      this.shell.trace.append('life_item_failed', { item, message: error instanceof Error ? error.message : String(error) }, at);
    }
    state.entries = state.entries.slice(-MAX_ENTRIES);
    this.write(state);
  }

  private diary(state: LifeState, at: number): void {
    const open = this.shell.kernel.commitments.list({ projectId: this.shell.config.projectId, now: at, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] });
    const summary = `生活记录：今天有 ${open.length} 件未完成的事，我先整理自己的笔记。`;
    this.shell.backend.recordRuntimeText({ projectId: this.shell.config.projectId, kind: 'life.diary', text: summary });
    state.entries.push({ at, item: 'diary', summary });
    this.shell.trace.append('life_diary', { projectId: this.shell.config.projectId, summary }, at);
  }

  private notes(state: LifeState, at: number): void {
    const summary = '生活记录：把最近的线索按人物、地点、时间重新摆了一遍。';
    this.shell.backend.recordRuntimeText({ projectId: this.shell.config.projectId, kind: 'life.note', text: summary });
    state.entries.push({ at, item: 'notes', summary });
    this.shell.trace.append('life_notes', { projectId: this.shell.config.projectId }, at);
  }

  private async memoryReview(state: LifeState, at: number): Promise<void> {
    const due = this.shell.kernel.commitments.list({ projectId: this.shell.config.projectId, now: at, limit: 5, statuses: ['due_soon', 'overdue'] });
    if (due.length === 0) {
      state.entries.push({ at, item: 'memory-review', summary: '生活记录：翻了一遍记忆，没有快到期的承诺。' });
      return;
    }
    const target = due[0]!;
    const text = `我翻记忆时看到「${target.content}」${target.status === 'overdue' ? '已经过期' : '快到期了'}，要不要先处理？`;
    const gated = await this.shell.proactivity.admit([{ id: `life:commitment:${target.commitmentId}`, text, reason: '生活清单发现可帮忙的事', source: 'commitment', urgent: true, observedAt: at }], at);
    const outcome = gated.outcomes[0]?.outcome ?? 'suppressed';
    state.entries.push({ at, item: 'memory-review', summary: outcome === 'delivered' ? text : `生活记录：发现「${target.content}」，但${outcome === 'quiet' ? '现在是静默时段' : '过滤后没有打扰主人'}。`, ...(target.sourceRefs?.[0]?.eventId ? { source: target.sourceRefs[0].eventId } : {}) });
    if (gated.admitted.length > 0) {
      for (const candidate of gated.admitted) {
        void this.shell.host.bus.emit('companion_emergence', { id: candidate.id, reason: '生活清单', text: candidate.text, strength: 'proactive', channelId: this.shell.currentChannelId() });
      }
    }
    this.shell.trace.append('life_memory_review', { projectId: this.shell.config.projectId, outcome, commitmentId: target.commitmentId }, at);
  }

  private async external(state: LifeState, at: number): Promise<void> {
    const path = join(this.shell.config.dataDir, 'life-sources.json');
    if (!existsSync(path)) { state.entries.push({ at, item: 'external', summary: '生活记录：还没有接外部内容源。' }); return; }
    const sources = JSON.parse(readFileSync(path, 'utf8')) as Array<{ name?: string; url?: string }>;
    const first = sources[0];
    if (!first?.url) { state.entries.push({ at, item: 'external', summary: '生活记录：外部内容源为空。' }); return; }
    try { const response = await fetch(first.url, { signal: AbortSignal.timeout(2_000) }); const text = (await response.text()).replace(/\s+/gu, ' ').slice(0, 200); state.entries.push({ at, item: 'external', summary: `生活记录：看了 ${first.name ?? first.url}：${text.slice(0, 80)}`, source: first.url }); } catch { state.entries.push({ at, item: 'external', summary: `生活记录：${first.name ?? first.url} 没连上。`, source: first.url }); }
  }

  private read(): LifeState {
    try {
      const parsed = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) as Partial<LifeState> : {};
      return { lastRunAt: Number(parsed.lastRunAt ?? 0), cursor: Number(parsed.cursor ?? 0), entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
    } catch {
      return { lastRunAt: 0, cursor: 0, entries: [] };
    }
  }

  private write(state: LifeState): void {
    try { writeFileSync(this.path, `${JSON.stringify(state)}\n`, { mode: 0o600 }); } catch {}
  }
}
