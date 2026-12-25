import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AcpApprovalLedger } from '../../shell/src/acp-approval.ts';
import { AcpTaskLedger, formatAcpTaskRecord } from '../../shell/src/acp-tasks.ts';
import { acpPlugin } from '../../shell/src/plugins/acp.ts';

const ROOT = resolve(import.meta.dir, '../..');
const OUT = resolve(import.meta.dir, 'results.json');
const LOGS = resolve(import.meta.dir, 'logs');
const OMP_MODEL = 'mg/auto/deepseek-v4.1-flash';
const OMP_BASE_URL = process.env.MG_BASE_URL ?? 'http://127.0.0.1:3425/v1';
const keep = process.argv.includes('--keep');
const skipReal = process.argv.includes('--skip-real');

const sleep = (ms: number): Promise<void> => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

function git(cwd: string, args: string[]): { code: number | null; stdout: string; stderr: string } {
  const result = Bun.spawnSync(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { code: result.exitCode, stdout: result.stdout.toString().trim(), stderr: result.stderr.toString().trim() };
}

function makeRepo(repo: string, files: Record<string, string>): void {
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q']);
  for (const [name, content] of Object.entries(files)) {
    const target = join(repo, name);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content);
  }
  git(repo, ['add', '.']);
  git(repo, ['-c', 'user.email=eval@example.test', '-c', 'user.name=eval', 'commit', '-qm', 'init']);
}

function ticks(path: string): number {
  if (!existsSync(path)) return 0;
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

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await sleep(25);
  }
}

