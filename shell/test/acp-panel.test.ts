import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryKernel } from 'cogmem';
import { ACP_REQUEST_TTL_MS, AcpApprovalLedger, acpExecutionFingerprint, type AcpExecutionRequest } from '../src/acp-approval.ts';
import { AcpTaskLedger } from '../src/acp-tasks.ts';
import { acpTaskPanelFace } from '../src/acp-panel.ts';
import { startKernelHttpFace } from '../src/kernel-host.ts';
import { acpPlugin, cleanDelegateText } from '../src/plugins/acp.ts';
import { makeTempDir, waitUntil } from './helpers.ts';

const TOKEN = 'p'.repeat(64);
const NO_SANITIZE = (text: string) => text;

function makeLedgers() {
  const dir = makeTempDir('acp-panel-');
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  return { dir, dataDir };
}

function makeFace(dataDir: string, options: { now?: () => number; sanitize?: (text: string) => string } = {}) {
  const tasks = new AcpTaskLedger(dataDir, options.now);
  const approvals = new AcpApprovalLedger(dataDir, options.now);
  const face = acpTaskPanelFace({ dataDir, tasks, approvals, sanitize: options.sanitize ?? NO_SANITIZE, now: options.now });
  return { tasks, approvals, face };
}

type ApprovalEntry = { scope: AcpExecutionRequest; requestHash: string; workspace: string; actions: string[]; taskHash: string; taskPreview: string; expiresAt: number };
type HostEvidenceView = { git: { ok: boolean; changed: boolean; head: string; baselineHead: string | null; status: string; diffStat: string } | null; verify: { command: string; exit: number | null; ok: boolean; output: string } | null };
type ApprovalView = { id: string; status: string; integrity: string; agent: string; memoryInjection?: string | null; verifyCommand: string; actions: string[]; taskPreview: string; task: string; hiddenFields: string[]; requestedBy: string; reason: string | null };
type TaskView = { id: string; status: string; cancelled: boolean; partialWrite?: boolean; reviewedBy?: string; reason?: string | null; actions?: string[]; memoryInjection?: string | null; resultFormat?: string; result: { verification: string; isError: boolean; hostEvidence: HostEvidenceView | null } | null };

