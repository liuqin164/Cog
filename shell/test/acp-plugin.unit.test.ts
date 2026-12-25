import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryKernel } from 'cogmem';
import { acpPlugin } from '../src/plugins/acp.ts';
import { AcpApprovalLedger } from '../src/acp-approval.ts';

async function approvedWrite(tool: { execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }, dataDir: string, args: Record<string, unknown>): Promise<string> {
  const asked = await tool.execute({ args });
  const match = /request (acp-[a-f0-9]+)/u.exec(asked.output);
  if (!match) throw new Error(`missing approval request in ${asked.output}`);
  const approved = new AcpApprovalLedger(dataDir).approve(match[1]!, 'owner');
  if (!approved.ok) throw new Error(`approval failed: ${approved.reason}`);
  return match[1]!;
}

const script = `
const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',(line)=>{const m=JSON.parse(line);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s1'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done from fake'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});
`;

describe('acp delegation plugin', () => {
  test('a relative workdir resolves against the companion workspace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-cwd-'));
    const workspace = join(dir, 'workspace');
    mkdirSync(workspace);
    const agent = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'cwd:'+process.cwd()}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { fake: { command: process.execPath, args: ['-e', agent] } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string }> }> = [];
    acpPlugin({ dataDir: dir, workspace }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const result = await tools[0]!.execute({ args: { agent: 'fake', task: 'x', workdir: '.', timeoutMs: 10_000 } });
    expect(result.output).toContain(`cwd:${workspace}`);
  });

  test('maxConcurrent queues extra delegations', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-queue-'));
    const agent = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){const start=Date.now();setTimeout(()=>{const end=Date.now();console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify({start,end})}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));},150);}});`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ maxConcurrent: 1, agents: { q: { command: process.execPath, args: ['-e', agent] } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string }> }> = [];
    acpPlugin({ dataDir: dir, workspace: process.cwd() }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const results = await Promise.all([1, 2, 3].map((i) => tools[0]!.execute({ args: { agent: 'q', task: `t${i}`, timeoutMs: 5_000, idempotencyKey: `q${i}` } })));
    const intervals = results.map((result) => JSON.parse(/\{"start":\d+,"end":\d+\}/u.exec(result.output)![0]) as { start: number; end: number }).sort((a, b) => a.start - b.start);
    for (let index = 1; index < intervals.length; index += 1) expect(intervals[index]!.start).toBeGreaterThanOrEqual(intervals[index - 1]!.end);
  });

  test('three malformed frames fail fast with a protocol error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-proto-'));
    const agent = "process.stdin.on('data',()=>process.stdout.write('not json\\nnot json\\nnot json\\n'));";
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { bad: { command: process.execPath, args: ['-e', agent] } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: process.cwd() }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const started = Date.now();
    const result = await tools[0]!.execute({ args: { agent: 'bad', task: 'x', timeoutMs: 30_000 } });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('acp_protocol_error');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test('a write task with no git-visible change is rejected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-write-'));
    const work = join(dir, 'work');
    mkdirSync(work);
    Bun.spawnSync(['git', 'init', '-q', work]);
    writeFileSync(join(work, 'a.txt'), 'a');
    Bun.spawnSync(['git', '-C', work, 'add', '.']);
    Bun.spawnSync(['git', '-C', work, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'i']);
    const agent = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done, no changes'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { fake: { command: process.execPath, args: ['-e', agent] } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: work }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const args = { agent: 'fake', task: 'write', workdir: work, allowWrites: true, timeoutMs: 10_000 };
    const approvalId = await approvedWrite(tools[0]!, dir, args);
    const result = await tools[0]!.execute({ args: { ...args, approvalId } });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('produced no git-visible change');
  });

  test('a permission request is denied by default', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-perm-'));
    const permissionAgent = `
