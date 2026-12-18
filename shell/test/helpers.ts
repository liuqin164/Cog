process.env.COG_LIFE_LOOP = 'off';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { CompanionShell, type CompanionShellOptions } from '../src/app.ts';
import type { ShellConfig } from '../src/config.ts';
import { CheckpointStore, emptyCheckpoint, type CheckpointState } from '../src/state/checkpoint.ts';
import { StateMachine } from '../src/state/machine.ts';
import { TraceLog } from '../src/trace.ts';
import type { ModelCompletionInput, ModelProvider, ModelTurn } from '../src/state/agent-loop.ts';
import { runRoot } from './temp-root.ts';

/**
 * A temp directory under this run's root (`temp-root.ts`); the next run sweeps roots whose process
 * is gone, and leaves a concurrent run's root alone.
 *
 * AGENTS.md's rule is that new tests use a managed temp dir rather than a bare `mkdtempSync`; the
 * shell is a separate package and cannot import the root helper, so this is that helper's shell-side
 * twin. There used to be a `process.on('exit')` hook here to remove them at the end of the run, but
 * bun's test runner does not fire it — measured: the directory is still on disk after the run — so
 * the preload's sweep is the mechanism. One run root per process keeps a concurrent run's
 * directories out of that sweep.
 */
export function makeTempDir(prefix = 'companion-shell-test-'): string {
  const root = runRoot();
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, basename(prefix)));
}

