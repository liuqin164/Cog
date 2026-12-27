import { createHash, randomBytes } from 'node:crypto';
import { basename, join, resolve, sep } from 'node:path';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { acpExecutionFingerprint, type AcpApprovalAction, type AcpExecutionRequest } from './acp-approval.ts';

export type AcpTaskStatus = 'running' | 'succeeded' | 'failed' | 'needs_review' | 'reviewed';
const TASK_STATUSES: readonly AcpTaskStatus[] = ['running', 'succeeded', 'failed', 'needs_review', 'reviewed'];

export interface AcpTaskResult {
  output: string;
  isError: boolean;
}

export interface AcpHostGitEvidence {
  ok: boolean;
  changed: boolean;
  head: string;
  baselineHead: string | null;
  status: string;
  diffStat: string;
}

export interface AcpHostVerifyEvidence {
  command: string;
  exit: number | null;
  ok: boolean;
  output: string;
}

export interface AcpHostEvidence {
  git?: AcpHostGitEvidence;
  verify?: AcpHostVerifyEvidence;
}

export interface AcpWorkspaceSnapshot {
  head: string;
  status: string;
  ignored: boolean;
}

export interface AcpTaskRecord {
  id: string;
  idempotencyKeyHash: string | null;
  idempotencyKey: string | null;
  requestHash: string;
  scope: AcpExecutionRequest;
  taskPreview: string;
  workspace: string;
  actions: AcpApprovalAction[];
  status: AcpTaskStatus;
  hostId: string;
  runtimeDir: string;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  result?: AcpTaskResult;
  hostEvidence?: AcpHostEvidence;
  reason?: string;
  partialWrite?: boolean;
  reviewedAt?: number;
  reviewedBy?: string;
  workspaceStart?: AcpWorkspaceSnapshot | null;
}

export interface AcpTaskTombstone {
  id: string;
  idempotencyKeyHash: string;
  requestHash: string;
  status: AcpTaskStatus;
  finishedAt?: number;
}

interface AcpTaskLedgerFile {
  tasks: AcpTaskRecord[];
  tombstones: AcpTaskTombstone[];
}

export const ACP_TASK_HOST_ID = randomBytes(8).toString('hex');
const MAX_TASKS = 200;
const taskCancels = new Map<string, () => void>();
function taskCancelKey(dataDir: string, taskId: string): string {
  return `${dataDir}\0${taskId}`;
}
export function registerAcpTaskCancel(dataDir: string, taskId: string, cancel: () => void): () => void {
  const key = taskCancelKey(dataDir, taskId);
  taskCancels.set(key, cancel);
  return () => {
    if (taskCancels.get(key) === cancel) taskCancels.delete(key);
  };
}
export function requestAcpTaskCancel(dataDir: string, taskId: string): boolean {
  const cancel = taskCancels.get(taskCancelKey(dataDir, taskId));
  if (!cancel) return false;
  cancel();
  return true;
}

