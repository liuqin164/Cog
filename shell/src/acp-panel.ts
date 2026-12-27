import { ACP_APPROVAL_TTL_MS, ACP_REQUEST_TTL_MS, acpExecutionFingerprint, acpTaskBinding, AcpApprovalLedger, type AcpApprovalRecord, type AcpExecutionRequest } from './acp-approval.ts';
import { AcpTaskLedger, requestAcpTaskCancel, type AcpTaskRecord } from './acp-tasks.ts';
import type { ObservatoryTaskFace } from 'cogmem';

export interface AcpTaskPanelFaceOptions {
  dataDir: string;
  tasks: AcpTaskLedger;
  approvals: AcpApprovalLedger;
  sanitize: (text: string) => string;
  now?: () => number;
}

const REDACTED_MARKER = /\[redacted\]|\[REDACTED[^\]]*\]/u;
const ENVELOPE_LIMITS: Record<string, number> = { task: 4000, goal: 2000, verifyCommand: 500, resultFormat: 500 };

function approvalHiddenFields(approval: AcpApprovalRecord, safe: (text: string) => string): string[] {
  const scope = approval.scope as Partial<AcpExecutionRequest> | undefined;
  const fields = new Set<string>();
  if (!scope || typeof scope !== 'object') return ['scope'];
  const inspect = (field: string, raw: unknown, allowEmpty = false): void => {
    if (typeof raw !== 'string') {
      fields.add(field);
      return;
    }
    if (!allowEmpty && raw.trim() === '') fields.add(field);
    if (REDACTED_MARKER.test(raw) || safe(raw) !== raw) fields.add(field);
    const limit = ENVELOPE_LIMITS[field];
    if (limit && raw.length >= limit) fields.add(field);
  };
  inspect('agent', scope.agent);
  inspect('task', scope.task);
  inspect('goal', scope.goal, true);
  inspect('workdir', scope.workdir);
  inspect('resultFormat', scope.resultFormat);
  if (!Array.isArray(scope.fences)) fields.add('fences');
  else {
    if (scope.fences.length >= 12) fields.add('fences');
    scope.fences.forEach((fence) => inspect('fences', fence, true));
  }
  if (!Array.isArray(approval.actions)) fields.add('actions');
  else approval.actions.forEach((action) => inspect('actions', action));
  if (scope.verifyCommand === null) {
    fields.delete('verifyCommand');
  } else if (scope.verifyCommand === undefined) {
    fields.add('verifyCommand');
  } else {
    inspect('verifyCommand', scope.verifyCommand, true);
  }
  if (typeof scope.allowPermissions !== 'boolean') fields.add('allowPermissions');
  if (scope.deadlineAt === null) {
    fields.delete('deadlineAt');
  } else if (scope.deadlineAt === undefined) {
    fields.add('deadlineAt');
  } else {
    inspect('deadlineAt', scope.deadlineAt, true);
  }
  inspect('workspace', approval.workspace);
  return [...fields];
}

function approvalIntegrity(approval: AcpApprovalRecord): boolean {
  try {
    const scope = approval.scope as Partial<AcpExecutionRequest> | undefined;
    if (!scope || typeof scope !== 'object') return false;
    if (typeof approval.requestedAt !== 'number' || !Number.isFinite(approval.requestedAt)) return false;
    if (typeof approval.expiresAt !== 'number' || !Number.isFinite(approval.expiresAt)) return false;
    if (acpExecutionFingerprint(scope as AcpExecutionRequest) !== approval.requestHash) return false;
    const binding = acpTaskBinding(String(scope.task ?? ''));
    if (binding.taskHash !== approval.taskHash || binding.taskPreview !== approval.taskPreview) return false;
    if (approval.workspace !== scope.workdir) return false;
    if (!Array.isArray(approval.actions) || !Array.isArray(scope.actions) || approval.actions.length !== scope.actions.length) return false;
    if (!approval.actions.every((action, index) => action === scope.actions![index])) return false;
    if (approval.status === 'approved' || approval.status === 'consumed') {
      return typeof approval.approvedAt === 'number' && Number.isFinite(approval.approvedAt) && approval.expiresAt === approval.approvedAt + ACP_APPROVAL_TTL_MS;
    }
    if (approval.status === 'expired' && typeof approval.approvedAt === 'number') {
      return Number.isFinite(approval.approvedAt) && approval.expiresAt === approval.approvedAt + ACP_APPROVAL_TTL_MS;
    }
    return approval.expiresAt === approval.requestedAt + ACP_REQUEST_TTL_MS;
  } catch {
    return false;
  }
}

