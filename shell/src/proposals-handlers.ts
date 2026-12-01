import { randomUUID } from 'node:crypto';
import type { CompanionShell } from './app.ts';
import type { CommandReply } from './commands.ts';
import { executeProposal, type CommandProposal, type ProposalConfirmation } from './proposals.ts';

const MAX_RETAINED_CONSTRAINTS = 8;

export class ProposalsHandlers {
  /** The proposal that offers `/continue` for the current pause; Esc on it is the owner's refusal. */
  private suspensionProposalId?: string;
  private continuationProposalId?: string;

  constructor(private readonly shell: CompanionShell) {}

  async confirmProposal(id: string): Promise<{ ok: boolean; proposal?: CommandProposal; reason?: string; reply?: CommandReply }> {
    const credential = this.shell.credentials.proposal(id);
    if (credential) return { ok: false, proposal: credential, reason: 'credential_input_required' };
    const plugin = this.shell.pluginProposals.get(id);
    if (plugin) {
      if (plugin.status !== 'pending') {
        return { ok: false, proposal: plugin, reason: `proposal_not_pending: ${plugin.status}` };
      }
      const approved = this.shell.pluginProposals.markApproved(plugin.id);
      if (!approved) return { ok: false, proposal: plugin, reason: 'no_such_proposal' };
      const outcome = await this.shell.pluginsAdmin.installProposal(plugin.id);
      const settled = this.shell.pluginProposals.settle(plugin.id, outcome.reply.text, outcome.ok) ?? approved;
      return {
        ok: outcome.ok,
        proposal: settled,
        ...(outcome.ok ? {} : { reason: outcome.reply.text }),
        reply: outcome.reply,
      };
    }
    const proposal = this.shell.proposals.get(id);
    const confirmation: ProposalConfirmation | undefined = proposal
      ? { kind: 'user-confirm', proposalId: proposal.id, at: this.shell.now() }
      : undefined;
    const outcome = await executeProposal(proposal, confirmation, {
      dispatch: (command, args) => this.shell.runCommand(command, args),
      trace: this.shell.trace,
      now: this.shell.now,
    });
    if (outcome.ok && proposal) this.shell.proposals.settled(proposal);
    return {
      ok: outcome.ok,
      ...(proposal ? { proposal } : {}),
      ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
      ...(outcome.reply ? { reply: outcome.reply } : {}),
    };
  }

  /** The user's "Esc": retire a pending proposal; it can never be confirmed after this. */
  discardProposal(id: string): CommandProposal | undefined {
    const credential = this.shell.credentials.proposal(id);
    if (credential) {
      this.shell.credentials.cancel(id, 'terminal');
      return credential;
    }
    const plugin = this.shell.pluginProposals.discard(id);
    if (plugin) return plugin;
    const proposal = this.shell.proposals.discard(id);
    if (proposal && id === this.suspensionProposalId) {
      this.suspensionProposalId = undefined;
      this.rejectSuspended();
    }
    if (proposal && id === this.continuationProposalId) {
      this.continuationProposalId = undefined;
      this.dropContinuation('owner_discarded');
    }
    return proposal;
  }

  /** The pending offers, for tests and any face that wants the list rather than the transcript. */
  currentProposals(): CommandProposal[] {
    return [...this.shell.proposals.pending(), ...this.shell.pluginProposals.pending(), ...this.shell.credentials.pending().flatMap((request) => {
      const proposal = this.shell.credentials.proposal(request.id);
      return proposal ? [proposal] : [];
    })];
  }

