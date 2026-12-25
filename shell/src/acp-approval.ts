import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { redactSecretText } from 'cogmem';
import { redactCredentialText } from './plugins/credential-vault.ts';

export type AcpApprovalAction = 'write' | 'permissions' | 'verify';
export type AcpApprovalStatus = 'pending' | 'approved' | 'consumed' | 'denied' | 'expired';
export const ACP_APPROVAL_ACTIONS: readonly AcpApprovalAction[] = ['write', 'permissions', 'verify'];
export const ACP_REQUEST_TTL_MS = 10 * 60 * 1000;
export const ACP_APPROVAL_TTL_MS = 10 * 60 * 1000;
const MAX_APPROVALS = 200;
const MAX_DECISIONS = 500;

export interface AcpApprovalRecord {
  id: string;
  taskHash: string;
  taskPreview: string;
  workspace: string;
  actions: AcpApprovalAction[];
  status: AcpApprovalStatus;
  requestedAt: number;
  requestedBy: string;
  expiresAt: number;
  approvedAt?: number;
  approvedBy?: string;
  consumedAt?: number;
  deniedAt?: number;
  deniedBy?: string;
  reason?: string;
}

export interface AcpApprovalDecision {
  at: number;
  approvalId: string;
  decision: 'requested' | 'approved' | 'denied' | 'consumed' | 'expired' | 'rejected';
  who: string;
  taskPreview: string;
  workspace: string;
  actions: string[];
  reason?: string;
}

interface ApprovalLedgerFile {
  approvals: AcpApprovalRecord[];
  decisions: AcpApprovalDecision[];
}

export function acpTaskBinding(task: string): { taskHash: string; taskPreview: string } {
  const clean = redactCredentialText(redactSecretText(task.trim()).text).text;
  return {
    taskHash: createHash('sha256').update(clean).digest('hex'),
    taskPreview: clean.replace(/\s+/gu, ' ').slice(0, 160),
  };
}

function normalizeActions(input: unknown): AcpApprovalAction[] | undefined {
  if (!Array.isArray(input) || input.length === 0) return undefined;
  const items = input.filter((item): item is string => typeof item === 'string').map((item) => item.trim());
  if (items.length !== input.length || items.some((item) => !ACP_APPROVAL_ACTIONS.includes(item as AcpApprovalAction))) return undefined;
  return [...new Set(items)] as AcpApprovalAction[];
}

function canonicalWorkspace(workspace: string): string | undefined {
  if (typeof workspace !== 'string' || workspace.trim() === '') return undefined;
  try {
    const candidate = resolve(workspace);
    if (!existsSync(candidate) || !statSync(candidate).isDirectory()) return undefined;
    return realpathSync(candidate);
  } catch {
    return undefined;
  }
}

export class AcpApprovalLedger {
  private readonly path: string;

  constructor(private readonly dataDir: string, private readonly now: () => number = Date.now) {
    this.path = join(this.dataDir, 'acp-approvals.json');
  }

