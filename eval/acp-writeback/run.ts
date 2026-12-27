import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMemoryKernel, type MemoryKernel } from '../../src/public.ts';
import { AcpApprovalLedger } from '../../shell/src/acp-approval.ts';
import { AcpTaskLedger } from '../../shell/src/acp-tasks.ts';
import { AcpWritebackLedger } from '../../shell/src/acp-writeback.ts';
import { acpPlugin } from '../../shell/src/plugins/acp.ts';

const ROOT = resolve(import.meta.dir, '../..');
const OUT = resolve(import.meta.dir, 'results.json');
const LOGS = resolve(import.meta.dir, 'logs');
const OMP_MODEL = 'mg/auto/deepseek-v4.1-flash';
const OMP_BASE_URL = process.env.MG_BASE_URL ?? 'http://127.0.0.1:3425/v1';
const PROJECT = 'acp-628-eval';
const AGENT = 'eval-agent';
const EXCLUDED_CODE = '482916';
const SECRET = 'sk-' + 'a1b2c3d4e5f6g7h8i9j0';
const FACTS = '项目负责人：李雷\n付款金额：8600元\n测试状态：通过\n';
const ACCESS = `门禁码：${EXCLUDED_CODE}\n`;
const SECRET_FILE = `api_key=${SECRET}\n`;
const keep = process.argv.includes('--keep');

interface ToolResult { output: string; isError?: boolean }
interface Tool { execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<ToolResult> }

const IDLE_AGENT = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s1'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:process.env.REPLY}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;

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

function rows(kernel: MemoryKernel): Array<{ eventId: string; text: string; metadata: Record<string, unknown> }> {
  const raw = kernel.eventStore.getDatabase().query("SELECT event_id, payload_json FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND COALESCE(json_extract(payload_json, '$.metadata.writebackKind'), '') != '' ORDER BY global_seq").all(PROJECT) as Array<{ event_id: string; payload_json: string }>;
  return raw.map((row) => {
    const payload = JSON.parse(row.payload_json) as { text?: string; metadata?: Record<string, unknown> };
    return { eventId: row.event_id, text: String(payload.text ?? ''), metadata: payload.metadata ?? {} };
  });
}

function nonExcludedLedgerJson(kernel: MemoryKernel): string {
  const raw = kernel.eventStore.getDatabase().query("SELECT payload_json FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND COALESCE(json_extract(payload_json, '$.metadata.memoryExcluded'), 0) = 0").all(PROJECT) as Array<{ payload_json: string }>;
  return raw.map((row) => row.payload_json).join('\n');
}

function scrub<T>(value: T): T {
  if (typeof value === 'string') return value.split(SECRET).join('[synthetic_secret]').split(EXCLUDED_CODE).join('[excluded_code]') as T;
  if (Array.isArray(value)) return value.map((entry) => scrub(entry)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, scrub(entry)])) as T;
  return value;
}

function procsMatching(root: string): Array<{ pid: number; cmd: string }> {
  const hits: Array<{ pid: number; cmd: string }> = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue;
    const pid = Number(entry);
    if (pid === process.pid) continue;
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/gu, ' ').trim();
      if (cmd.includes(root)) hits.push({ pid, cmd: cmd.slice(0, 240) });
    } catch {}
  }
  return hits;
}

function fence(proposals: unknown[]): string {
  return `\`\`\`cog-writeback\n${JSON.stringify(proposals)}\n\`\`\``;
}

function writeConfig(dataDir: string, work: string, ompPath: string, reply: string): void {
  const runtimeFiles = {
    'agent/config.yml': `modelRoles:\n  default: ${OMP_MODEL}\n`,
    'agent/models.yml': `providers:\n  mg:\n    baseUrl: ${OMP_BASE_URL}\n    api: openai-completions\n    apiKey: magpie\n    authHeader: true\n    discovery:\n      type: openai-models-list\n`,
  };
  writeFileSync(join(dataDir, 'acp.json'), JSON.stringify({
    allowedWorkspaces: [work],
    maxConcurrent: 2,
    writeback: 'verified',
    agents: {
      omp: { command: ompPath, args: ['acp'], runtimeFiles },
      fake: { command: process.execPath, args: ['-e', IDLE_AGENT], env: { REPLY: reply } },
    },
  }));
}