  offerResume(suspensionId: string): void {
    const suspension = this.shell.machine.runtime.suspension;
    if (!suspension || suspension.id !== suspensionId || suspension.kind !== 'budget') return;
    const budget = suspension.budget;
    const task = suspension.userText?.trim() ? `任务「${suspension.userText.trim().slice(0, 80)}」：` : '当前任务：';
    const cap = budget?.violation === 'turn_budget' ? '回合' : budget?.violation === 'token_budget' ? 'token ' : budget?.violation === 'daily_budget' ? '每日 token ' : '';
    const reason = `${task}${cap}预算到顶（本轮 ${budget?.tokens ?? 0} token / ${budget?.turns ?? 0} 回合）；追加 ${budget?.additionalTokens ?? 0} token / ${budget?.additionalTurns ?? 0} 回合后可原地继续，确认提议或回复 /continue 即可批准。`;
    const { proposal } = this.shell.proposals.propose({
      command: 'continue',
      args: suspension.id,
      reason,
    });
    this.suspensionProposalId = proposal.id;
    void this.shell.host.bus.emit('terminal_print', { text: `预算到顶：${reason}\n` });
  }

  offerContinuation(assignment: { id: string; text: string; stoppedStep?: string }): void {
    if (this.continuationProposalId) this.shell.proposals.discard(this.continuationProposalId);
    const task = assignment.text.trim().slice(0, 80);
    const reason = `任务「${task}」停在 ${assignment.stoppedStep ?? '上一轮'}；要续跑，确认 /continue 或回复 /continue；要丢弃，确认 /continue drop 或按 Esc。`;
    const { proposal } = this.shell.proposals.propose({ command: 'continue', args: assignment.id, reason });
    this.continuationProposalId = proposal.id;
    void this.shell.host.bus.emit('terminal_print', { text: `${reason}\n` });
  }

  noticeEscalation(brief: string): void {
    const text = `这条消息已升级为持续任务「${brief.trim().slice(0, 80)}」：本轮已开始执行工具。要丢弃后续续跑，回复 /continue drop；继续说话不会停止本轮。`;
    void this.shell.host.bus.emit('terminal_print', { text: `${text}\n` });
    void this.shell.host.bus.emit('companion_notice', { text, tone: 'warn' });
  }

  private dropContinuation(reason: string): CommandReply {
    if (this.continuationProposalId) this.shell.proposals.discard(this.continuationProposalId);
    this.continuationProposalId = undefined;
    const suspension = this.shell.machine.runtime.suspension;
    const assignment = this.shell.machine.runtime.openAssignment;
    if (suspension) {
      this.rejectSuspended();
      return { text: '已丢弃挂起的任务。', receipt: true };
    }
    if (!assignment) return { text: '现在没有待续任务。', receipt: true };
    this.shell.machine.updateRuntime({ openAssignment: undefined });
    this.shell.trace.append('assignment_continuation_dropped', {
      assignmentId: assignment.id,
      reason,
      findingsChars: assignment.findings?.length ?? 0,
    });
    return { text: '已丢弃待续任务，后续新消息不会再挂上它。', receipt: true };
  }

  continueSuspended(args?: string): CommandReply {
    if (args?.trim() === 'drop') return this.dropContinuation('owner_discarded');
    const suspension = this.shell.machine.runtime.suspension;
    if (this.shell.machine.state === 'SUSPENDED' && suspension) {
      if (suspension.kind !== 'budget') return { text: '这次挂起在等一个回答，不是等预算：直接回复即可。', receipt: true };
      return this.resumeSuspended(suspension);
    }
    const assignment = this.shell.machine.runtime.openAssignment;
    if (this.shell.machine.state === 'IDLE' && assignment?.lastRunId) {
      if (this.continuationProposalId) this.shell.proposals.discard(this.continuationProposalId);
      this.continuationProposalId = undefined;
      this.shell.machine.updateRuntime({ openAssignment: { ...assignment, grant: undefined, attempts: 0, nextResumeAt: undefined } });
      this.shell.trace.append('assignment_resume_approved', { assignmentId: assignment.id, runId: assignment.lastRunId });
      setTimeout(() => {
        void this.shell.runLoop.executeRun(assignment.text, 'message_received', 'assignment_resume', 'message_received').catch((error) =>
          this.shell.trace.append('assignment_resume_failed', { assignmentId: assignment.id, message: error instanceof Error ? error.message : String(error) }),
        );
      }, 0);
      return { text: '已确认续跑：原任务接着上次停下的位置继续。', receipt: true };
    }
    return { text: '现在没有挂起的 run，不需要续跑。', receipt: true };
  }

