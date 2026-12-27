import { ACP_APPROVAL_TTL_MS, ACP_ENVELOPE_FIELDS, ACP_REQUEST_TTL_MS, acpExecutionFingerprint, acpTaskBinding, AcpApprovalLedger, isAcpMemoryInjectionMode, isCanonicalAcpHiddenFields, type AcpApprovalRecord, type AcpExecutionRequest } from './acp-approval.ts';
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

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function approvalHiddenFields(approval: AcpApprovalRecord, safe: (text: string) => string): string[] {
  const scope = approval.scope as Partial<AcpExecutionRequest> | undefined;
  const fields = new Set<string>();
  if (!scope || typeof scope !== 'object') return ['scope'];
  if (Array.isArray(scope.hiddenFields)) {
    for (const field of scope.hiddenFields) {
      const cleaned = safe(String(field ?? ''));
      if ((ACP_ENVELOPE_FIELDS as readonly string[]).includes(cleaned)) fields.add(cleaned);
    }
  }
  const inspect = (field: string, raw: unknown, allowEmpty = false): void => {
    if (typeof raw !== 'string') {
      fields.add(field);
      return;
    }
    if (!allowEmpty && raw.trim() === '') fields.add(field);
    if (REDACTED_MARKER.test(raw) || safe(raw) !== raw) fields.add(field);
  };
  inspect('agent', scope.agent);
  inspect('task', scope.task);
  if (!isAcpMemoryInjectionMode(scope.memoryInjection)) fields.add('memoryInjection');
  inspect('goal', scope.goal, true);
  inspect('workdir', scope.workdir);
  inspect('resultFormat', scope.resultFormat);
  if (!Array.isArray(scope.fences)) fields.add('fences');
  else scope.fences.forEach((fence) => inspect('fences', fence, true));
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
    if (!isAcpMemoryInjectionMode(scope.memoryInjection)) return false;
    if (!isCanonicalAcpHiddenFields(scope.hiddenFields)) return false;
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

function verificationOf(task: AcpTaskRecord, hasVerifyFailure: boolean, verifyPassed: boolean, gitChanged: boolean): 'verified' | 'git_evidence' | 'accepted' | 'unverified' | 'verification_failed' | 'host_rejected' | 'timeout' | 'acp_exit' | 'acp_error' | 'cancelled' | 'needs_review' | 'reviewed' | 'failed' | 'none' {
  const reason = task.reason ?? '';
  if (hasVerifyFailure || reason === 'verification_failed') return 'verification_failed';
  if (task.status === 'reviewed') {
    if (reason === 'acp_cancelled') return 'cancelled';
    if (reason === 'acp_timeout' || reason === 'acp_queue_timeout') return 'timeout';
    if (/^acp_exited_/u.test(reason)) return 'acp_exit';
    if (reason.startsWith('acp_memory_')) return 'reviewed';
    if (reason.startsWith('acp_')) return 'acp_error';
    if (reason === 'no_git_visible_change' || reason === 'claimed_no_changes_but_modified') return 'host_rejected';
    return 'reviewed';
  }
  if (task.status === 'succeeded') {
    if (reason !== 'verification_accepted') return 'unverified';
    if (verifyPassed) return 'verified';
    if (gitChanged) return 'git_evidence';
    return 'accepted';
  }
  if (reason === 'acp_cancelled') return 'cancelled';
  if (reason === 'acp_timeout' || reason === 'acp_queue_timeout') return 'timeout';
  if (/^acp_exited_/u.test(reason)) return 'acp_exit';
  if (reason.startsWith('acp_memory_')) return task.result?.isError ? 'failed' : 'none';
  if (reason.startsWith('acp_')) return 'acp_error';
  if (reason === 'no_git_visible_change' || reason === 'claimed_no_changes_but_modified') return 'host_rejected';
  if (reason === 'git_evidence_unavailable') return 'needs_review';
  if (task.status === 'needs_review') return 'needs_review';
  if (task.status === 'failed' && task.result?.isError) return 'failed';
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
    const storedStatus = safe(String(approval.status ?? ''));
    const effective = (approval.status === 'pending' || approval.status === 'approved') && typeof approval.expiresAt === 'number' && approval.expiresAt <= now() ? 'expired' : storedStatus;
    return {
      id: safe(String(approval.id ?? '')),
      status: effective,
      storedStatus,
      integrity: approvalIntegrity(approval) ? 'ok' : 'mismatch',
      requestHash: safe(String(approval.requestHash ?? '')),
      taskPreview: safe(String(approval.taskPreview ?? '')),
      task: safe(typeof scope?.task === 'string' ? scope.task : ''),
      hiddenFields: approvalHiddenFields(approval, safe),
      agent: safe(typeof scope?.agent === 'string' ? scope.agent : ''),
      goal: safe(typeof scope?.goal === 'string' ? scope.goal : ''),
      fences: Array.isArray(scope?.fences) ? scope.fences.map((fence) => safe(String(fence ?? ''))) : [],
      workspace: safe(String(approval.workspace ?? '')),
      actions: Array.isArray(approval.actions) ? approval.actions.map((action) => safe(String(action))) : [],
      memoryInjection: isAcpMemoryInjectionMode(scope?.memoryInjection) ? scope.memoryInjection : null,
      verifyCommand: safe(typeof scope?.verifyCommand === 'string' ? scope.verifyCommand : ''),
      allowPermissions: scope?.allowPermissions === true,
      resultFormat: safe(typeof scope?.resultFormat === 'string' ? scope.resultFormat : ''),
      deadlineAt: typeof scope?.deadlineAt === 'string' ? safe(scope.deadlineAt) : null,
      requestedAt: finiteNumber(approval.requestedAt),
      requestedBy: safe(String(approval.requestedBy ?? '')),
      expiresAt: finiteNumber(approval.expiresAt),
      approvedAt: finiteNumber(approval.approvedAt),
      approvedBy: typeof approval.approvedBy === 'string' ? safe(approval.approvedBy) : null,
      consumedAt: finiteNumber(approval.consumedAt),
      deniedAt: finiteNumber(approval.deniedAt),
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
    const verification = verificationOf(task, hostVerify !== null && hostVerify.ok !== true, hostVerify?.ok === true, hostGit?.ok === true && hostGit.changed === true);
    const cleanedOutput = safe(output);
    const text = cleanedOutput.length > 6000 ? `${cleanedOutput.slice(0, 6000)}\u2026` : cleanedOutput;
    return {
      id: safe(String(task.id ?? '')),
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
      memoryInjection: isAcpMemoryInjectionMode(scope?.memoryInjection) ? scope.memoryInjection : null,
      verifyCommand: safe(typeof scope?.verifyCommand === 'string' ? scope.verifyCommand : ''),
      allowPermissions: scope?.allowPermissions === true,
      resultFormat: safe(typeof scope?.resultFormat === 'string' ? scope.resultFormat : ''),
      deadlineAt: typeof scope?.deadlineAt === 'string' ? safe(scope.deadlineAt) : null,
      startedAt: finiteNumber(task.startedAt),
      updatedAt: finiteNumber(task.updatedAt),
      finishedAt: finiteNumber(task.finishedAt),
      reviewedAt: finiteNumber(task.reviewedAt),
      reviewedBy: typeof task.reviewedBy === 'string' ? safe(task.reviewedBy) : null,
      result: task.result ? {
        isError: task.result.isError === true,
        verification,
        text,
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
