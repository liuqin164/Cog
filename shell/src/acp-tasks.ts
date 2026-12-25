import { createHash, randomBytes } from 'node:crypto';
import { basename, join, resolve, sep } from 'node:path';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { acpExecutionFingerprint, type AcpApprovalAction, type AcpExecutionRequest } from './acp-approval.ts';

export type AcpTaskStatus = 'running' | 'succeeded' | 'failed' | 'needs_review' | 'reviewed';

export interface AcpTaskResult {
  output: string;
  isError: boolean;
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
  reason?: string;
  partialWrite?: boolean;
  reviewedAt?: number;
  reviewedBy?: string;
}

interface AcpTaskLedgerFile {
  tasks: AcpTaskRecord[];
}

export const ACP_TASK_HOST_ID = randomBytes(8).toString('hex');
const MAX_TASKS = 200;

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

export function acpWorkspaceDirty(workspace: string): boolean {
  try {
    const status = Bun.spawnSync(['git', '-C', workspace, 'status', '--porcelain'], { stdout: 'pipe', stderr: 'pipe' });
    return status.exitCode === 0 && status.stdout.toString().trim() !== '';
  } catch {
    return false;
  }
}

export class AcpTaskLedger {
  private readonly path: string;

  constructor(private readonly dataDir: string, private readonly now: () => number = Date.now) {
    this.path = join(this.dataDir, 'acp-tasks.json');
  }

  private read(): AcpTaskLedgerFile {
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<AcpTaskLedgerFile>;
      return { tasks: Array.isArray(parsed.tasks) ? parsed.tasks as AcpTaskRecord[] : [] };
    } catch {
      return { tasks: [] };
    }
  }

  private write(data: AcpTaskLedgerFile): void {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ tasks: data.tasks.slice(-MAX_TASKS) }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.path);
  }

  private markTaskNeedsReview(task: AcpTaskRecord, reason: string, at: number): void {
    removeAcpRuntimeDir(task.workspace, task.runtimeDir);
    task.status = 'needs_review';
    task.reason = reason;
    task.partialWrite = acpWorkspaceDirty(task.workspace);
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
    };
    data.tasks.push(task);
    this.write(data);
    return task;
  }

  complete(id: string, patch: { status: AcpTaskStatus; result?: AcpTaskResult; reason?: string; partialWrite?: boolean }): AcpTaskRecord | undefined {
    const data = this.read();
    const task = data.tasks.find((entry) => entry.id === id);
    if (!task) return undefined;
    const at = this.now();
    task.status = patch.status;
    if (patch.result) task.result = patch.result;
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

  list(): AcpTaskLedgerFile {
    return this.read();
  }
}
