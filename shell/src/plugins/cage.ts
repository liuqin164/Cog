import type { EventBus } from '../bus.ts';
import type { RunBudget } from '../state/agent-loop.ts';
import type { TraceLog } from '../trace.ts';
import type { NativePlugin } from './host.ts';

export interface CageConfig {
  maxTurnsPerRun: number;
  maxTokensPerRun: number;
  toolWhitelist: string[] | null;
}

/** Which numeric limits this run uses. The whitelist and every enforcement point stay shared. */
export type CageTier = 'work' | 'autonomous';

/** What tripped the cage; the numbers that tripped it ride along. */
export type CageViolation =
  | { violation: 'tool_whitelist'; toolName: string }
  | { violation: 'turn_budget'; turnIndex: number }
  | { violation: 'token_budget'; tokens: number }
  | { violation: 'daily_budget'; spent: number; limit: number };

export class RunCage implements RunBudget {
  private tokens = 0;
  private runId?: string;
  private limits: CageConfig;
  private tier: CageTier = 'autonomous';
  private lastViolation?: CageViolation;
  private dailyExempt = false;
  private dailyGrace = 0;
  private turnChecks = 0;
  private runTools?: readonly string[];
  private maxMemoryReads?: number;
  private memoryReads = 0;

  constructor(private readonly config: CageConfig, private readonly trace?: TraceLog, private readonly work: CageConfig = config, private workBudgetEnabled = true, private readonly dailyCap?: () => { spent: number; limit: number }) {
    this.limits = config;
  }

  setWorkBudgetEnabled(enabled: boolean): void { this.workBudgetEnabled = enabled; }

  /** `grant` widens this one run's limits; the base still comes from `budgets.json` (#228). */
  beginRun(runId: string, tier: CageTier = 'autonomous', grant?: { tokens: number; turns: number }, restriction?: { tools?: readonly string[]; maxMemoryReads?: number }): void {
    this.runId = runId;
    this.tier = tier;
    const base = tier === 'work' ? this.work : this.config;
    this.limits = grant
      ? { ...base, maxTurnsPerRun: base.maxTurnsPerRun + grant.turns, maxTokensPerRun: base.maxTokensPerRun + grant.tokens }
      : base;
    this.tokens = 0;
    this.lastViolation = undefined;
    const daily = this.dailyCap?.();
    this.dailyExempt = grant !== undefined;
    this.dailyGrace = tier === 'work' && grant === undefined && daily !== undefined && daily.spent >= daily.limit ? 1 : 0;
    this.turnChecks = 0;
    this.runTools = restriction?.tools; this.maxMemoryReads = restriction?.maxMemoryReads; this.memoryReads = 0;
    this.trace?.append('run_budget', {
      runId,
      tier,
      maxTurnsPerRun: this.limits.maxTurnsPerRun,
      maxTokensPerRun: this.limits.maxTokensPerRun,
      ...(grant ? { grantTokens: grant.tokens, grantTurns: grant.turns } : {}),
    });
  }

  /** The last overrun the cage recorded, so a pause names the cap it hit without parsing text. */
  get violation(): CageViolation | undefined {
    return this.lastViolation;
  }

  private dailyOverrun(): { exceeded: boolean; reason?: string } | undefined {
    if (this.dailyExempt || this.turnChecks <= this.dailyGrace) return undefined;
    const cap = this.dailyCap?.();
    return cap && cap.spent >= cap.limit ? this.overrun({ violation: 'daily_budget', spent: cap.spent, limit: cap.limit }, `daily_token_budget_exceeded: ${cap.spent} >= ${cap.limit} (daily cap)`) : undefined;
  }

  checkTurn(turnIndex: number): { exceeded: boolean; reason?: string } {
    this.turnChecks += 1;
    const daily = this.dailyOverrun();
    if (daily) return daily;
    if (turnIndex <= this.limits.maxTurnsPerRun || this.workCageDisabled()) return { exceeded: false };
    return this.overrun({ violation: 'turn_budget', turnIndex }, `turn_budget_exceeded: ${turnIndex} > ${this.limits.maxTurnsPerRun}`);
  }

  addTokens(tokens: number): { exceeded: boolean; reason?: string } {
    this.tokens += tokens;
    const daily = this.dailyOverrun();
    if (daily) return daily;
    if (this.tokens <= this.limits.maxTokensPerRun || this.workCageDisabled()) return { exceeded: false };
    return this.overrun({ violation: 'token_budget', tokens: this.tokens }, `token_budget_exceeded: ${this.tokens} > ${this.limits.maxTokensPerRun}`);
  }

