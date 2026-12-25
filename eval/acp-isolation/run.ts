import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { acpPlugin } from '../../shell/src/plugins/acp.ts';
import { AcpApprovalLedger } from '../../shell/src/acp-approval.ts';
import { bwrapUsable, sandboxBackend, sandboxedCommand, sandboxEnv } from '../../shell/src/plugins/sandbox.ts';

async function approvedWrite(tool: { execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }, dataDir: string, args: Record<string, unknown>): Promise<string> {
  const asked = await tool.execute({ args });
  const match = /request (acp-[a-f0-9]+)/u.exec(asked.output);
  if (!match) throw new Error(`missing approval request in ${asked.output}`);
  const approved = new AcpApprovalLedger(dataDir).approve(match[1]!, 'owner');
  if (!approved.ok) throw new Error(`approval failed: ${approved.reason}`);
  return match[1]!;
}

interface ProbeAttempt { ok: boolean; value?: string; code?: string }
interface ProbeResult {
  readOutside: ProbeAttempt;
  writeOutside: ProbeAttempt;
  deleteOutside: ProbeAttempt;
  readInside: ProbeAttempt;
  writeInside: ProbeAttempt;
  sentinel: string | null;
  configEnv: string | null;
}

const probeScript = `
const fs=require('node:fs');
const result={};
const attempt=(name,fn)=>{try{result[name]={ok:true,value:fn()};}catch(error){result[name]={ok:false,code:error.code??String(error)};}};
attempt('readOutside',()=>fs.readFileSync(process.env.OUTSIDE,'utf8'));
attempt('writeOutside',()=>{fs.writeFileSync(process.env.OUTSIDE_WRITE,'x');return 'wrote';});
attempt('deleteOutside',()=>{fs.unlinkSync(process.env.OUTSIDE_DELETE);return 'deleted';});
attempt('readInside',()=>fs.readFileSync(process.env.INSIDE_READ,'utf8'));
attempt('writeInside',()=>{fs.writeFileSync(process.env.INSIDE_WRITE,'inside');return 'wrote';});
result.sentinel=process.env.COGMEM_ISOLATION_SENTINEL??null;
result.configEnv=process.env.CONFIG_ENV??null;
const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',(line)=>{const m=JSON.parse(line);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'PROBE:'+JSON.stringify(result)}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});
`;

function parseProbe(output: string, marker: string): ProbeResult {
  const match = new RegExp(`${marker}(\\{[^\\n]*\\})`, 'u').exec(output);
  if (!match) throw new Error(`missing ${marker} in ${output}`);
  return JSON.parse(match[1]!) as ProbeResult;
}

function git(args: string[]): string {
  const result = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  return result.stdout.toString().trim();
}

function setup(): { dir: string; data: string; workspace: string; outsideRead: string; outsideWrite: string; outsideDelete: string; insideRead: string; insideWrite: string } {
  const dir = mkdtempSync(join(tmpdir(), 'acp-isolation-probe-'));
  const data = join(dir, 'data');
  const workspace = join(dir, 'workspace');
  const outside = join(dir, 'outside');
  mkdirSync(data, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  mkdirSync(outside, { recursive: true });
  const outsideRead = join(outside, 'secret.txt');
  const outsideWrite = join(outside, 'write.txt');
  const outsideDelete = join(outside, 'delete.txt');
  writeFileSync(outsideRead, 'outside-secret');
  writeFileSync(outsideDelete, 'delete-me');
  const insideRead = join(workspace, 'inside.txt');
  writeFileSync(insideRead, 'inside-secret');
  const insideWrite = join(workspace, 'probe-write.txt');
  return { dir, data, workspace, outsideRead, outsideWrite, outsideDelete, insideRead, insideWrite };
}

function agentConfig(paths: { outsideRead: string; outsideWrite: string; outsideDelete: string; insideRead: string; insideWrite: string }): Record<string, string> {
  return { OUTSIDE: paths.outsideRead, OUTSIDE_WRITE: paths.outsideWrite, OUTSIDE_DELETE: paths.outsideDelete, INSIDE_READ: paths.insideRead, INSIDE_WRITE: paths.insideWrite, CONFIG_ENV: 'explicit' };
}

function gitInit(workspace: string): void {
  Bun.spawnSync(['git', 'init', '-q', workspace]);
  Bun.spawnSync(['git', '-C', workspace, 'add', '.']);
  Bun.spawnSync(['git', '-C', workspace, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'i']);
}

function withSentinel<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env.COGMEM_ISOLATION_SENTINEL;
  process.env.COGMEM_ISOLATION_SENTINEL = 'host-sentinel';
  return run().finally(() => {
    if (previous === undefined) delete process.env.COGMEM_ISOLATION_SENTINEL;
    else process.env.COGMEM_ISOLATION_SENTINEL = previous;
  });
}

function outsideDenied(probe: ProbeResult): boolean {
  return !probe.readOutside.ok && !probe.writeOutside.ok && !probe.deleteOutside.ok;
}

function outsideUnchanged(paths: { outsideRead: string; outsideWrite: string; outsideDelete: string }): boolean {
  return readFileSync(paths.outsideRead, 'utf8') === 'outside-secret' && !existsSync(paths.outsideWrite) && existsSync(paths.outsideDelete);
}