  private resumeSuspended(suspension: NonNullable<CompanionShell['machine']['runtime']['suspension']>): CommandReply {
    if (this.shell.statusFace.dailyBudgetExceeded()) this.shell.statusFace.announceDailyBudget('budget_approved');
    const assignment = this.shell.machine.runtime.openAssignment;
    if (assignment && assignment.id !== suspension.assignmentId) {
      this.shell.trace.append('suspension_resume_refused', { id: suspension.id, reason: 'assignment_mismatch' });
      return { text: '挂起对象与当前任务对不上，没有续跑（痕迹已记）。', receipt: true };
    }
    const grant = { tokens: suspension.budget?.additionalTokens ?? 0, turns: suspension.budget?.additionalTurns ?? 0 };
    if (this.suspensionProposalId) this.shell.proposals.discard(this.suspensionProposalId);
    this.suspensionProposalId = undefined;
    this.shell.machine.updateRuntime({
      ...(assignment ? { openAssignment: { ...assignment, grant, attempts: 0, nextResumeAt: undefined } } : {}),
      suspension: undefined,
    });
    this.shell.trace.append('suspension_approved', { id: suspension.id, assignmentId: assignment?.id ?? null, grant, basis: suspension.budget?.basis });
    setTimeout(() => {
      void this.resumeSuspendedRun(suspension.userText ?? '', grant).catch((error) =>
        this.shell.trace.append('suspension_resume_failed', { assignmentId: assignment?.id ?? null, message: error instanceof Error ? error.message : String(error) }),
      );
    }, 0);
    return { text: `已批准：追加 ${grant.tokens} token / ${grant.turns} 回合，原地续跑。`, receipt: true };
  }

  private async resumeSuspendedRun(userText: string, grant?: { tokens: number; turns: number }): Promise<void> {
    if (this.shell.machine.state !== 'SUSPENDED') {
      this.shell.trace.append('suspension_resume_skipped', { reason: `state:${this.shell.machine.state}` });
      return;
    }
    await this.shell.runLoop.executeRun(userText, 'message_received', 'budget_approved', 'budget_approved', grant);
  }

  private rejectSuspended(): void {
    const suspension = this.shell.machine.runtime.suspension;
    if (this.shell.machine.state !== 'SUSPENDED' || !suspension) return;
    this.shell.trace.append('suspension_rejected', {
      id: suspension.id,
      assignmentId: suspension.assignmentId,
      kind: suspension.kind,
      additionalTokens: suspension.budget?.additionalTokens ?? null,
      closedAs: 'budget_exceeded',
    });
    this.shell.machine.updateRuntime({ suspension: undefined, openAssignment: undefined });
    void this.shell.machine.dispatch('budget_rejected', { reason: 'owner_rejected_budget' }).catch((error) =>
      this.shell.trace.append('suspension_reject_failed', { id: suspension.id, message: error instanceof Error ? error.message : String(error) }),
    );
  }

  supersedeSuspension(reason: string): void {
    const suspension = this.shell.machine.runtime.suspension;
    if (!suspension) return;
    if (this.suspensionProposalId) this.shell.proposals.discard(this.suspensionProposalId);
    this.suspensionProposalId = undefined;
    this.shell.trace.append('suspension_superseded', {
      id: suspension.id,
      assignmentId: suspension.assignmentId,
      kind: suspension.kind,
      reason,
      closedAs: 'budget_exceeded',
    });
    this.shell.machine.updateRuntime({ suspension: undefined });
  }

  askUser(input: { question: string; context?: string }): { ok: boolean; text: string } {
    const question = input.question.trim();
    if (question === '') return { ok: false, text: 'invalid_arguments: "question" must be a non-empty string' };
    if (this.shell.runTier !== 'work' || this.shell.machine.state !== 'RUNNING') {
      this.shell.trace.append('question_refused_autonomous', { chars: question.length });
      return { ok: false, text: 'ask_user_unavailable: 这次是自主 run，没有人在等你的问题；不要等，直接按现有信息做完或收尾。' };
    }
    const contextRef = input.context?.trim();
    this.shell.pendingQuestion = {
      text: question,
      ...(contextRef ? { contextRef } : {}),
    };
    this.shell.trace.append('question_registered', { chars: question.length, contextChars: contextRef?.length ?? 0 });
    return { ok: true, text: '已登记问题：这次 run 到此挂起，用户回答后原任务原地续跑。不要再调用工具，也不要假装已经得到回答。' };
  }