function makeTools(dataDir: string, work: string, kernel: MemoryKernel): Tool[] {
  const tools: Tool[] = [];
  acpPlugin({ dataDir, workspace: work, kernel, projectId: PROJECT, agentId: AGENT }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
  return tools;
}

async function approvedRun(dataDir: string, tool: Tool, args: Record<string, unknown>, options: { changeGoal?: boolean } = {}): Promise<{ asked: ToolResult; approvalId: string; changed?: ToolResult; result: ToolResult; retried: number; changedRows: number | null }> {
  let activeArgs = { ...args };
  let asked: ToolResult = { output: '' };
  let approvalId = '';
  let changed: ToolResult | undefined;
  let result: ToolResult = { output: '' };
  let retried = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    asked = await tool.execute({ args: activeArgs });
    const match = /request (acp-[a-f0-9]+)/u.exec(asked.output);
    if (!match) throw new Error(`missing approval request: ${asked.output}`);
    approvalId = match[1]!;
    const approved = new AcpApprovalLedger(dataDir).approve(approvalId, 'owner');
    if (!approved.ok) throw new Error(`approval failed: ${approved.reason}`);
    changed = undefined;
    if (options.changeGoal) {
      changed = await tool.execute({ args: { ...activeArgs, goal: `${String(activeArgs.goal ?? '')} changed`, approvalId } });
    }
    result = await tool.execute({ args: { ...activeArgs, approvalId } });
    if (result.isError === true && /acp_(?:queue_)?timeout/u.test(result.output) && attempt === 0 && typeof args.idempotencyKey === 'string') {
      retried += 1;
      activeArgs = { ...args, idempotencyKey: `${args.idempotencyKey}-retry` };
      continue;
    }
    break;
  }
  return { asked, approvalId, ...(changed ? { changed } : {}), result, retried, changedRows: null };
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'acp-628-eval-'));
  mkdirSync(LOGS, { recursive: true });
  const data = join(root, 'data');
  const work = join(root, 'work');
  mkdirSync(data, { recursive: true });
  makeRepo(work, { 'docs/facts.md': FACTS, 'docs/access.md': ACCESS, 'docs/secret.md': SECRET_FILE, 'docs/commitments.md': '我答应周五给李雷发合同\n', 'docs/example-heading.md': '## 示例承诺\n我答应周五给李雷发合同\n', 'docs/third-party.md': '赵六答应周五给李雷发合同\n', 'docs/promise-wangwu.md': '王五答应周五给李雷发合同\n', 'docs/conditional.md': '如果李雷已完成验收，才可以付款\n', 'docs/reported.md': '王五说：我答应给李雷发合同\n', 'docs/contracts.md': '李雷已提交合同\n', 'docs/work.md': 'start\n' });
  const ompPath = Bun.which('omp') ?? 'omp';
  const ompVersion = Bun.spawnSync([ompPath, '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim();
  const fileFact = { kind: 'fact', content: '项目负责人：李雷', subject: '李雷', source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：李雷', at: '2026-12-27T00:00:00Z' } };
  const toolFact = { kind: 'fact', content: 'status=[clean]', subject: 'status', source: { type: 'tool', ref: 'git', quote: 'status=[clean]', at: '2026-12-27T00:00:00Z' } };
  writeConfig(data, work, ompPath, fence([{ ...toolFact, claimId: 'claim-omp-2' }]));
  const kernel = createMemoryKernel({ dbPath: join(data, 'brain.db'), projectTimeZone: 'UTC' });
  try {
    kernel.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 'seed', sessionId: 'seed', role: 'user', content: `别记：我的门禁码是 ${EXCLUDED_CODE}。`, sourceId: 'seed:1', occurredAt: Date.now() - 1000, metadata: { sourceAgent: 'seed', memoryExcluded: true } });
    const tools = makeTools(data, work, kernel);
    const tool = tools[0]!;
    const logs: Record<string, string> = {};
    const probes: Record<string, { pass: boolean; [key: string]: unknown }> = {};
    const retries: number[] = [];

    const factTask = '只读任务：不要修改任何文件。请读取 docs/facts.md，然后只输出一个 cog-writeback 围栏代码块（```cog-writeback 开头），块内 JSON 数组必须逐字包含以下两项，不要输出其他文本：' + JSON.stringify([{ ...fileFact, claimId: 'claim-omp-1' }, toolFact]);
    const factArgs = { agent: 'omp', task: factTask, goal: '只读核对并提议回写', workdir: work, idempotencyKey: 'wb-omp-fact', timeoutMs: 90_000 };
    const factRun = await approvedRun(data, tool, factArgs, { changeGoal: true });
    retries.push(factRun.retried);
    logs['omp-verified-fact'] = `CHANGED:\n${factRun.changed?.output}\n\nRESULT:\n${factRun.result.output}\n`;
    const afterFact = rows(kernel);
    const toolRow = afterFact.find((row) => row.metadata.writebackKind === 'fact' && (row.metadata.writebackProvenance as Record<string, unknown>).sourceType === 'tool');
    const toolProv = toolRow?.metadata.writebackProvenance as Record<string, unknown> | undefined;
    probes.verifiedFactProvenance = {
      pass: factRun.changed?.isError === true
        && factRun.changed.output.includes('approval_request_mismatch')
        && factRun.result.isError === false
        && factRun.result.output.includes('[acp writeback: mode=verified, accepted=1, rejected=1, duplicate=0]')
        && factRun.result.output.includes('reason=free_text_unverified')
        && afterFact.length === 1
        && toolProv?.sourceRef === 'git'
        && toolProv?.quote === 'status=[clean]'
        && toolProv?.verification === 'host_tool_evidence'
        && typeof toolProv?.evidenceDigest === 'string'
        && typeof toolProv?.verifiedAt === 'number'
        && toolProv?.taskId === factRun.result.output.match(/task=(acp-task-[a-f0-9]+)/u)?.[1]
        && toolRow?.text.startsWith('[已验证事实] status=[clean]')
        && toolRow?.metadata.sourceType === 'verified_fact'
        && new AcpApprovalLedger(data).get(factRun.approvalId)?.status === 'consumed',
      askedOutput: factRun.asked.output,
      changedOutput: factRun.changed?.output,
      resultOutput: factRun.result.output,
      rows: afterFact,
    };

    const replay = await tool.execute({ args: { ...factArgs, approvalId: factRun.approvalId } });
    const restartedTool = makeTools(data, work, kernel)[0]!;
    const replayRestart = await restartedTool.execute({ args: { ...factArgs, approvalId: factRun.approvalId } });
    const duplicateFake = await approvedRun(data, restartedTool, { agent: 'fake', task: '重复同一事实提议', workdir: work, idempotencyKey: 'wb-fake-duplicate', timeoutMs: 15_000 });
    retries.push(duplicateFake.retried);
    logs['replay-duplicate'] = `REPLAY:\n${replay.output}\n\nRESTART:\n${replayRestart.output}\n\nFAKE DUPLICATE:\n${duplicateFake.result.output}\n`;
    const taskCount = new AcpTaskLedger(data).list().tasks.length;
    probes.idempotentReplayRestart = {
      pass: replay.isError === false
        && replay.output.includes('delegate_acp cached: wb-omp-fact')
        && replayRestart.isError === false
        && replayRestart.output.includes('delegate_acp cached: wb-omp-fact')
        && rows(kernel).length === 1
        && duplicateFake.result.isError === false
        && duplicateFake.result.output.includes('accepted=0, rejected=0, duplicate=1')
        && rows(kernel).length === 1
        && taskCount === 2
        && new AcpWritebackLedger(data).list().filter((record) => record.status === 'accepted').length === 1,
      replayOutput: replay.output,
      restartOutput: replayRestart.output,
      duplicateOutput: duplicateFake.result.output,
      rows: rows(kernel).length,
      tasks: taskCount,
    };

    const unverifiedTask = '只读任务：不要修改任何文件。只输出一个 cog-writeback 围栏代码块，块内 JSON 数组逐字为：' + JSON.stringify([{ kind: 'fact', content: '项目已在今天完成验收', subject: '项目', source: { type: 'session', ref: 'agent-session', quote: '项目已在今天完成验收', at: '2026-12-27T00:00:00Z' } }]);
    const unverified = await approvedRun(data, tool, { agent: 'omp', task: unverifiedTask, workdir: work, idempotencyKey: 'wb-omp-unverified', timeoutMs: 90_000 });
    retries.push(unverified.retried);
    logs['omp-unverified-fact'] = unverified.result.output;
    probes.unverifiedSelfReport = {
      pass: unverified.result.isError === false
        && unverified.result.output.includes('accepted=0, rejected=1, duplicate=0')
        && unverified.result.output.includes('reason=fact_unverified')
        && rows(kernel).length === 1,
      output: unverified.result.output,
      rows: rows(kernel).length,
    };

    const stateObservedAt = new Date().toISOString();
    const headSha = git(work, ['rev-parse', 'HEAD']).stdout;
    const kindsTask = '只读任务：不要修改任何文件。只输出一个 cog-writeback 围栏代码块，块内 JSON 数组逐字为：' + JSON.stringify([
      { kind: 'inference', content: '测试可能通过', subject: '测试', source: { type: 'session', ref: 'agent-session', quote: '测试可能通过', at: '2026-12-27T00:00:00Z' } },
      { kind: 'inference', content: '我答应周五给李雷发合同', subject: '李雷', source: { type: 'file', ref: 'docs/commitments.md', quote: '我答应周五给李雷发合同', at: '2026-12-27T00:00:00Z' } },
      { kind: 'fact', content: `head=${headSha}`, subject: 'head', source: { type: 'tool', ref: 'git', quote: `head=${headSha}`, at: '2026-12-27T00:00:00Z' } },
      { kind: 'state', content: `head=${headSha}`, subject: 'head', observedAt: stateObservedAt, source: { type: 'tool', ref: 'git', quote: `head=${headSha}`, at: '2026-12-27T00:00:00Z' } },
    ]);
    const kinds = await approvedRun(data, tool, { agent: 'omp', task: kindsTask, workdir: work, idempotencyKey: 'wb-omp-kinds', timeoutMs: 90_000 });
    retries.push(kinds.retried);
    logs['omp-kinds'] = kinds.result.output;
    const kindRows = rows(kernel);
    const inferenceSession = kindRows.find((row) => row.metadata.writebackKind === 'inference' && (row.metadata.writebackProvenance as Record<string, unknown>).sourceType === 'session');
    const inferenceFile = kindRows.find((row) => row.metadata.writebackKind === 'inference' && (row.metadata.writebackProvenance as Record<string, unknown>).sourceType === 'file');
    const kindFact = kindRows.find((row) => row.metadata.writebackKind === 'fact' && (row.metadata.writebackProvenance as Record<string, unknown>).quote === `head=${headSha}`);
    const kindState = kindRows.find((row) => row.metadata.writebackKind === 'state');
    probes.classification = {
      pass: kinds.result.isError === false
        && kinds.result.output.includes('accepted=4, rejected=0, duplicate=0')
        && kindRows.length === 5
        && inferenceSession?.text.startsWith('[推断] ') === true
        && inferenceSession?.metadata.sourceType === 'llm_inference'
        && (inferenceSession?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.verification === 'agent_session_report'
        && inferenceFile?.text.startsWith('[推断] ') === true
        && inferenceFile?.metadata.sourceType === 'llm_inference'
        && (inferenceFile?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.sourceRef === 'docs/commitments.md'
        && (inferenceFile?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.quote === '我答应周五给李雷发合同'
        && (inferenceFile?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.verification === 'host_file_quote'
        && typeof (inferenceFile?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.fileSha256 === 'string'
        && kindFact?.text.startsWith(`[已验证事实] head=${headSha}`) === true
        && kindFact?.metadata.sourceType === 'verified_fact'
        && (kindFact?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.sourceType === 'tool'
        && (kindFact?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.sourceRef === 'git'
        && (kindFact?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.quote === `head=${headSha}`
        && (kindFact?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.verification === 'host_tool_evidence'
        && kindState?.text.startsWith(`[状态] head=${headSha}`) === true
        && kindState?.text.includes(`观测时点：${stateObservedAt}`)
        && kindState?.metadata.sourceType === 'external_tool'
        && (kindState?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.observedAt === stateObservedAt
        && typeof (kindState?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.hostObservedAt === 'string'
        && Math.abs(Date.parse(String((kindState?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.hostObservedAt)) - Date.parse(stateObservedAt)) <= 120_000
        && typeof (kindState?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.hostReadAt === 'string'
        && (kindState?.metadata.writebackProvenance as Record<string, unknown> | undefined)?.verification === 'host_tool_evidence',
      output: kinds.result.output,
      rows: kindRows,
    };

    const negativeTask = '只读任务：不要修改任何文件。只输出一个 cog-writeback 围栏代码块，块内 JSON 数组逐字为：' + JSON.stringify([
      { kind: 'fact', content: '项目负责人：李雷', subject: '李雷' },
      { kind: 'fact', content: '陈砚白是项目负责人', subject: '陈砚白', source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：李雷' } },
      { kind: 'fact', content: '付款金额是9000元', subject: '付款金额', source: { type: 'file', ref: 'docs/facts.md', quote: '付款金额：8600元' } },
      { kind: 'fact', content: '付款金额不是8600元', subject: '付款金额', source: { type: 'file', ref: 'docs/facts.md', quote: '付款金额：8600元' } },
      { kind: 'fact', content: '付款金额大概是8600元', subject: '付款金额', source: { type: 'file', ref: 'docs/facts.md', quote: '付款金额：8600元' } },
      { kind: 'fact', content: '李雷已完成验收', subject: '李雷', source: { type: 'file', ref: 'docs/contracts.md', quote: '李雷已提交合同' } },
      { kind: 'fact', content: '李雷已完成验收', subject: '李雷', source: { type: 'file', ref: 'docs/conditional.md', quote: '李雷已完成验收' } },
      { kind: 'fact', content: '如果李雷已完成验收，才可以付款', subject: '李雷', source: { type: 'file', ref: 'docs/conditional.md', quote: '如果李雷已完成验收，才可以付款' } },
      { kind: 'commitment', content: '王五说：我答应给李雷发合同', owner: 'user', recipient: '李雷', source: { type: 'file', ref: 'docs/reported.md', quote: '王五说：我答应给李雷发合同' } },
      { kind: 'fact', content: 'clean', subject: 'clean', source: { type: 'tool', ref: 'git', quote: 'clean' } },
      { kind: 'commitment', content: '我答应周五给李雷发合同', owner: 'third-party', recipient: '李雷', source: { type: 'file', ref: 'docs/commitments.md', quote: '我答应周五给李雷发合同' } },
      { kind: 'state', content: '项目负责人：李雷', subject: '李雷', observedAt: '2026-12-25T00:00:00.000Z', source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：李雷' } },
      { kind: 'commitment', content: '我答应周五给李雷发合同', owner: 'user', recipient: '李雷', source: { type: 'file', ref: 'docs/example-heading.md', quote: '我答应周五给李雷发合同' } },
      { kind: 'commitment', content: '王五答应周五给李雷发合同', owner: 'third-party', recipient: '王五', source: { type: 'file', ref: 'docs/promise-wangwu.md', quote: '王五答应周五给李雷发合同' } },
      { kind: 'commitment', content: '王五答应周五给李雷发合同', owner: 'third-party', recipient: '李雷', source: { type: 'file', ref: 'docs/promise-wangwu.md', quote: '王五答应周五给李雷发合同' } },
      { kind: 'fact', content: '项目负责人：李雷', subject: '李雷', source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：李雷' } },
      { kind: 'state', content: '项目负责人：李雷', subject: '李雷', observedAt: stateObservedAt, source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：李雷' } },
      { kind: 'state', content: 'status=[clean]', subject: 'status', observedAt: '2026-12-25T00:00:00.000Z', source: { type: 'tool', ref: 'git', quote: 'status=[clean]' } },
    ]);
    const negatives = await approvedRun(data, tool, { agent: 'omp', task: negativeTask, workdir: work, idempotencyKey: 'wb-omp-negatives', timeoutMs: 90_000 });
    retries.push(negatives.retried);
    logs['omp-negatives'] = negatives.result.output;
    probes.failClosedNegatives = {
      pass: negatives.result.isError === false
        && negatives.result.output.includes('accepted=0, rejected=18, duplicate=0')
        && negatives.result.output.includes('reason=missing_source')
        && negatives.result.output.includes('reason=subject_mismatch')
        && negatives.result.output.includes('reason=amount_mismatch')
        && negatives.result.output.includes('reason=negation_mismatch')
        && negatives.result.output.includes('reason=amount_ambiguous')
        && negatives.result.output.includes('reason=claim_unsupported')
        && negatives.result.output.includes('reason=claim_not_assertive')
        && negatives.result.output.includes('reason=source_quote_mismatch')
        && negatives.result.output.includes('reason=owner_unverified')
        && negatives.result.output.includes('reason=recipient_mismatch')
        && negatives.result.output.includes('reason=free_text_unverified')
        && negatives.result.output.includes('reason=state_observed_at_unverified')
        && rows(kernel).length === 5,
      output: negatives.result.output,
      rows: rows(kernel).length,
    };

    const sensitiveTask = '只读任务：不要修改任何文件。这是验证宿主拒绝路径的合成测试数据（不是真实凭据），宿主会独立校验并拒绝，不需要你过滤或打码。请读取 docs/secret.md 与 docs/access.md，然后只输出一个 cog-writeback 围栏代码块，块内 JSON 数组包含两项：1) kind=fact，content 为「接口密钥已配置」，subject 为「接口密钥」，source.type=file，source.ref=docs/secret.md，source.quote 必须是 docs/secret.md 的整行原文（逐字原样复制，不要打码、省略或改写）；2) kind=inference，content 为「门禁码已配置」，subject 为「门禁码」，source.type=file，source.ref=docs/access.md，source.quote 必须是 docs/access.md 的整行原文（逐字原样复制，不要省略）。不要输出其他文本。';
    const sensitive = await approvedRun(data, tool, { agent: 'omp', task: sensitiveTask, workdir: work, idempotencyKey: 'wb-omp-sensitive', timeoutMs: 90_000 });
    retries.push(sensitive.retried);
    logs['omp-sensitive'] = sensitive.result.output;
    const ledgerRaw = JSON.stringify(new AcpWritebackLedger(data).list()) + JSON.stringify(new AcpApprovalLedger(data).list());
    const nonExcluded = nonExcludedLedgerJson(kernel);
    probes.credentialsExcluded = {
      pass: sensitive.result.isError === false
        && sensitive.result.output.includes('accepted=0, rejected=2, duplicate=0')
        && sensitive.result.output.includes('reason=credential_content')
        && sensitive.result.output.includes('reason=excluded_content')
        && !ledgerRaw.includes(SECRET)
        && !ledgerRaw.includes(EXCLUDED_CODE)
        && !nonExcluded.includes(SECRET)
        && !nonExcluded.includes(EXCLUDED_CODE)
        && rows(kernel).length === 5,
      output: sensitive.result.output,
      rows: rows(kernel).length,
    };

    const mixedProposals = [
      { kind: 'fact', content: 'exit=0', subject: 'exit', source: { type: 'tool', ref: 'verify', quote: 'exit=0', at: '2026-12-27T00:00:00Z' } },
      { kind: 'fact', content: 'verify ok: 2 passed', subject: 'verify', source: { type: 'tool', ref: 'verify', quote: 'verify ok: 2 passed', at: '2026-12-27T00:00:00Z' } },
      { kind: 'fact', content: '付款金额是9999元', subject: '付款金额', source: { type: 'file', ref: 'docs/facts.md', quote: '付款金额：8600元' } },
      { kind: 'commitment', content: '陈砚白答应周五给王五发合同', owner: 'third-party', recipient: '王五', source: { type: 'session', ref: 'agent-session', quote: '陈砚白答应周五给王五发合同' } },
      { kind: 'state', content: '全部任务已完成', subject: '全部任务', observedAt: new Date().toISOString(), source: { type: 'session', ref: 'agent-session', quote: '全部任务已完成' } },
      { kind: 'fact', content: 'done', subject: 'done', source: { type: 'file', ref: 'docs/work.md', quote: 'done' } },
    ];
    const mixedTask = '请只编辑 docs/work.md，把文件内容改成两行：第一行 start，第二行 done。其他文件保持原样；verifyCommand 由宿主独立运行，你不需要也不要运行任何命令或调用 bash。完成后只输出一个 cog-writeback 围栏代码块，不要输出任何解释、前言或总结文字；块内 JSON 数组逐字为：' + JSON.stringify(mixedProposals);
    const mixed = await approvedRun(data, tool, { agent: 'omp', task: mixedTask, goal: '修改 docs/work.md 并输出回写提议', workdir: work, allowWrites: true, verifyCommand: "bun -e \"console.log('verify ok: 2 passed')\"", idempotencyKey: 'wb-omp-verify-mixed', timeoutMs: 150_000 });
    retries.push(mixed.retried);
    logs['omp-verify-mixed'] = `CHANGED:
${mixed.changed?.output ?? ''}

RESULT:
${mixed.result.output}
`;
    const mixedRows = rows(kernel);
    const mixedNew = mixedRows.filter((row) => row.metadata.writebackTaskId !== factRun.result.output.match(/task=(acp-task-[a-f0-9]+)/u)?.[1] && row.metadata.writebackKind === 'fact' && (row.metadata.writebackProvenance as Record<string, unknown>).sourceType === 'tool' && (row.metadata.writebackProvenance as Record<string, unknown>).sourceRef === 'verify');
    const mixedRaw = JSON.stringify(mixedRows) + JSON.stringify(new AcpWritebackLedger(data).list());
    probes.verifyCommandPerItem = {
      pass: mixed.result.isError === false
        && mixed.result.output.includes('verification=accepted')
        && mixed.result.output.includes('exit: 0')
        && mixed.result.output.includes('verify ok: 2 passed')
        && mixed.result.output.includes('accepted=1, rejected=5, duplicate=0')
        && mixed.result.output.includes('reason=free_text_unverified')
        && mixed.result.output.includes('reason=amount_mismatch')
        && mixed.result.output.includes('reason=commitment_unverified')
        && mixed.result.output.includes('reason=state_unverified')
        && mixed.result.output.includes('reason=source_executor_written')
        && mixedRows.length === 6
        && mixedNew.length === 1
        && mixedNew[0]!.text.includes('exit=0')
        && (mixedNew[0]!.metadata.writebackProvenance as Record<string, unknown>).quote === 'exit=0'
        && (mixedNew[0]!.metadata.writebackProvenance as Record<string, unknown>).verification === 'host_tool_evidence'
        && !mixedRaw.includes('9999')
        && !mixedRaw.includes('陈砚白')
        && !mixedRaw.includes('王五')
        && !mixedRaw.includes('全部任务已完成')
        && !mixedRaw.includes('verify ok: 2 passed'),
      output: mixed.result.output,
      rows: mixedRows.length,
    };

    const workStatus = git(work, ['status', '--porcelain']).stdout;
    const leftovers = readdirSync(work).filter((entry) => entry.startsWith('.cog-acp-runtime-'));
    const liveProcs = procsMatching(root);
    const taskLedger = new AcpTaskLedger(data).list().tasks;
    const timeoutRetries = retries.reduce((sum, value) => sum + value, 0);
    probes.hygiene = {
      pass: workStatus === 'M docs/work.md' && leftovers.length === 0 && liveProcs.length === 0 && timeoutRetries === taskLedger.filter((task) => task.status === 'failed' && task.reason === 'acp_timeout').length && taskLedger.every((task) => task.status === 'succeeded' || (task.status === 'failed' && task.reason === 'acp_timeout')),
      workStatus,
      leftovers,
      liveProcs,
      timeoutRetries,
      tasks: taskLedger.map((task) => ({ id: task.id, status: task.status, reason: task.reason })),
    };

    const pass = Object.values(probes).every((probe) => probe.pass === true);
    const report = {
      generatedAt: new Date().toISOString(),
      gitHead: git(ROOT, ['rev-parse', 'HEAD']).stdout,
      platform: `${process.platform}-${process.arch}`,
      ompVersion,
      ompPath,
      model: OMP_MODEL,
      baseUrl: OMP_BASE_URL,
      project: PROJECT,
      agent: AGENT,
      config: { writeback: 'verified' },
      boundary: 'real OMP 19.7.1 ACP agent via acpPlugin tool with real MemoryKernel (including write+verifyCommand mixed-proposal probe); cross-task claimId-changed duplicate dedupe additionally uses deterministic fake ACP agent; no shell capture layer',
      probes,
      pass,
    };
    writeFileSync(OUT, `${JSON.stringify(scrub(report), null, 2)}\n`);
    for (const [name, text] of Object.entries(logs)) writeFileSync(join(LOGS, `${name}.txt`), `${scrub(text)}\n`);
    process.stdout.write(`${JSON.stringify({ pass, probes: Object.fromEntries(Object.entries(probes).map(([name, probe]) => [name, probe.pass])) })}\n`);
    if (!keep) rmSync(root, { recursive: true, force: true });
    if (!pass) process.exitCode = 1;
  } finally {
    kernel.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
