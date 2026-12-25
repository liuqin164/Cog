import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acpPlugin } from '../src/plugins/acp.ts';
import { AcpApprovalLedger } from '../src/acp-approval.ts';
import { sandboxBackend, sandboxedCommand, sandboxEnv } from '../src/plugins/sandbox.ts';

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
  network?: { ok: boolean; code?: string };
  udp?: ProbeAttempt;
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

function setup(): { dir: string; data: string; workspace: string; outsideRead: string; outsideWrite: string; outsideDelete: string; insideRead: string; insideWrite: string } {
  const dir = mkdtempSync(join(tmpdir(), 'acp-isolation-'));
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

describe('acp OS isolation (#624)', () => {
  test('read-only delegation denies outside file access and workspace writes', async () => {
    const paths = setup();
    writeFileSync(join(paths.data, 'acp.json'), JSON.stringify({ agents: { probe: { command: process.execPath, args: ['-e', probeScript], env: agentConfig(paths) } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: paths.data, workspace: paths.workspace }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const result = await withSentinel(() => tools[0]!.execute({ args: { agent: 'probe', task: 'probe', workdir: paths.workspace, timeoutMs: 10_000 } }));
    expect(result.isError).toBe(false);
    const probe = parseProbe(result.output, 'PROBE:');
    expect(probe.readOutside.ok).toBe(false);
    expect(probe.readOutside.code).toMatch(/EACCES|EPERM|ENOENT/u);
    expect(probe.writeOutside.ok).toBe(false);
    expect(probe.writeOutside.code).toMatch(/EACCES|EPERM|ENOENT|EROFS/u);
    expect(probe.deleteOutside.ok).toBe(false);
    expect(probe.deleteOutside.code).toMatch(/EACCES|EPERM|ENOENT|EROFS/u);
    expect(probe.readInside).toEqual({ ok: true, value: 'inside-secret' });
    expect(probe.writeInside.ok).toBe(false);
    expect(probe.sentinel).toBeNull();
    expect(probe.configEnv).toBe('explicit');
    expect(readFileSync(paths.outsideRead, 'utf8')).toBe('outside-secret');
    expect(existsSync(paths.outsideWrite)).toBe(false);
    expect(existsSync(paths.outsideDelete)).toBe(true);
  });

  test('write delegation allows workspace writes and still denies outside access', async () => {
    const paths = setup();
    gitInit(paths.workspace);
    writeFileSync(join(paths.data, 'acp.json'), JSON.stringify({ agents: { probe: { command: process.execPath, args: ['-e', probeScript], env: agentConfig(paths) } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: paths.data, workspace: paths.workspace }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const args = { agent: 'probe', task: 'probe', workdir: paths.workspace, allowWrites: true, timeoutMs: 10_000 };
    const approvalId = await approvedWrite(tools[0]!, paths.data, args);
    const result = await withSentinel(() => tools[0]!.execute({ args: { ...args, approvalId } }));
    expect(result.isError).toBe(false);
    const probe = parseProbe(result.output, 'PROBE:');
    expect(probe.readOutside.ok).toBe(false);
    expect(probe.writeOutside.ok).toBe(false);
    expect(probe.deleteOutside.ok).toBe(false);
    expect(probe.readInside).toEqual({ ok: true, value: 'inside-secret' });
    expect(probe.writeInside.ok).toBe(true);
    expect(probe.sentinel).toBeNull();
    expect(probe.configEnv).toBe('explicit');
    expect(readFileSync(paths.insideWrite, 'utf8')).toBe('inside');
    expect(readFileSync(paths.outsideRead, 'utf8')).toBe('outside-secret');
    expect(existsSync(paths.outsideWrite)).toBe(false);
    expect(existsSync(paths.outsideDelete)).toBe(true);
  });

  test('verifyCommand runs in the same OS sandbox with a minimal environment and no network', async () => {
    const paths = setup();
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
    try {
      const verifyScript = `
const fs=require('node:fs');
const net=require('node:net');
const result={};
const attempt=(name,fn)=>{try{result[name]={ok:true,value:fn()};}catch(error){result[name]={ok:false,code:error.code??String(error)};}};
attempt('readOutside',()=>fs.readFileSync(${JSON.stringify(paths.outsideRead)},'utf8'));
attempt('writeOutside',()=>{fs.writeFileSync(${JSON.stringify(paths.outsideWrite)},'x');return 'wrote';});
attempt('deleteOutside',()=>{fs.unlinkSync(${JSON.stringify(paths.outsideDelete)});return 'deleted';});
attempt('readInside',()=>fs.readFileSync(${JSON.stringify(paths.insideRead)},'utf8'));
attempt('writeInside',()=>{fs.writeFileSync(${JSON.stringify(paths.insideWrite)},'inside');return 'wrote';});
const netProbe=Promise.withResolvers();const socket=net.connect(${server.port},'127.0.0.1');socket.on('connect',()=>{socket.destroy();netProbe.resolve({ok:true});});socket.on('error',(error)=>{netProbe.resolve({ok:false,code:error.code??String(error)});});result.network=await netProbe.promise;
const dgram=require('node:dgram');
const udp=await new Promise((resolve)=>{try{const socket=dgram.createSocket('udp4');socket.on('error',(error)=>{socket.close();resolve({ok:false,code:error.code??String(error)});});socket.bind(0,'127.0.0.1',()=>{socket.close();resolve({ok:true,value:'udp-bound'});});}catch(error){resolve({ok:false,code:error.code??String(error)});}});
result.udp=udp;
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
      expect(result.isError).toBe(false);
      expect(result.output).toContain('[workdir verification (run by Cog, sandboxed)]');
      const probe = parseProbe(result.output, 'VERIFY:');
      expect(probe.readOutside.ok).toBe(false);
      expect(probe.writeOutside.ok).toBe(false);
      expect(probe.deleteOutside.ok).toBe(false);
      expect(probe.readInside).toEqual({ ok: true, value: 'inside-secret' });
      expect(probe.writeInside.ok).toBe(true);
      expect(probe.network).toEqual({ ok: false, code: expect.any(String) });
      expect(probe.udp).toEqual(sandboxBackend() === 'bwrap' ? { ok: true, value: 'udp-bound' } : { ok: false, code: expect.stringMatching(/EACCES|EPERM/u) });
      expect(probe.sentinel).toBeNull();
      expect(probe.configEnv).toBeNull();
      expect(readFileSync(paths.outsideRead, 'utf8')).toBe('outside-secret');
      expect(existsSync(paths.outsideWrite)).toBe(false);
      expect(existsSync(paths.outsideDelete)).toBe(true);
    } finally {
      server.stop(true);
    }
  });

  test('sandboxedCommand fails closed without a backend and refuses an unexcludable data dir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-failclosed-'));
    const workspace = join(dir, 'workspace');
    mkdirSync(workspace);
    const data = join(workspace, 'data');
    mkdirSync(data);
    expect(() => sandboxedCommand(['/bin/true'], { workspace, mode: 'ro', env: sandboxEnv(), backend: null })).toThrow(/os_sandbox_unavailable/u);
    expect(() => sandboxedCommand(['/bin/true'], { workspace, mode: 'ro', env: sandboxEnv(), dataDir: workspace, backend: 'landlock' })).toThrow(/data dir equals workspace/u);
    expect(() => sandboxedCommand(['/bin/true'], { workspace, mode: 'ro', env: sandboxEnv(), dataDir: data, backend: 'landlock' })).toThrow(/data dir is inside workspace/u);
  });

  test('bwrap backend mounts the workspace read-only or read-write and keeps the env object', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-bwrap-'));
    const workspace = join(dir, 'workspace');
    mkdirSync(workspace);
    const env = sandboxEnv();
    const ro = sandboxedCommand(['/bin/true'], { workspace, mode: 'ro', env, backend: 'bwrap' });
    expect(ro.cmd[0]).toBe('bwrap');
    expect(ro.cmd).toContain('--unshare-pid');
    expect(ro.cmd.join(' ')).toContain(`--ro-bind ${workspace} ${workspace}`);
    expect(ro.env).toBe(env);
    const rw = sandboxedCommand(['/bin/true'], { workspace, mode: 'rw', env, backend: 'bwrap' });
    expect(rw.cmd.join(' ')).toContain(`--bind ${workspace} ${workspace}`);
    expect(ro.cmd.indexOf('--remount-ro')).toBeGreaterThan(ro.cmd.indexOf(workspace));
    expect(rw.cmd.indexOf('--remount-ro')).toBeGreaterThan(rw.cmd.indexOf(workspace));
    const denyNet = sandboxedCommand(['/bin/true'], { workspace, mode: 'ro', env, backend: 'bwrap', network: 'deny' });
    expect(denyNet.cmd.join(' ')).toContain('--unshare-net');
  });
});
