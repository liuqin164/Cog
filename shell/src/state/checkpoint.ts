import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { SessionDigestEntry } from 'cogmem';
import { isState, type State, type Trigger } from './table.ts';
export interface TransitionRecord {
  seq: number;
  from: State;
  to: State;
  trigger: Trigger;
  reason?: string;
  runId?: string;
  at: number;
}
export interface WakeIntent {
  id: string;
  at: number;
  reason: string;
  createdAt: number;
  consumedAt?: number;
}
export interface InFlightToolCall {
  toolCallId: string;
  toolName: string;
}
export interface InboundMessage {
  id: string;
  text: string;
  textId?: string;
  channel: string;
  at: number;
  status: 'queued' | 'failed';
  error?: string;
}
export interface Suspension {
  id: string;
  kind: 'budget' | 'question';
  assignmentId: string;
  userText?: string;
  userTextId?: string;
  createdAt: number;
  runId?: string;
  budget?: {
    violation?: 'turn_budget' | 'token_budget' | 'daily_budget';
    tokens: number;
    turns: number;
    tokensPerTurn: number;
    additionalTokens: number;
    additionalTurns: number;
    basis: string;
  };
  question?: { text: string; textId?: string; contextRef?: string };
  answeredAt?: number;
}
export interface ShellRuntimeState {
  lastDreamDate?: string;
  dreamRetry?: { night: string; attempts: number; nextAt: number; gaveUp?: boolean };
  memoryModel?: { state: 'reachable' | 'unreachable' | 'degraded'; reason?: string; since: number; pendingBackfill?: boolean };
  lastSnapshotAt?: number;
  lastSnapshotFailureAt?: number;
  snapshotRetry?: { attempts: number; nextAt: number };
  lastInteractionAt?: number;
  declaredTools?: string[];
  inFlightToolCalls?: InFlightToolCall[];
  pendingSteering?: Array<{ text: string; textId?: string }>;
  pendingFollowUps?: Array<{ text: string; textId?: string }>;
  inboundQueue?: InboundMessage[];
  lastAttachAt?: number;
  lastDetachAt?: number;
  awayQueue?: Array<{
    id: string;
    text: string;
    textId?: string;
    reason: string;
    at: number;
    source?: string;
    observedAt?: number;
    sourceRefs?: Array<{ eventId?: string; sourceId?: string; contentHash?: string }>;
    deferred?: 'quiet' | 'absence';
  }>;
  costDayDate?: string;
  costDayTokens?: number;
  dreamNightDate?: string;
  dreamNightStartTokens?: number;
  openAssignment?: {
    id: string;
    origin: 'user_message';
    text: string;
    textId?: string;
    latestUserText?: string;
    latestUserTextId?: string;
    startedAt: number;
    lastRunId?: string;
    stoppedAt?: number;
    stoppedStep?: string;
    nextStep?: string;
    findings?: string;
    findingsId?: string;
    grant?: { tokens: number; turns: number };
    attempts?: number;
    nextResumeAt?: number;
  };
  lastEndedTask?: {
    assignmentId: string;
    startedAt: number;
    endedAt: number;
    runId?: string;
    turnId?: string;
    procedure?: {
      domain: string;
      key: string;
      checklist: boolean;
    };
  };
  taskStubs?: Array<SessionDigestEntry & { textId?: string }>;
  retainedConstraints?: Array<{ id: string; text: string; textId?: string }>;
  suspension?: Suspension;
  emergence?: {
    day: string;
    count: number;
    consumed: string[];
  };
  selfCare?: {
    day?: string;
    conditions?: Record<string, { at: number; severity: number }>;
    pendingEpisodes?: number;
    backlogSamples?: Array<{ day: string; count: number }>;
  };
  resumeAfterRestart?: { assignmentId: string; at: number; reason: 'plugins' };
  capturePaused?: boolean;
  pendingForget?: { start: number; end: number; hashes: string[] };
}
export interface CheckpointState {
  version: 1;
  state: State;
  seq: number;
  activeRunId?: string;
  lastTransition?: TransitionRecord;
  wakeIntents: WakeIntent[];
  runtime: ShellRuntimeState;
  history: TransitionRecord[];
  updatedAt: number;
}
export class CheckpointWriteError extends Error {
  readonly code = 'checkpoint_write_failed';
  constructor(readonly path: string, readonly cause: unknown) {
    super(`checkpoint_write_failed: ${path}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}
export class CheckpointCorruptError extends Error {
  readonly code = 'checkpoint_corrupt';
}
export interface CheckpointFallback {
  reason: string;
  from: string;
  damaged: string;
}
const MAX_HISTORY = 200;
export const MAX_CONSUMED_WAKE_INTENTS = 32;
const RUNTIME_KEYS: Record<keyof ShellRuntimeState, true> = {
  lastDreamDate: true,
  dreamRetry: true,
  memoryModel: true,
  lastSnapshotAt: true,
  lastSnapshotFailureAt: true,
  snapshotRetry: true,
  lastInteractionAt: true,
  declaredTools: true,
  inFlightToolCalls: true,
  pendingSteering: true,
  pendingFollowUps: true,
  inboundQueue: true,
  lastAttachAt: true,
  lastDetachAt: true,
  awayQueue: true,
  costDayDate: true,
  costDayTokens: true,
  dreamNightDate: true,
  dreamNightStartTokens: true,
  openAssignment: true,
  lastEndedTask: true,
  taskStubs: true,
  retainedConstraints: true,
  suspension: true,
  emergence: true,
  selfCare: true,
  resumeAfterRestart: true,
  capturePaused: true,
  pendingForget: true,
};
export interface RuntimeTextLedger {
  record(kind: string, text: string, sourceRefs?: Array<{ eventId?: string; sourceId?: string; contentHash?: string }>): string;
  read(eventId: string): string | undefined;
  has(eventId: string, text: string): boolean;
}
export function emptyCheckpoint(now = Date.now()): CheckpointState {
  return { version: 1, state: 'DORMANT', seq: 0, wakeIntents: [], runtime: {}, history: [], updatedAt: now };
}
export function trimWakeIntents(intents: WakeIntent[]): WakeIntent[] {
  let consumed = 0;
  const kept: WakeIntent[] = [];
  for (let index = intents.length - 1; index >= 0; index -= 1) {
    const intent = intents[index]!;
    if (intent.consumedAt !== undefined) {
      if (consumed >= MAX_CONSUMED_WAKE_INTENTS) continue;
      consumed += 1;
    }
    kept.push(intent);
  }
  return kept.length === intents.length ? intents : kept.reverse();
}
export function forgetRuntimeText(runtime: ShellRuntimeState, ledger: RuntimeTextLedger): { runtime: ShellRuntimeState; cleared: number } {
  const gone = (eventId?: string): boolean => eventId !== undefined && ledger.read(eventId) === undefined;
  let cleared = 0;
  const next: ShellRuntimeState = { ...runtime };
  const assignment = runtime.openAssignment;
  if (assignment && gone(assignment.textId)) {
    next.openAssignment = undefined;
    cleared += 1;
  } else if (assignment) {
    let copy = assignment;
    if (gone(assignment.latestUserTextId)) {
      copy = { ...copy, latestUserText: undefined, latestUserTextId: undefined };
      cleared += 1;
    }
    if (gone(assignment.findingsId)) {
      copy = { ...copy, findings: undefined, findingsId: undefined };
      cleared += 1;
    }
    next.openAssignment = copy === assignment ? assignment : copy;
  }
  for (const key of ['awayQueue', 'taskStubs', 'retainedConstraints'] as const) {
    const entries = runtime[key];
    if (!entries) continue;
    const kept = entries.filter((entry) => !gone(entry.textId));
    cleared += entries.length - kept.length;
    next[key] = kept as never;
  }
  if (runtime.inboundQueue) {
    const kept = runtime.inboundQueue.filter((entry) => !gone(entry.textId));
    cleared += runtime.inboundQueue.length - kept.length;
    next.inboundQueue = kept.length > 0 ? kept : undefined;
  }
  for (const key of ['pendingSteering', 'pendingFollowUps'] as const) {
    const entries = runtime[key];
    if (!entries) continue;
    const kept = entries.filter((entry) => entry.textId !== undefined && !gone(entry.textId));
    cleared += entries.length - kept.length;
    next[key] = kept;
  }
  if (runtime.suspension) {
    let copy = runtime.suspension;
    if (gone(copy.userTextId)) {
      copy = { ...copy, userText: undefined, userTextId: undefined };
      cleared += 1;
    }
    if (copy.question && gone(copy.question.textId)) {
      copy = { ...copy, question: undefined };
      cleared += 1;
    }
    next.suspension = copy;
  }
  return { runtime: next, cleared };
}
export class CheckpointStore {
  readonly path: string;
  readonly previousPath: string;
  private refused = false;
  constructor(readonly dir: string, private readonly ledger?: RuntimeTextLedger) {
    this.path = join(dir, 'checkpoint.json');
    this.previousPath = `${this.path}.prev`;
  }
  refuseWrites(): void { this.refused = true; }
  load(): CheckpointState | undefined {
    if (!existsSync(this.path)) return undefined;
    return this.parse(readFileSync(this.path, 'utf8'));
  }
  loadRecovered(): { state: CheckpointState; fallback?: CheckpointFallback } | undefined {
    if (!existsSync(this.path)) return undefined;
    let reason: string;
    try {
      return { state: this.parse(readFileSync(this.path, 'utf8')) };
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    if (existsSync(this.previousPath)) {
      try {
        const state = this.parse(readFileSync(this.previousPath, 'utf8'));
        try {
          renameSync(this.path, `${this.path}.corrupt`);
        } catch {
        }
        return { state, fallback: { reason, from: this.previousPath, damaged: this.path } };
      } catch {
      }
    }
    throw new CheckpointCorruptError(`checkpoint_corrupt: ${this.path}: ${reason}`);
  }
  private parse(raw: string): CheckpointState {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new CheckpointCorruptError(`checkpoint_corrupt: ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!parsed || typeof parsed !== 'object') throw new CheckpointCorruptError(`checkpoint_corrupt: ${this.path}: not an object`);
    const value = parsed as CheckpointState;
    if (value.version !== 1 || !isState(String(value.state)) || typeof value.seq !== 'number') {
      throw new CheckpointCorruptError(`checkpoint_corrupt: ${this.path}: unexpected shape`);
    }
    const state = this.hydrate(value);
    state.wakeIntents = trimWakeIntents(state.wakeIntents ?? []);
    return state;
  }
  save(state: CheckpointState): void {
    if (this.refused) throw new CheckpointWriteError(this.path, new Error('checkpoint_store_refused'));
    const temp = `${this.path}.tmp`;
    try {
      mkdirSync(this.dir, { recursive: true });
      const persisted = this.persist(state);
      const bounded = { ...persisted, wakeIntents: trimWakeIntents(persisted.wakeIntents) };
      writeFileSync(temp, `${JSON.stringify(bounded, null, 2)}\n`, 'utf8');
      const fd = openSync(temp, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      this.keepPrevious();
      renameSync(temp, this.path);
      const dirFd = openSync(dirname(this.path), 'r');
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch (error) {
      try {
        rmSync(temp, { force: true });
      } catch {
      }
      throw new CheckpointWriteError(this.path, error);
    }
  }
  private keepPrevious(): void {
    if (!existsSync(this.path)) return;
    try {
      rmSync(this.previousPath, { force: true });
      linkSync(this.path, this.previousPath);
    } catch {
    }
  }
  trimHistory(history: TransitionRecord[]): TransitionRecord[] {
    return history.length > MAX_HISTORY ? history.slice(history.length - MAX_HISTORY) : history;
  }
  private textId(
    current: string | undefined,
    kind: string,
    text: string | undefined,
    sourceRefs?: Array<{ eventId?: string; sourceId?: string; contentHash?: string }>,
  ): string | undefined {
    if (!text || !this.ledger) return current;
    return current && this.ledger.has(current, text) ? current : this.ledger.record(kind, text, sourceRefs);
  }
  private persist(state: CheckpointState): CheckpointState {
    if (!this.ledger) return state;
    const runtime = state.runtime;
    const copy = Object.fromEntries(
      (Object.keys(RUNTIME_KEYS) as Array<keyof ShellRuntimeState>).map((key) => [key, runtime[key]]),
    ) as ShellRuntimeState;
    const assignment = runtime.openAssignment;
    if (assignment) {
      assignment.textId = this.textId(assignment.textId, 'assignment.text', assignment.text);
      assignment.latestUserTextId = this.textId(assignment.latestUserTextId, 'assignment.latest', assignment.latestUserText);
      assignment.findingsId = this.textId(assignment.findingsId, 'assignment.findings', assignment.findings);
      const { text: _text, latestUserText: _latest, findings: _findings, ...rest } = assignment;
      copy.openAssignment = rest as ShellRuntimeState['openAssignment'];
    }
    if (runtime.awayQueue) {
      copy.awayQueue = runtime.awayQueue.map((entry) => {
        entry.textId = this.textId(entry.textId, 'away.text', entry.text, entry.sourceRefs);
        const { text: _text, ...rest } = entry;
        return rest as NonNullable<ShellRuntimeState['awayQueue']>[number];
      });
    }
    if (runtime.inboundQueue) {
      copy.inboundQueue = runtime.inboundQueue.map((entry) => {
        entry.textId = this.textId(entry.textId, 'inbound.text', entry.text);
        const { text: _text, ...rest } = entry;
        return rest as InboundMessage;
      });
    }
    if (runtime.taskStubs) {
      copy.taskStubs = runtime.taskStubs.map((stub) => {
        stub.textId = this.textId(stub.textId, 'task.stub', stub.text, stub.sourceRefs.map((eventId) => ({ eventId })));
        const { text: _text, ...rest } = stub;
        return rest as SessionDigestEntry & { textId?: string };
      });
    }
    if (runtime.retainedConstraints) {
      copy.retainedConstraints = runtime.retainedConstraints.map((constraint) => {
        constraint.textId = this.textId(constraint.textId, 'constraint.text', constraint.text);
        const { text: _text, ...rest } = constraint;
        return rest as { id: string; text: string; textId?: string };
      });
    }
    for (const [key, kind] of [['pendingSteering', 'steering.text'], ['pendingFollowUps', 'followup.text']] as const) {
      const entries = runtime[key];
      if (!entries) continue;
      copy[key] = entries.map((entry) => {
        entry.textId = this.textId(entry.textId, kind, entry.text);
        const { text: _text, ...rest } = entry;
        return rest as { text: string; textId?: string };
      });
    }
    const suspension = runtime.suspension;
    if (suspension) {
      suspension.userTextId = this.textId(suspension.userTextId, 'suspension.user', suspension.userText);
      if (suspension.question) {
        suspension.question.textId = this.textId(suspension.question.textId, 'suspension.question', suspension.question.text);
      }
      const { userText: _userText, question, ...rest } = suspension;
      copy.suspension = {
        ...rest,
        ...(question
          ? (() => {
            const { text: _questionText, ...questionRest } = question;
            return { question: questionRest };
          })()
          : {}),
      } as Suspension;
    }
    return { ...state, runtime: copy };
  }
  private hydrate(state: CheckpointState): CheckpointState {
    if (!this.ledger) return state;
    const ledger = this.ledger;
    const runtime = state.runtime;
    const assignment = runtime.openAssignment;
    if (assignment) {
      const text = assignment.textId ? ledger.read(assignment.textId) : assignment.text;
      if (text === undefined) {
        runtime.openAssignment = undefined;
      } else {
        assignment.text = text;
        if (assignment.latestUserTextId) assignment.latestUserText = ledger.read(assignment.latestUserTextId);
        if (assignment.findingsId) assignment.findings = ledger.read(assignment.findingsId);
      }
    }
    if (runtime.awayQueue) {
      runtime.awayQueue = runtime.awayQueue.flatMap((entry) => {
        const text = entry.textId ? ledger.read(entry.textId) : entry.text;
        return text === undefined ? [] : [{ ...entry, text }];
      });
    }
    if (runtime.inboundQueue) {
      runtime.inboundQueue = runtime.inboundQueue.flatMap((entry) => {
        const text = entry.textId ? ledger.read(entry.textId) : entry.text;
        return text === undefined ? [] : [{ ...entry, text }];
      });
    }
    if (runtime.taskStubs) {
      runtime.taskStubs = runtime.taskStubs.flatMap((stub) => {
        const text = stub.textId ? ledger.read(stub.textId) : stub.text;
        return text === undefined ? [] : [{ ...stub, text }];
      });
    }
    if (runtime.retainedConstraints) {
      runtime.retainedConstraints = runtime.retainedConstraints.flatMap((constraint) => {
        const text = constraint.textId ? ledger.read(constraint.textId) : constraint.text;
        return text === undefined ? [] : [{ ...constraint, text }];
      });
    }
    for (const key of ['pendingSteering', 'pendingFollowUps'] as const) {
      const entries = runtime[key];
      if (!entries) continue;
      runtime[key] = (entries as unknown as Array<string | { text?: string; textId?: string }>).flatMap((entry) => {
        if (typeof entry === 'string') return [{ text: entry }];
        const text = entry.textId ? ledger.read(entry.textId) : entry.text;
        return text === undefined ? [] : [{ ...entry, text }];
      });
    }
    const suspension = runtime.suspension;
    if (suspension?.userTextId) suspension.userText = ledger.read(suspension.userTextId);
    if (suspension?.question?.textId) {
      const text = ledger.read(suspension.question.textId);
      if (text === undefined) suspension.question = undefined;
      else suspension.question.text = text;
    }
    return state;
  }
}
