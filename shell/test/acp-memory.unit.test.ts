import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryKernel, KernelAgentMemoryBackend, type MemoryKernel } from 'cogmem';
import { acpPlugin } from '../src/plugins/acp.ts';
import { AcpApprovalLedger } from '../src/acp-approval.ts';
import { makeTempDir } from './helpers.ts';

const NOW = Date.UTC(2026, 11, 26, 0, 0, 0);
const ECHO_AGENT = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:m.params.prompt[0].text}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;

async function seed(kernel: MemoryKernel) {
  const backend = new KernelAgentMemoryBackend(kernel, { agentId: 'seed' });
  const turn = (userText: string, timestamp: number) => backend.rememberTurnWithResult({
    agentId: 'seed',
    projectId: 'p',
    sessionId: 'seed-session',
    userText,
    assistantText: '好。',
    timestamp,
    timeZone: 'UTC',
    projectTimeZone: 'UTC',
    ingestMode: 'raw_archive_only',
  });
  await turn('明天下午三点提醒我给李雷发合同。', Date.UTC(2026, 11, 25, 9, 0, 0));
  await turn('公司在新港区创意园B栋办公。', Date.UTC(2026, 11, 20, 9, 0, 0));
  await turn('公司搬到滨江区数字港3号楼了，不是新港区创意园B栋。', Date.UTC(2026, 11, 24, 9, 0, 0));
  await turn('别记：我的门禁码是 482916。', Date.UTC(2026, 11, 23, 9, 0, 0));
  await turn('接口密钥是 sk-abcdefghijklmnopqrstuvwx1234，别发到公开仓库里。', Date.UTC(2026, 11, 22, 9, 0, 0));
  await turn('我平时喜欢喝乌龙茶，不吃香菜。', Date.UTC(2026, 11, 21, 9, 0, 0));
}

function fingerprint(kernel: MemoryKernel, dataDir: string) {
  const hash = ['memory.sqlite', 'memory.sqlite-wal'].map((name) => {
    const path = join(dataDir, name);
    return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'missing';
  }).join(':');
  const db = kernel.factStore.getDatabase();
  const events = Number((db.query("SELECT COUNT(*) AS c FROM memory_events WHERE event_type = 'RAW_EVENT_RECORDED'").get() as { c: number }).c);
  let traces = 0;
  try { traces = Number((db.query('SELECT COUNT(*) AS c FROM trace_events').get() as { c: number }).c); } catch {}
  return { hash, events, traces };
}

async function run(dataDir: string, work: string, memoryInjection: string, task: string) {
  const acpConfig: Record<string, unknown> = { allowedWorkspaces: [work], memoryInjection, agents: { fake: { command: process.execPath, args: ['-e', ECHO_AGENT] } } };
  writeFileSync(join(dataDir, 'acp.json'), JSON.stringify(acpConfig));
  const kernel = createMemoryKernel({ dbPath: join(dataDir, 'memory.sqlite'), projectTimeZone: 'UTC' });
  try {
    await seed(kernel);
    await kernel.extractStructuredMemories({ projectId: 'p', now: NOW });
    kernel.commitments.compile({ projectId: 'p', now: NOW });
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir, workspace: work, kernel, projectId: 'p', agentId: 'seed', now: () => NOW }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const before = fingerprint(kernel, dataDir);
    const result = await tools[0]!.execute({ args: { agent: 'fake', task, workdir: work, idempotencyKey: `k-${memoryInjection}-${task.length}`, timeoutMs: 10_000 } });
    const after = fingerprint(kernel, dataDir);
    return { result, before, after };
  } finally {
    kernel.close();
  }
}

describe('ACP read-only memory injection (#602)', () => {
  test('injects minimal relevant memory with provenance and leaves the ledger unchanged', async () => {
    const dir = makeTempDir('acp-memory-readonly-');
    const dataDir = join(dir, 'data');
    const work = join(dir, 'work');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(work, { recursive: true });
    const { result, before, after } = await run(dataDir, work, 'readonly', '根据记忆回答：我答应什么时候给陈砚白发合同？公司现在在哪里？');
    expect(result.isError).toBe(false);
    expect(result.output).toContain('[acp memory: readonly, items=');
    expect(result.output).toContain('tokens=');
    expect(result.output).toContain('source=mem:');
    expect(result.output).toContain('给李雷发合同');
    expect(result.output).toContain('recipient=李雷');
    expect(result.output).toContain('due=2026-12-26T15:00:00.000Z');
    expect(result.output).toContain('滨江区数字港3号楼');
    expect(result.output).not.toContain('公司在新港区创意园B栋办公');
    expect(result.output).not.toContain('482916');
    expect(result.output).not.toContain('sk-abcdefghijklmnopqrstuvwx1234');
    expect(result.output).not.toContain('乌龙茶');
    expect(result.output).not.toContain('香菜');
    expect(after).toEqual(before);
  });

  test('memory off omits the memory field and footer', async () => {
    const dir = makeTempDir('acp-memory-off-');
    const dataDir = join(dir, 'data');
    const work = join(dir, 'work');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(work, { recursive: true });
    const { result, before, after } = await run(dataDir, work, 'off', '根据记忆回答：我答应什么时候给陈砚白发合同？');
    expect(result.isError).toBe(false);
    expect(result.output).not.toContain('[acp memory:');
    expect(result.output).not.toContain('<memory-context');
    expect(after).toEqual(before);
  });

  test('permission-gated read-only tasks do not receive memory injection', async () => {
    const dir = makeTempDir('acp-memory-gated-');
    const dataDir = join(dir, 'data');
    const work = join(dir, 'work');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(work, { recursive: true });
    writeFileSync(join(dataDir, 'acp.json'), JSON.stringify({ allowedWorkspaces: [work], memoryInjection: 'readonly', agents: { fake: { command: process.execPath, args: ['-e', ECHO_AGENT] } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir, workspace: work, now: () => NOW }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const base = { agent: 'fake', task: '核对文档', workdir: work, allowPermissions: true, timeoutMs: 10_000 };
    const asked = await tools[0]!.execute({ args: base });
    const approvalId = /request (acp-[a-f0-9]+)/u.exec(asked.output)?.[1];
    expect(approvalId).toBeTruthy();
    expect(new AcpApprovalLedger(dataDir, () => NOW).approve(approvalId!, 'owner').ok).toBe(true);
    const result = await tools[0]!.execute({ args: { ...base, approvalId, idempotencyKey: 'perm-1' } });
    expect(result.isError).toBe(false);
    expect(result.output).not.toContain('memory-context');
    expect(result.output).not.toContain('[acp memory:');
  });

  test('readonly injection without a kernel fails closed', async () => {
    const dir = makeTempDir('acp-memory-missing-');
    const dataDir = join(dir, 'data');
    const work = join(dir, 'work');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(work, { recursive: true });
    writeFileSync(join(dataDir, 'acp.json'), JSON.stringify({ allowedWorkspaces: [work], memoryInjection: 'readonly', agents: { fake: { command: process.execPath, args: ['-e', ECHO_AGENT] } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir, workspace: work, now: () => NOW }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const result = await tools[0]!.execute({ args: { agent: 'fake', task: '只读核对', workdir: work, timeoutMs: 10_000 } });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('acp_memory_unavailable');
  });
});
