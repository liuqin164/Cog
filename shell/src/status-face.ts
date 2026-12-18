import type { CompanionShell } from './app.ts';
import { redactUrl } from './model/routes.ts';
import { bwrapUsable } from './plugins/builtin-tools.ts';
import { buildAwayReport } from './presence.ts';
import type { Suspension } from './state/checkpoint.ts';
import { laneAssemblyView } from './state/session-lanes.ts';
import type { TurnUsage } from './state/agent-loop.ts';
import type { PresenceReport, StatusState, WorkState } from './tui/view.ts';
export class StatusFace {
  constructor(private readonly shell: CompanionShell) {}
  attachWorkListeners(): void {
    this.shell.host.bus.on('agent_start', () => {
      this.emitStatus();
    });
    this.shell.host.bus.on('turn_start', (event: { turnIndex?: number }) => {
      this.shell.runTurns = event.turnIndex ?? this.shell.runTurns;
      this.shell.workLabel = '思考中';
      this.emitWork();
    });
    this.shell.host.bus.on('turn_usage', (event: { tokens?: number; totalTokens?: number; usage?: TurnUsage }) => {
      this.shell.runTokens = event.totalTokens ?? this.shell.runTokens;
      this.chargeCost(event.tokens ?? 0);
      const cache = promptCacheAccount(event.usage);
      if (cache) {
        this.shell.promptCache = cache;
        this.emitStatus();
      }
      this.emitWork();
    });
    this.shell.host.bus.on('tool_execution_start', (event: { toolName?: string }) => {
      this.shell.workLabel = event.toolName ?? '工具';
      this.emitWork();
    });
    this.shell.host.bus.on('tool_execution_end', () => {
      this.shell.workLabel = '思考中';
      this.emitWork();
    });
    this.shell.host.bus.on('turn_end', () => this.emitSteering());
    this.shell.host.bus.on('agent_settled', () => {
      this.shell.workLabel = '思考中';
      this.emitWork();
      this.emitSteering();
      this.emitStatus();
      this.flushDailyBudgetNotice();
    });
  }
  chargeCost(tokens: number): void {
    if (tokens <= 0) return;
    try {
      const today = this.localDay(this.shell.now());
      const previous = this.shell.machine.runtime.costDayDate === today ? this.shell.machine.runtime.costDayTokens ?? 0 : 0;
      const spent = previous + tokens;
      this.shell.machine.updateRuntime({ costDayDate: today, costDayTokens: spent });
      if (previous < this.shell.config.dailyBudget.maxTokensPerDay && spent >= this.shell.config.dailyBudget.maxTokensPerDay) {
        this.shell.trace.append('daily_budget_crossed', { day: today, spent, limit: this.shell.config.dailyBudget.maxTokensPerDay, tokens });
      }
    } catch (error) {
      this.shell.trace.append('cost_charge_failed', { tokens, message: error instanceof Error ? error.message : String(error) });
    }
  }
  dailySpent(at = this.shell.now()): number {
    return this.shell.machine.runtime.costDayDate === this.localDay(at) ? this.shell.machine.runtime.costDayTokens ?? 0 : 0;
  }
  dailyBudgetExceeded(at = this.shell.now()): boolean {
    return this.dailySpent(at) >= this.shell.config.dailyBudget.maxTokensPerDay;
  }
  private dailyBudgetLine(at = this.shell.now()): string {
    return `已到今日预算上限（${this.dailySpent(at)} / ${this.shell.config.dailyBudget.maxTokensPerDay} token，本日 ${this.localDay(at)}（${this.shell.config.timeZone}））：自主运行今天不再开始；你的指令照常执行，单次运行仍受笼子上限约束。`;
  }
  announceDailyBudget(trigger: string): void {
    const day = this.localDay(this.shell.now());
    if (this.shell.dailyNotifiedDay === day) return;
    this.shell.dailyNotifiedDay = day;
    this.shell.trace.append('daily_budget_exceeded', {
      trigger,
      day,
      spent: this.dailySpent(),
      limit: this.shell.config.dailyBudget.maxTokensPerDay,
    });
    void this.shell.host.bus.emit('terminal_print', { text: `${this.dailyBudgetLine()}\n` });
  }
  private flushDailyBudgetNotice(): void {
    if (!this.dailyBudgetExceeded()) return;
    this.announceDailyBudget('run_settled');
  }
  emitWork(): void {
    void this.shell.host.bus.emit('companion_work', this.currentWork());
  }
  emitStatus(): void {
    void this.shell.host.bus.emit('companion_status', { status: this.currentStatus() });
  }
  emitSteering(): void {
    void this.shell.host.bus.emit('companion_steering', { queued: this.currentQueued() });
  }
  shouldHoldForAbsence(): boolean {
    return this.shell.config.attach.enabled && (this.shell.attach?.clientCount ?? 0) === 0;
  }
  currentStatus(): StatusState {
    const next = this.shell.clock?.nextPendingIntent();
    const today = this.localDay(this.shell.now());
    return {
      name: this.shell.config.agentId,
      lifecycle: this.shell.machine.state,
      kernelConnected: !this.shell.machine.isHalted,
      nextWakeAt: next?.at,
      nextWakeReason: next?.reason,
      model: this.shell.modelLabel,
      memoryModel: this.memoryModelHealth(),
      selfCare: this.selfCareStatus(),
      workspace: this.shell.config.workspaceRoot,
      showWorkspace: true,
      contextTokens: this.shell.contextTokenEstimate,
      contextSweetSpot: this.shell.targetTokens(),
      contextStatus: this.shell.contextLanes.contextStatus() ?? null,
      contextLanes: this.shell.lastLaneAssembly ? laneAssemblyView(this.shell.lastLaneAssembly) : null,
      contextMetrics: this.shell.lastContextMetrics ?? null,
      promptCache: this.shell.promptCache ?? null,
      costTokens: this.shell.machine.runtime.costDayDate === today ? this.shell.machine.runtime.costDayTokens ?? 0 : 0,
      timeZone: this.shell.config.timeZone,
      quietWindow: this.shell.config.quiet ? { ...this.shell.config.quiet, active: this.shell.clock?.quietWindowOpen() ?? false } : undefined,
      sandbox: this.sandboxState(),
      capturePaused: this.shell.capturePaused,
      failedInbound: this.failedInbound(),
      ...(this.shell.machine.state === 'SUSPENDED' && this.shell.machine.runtime.suspension ? { suspended: this.suspendedLine(this.shell.machine.runtime.suspension) } : {}),
    };
  }
  memoryModelHealth(): { route: string; model: string; baseUrl: string; state: 'reachable' | 'unreachable' | 'degraded' | 'rule_only'; line: string; pendingBackfill: boolean; since: number | null; backlogEpisodes: number } {
    const role = this.shell.modelRegistry.getRoleConfig('memory');
    const route = this.shell.modelRouter?.active ?? 'default';
    const ruleOnly = role.provider !== 'openai_compatible';
    const memoryModel = this.shell.machine.runtime.memoryModel;
    const degraded = memoryModel?.state === 'degraded';
    const state = ruleOnly ? 'rule_only' : this.shell.memoryModelFailed ? (degraded ? 'degraded' : 'unreachable') : 'reachable';
    const dream = this.shell.kernel.getEpisodeDreamStatus(this.shell.config.projectId);
    const backlogEpisodes = dream.pending + dream.retryScheduled + dream.failedRetryable;
    const pendingBackfill = memoryModel?.pendingBackfill === true && (state !== 'reachable' || backlogEpisodes > 0);
    const stateText = state === 'rule_only'
      ? '降级为规则；夜间整合不会用模型'
      : state === 'degraded' ? '今夜模型预算用尽，降级为规则；缺帧记忆已排期回填'
      : state === 'unreachable' ? '不可达，降级为规则；夜间整合不会用模型' : '可达';
    return {
      route,
      model: role.modelName,
      baseUrl: redactUrl(role.baseUrl, [role.apiKey]),
      state,
      pendingBackfill,
      since: memoryModel?.since ?? null,
      backlogEpisodes,
      line: `记忆模型：${route}/${role.modelName}（${stateText}）`,
    };
  }
  selfCareStatus(at = this.shell.now()): { active: boolean; line: string } {
    return this.shell.selfCare.status(at);
  }
  sandboxState(): 'on' | 'off' {
    return bwrapUsable() ? 'on' : 'off';
  }
  failedInbound(): number {
    return this.shell.machine.runtime.inboundQueue?.filter((entry) => entry.status === 'failed').length ?? 0;
  }
  localDay(at: number): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.shell.config.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
  }
  suspendedLine(suspension: Suspension): { kind: Suspension['kind']; text: string } {
    if (suspension.kind === 'question') {
      return { kind: 'question', text: `已暂停：等你回答「${suspension.question?.text ?? ''}」` };
    }
    return {
      kind: 'budget',
      text: `已暂停：预算到顶，等批准追加 ${suspension.budget?.additionalTokens ?? 0} token / ${suspension.budget?.additionalTurns ?? 0} 回合`,
    };
  }
  currentWork(): WorkState {
    const budget = this.shell.runTier === 'work' ? this.shell.config.workBudget : this.shell.config.budgets;
    return {
      active: this.shell.machine.state === 'RUNNING',
      label: this.shell.workLabel,
      startedAt: this.shell.runStartedAt,
      turns: this.shell.runTurns,
      maxTurns: budget.maxTurnsPerRun,
      tokens: this.shell.runTokens,
      maxTokens: budget.maxTokensPerRun,
    };
  }
  currentQueued(): string[] {
    return [...(this.shell.runtime?.steeringMessages ?? [])];
  }
  withdrawSteering(): string | undefined {
    const withdrawn = this.shell.runtime?.withdrawSteering();
    this.emitSteering();
    return withdrawn;
  }
  interruptedRun(): { runId: string; text: string; chars: number } | undefined {
    return this.shell.interrupted;
  }
  async sleep(): Promise<void> {
    if (this.shell.machine.state === 'DORMANT') return;
    if (this.shell.machine.state !== 'IDLE') throw new Error(`sleep_requires_idle: state is ${this.shell.machine.state}`);
    await this.shell.machine.dispatch('shutdown', { reason: 'sleep_command' });
    this.shell.trace.append('sleep_command', { state: this.shell.machine.state });
  }
  awayReport(): PresenceReport {
    const report = buildAwayReport({
      projectId: this.shell.config.projectId,
      runtime: this.shell.machine.runtime,
      trace: this.shell.trace.recover().records,
      kernel: this.shell.kernel,
      now: this.shell.now(),
      ...(this.shell.lastUpgrade ? { upgrade: this.shell.lastUpgrade } : {}),
    });
    this.shell.lastUpgrade = undefined;
    const patch: Record<string, unknown> = { lastAttachAt: this.shell.now() };
    if ((this.shell.machine.runtime.awayQueue?.length ?? 0) > 0) patch.awayQueue = [];
    try {
      this.shell.machine.updateRuntime(patch);
    } catch (error) {
      this.shell.trace.append('attach_state_write_failed', { message: error instanceof Error ? error.message : String(error) });
    }
    return report;
  }
  attachChanged(count: number): void {
    try {
      this.shell.machine.updateRuntime(count > 0 ? { lastAttachAt: this.shell.now() } : { lastDetachAt: this.shell.now() });
    } catch (error) {
      this.shell.trace.append('attach_state_write_failed', { count, message: error instanceof Error ? error.message : String(error) });
    }
  }
}
function promptCacheAccount(usage: TurnUsage | undefined): { hit: number; miss: number; percent: number } | undefined {
  const hit = usage?.cacheHit;
  if (hit === undefined) return undefined;
  const miss = usage?.cacheMiss ?? (usage?.input === undefined ? undefined : Math.max(0, usage.input - hit));
  if (miss === undefined || hit + miss <= 0) return undefined;
  return { hit, miss, percent: Math.round((hit / (hit + miss)) * 100) };
}
