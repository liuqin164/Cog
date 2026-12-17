import { randomUUID } from 'node:crypto';
import type { CompanionShell } from './app.ts';
import { estimateBudgetGrant, type CageTier } from './plugins/cage.ts';
import type { RunSummary } from './state/agent-loop.ts';
import type { Suspension } from './state/checkpoint.ts';
import { classifyEndpointFailure, isRetryableRunError } from './state/retry.ts';
import type { Trigger } from './state/table.ts';
const MAX_ASSIGNMENT_FINDINGS = 600;
const RESUME_BACKOFF_BASE_MS = 5 * 60_000;
const RESUME_BACKOFF_CAP_MS = 6 * 60 * 60_000;
const MAX_FAILED_INBOUND = 20;
const CHAT_TOOLS = ['memory', 'propose_command', 'propose_soul_edit', 'ask_user'] as const;
const CHAT_MEMORY_CAP = 3;
export type RunLane = 'chat' | 'work';
type ExitClass = 'normal' | 'budget' | 'idle' | 'error' | 'kill' | 'suspension';
interface RunSettlement {
  runId?: string; stopReason: RunSummary['stopReason']; error?: string; summary?: RunSummary;
  trigger: 'message_received' | 'emergence_due'; tier: CageTier; lane: RunLane; dispatch?: Trigger;
  mutate?: boolean; notEmittedReason?: string;
}
const EXPLAIN_INTENT = /(?:为什么|为何|怎么理解|什么意思|解释|说说|讲讲|what (?:does|is|do).* mean|explain|why|how come)/iu;
const SELF_INTENT = /(?:你(?:自己|的|在|为什么|怎么|昨晚|最近|刚才|是不是|会|想)|wake intent|唤醒|意图|做梦|梦到|睡着|醒来|yourself|\byour\b|\byou (?:think|feel|dream|wake|mean)\b)/iu;
const TASK_INTENT = /(?:帮我|帮忙|请(?:你)?(?:帮|把|给|执行|运行|看|查|改|写|读|做)|执行|运行|跑(?:一下|个|下)?|做(?:一下|个|下|点)|改(?:一下|下|掉|成|到|好)|写(?:一个|一条|一段|一下|个|段)|修(?:一下|改|复)|查(?:一下|下|查)|找(?:一下|下|出)|读(?:一下|下|一遍|一读)|看(?:一下|看|下|一眼)|打开|部署|安装|删除|创建|提交|推送|整理|迁移|检查|搜索|备份|重启|更新|替换|重写|清理|构建|测试|实现|加上|去掉|开始|处理|任务|脚本|代码|文件|目录|仓库|数据库|日志|命令|发布|回滚|演练|完成|请求|换|工作区|访问(?:一下)?\s*(?:https?|www\.|127\.|localhost)|忘(?:了|掉)|试(?:一下|试)|soul|插件|what(?:'s| is) in|choose|pick|select|do (?:the|this|that|something)|start|spend|build|run|fix|edit|write|create|delete|install|deploy|commit|push|check|find|search|read|open|update|change|migrate|review|clean|test|implement|refactor|cat|ls|grep|dump|wait)/iu;
const MEMORY_QUERY = /(?:还记得|记得.{0,32}(?:吗|么|不)|我叫什么|我叫啥|店叫什么|店叫啥|别记的?事|让你别记|什么时候到期|到期时间|第\s*[0-9一二三四五六七八九十百]+\s*天|我(?:之前|上次|那天|昨天|刚才)?(?:答应|承诺|说好).{0,16}(?:干嘛|干什么|做什么|啥|什么|哪|几|什么时候|截止|到期))/u;
const MEMORY_RECALL = /^(?:请|麻烦)?\s*(?:你\s*)?(?:帮我|帮忙|给我|替我)?\s*(?:回忆|回想|想想|想一想|捋捋|捋一捋|记着).{0,24}(?:我(?:妈|爸|伴侣|家|之前|上次|说过|答应|叫|住|喜欢|定|要|答应过|的(?:名字|门店|店名|地址|电话|生日|目标|承诺|提醒|信息|资料|妈妈|爸爸|伴侣|喜好|账户|邮箱))|门店|店名|名字|地址|电话|生日|目标|承诺|提醒|答应|别记|喜欢|第\s*[0-9一二三四五六七八九十百]+\s*天)/u;
const WORK_TRIGGER = /(?:帮我|帮忙|请你|麻烦你|替我|顺便|顺手|然后|另外|并且|同时)/u;
const WORK_ACTION = /(?:改|写|修|读|查|做|创建|删除|保存|更新|整理|迁移|部署|安装|提交|推送|测试|运行|执行|跑|打开|搜索)(?:一下|下|掉|成|到|好|个|份|一遍|下来)?/u;
const COMPLEX_SCOPE = /(?:多个|多份|多篇|多处|多轮|多步|多种|所有|全部|每个|逐一|逐条|逐项|逐个|逐家|批量|一批|一堆|这批(?:文件|文档|材料|记录|资料|数据|合同|报告|方案|照片|表格|条目|信息)|这些(?:文件|文档|材料|记录|资料|数据|合同|报告|方案)|这几(?:个|份|篇|条|张|段|项|处)|每(?:一)?(?:份|条|张|段|项|处)|整(?:份|篇)|这(?:[两二三四五六七八九十])\s*(?:个|份|篇|处|步|轮|条|项)|[3-9]\s*(?:个|份|篇|处|步|轮|条)|十[个份篇处条]|整个(?:项目|仓库|工作区|文档|报告|方案))/u; const COMPLEX_EFFORT = /(?:深入|深度|系统|全面|仔细|细致|交叉|对比|比对|核对|排查|审计|调研|梳理|盘点|汇总|归纳|整理成|生成.{0,8}(?:报告|清单|方案)|拆解|多步骤|分步骤|长程|长期|并行|反复|一致性|矛盾|差异|哪里.{0,12}(?:对不上|不一致|有问题|风险)|对不上|说不通|互相矛盾)/u;
const COMPLEX_ACTION = /(?:核对|排查|审计|调研|梳理|汇总|盘点|整理|分析|对比|比较|检查|看看|理一理|列一?下|列出|找出|评估|优化|改进)/u;
export function isComplexDelegationTask(text: string): boolean { const line = text.trim(); const scope = COMPLEX_SCOPE.test(line); const effort = COMPLEX_EFFORT.test(line); const action = COMPLEX_ACTION.test(line); return (scope && (effort || action)) || (effort && action && /(?:并|再|然后|同时|最后|以及|和)/u.test(line)) || (/(?:这些|这几|所有|全部).{0,12}(?:文件|文档|材料|记录|资料|合同|报告|方案)/u.test(line) && /(?:看|查|理|核对|整理|分析|对比|检查|找|列|改|修)/u.test(line)); }
function hasWorkAsk(line: string): boolean { return line.split(/[，,。！？?；;\n]+/u).some((clause) => { const trigger = WORK_TRIGGER.exec(clause); if (!trigger) return false; const rest = clause.slice(trigger.index + trigger[0].length); const action = WORK_ACTION.exec(rest); if (!action) return false; const between = rest.slice(0, action.index); const prefix = clause.slice(0, trigger.index); return !/(?:不|别|无|没|未|勿)/u.test(between) && !/(?:(?:让你|叫你|叫我|让他|让她|让我|要我|说的|说过|说|讲|提过|提到)|上次|之前|以前)\s*$/u.test(prefix); }); }
export function classifyLane(text: string, openAssignment = false): RunLane {
  const line = text.trim();
  if (/^(?:继续|接着|continue|go on)[。.!！?\s]*$/iu.test(line)) return openAssignment ? 'work' : 'chat';
  if (/^(?:请|麻烦)?(?:帮我|帮忙)?记(?:一下|下|住)(?:[：:，,]|\s|你|我)/u.test(line)) return 'chat';
  if ((MEMORY_QUERY.test(line) || (MEMORY_RECALL.test(line) && !/(?:代码|文件|目录|脚本|项目|仓库|数据库|bug|测试|部署|实现|组件|函数|接口|报错|日志|校验|验证|字段|号码|界面|页面|表单|样式|布局|性能|逻辑|配置|报告|文档|方案|算法|模型|数据|流程|系统|服务|表格|文案)/iu.test(line))) && !hasWorkAsk(line) && !/^(?:(?:请|麻烦)(?:你)?\s*)?(?:(?:帮我|帮忙)\s*)?(?:执行|运行|做|改|写|修|部署|安装|跑|提交|整理|迁移|检查|删除|创建|查|找|读|看|搜索|打开|确认)/u.test(line)) return 'chat';
  if (isComplexDelegationTask(line) && !SELF_INTENT.test(line)) return 'work';
  if (EXPLAIN_INTENT.test(line) && !/^(?:请|帮我|帮忙)?\s*(?:执行|运行|做|改|写|修|部署|安装|跑)/iu.test(line)) return 'chat';
  if (/https?:\/\/|www\./iu.test(line) || /(?:用|通过|拿)?浏览器(?:打开|读|读取|抓取|看看|看)/u.test(line) || /(?:抓取|读取|打开)(?:这个|该|一下)?(?:网页|页面|网址|链接)/u.test(line)) return 'work';
  if (/^(?:请|麻烦)?\s*(?:帮我|帮忙)/u.test(line) && /(?:做|写|改|查|找|读|创建|保存|文件|目录|脚本|代码|报告|生成|安装|运行|修复|整理|迁移|备份|部署|测试)/u.test(line)) return 'work';
  return SELF_INTENT.test(line) ? 'chat' : TASK_INTENT.test(line) ? 'work' : 'chat';
}
function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}
export class RunLoop {
  private readonly inboundResults = new Map<string, RunSummary | Error>();
  private readonly inboundWaiters = new Set<string>();
  private readonly inboundRunStart = new Map<string, (runId: string) => void>();
  private drainPromise?: Promise<void>;
  private activeRun?: Promise<RunSummary>;
  private stopping = false;
  private detachedAssignmentId?: string;
  constructor(private readonly shell: CompanionShell) {}
  async submit(text: string, channel = 'terminal', onRunStart?: (runId: string) => void): Promise<RunSummary | undefined> {
    if (!text.trim()) throw new Error('submit_empty_text');
    if (this.shell.machine.state === 'RUNNING') {
      if (this.shell.runtime?.isRunning && channel === this.shell.currentChannel) {
        this.shell.runtime.steer(text);
        this.shell.statusFace.emitSteering();
        return undefined;
      }
      this.shell.clock!.markInteraction(this.shell.now());
      this.shell.residentTick.observeSurfacingReply(text);
      this.enqueueInbound(text, channel, 'queued', undefined, onRunStart);
      return undefined;
    }
    if (this.shell.statusFace.dailyBudgetExceeded()) this.shell.statusFace.announceDailyBudget('user_message');
    if (this.shell.machine.state === 'SUSPENDED') {
      return this.shell.residentTick.duringDreamHold(async () => {
        if (this.shell.machine.state !== 'SUSPENDED') return this.submit(text, channel, onRunStart);
        return this.submitWhileSuspended(text, channel, onRunStart);
      });
    }
    this.shell.clock!.markInteraction(this.shell.now());
    this.shell.residentTick.observeSurfacingReply(text);
    const id = this.enqueueInbound(text, channel, 'queued', undefined, onRunStart);
    this.inboundWaiters.add(id);
    let result: RunSummary | Error | undefined;
    try {
      do {
        await this.drainInbound();
      } while (this.shouldDrain(id));
    } finally {
      result = this.inboundResults.get(id);
      this.inboundResults.delete(id);
      this.inboundWaiters.delete(id);
      this.inboundRunStart.delete(id);
    }
    if (result instanceof Error) throw result;
    return result;
  }
  resendFailedInbound(id?: string, onRunStart?: (runId: string) => void): { ok: boolean; text: string; id?: string } {
    const failed = (this.shell.machine.runtime.inboundQueue ?? []).filter((entry) => entry.status === 'failed');
    const entry = id === undefined ? failed.at(-1) : failed.find((item) => item.id === id);
    if (!entry) return { ok: false, text: '没有可重发的未送达消息。' };
    this.dropInbound(entry.id);
    this.shell.statusFace.emitStatus();
    this.shell.trace.append('inbound_resend', { id: entry.id, channel: entry.channel });
    void this.submit(entry.text, entry.channel, onRunStart).catch((error) => {
      this.shell.trace.append('inbound_resend_failed', {
        id: entry.id,
        message: error instanceof Error ? error.message : String(error),
      });
    });
    return { ok: true, text: `已重发未送达消息（${entry.channel}）。`, id: entry.id };
  }
  private async submitWhileSuspended(text: string, channel: string, onRunStart?: (runId: string) => void): Promise<RunSummary | undefined> {
    const suspension = this.shell.machine.runtime.suspension;
    this.shell.clock!.markInteraction(this.shell.now());
    this.shell.residentTick.observeSurfacingReply(text);
    if (suspension?.kind === 'question') {
      this.shell.machine.updateRuntime({ suspension: { ...suspension, answeredAt: this.shell.now() } });
      this.shell.trace.append('suspension_answered', { id: suspension.id, assignmentId: suspension.assignmentId, chars: text.trim().length });
      try {
        return await this.executeRun(text, 'message_received', 'question_answered', 'answer_received', undefined, channel, undefined, onRunStart);
      } catch (error) {
        this.retainFailed(text, channel, error);
        throw error;
      }
    }
    if (suspension) this.shell.proposalsHandlers.supersedeSuspension('new_input');
    const resumeToken = /^(?:继续|接着|continue|go on)[。.!！?\s]*$/iu.test(text);
    this.beginUserAssignment(text, suspension !== undefined || (resumeToken && this.shell.machine.runtime.openAssignment?.lastRunId !== undefined));
    try {
      return await this.executeRun(text, 'message_received', 'user_message', 'message_received', undefined, channel, undefined, onRunStart);
    } catch (error) {
      this.retainFailed(text, channel, error);
      throw error;
    }
  }
  async wake(): Promise<void> {
    if (this.shell.machine.state !== 'DREAMING' && this.shell.machine.state !== 'DORMANT') return;
    await this.wakeIfNeeded('message_received');
  }
  async wakeIfNeeded(trigger: 'message_received' | 'wake_intent_due' | 'emergence_due'): Promise<void> {
    if (this.shell.machine.state === 'DORMANT') await this.shell.machine.dispatch('message_received', { reason: 'message_while_dormant' });
    if (this.shell.machine.state === 'DREAMING') await this.shell.machine.dispatch('message_received', { reason: 'message_while_dreaming' });
    if (this.shell.machine.state === 'WAKING') {
      this.shell.residentTick.injectTimeContext(trigger);
      await this.shell.machine.dispatch('context_injected', { reason: `${trigger}_time_context` });
    }
  }
  async settleInFlight(timeoutMs: number): Promise<boolean> {
    this.stopping = true;
    return await settleWithin([this.activeRun, this.drainPromise], timeoutMs);
  }
  executeRun(
    text: string,
    trigger: 'message_received' | 'emergence_due',
    reason: string,
    dispatchTrigger: Trigger = trigger,
    grant?: { tokens: number; turns: number },
    channel?: string,
    sourceRefs?: Array<{ eventId?: string; sourceId?: string; contentHash?: string }>,
    onRunStart?: (runId: string) => void,
    lane: RunLane = 'work',
  ): Promise<RunSummary> {
    if (this.stopping) return Promise.reject(new Error('run_loop_stopping'));
    const run = this.runOnce(text, trigger, reason, dispatchTrigger, grant, channel, sourceRefs, onRunStart, lane);
    if (!this.activeRun) {
      this.activeRun = run;
      const clear = () => {
        if (this.activeRun === run) this.activeRun = undefined;
      };
      void run.then(clear, clear);
    }
    return run;
  }
  private async runOnce(
    text: string,
    trigger: 'message_received' | 'emergence_due',
    reason: string,
    dispatchTrigger: Trigger,
    grant?: { tokens: number; turns: number },
    channel?: string,
    sourceRefs?: Array<{ eventId?: string; sourceId?: string; contentHash?: string }>,
    onRunStart?: (runId: string) => void,
    lane: RunLane = 'work',
  ): Promise<RunSummary> {
    const runId = `run-${this.shell.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    onRunStart?.(runId);
    const origin = trigger === 'emergence_due' ? 'emergence' : 'user';
    this.shell.currentChannel = trigger === 'emergence_due' ? '' : channel ?? this.shell.currentChannel; const tier = this.budgetTier(trigger); this.shell.runTier = tier; this.shell.runLane = lane;
    this.shell.trace.append('run_lane', { runId, lane, tools: lane === 'chat' ? [...CHAT_TOOLS] : null }); this.shell.currentRunUserText = text; this.shell.contextLanes.recordRepeatedStyleDirective(text);
    this.shell.cage!.beginRun(runId, tier, tier === 'work' ? (grant ?? this.shell.machine.runtime.openAssignment?.grant) : undefined, lane === 'chat' ? { tools: CHAT_TOOLS, maxMemoryReads: CHAT_MEMORY_CAP } : undefined);
    const deferredAssignment = (this.detachedAssignmentId !== undefined && this.detachedAssignmentId === this.shell.machine.runtime.openAssignment?.id) || (trigger === 'emergence_due' && tier === 'autonomous' && this.shell.machine.runtime.openAssignment !== undefined);
    this.shell.hideAssignmentContext = lane === 'chat' || deferredAssignment;
    if (deferredAssignment) { const assignment = this.shell.machine.runtime.openAssignment!; this.shell.trace.append('assignment_resume_deferred', { assignmentId: assignment.id, attempts: assignment.attempts ?? 0, nextResumeAt: assignment.nextResumeAt ?? null, now: this.shell.now() }); }
    const delegateHint = lane === 'work' && isComplexDelegationTask(text) && this.shell.delegateAutoAllowed();
    await this.shell.machine.dispatch(dispatchTrigger, { runId, reason });
    let settlementAttempted = false;
    try {
      const sessionId = this.shell.pinRunSession();
      let summary: RunSummary;
      try {
        summary = await this.shell.runtime!.run({
          runId,
          sessionId,
          userText: text,
          origin,
          ...(sourceRefs === undefined ? {} : { sourceRefs }),
          ...(lane === 'chat' ? { allowedTools: CHAT_TOOLS } : {}),
          ...(delegateHint ? { delegateHint: true } : {}),
        });
      } finally {
        this.shell.hideAssignmentContext = false;
      }
      if (lane === 'work') { this.shell.contextLanes.materializeTaskProcedure(true); this.shell.contextLanes.materializeTaskEndStub(summary.turnId, summary.runId); }
      settlementAttempted = true;
      await this.settleRun({ summary, runId, stopReason: summary.stopReason, error: summary.error, trigger, tier, lane });
      if (trigger === 'message_received' && summary.stopReason === 'run_error' && isRetryableRunError(summary.error ?? '')) {
        this.enqueueInbound(text, channel ?? this.shell.currentChannel, 'failed', summary.error);
      }
      return summary;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.shell.trace.append('run_execute_failed', { runId, message });
      if (!settlementAttempted) {
        settlementAttempted = true;
        try {
          await this.settleRun({
            runId,
            stopReason: 'run_error',
            error: `execute_failed:${message}`,
            trigger,
            tier,
            lane,
            dispatch: 'run_error',
          });
        } catch (settleError) {
          this.shell.trace.append('run_settle_failed', { runId, message: settleError instanceof Error ? settleError.message : String(settleError) });
        }
      }
      throw error;
    } finally {
      this.shell.hideAssignmentContext = false;
      this.detachedAssignmentId = undefined;
      this.shell.releaseRunSession();
    }
  }
  private enqueueInbound(text: string, channel: string, status: 'queued' | 'failed', error?: string, onRunStart?: (runId: string) => void): string {
    const entry = {
      id: `inbound-${this.shell.now().toString(36)}-${randomUUID().slice(0, 8)}`,
      text,
      channel,
      at: this.shell.now(),
      status,
      ...(error ? { error } : {}),
    };
    if (onRunStart) this.inboundRunStart.set(entry.id, onRunStart);
    let queue = [...(this.shell.machine.runtime.inboundQueue ?? []), entry];
    if (status === 'failed') {
      const failed = queue.filter((item) => item.status === 'failed');
      if (failed.length > MAX_FAILED_INBOUND) queue = queue.filter((item) => item !== failed[0]);
    }
    this.shell.machine.updateRuntime({ inboundQueue: queue });
    if (status === 'failed') {
      this.shell.statusFace.emitStatus();
      void this.shell.host.bus.emit('companion_inbound_failed', { id: entry.id, channel, error });
    }
    this.shell.trace.append(status === 'failed' ? 'inbound_failed_retained' : 'inbound_queued', {
      id: entry.id,
      channel,
      chars: text.trim().length,
      ...(error ? { message: error } : {}),
    });
    return entry.id;
  }
  private dropInbound(id: string): void {
    const kept = (this.shell.machine.runtime.inboundQueue ?? []).filter((entry) => entry.id !== id);
    this.shell.machine.updateRuntime({ inboundQueue: kept.length > 0 ? kept : undefined });
  }
  private retainFailed(text: string, channel: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    try {
      this.enqueueInbound(text, channel, 'failed', message);
    } catch (nested) {
      this.shell.trace.append('inbound_retention_failed', {
        channel,
        message: nested instanceof Error ? nested.message : String(nested),
      });
    }
  }
  private recoverStrandedSteering(channel: string): void {
    const runtime = this.shell.runtime;
    if (!runtime) return;
    const lines = [...runtime.steeringMessages];
    if (lines.length === 0) return;
    for (let index = 0; index < lines.length; index += 1) runtime.withdrawSteering();
    this.shell.trace.append('steering_recovered_to_inbound', { count: lines.length, channel });
    for (const line of lines) this.enqueueInbound(line, channel, 'queued');
  }
  private async drainInbound(reentrant = false): Promise<void> {
    if (reentrant && this.drainPromise) return;
    const work = this.drainPromise ?? this.runInboundQueue();
    this.drainPromise = work;
    try {
      await work;
    } finally {
      if (this.drainPromise === work) this.drainPromise = undefined;
    }
  }
  private shouldDrain(id: string): boolean {
    return !this.stopping && this.shell.machine.state !== 'RUNNING' && (this.shell.machine.runtime.inboundQueue ?? []).some((entry) => entry.id === id && entry.status === 'queued');
  }
  private async runInboundQueue(): Promise<void> {
    for (;;) {
      if (this.stopping) return;
      const entry = (this.shell.machine.runtime.inboundQueue ?? []).find((item) => item.status === 'queued');
      if (!entry) return;
      const state = this.shell.machine.state;
      if (state === 'RUNNING') return;
      if (state === 'DORMANT' || state === 'WAKING' || state === 'DREAMING') {
        await this.wakeIfNeeded('message_received');
        if (this.shell.machine.state !== 'IDLE') return;
      }
      const continuedAfterSuspension = this.shell.machine.state === 'SUSPENDED';
      const lane = continuedAfterSuspension
        ? 'work'
        : classifyLane(entry.text, this.shell.machine.runtime.openAssignment !== undefined);
      if (continuedAfterSuspension) this.shell.proposalsHandlers.supersedeSuspension('new_input');
      if (this.stopping) return;
      const onRunStart = this.inboundRunStart.get(entry.id);
      this.inboundRunStart.delete(entry.id);
      this.dropInbound(entry.id);
      if (lane === 'work') this.beginUserAssignment(entry.text, continuedAfterSuspension);
      try {
        const summary = await this.executeRun(entry.text, 'message_received', 'inbound_queue', 'message_received', undefined, entry.channel, undefined, onRunStart, lane);
        if (this.inboundWaiters.has(entry.id)) this.inboundResults.set(entry.id, summary);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const failure = error instanceof Error ? error : new Error(message);
        this.shell.trace.append('inbound_failed', { id: entry.id, channel: entry.channel, message });
        this.retainFailed(entry.text, entry.channel, error);
        if (this.inboundWaiters.has(entry.id)) this.inboundResults.set(entry.id, failure);
        return;
      }
    }
  }
  private budgetTier(trigger: 'message_received' | 'emergence_due'): CageTier {
    if (trigger === 'message_received') return 'work';
    const assignment = this.shell.machine.runtime.openAssignment;
    if (assignment?.origin !== 'user_message') return 'autonomous';
    if (assignment.nextResumeAt !== undefined && assignment.nextResumeAt > this.shell.now()) return 'autonomous';
    return 'work';
  }
  private beginUserAssignment(text: string, continuedAfterSuspension = false): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const open = this.shell.machine.runtime.openAssignment;
    if (open?.lastRunId && !continuedAfterSuspension) {
      this.detachedAssignmentId = open.id;
      const pending = { ...open, attempts: 0, nextResumeAt: undefined };
      this.shell.machine.updateRuntime({ openAssignment: pending });
      this.shell.proposalsHandlers.offerContinuation(pending);
      return;
    }
    if (open) {
      this.shell.machine.updateRuntime({ openAssignment: { ...open, latestUserText: trimmed.slice(0, 500) } });
      this.shell.trace.append('assignment_attached', { assignmentId: open.id, chars: trimmed.length });
    }
  }
  openAssignmentOnToolUse(): void {
    if (this.shell.runTier !== 'work' || this.shell.runLane !== 'work') return;
    const brief = this.shell.currentRunUserText.trim().slice(0, 500);
    if (!brief) return;
    const open = this.shell.machine.runtime.openAssignment;
    if (open && open.id !== this.detachedAssignmentId) return;
    const assignment = {
      id: `assignment-${this.shell.now().toString(36)}-${randomUUID().slice(0, 8)}`,
      origin: 'user_message' as const,
      text: brief,
      startedAt: this.shell.runStartedAt ?? this.shell.now(),
    };
    this.shell.machine.updateRuntime({ openAssignment: assignment });
    this.shell.trace.append('assignment_opened', { assignmentId: assignment.id, chars: brief.length });
  }
  private announceModelTimeout(reason: string): void {
    const seconds = Math.round(this.shell.config.model.timeoutMs / 1_000);
    const detail = reason.replace(/^model_timeout:\s*/u, '');
    const text = `模型超时（整轮上限 ${seconds} 秒），已停止本轮、不再重试${detail ? `：${detail}` : ''}`;
    void this.shell.host.bus.emit('terminal_print', { text: `${text}\n` });
    void this.shell.host.bus.emit('companion_notice', { text, tone: 'warn' });
  }
  private announceNoProgress(summary: RunSummary): void {
    const lastCall = summary.toolCalls.at(-1);
    const where = lastCall
      ? `${lastCall.toolName} ${truncate(JSON.stringify(lastCall.input ?? {}), 120)}`
      : `turn ${summary.turns}`;
    const text = `连续 ${this.shell.config.maxIdleTurns} 回合无用户可见产出，已停止本轮（无进展判据 maxIdleTurns=${this.shell.config.maxIdleTurns}）；停在 ${where}`;
    void this.shell.host.bus.emit('terminal_print', { text: `${text}\n` });
    void this.shell.host.bus.emit('companion_notice', { text, tone: 'warn' });
  }
  private announceProviderFailure(reason: string, runId?: string): void {
    const kind = classifyEndpointFailure(reason);
    const retryable = kind === 'rate_limit' || /mg_gateway_error:\s*5\d\d/u.test(reason);
    const head = kind === 'rate_limit'
      ? '模型网关限流（429），壳已按预算重试仍未恢复'
      : retryable
        ? '模型网关临时失败（5xx），壳已按预算重试仍未恢复'
        : `模型调用失败（${kind}）`;
    const tail = retryable
      ? '；这句话可以稍后重发，记忆和已完成的工具结果都还在。'
      : '；这不是可重试的网络抖动，先看原因再发。';
    const text = `${head}${tail} 原因：${truncate(reason, 300)}`;
    void this.shell.host.bus.emit('terminal_print', { text: `${text}\n` });
    void this.shell.host.bus.emit('companion_notice', { text, tone: 'warn' });
    this.shell.trace.append('run_failure_announced', { runId, kind, retryable, reason: truncate(reason, 300) });
  }
  private announceBudgetStop(reason: string): void {
    const text = `本轮因预算上限结束：${truncate(reason, 300)}`;
    void this.shell.host.bus.emit('terminal_print', { text: `${text}\n` });
    void this.shell.host.bus.emit('companion_notice', { text, tone: 'warn' });
  }
  private announceRunFailure(reason: string): void {
    const text = `本轮因错误结束：${truncate(reason, 300)}`;
    void this.shell.host.bus.emit('terminal_print', { text: `${text}\n` });
    void this.shell.host.bus.emit('companion_notice', { text, tone: 'warn' });
  }
  private async settleRun(input: RunSettlement): Promise<Trigger> {
    const runId = input.runId ?? '';
    this.shell.progressWatchdog.forget(runId);
    const summary = input.summary, mutate = input.mutate !== false;
    const outcome = mutate && summary && (input.lane === 'work' || (input.lane === 'chat' && summary.stopReason === 'run_complete'))
      ? this.applyAssignmentOutcome(summary, input.tier, input.trigger)
      : input.stopReason;
    if (mutate) {
      this.shell.pendingQuestion = undefined;
      this.recoverStrandedSteering(this.shell.currentChannel);
    }
    const error = input.error ?? summary?.error ?? '';
    let emitted = false, closing = 'none', notEmittedReason = input.notEmittedReason;
    if (notEmittedReason === undefined) {
      if (outcome === 'budget_paused') { emitted = true; closing = 'budget_offer'; }
      else if (outcome === 'question_paused') { emitted = true; closing = 'suspension_status'; }
      else if (input.stopReason === 'budget_exceeded') {
        if (this.shell.statusFace.dailyBudgetExceeded()) { emitted = true; closing = 'daily_budget_notice'; }
        else if (input.tier === 'work') { this.announceBudgetStop(error || 'budget_exceeded'); emitted = true; closing = 'budget_notice'; }
        else notEmittedReason = 'autonomous_run_has_no_channel';
      } else if (error.startsWith('no_progress:')) {
        this.announceNoProgress(summary!);
        emitted = true; closing = 'terminal_notice';
      } else if (input.stopReason === 'run_error') {
        if (error.startsWith('model_timeout:')) this.announceModelTimeout(error);
        else if (error.startsWith('mg_gateway_error:')) this.announceProviderFailure(error, input.runId);
        else this.announceRunFailure(error || 'unknown_error');
        emitted = true; closing = 'terminal_notice';
      } else if (input.stopReason === 'run_aborted') notEmittedReason = 'run_aborted';
      else if (input.stopReason === 'run_complete') {
        if ((summary?.lastAssistantText ?? summary?.assistantText ?? '').trim() === '') notEmittedReason = 'empty_final_message';
        else { emitted = true; closing = 'assistant_message'; }
      } else notEmittedReason = input.stopReason;
    }
    const classes = { run_complete: 'normal', budget_exceeded: 'budget', run_aborted: 'kill' } as const;
    const exitClass: ExitClass = outcome === 'budget_paused' || outcome === 'question_paused' ? 'suspension'
      : classes[input.stopReason as keyof typeof classes] ?? (error.startsWith('no_progress:') ? 'idle' : 'error');
    const dispatch = input.dispatch ?? outcome;
    let dispatched: Trigger | undefined, dispatchError: string | undefined;
    if (dispatch === 'recovered_run' || this.shell.machine.state === 'RUNNING') {
      try {
        await this.shell.machine.dispatch(dispatch, { reason: input.error ?? summary?.error ?? input.notEmittedReason, runId: input.runId });
        dispatched = dispatch;
      } catch (error) {
        dispatchError = error instanceof Error ? error.message : String(error);
      }
    }
    if (mutate && this.shell.machine.state === 'SUSPENDED' && this.shell.machine.runtime.suspension?.kind === 'budget') {
      this.shell.proposalsHandlers.offerResume(this.shell.machine.runtime.suspension.id);
    }
    if (mutate) {
      try {
        await this.drainInbound(true);
        if (!this.stopping && !this.shell.clock!.nextPendingIntent()) this.shell.clock!.scheduleIdleWake();
      } catch (error) {
        this.shell.trace.append('inbound_drain_failed', { runId, message: error instanceof Error ? error.message : String(error) });
      }
    }
    const assignment = this.shell.machine.runtime.openAssignment, suspension = this.shell.machine.runtime.suspension;
    this.shell.trace.append('run_settled', {
      runId: input.runId ?? null, exitClass, stopReason: input.stopReason, outcome, dispatch: dispatched ?? 'none', emitted, closing,
      ...(notEmittedReason === undefined ? {} : { notEmittedReason }), ...(dispatchError === undefined ? {} : { dispatchError }),
      assignmentId: assignment?.id ?? null, suspensionId: suspension?.id ?? null,
      pendingInbound: (this.shell.machine.runtime.inboundQueue ?? []).length, pendingSteering: this.shell.runtime?.steeringMessages.length ?? 0,
      pendingFollowUps: (this.shell.machine.runtime.pendingFollowUps ?? []).length,
    });
    if (dispatchError !== undefined) {
      this.shell.trace.append('run_settle_dispatch_failed', { runId, dispatch, message: dispatchError });
      throw new Error(dispatchError);
    }
    return outcome;
  }
  async settleInterruptedRun(previous: string | undefined, runId: string | undefined, dispatch: Trigger, reason: string): Promise<void> {
    await this.settleRun({
      runId, stopReason: 'run_aborted', error: reason, trigger: 'message_received', tier: 'autonomous', lane: 'work', dispatch, mutate: false,
      notEmittedReason: previous === undefined ? 'settle_timeout' : `process_killed:${previous}`,
    });
  }
  private applyAssignmentOutcome(summary: RunSummary, tier: CageTier, trigger: 'message_received' | 'emergence_due'): Trigger {
    const question = this.shell.pendingQuestion;
    this.shell.pendingQuestion = undefined;
    const current = this.shell.machine.runtime.openAssignment;
    const assignment = current?.id === this.detachedAssignmentId ? undefined : current;
    if (tier !== 'work' && this.shell.runLane !== 'chat') return summary.stopReason;
    if (summary.stopReason === 'run_complete' && question && this.detachedAssignmentId === undefined) {
      const suspension: Suspension = { id: `suspension-${this.shell.now().toString(36)}-${randomUUID().slice(0, 8)}`, kind: 'question', assignmentId: assignment?.id ?? '', createdAt: this.shell.now(), runId: summary.runId, question };
      this.shell.machine.updateRuntime({ suspension, ...(assignment ? { openAssignment: { ...assignment, lastRunId: summary.runId, stoppedAt: this.shell.now(), nextStep: 'continue the open task with the answer' } } : {}) });
      this.shell.trace.append('assignment_paused', { runId: summary.runId, assignmentId: assignment?.id ?? '', suspensionId: suspension.id, kind: 'question', questionChars: question.text.length });
      return 'question_paused';
    }
    if (summary.stopReason === 'run_complete') {
      if (this.shell.runLane !== 'chat' && assignment) this.shell.machine.updateRuntime({ openAssignment: undefined, suspension: undefined });
      return 'run_complete';
    }
    const findings = assignment ? this.captureFindings(summary, assignment) : undefined;
    const endedThisRun = summary.toolCalls.some((call) => call.toolName === 'declare_task' && (call.input as { action?: unknown } | undefined)?.action === 'end');
    if (!assignment && endedThisRun) { this.shell.machine.updateRuntime({ suspension: undefined, openAssignment: undefined }); this.shell.trace.append('run_budget_after_task_end', { runId: summary.runId, turns: summary.turns }); return 'run_complete'; }
    const progressed = summary.toolResults.some((result) => !result.isError);
    const attempts = trigger === 'emergence_due' && assignment && !progressed ? (assignment.attempts ?? 0) + 1 : 0;
    const nextResumeAt = attempts > 0 ? this.shell.now() + Math.min(RESUME_BACKOFF_BASE_MS * 2 ** (attempts - 1), RESUME_BACKOFF_CAP_MS) : undefined;
    if (summary.stopReason !== 'budget_exceeded' || (tier === 'work' && !this.shell.config.runBudgetEnabled)) {
      const noProgress = summary.error?.startsWith('no_progress:') === true;
      const lastCall = summary.toolCalls.at(-1);
      const stoppedStep = noProgress ? (lastCall ? `${lastCall.toolName} ${truncate(JSON.stringify(lastCall.input ?? {}), 240)}` : `after turn ${summary.turns}`) : undefined;
      const nextStep = noProgress ? `continue the open task, but report user-visible progress before repeating the same tool call (the previous run stopped after ${summary.turns} turns with no output)` : undefined;
      this.shell.machine.updateRuntime({ suspension: undefined, ...(assignment ? { openAssignment: { ...assignment, lastRunId: summary.runId, grant: undefined, attempts, nextResumeAt, ...(findings ? { findings } : {}), ...(stoppedStep ? { stoppedStep, nextStep } : {}) } } : {}) });
      if (noProgress && assignment) this.shell.trace.append('assignment_stopped', { runId: summary.runId, assignmentId: assignment.id, stoppedStep, nextStep, findingsChars: findings?.length ?? 0 });
      if (attempts > 0 && assignment) this.shell.trace.append('assignment_backoff', { assignmentId: assignment.id, attempts, nextResumeAt });
      return summary.stopReason;
    }
    const lastCall = summary.toolCalls.at(-1);
    const stoppedStep = lastCall ? `${lastCall.toolName} ${truncate(JSON.stringify(lastCall.input ?? {}), 240)}` : `after turn ${summary.turns}`;
    const nextStep = lastCall ? `resume from ${lastCall.toolName}: check its last result, then continue the user-assigned task` : 'continue the user-assigned task from its next step; the budget stopped this run before it finished';
    const estimate = estimateBudgetGrant({ tokens: summary.tokens, turns: summary.turns, limits: this.shell.config.workBudget });
    const violation = this.shell.cage!.violation;
    const suspension: Suspension = {
      id: `suspension-${this.shell.now().toString(36)}-${randomUUID().slice(0, 8)}`, kind: 'budget', assignmentId: assignment?.id ?? '',
      userText: assignment?.text ?? this.shell.currentRunUserText, createdAt: this.shell.now(), runId: summary.runId,
      budget: {
        ...(violation?.violation === 'turn_budget' || violation?.violation === 'token_budget' || violation?.violation === 'daily_budget' ? { violation: violation.violation } : {}),
        tokens: summary.tokens, turns: summary.turns, tokensPerTurn: estimate.tokensPerTurn,
        additionalTokens: estimate.tokens, additionalTurns: estimate.turns, basis: estimate.basis,
      },
    };
    this.shell.machine.updateRuntime({ suspension, ...(assignment ? { openAssignment: { ...assignment, lastRunId: summary.runId, stoppedAt: this.shell.now(), stoppedStep, nextStep, grant: undefined, attempts, nextResumeAt, ...(findings ? { findings } : {}) } } : {}) });
    if (assignment) this.shell.trace.append('assignment_stopped', { runId: summary.runId, assignmentId: assignment.id, stoppedStep, nextStep, findingsChars: findings?.length ?? 0 });
    this.shell.trace.append(assignment ? 'assignment_paused' : 'run_paused', {
      runId: summary.runId, assignmentId: assignment?.id ?? null, suspensionId: suspension.id, kind: 'budget',
      additionalTokens: estimate.tokens, additionalTurns: estimate.turns, tokensPerTurn: Math.round(estimate.tokensPerTurn), basis: estimate.basis,
    });
    return 'budget_paused';
  }
  private captureFindings(summary: RunSummary, assignment: { id: string }): string | undefined {
    const text = (summary.lastAssistantText ?? summary.assistantText).replace(/\s+/gu, ' ').trim();
    if (text === '') return undefined;
    if (text.length <= MAX_ASSIGNMENT_FINDINGS) return text;
    this.shell.trace.append('assignment_findings_truncated', { assignmentId: assignment.id, runId: summary.runId, chars: text.length, kept: MAX_ASSIGNMENT_FINDINGS });
    return `${text.slice(0, MAX_ASSIGNMENT_FINDINGS - 1)}…`;
  }
}
export async function settleWithin(work: Array<Promise<unknown> | undefined>, timeoutMs: number): Promise<boolean> {
  const pending = work.filter((item): item is Promise<unknown> => item !== undefined);
  if (pending.length === 0) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.allSettled(pending).then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