export function acpIdempotencyHash(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function acpRuntimeDir(workspace: string, taskId: string): string {
  return join(workspace, `.cog-acp-runtime-${taskId}`);
}

export function removeAcpRuntimeDir(workspace: string, runtimeDir: string): boolean {
  try {
    const root = resolve(workspace);
    const target = resolve(runtimeDir);
    if (target === root || !target.startsWith(root + sep)) return false;
    if (!basename(target).startsWith('.cog-acp-runtime-')) return false;
    rmSync(target, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

export function formatAcpTaskRecord(task: AcpTaskRecord): string {
  return `${task.id} · ${task.status}${task.partialWrite ? ' · partialWrite=true' : ''}${task.reason ? ` · ${task.reason}` : ''} · 动作 ${task.actions.join(',') || '无'} · 工作区 ${task.workspace} · 任务 ${task.taskPreview}${task.idempotencyKey ? ` · key ${task.idempotencyKey}` : ''}${task.status === 'needs_review' ? ` · 人工核对：/approvals acp reviewed ${task.id}` : ''}`;
}

export function acpWorkspaceSnapshot(workspace: string): AcpWorkspaceSnapshot | null {
  try {
    const head = Bun.spawnSync(['git', '-C', workspace, 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    const status = Bun.spawnSync(['git', '-C', workspace, 'status', '--porcelain', '--untracked-files=all'], { stdout: 'pipe', stderr: 'pipe' });
    const ignored = Bun.spawnSync(['git', '-C', workspace, 'status', '--porcelain', '--ignored', '--untracked-files=all'], { stdout: 'pipe', stderr: 'pipe' });
    if (head.exitCode !== 0 || status.exitCode !== 0 || ignored.exitCode !== 0) return null;
    return {
      head: head.stdout.toString().trim(),
      status: status.stdout.toString(),
      ignored: ignored.stdout.toString().split('\n').some((line) => line.startsWith('!! ')),
    };
  } catch {
    return null;
  }
}

export function acpWorkspaceCleanUnchanged(before: AcpWorkspaceSnapshot | null | undefined, after: AcpWorkspaceSnapshot | null): boolean {
  return before !== undefined && before !== null && after !== null && !before.ignored && !after.ignored && before.head === after.head && before.status === '' && after.status === '';
}

function isWorkspaceSnapshot(value: unknown): value is AcpWorkspaceSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  return typeof snapshot.head === 'string' && typeof snapshot.status === 'string' && typeof snapshot.ignored === 'boolean';
}

function isHostEvidence(value: unknown): value is AcpHostEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const evidence = value as Record<string, unknown>;
  if (evidence.git !== undefined) {
    const git = evidence.git;
    if (!git || typeof git !== 'object' || Array.isArray(git)) return false;
    const entry = git as Record<string, unknown>;
    if (typeof entry.ok !== 'boolean' || typeof entry.changed !== 'boolean' || typeof entry.head !== 'string' || typeof entry.status !== 'string' || typeof entry.diffStat !== 'string') return false;
    if (entry.baselineHead !== null && typeof entry.baselineHead !== 'string') return false;
  }
  if (evidence.verify !== undefined) {
    const verify = evidence.verify;
    if (!verify || typeof verify !== 'object' || Array.isArray(verify)) return false;
    const entry = verify as Record<string, unknown>;
    if (typeof entry.command !== 'string' || typeof entry.ok !== 'boolean' || typeof entry.output !== 'string') return false;
    if (entry.exit !== null && typeof entry.exit !== 'number') return false;
  }
  return true;
}

function isTaskRecord(value: unknown): value is AcpTaskRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const task = value as Record<string, unknown>;
  if (typeof task.id !== 'string' || task.id === '') return false;
  if (typeof task.status !== 'string' || !TASK_STATUSES.includes(task.status as AcpTaskStatus)) return false;
  if (task.idempotencyKeyHash !== null && typeof task.idempotencyKeyHash !== 'string') return false;
  if (typeof task.requestHash !== 'string' || typeof task.workspace !== 'string' || typeof task.startedAt !== 'number') return false;
  if (!Array.isArray(task.actions)) return false;
  if (!task.scope || typeof task.scope !== 'object' || Array.isArray(task.scope)) return false;
  if (task.workspaceStart !== undefined && task.workspaceStart !== null && !isWorkspaceSnapshot(task.workspaceStart)) return false;
  if (task.hostEvidence !== undefined && !isHostEvidence(task.hostEvidence)) return false;
  return true;
}

function isTombstone(value: unknown): value is AcpTaskTombstone {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const tombstone = value as Record<string, unknown>;
  return typeof tombstone.id === 'string' && typeof tombstone.idempotencyKeyHash === 'string' && typeof tombstone.requestHash === 'string' && typeof tombstone.status === 'string' && TASK_STATUSES.includes(tombstone.status as AcpTaskStatus);
}

export class AcpTaskLedger {
  private readonly path: string;

  constructor(private readonly dataDir: string, private readonly now: () => number = Date.now) {
    this.path = join(this.dataDir, 'acp-tasks.json');
  }

  private read(): AcpTaskLedgerFile {
    let raw: string;
    try {
      raw = readFileSync(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return { tasks: [], tombstones: [] };
      throw new Error(`acp_task_ledger_unreadable: ${error instanceof Error ? error.message : String(error)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('acp_task_ledger_corrupt: invalid_json');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('acp_task_ledger_corrupt: invalid_structure');
    const data = parsed as { tasks?: unknown; tombstones?: unknown };
    if (!Array.isArray(data.tasks)) throw new Error('acp_task_ledger_corrupt: invalid_tasks');
    if (!data.tasks.every(isTaskRecord)) throw new Error('acp_task_ledger_corrupt: invalid_task_record');
    const tombstones: unknown = data.tombstones ?? [];
    if (!Array.isArray(tombstones)) throw new Error('acp_task_ledger_corrupt: invalid_tombstones');
    if (!tombstones.every(isTombstone)) throw new Error('acp_task_ledger_corrupt: invalid_tombstone');
    return { tasks: data.tasks as AcpTaskRecord[], tombstones: tombstones as AcpTaskTombstone[] };
  }

  private prune(tasks: AcpTaskRecord[], tombstones: AcpTaskTombstone[]): AcpTaskLedgerFile {
    const protectedCount = tasks.filter((task) => task.status === 'running' || task.status === 'needs_review').length;
    const terminalSlots = Math.max(0, MAX_TASKS - protectedCount);
    let terminalKept = 0;
    const keptReversed: AcpTaskRecord[] = [];
    const nextTombstones = [...tombstones];
    const tombstoned = new Set(tombstones.map((entry) => entry.idempotencyKeyHash));
    for (let index = tasks.length - 1; index >= 0; index -= 1) {
      const task = tasks[index]!;
      if (task.status === 'running' || task.status === 'needs_review') {
        keptReversed.push(task);
        continue;
      }
      if (terminalKept < terminalSlots) {
        terminalKept += 1;
        keptReversed.push(task);
        continue;
      }
      if (task.idempotencyKeyHash && !tombstoned.has(task.idempotencyKeyHash)) {
        tombstoned.add(task.idempotencyKeyHash);
        nextTombstones.push({
          id: task.id,
          idempotencyKeyHash: task.idempotencyKeyHash,
          requestHash: task.requestHash,
          status: task.status,
          ...(task.finishedAt !== undefined ? { finishedAt: task.finishedAt } : {}),
        });
      }
    }
    return { tasks: keptReversed.reverse(), tombstones: nextTombstones };
  }

  private write(data: AcpTaskLedgerFile): void {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const pruned = this.prune(data.tasks, data.tombstones);
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ tasks: pruned.tasks, tombstones: pruned.tombstones }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.path);
  }

  private markTaskNeedsReview(task: AcpTaskRecord, reason: string, at: number): void {
    removeAcpRuntimeDir(task.workspace, task.runtimeDir);
    task.status = 'needs_review';
    task.reason = reason;
    task.partialWrite = task.actions.includes('write')
      ? !acpWorkspaceCleanUnchanged(task.workspaceStart, acpWorkspaceSnapshot(task.workspace))
      : false;
    task.finishedAt = at;
    task.updatedAt = at;
  }

  reconcile(): AcpTaskRecord[] {
    const data = this.read();
    let changed = false;
    const at = this.now();
    for (const task of data.tasks) {
      if (task.status !== 'running' || task.hostId === ACP_TASK_HOST_ID) continue;
      this.markTaskNeedsReview(task, 'host_restarted_mid_task', at);
      changed = true;
    }
    if (changed) this.write(data);
    return data.tasks;
  }

  begin(input: { keyHash: string | null; keyLabel: string | null; scope: AcpExecutionRequest; taskPreview: string }): AcpTaskRecord {
    const data = this.read();
    const at = this.now();
    const id = `acp-task-${randomBytes(8).toString('hex')}`;
    const workspaceStart = input.scope.actions.includes('write') ? acpWorkspaceSnapshot(input.scope.workdir) : undefined;
    const task: AcpTaskRecord = {
      id,
      idempotencyKeyHash: input.keyHash,
      idempotencyKey: input.keyLabel,
      requestHash: acpExecutionFingerprint(input.scope),
      scope: input.scope,
      taskPreview: input.taskPreview,
      workspace: input.scope.workdir,
      actions: input.scope.actions,
      status: 'running',
      hostId: ACP_TASK_HOST_ID,
      runtimeDir: acpRuntimeDir(input.scope.workdir, id),
      startedAt: at,
      updatedAt: at,
      ...(workspaceStart !== undefined ? { workspaceStart } : {}),
    };
    data.tasks.push(task);
    this.write(data);
    return task;
  }

  complete(id: string, patch: { status: AcpTaskStatus; result?: AcpTaskResult; hostEvidence?: AcpHostEvidence; reason?: string; partialWrite?: boolean }): AcpTaskRecord | undefined {
    const data = this.read();
    const task = data.tasks.find((entry) => entry.id === id);
    if (!task) return undefined;
    const at = this.now();
    task.status = patch.status;
    if (patch.result) task.result = patch.result;
    if (patch.hostEvidence !== undefined) task.hostEvidence = patch.hostEvidence;
    if (patch.reason !== undefined) task.reason = patch.reason;
    if (patch.partialWrite !== undefined) task.partialWrite = patch.partialWrite;
    task.finishedAt = at;
    task.updatedAt = at;
    this.write(data);
    return task;
  }

  markNeedsReview(id: string, reason: string): AcpTaskRecord | undefined {
    const data = this.read();
    const task = data.tasks.find((entry) => entry.id === id);
    if (!task) return undefined;
    if (task.status !== 'running') return task;
    this.markTaskNeedsReview(task, reason, this.now());
    this.write(data);
    return task;
  }

  reviewed(id: string, who = 'owner'): { ok: true; task: AcpTaskRecord } | { ok: false; reason: string } {
    const data = this.read();
    const task = data.tasks.find((entry) => entry.id === id);
    if (!task) return { ok: false, reason: 'unknown_task' };
    if (task.status !== 'needs_review') return { ok: false, reason: `task_not_needs_review: ${task.status}` };
    const at = this.now();
    task.status = 'reviewed';
    task.reviewedAt = at;
    task.reviewedBy = who;
    task.updatedAt = at;
    this.write(data);
    return { ok: true, task };
  }

  get(id: string): AcpTaskRecord | undefined {
    return this.read().tasks.find((entry) => entry.id === id);
  }

  findByKeyHash(keyHash: string): AcpTaskRecord | undefined {
    return this.read().tasks.find((entry) => entry.idempotencyKeyHash === keyHash);
  }

  findTombstoneByKeyHash(keyHash: string): AcpTaskTombstone | undefined {
    return this.read().tombstones.find((entry) => entry.idempotencyKeyHash === keyHash);
  }

  list(): AcpTaskLedgerFile {
    return this.read();
  }
}
