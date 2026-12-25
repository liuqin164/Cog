import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ACP_DEFAULT_RESULT_FORMAT, AcpApprovalLedger, type AcpApprovalAction, type AcpExecutionRequest } from '../src/acp-approval.ts';
import { AcpTaskLedger } from '../src/acp-tasks.ts';
import { acpPlugin } from '../src/plugins/acp.ts';
import { makeTempDir } from './helpers.ts';

interface Tool {
  execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<{ output: string; isError?: boolean }>;
}

function git(repo: string, args: string[]): string {
  const result = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function setup(agentSource: string, options: { env?: Record<string, string>; runtimeFiles?: Record<string, string>; gitRepo?: boolean } = {}) {
  const dir = makeTempDir('acp-idempotency-');
  const data = join(dir, 'data');
  const work = join(dir, 'workspace');
  mkdirSync(data, { recursive: true });
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, 'log.txt'), 'line0\n');
  if (options.gitRepo !== false) {
    git(work, ['init', '-q']);
    git(work, ['add', '.']);
    git(work, ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'init']);
  }
  const log = join(work, 'log.txt');
  const pids = join(work, 'pids.txt');
  writeFileSync(join(data, 'acp.json'), JSON.stringify({
    agents: {
      fake: {
        command: process.execPath,
        args: ['-e', agentSource],
        env: { LOG: log, PIDS: pids, ...(options.env ?? {}) },
        ...(options.runtimeFiles ? { runtimeFiles: options.runtimeFiles } : {}),
      },
    },
    maxConcurrent: 2,
  }));
  const tools: Tool[] = [];
  acpPlugin({ dataDir: data, workspace: work }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
  return { dir, data, work, log, pids, tool: tools[0]!, approvals: new AcpApprovalLedger(data), run: (args: Record<string, unknown>) => tools[0]!.execute({ args: { agent: 'fake', timeoutMs: 10_000, ...args } }) };
}

async function approvedWrite(s: ReturnType<typeof setup>, args: Record<string, unknown>): Promise<string> {
  const asked = await s.run(args);
  const match = /request (acp-[a-f0-9]+)/u.exec(asked.output);
  if (!match) throw new Error(`missing approval request in ${asked.output}`);
  const approved = s.approvals.approve(match[1]!, 'owner');
  if (!approved.ok) throw new Error(`approval failed: ${approved.reason}`);
  return match[1]!;
}

function ticks(path: string): number {
  return readFileSync(path, 'utf8').split('tick').length - 1;
}

function live(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
  } catch {
    return false;
  }
}

function descendants(root: number): number[] {
  const parents = new Map<number, number>();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
    } catch {}
  }
  return [...parents.keys()].filter((pid) => {
    for (let parent = parents.get(pid); parent && parent > 1; parent = parents.get(parent)) if (parent === root) return true;
    return false;
  });
}

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
  }
}

const SUCCESS_WRITE_AGENT = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){const envelope=JSON.parse(m.params.prompt[0].text);setTimeout(()=>{if(envelope.allowWrites===true)fs.appendFileSync(process.env.LOG,'tick\\n');console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done from fake'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn',usage:{inputTokens:3,outputTokens:2}}}));},120);}});`;

const CRASH_WRITE_AGENT = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.appendFileSync(process.env.LOG,'tick\\n');process.exit(7);}});`;

const HANG_AGENT = `const fs=require('node:fs');const {spawn}=require('node:child_process');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.appendFileSync(process.env.LOG,'tick\\n');const child=spawn('sleep',['30'],{stdio:'ignore'});fs.writeFileSync(process.env.PIDS,process.pid+' '+child.pid+'\\n');}});`;

const COMMIT_CRASH_AGENT = `const fs=require('node:fs');const {execFileSync}=require('node:child_process');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.appendFileSync('log.txt','tick\\n');execFileSync('git',['-c','user.email=a@b','-c','user.name=a','commit','-qam','task commit'],{stdio:'ignore'});process.exit(7);}});`;