function verificationOf(task: AcpTaskRecord, verifyOk: boolean, gitChanged: boolean): 'verified' | 'git_evidence' | 'accepted' | 'unverified' | 'rejected' | 'none' {
  if (task.status === 'succeeded') {
    if (task.reason !== 'verification_accepted') return 'unverified';
    if (verifyOk) return 'verified';
    if (gitChanged) return 'git_evidence';
    return 'accepted';
  }
  if (task.status === 'failed' && task.result?.isError && task.reason !== 'acp_cancelled') return 'rejected';
  return 'none';
}

export function acpTaskPanelFace(options: AcpTaskPanelFaceOptions): ObservatoryTaskFace {
  const now = options.now ?? Date.now;
  let safeCache: Map<string, string> | null = null;
  const safe = (text: string): string => {
    if (!safeCache) return options.sanitize(text);
    const cached = safeCache.get(text);
    if (cached !== undefined) return cached;
    const cleaned = options.sanitize(text);
    safeCache.set(text, cleaned);
    return cleaned;
  };
  const approvalView = (approval: AcpApprovalRecord) => {
    const scope = approval.scope as Partial<AcpExecutionRequest> | undefined;
    const effective = (approval.status === 'pending' || approval.status === 'approved') && approval.expiresAt <= now() ? 'expired' : approval.status;
    return {
      id: approval.id,
      status: effective,
      storedStatus: approval.status,
      integrity: approvalIntegrity(approval) ? 'ok' : 'mismatch',
      requestHash: approval.requestHash,
      taskPreview: safe(String(approval.taskPreview ?? '')),
      task: safe(typeof scope?.task === 'string' ? scope.task : ''),
      hiddenFields: approvalHiddenFields(approval, safe),
      agent: safe(typeof scope?.agent === 'string' ? scope.agent : ''),
      goal: safe(typeof scope?.goal === 'string' ? scope.goal : ''),
      fences: Array.isArray(scope?.fences) ? scope.fences.map((fence) => safe(String(fence ?? ''))) : [],
      workspace: safe(String(approval.workspace ?? '')),
      actions: Array.isArray(approval.actions) ? approval.actions.map((action) => safe(String(action))) : [],
      verifyCommand: safe(typeof scope?.verifyCommand === 'string' ? scope.verifyCommand : ''),
      allowPermissions: scope?.allowPermissions === true,
      resultFormat: safe(typeof scope?.resultFormat === 'string' ? scope.resultFormat : ''),
      deadlineAt: typeof scope?.deadlineAt === 'string' ? safe(scope.deadlineAt) : null,
      requestedAt: approval.requestedAt,
      requestedBy: safe(String(approval.requestedBy ?? '')),
      expiresAt: approval.expiresAt,
      approvedAt: approval.approvedAt ?? null,
      approvedBy: typeof approval.approvedBy === 'string' ? safe(approval.approvedBy) : null,
      consumedAt: approval.consumedAt ?? null,
      deniedAt: approval.deniedAt ?? null,
      deniedBy: typeof approval.deniedBy === 'string' ? safe(approval.deniedBy) : null,
      reason: typeof approval.reason === 'string' ? safe(approval.reason) : null,
    };
  };
  const taskView = (task: AcpTaskRecord) => {
    const scope = task.scope as Partial<AcpExecutionRequest> | undefined;
    const output = task.result?.output ?? '';
    const rawHost = task.hostEvidence;
    const hostGit = rawHost?.git && typeof rawHost.git === 'object' ? {
      ok: rawHost.git.ok === true,
      changed: rawHost.git.changed === true,
      head: safe(String(rawHost.git.head ?? '')),
      baselineHead: typeof rawHost.git.baselineHead === 'string' ? safe(rawHost.git.baselineHead) : null,
      status: safe(String(rawHost.git.status ?? '')),
      diffStat: safe(String(rawHost.git.diffStat ?? '')),
    } : null;
    const hostVerify = rawHost?.verify && typeof rawHost.verify === 'object' ? {
      command: safe(String(rawHost.verify.command ?? '')),
      exit: typeof rawHost.verify.exit === 'number' && Number.isFinite(rawHost.verify.exit) ? rawHost.verify.exit : null,
      ok: rawHost.verify.ok === true && rawHost.verify.exit === 0,
      output: safe(String(rawHost.verify.output ?? '')),
    } : null;
    const hostEvidence = hostGit || hostVerify ? { git: hostGit, verify: hostVerify } : null;
    const verification = verificationOf(task, hostVerify?.ok === true, hostGit?.ok === true && hostGit.changed === true);
    const text = output.length > 6000 ? `${output.slice(0, 6000)}\u2026` : output;
    return {
      id: task.id,
      status: task.status,
      cancelled: task.status === 'failed' && task.reason === 'acp_cancelled',
      reason: typeof task.reason === 'string' ? safe(task.reason) : null,
      partialWrite: task.partialWrite === true,
      taskPreview: safe(String(task.taskPreview ?? '')),
      agent: safe(typeof scope?.agent === 'string' ? scope.agent : ''),
      goal: safe(typeof scope?.goal === 'string' ? scope.goal : ''),
      fences: Array.isArray(scope?.fences) ? scope.fences.map((fence) => safe(String(fence ?? ''))) : [],
      workspace: safe(String(task.workspace ?? '')),
      actions: Array.isArray(task.actions) ? task.actions.map((action) => safe(String(action))) : [],
      verifyCommand: safe(typeof scope?.verifyCommand === 'string' ? scope.verifyCommand : ''),
      allowPermissions: scope?.allowPermissions === true,
      resultFormat: safe(typeof scope?.resultFormat === 'string' ? scope.resultFormat : ''),
      deadlineAt: typeof scope?.deadlineAt === 'string' ? safe(scope.deadlineAt) : null,
      startedAt: task.startedAt,
      updatedAt: task.updatedAt,
      finishedAt: task.finishedAt ?? null,
      reviewedAt: task.reviewedAt ?? null,
      reviewedBy: typeof task.reviewedBy === 'string' ? safe(task.reviewedBy) : null,
      result: task.result ? {
        isError: task.result.isError === true,
        verification,
        text: safe(text),
        hostEvidence,
      } : null,
    };
  };
  return {
    list: () => {
      options.tasks.reconcile();
      const { tasks } = options.tasks.list();
      const { approvals } = options.approvals.list();
      safeCache = new Map();
      try {
        return {
          tasks: [...tasks].reverse().map(taskView),
          approvals: [...approvals].reverse().map(approvalView),
        };
      } finally {
        safeCache = null;
      }
    },
    decideApproval: (input) => {
      const result = input.decision === 'approve'
        ? options.approvals.approve(input.id, 'owner', (entry) => {
          if (!approvalIntegrity(entry) || entry.requestHash !== input.requestHash) return 'approval_request_mismatch';
          return approvalHiddenFields(entry, safe).length > 0 ? 'approval_content_hidden' : true;
        })
        : options.approvals.deny(input.id, 'owner', (entry) => approvalIntegrity(entry) && entry.requestHash === input.requestHash);
      if (!result.ok) return { ok: false, error: result.reason };
      return { ok: true, approval: approvalView(result.approval) };
    },
    cancelTask: (input) => {
      options.tasks.reconcile();
      const task = options.tasks.get(input.id);
      if (!task) return { ok: false, error: 'unknown_task' };
      if (task.status !== 'running') {
        return { ok: true, id: task.id, status: task.status, alreadyFinished: true, cancelled: task.status === 'failed' && task.reason === 'acp_cancelled' };
      }
      if (!requestAcpTaskCancel(options.dataDir, task.id)) return { ok: false, error: 'task_not_active', id: task.id, status: task.status };
      return { ok: true, id: task.id, status: task.status, cancelRequested: true, alreadyFinished: false, cancelled: false };
    },
  };
}