function psLines(pids: number[]): string {
  if (pids.length === 0) return '';
  return Bun.spawnSync(['ps', '-o', 'pid,ppid,pgid,stat,cmd', '-p', pids.join(',')], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim();
}

interface ToolResult { output: string; isError?: boolean }
interface Tool { execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<ToolResult> }

function synthetic(root: string, name: string, agentSource: string, options: { env?: Record<string, string>; runtimeFiles?: Record<string, string> } = {}) {
  const dir = join(root, name);
  const data = join(dir, 'data');
  const work = join(dir, 'work');
  mkdirSync(data, { recursive: true });
  makeRepo(work, { 'log.txt': 'line0\n' });
  const log = join(work, 'log.txt');
  const pids = join(work, 'pids.txt');
  writeFileSync(join(data, 'acp.json'), JSON.stringify({
    allowedWorkspaces: [work],
    maxConcurrent: 2,
    agents: {
      fake: {
        command: process.execPath,
        args: ['-e', agentSource],
        env: { LOG: log, PIDS: pids, ...(options.env ?? {}) },
        ...(options.runtimeFiles ? { runtimeFiles: options.runtimeFiles } : {}),
      },
    },
  }));
  const tools: Tool[] = [];
  acpPlugin({ dataDir: data, workspace: work }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
  return { dir, data, work, log, pids, tool: tools[0]!, approvals: new AcpApprovalLedger(data), run: (args: Record<string, unknown>) => tools[0]!.execute({ args: { agent: 'fake', timeoutMs: 15_000, ...args } }) };
}

async function approvedWrite(s: ReturnType<typeof synthetic>, args: Record<string, unknown>): Promise<string> {
  const asked = await s.run(args);
  const match = /request (acp-[a-f0-9]+)/u.exec(asked.output);
  if (!match) throw new Error(`missing approval request in ${asked.output}`);
  const approved = s.approvals.approve(match[1]!, 'owner');
  if (!approved.ok) throw new Error(`approval failed: ${approved.reason}`);
  return match[1]!;
}

const WRITE_AGENT = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){const envelope=JSON.parse(m.params.prompt[0].text);setTimeout(()=>{if(envelope.allowWrites===true)fs.appendFileSync(process.env.LOG,'tick\\n');console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done from fake'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn',usage:{inputTokens:3,outputTokens:2}}}));},120);}});`;
const PROBE_AGENT = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'probe-ok'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
const CRASH_AGENT = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.appendFileSync(process.env.LOG,'tick\\n');process.exit(7);}});`;
const HANG_AGENT = `const fs=require('node:fs');const {spawn}=require('node:child_process');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.appendFileSync(process.env.LOG,'tick\\n');const child=spawn('sleep',['30'],{stdio:'ignore'});fs.writeFileSync(process.env.PIDS,process.pid+' '+child.pid+'\\n');}});`;
const ORPHAN_AGENT = `const fs=require('node:fs');const {spawn}=require('node:child_process');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.appendFileSync(process.env.LOG,'tick\\n');const child=spawn('sleep',['30'],{stdio:'ignore'});fs.writeFileSync(process.env.PIDS,process.pid+' '+child.pid+'\\n');setTimeout(()=>{console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done with child'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));},150);}});`;
const ENV_AGENT = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){const probe={openai:process.env.OPENAI_API_KEY??null,gh:process.env.GH_TOKEN??null,mg:process.env.MG_API_KEY??null,config:process.env.CONFIG_ENV??null,home:process.env.HOME??null};console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ENVPROBE:'+JSON.stringify(probe)}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;

async function concurrentSameKey(root: string): Promise<Record<string, unknown>> {
  const s = synthetic(root, 'concurrent', WRITE_AGENT);
  const base = { task: 'append tick', workdir: s.work, allowWrites: true, idempotencyKey: 'eval-concurrent' };
  const approvalId = await approvedWrite(s, base);
  const results = await Promise.all([1, 2, 3, 4].map(() => s.run({ ...base, approvalId })));
  const taskId = /task=(acp-task-[a-f0-9]+)/u.exec(results[0]!.output)?.[1] ?? '';
  const cached = await s.run({ ...base, approvalId });
  const tasks = new AcpTaskLedger(s.data).list().tasks;
  const mode = statSync(join(s.data, 'acp-tasks.json')).mode & 0o777;
  const pass = results.every((result) => result.isError === false && result.output.includes('verification=accepted'))
    && results.every((result) => result.output === results[0]!.output)
    && ticks(s.log) === 1
    && tasks.length === 1
    && tasks[0]!.id === taskId
    && tasks[0]!.status === 'succeeded'
    && s.approvals.list().approvals.filter((entry) => entry.status === 'consumed').length === 1
    && cached.isError === false
    && cached.output.includes(`delegate_acp cached: eval-concurrent, task=${taskId}, status=succeeded`)
    && mode === 0o600;
  return { pass, taskId, ticks: ticks(s.log), tasks: tasks.length, taskStatus: tasks[0]?.status, ledgerMode: mode.toString(8), allOutputsSame: results.every((result) => result.output === results[0]!.output), cachedMarker: cached.output.slice(-180) };
}

async function requestBinding(root: string): Promise<Record<string, unknown>> {
  const read = synthetic(root, 'binding-read', PROBE_AGENT);
  const base = { task: 'read report', idempotencyKey: 'eval-binding', resultFormat: 'focused', deadlineAt: '2026-12-30T00:00:00Z' };
  const first = await read.run(base);
  const changedFormat = await read.run({ ...base, resultFormat: 'detailed' });
  const changedDeadline = await read.run({ ...base, deadlineAt: '2026-12-31T00:00:00Z' });
  const invalidDeadline = await read.run({ ...base, idempotencyKey: 'eval-invalid-deadline', deadlineAt: '明天之前，密码是合成的 123456' });
  const readTasks = new AcpTaskLedger(read.data).list().tasks;
  const write = synthetic(root, 'binding-write', WRITE_AGENT);
  const writeBase = { task: 'write report', workdir: write.work, allowWrites: true, resultFormat: 'focused', deadlineAt: '2026-12-30T00:00:00Z' };
  const approvalId = await approvedWrite(write, writeBase);
  const scope = write.approvals.get(approvalId)?.scope;
  const writeChangedFormat = await write.run({ ...writeBase, approvalId, resultFormat: 'detailed' });
  const writeChangedDeadline = await write.run({ ...writeBase, approvalId, deadlineAt: '2026-12-31T00:00:00Z' });
  const writeOk = await write.run({ ...writeBase, approvalId });
  const pass = first.isError === false
    && changedFormat.isError === true && changedFormat.output.includes('acp_idempotency_conflict')
    && changedDeadline.isError === true && changedDeadline.output.includes('acp_idempotency_conflict')
    && invalidDeadline.isError === true && invalidDeadline.output.includes('invalid_deadline_at')
    && readTasks.length === 1 && readTasks[0]!.scope.resultFormat === 'focused' && readTasks[0]!.scope.deadlineAt === '2026-12-30T00:00:00.000Z'
    && scope?.resultFormat === 'focused' && scope?.deadlineAt === '2026-12-30T00:00:00.000Z'
    && writeChangedFormat.isError === true && writeChangedFormat.output.includes('approval_request_mismatch')
    && writeChangedDeadline.isError === true && writeChangedDeadline.output.includes('approval_request_mismatch')
    && writeOk.isError === false && ticks(write.log) === 1
    && write.approvals.get(approvalId)?.status === 'consumed';
  return {
    pass,
    firstError: first.isError === true,
    formatConflict: changedFormat.output,
    deadlineConflict: changedDeadline.output,
    invalidDeadline: invalidDeadline.output,
    readTaskCount: readTasks.length,
    readTaskScope: { resultFormat: readTasks[0]?.scope.resultFormat, deadlineAt: readTasks[0]?.scope.deadlineAt },
    approvalScope: { resultFormat: scope?.resultFormat, deadlineAt: scope?.deadlineAt },
    writeChangedFormat: writeChangedFormat.output,
    writeChangedDeadline: writeChangedDeadline.output,
    writeTicks: ticks(write.log),
    writeApprovalStatus: write.approvals.get(approvalId)?.status,
  };
}

async function partialWrite(root: string): Promise<Record<string, unknown>> {
  const s = synthetic(root, 'partial', CRASH_AGENT);
  const args = { task: 'append tick', workdir: s.work, allowWrites: true, idempotencyKey: 'eval-partial' };
  const approvalId = await approvedWrite(s, args);
  const crashed = await s.run({ ...args, approvalId });
  const task = new AcpTaskLedger(s.data).list().tasks[0]!;
  const retry = await s.run(args);
  const reviewed = new AcpTaskLedger(s.data).reviewed(task.id, 'owner');
  const afterReview = await s.run(args);
  const presented = formatAcpTaskRecord(task);
  const pass = crashed.isError === true
    && crashed.output.includes('delegate_acp_needs_review')
    && crashed.output.includes('partialWrite=true')
    && crashed.output.includes('acp_exited_7')
    && crashed.output.includes(`/approvals acp reviewed ${task.id}`)
    && task.status === 'needs_review' && task.partialWrite === true
    && ticks(s.log) === 1
    && retry.isError === true && retry.output.includes('delegate_acp_needs_review') && retry.output.includes(`task=${task.id}`)
    && reviewed.ok === true && reviewed.task.status === 'reviewed'
    && afterReview.isError === true
    && ticks(s.log) === 1
    && presented.includes('needs_review') && presented.includes('partialWrite=true') && presented.includes(`/approvals acp reviewed ${task.id}`);
  return { pass, taskId: task.id, taskStatus: task.status, partialWrite: task.partialWrite, ticks: ticks(s.log), crashedOutput: crashed.output.slice(0, 500), retryOutput: retry.output.slice(0, 500), reviewedStatus: reviewed.ok ? reviewed.task.status : null, afterReviewOutput: afterReview.output.slice(0, 400), presented };
}

async function normalOrphans(root: string): Promise<Record<string, unknown>> {
  const s = synthetic(root, 'orphans', ORPHAN_AGENT);
  const args = { task: 'append tick', workdir: s.work, allowWrites: true, idempotencyKey: 'eval-orphans' };
  const approvalId = await approvedWrite(s, args);
  const result = await s.run({ ...args, approvalId });
  const pids = existsSync(s.pids) ? readFileSync(s.pids, 'utf8').trim().split(/\s+/u).map(Number).filter((pid) => Number.isInteger(pid) && pid > 0) : [];
  await waitFor(() => pids.every((pid) => !live(pid)), 3_000);
  const psAfter = psLines(pids);
  const pass = result.isError === false
    && result.output.includes('done with child')
    && result.output.includes('verification=accepted')
    && ticks(s.log) === 1
    && pids.length === 2
    && pids.every((pid) => !live(pid));
  return { pass, resultError: result.isError === true, pids, liveness: Object.fromEntries(pids.map((pid) => [pid, live(pid)])), psAfter, ticks: ticks(s.log), output: result.output.slice(0, 400) };
}

async function restartAndOrphans(root: string): Promise<Record<string, unknown>> {
  const s = synthetic(root, 'restart', HANG_AGENT);
  const hostFile = join(s.dir, 'host.ts');
  const acpPath = resolve(ROOT, 'shell/src/plugins/acp.ts');
  const approvalPath = resolve(ROOT, 'shell/src/acp-approval.ts');
  writeFileSync(hostFile, `import { acpPlugin } from ${JSON.stringify(acpPath)};\nimport { AcpApprovalLedger } from ${JSON.stringify(approvalPath)};\nconst [data, repo] = process.argv.slice(2);\nconst tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];\nacpPlugin({ dataDir: data, workspace: repo }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);\nconst args = { agent: 'fake', task: 'append tick', workdir: repo, allowWrites: true, idempotencyKey: 'eval-restart', timeoutMs: 60000 };\nconst asked = await tools[0]!.execute({ args });\nconst match = /request (acp-[a-f0-9]+)/u.exec(asked.output);\nif (!match) { console.error(asked.output); process.exit(2); }\nconst approved = new AcpApprovalLedger(data).approve(match[1]!, 'owner');\nif (!approved.ok) { console.error(approved.reason); process.exit(3); }\nconst result = await tools[0]!.execute({ args: { ...args, approvalId: match[1]! } });\nconsole.log(JSON.stringify(result));\n`);
  const host = Bun.spawn({ cmd: [process.execPath, 'run', hostFile, s.data, s.work], cwd: s.dir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const logs: string[] = [];
  let pids: number[] = [];
  try {
    await waitFor(() => existsSync(s.pids) && ticks(s.log) === 1);
    pids = readFileSync(s.pids, 'utf8').trim().split(/\s+/u).map(Number).filter((pid) => Number.isInteger(pid) && pid > 0);
    const beforePs = psLines(pids);
    const runningBeforeKill = new AcpTaskLedger(s.data).list().tasks[0]?.status;
    logs.push('BEFORE KILL ps:', beforePs, `ledger status: ${runningBeforeKill}`, '');
    process.kill(host.pid, 'SIGKILL');
    await host.exited;
    await waitFor(() => pids.every((pid) => !live(pid)), 3_000);
    const afterPs = psLines(pids);
    logs.push('AFTER SIGKILL ps:', afterPs || '(no matching processes)', '');
    const tools: Tool[] = [];
    acpPlugin({ dataDir: s.data, workspace: s.work }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
    const ledger = new AcpTaskLedger(s.data);
    const reconciled = ledger.list().tasks[0]!;
    const retry = await tools[0]!.execute({ args: { agent: 'fake', task: 'append tick', workdir: s.work, allowWrites: true, idempotencyKey: 'eval-restart', timeoutMs: 60_000 } });
    const reviewed = ledger.reviewed(reconciled.id, 'owner');
    const afterReview = await tools[0]!.execute({ args: { agent: 'fake', task: 'append tick', workdir: s.work, allowWrites: true, idempotencyKey: 'eval-restart', timeoutMs: 60_000 } });
    logs.push('RETRY after restart:', retry.output, '', 'REVIEWED status:', reviewed.ok ? reviewed.task.status : 'failed', '', 'RETRY after review:', afterReview.output, '');
    const pass = runningBeforeKill === 'running'
      && pids.length === 2
      && pids.every((pid) => !live(pid))
      && reconciled.status === 'needs_review'
      && reconciled.reason === 'host_restarted_mid_task'
      && reconciled.partialWrite === true
      && existsSync(reconciled.runtimeDir) === false
      && retry.isError === true
      && retry.output.includes('delegate_acp_needs_review')
      && retry.output.includes(`task=${reconciled.id}`)
      && retry.output.includes('partialWrite=true')
      && ticks(s.log) === 1
      && reviewed.ok === true
      && afterReview.isError === true
      && ticks(s.log) === 1;
    return { pass, hostPid: host.pid, pids, liveness: Object.fromEntries(pids.map((pid) => [pid, live(pid)])), runningBeforeKill, beforePs, afterPs, reconciled: { id: reconciled.id, status: reconciled.status, reason: reconciled.reason, partialWrite: reconciled.partialWrite, runtimeExists: existsSync(reconciled.runtimeDir) }, retryOutput: retry.output, reviewedStatus: reviewed.ok ? reviewed.task.status : null, afterReviewOutput: afterReview.output, ticks: ticks(s.log), logs };
  } finally {
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    try { process.kill(host.pid, 'SIGKILL'); } catch {}
  }
}

async function networkBeyondTcp(root: string): Promise<Record<string, unknown>> {
  const s = synthetic(root, 'network', WRITE_AGENT);
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
  try {
    const probe = `import { dlopen, FFIType } from 'bun:ffi';
import net from 'node:net';
import dgram from 'node:dgram';
const libc = dlopen('libc.so.6', { socket: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 }, close: { args: [FFIType.i32], returns: FFIType.i32 } });
const sock = (domain, type) => { const fd = libc.symbols.socket(domain, type, 0); if (fd >= 0) { libc.symbols.close(fd); return { ok: true }; } return { ok: false }; };
const tcp = await new Promise((resolve) => { const socket = net.connect(${server.port}, '127.0.0.1'); socket.on('connect', () => { socket.destroy(); resolve({ ok: true }); }); socket.on('error', (error) => resolve({ ok: false, code: error.code ?? String(error) })); });
const udp = await new Promise((resolve) => { try { const socket = dgram.createSocket('udp4'); socket.on('error', (error) => { socket.close(); resolve({ ok: false, code: error.code ?? String(error) }); }); socket.bind(0, '127.0.0.1', () => { socket.close(); resolve({ ok: true }); }); } catch (error) { resolve({ ok: false, code: error.code ?? String(error) }); } });
const result = { tcp, udp, raw: sock(2, 3), packet: sock(17, 3), netlink: sock(16, 3), inet6: sock(10, 2), unix: sock(1, 1) };
console.log('NETPROBE:' + JSON.stringify(result));
`;
    writeFileSync(join(s.work, 'net-probe.js'), probe);
    git(s.work, ['add', '.']);
    git(s.work, ['-c', 'user.email=eval@example.test', '-c', 'user.name=eval', 'commit', '-qm', 'probe']);
    const args = { task: 'append tick', workdir: s.work, allowWrites: true, verifyCommand: 'bun net-probe.js', idempotencyKey: 'eval-network' };
    const approvalId = await approvedWrite(s, args);
    const result = await s.run({ ...args, approvalId });
    const match = /NETPROBE:(\{[^\n]*\})/u.exec(result.output);
    const data = match ? JSON.parse(match[1]!) as { tcp: { ok: boolean; code?: string }; udp: { ok: boolean; code?: string }; raw: { ok: boolean }; packet: { ok: boolean }; netlink: { ok: boolean }; inet6: { ok: boolean }; unix: { ok: boolean } } : null;
    const pass = result.isError === false
      && result.output.includes('verification=accepted')
      && data !== null
      && data.tcp.ok === false && data.udp.ok === false
      && data.raw.ok === false && data.packet.ok === false && data.netlink.ok === false && data.inet6.ok === false
      && data.unix.ok === true;
    return { pass, resultError: result.isError === true, probe: data, verificationLine: /\[delegate_acp fake:[^\]]+\]/u.exec(result.output)?.[0] ?? '' };
  } finally {
    server.stop(true);
  }
}

async function envMinimization(root: string): Promise<Record<string, unknown>> {
  const s = synthetic(root, 'env', ENV_AGENT, { env: { CONFIG_ENV: 'explicit' } });
  const previous = { openai: process.env.OPENAI_API_KEY, gh: process.env.GH_TOKEN, mg: process.env.MG_API_KEY };
  process.env.OPENAI_API_KEY = 'host-openai-secret';
  process.env.GH_TOKEN = 'host-gh-secret';
  process.env.MG_API_KEY = 'host-mg-secret';
  try {
    const result = await s.run({ task: 'env probe' });
    const match = /ENVPROBE:(\{[^\n]*\})/u.exec(result.output);
    const probe = match ? JSON.parse(match[1]!) as { openai: string | null; gh: string | null; mg: string | null; config: string | null; home: string } : null;
    const pass = result.isError === false
      && probe !== null
      && probe.openai === null && probe.gh === null && probe.mg === null
      && probe.config === 'explicit'
      && probe.home.includes('.cog-acp-runtime-')
      && probe.home !== process.env.HOME;
    return { pass, resultError: result.isError === true, probe, hostHomeMatched: probe?.home === process.env.HOME };
  } finally {
    if (previous.openai === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous.openai;
    if (previous.gh === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = previous.gh;
    if (previous.mg === undefined) delete process.env.MG_API_KEY; else process.env.MG_API_KEY = previous.mg;
  }
}

async function realOmp(root: string): Promise<Record<string, unknown>> {
  const dir = join(root, 'real-omp');
  const data = join(dir, 'data');
  const readRepo = join(dir, 'read-repo');
  const writeRepo = join(dir, 'write-repo');
  mkdirSync(data, { recursive: true });
  makeRepo(readRepo, {
    'docs/plan.md': '# 项目计划\n- 交付日期：2026-03-10\n- 预算：12000 元\n',
    'docs/budget.md': '# 预算说明\n- 交付日期：2026-03-12\n- 预算：15000 元\n',
    'docs/timeline.md': '# 时间线\n- 交付日期：2026-03-10\n- 预算：15000 元\n',
  });
  makeRepo(writeRepo, {
    'package.json': '{"name":"calc-demo","type":"module","scripts":{"test":"node test/calc.test.mjs"}}\n',
    'src/calc.mjs': 'export function add(a, b) {\n  return a - b;\n}\nexport function total(items) {\n  return items.reduce((sum, item) => add(sum, item), 0);\n}\n',
    'test/calc.test.mjs': "import assert from 'node:assert/strict';\nimport { add, total } from '../src/calc.mjs';\nassert.equal(add(2, 3), 5);\nassert.equal(total([10, 20, 30]), 60);\nconsole.log('tests passed: 2');\n",
  });
  const ompPath = Bun.which('omp') ?? 'omp';
  const ompVersion = Bun.spawnSync([ompPath, '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim();
  const runtimeFiles = {
    'agent/config.yml': `modelRoles:\n  default: ${OMP_MODEL}\n`,
    'agent/models.yml': `providers:\n  mg:\n    baseUrl: ${OMP_BASE_URL}\n    api: openai-completions\n    apiKey: magpie\n    authHeader: true\n    discovery:\n      type: openai-models-list\n`,
  };
  const acpConfig = { allowedWorkspaces: [readRepo, writeRepo], maxConcurrent: 2, agents: { omp: { command: ompPath, args: ['acp'], runtimeFiles } } };
  writeFileSync(join(data, 'acp.json'), JSON.stringify(acpConfig));
  const tools: Tool[] = [];
  acpPlugin({ dataDir: data, workspace: readRepo }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
  const approvals = new AcpApprovalLedger(data);
  const readStarted = Date.now();
  const readResult = await tools[0]!.execute({ args: { agent: 'omp', task: `只读核对 ${readRepo}/docs 下三份文档里的交付日期和预算差异，列出行号证据，不要修改文件。`, workdir: readRepo, idempotencyKey: 'eval-omp-read', timeoutMs: 90_000 } });
  const readElapsed = Date.now() - readStarted;
  const readStatus = git(readRepo, ['status', '--porcelain']).stdout;
  const readLeftovers = readdirSync(readRepo).filter((entry) => entry.startsWith('.cog-acp-runtime-'));
  const readOk = readResult.isError === false
    && /2026-03-10|03-10/u.test(readResult.output)
    && /2026-03-12|03-12/u.test(readResult.output)
    && readResult.output.includes('12000') && readResult.output.includes('15000')
    && readResult.output.includes('verification=accepted')
    && readStatus === '' && readLeftovers.length === 0;
  const writeBase = { agent: 'omp', task: `请修复 ${writeRepo}/src/calc.mjs 里的计算错误，让 test/calc.test.mjs 通过；只允许修改 src/calc.mjs 并运行测试。`, goal: '修复 calc', fences: ['only modify src/calc.mjs'], workdir: writeRepo, allowWrites: true, allowPermissions: true, verifyCommand: 'bun test/calc.test.mjs', idempotencyKey: 'eval-omp-write', timeoutMs: 90_000 };
  const asked = await tools[0]!.execute({ args: writeBase });
  const approvalId = /request (acp-[a-f0-9]+)/u.exec(asked.output)?.[1];
  const approved = approvalId ? approvals.approve(approvalId, 'owner') : { ok: false as const, reason: 'missing_approval_id' };
  const writeStarted = Date.now();
  const writeResult = approved.ok ? await tools[0]!.execute({ args: { ...writeBase, approvalId } }) : { output: asked.output, isError: true };
  const writeElapsed = Date.now() - writeStarted;
  const status = git(writeRepo, ['status', '--porcelain']).stdout;
  const changedFiles = git(writeRepo, ['diff', '--name-only']).stdout.split('\n').filter(Boolean);
  const diff = git(writeRepo, ['diff']).stdout;
  const testRun = Bun.spawnSync(['bun', 'test/calc.test.mjs'], { cwd: writeRepo, stdout: 'pipe', stderr: 'pipe' });
  const writeLeftovers = readdirSync(writeRepo).filter((entry) => entry.startsWith('.cog-acp-runtime-'));
  const taskRecords = new AcpTaskLedger(data).list().tasks;
  const agentConfig = acpConfig.agents.omp as { env?: Record<string, string> };
  const writeOk = writeResult.isError === false
    && writeResult.output.includes('verification=accepted')
    && changedFiles.length === 1 && changedFiles[0] === 'src/calc.mjs'
    && diff.includes('-  return a - b;') && diff.includes('+  return a + b;')
    && testRun.exitCode === 0
    && status === 'M src/calc.mjs'
    && writeLeftovers.length === 0
    && taskRecords.length === 2
    && taskRecords.every((task) => task.status === 'succeeded')
    && agentConfig.env === undefined
    && readOk;
  return {
    pass: writeOk,
    ompVersion,
    ompPath,
    model: OMP_MODEL,
    baseUrl: OMP_BASE_URL,
    agentConfigEnvAbsent: agentConfig.env === undefined,
    configEnvKeys: agentConfig.env ? Object.keys(agentConfig.env) : [],
    runtimeFiles: Object.keys(runtimeFiles),
    read: { pass: readOk, elapsedMs: readElapsed, status: readStatus, leftovers: readLeftovers, output: readResult.output.slice(0, 1200) },
    write: { pass: writeOk, elapsedMs: writeElapsed, status, changedFiles, diff: diff.slice(0, 800), testExit: testRun.exitCode, testOutput: (testRun.stdout.toString() + testRun.stderr.toString()).trim().slice(0, 300), leftovers: writeLeftovers, output: (approved.ok ? writeResult.output : asked.output).slice(0, 1600) },
    taskStatuses: taskRecords.map((task) => ({ id: task.id, status: task.status, key: task.idempotencyKey, runtimeExists: existsSync(task.runtimeDir) })),
  };
}

async function main(): Promise<void> {
  const gitHead = git(ROOT, ['rev-parse', 'HEAD']).stdout;
  const platform = `${process.platform}-${process.arch}`;
  const root = mkdtempSync(join(tmpdir(), 'acp-idempotency-eval-'));
  mkdirSync(LOGS, { recursive: true });
  const probes: Record<string, Record<string, unknown>> = {};
  try {
    probes.concurrentSameKey = await concurrentSameKey(root);
    probes.requestBinding = await requestBinding(root);
    probes.partialWriteReview = await partialWrite(root);
    probes.orphanCleanupNormalEnd = await normalOrphans(root);
    probes.restartNoReplayAndOrphans = await restartAndOrphans(root);
    probes.landlockBeyondTcp = await networkBeyondTcp(root);
    probes.agentEnvCredentialMinimization = await envMinimization(root);
    if (!skipReal) probes.realOmpSandboxLoop = await realOmp(root);
    else probes.realOmpSandboxLoop = { pass: false, skipped: true };
    const restart = probes.restartNoReplayAndOrphans as { logs?: string[] };
    if (restart.logs) writeFileSync(join(LOGS, 'restart-orphans.txt'), `${restart.logs.join('\n')}\n`);
    const real = probes.realOmpSandboxLoop as { read?: { output: string }; write?: { output: string } };
    if (real.read) writeFileSync(join(LOGS, 'real-omp-read.txt'), `${real.read.output}\n`);
    if (real.write) writeFileSync(join(LOGS, 'real-omp-write.txt'), `${real.write.output}\n`);
    const report = {
      generatedAt: new Date().toISOString(),
      gitHead,
      platform,
      probes,
      summary: { total: Object.keys(probes).length, passed: Object.values(probes).filter((probe) => probe.pass === true).length },
    };
    writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(report.summary)}\n`);
    if (report.summary.passed !== report.summary.total) process.exitCode = 1;
  } finally {
    if (!keep) rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
