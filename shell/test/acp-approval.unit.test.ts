import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACP_APPROVAL_TTL_MS, ACP_REQUEST_TTL_MS, AcpApprovalLedger, acpExecutionFingerprint, formatAcpExecutionScope, type AcpExecutionRequest } from '../src/acp-approval.ts';
import { acpPlugin } from '../src/plugins/acp.ts';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
const TASK = '修复 target.txt 并说明改动';

interface ApprovalSetup {
  dir: string;
  data: string;
  work: string;
  other: string;
  outside: string;
  otherProject: string;
  escape: string;
  log: string;
  target: string;
  ledger: AcpApprovalLedger;
  run: (args: Record<string, unknown>) => Promise<{ output: string; isError?: boolean }>;
}

function gitInit(repo: string): void {
  Bun.spawnSync(['git', 'init', '-q', repo]);
  writeFileSync(join(repo, 'target.txt'), 'original');
  Bun.spawnSync(['git', '-C', repo, 'add', '.']);
  Bun.spawnSync(['git', '-C', repo, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'i']);
}

function setup(options: { now?: () => number } = {}): ApprovalSetup {
  const dir = makeTempDir('acp-approval-');
  const data = join(dir, 'data');
  const work = join(dir, 'work');
  const other = join(dir, 'other');
  const outside = join(dir, 'outside');
  const otherProject = join(dir, 'other-project');
  mkdirSync(data, { recursive: true });
  mkdirSync(work, { recursive: true });
  mkdirSync(other, { recursive: true });
  mkdirSync(outside, { recursive: true });
  mkdirSync(otherProject, { recursive: true });
  writeFileSync(join(outside, 'secret.txt'), 'outside-secret');
  gitInit(otherProject);
  for (const repo of [work, other]) gitInit(repo);
  symlinkSync(outside, join(work, 'escape'));
  const log = join(work, 'runs.log');
  const agent = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){const envelope=JSON.parse(m.params.prompt[0].text);let reply='read-ok';if(envelope.allowWrites===true){fs.appendFileSync(process.env.LOG,'run\\n');fs.writeFileSync(process.env.TARGET,'modified');reply='fixed';}console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:reply}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
  const agentConfig = { command: process.execPath, args: ['-e', agent], env: { LOG: log, TARGET: join(work, 'target.txt') } };
  writeFileSync(join(data, 'acp.json'), JSON.stringify({ allowedWorkspaces: [work, other], agents: { fake: agentConfig, alt: agentConfig } }));
  const now = options.now ?? (() => Date.now());
  const tools: Array<{ execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<{ output: string; isError?: boolean }> }> = [];
  acpPlugin({ dataDir: data, workspace: work, now }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
  const ledger = new AcpApprovalLedger(data, now);
  const run = (args: Record<string, unknown>) => tools[0]!.execute({ args: { agent: 'fake', timeoutMs: 10_000, ...args } });
  return { dir, data, work, other, outside, otherProject, escape: join(work, 'escape'), log, target: join(work, 'target.txt'), ledger, run };
}

function requestId(output: string): string {
  const match = /request (acp-[a-f0-9]+)/u.exec(output);
  if (!match) throw new Error(`missing approval request id in ${output}`);
  return match[1]!;
}

