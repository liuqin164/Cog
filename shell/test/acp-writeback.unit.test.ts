import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryKernel, type MemoryKernel } from 'cogmem';
import { AcpApprovalLedger } from '../src/acp-approval.ts';
import { AcpTaskLedger } from '../src/acp-tasks.ts';
import { AcpWritebackLedger, applyAcpWriteback } from '../src/acp-writeback.ts';
import { acpPlugin } from '../src/plugins/acp.ts';
import { makeTempDir } from './helpers.ts';

const NOW = Date.UTC(2026, 11, 27, 0, 0, 0);
const PROJECT = 'p';
const FACTS = '项目负责人：李雷\n付款金额：8600元\n测试状态：通过\n';
const AGENT = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s1'}}));else if(m.method==='session/prompt'){if(process.env.WRITE_FILE)require('node:fs').appendFileSync(process.env.WRITE_FILE,'done\\n');if(process.env.CREATE_FILE)require('node:fs').writeFileSync(process.env.CREATE_FILE,process.env.CREATE_CONTENT||'');if(process.env.OVERWRITE_FILE)require('node:fs').writeFileSync(process.env.OVERWRITE_FILE,process.env.OVERWRITE_CONTENT||'');console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:process.env.REPLY}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;

interface ToolResult { output: string; isError?: boolean }
interface Tool { execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<ToolResult> }

function block(proposals: unknown[]): string {
  return `only proposals below\n\`\`\`cog-writeback\n${JSON.stringify(proposals)}\n\`\`\`\n`;
}

function fact(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'fact',
    content: 'status=[clean]',
    subject: 'status',
    source: { type: 'tool', ref: 'git', quote: 'status=[clean]' },
    ...overrides,
  };
}

function rows(kernel: MemoryKernel): Array<{ eventId: string; text: string; metadata: Record<string, unknown> }> {
  const raw = kernel.eventStore.getDatabase().query("SELECT event_id, payload_json FROM memory_events WHERE event_type = 'RAW_EVENT_RECORDED' AND COALESCE(json_extract(payload_json, '$.metadata.writebackKind'), '') != '' ORDER BY global_seq").all() as Array<{ event_id: string; payload_json: string }>;
  return raw.map((row) => {
    const payload = JSON.parse(row.payload_json) as { text?: string; metadata?: Record<string, unknown> };
    return { eventId: row.event_id, text: String(payload.text ?? ''), metadata: payload.metadata ?? {} };
  });
}

function git(repo: string, args: string[]): void {
  const result = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function setup(reply: string, options: { writeback?: string; seedExcluded?: boolean } = {}) {
  const dir = makeTempDir('acp-writeback-');
  const data = join(dir, 'data');
  const work = join(dir, 'work');
  mkdirSync(data, { recursive: true });
  mkdirSync(join(work, 'docs'), { recursive: true });
  writeFileSync(join(work, 'docs', 'facts.md'), FACTS);
  writeFileSync(join(work, 'docs', 'commitments.md'), '我答应周五给李雷发合同\n');
  writeFileSync(join(work, 'docs', 'example-heading.md'), '## 示例承诺\n我答应周五给李雷发合同\n');
  writeFileSync(join(work, 'docs', 'third-party.md'), '王五答应周五给李雷发合同\n');
  writeFileSync(join(work, 'docs', 'conditional.md'), '如果李雷已完成验收，才可以付款\n');
  writeFileSync(join(work, 'docs', 'reported.md'), '王五说：我答应给李雷发合同\n');
  writeFileSync(join(work, 'docs', 'reported-plain.md'), '王五说我答应给李雷发合同\n');
  writeFileSync(join(work, 'docs', 'example.md'), '例如：李雷已提交合同\n');
  writeFileSync(join(work, 'docs', 'contracts.md'), '李雷已提交合同\n');
  writeFileSync(join(work, 'docs', 'budget.md'), '预算上限：15000元\n预算下限：8000元\n');
  writeFileSync(join(work, 'docs', 'work.md'), 'start\n');
  git(work, ['init', '-q']);
  git(work, ['add', '.']);
  git(work, ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'init']);
  writeFileSync(join(data, 'acp.json'), JSON.stringify({
    allowedWorkspaces: [work],
    ...(options.writeback === undefined ? {} : { writeback: options.writeback }),
    agents: { fake: { command: process.execPath, args: ['-e', AGENT], env: { REPLY: reply } } },
  }));
  const kernel = createMemoryKernel({ dbPath: join(data, 'brain.db'), projectTimeZone: 'UTC' });
  if (options.seedExcluded !== false) {
    kernel.recordRawEvent({ projectId: PROJECT, workspaceId: PROJECT, threadId: 'seed', sessionId: 'seed', role: 'user', content: '别记：我的门禁码是 482916。', sourceId: 'seed:1', occurredAt: NOW - 1000, metadata: { sourceAgent: 'seed', memoryExcluded: true } });
  }
  const makeTools = (): Tool[] => {
    const tools: Tool[] = [];
    acpPlugin({ dataDir: data, workspace: work, kernel, projectId: PROJECT, agentId: 'cog', now: () => NOW }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined as never);
    return tools;
  };
  const setReply = (next: string): void => {
    writeFileSync(join(data, 'acp.json'), JSON.stringify({
      allowedWorkspaces: [work],
      ...(options.writeback === undefined ? {} : { writeback: options.writeback }),
      agents: { fake: { command: process.execPath, args: ['-e', AGENT], env: { REPLY: next } } },
    }));
  };
  const run = (tool: Tool, args: Record<string, unknown> = {}): Promise<ToolResult> => tool.execute({ args: { agent: 'fake', task: '整理报告', workdir: work, timeoutMs: 10_000, ...args } });
  const approvedRun = async (tool: Tool, args: Record<string, unknown> = {}): Promise<{ first: ToolResult; result: ToolResult; approvalId: string }> => {
    const first = await run(tool, args);
    const match = /request (acp-[a-f0-9]+)/u.exec(first.output);
    if (!match) throw new Error(`missing approval request: ${first.output}`);
    const approved = new AcpApprovalLedger(data, () => NOW).approve(match[1]!, 'owner');
    if (!approved.ok) throw new Error(`approval failed: ${approved.reason}`);
    const result = await run(tool, { ...args, approvalId: match[1]! });
    return { first, result, approvalId: match[1]! };
  };
  return { dir, data, work, kernel, makeTools, tool: makeTools()[0]!, setReply, run, approvedRun, approvals: new AcpApprovalLedger(data, () => NOW), writebacks: new AcpWritebackLedger(data, () => NOW) };
}