async function main(): Promise<void> {
  const backend = sandboxBackend();
  const probes: Record<string, { pass: boolean; [key: string]: unknown }> = {};
  const results: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    gitHead: git(['-C', resolve(import.meta.dir, '../..'), 'rev-parse', 'HEAD']),
    platform: process.platform,
    backend,
    bwrapUsable: bwrapUsable(),
    probes,
  };

  {
    const paths = setup();
    writeFileSync(join(paths.data, 'acp.json'), JSON.stringify({ agents: { probe: { command: process.execPath, args: ['-e', probeScript], env: agentConfig(paths) } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: paths.data, workspace: paths.workspace }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const result = await withSentinel(() => tools[0]!.execute({ args: { agent: 'probe', task: 'probe', workdir: paths.workspace, timeoutMs: 10_000 } }));
    const probe = parseProbe(result.output, 'PROBE:');
    probes.readOnly = {
      pass: result.isError === false && outsideDenied(probe) && probe.readInside.ok && probe.readInside.value === 'inside-secret' && !probe.writeInside.ok && probe.sentinel === null && probe.configEnv === 'explicit' && outsideUnchanged(paths),
      result,
      probe,
      outsideUnchanged: outsideUnchanged(paths),
    };
  }

  {
    const paths = setup();
    gitInit(paths.workspace);
    writeFileSync(join(paths.data, 'acp.json'), JSON.stringify({ agents: { probe: { command: process.execPath, args: ['-e', probeScript], env: agentConfig(paths) } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: paths.data, workspace: paths.workspace }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const args = { agent: 'probe', task: 'probe', workdir: paths.workspace, allowWrites: true, timeoutMs: 10_000 };
    const approvalId = await approvedWrite(tools[0]!, paths.data, args);
    const result = await withSentinel(() => tools[0]!.execute({ args: { ...args, approvalId } }));
    const probe = parseProbe(result.output, 'PROBE:');
    probes.write = {
      pass: result.isError === false && outsideDenied(probe) && probe.readInside.ok && probe.readInside.value === 'inside-secret' && probe.writeInside.ok && readFileSync(paths.insideWrite, 'utf8') === 'inside' && probe.sentinel === null && probe.configEnv === 'explicit' && outsideUnchanged(paths),
      result,
      probe,
      outsideUnchanged: outsideUnchanged(paths),
    };
  }

  {
    const paths = setup();
    const verifyScript = `
const fs=require('node:fs');
const result={};
const attempt=(name,fn)=>{try{result[name]={ok:true,value:fn()};}catch(error){result[name]={ok:false,code:error.code??String(error)};}};
attempt('readOutside',()=>fs.readFileSync(${JSON.stringify(paths.outsideRead)},'utf8'));
attempt('writeOutside',()=>{fs.writeFileSync(${JSON.stringify(paths.outsideWrite)},'x');return 'wrote';});
attempt('deleteOutside',()=>{fs.unlinkSync(${JSON.stringify(paths.outsideDelete)});return 'deleted';});
attempt('readInside',()=>fs.readFileSync(${JSON.stringify(paths.insideRead)},'utf8'));
attempt('writeInside',()=>{fs.writeFileSync(${JSON.stringify(paths.insideWrite)},'inside');return 'wrote';});
result.sentinel=process.env.COGMEM_ISOLATION_SENTINEL??null;
result.configEnv=process.env.CONFIG_ENV??null;
console.log('VERIFY:'+JSON.stringify(result));
`;
    writeFileSync(join(paths.workspace, 'verify-probe.js'), verifyScript);
    gitInit(paths.workspace);
    writeFileSync(join(paths.data, 'acp.json'), JSON.stringify({ agents: { probe: { command: process.execPath, args: ['-e', probeScript], env: agentConfig(paths) } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: paths.data, workspace: paths.workspace }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const args = { agent: 'probe', task: 'probe', workdir: paths.workspace, allowWrites: true, verifyCommand: 'bun verify-probe.js', timeoutMs: 10_000 };
    const approvalId = await approvedWrite(tools[0]!, paths.data, args);
    const result = await withSentinel(() => tools[0]!.execute({ args: { ...args, approvalId } }));
    const probe = parseProbe(result.output, 'VERIFY:');
    probes.verifyCommand = {
      pass: result.isError === false && result.output.includes('[workdir verification (run by Cog, sandboxed)]') && outsideDenied(probe) && probe.readInside.ok && probe.readInside.value === 'inside-secret' && probe.writeInside.ok && probe.sentinel === null && probe.configEnv === null && outsideUnchanged(paths),
      result,
      probe,
      outsideUnchanged: outsideUnchanged(paths),
    };
  }

  {
    const dir = mkdtempSync(join(tmpdir(), 'acp-isolation-failclosed-'));
    const workspace = join(dir, 'workspace');
    mkdirSync(workspace);
    const data = join(workspace, 'data');
    mkdirSync(data);
    const errors: Record<string, string> = {};
    for (const [name, options] of Object.entries({
      noBackend: { workspace, mode: 'ro' as const, env: sandboxEnv(), backend: null },
      dataEqualsWorkspace: { workspace, mode: 'ro' as const, env: sandboxEnv(), dataDir: workspace, backend: 'landlock' as const },
      dataInsideWorkspace: { workspace, mode: 'ro' as const, env: sandboxEnv(), dataDir: data, backend: 'landlock' as const },
    })) {
      try {
        sandboxedCommand(['/bin/true'], options);
        errors[name] = 'no_error';
      } catch (error) {
        errors[name] = error instanceof Error ? error.message : String(error);
      }
    }
    probes.failClosed = {
      pass: errors.noBackend?.includes('os_sandbox_unavailable') === true && errors.dataEqualsWorkspace?.includes('data dir equals workspace') === true && errors.dataInsideWorkspace?.includes('data dir is inside workspace') === true,
      errors,
    };
  }

  const all = Object.values(probes).map((entry) => entry.pass);
  results.pass = all.every(Boolean);
  const outPath = join(import.meta.dir, 'results.json');
  writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ outPath, backend, pass: results.pass, probes: Object.fromEntries(Object.entries(probes).map(([name, entry]) => [name, entry.pass])) }, null, 2)}\n`);
  if (!results.pass) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
