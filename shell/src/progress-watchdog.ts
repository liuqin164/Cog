import type { CompanionShell } from './app.ts';
const MINUTE = 60_000;
export const PROGRESS_FIRST_MS = 3 * MINUTE;
export const PROGRESS_INTERVAL_MS = 3 * MINUTE;
export const WATCHDOG_STOP_MS = 8 * MINUTE;
const TICK_MS = 5_000;
interface RunProgress {
  runId: string; channel: string; startedAt: number; lastOutputAt: number; lastProgressAt: number;
  turns: number; activity: string; toolName?: string; toolInput?: unknown; stopRequested: boolean;
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function progressText(run: RunProgress, now: number): string {
  const minutes = Math.max(1, Math.floor((now - run.startedAt) / MINUTE));
  const tool = run.toolName ? `；最近工具 ${run.toolName} ${truncate(JSON.stringify(run.toolInput ?? {}), 100)}` : '';
  return `进展：第 ${run.turns} 回合，已跑 ${minutes} 分钟；当前${run.activity}${tool}`;
}
export class ProgressWatchdog {
  private readonly runs = new Map<string, RunProgress>();
  private readonly offs: Array<() => void> = [];
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly shell: CompanionShell) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
    const bus = this.shell.host.bus;
    const run = (ctx?: { runId?: string }) => (typeof ctx?.runId === 'string' ? this.runs.get(ctx.runId) : undefined);
    this.offs.push(
      bus.on('agent_start', (_payload, ctx) => this.open(ctx?.runId), 'progress-watchdog'),
      bus.on('turn_start', (payload, ctx) => { const active = run(ctx); if (active) { active.turns = Number(payload?.turnIndex ?? active.turns); active.activity = '等待模型'; } }, 'progress-watchdog'),
      bus.on('tool_execution_start', (payload, ctx) => { const active = run(ctx); if (!active) return; active.toolName = String(payload?.toolName ?? '工具'); active.toolInput = payload?.input; active.activity = `执行 ${active.toolName}`; }, 'progress-watchdog'),
      bus.on('tool_execution_end', (payload, ctx) => { const active = run(ctx); if (active) active.activity = `完成 ${String(payload?.toolName ?? '工具')}，等待下一步`; }, 'progress-watchdog'),
      bus.on('message_end', (payload, ctx) => {
        const active = run(ctx); const content = payload?.message?.role === 'assistant' ? payload.message.content : undefined;
        if (!active || typeof content !== 'string' || content.trim() === '') return;
        active.lastOutputAt = this.shell.now(); active.activity = '输出后继续';
      }, 'progress-watchdog'),
      bus.on('agent_settled', (_payload, ctx) => { if (typeof ctx?.runId === 'string') this.runs.delete(ctx.runId); }, 'progress-watchdog'),
    );
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    while (this.offs.length > 0) this.offs.pop()!();
    this.runs.clear();
  }
  forget(runId: string): void { this.runs.delete(runId); }

  tick(now = this.shell.now()): void {
    for (const run of [...this.runs.values()]) {
      if (run.stopRequested || now - run.startedAt < PROGRESS_FIRST_MS) continue;
      const silence = now - run.lastOutputAt;
      if (silence < WATCHDOG_STOP_MS && now - run.lastProgressAt < PROGRESS_INTERVAL_MS) continue;
      if (this.settled(run.runId)) { this.runs.delete(run.runId); continue; }
      if (silence >= WATCHDOG_STOP_MS) this.stopRun(run, now, silence);
      else this.emitLine(run, now, silence >= PROGRESS_FIRST_MS);
    }
  }

  private open(runId: unknown): void {
    if (typeof runId !== 'string') return;
    const now = this.shell.now();
    this.runs.set(runId, { runId, channel: this.shell.currentChannel, startedAt: now, lastOutputAt: now,
      lastProgressAt: now, turns: 0, activity: '准备', stopRequested: false });
  }

  private settled(runId: string): boolean {
    return this.shell.trace.read().some((record) => record.kind === 'run_settled' && record.runId === runId);
  }

  private emitLine(run: RunProgress, now: number, forced: boolean): void {
    const text = progressText(run, now);
    run.lastProgressAt = now;
    this.shell.trace.append('progress_line', { runId: run.runId, channel: run.channel || null, forced, text,
      turns: run.turns, elapsedMs: now - run.startedAt, silenceMs: now - run.lastOutputAt,
      activity: run.activity, tool: run.toolName ?? null }, now);
    if (run.channel === '') return;
    void this.shell.host.bus.emit('terminal_print', { text: `${text}\n` });
    void this.shell.host.bus.emit('companion_notice', { text, tone: 'info' });
  }

  private stopRun(run: RunProgress, now: number, silence: number): void {
    run.stopRequested = true;
    const text = `连续 ${Math.round(silence / MINUTE)} 分钟没有用户可见输出，看门狗已停止本轮。`;
    this.shell.trace.append('progress_watchdog_stop', { runId: run.runId, channel: run.channel || null, text,
      turns: run.turns, elapsedMs: now - run.startedAt, silenceMs: silence,
      activity: run.activity, tool: run.toolName ?? null }, now);
    if (run.channel !== '') {
      void this.shell.host.bus.emit('terminal_print', { text: `${text}\n` });
      void this.shell.host.bus.emit('companion_notice', { text, tone: 'warn' });
    }
    this.shell.runtime?.abort('watchdog:no_user_visible_output');
    // The stop is requested; the entry has no further work, so it leaves the table now instead of
    // waiting for agent_settled (#592 item 1).
    this.runs.delete(run.runId);
  }
}