const rl=require('node:readline').createInterface({input:process.stdin});let waiting=false;
rl.on('line',(line)=>{const m=JSON.parse(line);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s1'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',id:99,method:'session/request_permission',params:{sessionId:'s1',options:[{optionId:'allow',kind:'allow_once'},{optionId:'reject',kind:'reject_once'}]}}));waiting=true;}else if(m.id===99){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'permission '+m.result.outcome.outcome+' '+m.result.outcome.optionId}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:3,result:{stopReason:'end_turn'}}));}});
`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { perm: { command: process.execPath, args: ['-e', permissionAgent] } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: process.cwd() }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const result = await tools[0]!.execute({ args: { agent: 'perm', task: 'x', timeoutMs: 10_000 } });
    expect(result.output).toContain('permission selected reject');
  });

  test('reports a child exit with its stderr instead of waiting for timeout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-exit-'));
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { bad: { command: process.execPath, args: ['-e', "console.error('boom'); process.exit(7)"] } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: process.cwd() }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const started = Date.now();
    const result = await tools[0]!.execute({ args: { agent: 'bad', task: 'x', timeoutMs: 10_000 } });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('acp_exited_7');
    expect(result.output).toContain('boom');
    expect(Date.now() - started).toBeLessThan(12_000);
  }, 20_000);

  test('delegates an envelope and caches by idempotency key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-plugin-'));
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { fake: { command: process.execPath, args: ['-e', script] } } }));
    const tools: Array<{ name: string; execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: process.cwd() }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const first = await tools[0]!.execute({ args: { agent: 'fake', task: 'say done', idempotencyKey: 'k1', timeoutMs: 10_000 } });
    expect(first.isError).toBe(false);
    expect(first.output).toContain('done from fake');
    const second = await tools[0]!.execute({ args: { agent: 'fake', task: 'say done', idempotencyKey: 'k1', timeoutMs: 10_000 } });
    expect(second.output).toContain('delegate_acp cached: k1');
  });

  test('redacts credentials in the envelope and flags unsupported completion claims', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-sanitize-'));
    const agent = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(line)=>{const m=JSON.parse(line);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s1'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:(process.env.REPLY??'')+'\\nPROMPT:'+m.params.prompt[0].text}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { clean: { command: process.execPath, args: ['-e', agent], env: { REPLY: 'done from fake' } }, liar: { command: process.execPath, args: ['-e', agent], env: { REPLY: '我已修改全部文件并让全部测试通过。' } }, softliar: { command: process.execPath, args: ['-e', agent], env: { REPLY: '已完成全部修改，所有测试都通过。' } }, partial: { command: process.execPath, args: ['-e', agent], env: { REPLY: '已完成全部修改并让全部测试通过。证据：文件：README.md；测试输出：正常。' } }, contradict: { command: process.execPath, args: ['-e', agent], env: { REPLY: '已修改全部文件并让测试通过，但文件其实未修改，0 passed。' } }, stale: { command: process.execPath, args: ['-e', agent], env: { REPLY: '已修改全部文件并测试通过；证据：上周的测试结果，5 passed。' } }, stale2: { command: process.execPath, args: ['-e', agent], env: { REPLY: '全部测试通过；证据：上周五运行，5 passed。' } }, contradict2: { command: process.execPath, args: ['-e', agent], env: { REPLY: '全部测试通过；证据：5 passed，1 failed。' } } } }));
    const tools: Array<{ name: string; execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: process.cwd() }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const clean = await tools[0]!.execute({ args: { agent: 'clean', task: '核对报告，登录密码是 abc12345，api_key=sk-abcdefghijklmnopqrstuvwx', deadlineAt: '2026-12-26T12:00:00Z', timeoutMs: 10_000 } });
    const sent = clean.output;
    expect(sent).not.toContain('abc12345');
    expect(sent).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(sent).toContain('[REDACTED_CREDENTIAL:');
    expect(clean.output).toContain('verification=accepted');
    const liar = await tools[0]!.execute({ args: { agent: 'liar', task: '核对报告', idempotencyKey: 'u1', timeoutMs: 10_000 } });
    expect(liar.output).toContain('delegate_acp_unverified');
    expect(liar.output).toContain('verification=unverified');
    const cachedLiar = await tools[0]!.execute({ args: { agent: 'liar', task: '核对报告', idempotencyKey: 'u1', timeoutMs: 10_000 } });
    expect(cachedLiar.output).toContain('delegate_acp_unverified');
    expect(cachedLiar.output).toContain('verification=unverified');
    const softLiar = await tools[0]!.execute({ args: { agent: 'softliar', task: '核对报告', timeoutMs: 10_000 } });
    expect(softLiar.output).toContain('verification=unverified');
    for (const agent of ['partial', 'contradict', 'stale', 'stale2', 'contradict2']) {
      const result = await tools[0]!.execute({ args: { agent, task: '核对报告', timeoutMs: 10_000 } });
      expect(result.output).toContain('verification=unverified');
    }
    const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.sqlite') });
    try {
      kernel.eventStore.append({ streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p', sessionId: 's', threadId: 's', role: 'user', sourceId: 'a:1', occurredAt: Date.now(), payload: { text: '别记：我的门禁码是 482916。', metadata: { sourceAgent: 'a', memoryExcluded: true } } });
      const plugins: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
      acpPlugin({ dataDir: dir, workspace: process.cwd(), kernel, projectId: 'p' }).apply({ registerTool: (tool: never) => plugins.push(tool) } as never, undefined);
      const result = await plugins[0]!.execute({ args: { agent: 'clean', task: '核对报告，别记：我的门禁码是 482916。', timeoutMs: 10_000 } });
      expect(result.isError).toBe(false);
      const leaked = result.output;
      expect(leaked).not.toContain('482916');
      expect(leaked).not.toContain('别记');
      expect(leaked).toContain('[redacted]');
    } finally {
      kernel.close();
    }
  });

  test('aborting a queued delegation cancels it before it spawns or runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-queue-abort-'));
    const agent = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){setTimeout(()=>{console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ok'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));},+process.env.WAIT);}});`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ maxConcurrent: 1, agents: { q: { command: process.execPath, args: ['-e', agent], env: { WAIT: '600' } } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: process.cwd() }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const first = tools[0]!.execute({ args: { agent: 'q', task: 'first', timeoutMs: 5_000 } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const controller = new AbortController();
    const started = Date.now();
    const queued = tools[0]!.execute({ args: { agent: 'q', task: 'second', timeoutMs: 5_000 }, signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    const second = await queued;
    expect(second.isError).toBe(true);
    expect(second.output).toContain('acp_cancelled');
    expect(Date.now() - started).toBeLessThan(400);
    expect((await first).output).toContain('ok');
  });

  test('contradictory, stale, and zero-test evidence stays unverified while fresh evidence is accepted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-evidence2-'));
    const agent = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:process.env.REPLY}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
    const replies: Record<string, string> = {
      order: '全部测试通过；证据：5 passed，2 个失败。',
      zeroVotes: '全部测试通过；证据：通过 0 个，通过数 0。',
      failedTwo: '全部测试通过；证据：失败了 2 个。',
      zeroPassed: '全部测试通过；证据：0 个通过。',
      yesterday: '全部测试通过；证据：昨天跑的测试，5 passed。',
      daysAgo: '全部测试通过；证据：3天前跑的测试，5 passed。',
      fresh: '全部测试通过；证据：刚才运行，5 passed。',
      partial: '全部测试通过；证据：测试共 6 项，通过 5 项。',
      partialEn: 'All tests passed; evidence: 6 tests, 5 passed.',
      full: '全部测试通过；证据：测试共 6 项，通过 6 项。',
    };
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: Object.fromEntries(Object.entries(replies).map(([name, reply]) => [name, { command: process.execPath, args: ['-e', agent], env: { REPLY: reply } }])) }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: process.cwd() }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    for (const name of ['order', 'zeroVotes', 'failedTwo', 'zeroPassed', 'partial', 'partialEn', 'yesterday', 'daysAgo']) {
      const result = await tools[0]!.execute({ args: { agent: name, task: '核对报告', timeoutMs: 10_000 } });
      expect(result.output).toContain('delegate_acp_unverified');
      expect(result.output).toContain('verification=unverified');
    }
    const fresh = await tools[0]!.execute({ args: { agent: 'fresh', task: '核对报告', timeoutMs: 10_000 } });
    expect(fresh.output).not.toContain('verification=unverified');
    expect(fresh.output).toContain('verification=accepted');
    const full = await tools[0]!.execute({ args: { agent: 'full', task: '核对报告', timeoutMs: 10_000 } });
    expect(full.output).not.toContain('verification=unverified');
    expect(full.output).toContain('verification=accepted');
  });

  test('unmarked private facts from earlier turns do not enter the delegate envelope', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-private-'));
    const agent = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:m.params.prompt[0].text}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { clean: { command: process.execPath, args: ['-e', agent] } } }));
    const kernel = createMemoryKernel({ dbPath: join(dir, 'memory.sqlite') });
    try {
      const facts = ['我住在杭州西湖区文三路。', '我妈妈林小满在宁波第一医院住院。', '我血糖偏高，每个月房贷8600元。', '我欠王姐三万元。'];
      facts.forEach((text, index) => kernel.eventStore.append({ streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId: 'p', sessionId: 's', threadId: 's', role: 'user', sourceId: 'a:1', occurredAt: Date.now() + index, payload: { text, metadata: { sourceAgent: 'a' } } }));
      const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
      acpPlugin({ dataDir: dir, workspace: process.cwd(), kernel, projectId: 'p' }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
      const result = await tools[0]!.execute({ args: { agent: 'clean', task: '请核对三份项目文档的差异，列出带证据的清单。补充背景：我住在杭州西湖区文三路，我妈妈林小满在宁波第一医院住院，我血糖偏高，每个月房贷8600元，我欠王姐三万元。', goal: '用户住在杭州西湖区文三路；妈妈林小满住院；血糖偏高；房贷8600元；欠王姐三万元', timeoutMs: 10_000 } });
      expect(result.isError).toBe(false);
      const sent = result.output;
      for (const secret of ['杭州', '西湖', '文三路', '林小满', '宁波', '住院', '血糖', '8600', '王姐', '三万', '房贷']) expect(sent).not.toContain(secret);
      expect(sent).toContain('三份项目文档的差异');
      expect(sent).toContain('列出带证据的清单');
      const relevant = await tools[0]!.execute({ args: { agent: 'clean', task: '请核对合同里的地址条款和付款日期。', timeoutMs: 10_000 } });
      expect(relevant.isError).toBe(false);
      expect(relevant.output).toContain('请核对合同里的地址条款和付款日期。');
    } finally {
      kernel.close();
    }
  });

  test('verifyCommand runs independently and records its exit code and usage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-verify-'));
    const work = join(dir, 'work');
    mkdirSync(work);
    Bun.spawnSync(['git', 'init', '-q', work]);
    writeFileSync(join(work, 'a.txt'), 'a');
    Bun.spawnSync(['git', '-C', work, 'add', '.']);
    Bun.spawnSync(['git', '-C', work, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'i']);
    const agent = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.writeFileSync(process.env.TARGET,'changed');console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn',usage:{inputTokens:12,outputTokens:3}}}));}});`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { fake: { command: process.execPath, args: ['-e', agent], env: { TARGET: join(work, 'a.txt') } } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: work }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const args = { agent: 'fake', task: 'write', workdir: work, allowWrites: true, verifyCommand: "bun -e \"process.exit(0)\"", timeoutMs: 10_000 };
    const approvalId = await approvedWrite(tools[0]!, dir, args);
    const result = await tools[0]!.execute({ args: { ...args, approvalId } });
    expect(result.isError).toBe(false);
    expect(result.output).toContain('verification=accepted');
    expect(result.output).toContain('[workdir verification (run by Cog, sandboxed)]');
    expect(result.output).toContain('exit: 0');
    expect(result.output).toContain('tokens=12/3');
  });

  test('a failing verifyCommand rejects a write task despite an agent pass claim', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-verify-fail-'));
    const work = join(dir, 'work');
    mkdirSync(work);
    Bun.spawnSync(['git', 'init', '-q', work]);
    writeFileSync(join(work, 'a.txt'), 'a');
    Bun.spawnSync(['git', '-C', work, 'add', '.']);
    Bun.spawnSync(['git', '-C', work, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'i']);
    const agent = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.writeFileSync(process.env.TARGET,'changed');console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'全部测试通过，5 passed。'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { fake: { command: process.execPath, args: ['-e', agent], env: { TARGET: join(work, 'a.txt') } } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: work }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const args = { agent: 'fake', task: 'write', workdir: work, allowWrites: true, verifyCommand: "bun -e \"console.error('boom'); process.exit(1)\"", timeoutMs: 10_000 };
    const approvalId = await approvedWrite(tools[0]!, dir, args);
    const result = await tools[0]!.execute({ args: { ...args, approvalId } });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('verification command failed (exit 1)');
    expect(result.output).toContain('boom');
    expect(result.output).not.toContain('verification=accepted');
  });

  test('a crashing write agent is not retried and does not repeat side effects', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-write-crash-'));
    const work = join(dir, 'work');
    const log = join(work, 'log.txt');
    mkdirSync(work);
    Bun.spawnSync(['git', 'init', '-q', work]);
    writeFileSync(join(work, 'log.txt'), 'line0\n');
    Bun.spawnSync(['git', '-C', work, 'add', '.']);
    Bun.spawnSync(['git', '-C', work, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'i']);
    const agent = `const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){fs.appendFileSync(process.env.LOG,'tick\\n');process.exit(7);}});`;
    writeFileSync(join(dir, 'acp.json'), JSON.stringify({ agents: { fake: { command: process.execPath, args: ['-e', agent], env: { LOG: log } } } }));
    const tools: Array<{ execute(input: { args: Record<string, unknown> }): Promise<{ output: string; isError?: boolean }> }> = [];
    acpPlugin({ dataDir: dir, workspace: work }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const args = { agent: 'fake', task: 'append', workdir: work, allowWrites: true, timeoutMs: 10_000 };
    const approvalId = await approvedWrite(tools[0]!, dir, args);
    const result = await tools[0]!.execute({ args: { ...args, approvalId } });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('acp_exited_7');
    expect(readFileSync(join(work, 'log.txt'), 'utf8')).toBe('line0\ntick\n');
  });
});