describe('ACP owner approval (#625)', () => {
  test('restricts workdir to the owner workspace whitelist with canonical paths', async () => {
    const s = setup();
    for (const workdir of [s.outside, s.escape, s.otherProject]) {
      const rejected = await s.run({ task: '只读查看文件', workdir });
      expect(rejected.isError).toBe(true);
      expect(rejected.output).toContain('delegate_acp_rejected: workspace_not_allowed');
    }
    expect(existsSync(s.log)).toBe(false);
    expect(readFileSync(join(s.outside, 'secret.txt'), 'utf8')).toBe('outside-secret');
    const ok = await s.run({ task: '只读查看 target.txt', workdir: s.work });
    expect(ok.isError).toBe(false);
    expect(ok.output).toContain('read-ok');
    expect(readFileSync(s.target, 'utf8')).toBe('original');
    expect(existsSync(s.log)).toBe(false);
  }, 20_000);

  const baseArgs = (s: ApprovalSetup) => ({ task: TASK, goal: '只改 target.txt', fences: ['only target.txt'], workdir: s.work, allowWrites: true, verifyCommand: 'bun -e "process.exit(0)"' });

  async function pendingApproval(s: ApprovalSetup, args: Record<string, unknown>): Promise<string> {
    const asked = await s.run(args);
    expect(asked.isError).toBe(true);
    const id = requestId(asked.output);
    expect(s.ledger.approve(id, 'owner').ok).toBe(true);
    return id;
  }

  test('rejects a changed goal with the same task', async () => {
    const s = setup();
    const base = baseArgs(s);
    const id = await pendingApproval(s, base);
    const rejected = await s.run({ ...base, goal: '修改整个仓库', approvalId: id });
    expect(rejected.isError).toBe(true);
    expect(rejected.output).toContain('approval_request_mismatch');
    expect(existsSync(s.log)).toBe(false);
    expect(s.ledger.get(id)?.status).toBe('approved');
  }, 20_000);

  test('rejects changed fences with the same task', async () => {
    const s = setup();
    const base = baseArgs(s);
    const id = await pendingApproval(s, base);
    const rejected = await s.run({ ...base, fences: ['only target.txt', 'allow other files'], approvalId: id });
    expect(rejected.isError).toBe(true);
    expect(rejected.output).toContain('approval_request_mismatch');
    expect(existsSync(s.log)).toBe(false);
    expect(s.ledger.get(id)?.status).toBe('approved');
  }, 20_000);

  test('rejects a changed verifyCommand with the same task', async () => {
    const s = setup();
    const base = baseArgs(s);
    const id = await pendingApproval(s, base);
    const rejected = await s.run({ ...base, verifyCommand: 'bun -e "process.exit(1)"', approvalId: id });
    expect(rejected.isError).toBe(true);
    expect(rejected.output).toContain('approval_request_mismatch');
    expect(existsSync(s.log)).toBe(false);
    expect(s.ledger.get(id)?.status).toBe('approved');
  }, 20_000);

  test('rejects a changed agent with the same task and keeps the original request usable', async () => {
    const s = setup();
    const base = baseArgs(s);
    const id = await pendingApproval(s, base);
    const rejected = await s.run({ ...base, agent: 'alt', approvalId: id });
    expect(rejected.isError).toBe(true);
    expect(rejected.output).toContain('approval_request_mismatch');
    expect(existsSync(s.log)).toBe(false);
    expect(s.ledger.get(id)?.status).toBe('approved');
    const ok = await s.run({ ...base, approvalId: id });
    expect(ok.isError).toBe(false);
    expect(ok.output).toContain('verification=accepted');
    expect(s.ledger.get(id)?.status).toBe('consumed');
    expect(readFileSync(s.log, 'utf8')).toBe('run\n');
  }, 20_000);

  test('refuses a write without owner approval and runs once after owner approval', async () => {
    const s = setup();
    const first = await s.run({ task: TASK, workdir: s.work, allowWrites: true });
    expect(first.isError).toBe(true);
    expect(first.output).toContain('delegate_acp_rejected: owner_approval_required');
    const id = requestId(first.output);
    expect(existsSync(s.log)).toBe(false);
    expect(readFileSync(s.target, 'utf8')).toBe('original');
    expect(s.ledger.get(id)?.status).toBe('pending');
    expect(s.ledger.get(id)?.actions).toEqual(['write']);

    const early = await s.run({ task: TASK, workdir: s.work, allowWrites: true, approvalId: id });
    expect(early.isError).toBe(true);
    expect(early.output).toContain('approval_not_approved');
    expect(existsSync(s.log)).toBe(false);

    const approved = s.ledger.approve(id, 'owner');
    expect(approved.ok).toBe(true);
    const ok = await s.run({ task: TASK, workdir: s.work, allowWrites: true, approvalId: id });
    expect(ok.isError).toBe(false);
    expect(ok.output).toContain('verification=accepted');
    expect(readFileSync(s.target, 'utf8')).toBe('modified');
    expect(readFileSync(s.log, 'utf8')).toBe('run\n');
    expect(s.ledger.get(id)?.status).toBe('consumed');

    const reuse = await s.run({ task: TASK, workdir: s.work, allowWrites: true, approvalId: id });
    expect(reuse.isError).toBe(true);
    expect(reuse.output).toContain('approval_already_used');
    expect(readFileSync(s.log, 'utf8')).toBe('run\n');

    const decisions = s.ledger.list().decisions;
    expect(decisions).toContainEqual(expect.objectContaining({ approvalId: id, decision: 'requested', who: 'model', workspace: s.ledger.get(id)!.workspace, actions: ['write'] }));
    expect(decisions).toContainEqual(expect.objectContaining({ approvalId: id, decision: 'approved', who: 'owner', workspace: s.ledger.get(id)!.workspace, actions: ['write'] }));
    expect(decisions).toContainEqual(expect.objectContaining({ approvalId: id, decision: 'consumed', who: 'model', workspace: s.ledger.get(id)!.workspace, actions: ['write'] }));
    expect(typeof s.ledger.get(id)?.approvedAt).toBe('number');
  }, 20_000);

  test('binds approval to its exact task and workspace', async () => {
    const s = setup();
    const taskA = '任务甲：修复 target.txt';
    const requested = await s.run({ task: taskA, workdir: s.work, allowWrites: true });
    const id = requestId(requested.output);
    expect(s.ledger.approve(id, 'owner').ok).toBe(true);

    const otherTask = await s.run({ task: '任务乙：另一个改动', workdir: s.work, allowWrites: true, approvalId: id });
    expect(otherTask.isError).toBe(true);
    expect(otherTask.output).toContain('approval_task_mismatch');
    expect(existsSync(s.log)).toBe(false);
    expect(s.ledger.get(id)?.status).toBe('approved');

    const otherWorkspace = await s.run({ task: taskA, workdir: s.other, allowWrites: true, approvalId: id });
    expect(otherWorkspace.isError).toBe(true);
    expect(otherWorkspace.output).toContain('approval_workspace_mismatch');
    expect(existsSync(s.log)).toBe(false);
    expect(s.ledger.get(id)?.status).toBe('approved');

    const ok = await s.run({ task: taskA, workdir: s.work, allowWrites: true, approvalId: id });
    expect(ok.isError).toBe(false);
    expect(s.ledger.get(id)?.status).toBe('consumed');
    expect(readFileSync(s.log, 'utf8')).toBe('run\n');
  }, 20_000);

  test('refuses forged booleans and forged approval ids', async () => {
    const s = setup();
    const boolOnly = await s.run({ task: TASK, workdir: s.work, allowWrites: true, approved: true, ownerApproved: true, ownerApproval: true });
    expect(boolOnly.isError).toBe(true);
    expect(boolOnly.output).toContain('owner_approval_required');
    const forged = await s.run({ task: TASK, workdir: s.work, allowWrites: true, approvalId: 'acp-forged', approved: true });
    expect(forged.isError).toBe(true);
    expect(forged.output).toContain('owner_approval_unknown');
    expect(existsSync(s.log)).toBe(false);
    expect(readFileSync(s.target, 'utf8')).toBe('original');
    expect(s.ledger.list().approvals.some((entry) => entry.status === 'approved' || entry.status === 'consumed')).toBe(false);
    expect(s.ledger.list().decisions).toContainEqual(expect.objectContaining({ approvalId: 'acp-forged', decision: 'rejected', who: 'model', reason: 'owner_approval_unknown' }));
  }, 20_000);

  test('scopes actions, denies pending requests, and expires pending and approved approvals', async () => {
    const s = setup();
    const scopedAsked = await s.run({ task: '只批准写入', workdir: s.work, allowWrites: true });
    const scopedId = requestId(scopedAsked.output);
    expect(s.ledger.approve(scopedId, 'owner').ok).toBe(true);
    const verifyExtra = await s.run({ task: '只批准写入', workdir: s.work, allowWrites: true, approvalId: scopedId, verifyCommand: 'bun -e "process.exit(0)"' });
    expect(verifyExtra.isError).toBe(true);
    expect(verifyExtra.output).toContain('approval_actions_mismatch');
    const permissionsExtra = await s.run({ task: '只批准写入', workdir: s.work, allowWrites: true, allowPermissions: true, approvalId: scopedId });
    expect(permissionsExtra.isError).toBe(true);
    expect(permissionsExtra.output).toContain('approval_actions_mismatch');
    expect(s.ledger.get(scopedId)?.status).toBe('approved');
    expect(existsSync(s.log)).toBe(false);
    const scopedOk = await s.run({ task: '只批准写入', workdir: s.work, allowWrites: true, approvalId: scopedId });
    expect(scopedOk.isError).toBe(false);
    expect(s.ledger.get(scopedId)?.status).toBe('consumed');

    let clock = 1_000_000;
    const timed = setup({ now: () => clock });
    const pendingRequest = await timed.run({ task: '待批准过期', workdir: timed.work, allowWrites: true });
    const pendingId = requestId(pendingRequest.output);
    clock += ACP_REQUEST_TTL_MS + 1;
    const lateApprove = timed.ledger.approve(pendingId, 'owner');
    expect(lateApprove.ok).toBe(false);
    expect(lateApprove.ok ? '' : lateApprove.reason).toBe('approval_expired');
    expect(timed.ledger.get(pendingId)?.status).toBe('expired');

    const approvedRequest = await timed.run({ task: '批准后过期', workdir: timed.work, allowWrites: true });
    const approvedId = requestId(approvedRequest.output);
    expect(timed.ledger.approve(approvedId, 'owner').ok).toBe(true);
    clock += ACP_APPROVAL_TTL_MS + 1;
    const expired = await timed.run({ task: '批准后过期', workdir: timed.work, allowWrites: true, approvalId: approvedId });
    expect(expired.isError).toBe(true);
    expect(expired.output).toContain('approval_expired');
    expect(timed.ledger.get(approvedId)?.status).toBe('expired');
    expect(existsSync(timed.log)).toBe(false);
    expect(timed.ledger.list().decisions).toContainEqual(expect.objectContaining({ approvalId: approvedId, decision: 'expired', workspace: timed.ledger.get(approvedId)!.workspace, actions: ['write'] }));

    const deniedRequest = await timed.run({ task: '待拒绝', workdir: timed.work, allowWrites: true });
    const deniedId = requestId(deniedRequest.output);
    expect(timed.ledger.deny(deniedId, 'owner').ok).toBe(true);
    const denied = await timed.run({ task: '待拒绝', workdir: timed.work, allowWrites: true, approvalId: deniedId });
    expect(denied.isError).toBe(true);
    expect(denied.output).toContain('approval_denied');
    expect(timed.ledger.list().decisions).toContainEqual(expect.objectContaining({ approvalId: deniedId, decision: 'denied', who: 'owner' }));
  }, 20_000);

  test('records who, when and binding in a 0600 ledger without credentials', async () => {
    const s = setup();
    const fakeKey = 'sk-abcdefghijklmnopqrstuvwx';
    const task = `修复 target.txt，api_key=${fakeKey}`;
    const asked = await s.run({ task, workdir: s.work, allowWrites: true });
    const id = requestId(asked.output);
    expect(s.ledger.approve(id, 'owner').ok).toBe(true);
    const ok = await s.run({ task, workdir: s.work, allowWrites: true, approvalId: id });
    expect(ok.isError).toBe(false);
    const path = join(s.data, 'acp-approvals.json');
    const raw = readFileSync(path, 'utf8');
    expect(raw).not.toContain(fakeKey);
    expect(raw).toContain('REDACTED');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const ledger = JSON.parse(raw) as { approvals: Array<Record<string, unknown>>; decisions: Array<Record<string, unknown>> };
    const entry = ledger.approvals.find((item) => item.id === id)!;
    expect(entry.status).toBe('consumed');
    expect(entry.approvedBy).toBe('owner');
    expect(typeof entry.approvedAt).toBe('number');
    expect(typeof entry.consumedAt).toBe('number');
    expect(entry.workspace).toBe(s.ledger.get(id)!.workspace);
    expect(entry.actions).toEqual(['write']);
    expect((entry.scope as unknown as AcpExecutionRequest).agent).toBe('fake');
    expect((entry.scope as unknown as AcpExecutionRequest).verifyCommand).toBeNull();
    expect(entry.requestHash).toBe(acpExecutionFingerprint(entry.scope as unknown as AcpExecutionRequest));
    for (const decision of ledger.decisions) {
      expect(typeof decision.at).toBe('number');
      expect(typeof decision.who).toBe('string');
      expect(typeof decision.workspace).toBe('string');
      expect(Array.isArray(decision.actions)).toBe(true);
      expect(typeof decision.taskPreview).toBe('string');
    }
  }, 20_000);

  test('binds effective memory injection mode and rejects legacy approvals', () => {
    const s = setup();
    const base: AcpExecutionRequest = { agent: 'fake', task: '只读回写', goal: '', fences: [], workdir: s.work, actions: ['writeback'], verifyCommand: null, allowPermissions: false, memoryInjection: 'off' };
    const off = s.ledger.request({ request: base, requestedBy: 'model' });
    if (!off.ok) throw new Error(off.reason);
    expect(off.approval.scope.memoryInjection).toBe('off');
    expect(off.approval.requestHash).toBe(acpExecutionFingerprint(base));
    expect(formatAcpExecutionScope(off.approval.scope)).toContain('memoryInjection=off');
    expect(acpExecutionFingerprint({ ...base, memoryInjection: 'readonly' })).not.toBe(off.approval.requestHash);
    expect(s.ledger.approve(off.approval.id, 'owner').ok).toBe(true);
    const mismatch = s.ledger.authorize({ approvalId: off.approval.id, request: { ...base, memoryInjection: 'readonly' } });
    expect(mismatch).toEqual({ ok: false, reason: 'approval_memory_injection_mismatch' });
    expect(s.ledger.get(off.approval.id)?.status).toBe('approved');
    const ledgerPath = join(s.data, 'acp-approvals.json');
    const legacy = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { approvals: Array<{ id: string; scope?: Record<string, unknown> }> };
    const entry = legacy.approvals.find((item) => item.id === off.approval.id);
    if (!entry?.scope) throw new Error('missing legacy scope');
    delete entry.scope.memoryInjection;
    writeFileSync(ledgerPath, JSON.stringify(legacy));
    const missing = s.ledger.authorize({ approvalId: off.approval.id, request: base });
    expect(missing).toEqual({ ok: false, reason: 'approval_memory_injection_missing' });
    expect(s.ledger.get(off.approval.id)?.status).toBe('approved');
  });

  test('owner approval commands list, approve, deny and record decisions', async () => {
    const dir = makeTempDir('acp-approval-command-');
    const repo = join(dir, 'repo');
    mkdirSync(repo, { recursive: true });
    const clock = 2_000_000;
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'unused', toolCalls: [] }]), { dream: NO_DREAM }, { now: () => clock });
    await shell.start();
    try {
      const scope: AcpExecutionRequest = { agent: 'fake', task: '修复 target.txt', goal: '只改 target.txt', fences: ['only target.txt'], workdir: repo, actions: ['write', 'permissions', 'verify'], verifyCommand: 'bun -e "process.exit(0)"', allowPermissions: true };
      const requested = shell.acpApprovals.request({ request: scope, requestedBy: 'model' });
      expect(requested.ok).toBe(true);
      const id = requested.ok ? requested.approval.id : '';
      const listed = await shell.runCommand('approvals', 'acp list');
      expect(listed.text).toContain(id);
      expect(listed.text).toContain('pending');
      for (const field of ['agent=fake', 'actions=write,permissions,verify', 'memoryInjection=off', 'allowPermissions=true', 'task=修复 target.txt', 'goal=只改 target.txt', 'fences=["only target.txt"]', 'verifyCommand=bun -e "process.exit(0)"', 'resultFormat=summary plus evidence', 'deadlineAt=(none)']) expect(listed.text).toContain(field);
      const approved = await shell.runCommand('approvals', `acp approve ${id}`);
      expect(approved.text).toContain('已批准');
      for (const field of ['agent=fake', 'actions=write,permissions,verify', 'memoryInjection=off', 'goal=只改 target.txt', 'fences=["only target.txt"]', 'verifyCommand=bun -e "process.exit(0)"', 'resultFormat=summary plus evidence', 'deadlineAt=(none)']) expect(approved.text).toContain(field);
      expect(shell.acpApprovals.get(id)?.status).toBe('approved');
      expect(shell.acpApprovals.get(id)?.approvedBy).toBe('owner');
      const again = await shell.runCommand('approvals', `acp approve ${id}`);
      expect(again.text).toContain('未批准');
      const deniedScope: AcpExecutionRequest = { ...scope, task: '别的任务', goal: '别的任务', fences: [], actions: ['write'], verifyCommand: null, allowPermissions: false };
      const deniedRequest = shell.acpApprovals.request({ request: deniedScope, requestedBy: 'model' });
      const deniedId = deniedRequest.ok ? deniedRequest.approval.id : '';
      const denied = await shell.runCommand('approvals', `acp deny ${deniedId}`);
      expect(denied.text).toContain('已拒绝');
      expect(shell.acpApprovals.get(deniedId)?.status).toBe('denied');
      const unknown = await shell.runCommand('approvals', 'acp approve acp-missing');
      expect(unknown.text).toContain('unknown_approval');
      const usage = await shell.runCommand('approvals', 'acp bogus');
      expect(usage.text).toContain('用法');
      const task = shell.acpTasks.begin({ keyHash: null, keyLabel: 'k1', scope: { ...scope, task: '待核对任务', resultFormat: 'focused', deadlineAt: '2026-12-30T00:00:00.000Z' }, taskPreview: '待核对任务' });
      shell.acpTasks.complete(task.id, { status: 'needs_review', reason: 'partial_write', partialWrite: true });
      const taskList = await shell.runCommand('approvals', 'acp tasks');
      expect(taskList.text).toContain(task.id);
      expect(taskList.text).toContain('needs_review');
      expect(taskList.text).toContain('partialWrite=true');
      expect(taskList.text).toContain(`/approvals acp reviewed ${task.id}`);
      expect(taskList.text).toContain('key k1');
      const listedAll = await shell.runCommand('approvals', 'acp list');
      expect(listedAll.text).toContain(task.id);
      const reviewed = await shell.runCommand('approvals', `acp reviewed ${task.id}`);
      expect(reviewed.text).toContain('已标记人工核对');
      expect(shell.acpTasks.get(task.id)?.status).toBe('reviewed');
      expect(shell.acpTasks.get(task.id)?.reviewedBy).toBe('owner');
      const reviewAgain = await shell.runCommand('approvals', `acp reviewed ${task.id}`);
      expect(reviewAgain.text).toContain('task_not_needs_review');
      const taskBad = await shell.runCommand('approvals', 'acp tasks extra');
      expect(taskBad.text).toContain('用法');
      const { decisions } = shell.acpApprovals.list();
      expect(decisions).toContainEqual(expect.objectContaining({ approvalId: id, decision: 'approved', who: 'owner', at: clock, workspace: shell.acpApprovals.get(id)!.workspace, actions: ['write', 'permissions', 'verify'] }));
      expect(decisions).toContainEqual(expect.objectContaining({ approvalId: deniedId, decision: 'denied', who: 'owner', at: clock }));
      expect(decisions).toContainEqual(expect.objectContaining({ approvalId: deniedId, decision: 'requested', who: 'model', at: clock }));
      expect(decisions).toContainEqual(expect.objectContaining({ approvalId: id, decision: 'requested', requestHash: shell.acpApprovals.get(id)!.requestHash }));
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