  private workCageDisabled(): boolean { return this.tier === 'work' && !this.workBudgetEnabled; }

  toolAllowed(name: string): boolean {
    if (this.config.toolWhitelist === null) return true;
    return this.config.toolWhitelist.includes(name);
  }

  private runToolAllowed(name: string): boolean {
    if (this.runTools !== undefined && !this.runTools.includes(name)) return false;
    if (name === 'memory' && this.maxMemoryReads !== undefined) { if (this.memoryReads >= this.maxMemoryReads) return false; this.memoryReads += 1; }
    return this.toolAllowed(name);
  }

  allowTools(names: readonly string[]): void {
    if (this.config.toolWhitelist === null) return;
    for (const name of names) {
      if (!this.config.toolWhitelist.includes(name)) this.config.toolWhitelist.push(name);
    }
  }

  disallowTools(names: readonly string[]): void {
    if (this.config.toolWhitelist === null) return;
    for (let index = this.config.toolWhitelist.length - 1; index >= 0; index -= 1) {
      if (names.includes(this.config.toolWhitelist[index])) this.config.toolWhitelist.splice(index, 1);
    }
  }

  /** The registry-side half: every `beforeToolCall` is vetoed here, and the veto leaves a trace. */
  register(bus: EventBus): void {
    bus.on('beforeToolCall', (event: { toolName?: string; toolCallId?: string }) => {
      const name = event.toolName ?? '';
      if (this.runToolAllowed(name)) return undefined;
      const reason = this.runTools !== undefined && !this.runTools.includes(name) ? `tool_not_in_chat_lane: "${name}" is not available in the conversational lane [${this.runTools.join(', ')}]` : name === 'memory' && this.maxMemoryReads !== undefined ? `chat_memory_cap_exceeded: this message already used ${this.maxMemoryReads} memory call(s)` : `tool_not_in_whitelist: "${name}" is not in [${(this.config.toolWhitelist ?? []).join(', ')}]`;
      this.record({ violation: 'tool_whitelist', toolName: name }, reason);
      return { block: true, reason };
    });
  }

  private record(violation: CageViolation, reason: string): void {
    this.lastViolation = violation;
    this.trace?.append('cage_violation', { runId: this.runId, reason, ...violation });
  }

  /** An overrun is recorded once, here, and the loop gets its verdict from the same place. */
  private overrun(violation: CageViolation, reason: string): { exceeded: true; reason: string } {
    this.record(violation, reason);
    return { exceeded: true, reason };
  }
}

/**
 * How much more a paused work run needs (#228), measured from what it actually spent: `tokens /
 * turns` is the observed cost of one turn, and the grant is what the turns it still had left would
 * cost at that rate. A run cut at the turn cap gets one more allowance of the same size; a run that
 * reported no usage falls back to the base cap itself.
 */
export function estimateBudgetGrant(input: { tokens: number; turns: number; limits: { maxTurnsPerRun: number; maxTokensPerRun: number } }): {
  tokens: number;
  turns: number;
  tokensPerTurn: number;
  basis: string;
} {
  const tokensPerTurn = input.turns > 0 ? input.tokens / input.turns : 0;
  const remainingTurns = Math.max(0, input.limits.maxTurnsPerRun - input.turns);
  const turns = remainingTurns > 0 ? remainingTurns : input.limits.maxTurnsPerRun;
  const tokens = tokensPerTurn > 0 ? Math.ceil(tokensPerTurn * turns) : input.limits.maxTokensPerRun;
  const basis =
    tokensPerTurn > 0
      ? `${input.tokens} tokens over ${input.turns} turn(s) ≈ ${Math.round(tokensPerTurn)}/turn; ${turns} turn(s) → ${tokens} tokens`
      : `no provider usage reported; one allowance of the base cap (${tokens} tokens)`;
  return { tokens, turns, tokensPerTurn, basis };
}

export function cagePlugin(config: CageConfig, trace?: TraceLog, work?: CageConfig, workBudgetEnabled = true, dailyCap?: () => { spent: number; limit: number }): NativePlugin {
  return {
    name: 'cage',
    inject: ['eventBus'],
    provide: ['cage'],
    apply(ctx) {
      const cage = new RunCage(config, trace, work, workBudgetEnabled, dailyCap);
      cage.register(ctx.getService<EventBus>('eventBus'));
      ctx.provide('cage', cage);
    },
  };
}