const CRASH_IGNORED_AGENT = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.appendFileSync('ignored.txt','tick\\n');process.exit(7);}});`;

const COUNT_AGENT = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.appendFileSync(process.env.LOG,'tick\\n');console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done from fake'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;

const EXIT_WRITE_AGENT = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt')process.exit(7);});`;

describe('ACP idempotency and task ledger (#626)', () => {
  test('concurrent submissions with one key and one approval execute once and share the result', async () => {
    const s = setup(SUCCESS_WRITE_AGENT);
    const base = { task: 'append tick', workdir: s.work, allowWrites: true, idempotencyKey: 'concurrent-key' };
    const approvalId = await approvedWrite(s, base);
    const results = await Promise.all([1, 2, 3].map(() => s.run({ ...base, approvalId })));
    for (const result of results) {
      expect(result.isError).toBe(false);
      expect(result.output).toContain('done from fake');
      expect(result.output).toContain('verification=accepted');
    }
    expect(ticks(s.log)).toBe(1);
    const taskId = /task=(acp-task-[a-f0-9]+)/u.exec(results[0]!.output)![1]!;
    expect(results.every((result) => result.output === results[0]!.output)).toBe(true);
    const { tasks } = new AcpTaskLedger(s.data).list();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.id).toBe(taskId);
    expect(tasks[0]!.status).toBe('succeeded');
    expect(tasks[0]!.requestHash).toBeTruthy();
    expect(statSync(join(s.data, 'acp-tasks.json')).mode & 0o777).toBe(0o600);
    expect(s.approvals.list().approvals.filter((entry) => entry.status === 'consumed')).toHaveLength(1);
    const cached = await s.run({ ...base, approvalId });
    expect(cached.isError).toBe(false);
    expect(cached.output).toContain('done from fake');
    expect(cached.output).toContain(`delegate_acp cached: concurrent-key, task=${taskId}, status=succeeded`);
    expect(ticks(s.log)).toBe(1);
  }, 20_000);

  test('rejects an idempotency key reused for a different resultFormat or deadlineAt', async () => {
    const s = setup(SUCCESS_WRITE_AGENT);
    const base = { task: 'read report', idempotencyKey: 'format-key', resultFormat: 'focused', deadlineAt: '2026-12-30T00:00:00Z' };
    const first = await s.run(base);
    expect(first.isError).toBe(false);
    expect(first.output).toContain('verification=accepted');
    const taskId = /task=(acp-task-[a-f0-9]+)/u.exec(first.output)![1]!;
    const changedFormat = await s.run({ ...base, resultFormat: 'detailed' });
    expect(changedFormat.isError).toBe(true);
    expect(changedFormat.output).toContain('acp_idempotency_conflict');
    const changedDeadline = await s.run({ ...base, deadlineAt: '2026-12-31T00:00:00Z' });
    expect(changedDeadline.isError).toBe(true);
    expect(changedDeadline.output).toContain('acp_idempotency_conflict');
    const tasks = new AcpTaskLedger(s.data).list().tasks;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.id).toBe(taskId);
    expect(tasks[0]!.scope.resultFormat).toBe('focused');
    expect(tasks[0]!.scope.deadlineAt).toBe('2026-12-30T00:00:00.000Z');
  }, 20_000);

  test('binds resultFormat and a parsed deadlineAt into owner approval', async () => {
    const s = setup(SUCCESS_WRITE_AGENT);
    const base = { task: 'write report', workdir: s.work, allowWrites: true, resultFormat: 'focused', deadlineAt: '2026-12-30T00:00:00Z' };
    const approvalId = await approvedWrite(s, base);
    const approval = s.approvals.get(approvalId);
    expect(approval?.scope?.resultFormat).toBe('focused');
    expect(approval?.scope?.deadlineAt).toBe('2026-12-30T00:00:00.000Z');
    const changedFormat = await s.run({ ...base, approvalId, resultFormat: 'detailed' });
    expect(changedFormat.isError).toBe(true);
    expect(changedFormat.output).toContain('approval_request_mismatch');
    const changedDeadline = await s.run({ ...base, approvalId, deadlineAt: '2026-12-31T00:00:00Z' });
    expect(changedDeadline.isError).toBe(true);
    expect(changedDeadline.output).toContain('approval_request_mismatch');
    expect(ticks(s.log)).toBe(0);
    expect(s.approvals.get(approvalId)?.status).toBe('approved');
    const ok = await s.run({ ...base, approvalId });
    expect(ok.isError).toBe(false);
    expect(ticks(s.log)).toBe(1);
    expect(s.approvals.get(approvalId)?.status).toBe('consumed');
  }, 20_000);

  test('rejects an arbitrary text deadlineAt before creating a task or approval', async () => {
    const s = setup(SUCCESS_WRITE_AGENT);
    for (const deadlineAt of ['明天之前，登录密码是 abc12345', '2026-02-30', '12/30/2026', '2026-12-30T25:00:00Z', '2026-12-30T00:00:00+15:00']) {
      const bad = await s.run({ task: 'read report', deadlineAt });
      expect(bad.isError).toBe(true);
      expect(bad.output).toContain('invalid_deadline_at');
    }
    expect(new AcpTaskLedger(s.data).list().tasks).toHaveLength(0);
    expect(s.approvals.list().approvals).toHaveLength(0);
    const ok = await s.run({ task: 'read report', idempotencyKey: 'deadline-ok', resultFormat: '', deadlineAt: '2026-12-30T00:00:00Z' });
    expect(ok.isError).toBe(false);
    const task = new AcpTaskLedger(s.data).list().tasks[0]!;
    expect(task.scope.resultFormat).toBe(ACP_DEFAULT_RESULT_FORMAT);
    expect(task.scope.deadlineAt).toBe('2026-12-30T00:00:00.000Z');
  }, 20_000);

  test('marks a partial write for human review and does not replay it on retry', async () => {
    const s = setup(CRASH_WRITE_AGENT);
    const args = { task: 'append tick', workdir: s.work, allowWrites: true, idempotencyKey: 'partial-key' };
    const approvalId = await approvedWrite(s, args);
    const crashed = await s.run({ ...args, approvalId });
    expect(crashed.isError).toBe(true);
    expect(crashed.output).toContain('acp_exited_7');
    expect(crashed.output).toContain('delegate_acp_needs_review');
    expect(crashed.output).toContain('partialWrite=true');
    expect(ticks(s.log)).toBe(1);
    const task = new AcpTaskLedger(s.data).list().tasks[0]!;
    expect(task.status).toBe('needs_review');
    expect(task.partialWrite).toBe(true);
    expect(crashed.output).toContain(`/approvals acp reviewed ${task.id}`);
    const retry = await s.run(args);
    expect(retry.isError).toBe(true);
    expect(retry.output).toContain('delegate_acp_needs_review');
    expect(retry.output).toContain(`task=${task.id}`);
    expect(retry.output).toContain('partialWrite=true');
    expect(ticks(s.log)).toBe(1);
    expect(s.approvals.list().approvals.filter((entry) => entry.status === 'consumed')).toHaveLength(1);
  }, 20_000);

  test('host SIGKILL mid-write becomes needs_review after restart, cleans orphans, and never replays', async () => {
    const s = setup(HANG_AGENT);
    const hostFile = join(s.dir, 'host.ts');
    const acpPath = resolve(import.meta.dir, '../src/plugins/acp.ts');
    const approvalPath = resolve(import.meta.dir, '../src/acp-approval.ts');
    writeFileSync(hostFile, `import { acpPlugin } from ${JSON.stringify(acpPath)};\nimport { AcpApprovalLedger } from ${JSON.stringify(approvalPath)};\nconst [data, repo] = process.argv.slice(2);\nconst tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];\nacpPlugin({ dataDir: data, workspace: repo }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);\nconst args = { agent: 'fake', task: 'append tick', workdir: repo, allowWrites: true, idempotencyKey: 'restart-key', timeoutMs: 60000 };\nconst asked = await tools[0]!.execute({ args });\nconst match = /request (acp-[a-f0-9]+)/u.exec(asked.output);\nif (!match) { console.error(asked.output); process.exit(2); }\nconst approved = new AcpApprovalLedger(data).approve(match[1]!, 'owner');\nif (!approved.ok) { console.error(approved.reason); process.exit(3); }\nconst result = await tools[0]!.execute({ args: { ...args, approvalId: match[1]! } });\nconsole.log(JSON.stringify(result));\n`);
    const host = Bun.spawn({ cmd: [process.execPath, 'run', hostFile, s.data, s.work], cwd: s.dir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    let pids: number[] = [];
    try {
      await waitFor(() => existsSync(s.pids) && ticks(s.log) === 1);
      pids = descendants(host.pid);
      expect(pids.length).toBeGreaterThanOrEqual(3);
      expect(pids.every((pid) => live(pid))).toBe(true);
      process.kill(host.pid, 'SIGKILL');
      await host.exited;
      await waitFor(() => pids.every((pid) => !live(pid)), 3_000);
      expect(new AcpTaskLedger(s.data).list().tasks[0]!.status).toBe('running');
      const tools: Tool[] = [];
      acpPlugin({ dataDir: s.data, workspace: s.work }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
      const ledger = new AcpTaskLedger(s.data);
      const task = ledger.list().tasks[0]!;
      expect(task.status).toBe('needs_review');
      expect(task.reason).toBe('host_restarted_mid_task');
      expect(task.partialWrite).toBe(true);
      expect(existsSync(task.runtimeDir)).toBe(false);
      const retry = await tools[0]!.execute({ args: { agent: 'fake', task: 'append tick', workdir: s.work, allowWrites: true, idempotencyKey: 'restart-key', timeoutMs: 60_000 } });
      expect(retry.isError).toBe(true);
      expect(retry.output).toContain('delegate_acp_needs_review');
      expect(retry.output).toContain(`task=${task.id}`);
      expect(retry.output).toContain('partialWrite=true');
      expect(retry.output).toContain(`/approvals acp reviewed ${task.id}`);
      expect(ticks(s.log)).toBe(1);
      const reviewed = ledger.reviewed(task.id, 'owner');
      expect(reviewed.ok).toBe(true);
      expect(ledger.get(task.id)?.status).toBe('reviewed');
      const afterReview = await tools[0]!.execute({ args: { agent: 'fake', task: 'append tick', workdir: s.work, allowWrites: true, idempotencyKey: 'restart-key', timeoutMs: 60_000 } });
      expect(afterReview.isError).toBe(true);
      expect(afterReview.output).toContain('delegate_acp_task_reviewed');
      expect(afterReview.output).toContain('status=reviewed');
      expect(ticks(s.log)).toBe(1);
    } finally {
      for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
      try { process.kill(host.pid, 'SIGKILL'); } catch {}
    }
  }, 30_000);

  test('keeps host credentials out of the executor env and only passes explicit config env', async () => {
    const agent = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ENVPROBE:'+JSON.stringify({openai:process.env.OPENAI_API_KEY??null,gh:process.env.GH_TOKEN??null,mg:process.env.MG_API_KEY??null,config:process.env.CONFIG_ENV??null,home:process.env.HOME??null})}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
    const s = setup(agent, { env: { CONFIG_ENV: 'explicit' } });
    const previous = { openai: process.env.OPENAI_API_KEY, gh: process.env.GH_TOKEN, mg: process.env.MG_API_KEY };
    process.env.OPENAI_API_KEY = 'host-openai-secret';
    process.env.GH_TOKEN = 'host-gh-secret';
    process.env.MG_API_KEY = 'host-mg-secret';
    try {
      const result = await s.run({ task: 'env probe' });
      expect(result.isError).toBe(false);
      const match = /ENVPROBE:(\{[^\n]*\})/u.exec(result.output);
      expect(match).not.toBeNull();
      const probe = JSON.parse(match![1]!) as { openai: string | null; gh: string | null; mg: string | null; config: string | null; home: string };
      expect(probe.openai).toBeNull();
      expect(probe.gh).toBeNull();
      expect(probe.mg).toBeNull();
      expect(probe.config).toBe('explicit');
      expect(probe.home).toContain('.cog-acp-runtime-');
      expect(probe.home).not.toBe(process.env.HOME);
    } finally {
      if (previous.openai === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.openai;
      if (previous.gh === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = previous.gh;
      if (previous.mg === undefined) delete process.env.MG_API_KEY; else process.env.MG_API_KEY = previous.mg;
    }
  }, 20_000);

  test('rejects runtime file injection outside the runtime directory', async () => {
    const s = setup(SUCCESS_WRITE_AGENT, { runtimeFiles: { '../escape.txt': 'nope' } });
    const result = await s.run({ task: 'read report' });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('acp_runtime_file_invalid');
    expect(existsSync(join(s.dir, 'escape.txt'))).toBe(false);
    const task = new AcpTaskLedger(s.data).list().tasks[0]!;
    expect(task.status).toBe('failed');
    expect(existsSync(task.runtimeDir)).toBe(false);
  }, 20_000);

  test('fails closed on a corrupt or unreadable task ledger without overwriting it', async () => {
    const s = setup(SUCCESS_WRITE_AGENT);
    const ledgerPath = join(s.data, 'acp-tasks.json');
    writeFileSync(ledgerPath, '{"tasks":[');
    const invalidJson = await s.run({ task: 'read report', idempotencyKey: 'corrupt-key' });
    expect(invalidJson.isError).toBe(true);
    expect(invalidJson.output).toContain('acp_task_ledger_corrupt');
    expect(readFileSync(ledgerPath, 'utf8')).toBe('{"tasks":[');
    const invalidShapeText = JSON.stringify({ tasks: 'not-an-array' });
    writeFileSync(ledgerPath, invalidShapeText);
    const invalidShape = await s.run({ task: 'read report', idempotencyKey: 'corrupt-key' });
    expect(invalidShape.isError).toBe(true);
    expect(invalidShape.output).toContain('acp_task_ledger_corrupt');
    expect(readFileSync(ledgerPath, 'utf8')).toBe(invalidShapeText);
    rmSync(ledgerPath, { force: true });
    mkdirSync(ledgerPath);
    const unreadable = await s.run({ task: 'read report', idempotencyKey: 'corrupt-key' });
    expect(unreadable.isError).toBe(true);
    expect(unreadable.output).toContain('acp_task_ledger_unreadable');
    expect(statSync(ledgerPath).isDirectory()).toBe(true);
    expect(ticks(s.log)).toBe(0);
    expect(s.approvals.list().approvals).toHaveLength(0);
    expect(() => acpPlugin({ dataDir: s.data, workspace: s.work })).not.toThrow();
  }, 20_000);

  test('keeps protected tasks past the 200 cap and blocks replay through a tombstone', async () => {
    const s = setup(COUNT_AGENT);
    const oldArgs = { task: 'count run', workdir: s.work, allowWrites: true, idempotencyKey: 'old-key' };
    const approvalId = await approvedWrite(s, oldArgs);
    const first = await s.run({ ...oldArgs, approvalId });
    expect(first.isError).toBe(false);
    expect(ticks(s.log)).toBe(1);
    const ledger = new AcpTaskLedger(s.data);
    const oldTask = ledger.list().tasks[0]!;
    const scope: AcpExecutionRequest = { agent: 'fake', task: 'seed', goal: 'seed', fences: [], workdir: s.work, actions: [], verifyCommand: null, allowPermissions: false, resultFormat: ACP_DEFAULT_RESULT_FORMAT, deadlineAt: null };
    for (let index = 0; index < 205; index += 1) {
      const seed = ledger.begin({ keyHash: null, keyLabel: null, scope, taskPreview: `seed ${index}` });
      ledger.complete(seed.id, { status: 'succeeded' });
    }
    const running = ledger.begin({ keyHash: null, keyLabel: null, scope, taskPreview: 'kept running' });
    const needsReview = ledger.begin({ keyHash: null, keyLabel: null, scope: { ...scope, actions: ['write'] }, taskPreview: 'kept review' });
    ledger.markNeedsReview(needsReview.id, 'probe');
    const listed = ledger.list();
    expect(listed.tasks).toHaveLength(200);
    expect(listed.tasks.some((task) => task.id === oldTask.id)).toBe(false);
    expect(listed.tasks.some((task) => task.id === running.id)).toBe(true);
    expect(listed.tasks.some((task) => task.id === needsReview.id && task.status === 'needs_review')).toBe(true);
    expect(listed.tombstones).toContainEqual(expect.objectContaining({ id: oldTask.id, idempotencyKeyHash: oldTask.idempotencyKeyHash, requestHash: oldTask.requestHash, status: 'succeeded' }));
    const replay = await s.run(oldArgs);
    expect(replay.isError).toBe(true);
    expect(replay.output).toContain('acp_idempotency_expired');
    expect(replay.output).toContain(oldTask.id);
    expect(ticks(s.log)).toBe(1);
    const conflict = await s.run({ ...oldArgs, task: 'count different' });
    expect(conflict.isError).toBe(true);
    expect(conflict.output).toContain('acp_idempotency_conflict');
    for (let index = 0; index < 30; index += 1) {
      const seed = ledger.begin({ keyHash: null, keyLabel: null, scope, taskPreview: `more ${index}` });
      ledger.complete(seed.id, { status: 'succeeded' });
    }
    const replayAgain = await s.run(oldArgs);
    expect(replayAgain.isError).toBe(true);
    expect(replayAgain.output).toContain('acp_idempotency_expired');
    expect(ticks(s.log)).toBe(1);
    expect(s.approvals.list().approvals).toHaveLength(1);
  }, 20_000);

  test('marks a write task that committed before crashing as needs_review', async () => {
    const s = setup(COMMIT_CRASH_AGENT);
    const args = { task: 'commit tick', workdir: s.work, allowWrites: true, idempotencyKey: 'commit-key' };
    const approvalId = await approvedWrite(s, args);
    const beforeHead = git(s.work, ['rev-parse', 'HEAD']);
    const crashed = await s.run({ ...args, approvalId });
    expect(crashed.isError).toBe(true);
    expect(crashed.output).toContain('delegate_acp_needs_review');
    expect(crashed.output).toContain('partialWrite=true');
    expect(git(s.work, ['status', '--porcelain'])).toBe('');
    expect(git(s.work, ['rev-parse', 'HEAD'])).not.toBe(beforeHead);
    const task = new AcpTaskLedger(s.data).list().tasks[0]!;
    expect(task.status).toBe('needs_review');
    expect(task.partialWrite).toBe(true);
    expect(ticks(s.log)).toBe(1);
    const retry = await s.run(args);
    expect(retry.isError).toBe(true);
    expect(retry.output).toContain('delegate_acp_needs_review');
    expect(ticks(s.log)).toBe(1);
  }, 20_000);

  test('marks a failed write task in a non-git directory as needs_review', async () => {
    const s = setup(CRASH_WRITE_AGENT, { gitRepo: false });
    const args = { task: 'crash write', workdir: s.work, allowWrites: true, idempotencyKey: 'nongit-key' };
    const approvalId = await approvedWrite(s, args);
    const crashed = await s.run({ ...args, approvalId });
    expect(crashed.isError).toBe(true);
    expect(crashed.output).toContain('delegate_acp_needs_review');
    expect(crashed.output).toContain('partialWrite=true');
    const task = new AcpTaskLedger(s.data).list().tasks[0]!;
    expect(task.status).toBe('needs_review');
    expect(task.partialWrite).toBe(true);
    expect(ticks(s.log)).toBe(1);
  }, 20_000);

  test('marks a failed write task touching ignored files as needs_review', async () => {
    const s = setup(CRASH_IGNORED_AGENT);
    writeFileSync(join(s.work, '.gitignore'), 'ignored.txt\n');
    git(s.work, ['add', '.gitignore']);
    git(s.work, ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'ignore']);
    writeFileSync(join(s.work, 'ignored.txt'), 'line0\n');
    const beforeHead = git(s.work, ['rev-parse', 'HEAD']);
    const args = { task: 'touch ignored', workdir: s.work, allowWrites: true, idempotencyKey: 'ignored-key' };
    const approvalId = await approvedWrite(s, args);
    const crashed = await s.run({ ...args, approvalId });
    expect(crashed.isError).toBe(true);
    expect(crashed.output).toContain('delegate_acp_needs_review');
    expect(crashed.output).toContain('partialWrite=true');
    expect(git(s.work, ['status', '--porcelain'])).toBe('');
    expect(git(s.work, ['rev-parse', 'HEAD'])).toBe(beforeHead);
    const task = new AcpTaskLedger(s.data).list().tasks[0]!;
    expect(task.status).toBe('needs_review');
    expect(task.partialWrite).toBe(true);
    expect(ticks(join(s.work, 'ignored.txt'))).toBe(1);
  }, 20_000);

  test('marks a clean failed write task as failed and reconcile flags committed or non-git orphans', async () => {
    const s = setup(EXIT_WRITE_AGENT);
    const args = { task: 'exit clean', workdir: s.work, allowWrites: true, idempotencyKey: 'clean-exit-key' };
    const approvalId = await approvedWrite(s, args);
    const failed = await s.run({ ...args, approvalId });
    expect(failed.isError).toBe(true);
    expect(failed.output).toContain('delegate_acp_failed');
    const failedTask = new AcpTaskLedger(s.data).list().tasks[0]!;
    expect(failedTask.status).toBe('failed');
    expect(failedTask.partialWrite).toBe(false);
    const repo = setup(SUCCESS_WRITE_AGENT);
    const scope = (workdir: string): AcpExecutionRequest => ({ agent: 'fake', task: 'orphan', goal: 'orphan', fences: [], workdir, actions: ['write'] as AcpApprovalAction[], verifyCommand: null, allowPermissions: false, resultFormat: ACP_DEFAULT_RESULT_FORMAT, deadlineAt: null });
    const ledger = new AcpTaskLedger(repo.data);
    const orphan = ledger.begin({ keyHash: null, keyLabel: null, scope: scope(repo.work), taskPreview: 'orphan' });
    writeFileSync(join(repo.work, 'log.txt'), 'line0\ncommitted\n');
    git(repo.work, ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qam', 'orphan commit']);
    const file = join(repo.data, 'acp-tasks.json');
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { tasks: Array<{ hostId: string }> };
    raw.tasks[0]!.hostId = 'other-host';
    writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
    const reconciled = new AcpTaskLedger(repo.data).reconcile().find((task) => task.id === orphan.id)!;
    expect(reconciled.status).toBe('needs_review');
    expect(reconciled.reason).toBe('host_restarted_mid_task');
    expect(reconciled.partialWrite).toBe(true);
    const plain = setup(SUCCESS_WRITE_AGENT, { gitRepo: false });
    const plainLedger = new AcpTaskLedger(plain.data);
    const plainOrphan = plainLedger.begin({ keyHash: null, keyLabel: null, scope: scope(plain.work), taskPreview: 'orphan' });
    const plainFile = join(plain.data, 'acp-tasks.json');
    const plainRaw = JSON.parse(readFileSync(plainFile, 'utf8')) as { tasks: Array<{ hostId: string }> };
    plainRaw.tasks[0]!.hostId = 'other-host';
    writeFileSync(plainFile, `${JSON.stringify(plainRaw, null, 2)}\n`);
    const plainReconciled = new AcpTaskLedger(plain.data).reconcile().find((task) => task.id === plainOrphan.id)!;
    expect(plainReconciled.status).toBe('needs_review');
    expect(plainReconciled.partialWrite).toBe(true);
  }, 30_000);
});
