import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { digestAnchors, type SessionContextItem, type SessionDigestEntry, type SessionToolCall, type SessionTurn } from 'cogmem';
import type { CompanionShell } from './app.ts';
import { readCompanionName } from './companion-name.ts';
import { previousSessionLaneId } from './config.ts';
import { SecretRedactor } from './kernel-host.ts';
import { currentPluginDossiers, type PluginDossier } from './plugins/self-install.ts';
import type { TraceRecord } from './trace.ts';
import { formatWakeAt } from './tui/frame.ts';

const MAX_TASK_STUB_QUOTE_CHARS = 240;
const MAX_TASK_STUBS = 20;
const TASK_STUB_RETRY_MS = 60 * 60_000;
const CHANNEL_RECAP_TURNS = 6;
const CHANNEL_RECAP_TEXT_CHARS = 180;
const CHANNEL_RECAP_TOOLS_PER_TURN = 3;
const CHANNEL_RECAP_SCAN = 200;

export class ContextLanes {
  private readonly redactor = new SecretRedactor();
  private soulFailureTraced = false;
  private pluginDossiers?: PluginDossier[];
  private recapCache?: { runId: string; item?: SessionContextItem };

  constructor(private readonly shell: CompanionShell) {}

  /**
   * The pinned zone is the soul, identity and rules, byte-identical across requests so a provider
   * prefix cache can hit. The variable tail is the only per-turn content: live time, the self-state
   * card and a pending question.
   */
  systemPromptSections(): { pinned: string; tail: string } {
    const pinned = [
      this.soulText(),
      'You are a resident companion agent whose memory is Cogmem. The recall lane in this request is already assembled for the turn; look there first.',
      'Conversation capture is automatic: every user turn and every reply is already written to your memory. The cogmem CLI belongs to the operator, not to you. For one exact ledger row, use the `read` tool with `mem:<eventId>`, or the `memory` tool with action `read`; that is the in-process memory read.',
      'Your memory is one ledger with several lanes. The recall, digest, working-set and conversation lanes are all views of it: a fact from the conversation is a fact from your memory, not a missing or unsaved one.',
      'When you name a source, name the lane ("from our conversation earlier"). Never call a conversation-lane fact "not from long-term memory", and never offer to save what capture has already written. If no lane carries the answer, call `memory` with action `search`; action `recent` reads this session, and `read` opens a `mem:<eventId>` key. Say whether the search found the memory or not; never present a guess as a memory.',
      'You are present at all hours; when nothing needs you, you are quiet rather than chatty.',
      `You have these tools: ${[...new Set(this.shell.host.tools.list().map((tool) => tool.name))].sort().map((name) => `\`${name}\``).join(', ')}. \`memory\` covers on-demand recall (search, read, recent). Use them when the moment needs real work; otherwise just talk.`,
      'Questions about your own state — name, model, next wake, pending proposals, run budget, today’s tokens — are answered from the `<self-state>` block in this request; do not excavate the checkpoint or source. Never put wake ids, proposal ids, or config key names in a user-facing reply unless the user quoted them first. A rename is a configuration change, not a memory: offer `soul rename <name>` with `propose_command`, and never say the name changed, or any action done, submitted, or saved, or an internal mechanism as fact, until this turn’s tool result says so.',
      'To hand the user a shell command, call `propose_command` with the command and a one-line reason. It runs only when the user confirms, never before. For a soul edit, call `propose_soul_edit` and quote its returned byte/token/source receipt; the draft takes effect only when the owner saves it.',
      'A new user line continues the open task by default. Call `declare_task` with action "start" only when the newest line begins a different task, and with "end" when the open task is finished. Judge by meaning, never by a word.',
      'Never invent a memory. If no lane carries a fact, say so plainly and ask; never claim it was not stored.',
    ].filter(Boolean);
    const tail = [this.shell.runLane === 'chat' ? 'This message is conversational: answer briefly and directly. Only `memory` (once or twice), `propose_command`, and `propose_soul_edit` are available.' : '', this.shell.clock ? this.shell.clock.timeContextBlock(this.shell.now()) : '', this.selfStateBlock(), this.suspensionBlock()].filter(Boolean);
    return { pinned: pinned.join('\n\n'), tail: tail.join('\n\n') };
  }

  /**
   * The open assignment as the `working_set` lane's first open loop. A budget stop writes where it
   * stopped and what is next; the next run (user or autonomous wake) reads it verbatim, so the work
   * does not restart from the same file read.
   */
  private openAssignmentBlock(): string {
    const assignment = this.shell.machine.runtime.openAssignment;
    if (!assignment || this.shell.hideAssignmentContext) return '';
    return [
      '<open-assignment>',
      `user-assigned task: ${assignment.text}`,
      assignment.stoppedStep ? `stopped at: ${assignment.stoppedStep}` : '',
      assignment.nextStep ? `next: ${assignment.nextStep}` : '',
      assignment.findings ? `confirmed findings: ${assignment.findings}` : '',
      '</open-assignment>',
    ].filter(Boolean).join('\n');
  }

  /**
   * The resumed run's half of a question pause (#228): the answer is the run's user text, and this
   * block is what makes that answer answerable. It is rendered only while the object exists, which
   * is until the resumed run settles — the question object is gone from an idle shell.
   */
  private suspensionBlock(): string {
    const suspension = this.shell.machine.runtime.suspension;
    if (!suspension || suspension.kind !== 'question' || suspension.question === undefined) return '';
    return [
      '<pending-question>',
      `you asked: ${suspension.question.text}`,
      suspension.question.contextRef ? `about: ${suspension.question.contextRef}` : '',
      "the user's next line is the answer; continue the open task from it.",
      '</pending-question>',
    ].filter(Boolean).join('\n');
  }

  private selfStateBlock(): string {
    const now = this.shell.now();
    const context = this.shell.clock?.timeContext(now);
    const name = plain(readCompanionName(this.shell.config.dataDir) ?? this.shell.config.companionName, 80);
    const proposals = this.shell.currentProposals();
    const label = this.shell.modelLabel.trim();
    const memory = label === '' ? this.shell.statusFace.memoryModelHealth() : undefined;
    const model = label || `${memory!.route}/${memory!.model}`;
    const lines = ['<self-state>', `name: ${name}`, `model: ${model}`];
    if (context?.nextWakeAt !== undefined) {
      const minutes = Math.round((context.nextWakeAt - now) / 60_000);
      const when = minutes <= 0 ? 'now' : minutes < 60 ? `in ${minutes} min` : minutes < 2_880 ? `in ${Math.round(minutes / 60)} hr` : `in ${Math.round(minutes / 1_440)} days`;
      lines.push(`next wake: ${formatWakeAt(context.nextWakeAt, context.timeZone, now)} (${when}) — ${wakeMeaning(context.nextWakeReason ?? '')}`);
    } else {
      lines.push('next wake: none scheduled');
    }
    lines.push(proposals.length === 0 ? 'pending proposals: none' : `pending proposals: ${proposals.length}`, ...proposals.map((proposal) => `- ${proposalTitle(proposal)}`));
    lines.push(`run budget: ${this.shell.config.runBudgetEnabled ? 'on' : 'off'}`, `today's tokens: ${this.shell.statusFace.dailySpent(now)} / ${this.shell.config.dailyBudget.maxTokensPerDay}`, '</self-state>');
    return lines.join('\n');
  }

  systemPrompt(): string {
    const { pinned, tail } = this.systemPromptSections();
    return [pinned, tail].filter(Boolean).join('\n\n');
  }

  /** The active model route's sweet spot, with the shell config as the built-in route's value. */
  targetTokens(): number {
    return this.shell.modelRouter?.targetTokens ?? this.shell.config.contextSweetSpot;
  }

  /** The stable pinned lane: the soul and the shell's rules, split into renderable paragraphs. */
  lanePinned(): string[] {
    return this.systemPromptSections().pinned.split('\n\n').filter(Boolean);
  }

  /** The compiled profile's current entries, one renderable line per entry. */
  laneProfile(): string[] {
    try {
      return this.shell.kernel.profile
        .entries({ projectId: this.shell.config.projectId })
        .map((entry) => `${entry.ledger}/${entry.key}: ${entry.value}`);
    } catch (error) {
      this.shell.trace.append('profile_lane_failed', { message: error instanceof Error ? error.message : String(error) });
      return [];
    }
  }

  laneOpenLoops(query?: string, toolNames: readonly string[] = [], runId?: string): SessionContextItem[] {
    const items: SessionContextItem[] = [];
    const assignment = this.shell.machine.runtime.openAssignment;
    const assignmentText = this.openAssignmentBlock();
    if (assignment && assignmentText) {
      items.push({ id: `assignment:${assignment.id}`, text: assignmentText });
    }
    items.push(...this.lanePluginDossiers(query, toolNames));
    items.push(...this.laneChannelRecap(runId));
    items.push(...this.laneProcedures());
    // A constraint the task-end exit retained is not task material (#255, #263). It was already
    // classified by the kernel's own markers during the last assembly; the shell only keeps the
    // text and re-marks it, so the next assembly's protection rule is unchanged.
    for (const constraint of this.shell.machine.runtime.retainedConstraints ?? []) {
      items.push({ id: constraint.id, text: constraint.text, protected: true });
    }
    return items;
  }

  private laneChannelRecap(runId?: string): SessionContextItem[] {
    if (runId && this.recapCache?.runId === runId) return this.recapCache.item ? [this.recapCache.item] : [];
    const item = this.buildChannelRecap(runId);
    if (runId) this.recapCache = { runId, item };
    return item ? [item] : [];
  }

  private buildChannelRecap(runId?: string): SessionContextItem | undefined {
    const channel = this.shell.currentChannel;
    if (!channel) return undefined;
    const currentTurnId = runId ? `${runId}:0` : undefined;
    try {
      const turns = this.shell.backend.sessionTurns({
        projectId: this.shell.config.projectId,
        agentId: this.shell.config.agentId,
        sessionId: this.shell.config.sessionId,
        limit: CHANNEL_RECAP_SCAN,
      }).turns.filter((turn) =>
        turn.turnId !== currentTurnId
        && (turn.role === 'user' || turn.role === 'assistant')
        && turn.text.trim() !== '');
      const boundary = turns.findLastIndex((turn) => turn.role === 'user' && turn.channel === channel);
      const cross = turns.slice(boundary + 1).filter((turn) => turn.channel !== '' && turn.channel !== channel);
      if (cross.length === 0) return undefined;
      const groups = new Map<string, SessionTurn[]>();
      for (const turn of cross) {
        const key = turn.turnId || turn.eventId;
        groups.set(key, [...(groups.get(key) ?? []), turn]);
      }
      const selected = [...groups.values()].slice(-CHANNEL_RECAP_TURNS);
      const turnIds = new Set(selected.flat().map((turn) => turn.turnId));
      const calls = this.shell.backend.sessionToolCalls({
        projectId: this.shell.config.projectId,
        agentId: this.shell.config.agentId,
        sessionId: this.shell.config.sessionId,
        since: selected[0]![0]!.occurredAt,
      }).filter((call) => turnIds.has(call.turnId) && call.toolName !== 'declare_task');
      const callsByTurn = new Map<string, string[]>();
      for (const call of calls) {
        const input = compactToolInput(call.input);
        callsByTurn.set(call.turnId, [...(callsByTurn.get(call.turnId) ?? []), input ? `工具 ${call.toolName}: ${input}` : `工具 ${call.toolName}`]);
      }
      const lines = [`<channel-recap channel="${channel}">`, '你在其他渠道的近期活动，只作背景；除非主人问起，不要逐条复述。'];
      for (const group of selected) {
        const first = group[0]!;
        lines.push(`- ${first.channel} · ${new Date(first.occurredAt).toISOString()}`);
        const toolLines = (callsByTurn.get(first.turnId) ?? []).slice(0, CHANNEL_RECAP_TOOLS_PER_TURN);
        for (const turn of group) {
          if (turn.role === 'assistant' && toolLines.length > 0) lines.push(...toolLines.splice(0));
          lines.push(`${turn.role === 'user' ? '用户' : '同伴'}：${exactLinePrefix(turn.text, CHANNEL_RECAP_TEXT_CHARS)}`);
        }
        if (toolLines.length > 0) lines.push(...toolLines);
      }
      lines.push('</channel-recap>');
      return { id: `channel-recap:${selected.at(-1)!.at(-1)!.eventId}`, text: lines.join('\n') };
    } catch (error) {
      this.shell.trace.append('channel_recap_failed', { message: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }

  private lanePluginDossiers(query: string | undefined, toolNames: readonly string[]): SessionContextItem[] {
    const mentioned = (query ?? '').toLowerCase();
    const called = new Set(toolNames);
    this.pluginDossiers ??= currentPluginDossiers(this.shell.trace);
    const registered = new Set(this.shell.config.plugins);
    const matched = this.pluginDossiers
      .filter((dossier) => registered.has(dossier.sourcePath))
      .filter((dossier) => mentioned.includes(dossier.name.toLowerCase()) || dossier.tools.some((tool) => called.has(tool)));
    if (matched.length === 0) return [];
    const records = this.shell.trace.read();
    return matched.map((dossier) => ({ id: dossier.id, text: this.renderPluginDossier(dossier, records) }));
  }

  private renderPluginDossier(dossier: PluginDossier, records: readonly TraceRecord[]): string {
    const incidents = records
      .filter((record) => (record.kind === 'plugin_failed' && record.name === dossier.name)
        || (record.kind === 'plugin_health_failed' && (record.id === dossier.proposalId || record.name === dossier.name)))
      .map((record) => `incident: ${new Date(record.at).toISOString()} ${record.kind} ${String(record.message ?? record.reason ?? '')}`);
    return [
      `<plugin-dossier name="${dossier.name}">`,
      `purpose: ${dossier.purpose}`,
      `decision (llm_inference): ${dossier.decision.text}`,
      `interface: provide=[${dossier.permissions.provide.join(', ')}] inject=[${dossier.permissions.inject.join(', ')}] tools=[${dossier.tools.join(', ')}] commands=[${dossier.commands.join(', ')}]`,
      `permissions.data=[${dossier.permissions.data.join(', ')}]`,
      `limitations: ${dossier.limitations.join('; ') || '（未记录）'}`,
      `installed: ${new Date(dossier.installedAt).toISOString()} · proposal ${dossier.proposalId} · v${dossier.version}${dossier.supersedes ? ` supersedes ${dossier.supersedes}` : ''}`,
      `source: ${dossier.sourcePath} sha256=${dossier.sourceSha256} ${this.sourceState(dossier)}`,
      ...incidents,
      '</plugin-dossier>',
    ].join('\n');
  }

  private sourceState(dossier: PluginDossier): string {
    try {
      const current = createHash('sha256').update(readFileSync(dossier.sourcePath)).digest('hex');
      return current === dossier.sourceSha256 ? 'verified' : `mismatch current=${current}`;
    } catch {
      return 'missing';
    }
  }

  /** Start-of-work practice lane (#261): checklist entries stay whole; recall entries may downgrade (#263). */
  laneProcedures(): SessionContextItem[] {
    const assignment = this.shell.machine.runtime.openAssignment;
    if (!assignment || this.shell.hideAssignmentContext) return [];
    try {
      const assembly = this.shell.backend.assembleTaskProcedures({
        projectId: this.shell.config.projectId,
        task: assignment.text,
      });
      return assembly.items
        .filter((item) => item.kind === 'procedure')
        .map((item) => {
          const anchor = item.sourceRefs[0]?.eventId;
          return {
            id: `procedure:${item.entryId}`,
            text: item.text,
            ...(item.mandatory ? { protected: true } : {}),
            ...(anchor === undefined ? {} : {
              sourceRefs: item.sourceRefs
                .map((ref) => ref.eventId)
                .filter((id): id is string => typeof id === 'string' && id !== ''),
              anchorEvent: anchor,
              sourceLocator: `read mem:${anchor}`,
            }),
          };
        });
    } catch (error) {
      this.shell.trace.append('procedure_lane_failed', {
        message: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  laneDigestStubs(): SessionDigestEntry[] {
    this.materializeTaskProcedure(false);
    this.materializeTaskEndStub(undefined, undefined, this.shell.machine.activeRunId);
    return [...(this.shell.machine.runtime.taskStubs ?? [])];
  }

  /** The procedure-book producer (#262); it runs after capture and clears the declaration once the row exists. */
  materializeTaskProcedure(final: boolean): void {
    const pending = this.shell.machine.runtime.lastEndedTask;
    const declaration = pending?.procedure;
    if (!pending || !declaration) return;
    let calls: SessionToolCall[];
    try {
      calls = this.shell.backend.sessionToolCalls({
        projectId: this.shell.config.projectId,
        agentId: this.shell.config.agentId,
        sessionId: this.shell.config.sessionId,
        since: pending.startedAt,
      });
    } catch (error) {
      this.shell.trace.append('task_procedure_failed', {
        assignmentId: pending.assignmentId,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const evidence = procedureEvidenceOf(calls);
    if (!evidence) {
      // Before settle, an empty read means "not yet"; only the settle pass may conclude there was no evidence.
      if (final) {
        this.shell.machine.updateRuntime({ lastEndedTask: { ...pending, procedure: undefined } });
        this.shell.trace.append('task_procedure_skipped', { assignmentId: pending.assignmentId, reason: 'no_trace_evidence' });
      }
      return;
    }
    // #279: the declaration's ledger row is the idempotency key; a replay writes nothing.
    if (this.taskProcedureWritten(evidence.declarationEventId)) {
      try {
        this.shell.kernel.procedures.compile({ projectId: this.shell.config.projectId, now: this.shell.now() });
      } catch (error) {
        this.shell.trace.append('task_procedure_failed', {
          assignmentId: pending.assignmentId,
          message: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      this.shell.machine.updateRuntime({ lastEndedTask: { ...pending, procedure: undefined } });
      this.shell.trace.append('task_procedure_duplicate_skipped', {
        assignmentId: pending.assignmentId,
        declarationEventId: evidence.declarationEventId,
      });
      return;
    }
    try {
      this.shell.kernel.recordTaskEvent({
        projectId: this.shell.config.projectId,
        workspaceId: this.shell.config.projectId,
        threadId: this.shell.config.sessionId,
        sessionId: this.shell.config.sessionId,
        ...(pending.turnId ? { turnId: pending.turnId } : {}),
        title: `${declaration.domain}/${declaration.key}`,
        content: `task completed: ${declaration.domain}/${declaration.key} (${evidence.steps.length} tool calls)`,
        occurredAt: this.shell.now(),
        sourceId: `${this.shell.config.agentId}:${this.shell.config.sessionId}`,
        metadata: {
          sourceAgent: this.shell.config.agentId,
          source: 'companion-shell',
          kind: 'task-procedure',
          procedure: {
            domain: declaration.domain,
            key: declaration.key,
            checklist: declaration.checklist,
            outcome: 'succeeded',
            steps: evidence.steps,
            tools: evidence.tools,
            declarationEventId: evidence.declarationEventId,
          },
        },
      });
      this.shell.kernel.procedures.compile({ projectId: this.shell.config.projectId, now: this.shell.now() });
    } catch (error) {
      this.shell.trace.append('task_procedure_failed', {
        assignmentId: pending.assignmentId,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.shell.machine.updateRuntime({ lastEndedTask: { ...pending, procedure: undefined } });
    this.shell.trace.append('task_procedure_written', {
      assignmentId: pending.assignmentId,
      domain: declaration.domain,
      key: declaration.key,
      steps: evidence.steps.length,
      tools: evidence.tools,
    });
  }

  /** Whether the same end declaration already produced its task_event (#279). */
  private taskProcedureWritten(declarationEventId: string): boolean {
    try {
      return this.shell.backend.taskProcedureRecorded({
        projectId: this.shell.config.projectId,
        declarationEventId,
      });
    } catch (error) {
      this.shell.trace.append('task_procedure_lookup_failed', {
        declarationEventId,
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  materializeTaskEndStub(turnId?: string, runId?: string, deferRunId?: string): void {
    const pending = this.shell.machine.runtime.lastEndedTask;
    if (!pending) return;
    if (deferRunId !== undefined && pending.runId === deferRunId) return;
    const resolvedTurnId = pending.turnId
      ?? (pending.runId !== undefined && pending.runId === runId ? turnId : undefined);
    if (!resolvedTurnId) {
      if (this.shell.now() - pending.endedAt > TASK_STUB_RETRY_MS) {
        this.shell.machine.updateRuntime({ lastEndedTask: undefined });
        this.shell.trace.append('task_stub_skipped', { assignmentId: pending.assignmentId, reason: 'no_turn_id' });
      }
      return;
    }
    let turns: SessionTurn[];
    try {
      turns = this.shell.backend.sessionTurns({
        projectId: this.shell.config.projectId,
        agentId: this.shell.config.agentId,
        sessionId: this.shell.config.sessionId,
      }).turns;
      const previous = previousSessionLaneId(this.shell.config.sessionId);
      if (previous) {
        turns = [...this.shell.backend.sessionTurns({
          projectId: this.shell.config.projectId,
          agentId: this.shell.config.agentId,
          sessionId: previous,
        }).turns, ...turns];
      }
    } catch (error) {
      this.shell.trace.append('task_stub_failed', {
        assignmentId: pending.assignmentId,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const stub = buildTaskStub(turns, {
      startedAt: pending.startedAt,
      turnId: resolvedTurnId,
    });
    if (!stub) {
      if (this.shell.now() - pending.endedAt > TASK_STUB_RETRY_MS) {
        this.shell.machine.updateRuntime({ lastEndedTask: undefined });
        this.shell.trace.append('task_stub_skipped', { assignmentId: pending.assignmentId, reason: 'no_ledger_turn' });
      }
      return;
    }
    const byId = new Map<string, SessionDigestEntry>();
    for (const entry of [...(this.shell.machine.runtime.taskStubs ?? []), stub]) byId.set(entry.entryId, entry);
    const taskStubs = [...byId.values()].slice(-MAX_TASK_STUBS);
    this.shell.machine.updateRuntime({ taskStubs, lastEndedTask: undefined });
    this.shell.trace.append('task_stub_written', {
      assignmentId: pending.assignmentId,
      entryId: stub.entryId,
      sourceRefs: stub.sourceRefs,
      chars: stub.text.length,
    });
  }

  /** The newest soul row, read fresh because F17's editor must reach the next request; an absent row is not a failure. */
  private soulText(): string {
    try {
      return this.shell.kernel.soul.read(this.shell.config.agentId)?.content ?? '';
    } catch (error) {
      // Retry the read every turn, but trace the failure once.
      if (!this.soulFailureTraced) {
        this.soulFailureTraced = true;
        this.shell.trace.append('soul_read_failed', { message: error instanceof Error ? error.message : String(error) });
      }
      return '';
    }
  }

  /**
   * The durable prompt log. A restart has to be able to reconstruct the run.
   */
  recordPrompt(input: {
    runId: string;
    sessionId: string;
    text: string;
    sourceRefs?: Array<{ eventId?: string; sourceId?: string; contentHash?: string }>;
  }): void {
    const marked = this.redactor.mark(input.text);
    const textId = this.shell.stateLedger.record('prompt.text', marked.value, input.sourceRefs);
    this.shell.trace.append('run_prompt', {
      runId: input.runId,
      sessionId: input.sessionId,
      chars: input.text.length,
      textId,
      ...marked.metadata,
    });
  }

}

/** The digest stub a declared task end leaves (#263): exact ledger prefixes, never a model-written summary. */
function buildTaskStub(
  turns: readonly SessionTurn[],
  input: { startedAt: number; turnId: string },
): SessionDigestEntry | undefined {
  const taskTurns = turns.filter((turn) => turn.occurredAt >= input.startedAt);
  if (taskTurns.length === 0) return undefined;
  const currentUser = taskTurns.find((turn) => turn.turnId === input.turnId && turn.role === 'user');
  if (!currentUser) return undefined;
  const currentAssistant = taskTurns.find((turn) => turn.turnId === input.turnId && turn.role === 'assistant');
  const priorAssistant = [...taskTurns.slice(0, taskTurns.indexOf(currentUser))].reverse().find((turn) => turn.role === 'assistant');
  const opening = taskTurns.find((turn) => turn.role === 'user') ?? taskTurns[0]!;
  const closing = priorAssistant ?? currentAssistant ?? opening;
  const quotes: Array<{ label: string; turn: SessionTurn }> = [];
  const seen = new Set<string>();
  const add = (label: string, turn: SessionTurn | undefined): void => {
    if (!turn || seen.has(turn.eventId)) return;
    seen.add(turn.eventId);
    quotes.push({ label, turn });
  };
  add('任务', opening);
  add('做了什么', priorAssistant);
  add(priorAssistant ? '收束' : '做了什么', currentAssistant);
  const text = quotes
    .map((quote) => `${quote.label}：${exactLinePrefix(quote.turn.text, MAX_TASK_STUB_QUOTE_CHARS)}`)
    .join(' · ');
  return {
    entryId: `digest:${closing.eventId}`,
    kind: 'turn',
    sessionId: closing.sessionId,
    occurredAt: closing.occurredAt,
    speaker: closing.speaker,
    text,
    sourceRefs: [...new Set([closing.eventId, ...quotes.map((quote) => quote.turn.eventId)])],
    anchor: digestAnchors(text).length > 0,
  };
}

/** Evidence from captured tool calls only (#262), cut at the end declaration and bounded by the compiler caps. */
function procedureEvidenceOf(calls: readonly SessionToolCall[]): { steps: string[]; tools: string[]; declarationEventId: string } | undefined {
  const end = calls.findIndex((call) =>
    call.toolName === 'declare_task'
    && (call.input as { action?: unknown } | undefined)?.action === 'end');
  if (end < 0) return undefined;
  const ordered = calls.slice(0, end).filter((call) => call.toolName !== 'declare_task');
  if (ordered.length === 0) return undefined;
  const steps = ordered.slice(0, 16).map((call) => {
    const input = compactToolInput(call.input);
    return input ? `${call.toolName}: ${input}` : call.toolName;
  });
  const tools = [...new Set(ordered.map((call) => call.toolName))].slice(0, 8);
  return { steps, tools, declarationEventId: calls[end]!.eventId };
}

/** A tool call's input, one line and bounded: the step names what was called, not the whole file. */
function compactToolInput(input: unknown): string {
  if (input === undefined) return '';
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  if (!text) return '';
  const oneLine = text.replace(/\s+/gu, ' ').trim();
  return oneLine.length <= 120 ? oneLine : `${oneLine.slice(0, 119)}…`;
}

/** The first non-empty line, cut to `limit`; the kept part is an exact prefix of the ledger row. */
function exactLinePrefix(text: string, limit: number): string {
  const line = text.split('\n').find((candidate) => candidate.trim() !== '') ?? text;
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
}

function plain(value: string, limit: number): string {
  const text = value.replace(/\b(?:wake|proposal|plugin-proposal|credential)-[a-z0-9]+(?:-[a-z0-9]+)*\b/giu, '').replace(/\s+/gu, ' ').trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function wakeMeaning(reason: string): string {
  if (reason === 'idle_checkin') return 'my own idle check-in, not a message to you';
  if (reason === 'morning_after_dream') return 'my morning check-in after dreaming, not a message to you';
  if (reason.startsWith('upgrade_report:')) return 'the upgrade report I promised you, not a new message';
  return `my own scheduled check-in: ${plain(reason, 80) || 'scheduled'}`;
}

function proposalTitle(proposal: { kind?: string; command: string; args: string; reason: string; credential?: { service: string } }): string {
  const title = proposal.kind === 'plugin' ? `插件「${plain(proposal.args || proposal.reason, 40)}」` : proposal.kind === 'credential' ? `凭据「${plain(proposal.credential?.service ?? proposal.args, 40)}」` : `/${proposal.command}`;
  return `${title} — ${plain(proposal.reason, 70)}`;
}