const AGENT_SCRIPT = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){setTimeout(()=>{console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:process.env.REPLY??'ok'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));},+process.env.DELAY);}});`;

describe('ACP task panel face', () => {
  test('returns an explicit empty projection', () => {
    const { dataDir } = makeLedgers();
    const { face } = makeFace(dataDir);
    expect(face.list()).toEqual({ tasks: [], approvals: [] });
  });

  test('approval decisions fail closed on tampered fields, expiry and already-handled records', () => {
    const { dataDir } = makeLedgers();
    const repo = join(dataDir, 'repo');
    mkdirSync(repo);
    let clock = 5_000_000;
    const now = () => clock;
    const { approvals, face } = makeFace(dataDir, { now });
    const scope = (task: string): AcpExecutionRequest => ({
      agent: 'stub', task, goal: `goal ${task}`, fences: ['only target.txt'], workdir: realpathSync(repo),
      actions: ['write', 'permissions', 'verify'], verifyCommand: 'bun -e "process.exit(0)"', allowPermissions: true,
      resultFormat: 'summary plus evidence', deadlineAt: '2026-12-30T00:00:00.000Z',
    });

    const requested = approvals.request({ request: scope('修复 target.txt'), requestedBy: 'model' });
    if (!requested.ok) throw new Error(requested.reason);
    const id = requested.approval.id;
    const listed = face.list() as { approvals: Array<Record<string, unknown>> };
    expect(listed.approvals[0]).toMatchObject({ id, status: 'pending', integrity: 'ok', agent: 'stub', memoryInjection: 'off', verifyCommand: 'bun -e "process.exit(0)"', actions: ['write', 'permissions', 'verify'], hiddenFields: [], task: '修复 target.txt' });

    const ledgerPath = join(dataDir, 'acp-approvals.json');
    const original = readFileSync(ledgerPath, 'utf8');
    const mutations: Array<(entry: ApprovalEntry) => void> = [
      (entry) => { entry.scope.agent = 'other'; },
      (entry) => { entry.scope.task = '别的任务'; },
      (entry) => { entry.scope.goal = '改掉目标'; },
      (entry) => { entry.scope.fences = ['only target.txt', 'extra']; },
      (entry) => { entry.scope.workdir = dataDir; },
      (entry) => { entry.scope.actions = ['write']; },
      (entry) => { entry.scope.memoryInjection = 'readonly'; },
      (entry) => { delete entry.scope.memoryInjection; },
      (entry) => { entry.scope.verifyCommand = 'bun -e "process.exit(1)"'; },
      (entry) => { entry.scope.allowPermissions = false; },
      (entry) => { entry.scope.resultFormat = 'changed'; },
      (entry) => { entry.scope.deadlineAt = '2026-12-31T00:00:00.000Z'; },
      (entry) => { entry.requestHash = 'f'.repeat(64); },
      (entry) => { entry.workspace = dataDir; },
      (entry) => { entry.actions = ['permissions']; },
      (entry) => { entry.taskHash = 'e'.repeat(64); },
      (entry) => { entry.taskPreview = '伪装标题'; },
      (entry) => { entry.expiresAt = entry.expiresAt + 10 * 60 * 1000; },
    ];
    for (const mutate of mutations) {
      const parsed = JSON.parse(original) as { approvals: ApprovalEntry[] };
      mutate(parsed.approvals[0]!);
      writeFileSync(ledgerPath, JSON.stringify(parsed));
      const list = face.list() as { approvals: ApprovalView[] };
      expect(list.approvals[0]!.integrity).toBe('mismatch');
      expect(face.decideApproval({ id, decision: 'approve', requestHash: requested.approval.requestHash })).toEqual({ ok: false, error: 'approval_request_mismatch' });
      expect(approvals.get(id)?.status).toBe('pending');
    }
    writeFileSync(ledgerPath, original);
    expect(face.decideApproval({ id, decision: 'approve', requestHash: '0'.repeat(64) })).toEqual({ ok: false, error: 'approval_request_mismatch' });
    expect(approvals.get(id)?.status).toBe('pending');

    const approved = face.decideApproval({ id, decision: 'approve', requestHash: requested.approval.requestHash });
    expect(approved.ok).toBe(true);
    expect(approvals.get(id)?.status).toBe('approved');
    expect(face.decideApproval({ id, decision: 'approve', requestHash: requested.approval.requestHash })).toEqual({ ok: false, error: 'approval_not_pending: approved' });
    expect(face.decideApproval({ id, decision: 'deny', requestHash: requested.approval.requestHash })).toEqual({ ok: false, error: 'approval_not_pending: approved' });

    const denyRequest = approvals.request({ request: { ...scope('另一个任务'), actions: ['write'] }, requestedBy: 'model' });
    if (!denyRequest.ok) throw new Error(denyRequest.reason);
    const denied = face.decideApproval({ id: denyRequest.approval.id, decision: 'deny', requestHash: denyRequest.approval.requestHash });
    expect(denied.ok).toBe(true);
    expect(approvals.get(denyRequest.approval.id)?.status).toBe('denied');
    expect(face.decideApproval({ id: denyRequest.approval.id, decision: 'deny', requestHash: denyRequest.approval.requestHash })).toEqual({ ok: false, error: 'approval_not_pending: denied' });

    const expireRequest = approvals.request({ request: { ...scope('过期任务'), actions: ['write'] }, requestedBy: 'model' });
    if (!expireRequest.ok) throw new Error(expireRequest.reason);
    clock += ACP_REQUEST_TTL_MS + 1;
    const expiredList = face.list() as { approvals: ApprovalView[] };
    expect(expiredList.approvals.find((entry) => entry.id === expireRequest.approval.id)?.status).toBe('expired');
    expect(face.decideApproval({ id: expireRequest.approval.id, decision: 'approve', requestHash: expireRequest.approval.requestHash })).toEqual({ ok: false, error: 'approval_expired' });
    expect(approvals.get(expireRequest.approval.id)?.status).toBe('expired');

    clock = 6_000_000;
    const consumeRequest = approvals.request({ request: { ...scope('使用一次'), actions: ['write'] }, requestedBy: 'model' });
    if (!consumeRequest.ok) throw new Error(consumeRequest.reason);
    const consumeScope = { ...scope('使用一次'), actions: ['write'] as ('write')[] };
    expect(face.decideApproval({ id: consumeRequest.approval.id, decision: 'approve', requestHash: consumeRequest.approval.requestHash }).ok).toBe(true);
    const consumed = approvals.authorize({ approvalId: consumeRequest.approval.id, request: consumeScope, actor: 'model' });
    expect(consumed.ok).toBe(true);
    expect(face.decideApproval({ id: consumeRequest.approval.id, decision: 'approve', requestHash: consumeRequest.approval.requestHash })).toEqual({ ok: false, error: 'approval_not_pending: consumed' });
    expect(face.decideApproval({ id: 'acp-missing', decision: 'approve', requestHash: 'x' })).toEqual({ ok: false, error: 'unknown_approval' });
    expect(acpExecutionFingerprint(consumeScope)).toBe(consumeRequest.approval.requestHash);
  }, 20_000);

  test('cancel aborts only the target running task and stays idempotent for terminal tasks', async () => {
    const { dir, dataDir } = makeLedgers();
    const work = join(dir, 'work');
    mkdirSync(work);
    writeFileSync(join(dataDir, 'acp.json'), JSON.stringify({
      allowedWorkspaces: [work],
      agents: {
        slow: { command: process.execPath, args: ['-e', AGENT_SCRIPT], env: { DELAY: '5000', REPLY: 'slow done' } },
        fast: { command: process.execPath, args: ['-e', AGENT_SCRIPT], env: { DELAY: '600', REPLY: 'fast done' } },
      },
    }));
    const tools: Array<{ execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir, workspace: work }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
    const { tasks, face } = makeFace(dataDir);
    const tool = tools[0]!;
    const slowRun = tool.execute({ args: { agent: 'slow', task: '慢任务', workdir: work, timeoutMs: 15_000 } });
    const fastRun = tool.execute({ args: { agent: 'fast', task: '快任务', workdir: work, timeoutMs: 15_000 } });
    await waitUntil(() => tasks.list().tasks.filter((task) => task.status === 'running').length === 2);
    const running = tasks.list().tasks;
    const slowTask = running.find((task) => task.scope.task === '慢任务')!;
    const fastTask = running.find((task) => task.scope.task === '快任务')!;
    const firstCancel = face.cancelTask({ id: slowTask.id });
    expect(firstCancel).toMatchObject({ ok: true, id: slowTask.id, cancelRequested: true, alreadyFinished: false });
    expect(face.cancelTask({ id: slowTask.id })).toMatchObject({ ok: true, id: slowTask.id, cancelRequested: true });
    const slowResult = await slowRun;
    expect(slowResult.isError).toBe(true);
    expect(slowResult.output).toContain('acp_cancelled');
    const fastResult = await fastRun;
    expect(fastResult.isError).toBe(false);
    expect(fastResult.output).toContain('fast done');
    const finalSlow = tasks.get(slowTask.id)!;
    const finalFast = tasks.get(fastTask.id)!;
    expect(finalSlow.status).toBe('failed');
    expect(finalSlow.reason).toBe('acp_cancelled');
    expect(finalFast.status).toBe('succeeded');
    const before = readFileSync(join(dataDir, 'acp-tasks.json'), 'utf8');
    expect(face.cancelTask({ id: slowTask.id })).toMatchObject({ ok: true, id: slowTask.id, alreadyFinished: true, cancelled: true, status: 'failed' });
    expect(face.cancelTask({ id: fastTask.id })).toMatchObject({ ok: true, id: fastTask.id, alreadyFinished: true, cancelled: false, status: 'succeeded' });
    expect(readFileSync(join(dataDir, 'acp-tasks.json'), 'utf8')).toBe(before);
    expect(face.cancelTask({ id: 'acp-task-missing' })).toEqual({ ok: false, error: 'unknown_task' });
    const view = face.list() as { tasks: Array<{ id: string; cancelled: boolean; status: string; memoryInjection?: string | null }> };
    expect(view.tasks.find((task) => task.id === slowTask.id)).toMatchObject({ cancelled: true, status: 'failed', memoryInjection: 'off' });
    const orphan = tasks.begin({ keyHash: null, keyLabel: null, scope: finalFast.scope, taskPreview: '孤儿任务' });
    expect(face.cancelTask({ id: orphan.id })).toEqual({ ok: false, error: 'task_not_active', id: orphan.id, status: 'running' });
    expect(tasks.get(orphan.id)?.status).toBe('running');
  }, 30_000);

  test('keeps cancel registered through host post-processing until the terminal ledger write', async () => {
    const { dir, dataDir } = makeLedgers();
    const work = join(dir, 'work');
    mkdirSync(work);
    Bun.spawnSync(['git', 'init', '-q', work]);
    writeFileSync(join(work, 'a.txt'), 'before\n');
    Bun.spawnSync(['git', '-C', work, 'add', '.']);
    Bun.spawnSync(['git', '-C', work, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'init']);
    const realWork = realpathSync(work);
    const writerScript = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.writeFileSync(process.env.TARGET,'after\\n');console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
    writeFileSync(join(dataDir, 'acp.json'), JSON.stringify({ allowedWorkspaces: [realWork], agents: { writer: { command: process.execPath, args: ['-e', writerScript], env: { TARGET: join(realWork, 'a.txt') } } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir, workspace: realWork }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
    const { tasks, approvals, face } = makeFace(dataDir);
    const scope: AcpExecutionRequest = { agent: 'writer', task: '后处理取消测试', goal: '写 a.txt', fences: ['only a.txt'], workdir: realWork, actions: ['write'], verifyCommand: null, allowPermissions: false, resultFormat: 'summary plus evidence', deadlineAt: null };
    const requested = approvals.request({ request: scope, requestedBy: 'model' });
    if (!requested.ok) throw new Error(requested.reason);
    const approved = approvals.approve(requested.approval.id, 'owner');
    if (!approved.ok) throw new Error(approved.reason);
    const originalSpawnSync = Bun.spawnSync;
    let cancelReply: unknown;
    let hookTaskId = '';
    Bun.spawnSync = ((...args: Parameters<typeof Bun.spawnSync>) => {
      const command = args[0];
      if (Array.isArray(command) && command[0] === 'git' && command.includes('status') && command.includes('--porcelain') && hookTaskId === '') {
        const running = tasks.list().tasks.find((task) => task.status === 'running');
        if (running) {
          hookTaskId = running.id;
          cancelReply = face.cancelTask({ id: running.id });
        }
      }
      return originalSpawnSync(...args);
    }) as typeof Bun.spawnSync;
    let result: { output: string; isError?: boolean };
    try {
      result = await tools[0]!.execute({ args: { agent: 'writer', task: '后处理取消测试', goal: '写 a.txt', fences: ['only a.txt'], workdir: realWork, allowWrites: true, approvalId: requested.approval.id } });
    } finally {
      Bun.spawnSync = originalSpawnSync;
    }
    expect(cancelReply).toMatchObject({ ok: true, id: hookTaskId, cancelRequested: true, alreadyFinished: false });
    const finalTask = tasks.get(hookTaskId)!;
    expect(finalTask.status).toBe('needs_review');
    expect(finalTask.reason).toBe('acp_cancelled');
    expect(finalTask.partialWrite).toBe(true);
    expect(result.isError).toBe(true);
    expect(result.output).toContain('acp_cancelled');
  }, 30_000);

  test('projects statuses, verification classes and persists history across restart', () => {
    const { dataDir } = makeLedgers();
    const { tasks, approvals, face } = makeFace(dataDir);
    const scope = (task: string): AcpExecutionRequest => ({
      agent: 'stub', task, goal: task, fences: [], workdir: dataDir, actions: ['write'], verifyCommand: 'bun test', allowPermissions: false, resultFormat: 'summary plus evidence',
    });
    const verified = tasks.begin({ keyHash: null, keyLabel: null, scope: scope('已验证'), taskPreview: '已验证' });
    tasks.complete(verified.id, { status: 'succeeded', reason: 'verification_accepted', result: { isError: false, output: 'done\n[delegate_acp stub: 10ms, stop=end_turn, verification=accepted, task=1]\n[workdir /w git status]\nM a.txt' }, hostEvidence: { git: { ok: true, changed: true, head: 'abc123', baselineHead: '000000', status: 'M a.txt', diffStat: 'a.txt | 2 +-' }, verify: { command: 'bun test', exit: 0, ok: true, output: '3 pass' } } });
    const unverified = tasks.begin({ keyHash: null, keyLabel: null, scope: scope('未验证'), taskPreview: '未验证' });
    tasks.complete(unverified.id, { status: 'succeeded', reason: 'verification_unverified', result: { isError: false, output: '[delegate_acp_unverified: self claim] 全部测试通过\n[delegate_acp stub: 10ms, stop=end_turn, verification=unverified, task=2]' } });
    const failed = tasks.begin({ keyHash: null, keyLabel: null, scope: scope('失败'), taskPreview: '失败' });
    tasks.complete(failed.id, { status: 'failed', reason: 'acp_exited_1', result: { isError: true, output: 'delegate_acp_failed: acp_exited_1' } });
    const review = tasks.begin({ keyHash: null, keyLabel: null, scope: scope('待复核'), taskPreview: '待复核' });
    tasks.complete(review.id, { status: 'needs_review', reason: 'partial_write', partialWrite: true });
    const cancelled = tasks.begin({ keyHash: null, keyLabel: null, scope: scope('已取消'), taskPreview: '已取消' });
    tasks.complete(cancelled.id, { status: 'failed', reason: 'acp_cancelled', result: { isError: true, output: 'delegate_acp_failed: acp_cancelled' } });
    const reviewed = tasks.begin({ keyHash: null, keyLabel: null, scope: scope('已复核'), taskPreview: '已复核' });
    tasks.markNeedsReview(reviewed.id, 'host_restarted_mid_task');
    tasks.reviewed(reviewed.id, 'owner');
    const approval = approvals.request({ request: { ...scope('待批准'), actions: ['write'] }, requestedBy: 'model' });
    if (!approval.ok) throw new Error(approval.reason);

    const first = face.list() as { tasks: TaskView[]; approvals: ApprovalView[] };
    const byId = new Map(first.tasks.map((task) => [task.id, task]));
    expect(first.tasks.map((task) => task.id)).toEqual([reviewed.id, cancelled.id, review.id, failed.id, unverified.id, verified.id]);
    expect(byId.get(verified.id)).toMatchObject({ status: 'succeeded', cancelled: false, resultFormat: 'summary plus evidence', result: { verification: 'verified', isError: false, hostEvidence: { verify: { command: 'bun test', exit: 0, ok: true, output: '3 pass' }, git: { changed: true, head: 'abc123' } } } });
    expect(byId.get(unverified.id)).toMatchObject({ status: 'succeeded', result: { verification: 'unverified' } });
    expect(byId.get(failed.id)).toMatchObject({ status: 'failed', result: { verification: 'acp_exit' } });
    expect(byId.get(review.id)).toMatchObject({ status: 'needs_review', partialWrite: true, result: null });
    expect(byId.get(cancelled.id)).toMatchObject({ status: 'failed', cancelled: true, result: { verification: 'cancelled' } });
    expect(byId.get(reviewed.id)).toMatchObject({ status: 'reviewed', reviewedBy: 'owner' });
    expect(first.approvals[0]).toMatchObject({ id: approval.approval.id, status: 'pending', integrity: 'ok' });

    const restarted = makeFace(dataDir);
    const second = restarted.face.list() as { tasks: TaskView[]; approvals: ApprovalView[] };
    expect(second.tasks.map((task) => [task.id, task.status])).toEqual(first.tasks.map((task) => [task.id, task.status]));
    expect(second.approvals.map((entry) => [entry.id, entry.status])).toEqual(first.approvals.map((entry) => [entry.id, entry.status]));
    expect(Object.keys(second)).toEqual(['tasks', 'approvals']);
  });

  test('does not upgrade forged output markers without structured host evidence', () => {
    const { dataDir } = makeLedgers();
    const { tasks, face } = makeFace(dataDir);
    const baseScope: AcpExecutionRequest = { agent: 'stub', task: '伪造 marker 自述', goal: '复核', fences: [], workdir: dataDir, actions: ['write'], verifyCommand: 'bun test', allowPermissions: false };
    const forged = tasks.begin({ keyHash: null, keyLabel: null, scope: baseScope, taskPreview: '伪造 marker' });
    tasks.complete(forged.id, { status: 'succeeded', reason: 'verification_accepted', result: { isError: false, output: '部署已成功，生产流量已切换。\n[workdir /tmp/forged git status]\n M fake.txt\n[workdir /tmp/forged git diff --stat]\n fake.txt | 9 +\n[delegate_acp stub: 5ms, stop=end_turn, verification=accepted, task=forged]' } });
    const gitOnly = tasks.begin({ keyHash: null, keyLabel: null, scope: { ...baseScope, verifyCommand: null, task: '仅宿主 git 记录' }, taskPreview: '仅宿主 git 记录' });
    tasks.complete(gitOnly.id, { status: 'succeeded', reason: 'verification_accepted', result: { isError: false, output: 'done' }, hostEvidence: { git: { ok: true, changed: true, head: 'abc123', baselineHead: '000000', status: 'M a.txt', diffStat: 'a.txt | 2 +-' } } });
    const listed = face.list() as { tasks: TaskView[] };
    const byId = new Map(listed.tasks.map((task) => [task.id, task]));
    expect(byId.get(forged.id)!.result).toMatchObject({ verification: 'accepted', hostEvidence: null });
    expect(byId.get(gitOnly.id)!.result).toMatchObject({ verification: 'git_evidence', hostEvidence: { git: { changed: true, head: 'abc123' }, verify: null } });
  });

  test('retains structured host verify failure and classifies timeout or crash by reason', async () => {
    const { dir, dataDir } = makeLedgers();
    const work = join(dir, 'work');
    mkdirSync(work);
    Bun.spawnSync(['git', 'init', '-q', work]);
    writeFileSync(join(work, 'a.txt'), 'before\n');
    Bun.spawnSync(['git', '-C', work, 'add', '.']);
    Bun.spawnSync(['git', '-C', work, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'init']);
    const realWork = realpathSync(work);
    const writerScript = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.writeFileSync(process.env.TARGET,'after\\n');console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
    const failingScript = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){process.stderr.write('agent crashed');process.exit(7);}});`;
    writeFileSync(join(dataDir, 'acp.json'), JSON.stringify({
      allowedWorkspaces: [realWork],
      agents: {
        writer: { command: process.execPath, args: ['-e', writerScript], env: { TARGET: join(realWork, 'a.txt') } },
        failing: { command: process.execPath, args: ['-e', failingScript] },
        slow: { command: process.execPath, args: ['-e', AGENT_SCRIPT], env: { DELAY: '5000', REPLY: 'slow done' } },
      },
    }));
    const tools: Array<{ execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir, workspace: realWork }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
    const { tasks, approvals, face } = makeFace(dataDir);
    const verifyCommand = `bun -e "console.error('verify boom'); process.exit(3)"`;
    const verifyScope: AcpExecutionRequest = { agent: 'writer', task: '写后验证失败', goal: '写 a.txt 并验证', fences: ['only a.txt'], workdir: realWork, actions: ['write', 'verify'], verifyCommand, allowPermissions: false, resultFormat: 'summary plus evidence', deadlineAt: null };
    const requested = approvals.request({ request: verifyScope, requestedBy: 'model' });
    if (!requested.ok) throw new Error(requested.reason);
    const approved = approvals.approve(requested.approval.id, 'owner');
    if (!approved.ok) throw new Error(approved.reason);
    const failedVerify = await tools[0]!.execute({ args: { agent: 'writer', task: '写后验证失败', goal: '写 a.txt 并验证', fences: ['only a.txt'], workdir: realWork, allowWrites: true, verifyCommand, approvalId: requested.approval.id } });
    expect(failedVerify.isError).toBe(true);
    expect(failedVerify.output).toContain('verification command failed');
    expect(failedVerify.output).toContain('exit 3');
    const verifyTask = tasks.list().tasks.find((task) => task.scope.task === '写后验证失败')!;
    expect(verifyTask.status).toBe('needs_review');
    expect(verifyTask.reason).toBe('verification_failed');
    expect(verifyTask.partialWrite).toBe(true);
    expect(verifyTask.hostEvidence?.verify).toMatchObject({ command: verifyCommand, exit: 3, ok: false });
    expect(verifyTask.hostEvidence?.verify?.output).toContain('verify boom');
    expect(verifyTask.hostEvidence?.git).toMatchObject({ ok: true, changed: true });

    const timeoutResult = await tools[0]!.execute({ args: { agent: 'slow', task: '超时任务', workdir: realWork, timeoutMs: 1_000 } });
    expect(timeoutResult.isError).toBe(true);
    expect(timeoutResult.output).toContain('acp_timeout');
    const crashResult = await tools[0]!.execute({ args: { agent: 'failing', task: '崩溃任务', workdir: realWork, timeoutMs: 5_000 } });
    expect(crashResult.isError).toBe(true);
    expect(crashResult.output).toContain('acp_exited_7');
    const rejected = tasks.begin({ keyHash: null, keyLabel: null, scope: { ...verifyScope, task: '宿主拒绝任务', verifyCommand: null, actions: ['write'] }, taskPreview: '宿主拒绝任务' });
    tasks.complete(rejected.id, { status: 'failed', reason: 'no_git_visible_change', result: { isError: true, output: 'delegate_acp_rejected: no git-visible change' } });

    const listed = face.list() as { tasks: TaskView[] };
    const verifyView = listed.tasks.find((task) => task.id === verifyTask.id)!;
    expect(verifyView.result).toMatchObject({ verification: 'verification_failed', isError: true, hostEvidence: { verify: { command: verifyCommand, exit: 3, ok: false }, git: { changed: true } } });
    expect(verifyView.result?.hostEvidence?.verify?.output).toContain('verify boom');
    const timeoutTask = tasks.list().tasks.find((task) => task.scope.task === '超时任务')!;
    expect(listed.tasks.find((task) => task.id === timeoutTask.id)?.result).toMatchObject({ verification: 'timeout', hostEvidence: null });
    const crashTask = tasks.list().tasks.find((task) => task.scope.task === '崩溃任务')!;
    expect(crashTask.reason?.startsWith('acp_exited_7')).toBe(true);
    expect(listed.tasks.find((task) => task.id === crashTask.id)?.result).toMatchObject({ verification: 'acp_exit', hostEvidence: null });
    expect(listed.tasks.find((task) => task.id === rejected.id)?.result).toMatchObject({ verification: 'host_rejected' });
    const reviewed = tasks.reviewed(verifyTask.id, 'owner');
    expect(reviewed.ok).toBe(true);
    const reviewedListed = face.list() as { tasks: TaskView[] };
    const reviewedView = reviewedListed.tasks.find((task) => task.id === verifyTask.id)!;
    expect(reviewedView).toMatchObject({ status: 'reviewed', reviewedBy: 'owner' });
    expect(reviewedView.result).toMatchObject({ verification: 'verification_failed', hostEvidence: { verify: { command: verifyCommand, exit: 3, ok: false } } });
    const genericReview = tasks.begin({ keyHash: null, keyLabel: null, scope: { ...verifyScope, task: '通用复核任务', verifyCommand: null, actions: ['write'] }, taskPreview: '通用复核任务' });
    tasks.complete(genericReview.id, { status: 'needs_review', reason: 'partial_write', partialWrite: true, result: { isError: true, output: 'partial' } });
    expect(tasks.reviewed(genericReview.id, 'owner').ok).toBe(true);
    const genericListed = face.list() as { tasks: TaskView[] };
    const genericReviewed = genericListed.tasks.find((task) => task.id === genericReview.id)!;
    expect(genericReviewed).toMatchObject({ status: 'reviewed', reviewedBy: 'owner', result: { verification: 'reviewed' } });
  }, 45_000);

  test('blocks approval when fields are truncated before trim and keeps normal approvals approvable', async () => {
    const { dir, dataDir } = makeLedgers();
    const repo = join(dir, 'repo');
    mkdirSync(repo);
    Bun.spawnSync(['git', 'init', '-q', repo]);
    writeFileSync(join(repo, 'a.txt'), 'before\n');
    Bun.spawnSync(['git', '-C', repo, 'add', '.']);
    Bun.spawnSync(['git', '-C', repo, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'init']);
    const realRepo = realpathSync(repo);
    writeFileSync(join(dataDir, 'acp.json'), JSON.stringify({ allowedWorkspaces: [realRepo], agents: { echo: { command: process.execPath, args: ['-e', AGENT_SCRIPT], env: { DELAY: '10', REPLY: 'ok' } } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir, workspace: realRepo }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
    const { approvals, face } = makeFace(dataDir);
    const ledgerPath = join(dataDir, 'acp-approvals.json');
    const base = (task: string): AcpExecutionRequest => ({ agent: 'stub', task, goal: 'goal', fences: ['fence'], workdir: realRepo, actions: ['write'], verifyCommand: null, allowPermissions: false, resultFormat: 'summary plus evidence', deadlineAt: null });
    const views = () => {
      const listed = face.list() as { approvals: ApprovalView[] };
      return listed.approvals;
    };
    const cases: Array<[string, string]> = [
      ['tail-spaces', `${'a'.repeat(3900)}${' '.repeat(200)}TAIL-630`],
      ['leading-spaces', `${' '.repeat(200)}${'b'.repeat(3900)}TAIL-LEAD`],
      ['middle-spaces', `${'c'.repeat(3900)}${'   '.repeat(70)}TAIL-MIDDLE`],
    ];
    for (const [label, taskText] of cases) {
      const req = approvals.request({ request: base(taskText), requestedBy: 'model' });
      if (!req.ok) throw new Error(`${label}: ${req.reason}`);
      const view = views().find((entry) => entry.id === req.approval.id)!;
      expect(view.task).toBe(taskText.trim());
      expect(view.task).toContain('TAIL-');
      expect(view.taskPreview).toHaveLength(160);
      expect(view.taskPreview).not.toContain('TAIL-');
      expect(view.hiddenFields).toContain('task');
      const before = readFileSync(ledgerPath, 'utf8');
      expect(face.decideApproval({ id: req.approval.id, decision: 'approve', requestHash: req.approval.requestHash })).toEqual({ ok: false, error: 'approval_content_hidden' });
      expect(readFileSync(ledgerPath, 'utf8')).toBe(before);
      expect(approvals.get(req.approval.id)?.status).toBe('pending');
      expect(face.decideApproval({ id: req.approval.id, decision: 'deny', requestHash: req.approval.requestHash }).ok).toBe(true);
    }
    const threshold = approvals.request({ request: { ...base('阈值任务'), task: 't'.repeat(4001), goal: 'g'.repeat(2001), fences: Array.from({ length: 13 }, (_, index) => `fence-${index}`), verifyCommand: 'v'.repeat(501), resultFormat: 'r'.repeat(501), actions: ['write', 'verify'] as AcpExecutionRequest['actions'] }, requestedBy: 'model' });
    if (!threshold.ok) throw new Error(threshold.reason);
    const thresholdView = views().find((entry) => entry.id === threshold.approval.id)!;
    expect(thresholdView.hiddenFields).toEqual(expect.arrayContaining(['task', 'goal', 'fences', 'verifyCommand', 'resultFormat']));
    const beforeThreshold = readFileSync(ledgerPath, 'utf8');
    expect(face.decideApproval({ id: threshold.approval.id, decision: 'approve', requestHash: threshold.approval.requestHash })).toEqual({ ok: false, error: 'approval_content_hidden' });
    expect(readFileSync(ledgerPath, 'utf8')).toBe(beforeThreshold);
    expect(approvals.get(threshold.approval.id)?.status).toBe('pending');

    const toolTask = `${'d'.repeat(3900)}${' '.repeat(200)}TAIL-TOOL-630`;
    const asked = await tools[0]!.execute({ args: { agent: 'echo', task: toolTask, goal: '长任务', fences: ['only a.txt'], workdir: realRepo, allowWrites: true } });
    expect(asked.isError).toBe(true);
    const askedId = /request (acp-[a-f0-9]+)/u.exec(asked.output)?.[1];
    expect(askedId).toBeDefined();
    const toolApproval = approvals.get(askedId!)!;
    expect(toolApproval.scope.task).toBe('d'.repeat(3900));
    expect(toolApproval.scope.task).not.toContain('TAIL-TOOL-630');
    expect(toolApproval.scope.hiddenFields).toEqual(['task']);
    const toolView = views().find((entry) => entry.id === toolApproval.id)!;
    expect(toolView.task).toBe('d'.repeat(3900));
    expect(toolView.taskPreview).toBe('d'.repeat(160));
    expect(toolView.hiddenFields).toContain('task');
    const beforeTool = readFileSync(ledgerPath, 'utf8');
    expect(face.decideApproval({ id: toolApproval.id, decision: 'approve', requestHash: toolApproval.requestHash })).toEqual({ ok: false, error: 'approval_content_hidden' });
    expect(readFileSync(ledgerPath, 'utf8')).toBe(beforeTool);
    expect(approvals.get(toolApproval.id)?.status).toBe('pending');

    const fenceAsked = await tools[0]!.execute({ args: { agent: 'echo', task: '13 条围栏任务', fences: Array.from({ length: 13 }, (_, index) => `fence-${index + 1}`), workdir: realRepo, allowWrites: true } });
    const fenceId = /request (acp-[a-f0-9]+)/u.exec(fenceAsked.output)?.[1];
    expect(fenceId).toBeDefined();
    const fenceApproval = approvals.get(fenceId!)!;
    expect(fenceApproval.scope.fences).toHaveLength(12);
    expect(fenceApproval.scope.hiddenFields).toContain('fences');
    expect(views().find((entry) => entry.id === fenceApproval.id)?.hiddenFields).toContain('fences');
    expect(face.decideApproval({ id: fenceApproval.id, decision: 'approve', requestHash: fenceApproval.requestHash })).toEqual({ ok: false, error: 'approval_content_hidden' });

    const intact = readFileSync(ledgerPath, 'utf8');
    const stripped = JSON.parse(intact) as { approvals: Array<{ id: string; scope: Record<string, unknown> }> };
    delete stripped.approvals.find((entry) => entry.id === toolApproval.id)!.scope.hiddenFields;
    writeFileSync(ledgerPath, JSON.stringify(stripped));
    expect(views().find((entry) => entry.id === toolApproval.id)?.integrity).toBe('mismatch');
    expect(face.decideApproval({ id: toolApproval.id, decision: 'approve', requestHash: toolApproval.requestHash })).toEqual({ ok: false, error: 'approval_request_mismatch' });
    expect(approvals.get(toolApproval.id)?.status).toBe('pending');
    writeFileSync(ledgerPath, intact);

    const injectedKey = `sk-${'evil'.repeat(8)}`;
    const injected = JSON.parse(intact) as { approvals: Array<{ id: string; scope: Record<string, unknown> }> };
    injected.approvals.find((entry) => entry.id === toolApproval.id)!.scope.hiddenFields = [injectedKey, '482916'];
    writeFileSync(ledgerPath, JSON.stringify(injected));
    const injectedView = views().find((entry) => entry.id === toolApproval.id)!;
    expect(injectedView.integrity).toBe('mismatch');
    expect(injectedView.hiddenFields).toEqual([]);
    expect(JSON.stringify(injectedView)).not.toContain(injectedKey);
    expect(JSON.stringify(injectedView)).not.toContain('482916');
    const injectedBefore = readFileSync(ledgerPath, 'utf8');
    expect(face.decideApproval({ id: toolApproval.id, decision: 'approve', requestHash: toolApproval.requestHash })).toEqual({ ok: false, error: 'approval_request_mismatch' });
    expect(face.decideApproval({ id: toolApproval.id, decision: 'deny', requestHash: toolApproval.requestHash })).toEqual({ ok: false, error: 'approval_request_mismatch' });
    expect(readFileSync(ledgerPath, 'utf8')).toBe(injectedBefore);
    expect(approvals.get(toolApproval.id)?.status).toBe('pending');
    injected.approvals.find((entry) => entry.id === toolApproval.id)!.scope.hiddenFields = ['task', injectedKey, '482916'];
    writeFileSync(ledgerPath, JSON.stringify(injected));
    const mixedView = views().find((entry) => entry.id === toolApproval.id)!;
    expect(mixedView.integrity).toBe('mismatch');
    expect(mixedView.hiddenFields).toEqual(['task']);
    expect(JSON.stringify(mixedView)).not.toContain(injectedKey);
    expect(JSON.stringify(mixedView)).not.toContain('482916');
    const mixedBefore = readFileSync(ledgerPath, 'utf8');
    expect(face.decideApproval({ id: toolApproval.id, decision: 'approve', requestHash: toolApproval.requestHash })).toEqual({ ok: false, error: 'approval_request_mismatch' });
    expect(readFileSync(ledgerPath, 'utf8')).toBe(mixedBefore);
    injected.approvals.find((entry) => entry.id === toolApproval.id)!.scope.hiddenFields = ['goal'];
    writeFileSync(ledgerPath, JSON.stringify(injected));
    expect(views().find((entry) => entry.id === toolApproval.id)?.integrity).toBe('mismatch');
    const legalBefore = readFileSync(ledgerPath, 'utf8');
    expect(face.decideApproval({ id: toolApproval.id, decision: 'approve', requestHash: toolApproval.requestHash })).toEqual({ ok: false, error: 'approval_request_mismatch' });
    expect(readFileSync(ledgerPath, 'utf8')).toBe(legalBefore);
    injected.approvals.find((entry) => entry.id === toolApproval.id)!.scope.hiddenFields = ['task', 'task'];
    writeFileSync(ledgerPath, JSON.stringify(injected));
    expect(views().find((entry) => entry.id === toolApproval.id)?.integrity).toBe('mismatch');
    expect(face.decideApproval({ id: toolApproval.id, decision: 'approve', requestHash: toolApproval.requestHash })).toEqual({ ok: false, error: 'approval_request_mismatch' });
    writeFileSync(ledgerPath, intact);

    const missing = approvals.request({ request: base('缺失字段任务'), requestedBy: 'model' });
    if (!missing.ok) throw new Error(missing.reason);
    const withMissing = readFileSync(ledgerPath, 'utf8');
    const missingParsed = JSON.parse(withMissing) as { approvals: Array<{ id: string; scope: Record<string, unknown> }> };
    const missingScope = missingParsed.approvals.find((entry) => entry.id === missing.approval.id)!.scope;
    delete missingScope.resultFormat;
    delete missingScope.allowPermissions;
    delete missingScope.verifyCommand;
    writeFileSync(ledgerPath, JSON.stringify(missingParsed));
    const missingView = views().find((entry) => entry.id === missing.approval.id)!;
    expect(missingView.hiddenFields).toEqual(expect.arrayContaining(['resultFormat', 'allowPermissions', 'verifyCommand']));
    expect(missingView.integrity).toBe('ok');
    const missingBefore = readFileSync(ledgerPath, 'utf8');
    expect(face.decideApproval({ id: missing.approval.id, decision: 'approve', requestHash: missing.approval.requestHash })).toEqual({ ok: false, error: 'approval_content_hidden' });
    expect(readFileSync(ledgerPath, 'utf8')).toBe(missingBefore);
    expect(approvals.get(missing.approval.id)?.status).toBe('pending');
    writeFileSync(ledgerPath, withMissing);

    const normal = approvals.request({ request: base('正常未超限任务'), requestedBy: 'model' });
    if (!normal.ok) throw new Error(normal.reason);
    const normalRaw = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { approvals: Array<{ id: string; scope: Record<string, unknown> }> };
    expect('hiddenFields' in normalRaw.approvals.find((entry) => entry.id === normal.approval.id)!.scope).toBe(false);
    expect(views().find((entry) => entry.id === normal.approval.id)?.hiddenFields).toEqual([]);
    expect(views().find((entry) => entry.id === normal.approval.id)?.integrity).toBe('ok');
    expect(face.decideApproval({ id: normal.approval.id, decision: 'approve', requestHash: normal.approval.requestHash }).ok).toBe(true);
    expect(approvals.get(normal.approval.id)?.status).toBe('approved');
  }, 45_000);

  test('sanitizes credentials and excluded memory content out of every projection field', () => {
    const { dir, dataDir } = makeLedgers();
    const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.sqlite'), projectTimeZone: 'UTC' });
    try {
      const excluded = '别记：我的门禁码是 482916。';
      kernel.eventStore.append({ streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p', sessionId: 's', threadId: 's', role: 'user', sourceId: 'a:1', occurredAt: Date.now(), payload: { text: excluded, metadata: { sourceAgent: 'a', memoryExcluded: true } } });
      const fakeKey = `sk-${'test'.repeat(6)}`;
      const { tasks, approvals, face } = makeFace(dataDir, { sanitize: (text) => cleanDelegateText(text, { kernel, projectId: 'p' }) });
      const scope: AcpExecutionRequest = { agent: 'stub', task: `核对 ${excluded} api_key=${fakeKey} 完整任务正文尾部-ENVELOPE-TAIL`, goal: `目标 ${excluded}`, fences: [`围栏 ${fakeKey}`], workdir: dataDir, actions: ['write'], verifyCommand: `bun test --token ${fakeKey}`, allowPermissions: false, resultFormat: `summary ${excluded}` };
      const task = tasks.begin({ keyHash: null, keyLabel: null, scope, taskPreview: `核对 ${excluded} api_key=${fakeKey}` });
      tasks.complete(task.id, { status: 'succeeded', reason: 'verification_unverified', result: { isError: false, output: `自述 ${excluded} api_key=${fakeKey}` } });
      const failed = tasks.begin({ keyHash: null, keyLabel: null, scope, taskPreview: `失败 ${excluded}` });
      tasks.complete(failed.id, { status: 'failed', reason: `acp_exited_1: ${fakeKey} ${excluded}`, result: { isError: true, output: `stderr ${fakeKey} ${excluded}` } });
      const requested = approvals.request({ request: { ...scope, actions: ['write'] }, requestedBy: 'model' });
      if (!requested.ok) throw new Error(requested.reason);
      const taskPath = join(dataDir, 'acp-tasks.json');
      const taskFile = JSON.parse(readFileSync(taskPath, 'utf8')) as { tasks: Array<{ id: string; actions: string[]; reviewedBy?: string }> };
      const failedEntry = taskFile.tasks.find((entry) => entry.id === failed.id)!;
      failedEntry.actions = [`write ${fakeKey} ${excluded}`];
      failedEntry.reviewedBy = `owner ${excluded}`;
      writeFileSync(taskPath, JSON.stringify(taskFile));
      const approvalPath = join(dataDir, 'acp-approvals.json');
      const approvalFile = JSON.parse(readFileSync(approvalPath, 'utf8')) as { approvals: Array<{ id: string; requestedBy: string; reason?: string; actions: string[] }> };
      const approvalEntry = approvalFile.approvals.find((entry) => entry.id === requested.approval.id)!;
      approvalEntry.requestedBy = `model ${fakeKey} ${excluded}`;
      approvalEntry.reason = `审核 ${fakeKey} ${excluded}`;
      approvalEntry.actions = [`write ${fakeKey} ${excluded}`];
      writeFileSync(approvalPath, JSON.stringify(approvalFile));
      const listed = face.list() as { tasks: Array<TaskView>; approvals: Array<ApprovalView> };
      const serialized = JSON.stringify(listed);
      expect(serialized).not.toContain(fakeKey);
      expect(serialized).not.toContain('482916');
      expect(serialized).not.toContain('别记');
      expect(serialized).toContain('[REDACTED]');
      expect(serialized).toContain('[redacted]');
      const failedView = listed.tasks.find((entry) => entry.id === failed.id)!;
      expect(failedView.reason).toContain('acp_exited_1');
      expect(failedView.reason).toContain('[REDACTED]');
      expect(failedView.reason).toContain('[redacted]');
      expect(failedView.actions?.[0]).toContain('[REDACTED]');
      expect(failedView.actions?.[0]).toContain('[redacted]');
      expect(failedView.reviewedBy).toContain('[redacted]');
      const approvalView = listed.approvals.find((entry) => entry.id === requested.approval.id)!;
      expect(approvalView.requestedBy).toContain('[REDACTED]');
      expect(approvalView.requestedBy).toContain('[redacted]');
      expect(approvalView.reason).toContain('[REDACTED]');
      expect(approvalView.reason).toContain('[redacted]');
      expect(approvalView.actions[0]).toContain('[REDACTED]');
      expect(approvalView.actions[0]).toContain('[redacted]');
      expect(approvalView.task).toContain('完整任务正文尾部-ENVELOPE-TAIL');
      expect(approvalView.task).toContain('[REDACTED]');
      expect(approvalView.task).toContain('[redacted]');
      expect(approvalView.hiddenFields).toEqual(expect.arrayContaining(['task', 'goal', 'fences', 'verifyCommand', 'resultFormat', 'actions']));
      const evidenceTask = tasks.begin({ keyHash: null, keyLabel: null, scope: { ...scope, task: `宿主证据脱敏 ${excluded}` }, taskPreview: '宿主证据脱敏' });
      tasks.complete(evidenceTask.id, { status: 'needs_review', reason: `verification_failed: ${fakeKey} ${excluded}`, result: { isError: true, output: `verify failed ${fakeKey} ${excluded}` }, hostEvidence: { verify: { command: `bun test --token ${fakeKey} ${excluded}`, exit: 3, ok: false, output: `stderr ${fakeKey} ${excluded}` }, git: { ok: true, changed: true, head: `head ${fakeKey} ${excluded}`, baselineHead: `base ${excluded}`, status: `M ${fakeKey} ${excluded}`, diffStat: `diff ${fakeKey} ${excluded}` } } });
      const evidenceList = face.list() as { tasks: Array<TaskView & { result: { hostEvidence: HostEvidenceView | null } | null }>; approvals: Array<ApprovalView> };
      const evidenceSerialized = JSON.stringify(evidenceList);
      expect(evidenceSerialized).not.toContain(fakeKey);
      expect(evidenceSerialized).not.toContain('482916');
      expect(evidenceSerialized).not.toContain('别记');
      const evidenceView = evidenceList.tasks.find((entry) => entry.id === evidenceTask.id)!;
      expect(evidenceView.reason).toContain('[REDACTED]');
      expect(evidenceView.reason).toContain('[redacted]');
      expect(evidenceView.result?.hostEvidence?.verify?.command).toContain('[REDACTED]');
      expect(evidenceView.result?.hostEvidence?.verify?.command).toContain('[redacted]');
      expect(evidenceView.result?.hostEvidence?.verify?.output).toContain('[REDACTED]');
      expect(evidenceView.result?.hostEvidence?.verify?.output).toContain('[redacted]');
      expect(evidenceView.result?.hostEvidence?.git?.status).toContain('[REDACTED]');
      expect(evidenceView.result?.hostEvidence?.git?.status).toContain('[redacted]');
      expect(evidenceView.result?.hostEvidence?.git?.diffStat).toContain('[REDACTED]');
      const markerRejected = approvals.request({ request: { ...scope, task: '已脱敏 [REDACTED] 的完整请求' }, requestedBy: 'model' });
      if (!markerRejected.ok) throw new Error(markerRejected.reason);
      const markerList = face.list() as { approvals: ApprovalView[] };
      const markerView = markerList.approvals.find((entry) => entry.id === markerRejected.approval.id)!;
      expect(markerView.task).toBe('已脱敏 [REDACTED] 的完整请求');
      expect(markerView.hiddenFields).toEqual(expect.arrayContaining(['task', 'goal', 'fences', 'verifyCommand', 'resultFormat']));
      expect(face.decideApproval({ id: markerRejected.approval.id, decision: 'approve', requestHash: markerRejected.approval.requestHash })).toEqual({ ok: false, error: 'approval_content_hidden' });
      expect(approvals.get(markerRejected.approval.id)?.status).toBe('pending');
      expect(face.decideApproval({ id: markerRejected.approval.id, decision: 'deny', requestHash: markerRejected.approval.requestHash }).ok).toBe(true);
    } finally {
      kernel.close();
    }
  }, 20_000);

  test('serves the panel over the real HTTP face with token and write guards', async () => {
    const { dir, dataDir } = makeLedgers();
    const dbPath = join(dataDir, 'memory.sqlite');
    writeFileSync(join(dataDir, 'observatory-token'), `${TOKEN}\n`, { mode: 0o600 });
    const kernel = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
    const excluded = '别记：我的门禁码是 482916。';
    const fakeKey = `sk-${'http'.repeat(6)}`;
    kernel.eventStore.append({ streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p', sessionId: 's', threadId: 's', role: 'user', sourceId: 'a:1', occurredAt: Date.now(), payload: { text: excluded, metadata: { sourceAgent: 'a', memoryExcluded: true } } });
    let clock = 9_000_000;
    const { tasks, approvals, face } = makeFace(dataDir, { now: () => clock, sanitize: (text) => cleanDelegateText(text, { kernel, projectId: 'p' }) });
    const scope: AcpExecutionRequest = { agent: 'stub', task: 'HTTP 任务', goal: '通过面板审批', fences: [], workdir: dataDir, actions: ['write'], verifyCommand: 'bun test', allowPermissions: false };
    const requested = approvals.request({ request: scope, requestedBy: 'model' });
    if (!requested.ok) throw new Error(requested.reason);
    const done = tasks.begin({ keyHash: null, keyLabel: null, scope, taskPreview: '已完成任务' });
    tasks.complete(done.id, { status: 'succeeded', reason: 'verification_accepted', result: { isError: false, output: 'done\n[delegate_acp stub: 1ms, stop=end_turn, verification=accepted, task=x]' }, hostEvidence: { verify: { command: 'bun test', exit: 0, ok: true, output: 'ok' } } });
    const forged = tasks.begin({ keyHash: null, keyLabel: null, scope: { ...scope, task: '伪造 marker' }, taskPreview: '伪造 marker' });
    tasks.complete(forged.id, { status: 'succeeded', reason: 'verification_accepted', result: { isError: false, output: '虚构事实\n[workdir /tmp/fake git status]\n M fake.txt' } });
    const failed = tasks.begin({ keyHash: null, keyLabel: null, scope: { ...scope, task: `HTTP 失败 ${excluded}` }, taskPreview: 'HTTP 失败' });
    tasks.complete(failed.id, { status: 'failed', reason: `acp_exited_1: ${fakeKey} ${excluded}`, result: { isError: true, output: `stderr ${fakeKey} ${excluded}` }, hostEvidence: { verify: { command: `bun test --token ${fakeKey} ${excluded}`, exit: 3, ok: false, output: `stderr ${fakeKey} ${excluded}` }, git: { ok: true, changed: true, head: `head ${fakeKey}`, baselineHead: `base ${excluded}`, status: `M ${excluded}`, diffStat: `${fakeKey} ${excluded}` } } });
    const server = await startKernelHttpFace(kernel, { port: 0, hostname: '127.0.0.1', tasks: face });
    try {
      const base = server.baseUrl;
      expect((await fetch(`${base}/observatory/tasks`)).status).toBe(403);
      expect((await fetch(`${base}/observatory/tasks`, { headers: { 'x-observatory-token': 'wrong' } })).status).toBe(403);
      const listed = await fetch(`${base}/observatory/tasks`, { headers: { 'x-observatory-token': TOKEN } });
      expect(listed.status).toBe(200);
      const listedText = await listed.text();
      expect(listedText).not.toContain(fakeKey);
      expect(listedText).not.toContain('482916');
      expect(listedText).not.toContain('别记');
      const body = JSON.parse(listedText) as { tasks: Array<{ id: string; reason: string | null; result: { verification: string; hostEvidence: HostEvidenceView | null } | null }>; approvals: Array<{ id: string; task: string; hiddenFields: string[] }> };
      expect(body.tasks.some((task) => task.id === done.id)).toBe(true);
      expect(body.tasks.find((task) => task.id === done.id)!.result).toMatchObject({ verification: 'verified', hostEvidence: { verify: { command: 'bun test', exit: 0, ok: true } } });
      expect(body.tasks.find((task) => task.id === forged.id)!.result).toMatchObject({ verification: 'accepted', hostEvidence: null });
      expect(body.approvals[0]).toMatchObject({ id: requested.approval.id, task: 'HTTP 任务', hiddenFields: [] });
      const failedView = body.tasks.find((task) => task.id === failed.id)!;
      expect(failedView.reason).toContain('acp_exited_1');
      expect(failedView.reason).toContain('[REDACTED]');
      expect(failedView.reason).toContain('[redacted]');
      expect(failedView.result?.verification).toBe('verification_failed');
      expect(failedView.result?.hostEvidence?.verify?.command).toContain('[REDACTED]');
      expect(failedView.result?.hostEvidence?.verify?.command).toContain('[redacted]');
      expect(failedView.result?.hostEvidence?.verify?.output).toContain('[REDACTED]');
      expect(failedView.result?.hostEvidence?.verify?.output).toContain('[redacted]');
      expect(failedView.result?.hostEvidence?.git?.status).toContain('[redacted]');
      expect(failedView.result?.hostEvidence?.git?.diffStat).toContain('[REDACTED]');
      expect(failedView.result?.hostEvidence?.git?.diffStat).toContain('[redacted]');
      expect(body.approvals[0]!.id).toBe(requested.approval.id);
      const post = (path: string, payload: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(payload),
      });
      expect((await post('/observatory/tasks/approval', { id: requested.approval.id, decision: 'approve', requestHash: requested.approval.requestHash })).status).toBe(403);
      expect((await post('/observatory/tasks/approval', { id: requested.approval.id, decision: 'approve', requestHash: requested.approval.requestHash }, { 'x-observatory-token': TOKEN, origin: 'http://evil.example' })).status).toBe(403);
      expect((await post('/observatory/tasks/approval', { id: requested.approval.id, decision: 'approve', requestHash: requested.approval.requestHash }, { 'x-observatory-token': TOKEN })).status).toBe(200);
      expect(approvals.get(requested.approval.id)?.status).toBe('approved');
      expect((await post('/observatory/tasks/approval', { id: requested.approval.id, decision: 'approve', requestHash: requested.approval.requestHash }, { 'x-observatory-token': TOKEN })).status).toBe(409);
      expect((await post('/observatory/tasks/cancel', { id: done.id }, { 'x-observatory-token': TOKEN })).status).toBe(200);
      clock += 20 * 60 * 1000;
      const page = await (await fetch(`${base}/observatory/`)).text();
      expect(page).toContain('id="tab-tasks"');
      expect(page).toContain('/observatory/tasks.js');
      expect(page).toContain('/observatory/tasks.css');
      expect((await fetch(`${base}/observatory/tasks.js`)).status).toBe(200);
      const css = await fetch(`${base}/observatory/tasks.css`);
      expect(css.status).toBe(200);
      expect(css.headers.get('content-type')).toContain('text/css');
      expect(existsSync(dbPath)).toBe(true);
    } finally {
      server.stop();
      kernel.close();
    }
  }, 30_000);
});
