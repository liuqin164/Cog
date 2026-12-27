import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { redactSecretText } from 'cogmem';
import { redactCredentialText } from './plugins/credential-vault.ts';

export type AcpApprovalAction = 'write' | 'permissions' | 'verify' | 'writeback';
export type AcpApprovalStatus = 'pending' | 'approved' | 'consumed' | 'denied' | 'expired';
export type AcpMemoryInjectionMode = 'off' | 'readonly';
export function isAcpMemoryInjectionMode(value: unknown): value is AcpMemoryInjectionMode {
  return value === 'off' || value === 'readonly';
}
export const ACP_ENVELOPE_FIELDS = ['agent', 'task', 'goal', 'fences', 'workdir', 'actions', 'verifyCommand', 'allowPermissions', 'resultFormat', 'deadlineAt'] as const;
export type AcpEnvelopeField = (typeof ACP_ENVELOPE_FIELDS)[number];

export function isAcpEnvelopeField(value: unknown): value is AcpEnvelopeField {
  return typeof value === 'string' && (ACP_ENVELOPE_FIELDS as readonly string[]).includes(value);
}

export function isCanonicalAcpHiddenFields(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || !value.every(isAcpEnvelopeField)) return false;
  const sorted = [...new Set(value)].sort();
  return sorted.length === value.length && sorted.every((field, index) => field === value[index]);
}
export interface AcpExecutionRequest {
  agent: string;
  task: string;
  goal: string;
  fences: string[];
  workdir: string;
  actions: AcpApprovalAction[];
  verifyCommand: string | null;
  allowPermissions: boolean;
  memoryInjection?: AcpMemoryInjectionMode;
  resultFormat?: string;
  deadlineAt?: string | null;
  hiddenFields?: AcpEnvelopeField[];
}
export const ACP_APPROVAL_ACTIONS: readonly AcpApprovalAction[] = ['write', 'permissions', 'verify', 'writeback'];
export const ACP_DEFAULT_RESULT_FORMAT = 'summary plus evidence';
export const ACP_REQUEST_TTL_MS = 10 * 60 * 1000;
export const ACP_APPROVAL_TTL_MS = 10 * 60 * 1000;
const MAX_APPROVALS = 200;
const MAX_DECISIONS = 500;

export interface AcpApprovalRecord {
  id: string;
  requestHash: string;
  scope: AcpExecutionRequest;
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
  taskHash?: string;
  requestHash?: string;
  scope?: AcpExecutionRequest;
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

const ISO_DEADLINE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/u;

export function parseAcpDeadlineAt(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const match = ISO_DEADLINE.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  if (match[4] !== undefined) {
    if (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] ?? 0) > 59) return null;
    const zone = match[8];
    if (zone && zone !== 'Z') {
      const digits = zone.slice(1).replace(':', '');
      const hours = Number(digits.slice(0, 2));
      const minutes = Number(digits.slice(2));
      if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0)) return null;
    }
  }
  const at = Date.parse(raw);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

function normalizeDeadlineAt(value: unknown): string | null {
  return parseAcpDeadlineAt(value);
}

export function normalizeAcpExecutionRequest(input: AcpExecutionRequest): AcpExecutionRequest {
  const hiddenFields = Array.isArray(input.hiddenFields) ? [...new Set(input.hiddenFields.filter(isAcpEnvelopeField))].sort() : [];
  return {
    agent: input.agent.trim(),
    task: input.task.trim(),
    goal: input.goal.trim(),
    fences: input.fences.map((fence) => fence.trim()),
    workdir: input.workdir.trim(),
    actions: ACP_APPROVAL_ACTIONS.filter((action) => input.actions.includes(action)),
    verifyCommand: typeof input.verifyCommand === 'string' && input.verifyCommand.trim() !== '' ? input.verifyCommand.trim() : null,
    allowPermissions: input.allowPermissions === true,
    memoryInjection: input.memoryInjection === 'readonly' ? 'readonly' : 'off',
    resultFormat: typeof input.resultFormat === 'string' && input.resultFormat.trim() !== '' ? input.resultFormat.trim() : ACP_DEFAULT_RESULT_FORMAT,
    deadlineAt: normalizeDeadlineAt(input.deadlineAt),
    ...(hiddenFields.length > 0 ? { hiddenFields } : {}),
  };
}