/** Poll a condition a deferred run settles asynchronously (a command returns before its run ends). */
export async function waitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('waitUntil: condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export function seedOpenAssignment(shell: CompanionShell, text: string): void {
  shell.machine.updateRuntime({
    openAssignment: {
      id: `assignment-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      origin: 'user_message',
      text,
      latestUserText: text,
      startedAt: Date.now(),
    },
  });
}

export interface FixtureHarness {
  child: ChildProcess;
  /** Every JSON line the fixture printed, in order. */
  events: any[];
  /** Anything the fixture wrote to stderr, for a failure message. */
  stderr: string;
  /** Resolve on the first `event` (or the one already seen). */
  waitFor(event: string, timeoutMs?: number): Promise<any>;
  /** Resolve once `count` lines carrying `event` have been seen. */
  waitForCount(event: string, count: number, timeoutMs?: number): Promise<void>;
  exited(): Promise<number | null>;
}

/**
 * Spawn a fixture that speaks one JSON line per step on stdout and drives a real process boundary —
 * the only way to test a SIGKILL. The harness is the shared half of recovery.test.ts's local one.
 */
export function spawnFixture(fixture: string, args: string[], timeoutMs = 20_000): FixtureHarness {
  const child = spawn('bun', [join(import.meta.dir, 'fixtures', fixture), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const events: any[] = [];
  let stderr = '';
  const waiters: Array<{ event: string; count: number; resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }> = [];
  const check = (): void => {
    for (const waiter of [...waiters]) {
      const matches = events.filter((event) => event.event === waiter.event);
      if (matches.length >= waiter.count) {
        clearTimeout(waiter.timer);
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(matches[waiter.count - 1]);
      }
    }
  };
  createInterface({ input: child.stdout! }).on('line', (line: string) => {
    try {
      events.push(JSON.parse(line));
      check();
    } catch {
      // A non-JSON banner is kept only through stderr; it is never an event.
    }
  });
  child.stderr!.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  return {
    child,
    events,
    get stderr() {
      return stderr;
    },
    waitFor(event: string, limit = timeoutMs) {
      const seen = events.find((entry) => entry.event === event);
      if (seen) return Promise.resolve(seen);
      return this.waitForCount(event, events.filter((entry) => entry.event === event).length + 1, limit).then(
        () => events.find((entry) => entry.event === event),
      );
    },
    waitForCount(event: string, count: number, limit = timeoutMs) {
      if (events.filter((entry) => entry.event === event).length >= count) return Promise.resolve();
      return new Promise<void>((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex((waiter) => waiter.timer === timer);
          if (index >= 0) waiters.splice(index, 1);
          rejectPromise(new Error(`timeout waiting for ${count}x ${event}; saw ${events.map((entry) => entry.event).join(', ')}; stderr: ${stderr}`));
        }, limit);
        waiters.push({ event, count, resolve: () => resolvePromise(), reject: rejectPromise, timer });
      });
    },
    exited() {
      return new Promise((resolvePromise) => child.once('exit', (code) => resolvePromise(code)));
    },
  };
}

/** A deterministic provider: the script is the model. Calls are recorded for assertions. */
export class ScriptedProvider implements ModelProvider {
  readonly name = 'scripted';
  readonly model = 'scripted/test';
  readonly calls: ModelCompletionInput[] = [];
  private index = 0;

  constructor(private readonly script: Array<ModelTurn | ((input: ModelCompletionInput, call: number) => ModelTurn)>) {}

  async complete(input: ModelCompletionInput): Promise<ModelTurn> {
    this.calls.push(input);
    const step = this.script[Math.min(this.index, this.script.length - 1)] ?? { text: 'done', toolCalls: [] };
    const call = this.index;
    this.index += 1;
    return typeof step === 'function' ? step(input, call) : step;
  }
}

export function seedMachine(dir: string, state: CheckpointState['state'], patch: Partial<CheckpointState> = {}, now = Date.now()): StateMachine {
  const store = new CheckpointStore(dir);
  store.save({ ...emptyCheckpoint(now), state, ...patch });
  const machine = new StateMachine({ checkpoint: store, trace: new TraceLog(dir), clock: () => now });
  machine.restore();
  return machine;
}

export function buildMachine(dir: string, now = Date.now()): StateMachine {
  const machine = new StateMachine({ checkpoint: new CheckpointStore(dir), trace: new TraceLog(dir), clock: () => now });
  machine.restore();
  return machine;
}

export interface RecordedEvent {
  name: string;
  payload: any;
}

export function recordEvents(bus: { on(event: string, handler: (payload: any) => unknown): () => void }, names: string[]): RecordedEvent[] {
  const seen: RecordedEvent[] = [];
  for (const name of names) bus.on(name, (payload: any) => {
    seen.push({ name, payload });
  });
  return seen;
}

export interface TestShellOptions {
  terminalInput?: NodeJS.ReadableStream;
  terminalOutput?: NodeJS.WritableStream;
  now?: () => number;
  tick?: boolean;
  embeddingProvider?: CompanionShellOptions['embeddingProvider'];
  /** The upgrade handoff is a process spawn in production; tests inject the answer. */
  upgradeSpawner?: CompanionShellOptions['upgradeSpawner'];
  stageUpgrade?: CompanionShellOptions['stageUpgrade'];
}

/**
 * The one test shell: temp dirs inside the managed prefix, no terminal, no HTTP face and no
 * registry plugins unless the test asks for them. Six copies of this config literal had already started to
 * drift.
 *
 * `provider` may be omitted: then the shell builds its own model router (mg from config plus the
 * `routes.json` in its data dir), which is what the route-switching tests exercise.
 */
export function makeShell(dir: string, provider: ModelProvider | undefined, config: Partial<ShellConfig> = {}, options: TestShellOptions = {}): CompanionShell {
  const workspace = join(dir, 'ws');
  mkdirSync(workspace, { recursive: true });
  return new CompanionShell({
    config: {
      workspaceRoot: workspace,
      dataDir: join(dir, 'data'),
      dbPath: join(dir, 'data', 'memory.sqlite'),
      timeZone: 'UTC',
      projectId: 'companion-test',
      agentId: 'cogmem-companion-test',
      sessionId: 'session-test',
      terminalEnabled: false,
      http: { enabled: false, port: 0, hostname: '127.0.0.1' },
      plugins: [],
      ...config,
    },
    modelProvider: provider,
    tick: options.tick ?? false,
    embeddingProvider: options.embeddingProvider,
    now: options.now,
    terminalInput: options.terminalInput,
    terminalOutput: options.terminalOutput,
    upgradeSpawner: options.upgradeSpawner,
    stageUpgrade: options.stageUpgrade,
  });
}

/** An OpenAI-compatible memory model that answers frame prompts with a test frame and candidate prompts with one user preference. */
export function startModelServer(usage = { prompt_tokens: 100, completion_tokens: 50 }): { url: string; calls: () => number; stop: () => void } {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname.endsWith('/models')) return Response.json({ data: [] });
      calls += 1;
      const body = await request.json() as { messages: Array<{ role: string; content: string }> };
      const userPrompt = JSON.parse(body.messages.find((message) => message.role === 'user')!.content) as {
        schemaVersion?: string;
        projectId?: string;
        episodeId?: string;
        episodeType?: string;
        events?: Array<{ eventId: string; role?: string }>;
        rawLedgerEvents?: Array<{ eventId: string; role?: string }>;
      };
      if (userPrompt.schemaVersion === 'memory_frame.v1') {
        const ids = (userPrompt.events ?? []).map((event) => event.eventId);
        return Response.json({ choices: [{ message: { content: JSON.stringify({
          schemaVersion: 'memory_frame.v1',
          frameId: 'frame-test',
          projectId: userPrompt.projectId,
          episodeId: userPrompt.episodeId,
          title: 'test',
          summary: 'test',
          episodeKind: 'discussion',
          nodes: [
            { frameNodeId: 'episode', dimension: 'episode', label: 'episode', confidence: 0.9, evidenceEventIds: ids },
            { frameNodeId: 'project', dimension: 'project', label: userPrompt.projectId, confidence: 0.9, evidenceEventIds: ids },
          ],
          relations: [],
          temporalReferences: [],
          stateTransitions: [],
          confidence: 0.9,
          evidenceEventIds: ids,
          processor: { promptVersion: 'test', generatedAt: Date.now() },
        }) } }], usage });
      }
      const events = userPrompt.rawLedgerEvents ?? userPrompt.events ?? [];
      const userIds = events.filter((event) => event.role === 'user').map((event) => event.eventId);
      const content = JSON.stringify({
        userPreferenceCandidates: [{
          statement: '用户要求不要碰事实同伴库。',
          confidence: 0.9,
          evidenceEventIds: userIds,
        }],
      });
      return Response.json({ choices: [{ message: { content } }], usage });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, calls: () => calls, stop: () => server.stop(true) };
}