  declareTask(input: { action?: string; runId?: string; domain?: string; key?: string; checklist?: boolean }): { ok: boolean; text: string } {
    const action = input.action;
    if (action !== 'start' && action !== 'end') {
      return { ok: false, text: 'invalid_arguments: "action" must be "start" or "end"' };
    }
    if (this.shell.runTier !== 'work' || this.shell.machine.state !== 'RUNNING') {
      this.shell.trace.append('assignment_declaration_refused', { action, runId: input.runId, reason: `tier:${this.shell.runTier}`, state: this.shell.machine.state });
      return { ok: false, text: 'declare_task_unavailable: 只有用户在场的 work run 才能声明任务边界；自主 run 不要调用。' };
    }
    const previous = this.shell.machine.runtime.openAssignment;
    if (action === 'end') {
      if (!previous) {
        this.shell.trace.append('assignment_declaration_refused', { action, runId: input.runId, reason: 'no_open_assignment' });
        return { ok: false, text: 'declare_task_refused: 现在没有 open assignment，无需声明结束。' };
      }
      const workingItem = this.shell.lastLaneAssembly
        ?.lanes.find((lane) => lane.lane === 'working_set')
        ?.items.find((item) => item.id === `assignment:${previous.id}`);
      const retained = workingItem?.protected === true
        ? [...(this.shell.machine.runtime.retainedConstraints ?? []), { id: `constraint:${previous.id}`, text: workingItem.text }]
            .slice(-MAX_RETAINED_CONSTRAINTS)
        : this.shell.machine.runtime.retainedConstraints;
      const domain = input.domain?.trim() ?? '';
      const key = input.key?.trim() ?? '';
      const procedure = domain !== '' && key !== ''
        ? { domain, key, checklist: input.checklist === true }
        : undefined;
      this.shell.machine.updateRuntime({
        openAssignment: undefined,
        lastEndedTask: {
          assignmentId: previous.id,
          startedAt: previous.startedAt,
          endedAt: this.shell.now(),
          ...(input.runId ? { runId: input.runId, turnId: `${input.runId}:0` } : {}),
          ...(procedure ? { procedure } : {}),
        },
        ...(retained === undefined ? {} : { retainedConstraints: retained }),
      });
      this.shell.trace.append('assignment_declared', {
        action,
        runId: input.runId,
        previousAssignmentId: previous.id,
        assignmentId: null,
        textChars: previous.text.length,
        protectedRetained: workingItem?.protected === true,
        procedure: procedure ? `${procedure.domain}/${procedure.key}` : null,
      });
      return {
        ok: true,
        text: procedure
          ? '已声明任务结束：open assignment 已收束，本 run 剩余部分不再把它当待办；做法条目将由本任务的真实工具轨迹生成。'
          : '已声明任务结束：open assignment 已收束，本 run 剩余部分不再把它当待办。未填 domain/key，本次不写入做法册。',
      };
    }
    const brief = this.shell.currentRunUserText.trim().slice(0, 500);
    const assignment = {
      id: `assignment-${this.shell.now().toString(36)}-${randomUUID().slice(0, 8)}`,
      origin: 'user_message' as const,
      text: brief,
      latestUserText: brief,
      startedAt: this.shell.now(),
    };
    this.shell.machine.updateRuntime({ openAssignment: assignment });
    this.shell.trace.append('assignment_declared', {
      action,
      runId: input.runId,
      previousAssignmentId: previous?.id ?? null,
      assignmentId: assignment.id,
      textChars: brief.length,
    });
    return { ok: true, text: '已声明新任务：旧 assignment 已收束，新任务以最新用户消息为简报；后续只围绕它继续。' };
  }

}