export function acpExecutionFingerprint(input: AcpExecutionRequest): string {
  return createHash('sha256').update(JSON.stringify(normalizeAcpExecutionRequest(input))).digest('hex');
}

export function formatAcpExecutionScope(scope: AcpExecutionRequest): string {
  return `agent=${scope.agent} · actions=${scope.actions.join(',')} · memoryInjection=${isAcpMemoryInjectionMode(scope.memoryInjection) ? scope.memoryInjection : 'invalid'} · allowPermissions=${scope.allowPermissions ? 'true' : 'false'} · workdir=${scope.workdir} · task=${scope.task} · goal=${scope.goal} · fences=${JSON.stringify(scope.fences)} · verifyCommand=${scope.verifyCommand ?? '(none)'} · resultFormat=${scope.resultFormat ?? ACP_DEFAULT_RESULT_FORMAT} · deadlineAt=${scope.deadlineAt ?? '(none)'}${scope.hiddenFields && scope.hiddenFields.length > 0 ? ` · hiddenFields=${scope.hiddenFields.join(',')}` : ''}`;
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

function prepareExecutionRequest(input: AcpExecutionRequest): { scope: AcpExecutionRequest; requestHash: string; taskHash: string; taskPreview: string } | undefined {
  if (!input || typeof input !== 'object') return undefined;
  if (typeof input.agent !== 'string' || typeof input.task !== 'string' || typeof input.goal !== 'string' || typeof input.workdir !== 'string' || !Array.isArray(input.fences) || input.fences.some((fence) => typeof fence !== 'string') || (input.verifyCommand !== null && typeof input.verifyCommand !== 'string') || typeof input.allowPermissions !== 'boolean') return undefined;
  if (input.resultFormat !== undefined && typeof input.resultFormat !== 'string') return undefined;
  if (input.deadlineAt !== undefined && input.deadlineAt !== null && typeof input.deadlineAt !== 'string') return undefined;
  if (typeof input.deadlineAt === 'string' && input.deadlineAt.trim() !== '' && parseAcpDeadlineAt(input.deadlineAt) === null) return undefined;
  if (input.memoryInjection !== undefined && !isAcpMemoryInjectionMode(input.memoryInjection)) return undefined;
  const actions = normalizeActions(input.actions);
  if (!actions) return undefined;
  const workdir = canonicalWorkspace(input.workdir);
  if (!workdir) return undefined;
  if (input.hiddenFields !== undefined && !(Array.isArray(input.hiddenFields) && input.hiddenFields.every(isAcpEnvelopeField))) return undefined;
  const hiddenFields = new Set<AcpEnvelopeField>(Array.isArray(input.hiddenFields) ? input.hiddenFields.filter(isAcpEnvelopeField) : []);
  if (typeof input.task === 'string' && input.task.length > 4000) hiddenFields.add('task');
  if (typeof input.goal === 'string' && input.goal.length > 2000) hiddenFields.add('goal');
  if (typeof input.verifyCommand === 'string' && input.verifyCommand.length > 500) hiddenFields.add('verifyCommand');
  if (typeof input.resultFormat === 'string' && input.resultFormat.length > 500) hiddenFields.add('resultFormat');
  if (Array.isArray(input.fences) && input.fences.length > 12) hiddenFields.add('fences');
  const scope = normalizeAcpExecutionRequest({ ...input, workdir, actions, hiddenFields: [...hiddenFields] });
  if (scope.agent === '' || scope.task === '') return undefined;
  const { taskHash, taskPreview } = acpTaskBinding(scope.task);
  return { scope, requestHash: acpExecutionFingerprint(scope), taskHash, taskPreview };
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
      taskHash: approval.taskHash,
      requestHash: approval.requestHash,
      scope: approval.scope,
      reason: 'approval_expired',
    });
    return true;
  }

  request(input: { request: AcpExecutionRequest; requestedBy?: string }): { ok: true; approval: AcpApprovalRecord; created: boolean } | { ok: false; reason: string } {
    const prepared = prepareExecutionRequest(input.request);
    if (!prepared) return { ok: false, reason: 'invalid_request' };
    const { scope, requestHash, taskHash, taskPreview } = prepared;
    const at = this.now();
    const data = this.read();
    let expired = false;
    for (const approval of data.approvals) {
      if (this.expire(data, approval, input.requestedBy ?? 'model')) expired = true;
    }
    const existing = data.approvals.find((approval) => approval.status === 'pending' && approval.requestHash === requestHash);
    if (existing) {
      if (expired) this.write(data);
      return { ok: true, approval: existing, created: false };
    }
    const approval: AcpApprovalRecord = {
      id: `acp-${randomBytes(8).toString('hex')}`,
      requestHash,
      scope,
      taskHash,
      taskPreview,
      workspace: scope.workdir,
      actions: scope.actions,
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
      workspace: scope.workdir,
      actions: scope.actions,
      taskHash,
      requestHash,
      scope,
    });
    this.write(data);
    return { ok: true, approval, created: true };
  }

  approve(id: string, who = 'owner', guard?: (approval: AcpApprovalRecord) => boolean | string): { ok: true; approval: AcpApprovalRecord } | { ok: false; reason: string } {
    const data = this.read();
    const approval = data.approvals.find((entry) => entry.id === id);
    if (!approval) return { ok: false, reason: 'unknown_approval' };
    if (guard) {
      const verdict = guard(approval);
      if (verdict !== true) return { ok: false, reason: typeof verdict === 'string' ? verdict : 'approval_request_mismatch' };
    }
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
      taskHash: approval.taskHash,
      requestHash: approval.requestHash,
      scope: approval.scope,
    });
    this.write(data);
    return { ok: true, approval };
  }

  deny(id: string, who = 'owner', guard?: (approval: AcpApprovalRecord) => boolean | string): { ok: true; approval: AcpApprovalRecord } | { ok: false; reason: string } {
    const data = this.read();
    const approval = data.approvals.find((entry) => entry.id === id);
    if (!approval) return { ok: false, reason: 'unknown_approval' };
    if (guard) {
      const verdict = guard(approval);
      if (verdict !== true) return { ok: false, reason: typeof verdict === 'string' ? verdict : 'approval_request_mismatch' };
    }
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
      taskHash: approval.taskHash,
      requestHash: approval.requestHash,
      scope: approval.scope,
      reason: 'owner_denied',
    });
    this.write(data);
    return { ok: true, approval };
  }

  authorize(input: {
    approvalId?: string;
    request: AcpExecutionRequest;
    actor?: string;
  }): { ok: true; approval: AcpApprovalRecord } | { ok: false; reason: string } {
    const actor = input.actor ?? 'model';
    const prepared = prepareExecutionRequest(input.request);
    const rawId = typeof input.approvalId === 'string' ? input.approvalId.trim() : '';
    const data = this.read();
    const at = this.now();
    const reject = (reason: string): { ok: false; reason: string } => {
      data.decisions.push({
        at,
        approvalId: redactCredentialText(redactSecretText(rawId).text).text.slice(0, 64),
        decision: 'rejected',
        who: actor,
        taskPreview: prepared?.taskPreview ?? '',
        workspace: prepared?.scope.workdir ?? '',
        actions: prepared?.scope.actions ?? [],
        ...(prepared ? { taskHash: prepared.taskHash, requestHash: prepared.requestHash, scope: prepared.scope } : {}),
        reason,
      });
      this.write(data);
      return { ok: false, reason };
    };
    if (!prepared) return reject('invalid_request');
    const { scope, requestHash, taskHash, taskPreview } = prepared;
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
    if (!approval.scope || !approval.requestHash) return reject('approval_request_mismatch');
    if (!isAcpMemoryInjectionMode(approval.scope.memoryInjection)) return reject('approval_memory_injection_missing');
    if (approval.scope.memoryInjection !== scope.memoryInjection) return reject('approval_memory_injection_mismatch');
    if (approval.scope.task !== scope.task) return reject('approval_task_mismatch');
    if (approval.scope.workdir !== scope.workdir) return reject('approval_workspace_mismatch');
    if (approval.scope.actions.length !== scope.actions.length || approval.scope.actions.some((action, index) => action !== scope.actions[index])) return reject('approval_actions_mismatch');
    if (approval.requestHash !== requestHash) return reject('approval_request_mismatch');
    approval.status = 'consumed';
    approval.consumedAt = at;
    data.decisions.push({
      at,
      approvalId: approval.id,
      decision: 'consumed',
      who: actor,
      taskPreview,
      workspace: scope.workdir,
      actions: scope.actions,
      taskHash,
      requestHash,
      scope,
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