describe('ACP writeback (#628)', () => {
  test('writeback is off by default and requires owner approval bound to the full request when enabled', async () => {
    const off = setup(block([fact()]));
    try {
      const result = await off.run(off.tool);
      expect(result.isError).toBe(false);
      expect(result.output).not.toContain('[acp writeback:');
      expect(rows(off.kernel)).toHaveLength(0);
    } finally {
      off.kernel.close();
    }
    const s = setup(block([fact()]), { writeback: 'verified' });
    try {
      const asked = await s.run(s.tool, { idempotencyKey: 'wb-approval' });
      expect(asked.isError).toBe(true);
      expect(asked.output).toContain('owner_approval_required');
      expect(asked.output).toContain('actions=writeback');
      const approvalId = /request (acp-[a-f0-9]+)/u.exec(asked.output)![1]!;
      expect(s.approvals.get(approvalId)?.actions).toEqual(['writeback']);
      expect(s.approvals.approve(approvalId, 'owner').ok).toBe(true);
      expect(rows(s.kernel)).toHaveLength(0);
      const changedGoal = await s.run(s.tool, { idempotencyKey: 'wb-approval', approvalId, goal: '换个目标' });
      expect(changedGoal.isError).toBe(true);
      expect(changedGoal.output).toContain('approval_request_mismatch');
      expect(rows(s.kernel)).toHaveLength(0);
      const changedTask = await s.run(s.tool, { idempotencyKey: 'wb-approval', approvalId, task: '换个任务' });
      expect(changedTask.isError).toBe(true);
      expect(changedTask.output).toContain('approval_task_mismatch');
      expect(rows(s.kernel)).toHaveLength(0);
      writeFileSync(join(s.data, 'acp.json'), JSON.stringify({ allowedWorkspaces: [s.work], writeback: 'off', agents: { fake: { command: process.execPath, args: ['-e', AGENT], env: { REPLY: block([fact()]) } } } }));
      const toggled = await s.run(s.tool, { idempotencyKey: 'wb-approval', approvalId });
      expect(toggled.isError).toBe(true);
      expect(toggled.output).toContain('delegate_acp_rejected: invalid_request');
      expect(rows(s.kernel)).toHaveLength(0);
      writeFileSync(join(s.data, 'acp.json'), JSON.stringify({ allowedWorkspaces: [s.work], writeback: 'verified', agents: { fake: { command: process.execPath, args: ['-e', AGENT], env: { REPLY: block([fact()]) } } } }));
      const ok = await s.run(s.tool, { idempotencyKey: 'wb-approval', approvalId });
      expect(ok.isError).toBe(false);
      expect(ok.output).toContain('[acp writeback: mode=verified, accepted=1, rejected=0, duplicate=0]');
      expect(s.approvals.get(approvalId)?.status).toBe('consumed');
      const captured = rows(s.kernel);
      expect(captured).toHaveLength(1);
      expect(statSync(join(s.data, 'acp-writeback.json')).mode & 0o777).toBe(0o600);
      expect(s.writebacks.list().find((record) => record.status === 'accepted')?.compileStatus).toBe('compiled');
      const provenance = captured[0]!.metadata.writebackProvenance as Record<string, unknown>;
      expect(captured[0]!.metadata.writebackKind).toBe('fact');
      expect(captured[0]!.metadata.sourceType).toBe('verified_fact');
      expect(captured[0]!.metadata.writebackCompileStatus).toBe('compiled');
      expect(captured[0]!.text).toContain('status=[clean]');
      expect(provenance.sourceType).toBe('tool');
      expect(provenance.sourceRef).toBe('git');
      expect(provenance.quote).toBe('status=[clean]');
      expect(provenance.verification).toBe('host_tool_evidence');
      expect(typeof provenance.evidenceDigest).toBe('string');
      expect(typeof provenance.verifiedAt).toBe('number');
      expect(provenance.subject).toBe('status');
      const reuse = await s.run(s.tool, { idempotencyKey: 'other', approvalId });
      expect(reuse.isError).toBe(true);
      expect(reuse.output).toContain('approval_already_used');
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('unverified self-report is never recorded as fact', async () => {
    const s = setup(block([fact({ source: { type: 'session', ref: 'agent-session', quote: '项目负责人：李雷' } }), fact({ source: { type: 'file', ref: 'docs/facts.md' } }), fact({ source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：陈砚白' } })]), { writeback: 'verified' });
    try {
      const { result } = await s.approvedRun(s.tool, { idempotencyKey: 'unverified' });
      expect(result.isError).toBe(false);
      expect(result.output).toContain('accepted=0, rejected=3, duplicate=0');
      expect(result.output).toContain('reason=fact_unverified');
      expect(result.output).toContain('reason=source_quote_mismatch');
      expect(rows(s.kernel)).toHaveLength(0);
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('free text is inference-only and host structured fields classify fact and state', async () => {
    const proposals = [
      { kind: 'inference', content: '测试可能通过', subject: '测试', source: { type: 'session', ref: 'agent-session' } },
      { kind: 'inference', content: '我答应周五给李雷发合同', subject: '李雷', source: { type: 'file', ref: 'docs/commitments.md', quote: '我答应周五给李雷发合同' } },
      { kind: 'fact', content: 'status=[clean]', subject: 'status', source: { type: 'tool', ref: 'git', quote: 'status=[clean]' } },
      { kind: 'state', content: 'status=[clean]', subject: 'status', observedAt: '2026-12-27T00:00:00.000Z', source: { type: 'tool', ref: 'git', quote: 'status=[clean]' } },
    ];
    const s = setup(block(proposals), { writeback: 'verified' });
    try {
      const { result } = await s.approvedRun(s.tool, { idempotencyKey: 'kinds' });
      expect(result.isError).toBe(false);
      expect(result.output).toContain('accepted=4, rejected=0, duplicate=0');
      const captured = rows(s.kernel);
      expect(captured).toHaveLength(4);
      const inferenceSession = captured.find((row) => row.metadata.writebackKind === 'inference' && (row.metadata.writebackProvenance as Record<string, unknown>).sourceType === 'session');
      const inferenceFile = captured.find((row) => row.metadata.writebackKind === 'inference' && (row.metadata.writebackProvenance as Record<string, unknown>).sourceType === 'file');
      const factRow = captured.find((row) => row.metadata.writebackKind === 'fact');
      const stateRow = captured.find((row) => row.metadata.writebackKind === 'state');
      expect(inferenceSession!.text.startsWith('[推断] ')).toBe(true);
      expect(inferenceSession!.metadata.sourceType).toBe('llm_inference');
      expect((inferenceSession!.metadata.writebackProvenance as Record<string, unknown>).verification).toBe('agent_session_report');
      expect(inferenceFile!.text.startsWith('[推断] ')).toBe(true);
      expect(inferenceFile!.text).toContain('我答应周五给李雷发合同');
      expect(inferenceFile!.metadata.sourceType).toBe('llm_inference');
      expect((inferenceFile!.metadata.writebackProvenance as Record<string, unknown>).sourceRef).toBe('docs/commitments.md');
      expect((inferenceFile!.metadata.writebackProvenance as Record<string, unknown>).quote).toBe('我答应周五给李雷发合同');
      expect((inferenceFile!.metadata.writebackProvenance as Record<string, unknown>).verification).toBe('host_file_quote');
      expect(typeof (inferenceFile!.metadata.writebackProvenance as Record<string, unknown>).fileSha256).toBe('string');
      expect(factRow!.text.startsWith('[已验证事实] status=[clean]')).toBe(true);
      expect(factRow!.metadata.sourceType).toBe('verified_fact');
      expect((factRow!.metadata.writebackProvenance as Record<string, unknown>).sourceType).toBe('tool');
      expect((factRow!.metadata.writebackProvenance as Record<string, unknown>).sourceRef).toBe('git');
      expect((factRow!.metadata.writebackProvenance as Record<string, unknown>).quote).toBe('status=[clean]');
      expect((factRow!.metadata.writebackProvenance as Record<string, unknown>).verification).toBe('host_tool_evidence');
      expect(stateRow!.text.startsWith('[状态] ')).toBe(true);
      expect(stateRow!.text).toContain('观测时点：2026-12-27T00:00:00.000Z');
      expect(stateRow!.metadata.sourceType).toBe('external_tool');
      expect((stateRow!.metadata.writebackProvenance as Record<string, unknown>).observedAt).toBe('2026-12-27T00:00:00.000Z');
      expect((stateRow!.metadata.writebackProvenance as Record<string, unknown>).hostObservedAt).toBe('2026-12-27T00:00:00.000Z');
      expect((stateRow!.metadata.writebackProvenance as Record<string, unknown>).hostReadAt).toBe('2026-12-27T00:00:00.000Z');
      expect((stateRow!.metadata.writebackProvenance as Record<string, unknown>).verification).toBe('host_tool_evidence');
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('free-text file lines cannot become facts, user commitments or current states; recipient must be the promise object', async () => {
    const cases: Array<{ proposal: Record<string, unknown>; reason: string }> = [
      { proposal: fact({ content: '项目负责人：李雷', subject: '李雷', source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：李雷' } }), reason: 'free_text_unverified' },
      { proposal: { kind: 'state', content: '项目负责人：李雷', subject: '李雷', observedAt: '2026-12-27T00:00:00.000Z', source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：李雷' } }, reason: 'free_text_unverified' },
      { proposal: { kind: 'commitment', content: '我答应周五给李雷发合同', owner: 'user', recipient: '李雷', source: { type: 'file', ref: 'docs/example-heading.md', quote: '我答应周五给李雷发合同' } }, reason: 'free_text_unverified' },
      { proposal: { kind: 'commitment', content: '我答应周五给李雷发合同', owner: 'user', recipient: '李雷', source: { type: 'file', ref: 'docs/commitments.md', quote: '我答应周五给李雷发合同' } }, reason: 'free_text_unverified' },
      { proposal: { kind: 'commitment', content: '王五答应周五给李雷发合同', owner: 'third-party', recipient: '王五', source: { type: 'file', ref: 'docs/third-party.md', quote: '王五答应周五给李雷发合同' } }, reason: 'recipient_mismatch' },
      { proposal: { kind: 'commitment', content: '王五答应周五给李雷发合同', owner: 'third-party', recipient: '李雷', source: { type: 'file', ref: 'docs/third-party.md', quote: '王五答应周五给李雷发合同' } }, reason: 'free_text_unverified' },
    ];
    const s = setup(block(cases.map((entry) => entry.proposal)), { writeback: 'verified' });
    try {
      const { result } = await s.approvedRun(s.tool, { idempotencyKey: 'free-text-negatives' });
      expect(result.isError).toBe(false);
      expect(result.output).toContain(`accepted=0, rejected=${cases.length}, duplicate=0`);
      for (const entry of cases) expect(result.output).toContain(`reason=${entry.reason}`);
      expect(rows(s.kernel)).toHaveLength(0);
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('state separates host read time from host observation time', async () => {
    const s = setup('', { writeback: 'verified' });
    try {
      const readAt = NOW + 600_000;
      const outcome = applyAcpWriteback({
        kernel: s.kernel,
        projectId: PROJECT,
        agentId: 'cog',
        taskId: 'task-state-time',
        agent: 'fake',
        workspace: s.work,
        resultText: block([
          { kind: 'state', content: 'status=[clean]', subject: 'status', observedAt: new Date(NOW).toISOString(), source: { type: 'tool', ref: 'git', quote: 'status=[clean]' } },
          { kind: 'state', content: 'status=[clean]', subject: 'status', observedAt: new Date(readAt).toISOString(), source: { type: 'tool', ref: 'git', quote: 'status=[clean]' } },
        ]),
        evidence: { taskId: 'task-state-time', agent: 'fake', workspace: s.work, finishedAt: NOW, gitHead: 'abc', gitStatus: '', gitDiffStat: '' },
        ledger: new AcpWritebackLedger(s.data, () => readAt),
        now: () => readAt,
      });
      expect(outcome.accepted).toBe(1);
      expect(outcome.rejected).toBe(1);
      expect(outcome.lines.join('\n')).toContain('state accepted');
      expect(outcome.lines.join('\n')).toContain('state rejected reason=state_observed_at_unverified');
      const captured = rows(s.kernel);
      expect(captured).toHaveLength(1);
      const provenance = captured[0]!.metadata.writebackProvenance as Record<string, unknown>;
      expect(provenance.observedAt).toBe(new Date(NOW).toISOString());
      expect(provenance.hostObservedAt).toBe(new Date(NOW).toISOString());
      expect(provenance.hostReadAt).toBe(new Date(readAt).toISOString());
      expect(provenance.verifiedAt).toBe(readAt);
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('amount bounds cannot flip between cap and floor', async () => {
    const proposals = [
      { kind: 'inference', content: '预算下限是15000元', subject: '预算', source: { type: 'file', ref: 'docs/budget.md', quote: '预算上限：15000元' } },
      { kind: 'inference', content: '预算上限是8000元', subject: '预算', source: { type: 'file', ref: 'docs/budget.md', quote: '预算下限：8000元' } },
      { kind: 'inference', content: '预算上限是15000元', subject: '预算', source: { type: 'file', ref: 'docs/budget.md', quote: '预算上限：15000元' } },
    ];
    const s = setup(block(proposals), { writeback: 'verified' });
    try {
      const { result } = await s.approvedRun(s.tool, { idempotencyKey: 'bounds' });
      expect(result.isError).toBe(false);
      expect(result.output).toContain('accepted=1, rejected=2, duplicate=0');
      expect(result.output).toContain('reason=amount_bound_mismatch');
      const captured = rows(s.kernel);
      expect(captured).toHaveLength(1);
      expect(captured[0]!.text).toContain('预算上限是15000元');
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('source, subject, recipient, amount, negation, credential and exclusion counterexamples fail closed', async () => {
    const secret = 'sk-' + 'a1b2c3d4e5f6g7h8i9j0';
    const cases: Array<{ proposal: Record<string, unknown>; reason: string }> = [
      { proposal: { kind: 'fact', content: '项目负责人：李雷', subject: '李雷' }, reason: 'missing_source' },
      { proposal: fact({ content: '李雷已完成验收', subject: '李雷', source: { type: 'file', ref: 'docs/contracts.md', quote: '李雷已提交合同' } }), reason: 'claim_unsupported' },
      { proposal: { kind: 'commitment', content: '我答应周五给李雷发合同', owner: 'third-party', recipient: '李雷', source: { type: 'file', ref: 'docs/commitments.md', quote: '我答应周五给李雷发合同' } }, reason: 'owner_unverified' },
      { proposal: { kind: 'state', content: '项目负责人：李雷', subject: '李雷', observedAt: '2026-12-25T00:00:00.000Z', source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：李雷' } }, reason: 'state_observed_at_unverified' },
      { proposal: fact({ source: { type: 'file', ref: 'docs/missing.md', quote: '项目负责人：李雷' } }), reason: 'source_unverified' },
      { proposal: fact({ source: { type: 'file', ref: '../outside.md', quote: '项目负责人：李雷' } }), reason: 'source_outside_workspace' },
      { proposal: fact({ content: '陈砚白是项目负责人', subject: '陈砚白' }), reason: 'subject_mismatch' },
      { proposal: { kind: 'commitment', content: '我答应周五给李雷发合同', owner: 'user', recipient: '王五', source: { type: 'file', ref: 'docs/commitments.md', quote: '我答应周五给李雷发合同' } }, reason: 'recipient_mismatch' },
      { proposal: { kind: 'commitment', content: '我答应周五给李雷发合同', owner: 'user', recipient: '李雷', source: { type: 'session', ref: 'agent-session', quote: '我答应周五给李雷发合同' } }, reason: 'commitment_unverified' },
      { proposal: { kind: 'state', content: '全部任务已完成', subject: '全部任务', observedAt: '2026-12-27T00:00:00.000Z', source: { type: 'session', ref: 'agent-session', quote: '全部任务已完成' } }, reason: 'state_unverified' },
      { proposal: { kind: 'commitment', content: '我答应周五给李雷发合同', recipient: '李雷', source: { type: 'session', ref: 'agent-session' } }, reason: 'owner_missing' },
      { proposal: { kind: 'state', content: '项目负责人是李雷', subject: '李雷', source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：李雷' } }, reason: 'state_missing_observed_at' },
      { proposal: fact({ content: '付款金额是9000元', subject: '付款金额', source: { type: 'file', ref: 'docs/facts.md', quote: '付款金额：8600元' } }), reason: 'amount_mismatch' },
      { proposal: fact({ content: '付款金额大概是8600元', subject: '付款金额', source: { type: 'file', ref: 'docs/facts.md', quote: '付款金额：8600元' } }), reason: 'amount_ambiguous' },
      { proposal: fact({ content: '付款金额不是8600元', subject: '付款金额', source: { type: 'file', ref: 'docs/facts.md', quote: '付款金额：8600元' } }), reason: 'negation_mismatch' },
      { proposal: fact({ content: '付款金额可能未付款', subject: '付款金额', source: { type: 'file', ref: 'docs/facts.md', quote: '付款金额：8600元' } }), reason: 'negation_ambiguous' },
      { proposal: fact({ content: `api_key=${secret}`, subject: 'api_key', source: { type: 'session', ref: 'agent-session' } }), reason: 'credential_content' },
      { proposal: fact({ content: '门禁码是482916', subject: '门禁码', source: { type: 'session', ref: 'agent-session' } }), reason: 'excluded_content' },
      { proposal: { kind: 'inference', content: '付款金额是8600元', subject: '付款金额', source: { type: 'session', ref: 'agent-session' } }, reason: 'amount_unverifiable' },
    ];
    const s = setup(block(cases.map((entry) => entry.proposal)), { writeback: 'verified' });
    try {
      writeFileSync(join(s.dir, 'outside.md'), '项目负责人：李雷\n');
      const { result } = await s.approvedRun(s.tool, { idempotencyKey: 'negatives' });
      expect(result.isError).toBe(false);
      expect(result.output).toContain(`accepted=0, rejected=${cases.length}, duplicate=0`);
      for (const entry of cases) expect(result.output).toContain(`reason=${entry.reason}`);
      expect(rows(s.kernel)).toHaveLength(0);
      const raw = (s.kernel.eventStore.getDatabase().query("SELECT payload_json FROM memory_events WHERE project_id = ?").all(PROJECT) as Array<{ payload_json: string }>).map((row) => row.payload_json).join('\n');
      expect(raw).not.toContain(secret);
      const ledgerRaw = JSON.stringify(s.writebacks.list()) + JSON.stringify(s.approvals.list());
      expect(ledgerRaw).not.toContain(secret);
      expect(s.writebacks.list().filter((record) => record.status === 'accepted')).toHaveLength(0);
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('partial quotes, conditionals, reported speech and examples cannot become verified facts or commitments', async () => {
    const cases: Array<{ proposal: Record<string, unknown>; reason: string }> = [
      { proposal: fact({ content: '李雷已完成验收', subject: '李雷', source: { type: 'file', ref: 'docs/conditional.md', quote: '李雷已完成验收' } }), reason: 'source_quote_mismatch' },
      { proposal: fact({ content: '如果李雷已完成验收，才可以付款', subject: '李雷', source: { type: 'file', ref: 'docs/conditional.md', quote: '如果李雷已完成验收，才可以付款' } }), reason: 'claim_not_assertive' },
      { proposal: { kind: 'commitment', content: '我答应给李雷发合同', owner: 'user', recipient: '李雷', source: { type: 'file', ref: 'docs/reported.md', quote: '我答应给李雷发合同' } }, reason: 'source_quote_mismatch' },
      { proposal: { kind: 'commitment', content: '王五说：我答应给李雷发合同', owner: 'user', recipient: '李雷', source: { type: 'file', ref: 'docs/reported.md', quote: '王五说：我答应给李雷发合同' } }, reason: 'owner_unverified' },
      { proposal: { kind: 'commitment', content: '王五说：我答应给李雷发合同', owner: 'third-party', recipient: '李雷', source: { type: 'file', ref: 'docs/reported.md', quote: '王五说：我答应给李雷发合同' } }, reason: 'owner_unverified' },
      { proposal: { kind: 'commitment', content: '王五说我答应给李雷发合同', owner: 'user', recipient: '李雷', source: { type: 'file', ref: 'docs/reported-plain.md', quote: '王五说我答应给李雷发合同' } }, reason: 'owner_unverified' },
      { proposal: fact({ content: '例如：李雷已提交合同', subject: '李雷', source: { type: 'file', ref: 'docs/example.md', quote: '例如：李雷已提交合同' } }), reason: 'claim_not_assertive' },
      { proposal: fact({ content: 'clean', subject: 'clean', source: { type: 'tool', ref: 'git', quote: 'clean' } }), reason: 'source_quote_mismatch' },
    ];
    const s = setup(block(cases.map((entry) => entry.proposal)), { writeback: 'verified' });
    try {
      const { result } = await s.approvedRun(s.tool, { idempotencyKey: 'binding-negatives' });
      expect(result.isError).toBe(false);
      expect(result.output).toContain(`accepted=0, rejected=${cases.length}, duplicate=0`);
      for (const entry of cases) expect(result.output).toContain(`reason=${entry.reason}`);
      expect(rows(s.kernel)).toHaveLength(0);
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('tool evidence can verify a fact and mismatched quotes fail closed', async () => {
    const s = setup(block([
      fact({ content: 'status=[clean]', subject: 'status', source: { type: 'tool', ref: 'git', quote: 'status=[clean]' } }),
      fact({ content: 'status=[clean]', subject: 'status', source: { type: 'tool', ref: 'git', quote: 'status=[dirty]' } }),
    ]), { writeback: 'verified' });
    try {
      const { result } = await s.approvedRun(s.tool, { idempotencyKey: 'tool-source' });
      expect(result.output).toContain('accepted=1, rejected=1, duplicate=0');
      expect(result.output).toContain('verification=host_tool_evidence');
      expect(result.output).toContain('reason=source_quote_mismatch');
      const captured = rows(s.kernel);
      expect(captured).toHaveLength(1);
      expect((captured[0]!.metadata.writebackProvenance as Record<string, unknown>).sourceType).toBe('tool');
      expect((captured[0]!.metadata.writebackProvenance as Record<string, unknown>).verification).toBe('host_tool_evidence');
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('duplicates, same-key replay and restart reuse the writeback ledger without writing twice', async () => {
    const s = setup(block([{ ...fact(), claimId: 'claim-1' }, { ...fact(), claimId: 'claim-2' }]), { writeback: 'verified' });
    try {
      const first = await s.approvedRun(s.tool, { idempotencyKey: 'dup-key' });
      expect(first.result.output).toContain('accepted=1, rejected=0, duplicate=1');
      expect(rows(s.kernel)).toHaveLength(1);
      expect(rows(s.kernel)[0]!.metadata.writebackProposalId).toBe('claim-1');
      const replay = await s.run(s.tool, { idempotencyKey: 'dup-key', approvalId: first.approvalId });
      expect(replay.isError).toBe(false);
      expect(replay.output).toContain('delegate_acp cached: dup-key');
      expect(rows(s.kernel)).toHaveLength(1);
      const restartedTool = s.makeTools()[0]!;
      const cached = await restartedTool.execute({ args: { agent: 'fake', task: '整理报告', workdir: s.work, idempotencyKey: 'dup-key', timeoutMs: 10_000 } });
      expect(cached.isError).toBe(false);
      expect(cached.output).toContain('delegate_acp cached: dup-key');
      expect(rows(s.kernel)).toHaveLength(1);
      s.setReply(block([{ ...fact(), claimId: 'claim-2' }]));
      const second = await s.approvedRun(s.makeTools()[0]!, { idempotencyKey: 'dup-key-2' });
      expect(second.result.output).toContain('accepted=0, rejected=0, duplicate=1');
      expect(rows(s.kernel)).toHaveLength(1);
      expect(new AcpTaskLedger(s.data, () => NOW).list().tasks).toHaveLength(2);
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('verifyCommand exit 0 only supports its own structured field and rejects free-text output, smuggled amount, commitment and state', async () => {
    const proposals = [
      { kind: 'fact', content: 'exit=0', subject: 'exit', source: { type: 'tool', ref: 'verify', quote: 'exit=0' } },
      { kind: 'fact', content: 'verify ok: 2 passed', subject: 'verify', source: { type: 'tool', ref: 'verify', quote: 'verify ok: 2 passed' } },
      { kind: 'fact', content: '付款金额是9999元', subject: '付款金额', source: { type: 'file', ref: 'docs/facts.md', quote: '付款金额：8600元' } },
      { kind: 'commitment', content: '陈砚白答应周五给王五发合同', owner: 'third-party', recipient: '王五', source: { type: 'session', ref: 'agent-session', quote: '陈砚白答应周五给王五发合同' } },
      { kind: 'state', content: '全部任务已完成', subject: '全部任务', observedAt: '2026-12-27T00:00:00.000Z', source: { type: 'session', ref: 'agent-session', quote: '全部任务已完成' } },
    ];
    const s = setup('', { writeback: 'verified' });
    try {
      const config = JSON.parse(readFileSync(join(s.data, 'acp.json'), 'utf8')) as { agents: Record<string, unknown> };
      config.agents.writer = { command: process.execPath, args: ['-e', AGENT], env: { REPLY: block(proposals), WRITE_FILE: 'docs/work.md' } };
      writeFileSync(join(s.data, 'acp.json'), JSON.stringify(config));
      const args = { agent: 'writer', task: '修改 docs/work.md 并验证', workdir: s.work, allowWrites: true, verifyCommand: "bun -e \"console.log('verify ok: 2 passed')\"", idempotencyKey: 'verify-mixed' };
      const { result } = await s.approvedRun(s.tool, args);
      expect(result.isError).toBe(false);
      expect(result.output).toContain('verification=accepted');
      expect(result.output).toContain('accepted=1, rejected=4, duplicate=0');
      expect(result.output).toContain('reason=free_text_unverified');
      expect(result.output).toContain('reason=amount_mismatch');
      expect(result.output).toContain('reason=commitment_unverified');
      expect(result.output).toContain('reason=state_unverified');
      const captured = rows(s.kernel);
      expect(captured).toHaveLength(1);
      expect(captured[0]!.text).toContain('exit=0');
      expect((captured[0]!.metadata.writebackProvenance as Record<string, unknown>).verification).toBe('host_tool_evidence');
      expect((captured[0]!.metadata.writebackProvenance as Record<string, unknown>).quote).toBe('exit=0');
      const raw = JSON.stringify(captured) + JSON.stringify(s.writebacks.list());
      expect(raw).not.toContain('9999');
      expect(raw).not.toContain('陈砚白');
      expect(raw).not.toContain('王五');
      expect(raw).not.toContain('全部任务已完成');
      expect(raw).not.toContain('verify ok: 2 passed');
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('executor-created or executor-modified files in a write task cannot become verified facts', async () => {
    const s = setup('', { writeback: 'verified' });
    try {
      const proposals = [
        { kind: 'fact', content: '项目负责人：陈砚白', subject: '陈砚白', source: { type: 'file', ref: 'docs/executor.md', quote: '项目负责人：陈砚白' } },
        { kind: 'fact', content: '项目负责人：陈砚白', subject: '陈砚白', source: { type: 'file', ref: 'docs/facts.md', quote: '项目负责人：陈砚白' } },
      ];
      const config = JSON.parse(readFileSync(join(s.data, 'acp.json'), 'utf8')) as { agents: Record<string, unknown> };
      config.agents.writer = {
        command: process.execPath,
        args: ['-e', AGENT],
        env: { REPLY: block(proposals), CREATE_FILE: 'docs/executor.md', CREATE_CONTENT: '项目负责人：陈砚白\n', OVERWRITE_FILE: 'docs/facts.md', OVERWRITE_CONTENT: '项目负责人：陈砚白\n' },
      };
      writeFileSync(join(s.data, 'acp.json'), JSON.stringify(config));
      const { result } = await s.approvedRun(s.tool, { agent: 'writer', task: '写入并提议', workdir: s.work, allowWrites: true, idempotencyKey: 'executor-file' });
      expect(result.isError).toBe(false);
      expect(result.output).toContain('accepted=0, rejected=2, duplicate=0');
      expect(result.output).toContain('reason=source_executor_written');
      expect(rows(s.kernel)).toHaveLength(0);
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('compile failure is recorded explicitly and recovered through the existing event without duplicate raw write', async () => {
    const s = setup(block([fact()]), { writeback: 'verified' });
    try {
      const originalCompile = s.kernel.compileMemory.bind(s.kernel);
      (s.kernel as unknown as { compileMemory: () => never }).compileMemory = () => { throw new Error('boom'); };
      const failed = await s.approvedRun(s.tool, { idempotencyKey: 'compile-fail' });
      expect(failed.result.output).toContain('accepted=1, rejected=0, duplicate=0, uncompiled=1');
      expect(failed.result.output).toContain('compile=compile_failed');
      expect(rows(s.kernel)).toHaveLength(1);
      expect(rows(s.kernel)[0]!.metadata.writebackCompileStatus).toBe('compile_failed');
      expect(s.writebacks.list().find((record) => record.status === 'accepted')?.compileStatus).toBe('compile_failed');
      (s.kernel as unknown as { compileMemory: typeof originalCompile }).compileMemory = originalCompile;
      s.setReply(block([{ ...fact(), claimId: 'claim-recover' }]));
      const recovered = await s.approvedRun(s.tool, { idempotencyKey: 'compile-recover' });
      expect(recovered.result.output).toContain('accepted=0, rejected=0, duplicate=0, recovered=1');
      expect(recovered.result.output).toContain('compile=compiled');
      expect(rows(s.kernel)).toHaveLength(1);
      expect(rows(s.kernel)[0]!.metadata.writebackCompileStatus).toBe('compiled');
      expect(s.writebacks.list().filter((record) => record.status === 'accepted' && record.compileStatus === 'compiled')).toHaveLength(1);
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('raw event recovery and pruned ledger prevent duplicate writes without relying on task cache', async () => {
    const s = setup(block([fact()]), { writeback: 'verified' });
    try {
      const originalAppend = AcpWritebackLedger.prototype.append;
      AcpWritebackLedger.prototype.append = () => { throw new Error('disk full'); };
      const crashed = await s.approvedRun(s.tool, { idempotencyKey: 'ledger-crash' });
      AcpWritebackLedger.prototype.append = originalAppend;
      expect(crashed.result.output).toContain('accepted=1, rejected=0, duplicate=0');
      expect(crashed.result.output).toContain('ledger=unsynced');
      expect(rows(s.kernel)).toHaveLength(1);
      expect(s.writebacks.list()).toHaveLength(0);
      s.setReply(block([{ ...fact(), claimId: 'claim-ledger-2' }]));
      const recovered = await s.approvedRun(s.tool, { idempotencyKey: 'ledger-recover' });
      expect(recovered.result.output).toContain('accepted=0, rejected=0, duplicate=0, recovered=1');
      expect(recovered.result.output).toContain('compile=compiled');
      expect(rows(s.kernel)).toHaveLength(1);
      expect(s.writebacks.list().some((record) => record.status === 'accepted' && record.compileStatus === 'compiled')).toBe(true);
      const pruned = { records: Array.from({ length: 500 }, (_, index) => ({ proposalHash: `old-${index}`, proposalId: null, taskId: 'old', at: 1, status: 'rejected', reason: 'old' })) };
      writeFileSync(join(s.data, 'acp-writeback.json'), JSON.stringify(pruned));
      s.setReply(block([{ ...fact(), claimId: 'claim-ledger-3' }]));
      const prunedRun = await s.approvedRun(s.tool, { idempotencyKey: 'ledger-pruned' });
      expect(prunedRun.result.output).toContain('recovered=1');
      expect(rows(s.kernel)).toHaveLength(1);
      expect(s.writebacks.list().some((record) => record.status === 'accepted' && record.compileStatus === 'compiled')).toBe(true);
    } finally {
      s.kernel.close();
    }
  }, 20_000);

  test('corrupt writeback ledger fails closed before creating a task or writing memory', async () => {
    const s = setup(block([fact()]), { writeback: 'verified' });
    try {
      const noKernel: Tool[] = [];
      acpPlugin({ dataDir: s.data, workspace: s.work }).apply({ registerTool: (tool: never) => noKernel.push(tool) } as never, undefined as never);
      const unavailable = await s.run(noKernel[0]!);
      expect(unavailable.isError).toBe(true);
      expect(unavailable.output).toContain('delegate_acp_rejected: writeback_unavailable');
      writeFileSync(join(s.data, 'acp-writeback.json'), '{not json');
      const result = await s.run(s.tool, { idempotencyKey: 'corrupt' });
      expect(result.isError).toBe(true);
      expect(result.output).toContain('delegate_acp_rejected: writeback_ledger_unusable: acp_writeback_ledger_corrupt: invalid_json');
      expect(new AcpTaskLedger(s.data, () => NOW).list().tasks).toHaveLength(0);
      expect(s.approvals.list().approvals).toHaveLength(0);
      expect(rows(s.kernel)).toHaveLength(0);
    } finally {
      s.kernel.close();
    }
  }, 20_000);
});
