import { readCompanionName, writeCompanionName } from './companion-name.ts';
import type { ApprovalMode } from './approvals.ts';
import { readSoul } from './install/soul.ts';
import { PROACTIVITY_LEVELS } from './proactivity.ts';
import type { SettingEntry } from './settings.ts';
import { contextMetricsLine, laneReportLines, type ContextMetrics, type LaneAssemblyView } from './state/session-lanes.ts';
import { capabilitySourceLabel, type ContextStatusView } from './model/capability.ts';
import type { ToolOutputAccount } from './state/context-budget.ts';
import type { PetEventKind, PetSnapshot } from './pet.ts';
export type CommandSurface = 'palette' | 'resident' | 'tui';
export interface CommandReply {
  text: string;
  data?: Record<string, unknown>;
  receipt?: boolean;
}
export interface CommandHost {
  config(): { dbPath: string; dataDir: string; agentId: string; contextSweetSpot: number };
  lifecycle(): { state: string; seq: number; costDayTokens: number; sandbox: 'on' | 'off'; failedInbound: number; selfCare: string };
  contextTokens(): number;
  contextStatus?(): ContextStatusView | undefined;
  refreshModelCapability?(): Promise<void>;
  contextToolOutput?(): ToolOutputAccount | undefined;
  contextLanes(): LaneAssemblyView | undefined;
  contextMetrics(): ContextMetrics | undefined;
  contextTools(): string[];
  promptCache(): { hit: number; miss: number; percent: number } | undefined;
  lastDream(): { localDate: string; eventCount: number; summary: string } | undefined;
  commitments(): Array<{ candidateId: string; title: string; status: string; updatedAt: number; dueAt?: number }>;
  localTime?(at: number): string;
  parseDeadline?(raw: string): number | undefined;
  rescheduleCommitment?(dueAt: number, target: string): CommandReply;
  cancelCommitment?(target: string): CommandReply;
  completeCommitment?(target: string): CommandReply;
  changeLead?(minutes: number, target: string): CommandReply;
  resetCommitment?(target: string): CommandReply;
  correctCommitment?(target: string, content: string): CommandReply;
  holdAssignment?(): CommandReply | Promise<CommandReply>;
  goalView?(): CommandReply;
  goalList?(): CommandReply;
  goalSet?(objective: string, criteria: string, deadlineAt?: number | null): CommandReply;
  goalProgress?(note: string): CommandReply;
  goalStatus?(status: 'active' | 'paused'): CommandReply;
  goalDone?(): CommandReply;
  goalUse?(target: string): CommandReply;
  browserBackend?(): { backend: string; available: string[] };
  setBrowserBackend?(backend: string): CommandReply;
  candidateQueue(): {
    counts: {
      candidate: number;
      needsConfirmation: number;
      promoted: number;
      rejected: number;
      superseded: number;
      shadow: number;
    };
    items: Array<{
      candidateId: string;
      runId: string;
      candidateType: string;
      status: string;
      confidence: number;
      createdAt: number;
      statusReason?: string;
      promotionTargetType?: string;
    }>;
  };
  proactivityLog?(): { text: string; receipt: boolean };
  proactivityLevel?(): number;
  setProactivityLevel?(level: number): CommandReply;
  settingsView?(): SettingEntry[];
  lifeLog?(): { text: string; receipt: boolean };
  surfacingFeedback?(): {
    types: Array<{ type: string; level: number; stopped: boolean; cooldownUntil: number | null; ignoredCount: number }>;
  };
  stopSurfacing?(type?: string): CommandReply;
  resumeSurfacing?(type: string): CommandReply;
  snooze?(minutes: number, commitmentId?: string): CommandReply;
  wake?(minutes: number, reason: string): CommandReply;
  resendFailedInbound?(id?: string): CommandReply;
  quietWindow?(): { startHour: number; endHour: number; active: boolean } | undefined;
  runBudgetEnabled?(): boolean;
  setRunBudgetEnabled?(enabled: boolean): CommandReply;
  petStatus?(): PetSnapshot;
  setPetMode?(enabled: boolean): CommandReply;
  petEvent?(kind: PetEventKind): CommandReply;
  approvalMode?(): ApprovalMode;
  setApprovalMode?(mode: ApprovalMode): CommandReply;
  acpApprovalCommand?(action: 'list' | 'approve' | 'deny' | 'tasks' | 'reviewed', id?: string): CommandReply;
  whyReport(): string;
  capturePaused(): boolean;
  setCapturePaused(paused: boolean): void;
  continueSuspended(args?: string): CommandReply;
  forgetPreview(start: number, end: number): CommandReply;
  forgetConfirm(): CommandReply;
  exportMemory(path: string | undefined): CommandReply;
  correctProfile(key: string, value: string): Promise<CommandReply>;
  confirmProcedureCorrection(): CommandReply | Promise<CommandReply>;
  sessionModel(): string;
  modelRoutes(): string[];
  modelRouter(): { active: string; lines: string[]; storeError?: string } | undefined;
  switchRoute(name: string): { ok: true; name: string; model: string } | { ok: false; message: string };
  sleep(): Promise<void>;
  upgrade(source: string): Promise<CommandReply>;
  pluginReport(): CommandReply;
  installPlugin(spec: string): Promise<CommandReply>;
  removePlugin(spec: string): Promise<CommandReply>;
}
export interface CoreCommand {
  name: string;
  description: string;
  argumentHint?: string;
  surfaces: readonly CommandSurface[];
  needsMultipleRoutes?: boolean;
  run(host: CommandHost, args: string): CommandReply | Promise<CommandReply>;
}
export function contextStatusLines(info: ContextStatusView): string[] {
  const source = capabilitySourceLabel(info.source);
  const outputSource = capabilitySourceLabel(info.maxOutputSource);
  const lines = info.mode === 'explicit'
    ? [
      `模型：${info.model} · 上下文窗口 ${info.window} token（来源：${source}${info.detail ? `，${info.detail}` : ''}）· 输出预留 ${info.outputReserve} token（上限 ${info.maxOutputTokens} token，${outputSource}）· 显式目标带宽 ${info.explicitTarget ?? info.inputBudget} token（已绕过模型自适应计划）`,
      `显式路径：记忆召回上限 ${info.recallLimit} 条；车道不按模型窗口分配`,
    ]
    : [
      `模型：${info.model} · 上下文窗口 ${info.window} token（来源：${source}${info.detail ? `，${info.detail}` : ''}）· 输出预留 ${info.outputReserve} token（上限 ${info.maxOutputTokens} token，${outputSource}）· 组装预算 ${info.inputBudget} token`,
      `lane 预算：系统 ${info.allocation.system} · 工具声明 ${info.allocation.tools} · 记忆召回 ${info.allocation.memory} · 历史消息 ${info.allocation.history} · 工具结果 ${info.allocation.toolResults} token（召回上限 ${info.recallLimit} 条，单条工具结果折叠阈值 ${info.perToolResultTokens} token）`,
    ];
  if (info.probe) {
    const probe = info.probe;
    if (probe.state === 'failed') lines.push(`能力探测：失败（第 ${probe.attempts} 次，${probe.error ?? 'models_probe_failed'}）${probe.nextRetryAt ? `，${new Date(probe.nextRetryAt).toISOString()} 自动重试` : ''}`);
    else if (probe.state === 'pending') lines.push('能力探测：进行中');
    else if (probe.state === 'ok') lines.push('能力探测：成功（provider /models）');
    else lines.push('能力探测：跳过（路线已声明窗口与输出上限）');
  }
  if (info.actual) {
    const p = info.actual.percent;
    const l = info.actual.lanes;
    lines.push(`本轮组装 ${info.actual.totalTokens} token · 占比：系统 ${p.system}%（${l.system}）· 工具声明 ${p.tools}%（${l.tools}）· 记忆召回 ${p.memory}%（${l.memory}）· 历史消息 ${p.history}%（${l.history}）· 工具结果 ${p.toolResults}%（${l.toolResults}）`);
  } else {
    lines.push('本轮尚无组装记录。');
  }
  return lines;
}
export const CORE_COMMANDS: readonly CoreCommand[] = [
  {
    name: 'soul',
    description: '查看当前 soul（身份与称呼风格）；/soul rename <名字> 改名',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const trimmed = args.trim();
      if (trimmed !== '') {
        const [verb = '', ...rest] = trimmed.split(/\s+/u);
        if (verb.toLowerCase() !== 'rename' || rest.length === 0) return { text: '用法：/soul 或 /soul rename <名字>。', receipt: true };
        const renamed = writeCompanionName(host.config().dataDir, rest.join(' '));
        if (!renamed) return { text: '改名没有完成：install.json 不存在或写不进去；名字仍是原样。', receipt: true };
        return { text: `名字已改为 ${renamed}。`, receipt: true };
      }
      const { dbPath, agentId } = host.config();
      const name = readCompanionName(host.config().dataDir) ?? agentId;
      const row = readSoul(dbPath, agentId);
      if (!row) return { text: `soul 尚未写入。当前名字 ${name}，身份 ${agentId}。` };
      const bytes = Buffer.byteLength(row.content);
      return {
        text: `soul v${row.version}（${bytes} 字节；名字 ${name}）：${row.content.split('\n')[0]}`,
        data: { soul: { version: row.version, bytes, agentId: row.agentId } },
      };
    },
  },
  {
    name: 'forget',
    description: '按时间段删除记忆（先看范围与条数，确认后执行并记审计）',
    argumentHint: '<起> <止> | confirm',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const parts = args.trim().split(/\s+/u).filter(Boolean);
      if (parts.length === 1 && parts[0]!.toLowerCase() === 'confirm') return host.forgetConfirm();
      if (parts.length !== 2) {
        return {
          text: '用法：/forget <起> <止> 预览（如 2026-11-01 2026-11-02），确认后 /forget confirm。窗口含起不含止。',
          receipt: true,
        };
      }
      const start = parseInstant(parts[0]!);
      const end = parseInstant(parts[1]!);
      if (start === undefined || end === undefined) {
        return { text: '时间看不懂：用 ISO 日期/时间（2026-11-01 或 2026-11-01T12:00:00Z）或毫秒时间戳。', receipt: true };
      }
      return host.forgetPreview(start, end);
    },
  },
  {
    name: 'export',
    description: '导出人类可读的记忆归档（Markdown）；数据目录外的路径先确认再写',
    argumentHint: '[文件路径] | confirm',
    surfaces: ['palette', 'resident', 'tui'],
    run: (host, args) => host.exportMemory(args.trim() || undefined),
  },
  {
    name: 'correct',
    description: '纠正一条画像/偏好，或提议纠正一条做法（确认后生效）',
    argumentHint: '<键> <新值> | confirm',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const trimmed = args.trim();
      if (trimmed.toLowerCase() === 'confirm') return host.confirmProcedureCorrection();
      const split = trimmed.search(/\s/u);
      if (split <= 0 || trimmed.slice(split).trim() === '') {
        return { text: '用法：/correct <键> <新值>，或 /correct confirm。键和当前值可用 /export 的 Profile 段或画像册查看。', receipt: true };
      }
      return host.correctProfile(trimmed.slice(0, split), trimmed.slice(split).trim());
    },
  },
  {
    name: 'commitments',
    description: '承诺册概览；改期：reschedule <ISO 时间> <id 或关键词>；完成：complete <id 或关键词>；改提前量：lead <分钟> <id 或关键词>；退回暂定：tentative <id 或关键词>；取消：cancel <id 或关键词>',
    argumentHint: 'reschedule … | cancel … | correct <id|关键词> | <新内容>',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const [verb = '', ...rest] = (args ?? '').trim().split(/\s+/u).filter(Boolean); const shorthandWhen = verb !== '' && Number.isFinite(Date.parse(verb)) ? Date.parse(verb) : undefined;
      if (shorthandWhen !== undefined && rest.length > 0) return host.rescheduleCommitment?.(shorthandWhen, rest.join(' ')) ?? { text: '本进程没有接上承诺册。', receipt: true };
      if (verb === 'snooze') {
        const [rawMinutes = '', id] = rest;
        const minutes = Number(rawMinutes);
        if (!Number.isInteger(minutes) || minutes <= 0) return { text: '用法：/commitments snooze <分钟> [承诺 id]', receipt: true };
        return host.snooze?.(minutes, id) ?? { text: '本进程没有接上承诺册。', receipt: true };
      }
      if (verb === 'reschedule') {
        const [rawWhen = '', ...targetWords] = rest;
        const target = targetWords.join(' ').trim();
        const dueAt = /^\d+$/u.test(rawWhen) ? Number(rawWhen) : Date.parse(rawWhen);
        if (!Number.isFinite(dueAt) || !Number.isSafeInteger(dueAt) || dueAt <= 0 || dueAt > 8.64e15 || target === '') {
          return { text: '用法：/commitments reschedule <ISO 时间，如 2026-12-18T18:00:00+09:00> <承诺 id 或内容关键词>', receipt: true };
        }
        if (!host.rescheduleCommitment) return { text: '本进程没有接上承诺册。', receipt: true };
        return host.rescheduleCommitment(dueAt, target);
      }
      if (verb === 'correct') {
        const [target = '', ...words] = rest.join(' ').split('|').map((part) => part.trim());
        const content = words.join('|').trim();
        if (!target || !content) return { text: '用法：/commitments correct <id 或关键词> | <新内容>', receipt: true };
        return host.correctCommitment?.(target, content) ?? { text: '本进程没有接上承诺册。', receipt: true };
      }
      if (verb === 'lead') { const [rawMinutes = '', ...words] = rest; const minutes = Number(rawMinutes); const target = words.join(' ').trim(); if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 10080 || target === '') return { text: '用法：/commitments lead <1-10080 分钟> <承诺 id 或内容关键词>', receipt: true }; return host.changeLead?.(minutes, target) ?? { text: '本进程没有接上承诺册。', receipt: true }; }
      if (verb === 'tentative') { const target = rest.join(' ').trim(); if (target === '') return { text: '用法：/commitments tentative <承诺 id 或内容关键词>', receipt: true }; return host.resetCommitment?.(target) ?? { text: '本进程没有接上承诺册。', receipt: true }; }
      if (verb === 'complete') { const target = rest.join(' ').trim(); if (target === '') return { text: '用法：/commitments complete <承诺 id 或内容关键词>', receipt: true }; return host.completeCommitment?.(target) ?? { text: '本进程没有接上承诺册。', receipt: true }; }
      if (verb === 'cancel') {
        const target = rest.join(' ').trim();
        if (target === '') return { text: '用法：/commitments cancel <承诺 id 或内容关键词>', receipt: true };
        return host.cancelCommitment?.(target) ?? { text: '本进程没有接上承诺册。', receipt: true };
      }
      const items = host.commitments();
      if (verb === 'page') {
        const page = Number(rest[0] ?? '1');
        const size = 20;
        const pages = Math.max(1, Math.ceil(items.length / size));
        if (!Number.isInteger(page) || page < 1) return { text: `页码需为正整数；共 ${items.length} 条开放承诺，${pages} 页。`, receipt: true };
        if (page > pages) return { text: `第 ${page} 页不存在；共 ${items.length} 条开放承诺，${pages} 页。`, receipt: true };
        const shown = items.slice((page - 1) * size, page * size);
        return { text: [`承诺册第 ${page} 页（共 ${items.length} 条，显示 ${shown.length} 条）：`, ...shown.map((item) => `- ${item.title} · ${item.status}`)].join('\n'), receipt: true, data: { companion_commitments: { items: shown, page, total: items.length } } };
      }
      if (verb !== '') {
        const query = args.trim();
        const matches = items.filter((item) => item.title.includes(query) || (item.dueAt !== undefined && (host.localTime?.(item.dueAt) ?? new Date(item.dueAt).toISOString()).slice(0, 10) === query));
        if (matches.length === 0) return { text: `没有匹配「${query}」的开放承诺。`, receipt: true };
        return { text: [`匹配 ${matches.length} 条：`, ...matches.slice(0, 20).map((item) => `- ${item.dueAt ? host.localTime?.(item.dueAt) ?? new Date(item.dueAt).toISOString().slice(0, 16) : '无日期'} · ${item.title} · ${item.status}`)].join('\n'), receipt: true, data: { companion_commitments: { items: matches } } };
      }
      return { text: `承诺册 ${items.length} 条开放承诺；/commitments page 1 查看前 20 条`, data: { companion_commitments: { items } } };
    },
  },
  {
    name: 'candidates',
    description: '内核候选队列：数量、来源与待审状态；可在星海审核',
    surfaces: ['palette', 'resident', 'tui'],
    run(host) {
      const { counts, items } = host.candidateQueue();
      const byType = new Map<string, number>();
      for (const item of items) byType.set(item.candidateType, (byType.get(item.candidateType) ?? 0) + 1);
      const lines = [
        `候选队列：待治理 ${counts.candidate} · 待确认 ${counts.needsConfirmation} · 影子 ${counts.shadow} · 已晋升 ${counts.promoted} · 已拒绝 ${counts.rejected} · 已取代 ${counts.superseded}`,
        `来源（候选类型）：${byType.size > 0 ? [...byType].map(([type, count]) => `${type} ${count}`).join(' · ') : '无'}`,
      ];
      if (items.length === 0) lines.push('没有待审候选。');
      else {
        const unsettled = counts.candidate + counts.needsConfirmation + counts.shadow;
        lines.push(unsettled > items.length
          ? `未结候选 ${unsettled} 条（列出 ${items.length} 条）：`
          : `未结候选 ${items.length} 条：`);
        for (const item of items) {
          const reason = item.statusReason ? ` · ${item.statusReason}` : '';
          lines.push(`- ${item.candidateType} · ${item.status} · 置信度 ${item.confidence.toFixed(2)}${reason}`);
        }
      }
      return { text: lines.join('\n'), data: { companion_candidates: { counts, items } } };
    },
  },
  {
    name: 'status',
    description: '健康状态页',
    argumentHint: 'budget on|off',
    surfaces: ['palette', 'resident', 'tui'],
    async run(host, args) {
      const [verb = '', value] = args.trim().split(/\s+/u).filter(Boolean);
      if (verb === 'budget') {
        const enabled = value === 'on' ? true : value === 'off' ? false : undefined;
        if (enabled === undefined) return { text: '用法：/status budget on|off', receipt: true };
        return host.setRunBudgetEnabled?.(enabled) ?? { text: '本进程没有接上运行预算开关。', receipt: true };
      }
      const { state, sandbox, failedInbound, selfCare } = host.lifecycle();
      const stateWord = ({ DORMANT: '睡着了', WAKING: '刚醒', IDLE: '待机', RUNNING: '正在做事', DREAMING: '整理记忆', SUSPENDED: '暂停' } as Record<string, string>)[state] ?? state;
      const parts = [sandbox === 'on' ? 'bash 已隔离' : 'bash 没有沙箱隔离（bwrap 不可用）'];
      const quiet = host.quietWindow?.();
      if (quiet !== undefined && typeof quiet.startHour === 'number' && typeof quiet.endHour === 'number') parts.push(`勿扰窗 ${String(quiet.startHour).padStart(2, '0')}:00–${String(quiet.endHour).padStart(2, '0')}:00${quiet.active ? '（生效中）' : ''}`);
      if (!(host.runBudgetEnabled?.() ?? true)) parts.push('运行预算笼已关');
      const modulated = (host.surfacingFeedback?.().types ?? []).filter((type) => type.level > 0 || type.stopped);
      if (modulated.length > 0) parts.push(`浮现降频：${modulated.map((type) => `${type.type} L${type.level}${type.stopped ? '（已停）' : ''} 忽略 ${type.ignoredCount}`).join(' · ')}`);
      if (typeof selfCare === 'string' && selfCare !== '自我照料：无') parts.push(selfCare.replace(/。$/u, ''));
      if (failedInbound > 0) parts.push(`未送达 ${failedInbound} 条`);
      await host.refreshModelCapability?.();
      const info = host.contextStatus?.();
      const context = info ? `\n${contextStatusLines(info).join('\n')}` : '';
      return { text: `${stateWord}，${parts.join('，')}。${context}`, ...(info ? { data: { context: info } } : {}) };
    },
  },
  {
    name: 'approvals',
    description: '批准策略与 ACP 委托审批：/approvals off|on；/approvals acp list|tasks；/approvals acp approve|deny|reviewed <编号>',
    argumentHint: 'off | on | acp list|tasks | acp approve|deny|reviewed <编号>',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const raw = args.trim();
      if (raw === 'acp' || raw.startsWith('acp ')) {
        if (!host.acpApprovalCommand) return { text: '本进程没有接上 ACP 审批账本。', receipt: true };
        const [action = 'list', id = '', extra] = raw.split(/\s+/u).slice(1);
        if ((action === 'list' || action === 'tasks') && id === '' && extra === undefined) return host.acpApprovalCommand(action);
        if ((action === 'approve' || action === 'deny' || action === 'reviewed') && id !== '' && extra === undefined) return host.acpApprovalCommand(action, id);
        return { text: '用法：/approvals acp list|tasks；/approvals acp approve|deny|reviewed <编号>', receipt: true };
      }
      const verb = raw.toLowerCase();
      if (verb === 'off' || verb === 'on') {
        if (!host.setApprovalMode) return { text: '本进程没有接上批准策略开关。', receipt: true };
        return host.setApprovalMode(verb === 'on' ? 'ask' : 'free');
      }
      if (verb !== '') return { text: '用法：/approvals off（自由执行）| /approvals on（非只读命令先询问）| /approvals acp list|tasks|approve|deny|reviewed <编号>', receipt: true };
      const mode = host.approvalMode?.() ?? 'free';
      return { text: mode === 'ask' ? '批准策略：非只读命令先询问；只读查询直接执行；/approvals off 关闭额外批准；/approvals acp list|tasks 查看 ACP 委托审批与任务。' : '批准策略：自由执行（默认）；红线操作仍会确认；/approvals on 改为非只读命令先询问；/approvals acp list|tasks 查看 ACP 委托审批与任务。', receipt: true };
    },
  },
  {
    name: 'pet',
    description: '宠物模式：/pet 查看；/pet on|off 切换；/pet feed|gift 记下喂食/送礼日期',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const verb = args.trim().toLowerCase();
      if (verb === 'on' || verb === 'off') return host.setPetMode?.(verb === 'on') ?? { text: '本进程没有接上宠物模式。', receipt: true };
      if (verb === 'feed' || verb === 'gift') return host.petEvent?.(verb) ?? { text: '本进程没有接上宠物模式。', receipt: true };
      if (verb !== '') return { text: '用法：/pet；/pet on|off；/pet feed|gift', receipt: true };
      const status = host.petStatus?.();
      if (!status) return { text: '本进程没有接上宠物模式。', receipt: true };
      if (status.mode === 'robot') return { text: '机器人模式（宠物状态冻结保留）：精力拉满，没有饥饿、疲劳和作息限制；用 /pet on 开启宠物模式。', receipt: true, data: { pet: status } };
      const date = (at?: number): string => {
        if (at === undefined || !Number.isFinite(at) || Math.abs(at) > 8.64e15) return '无';
        try {
          return (host.localTime?.(at) ?? new Date(at).toISOString()).slice(0, 10);
        } catch {
          return '无';
        }
      };
      const rhythm = status.sleeping ? (status.sleepReason === 'night' ? '睡眠中（夜间）' : '睡眠中（疲惫）') : '清醒';
      return {
        text: [`宠物模式：精力 ${status.energy}/100 · 饱食 ${status.satiety}/100 · 亲近 ${status.closeness}/100`, `作息：${rhythm}`, `最近喂食：${date(status.lastFedAt)}；最近送礼：${date(status.lastGiftAt)}`, '用 /pet feed、/pet gift 互动，/pet off 切回机器人模式。'].join('\n'),
        receipt: true,
        data: { pet: status },
      };
    },
  },
  {
    name: 'resend',
    description: '重发未送达的消息',
    argumentHint: '[id]',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      return host.resendFailedInbound?.(args.trim() || undefined) ?? { text: '当前实例不支持重发。', receipt: true };
    },
  },
  {
    name: 'hold',
    description: '暂挂当前任务的待答问题，保留任务；闲聊后用「继续」接上',
    surfaces: ['palette', 'resident', 'tui'],
    run(host) {
      return host.holdAssignment?.() ?? { text: '当前实例不支持暂挂任务。', receipt: true };
    },
  },
  {
    name: 'browser',
    description: '浏览器后端：/browser 查看；/browser system|chromium|obscura|none 选择（stealth 固定关）',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const trimmed = args.trim();
      if (trimmed === '') {
        const status = host.browserBackend?.() ?? { backend: 'none', available: [] };
        return { text: `浏览器后端：${status.backend}\n可用：${status.available.join(', ') || '无'}\n切换：/browser system|chromium|obscura|none`, receipt: true };
      }
      return host.setBrowserBackend?.(trimmed) ?? { text: '浏览器配置不可用。', receipt: true };
    },
  },
  {
    name: 'goal',
    description: '目标：/goal 查看；/goal set 目标 | 完成标准 | 截止日；/goal progress 进展；/goal pause|resume|done',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const trimmed = args.trim();
      if (trimmed === 'list') return host.goalList?.() ?? { text: '目标簿不可用。', receipt: true };
      if (trimmed === '') return host.goalView?.() ?? { text: '目标簿不可用。', receipt: true };
      const [verb = '', ...rest] = trimmed.split(/\s+/u);
      const body = rest.join(' ').trim();
      if (verb === 'use' || verb === 'select') {
        if (!body) return { text: '用法：/goal use <目标 id 或关键词>', receipt: true };
        return host.goalUse?.(body) ?? { text: '目标簿不可用。', receipt: true };
      }
      if (verb === 'set') {
        const [objective = '', criteria = '', rawDeadline = ''] = body.split('|').map((part) => part.trim());
        if (!objective) return { text: '用法：/goal set <目标> | <完成标准> | [截止日]', receipt: true };
        const deadlineAt = rawDeadline === 'clear' ? null : rawDeadline ? (host.parseDeadline?.(rawDeadline) ?? Date.parse(rawDeadline)) : undefined;
        if (rawDeadline && rawDeadline !== 'clear' && (!Number.isFinite(deadlineAt) || deadlineAt! <= 0)) return { text: '截止日看不懂：用 ISO 日期，如 2026-12-31，或 clear。', receipt: true };
        return host.goalSet?.(objective, criteria || '主人确认完成', deadlineAt) ?? { text: '目标簿不可用。', receipt: true };
      }
      if (verb === 'progress') {
        if (!body) return { text: '用法：/goal progress <进展>', receipt: true };
        return host.goalProgress?.(body) ?? { text: '目标簿不可用。', receipt: true };
      }
      if (verb === 'pause') return host.goalStatus?.('paused') ?? { text: '目标簿不可用。', receipt: true };
      if (verb === 'resume') return host.goalStatus?.('active') ?? { text: '目标簿不可用。', receipt: true };
      if (verb === 'done') return host.goalDone?.() ?? { text: '目标簿不可用。', receipt: true };
      return { text: '用法：/goal；/goal set 目标 | 标准；/goal use 目标；/goal progress 进展；/goal pause|resume|done', receipt: true };
    },
  },
  {
    name: 'wake',
    description: '给同伴设一个自己的醒来意图（分钟 + 理由）',
    argumentHint: '<分钟> <理由>',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const trimmed = args.trim();
      const split = trimmed.search(/\s/u);
      const minutes = Number(split < 0 ? trimmed : trimmed.slice(0, split));
      const reason = split < 0 ? '' : trimmed.slice(split).trim();
      if (!Number.isInteger(minutes) || minutes <= 0 || reason === '') return { text: '用法：/wake <分钟> <理由>', receipt: true };
      if (!host.wake) return { text: '本进程没有接上醒来意图。', receipt: true };
      return host.wake(minutes, reason);
    },
  },
  {
    name: 'surfacing',
    description: '浮现反馈：查看降频，或让某个来源停下 / 恢复',
    argumentHint: '[log | life | why | stop [来源] | resume <来源>]',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const [verb = '', type] = args.trim().split(/\s+/u).filter(Boolean);
      if (verb === 'log') return host.proactivityLog?.() ?? { text: '本进程没有接上主动性账本。', receipt: true };
      if (verb === 'life') return host.lifeLog?.() ?? { text: '本进程没有接上生活清单。', receipt: true };
      if (verb === 'why') return { text: host.whyReport(), receipt: true };
      if (verb === 'stop') return host.stopSurfacing?.(type) ?? { text: '本进程没有接上浮现反馈。', receipt: true };
      if (verb === 'resume' && type !== undefined) return host.resumeSurfacing?.(type) ?? { text: '本进程没有接上浮现反馈。', receipt: true };
      const state = host.surfacingFeedback?.();
      if (!state) return { text: '本进程没有接上浮现反馈。', receipt: true };
      const lines = state.types.map((entry) => `${entry.type}：L${entry.level} 忽略 ${entry.ignoredCount}${entry.stopped ? ' · 已停' : ''}${entry.cooldownUntil === null ? '' : ` · 冷却至 ${new Date(entry.cooldownUntil).toISOString()}`}`);
      return { text: ['浮现反馈（按来源）：', ...lines, '用 /surfacing stop [来源] 停下，/surfacing resume <来源> 恢复。'].join('\n') };
    },
  },
  {
    name: 'settings',
    description: '设置一览：当前值、默认值、改法与说明书原文；只读，改设置要先确认',
    argumentHint: '[关键词]',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const entries = host.settingsView?.();
      if (!entries) return { text: '本进程没有接上设置表。', receipt: true };
      const query = args.trim().toLowerCase();
      const words = query.split(/\s+/u).filter(Boolean);
      const picked = entries.filter((entry) => words.length === 0 || words.some((word) => `${entry.key} ${entry.label} ${entry.doc}`.toLowerCase().includes(word)));
      if (picked.length === 0) return { text: `没有匹配「${query}」的设置。可查的键：${entries.map((entry) => entry.key).join('、')}`, receipt: true };
      return {
        text: picked.map((entry) => `${entry.key}（${entry.label}）：现在 ${entry.value}；默认 ${entry.defaultValue}${entry.command ? `；改法 ${entry.command}（先确认才写）` : '；只能讲，不能在对话里改'}${entry.doc ? `\n  说明书：${entry.doc}` : ''}`).join('\n'),
        receipt: true,
        data: { settings: picked },
      };
    },
  },
  {
    name: 'proactivity',
    description: '主动性档位：查看，或 /proactivity <0-4> 调（0 从不 → 4 粘人）',
    argumentHint: '[0-4]',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const verb = args.trim();
      const levels = PROACTIVITY_LEVELS.map((profile, index) => `${index} ${profile.name} · 每天最多 ${profile.dailyLimit} 条`).join('\n');
      if (verb !== '') {
        const level = /^\d+$/u.test(verb) ? Number(verb) : PROACTIVITY_LEVELS.findIndex((profile) => profile.name === verb);
        if (level < 0 || level >= PROACTIVITY_LEVELS.length) {
          return { text: `用法：/proactivity <0-${PROACTIVITY_LEVELS.length - 1}>\n${levels}`, receipt: true };
        }
        return host.setProactivityLevel?.(level) ?? { text: '本进程没有接上主动性档位。', receipt: true };
      }
      const level = host.proactivityLevel?.();
      if (level === undefined) return { text: '本进程没有接上主动性档位。', receipt: true };
      return { text: [`主动性档位：${PROACTIVITY_LEVELS[level]!.name}（${level}）`, levels, '用 /proactivity <0-4> 调。'].join('\n'), receipt: true };
    },
  },
  {
    name: 'context',
    description: '上下文车道构成',
    surfaces: ['palette', 'resident', 'tui'],
    async run(host) {
      await host.refreshModelCapability?.();
      const info = host.contextStatus?.();
      const lanes = host.contextLanes();
      const lines = lanes
        ? [...laneReportLines(lanes, host.contextTokens()), ...(info ? contextStatusLines(info) : [])]
        : [`目标带宽 ${host.config().contextSweetSpot} token，尚无车道组装记录：发一条消息后再看。`, ...(info ? contextStatusLines(info) : [])];
      const metrics = host.contextMetrics();
      if (lanes && metrics) lines.push(contextMetricsLine(metrics));
      const toolOutput = host.contextToolOutput?.();
      if (toolOutput && toolOutput.toolOutputTokens >= 0) {
        const total = host.contextTokens();
        const share = total > 0 ? Math.round((toolOutput.toolOutputTokens / total) * 100) : 0;
        const folded = toolOutput.foldedResults > 0 ? `；折叠 ${toolOutput.foldedResults} 条` : '';
        lines.push(`本轮工具输出 ${toolOutput.toolOutputTokens} token（占请求 ${share}%${folded}）`);
        if (toolOutput.requestBudgetTokens !== undefined) {
          lines.push(`整请求预算 ${toolOutput.requestBudgetTokens} token（原始工具输出 ${toolOutput.rawTokens} token）`);
        }
      }
      const cache = host.promptCache();
      if (cache) lines.push(`provider 实报 prompt 缓存命中 ${cache.percent}%（命中 ${cache.hit} / 未命中 ${cache.miss} token）。`);
      else lines.push('provider 缓存：上游未回报缓存字段。');
      const tools = host.contextTools();
      if (tools.length > 0) lines.push(`已装载工具：${tools.join('、')}`);
      return { text: lines.join('\n') };
    },
  },
  {
    name: 'sleep',
    description: '让它进 DORMANT（关窗只是你走了）',
    surfaces: ['palette', 'resident', 'tui'],
    async run(host) {
      await host.sleep();
      return { text: '已让它进 DORMANT。' };
    },
  },
  {
    name: 'upgrade',
    description: '从静默态升级（旁置新版 → 快照 → 迁移 → 健康门 → 切换，失败回滚）',
    argumentHint: '<新版目录>',
    surfaces: ['palette', 'resident', 'tui'],
    run: (host, args) => host.upgrade(args.trim()),
  },
  {
    name: 'plugins',
    description: '原生插件：查看已登记 / 已加载，登记或摘除一个（登记后重启生效）',
    argumentHint: '[add|remove <包名或路径>]',
    surfaces: ['palette', 'resident', 'tui'],
    run(host, args) {
      const [verb = '', ...rest] = args.trim().split(/\s+/u).filter(Boolean);
      if (verb === 'add' || verb === 'install') {
        const spec = rest.join(' ');
        if (spec === '') return { text: '用法：/plugins add <包名或路径>（例如 ./plugins/hello.ts）', receipt: true };
        return host.installPlugin(spec);
      }
      if (verb === 'remove' || verb === 'rm') {
        const spec = rest.join(' ');
        if (spec === '') return { text: '用法：/plugins remove <包名或路径>', receipt: true };
        return host.removePlugin(spec);
      }
      if (verb !== '' && verb !== 'list') return { text: '用法：/plugins [add|remove <包名或路径>]', receipt: true };
      return host.pluginReport();
    },
  },
  {
    name: 'dream',
    description: '最近一次做梦产物',
    surfaces: ['palette', 'resident', 'tui'],
    run(host) {
      const product = host.lastDream();
      return {
        text: product ? `${product.localDate}：${product.summary}` : '本会话尚无做梦产物。',
        data: product ? { companion_dream: { product } } : undefined,
      };
    },
  },
  {
    name: 'pause',
    description: '暂停捕获（壳不再写内核；重启后仍是暂停）',
    surfaces: ['palette', 'resident', 'tui'],
    run(host) {
      if (host.capturePaused()) return { text: '已在暂停捕获中：此刻壳不把会话内容写进内核。/resume 恢复。', receipt: true };
      host.setCapturePaused(true);
      return { text: '已暂停捕获：壳不再把新的会话内容写进内核。这个状态随 checkpoint 持久化，重启后仍是暂停；/resume 恢复。', receipt: true };
    },
  },
  {
    name: 'resume',
    description: '恢复捕获（/pause 之后）',
    surfaces: ['palette', 'resident', 'tui'],
    run(host) {
      if (!host.capturePaused()) return { text: '捕获本来就在进行中，没有需要恢复的暂停。', receipt: true };
      host.setCapturePaused(false);
      return { text: '已恢复捕获：接下来的回合会照常写进内核。', receipt: true };
    },
  },
  {
    name: 'continue',
    description: '续跑挂起或停下的任务；/continue drop 丢弃待续任务',
    surfaces: ['palette', 'resident', 'tui'],
    run: (host, args) => host.continueSuspended(args),
  },
  {
    name: 'model',
    description: '查看 / 切换模型路线（不重启、不断会话）',
    argumentHint: '<名称>',
    surfaces: ['palette', 'resident', 'tui'],
    needsMultipleRoutes: true,
    async run(host, args) {
      const router = host.modelRouter();
      if (!router) return { text: `会话模型：${host.sessionModel()}（本进程未接入路线表，切换需重装或重启）。` };
      const requested = args.trim();
      if (requested !== '') {
        const switched = host.switchRoute(requested);
        if (!switched.ok) return { text: `切换失败：${switched.message}` };
        await host.refreshModelCapability?.();
        const info = host.contextStatus?.();
        const line = info ? `\n${contextStatusLines(info)[0]}` : '';
        return {
          text: `已切到路线「${switched.name}」（${switched.model}）。下一回合生效：进程没重启，会话没断。${line}`,
          data: { companion_model_routes: { routes: host.modelRoutes(), active: switched.name }, ...(info ? { context: info } : {}) },
        };
      }
      const warning = router.storeError ? [`⚠ 路线表有问题：${router.storeError}（内置 mg 仍可用；修好或删掉这个文件再重试）`] : [];
      return {
        text: [`当前路线：${router.active}`, ...router.lines, ...warning, '用 /model <名称> 切换（不重启、不断会话）'].join('\n'),
        data: { companion_model_routes: { routes: host.modelRoutes(), active: router.active } },
      };
    },
  },
  {
    name: 'help',
    description: '快捷键与命令',
    surfaces: ['palette', 'resident', 'tui'],
    run: () => ({ text: 'Enter 发送 · Shift+Enter 换行 · / 命令面板 · Esc 撤回排队消息 · /exit 断开附着 · /sleep 进 DORMANT · 提议出现时 Enter 执行 / Esc 放弃' }),
  },
  {
    name: 'exit',
    description: '断开附着（常驻进程继续）',
    surfaces: ['palette', 'tui'],
    run: () => ({ text: '断开附着。常驻进程继续运行。', receipt: true }),
  },
];
export function coreCommandFor(name: string, surface: CommandSurface): CoreCommand | undefined {
  return CORE_COMMANDS.find((command) => command.name === name && command.surfaces.includes(surface));
}
export function availableCoreCommand(
  name: string,
  surface: CommandSurface,
  options: { multipleRoutes?: boolean } = {},
): CoreCommand | undefined {
  const command = coreCommandFor(name, surface);
  if (!command) return undefined;
  if (command.needsMultipleRoutes === true && options.multipleRoutes !== true) return undefined;
  return command;
}
function nearestCommand(name: string): string | undefined {
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const command of CORE_COMMANDS) {
    const distance = editDistance(name.toLowerCase(), command.name);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = command.name;
    }
  }
  return best;
}
export function unknownCommandReply(name: string): CommandReply {
  const moved: Record<string, string> = { memory: '已移除', snooze: '已并入 /commitments snooze', why: '已并入 /surfacing why' };
  if (Object.hasOwn(moved, name)) return { text: `/${name} ${moved[name]}。`, receipt: true };
  const nearest = nearestCommand(name);
  const hint = nearest === undefined || nearest === name ? '' : `想用 /${nearest}？`;
  return { text: `没有 /${name} 这个命令。${hint}`, receipt: true };
}
function parseInstant(text: string): number | undefined {
  if (/^\d{13}$/u.test(text)) return Number(text);
  const parsed = Date.parse(text.includes('T') ? text : text.replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : undefined;
}
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, substitution);
    }
    previous = current;
  }
  return previous[b.length];
}