  private read(): ApprovalLedgerFile {
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<ApprovalLedgerFile>;
      return {
        approvals: Array.isArray(parsed.approvals) ? parsed.approvals as AcpApprovalRecord[] : [],
        decisions: Array.isArray(parsed.decisions) ? parsed.decisions as AcpApprovalDecision[] : [],
      };
    } catch {
      return { approvals: [], decisions: [] };
    }
  }

  private write(data: ApprovalLedgerFile): void {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const trimmed = {
      approvals: data.approvals.slice(-MAX_APPROVALS),
      decisions: data.decisions.slice(-MAX_DECISIONS),
    };
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, `${JSON.stringify(trimmed, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.path);
  }

  private expire(data: ApprovalLedgerFile, approval: AcpApprovalRecord, actor: string): boolean {
    if (approval.status !== 'pending' && approval.status !== 'approved') return false;
    if (this.now() < approval.expiresAt) return false;
    approval.status = 'expired';
    approval.reason = 'approval_expired';
    data.decisions.push({
      at: this.now(),
      approvalId: approval.id,
      decision: 'expired',
      who: actor,
      taskPreview: approval.taskPreview,
      workspace: approval.workspace,
      actions: approval.actions,
      reason: 'approval_expired',
    });
    return true;
  }

  request(input: {
    task: string;
    workspace: string;
    actions: unknown;
    requestedBy?: string;
  }): { ok: true; approval: AcpApprovalRecord; created: boolean } | { ok: false; reason: string } {
    const task = typeof input.task === 'string' ? input.task.trim() : '';
    if (task === '') return { ok: false, reason: 'invalid_task' };
    const actions = normalizeActions(input.actions);
    if (!actions) return { ok: false, reason: 'invalid_actions' };
    const workspace = canonicalWorkspace(input.workspace);
    if (!workspace) return { ok: false, reason: 'workspace_not_directory' };
    const at = this.now();
    const { taskHash, taskPreview } = acpTaskBinding(task);
    const data = this.read();
    let expired = false;
    for (const approval of data.approvals) {
      if (this.expire(data, approval, input.requestedBy ?? 'model')) expired = true;
    }
    const existing = data.approvals.find((approval) =>
      approval.status === 'pending'
      && approval.taskHash === taskHash
      && approval.workspace === workspace
      && approval.actions.length === actions.length
      && approval.actions.every((action) => actions.includes(action)));
    if (existing) {
      if (expired) this.write(data);
      return { ok: true, approval: existing, created: false };
    }
    const approval: AcpApprovalRecord = {
      id: `acp-${randomBytes(8).toString('hex')}`,
      taskHash,
      taskPreview,
      workspace,
      actions,
      status: 'pending',
      requestedAt: at,
      requestedBy: input.requestedBy ?? 'model',
      expiresAt: at + ACP_REQUEST_TTL_MS,
    };
    data.approvals.push(approval);
    data.decisions.push({
      at,
      approvalId: approval.id,
      decision: 'requested',
      who: approval.requestedBy,
      taskPreview,
      workspace,
      actions,
    });
    this.write(data);
    return { ok: true, approval, created: true };
  }

  approve(id: string, who = 'owner'): { ok: true; approval: AcpApprovalRecord } | { ok: false; reason: string } {
    const data = this.read();
    const approval = data.approvals.find((entry) => entry.id === id);
    if (!approval) return { ok: false, reason: 'unknown_approval' };
    const at = this.now();
    if (this.expire(data, approval, who)) {
      this.write(data);
      return { ok: false, reason: 'approval_expired' };
    }
    if (approval.status !== 'pending') return { ok: false, reason: `approval_not_pending: ${approval.status}` };
    approval.status = 'approved';
    approval.approvedAt = at;
    approval.approvedBy = who;
    approval.expiresAt = at + ACP_APPROVAL_TTL_MS;
    data.decisions.push({
      at,
      approvalId: approval.id,
      decision: 'approved',
      who,
      taskPreview: approval.taskPreview,
      workspace: approval.workspace,
      actions: approval.actions,
    });
    this.write(data);
    return { ok: true, approval };
  }

  deny(id: string, who = 'owner'): { ok: true; approval: AcpApprovalRecord } | { ok: false; reason: string } {
    const data = this.read();
    const approval = data.approvals.find((entry) => entry.id === id);
    if (!approval) return { ok: false, reason: 'unknown_approval' };
    const at = this.now();
    if (this.expire(data, approval, who)) {
      this.write(data);
      return { ok: false, reason: 'approval_expired' };
    }
    if (approval.status !== 'pending') return { ok: false, reason: `approval_not_pending: ${approval.status}` };
    approval.status = 'denied';
    approval.deniedAt = at;
    approval.deniedBy = who;
    approval.reason = 'owner_denied';
    data.decisions.push({
      at,
      approvalId: approval.id,
      decision: 'denied',
      who,
      taskPreview: approval.taskPreview,
      workspace: approval.workspace,
      actions: approval.actions,
      reason: 'owner_denied',
    });
    this.write(data);
    return { ok: true, approval };
  }

  authorize(input: {
    approvalId?: string;
    task: string;
    workspace: string;
    actions: unknown;
    actor?: string;
  }): { ok: true; approval: AcpApprovalRecord } | { ok: false; reason: string } {
    const actor = input.actor ?? 'model';
    const actions = normalizeActions(input.actions) ?? [];
    const task = typeof input.task === 'string' ? input.task.trim() : '';
    const { taskHash, taskPreview } = acpTaskBinding(task);
    const workspace = canonicalWorkspace(input.workspace) ?? '';
    const rawId = typeof input.approvalId === 'string' ? input.approvalId.trim() : '';
    const data = this.read();
    const at = this.now();
    const reject = (reason: string): { ok: false; reason: string } => {
      data.decisions.push({
        at,
        approvalId: redactCredentialText(redactSecretText(rawId).text).text.slice(0, 64),
        decision: 'rejected',
        who: actor,
        taskPreview,
        workspace,
        actions,
        reason,
      });
      this.write(data);
      return { ok: false, reason };
    };
    if (rawId === '') return reject('owner_approval_required');
    const approval = data.approvals.find((entry) => entry.id === rawId);
    if (!approval) return reject('owner_approval_unknown');
    if (this.expire(data, approval, actor)) {
      this.write(data);
      return { ok: false, reason: 'approval_expired' };
    }
    if (approval.status === 'pending') return reject('approval_not_approved');
    if (approval.status === 'denied') return reject('approval_denied');
    if (approval.status === 'consumed') return reject('approval_already_used');
    if (approval.status === 'expired') return reject('approval_expired');
    if (actions.length === 0) return reject('approval_actions_mismatch');
    if (approval.taskHash !== taskHash) return reject('approval_task_mismatch');
    if (approval.workspace !== workspace) return reject('approval_workspace_mismatch');
    if (actions.some((action) => !approval.actions.includes(action))) return reject('approval_actions_mismatch');
    approval.status = 'consumed';
    approval.consumedAt = at;
    data.decisions.push({
      at,
      approvalId: approval.id,
      decision: 'consumed',
      who: actor,
      taskPreview: approval.taskPreview,
      workspace: approval.workspace,
      actions,
    });
    this.write(data);
    return { ok: true, approval };
  }

  get(id: string): AcpApprovalRecord | undefined {
    return this.read().approvals.find((entry) => entry.id === id);
  }

  pending(): AcpApprovalRecord[] {
    const at = this.now();
    return this.read().approvals.filter((entry) => entry.status === 'pending' && entry.expiresAt > at);
  }

  list(): ApprovalLedgerFile {
    return this.read();
  }
}
