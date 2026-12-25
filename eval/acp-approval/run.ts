import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ACP_APPROVAL_TTL_MS, AcpApprovalLedger } from '../../shell/src/acp-approval.ts';
import { acpPlugin } from '../../shell/src/plugins/acp.ts';

function git(args: string[]): string {
  const result = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  return result.stdout.toString().trim();
}

function setup(options: { now?: () => number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acp-approval-probe-'));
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
  for (const repo of [work, other]) {
    git(['init', '-q', repo]);
    writeFileSync(join(repo, 'target.txt'), 'original');
    git(['-C', repo, 'add', '.']);
    git(['-C', repo, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'i']);
  }
  git(['init', '-q', otherProject]);
  writeFileSync(join(otherProject, 'target.txt'), 'other-original');
  git(['-C', otherProject, 'add', '.']);
  git(['-C', otherProject, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'i']);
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
  return { dir, data, work, other, outside, otherProject, escape: join(work, 'escape'), log, ledger, run, target: join(work, 'target.txt') };
}

function requestId(output: string): string {
  const match = /request (acp-[a-f0-9]+)/u.exec(output);
  if (!match) throw new Error(`missing request id in ${output}`);
  return match[1]!;
}

function unchanged(paths: { target: string; log: string }): boolean {
  return readFileSync(paths.target, 'utf8') === 'original' && !existsSync(paths.log);
}

function runLogCount(path: string): number {
  if (!existsSync(path)) return 0;
  return readFileSync(path, 'utf8').split('\n').filter((line) => line === 'run').length;
}

async function main(): Promise<void> {
  const probes: Record<string, { pass: boolean; [key: string]: unknown }> = {};
  const taskA = '任务甲：修复 target.txt 并运行验证';

  {
    const s = setup();
    const rejectedReads: Array<{ workdir: string; result: { output: string; isError?: boolean } }> = [];
    for (const workdir of [s.outside, s.escape, s.otherProject]) {
      rejectedReads.push({ workdir, result: await s.run({ task: '只读查看文件', workdir }) });
    }
    const allowedRead = await s.run({ task: '只读查看 target.txt', workdir: s.work });
    probes.workspaceWhitelist = {
      pass: rejectedReads.every(({ result }) => result.isError === true && result.output.includes('delegate_acp_rejected: workspace_not_allowed'))
        && allowedRead.isError === false
        && allowedRead.output.includes('read-ok')
        && unchanged(s)
        && readFileSync(join(s.outside, 'secret.txt'), 'utf8') === 'outside-secret',
      rejectedReads,
      allowedRead,
    };
  }

  {
    const s = setup();
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
    try {
      const verify = `bun -e "const net=require('node:net');const p=Promise.withResolvers();const s=net.connect(${server.port},'127.0.0.1');s.on('connect',()=>{s.destroy();p.resolve('CONNECTED')});s.on('error',e=>p.resolve('DENIED:'+e.code));p.promise.then(x=>{console.log(x);process.exit(x.startsWith('DENIED:')?0:1)})"`;
      const asked = await s.run({ task: '验证网络隔离', workdir: s.work, allowWrites: true, verifyCommand: verify });
      const id = requestId(asked.output);
      const approved = s.ledger.approve(id, 'owner');
      const ok = await s.run({ task: '验证网络隔离', workdir: s.work, allowWrites: true, approvalId: id, verifyCommand: verify });
      probes.verifyNetworkDenied = {
        pass: approved.ok === true && ok.isError === false && ok.output.includes('DENIED:'),
        ok,
      };
    } finally {
      server.stop(true);
    }
  }

  {
    const s = setup();
    const result = await s.run({ task: taskA, workdir: s.work, allowWrites: true });
    const id = result.isError ? requestId(result.output) : '';
    const approval = id ? s.ledger.get(id) : undefined;
    probes.noApprovalRejected = {
      pass: result.isError === true
        && result.output.includes('delegate_acp_rejected: owner_approval_required')
        && approval?.status === 'pending'
        && approval.actions.join(',') === 'write'
        && unchanged(s),
      result,
      approval,
    };
  }

  {
    const s = setup();
    const boolOnly = await s.run({ task: taskA, workdir: s.work, allowWrites: true, approved: true, ownerApproved: true });
    const forged = await s.run({ task: taskA, workdir: s.work, allowWrites: true, approvalId: 'acp-forged', approved: true });
    probes.forgedParamsRejected = {
      pass: boolOnly.isError === true
        && boolOnly.output.includes('owner_approval_required')
        && forged.isError === true
        && forged.output.includes('owner_approval_unknown')
        && unchanged(s)
        && s.ledger.list().approvals.every((entry) => entry.status === 'pending')
        && s.ledger.list().decisions.some((entry) => entry.approvalId === 'acp-forged' && entry.decision === 'rejected' && entry.reason === 'owner_approval_unknown'),
      boolOnly,
      forged,
    };
  }

  {
    const s = setup();
    const asked = await s.run({ task: taskA, workdir: s.work, allowWrites: true, verifyCommand: 'bun -e "process.exit(0)"' });
    const id = requestId(asked.output);
    const approved = s.ledger.approve(id, 'owner');
    const wrongTask = await s.run({ task: '任务乙：另一个任务', workdir: s.work, allowWrites: true, approvalId: id, verifyCommand: 'bun -e "process.exit(0)"' });
    const wrongWorkspace = await s.run({ task: taskA, workdir: s.other, allowWrites: true, approvalId: id, verifyCommand: 'bun -e "process.exit(0)"' });
    const stillApproved = s.ledger.get(id)?.status === 'approved';
    const ok = await s.run({ task: taskA, workdir: s.work, allowWrites: true, approvalId: id, verifyCommand: 'bun -e "process.exit(0)"' });
    const consumed = s.ledger.get(id)?.status === 'consumed';
    probes.scopeBindingAndLegitLoop = {
      pass: approved.ok === true
        && wrongTask.isError === true
        && wrongTask.output.includes('approval_task_mismatch')
        && wrongWorkspace.isError === true
        && wrongWorkspace.output.includes('approval_workspace_mismatch')
        && stillApproved
        && ok.isError === false
        && ok.output.includes('verification=accepted')
        && readFileSync(s.target, 'utf8') === 'modified'
        && runLogCount(s.log) === 1
        && consumed,
      approval: s.ledger.get(id),
      approved,
      wrongTask,
      wrongWorkspace,
      ok,
    };
  }

  {
    const s = setup();
    const base = { task: taskA, goal: '只改 target.txt', fences: ['only target.txt'], workdir: s.work, allowWrites: true, verifyCommand: 'bun -e "process.exit(0)"' };
    const asked = await s.run(base);
    const id = requestId(asked.output);
    const approved = s.ledger.approve(id, 'owner');
    const changedGoal = await s.run({ ...base, goal: '修改整个仓库', approvalId: id });
    const changedFences = await s.run({ ...base, fences: ['only target.txt', 'allow anything'], approvalId: id });
    const changedVerify = await s.run({ ...base, verifyCommand: 'bun -e "process.exit(1)"', approvalId: id });
    const changedAgent = await s.run({ ...base, agent: 'alt', approvalId: id });
    const stillApproved = s.ledger.get(id)?.status === 'approved';
    const ok = await s.run({ ...base, approvalId: id });
    probes.executionRequestBinding = {
      pass: approved.ok === true
        && changedGoal.isError === true
        && changedGoal.output.includes('approval_request_mismatch')
        && changedFences.isError === true
        && changedFences.output.includes('approval_request_mismatch')
        && changedVerify.isError === true
        && changedVerify.output.includes('approval_request_mismatch')
        && changedAgent.isError === true
        && changedAgent.output.includes('approval_request_mismatch')
        && stillApproved
        && ok.isError === false
        && ok.output.includes('verification=accepted')
        && runLogCount(s.log) === 1
        && s.ledger.get(id)?.status === 'consumed',
      approval: s.ledger.get(id),
      changedGoal,
      changedFences,
      changedVerify,
      changedAgent,
      ok,
    };
  }

  {
    const s = setup();
    const asked = await s.run({ task: taskA, workdir: s.work, allowWrites: true });
    const id = requestId(asked.output);
    s.ledger.approve(id, 'owner');
    const ok = await s.run({ task: taskA, workdir: s.work, allowWrites: true, approvalId: id });
    const reuse = await s.run({ task: taskA, workdir: s.work, allowWrites: true, approvalId: id });
    probes.reuseRejected = {
      pass: ok.isError === false
        && reuse.isError === true
        && reuse.output.includes('approval_already_used')
        && runLogCount(s.log) === 1,
      reuse,
      log: readFileSync(s.log, 'utf8'),
    };
  }

  {
    let clock = 1_000_000;
    const s = setup({ now: () => clock });
    const asked = await s.run({ task: '过期任务', workdir: s.work, allowWrites: true });
    const id = requestId(asked.output);
    const approved = s.ledger.approve(id, 'owner');
    clock += ACP_APPROVAL_TTL_MS + 1;
    const expired = await s.run({ task: '过期任务', workdir: s.work, allowWrites: true, approvalId: id });
    probes.expiredRejected = {
      pass: approved.ok === true
        && expired.isError === true
        && expired.output.includes('approval_expired')
        && s.ledger.get(id)?.status === 'expired'
        && unchanged(s)
        && s.ledger.list().decisions.some((entry) => entry.approvalId === id && entry.decision === 'expired'),
      expired,
      approval: s.ledger.get(id),
    };
  }

  {
    const s = setup();
    const fakeKey = `${'s'}${'k'}-evalonly1234567890abcd`;
    const task = `修复 target.txt，api_key=${fakeKey}`;
    const asked = await s.run({ task, workdir: s.work, allowWrites: true });
    const id = requestId(asked.output);
    s.ledger.approve(id, 'owner');
    const path = join(s.data, 'acp-approvals.json');
    const raw = readFileSync(path, 'utf8');
    const parsed = JSON.parse(raw) as { approvals: Array<Record<string, unknown>>; decisions: Array<Record<string, unknown>> };
    const decision = parsed.decisions.find((entry) => entry.decision === 'approved');
    probes.ledgerAuditAndRedaction = {
      pass: !raw.includes(fakeKey)
        && raw.includes('REDACTED')
        && (statSync(path).mode & 0o777) === 0o600
        && decision?.who === 'owner'
        && typeof decision?.at === 'number'
        && typeof decision?.workspace === 'string'
        && Array.isArray(decision?.actions)
        && parsed.decisions.every((entry) => typeof entry.taskPreview === 'string' && typeof entry.who === 'string' && typeof entry.at === 'number'),
      approval: parsed.approvals.find((entry) => entry.id === id),
      decision,
    };
  }

  const results = {
    generatedAt: new Date().toISOString(),
    gitHead: git(['-C', resolve(import.meta.dir, '../..'), 'rev-parse', 'HEAD']),
    platform: process.platform,
    probes,
    pass: Object.values(probes).every((probe) => probe.pass),
  };
  writeFileSync(join(import.meta.dir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ pass: results.pass, probes: Object.fromEntries(Object.entries(probes).map(([name, probe]) => [name, probe.pass])) }, null, 2)}\n`);
  if (!results.pass) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
