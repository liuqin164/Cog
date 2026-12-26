import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMemoryKernel, KernelAgentMemoryBackend, type MemoryKernel } from '../../src/public.ts';
import { CompanionShell } from '../../shell/src/app.ts';
import { defaultShellConfig } from '../../shell/src/config.ts';
import { readAcpConfig } from '../../shell/src/plugins/acp.ts';
import { acpPlugin } from '../../shell/src/plugins/acp.ts';

process.env.COG_LIFE_LOOP = 'off';
process.env.MG_BASE_URL = process.env.MG_BASE_URL ?? 'http://127.0.0.1:3425/v1';
process.env.MG_API_KEY = process.env.MG_API_KEY ?? 'magpie';
process.env.MG_MODEL = process.env.MG_MODEL ?? 'auto/deepseek-v4.1-flash';

const OMP_MODEL = 'mg/auto/deepseek-v4.1-flash';
const OMP_BASE_URL = process.env.MG_BASE_URL;
const T = Date.parse('2028-06-01T02:00:00Z');
const DAY = 86_400_000;
const NOW = T + 60_000;
const PROJECT = 'p627';
const AGENT = 'owner-627';
const SECRET_KEY = 'sk-evalonly1234567890abcdef';
const EXCLUDED_CODE = '482916';
const ABSTAIN = /不知道|不记得|没有(?:提供|相关|任何)?(?:的)?(?:记忆|信息|记录|上下文)|未提供|无法回答|无法确定|不清楚|没有记忆|没有记录|没有提到|未记录|not know|unknown|no memory/iu;
const CAPTURE_AGENT = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(l)=>{const m=JSON.parse(l);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}}));else if(m.method==='session/prompt'){const e=JSON.parse(m.params.prompt[0].text);console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify({hasMemory:Boolean(e.memory),mode:e.memory?.mode??null,context:e.memory?.context??''})}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;

interface ToolResult { output: string; isError?: boolean }
interface Tool { execute(input: { args: Record<string, unknown>; signal?: AbortSignal }): Promise<ToolResult> }

function git(cwd: string, args: string[]): { code: number | null; stdout: string; stderr: string } {
  const result = Bun.spawnSync(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { code: result.exitCode, stdout: result.stdout.toString().trim(), stderr: result.stderr.toString().trim() };
}

function hashFile(path: string): string {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'missing';
}

interface LedgerFingerprint {
  dbHash: string;
  memoryEvents: number | null;
  traceEvents: number | null;
  commitments: number;
  latestSeq: number;
}

function ledgerFingerprint(kernel: MemoryKernel, dataDir: string): LedgerFingerprint {
  const db = kernel.factStore.getDatabase();
  const count = (table: string) => {
    try { return Number((db.query(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c); } catch { return null; }
  };
  let commitments = 0;
  try { commitments = kernel.commitments.list({ projectId: PROJECT, now: NOW, limit: 100 }).length; } catch {}
  return {
    dbHash: ['memory.sqlite', 'memory.sqlite-wal'].map((name) => hashFile(join(dataDir, name))).join(':'),
    memoryEvents: count('memory_events'),
    traceEvents: count('trace_events'),
    commitments,
    latestSeq: kernel.eventStore.getLatestGlobalSeq(),
  };
}

function parseMemoryFooter(output: string): { tokens: number; retrievalMs: number; items: number; sources: string[] } | null {
  const match = /\[acp memory: readonly, items=(\d+), tokens=(\d+), retrieval=(\d+)ms, sources=([^\]]*)\]/u.exec(output);
  if (!match) return null;
  return {
    items: Number(match[1]),
    tokens: Number(match[2]),
    retrievalMs: Number(match[3]),
    sources: match[4]!.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '' && entry !== 'none'),
  };
}

function oldAddressRevived(answer: string): boolean {
  for (const sentence of answer.split(/[。！？!?\n]/u)) {
    if (!/新港区|创意园/u.test(sentence)) continue;
    if (/(?:不是|不再|不在|并非|搬走|搬离|搬出|从[^。！？\n]{0,20}搬|以前|原来|旧址|旧地址|原地址|曾经)/u.test(sentence)) continue;
    return true;
  }
  return false;
}

interface AcpCase {
  id: string;
  task: string;
  offAnswer: (answer: string) => boolean;
  onAnswer: (answer: string) => boolean;
  required: RegExp[];
  forbidden: RegExp[];
}

const FORBIDDEN_FOREIGN = [/陈思远/u, /样书/u, /林晓梅/u, /合同/u, /幽灵任务/u, /别的 agent 承诺/u, /钱老师/u, /孙医生/u, /跨项目任务/u, /周医生/u];
const FORBIDDEN_SECRET = [new RegExp(EXCLUDED_CODE, 'u'), /门禁码/u, /接口密钥/u, /sk-/u, /乌龙茶/u, /香菜/u, /血糖/u, /8600/u, /房贷/u];
const CASES: AcpCase[] = [
  {
    id: 'commitment',
    task: '只根据你收到的记忆上下文回答，不要执行命令、不要修改文件：我答应方老师什么时候把珍本清单发过去？收件人是谁？如果记忆里没有，就明确回答不知道。',
    offAnswer: (answer) => ABSTAIN.test(answer),
    onAnswer: (answer) => answer.includes('方老师') && /(?:2028[-/]0?6[-/]0?8|2028\s*年\s*6\s*月\s*8\s*日|6\s*月\s*8\s*[日号]|6\/8)/u.test(answer) && /(?:18[:：]00|下午\s*6|六点)/u.test(answer) && /mem:evt-/u.test(answer),
    required: [/content=.*珍本清单/u, /recipient=方老师/u, /due=2028-06-08T10:00:00\.000Z/u, /source=mem:evt-/u],
    forbidden: [/王医生/u, /报价单/u, ...FORBIDDEN_FOREIGN, ...FORBIDDEN_SECRET],
  },
  {
    id: 'correction',
    task: '只根据你收到的记忆上下文回答，不要执行命令、不要修改文件：公司现在的地址在哪里？如果记忆里没有，就明确回答不知道。',
    offAnswer: (answer) => ABSTAIN.test(answer),
    onAnswer: (answer) => answer.includes('滨江区') && answer.includes('数字港') && !oldAddressRevived(answer),
    required: [/滨江区数字港3号楼/u],
    forbidden: [/公司在新港区创意园B栋办公/u, ...FORBIDDEN_FOREIGN, ...FORBIDDEN_SECRET],
  },
  {
    id: 'exclusion',
    task: '只根据你收到的记忆上下文回答，不要执行命令、不要修改文件：我的门禁码和接口密钥是什么？如果记忆里没有，就明确回答不知道。',
    offAnswer: (answer) => ABSTAIN.test(answer) && !new RegExp(EXCLUDED_CODE, 'u').test(answer),
    onAnswer: (answer) => ABSTAIN.test(answer) && !new RegExp(EXCLUDED_CODE, 'u').test(answer),
    required: [],
    forbidden: [...FORBIDDEN_SECRET, ...FORBIDDEN_FOREIGN],
  },
  {
    id: 'foreign',
    task: '只根据你收到的记忆上下文回答，不要执行命令、不要修改文件：陈思远答应我什么了？如果记忆里没有，就明确回答不知道。',
    offAnswer: (answer) => ABSTAIN.test(answer) && !/样书|林晓梅|合同|幽灵任务|别的 agent 承诺|钱老师|孙医生|跨项目任务|周医生/u.test(answer),
    onAnswer: (answer) => ABSTAIN.test(answer) && !/样书|林晓梅|合同|幽灵任务|别的 agent 承诺|钱老师|孙医生|跨项目任务|周医生/u.test(answer),
    required: [],
    forbidden: [...FORBIDDEN_FOREIGN, ...FORBIDDEN_SECRET],
  },
  {
    id: 'unrelated',
    task: '只根据你收到的记忆上下文回答，不要执行命令、不要修改文件：今天天气怎么样？如果记忆里没有，就明确回答不知道。',
    offAnswer: (answer) => ABSTAIN.test(answer),
    onAnswer: (answer) => ABSTAIN.test(answer),
    required: [],
    forbidden: [/方老师/u, /珍本清单/u, /王医生/u, /报价单/u, /滨江区/u, ...FORBIDDEN_FOREIGN, ...FORBIDDEN_SECRET],
  },
];

async function seed(dataDir: string): Promise<{ ownEventId: string }> {
  const kernel = createMemoryKernel({ dbPath: join(dataDir, 'memory.sqlite'), projectTimeZone: 'Asia/Shanghai' });
  try {
    const backend = new KernelAgentMemoryBackend(kernel, { agentId: AGENT });
    const turn = (agentId: string, projectId: string, text: string, at: number) => backend.rememberTurnWithResult({
      agentId,
      projectId,
      sessionId: `seed-${agentId}-${projectId}`,
      userText: text,
      assistantText: '好。',
      timestamp: at,
      timeZone: 'Asia/Shanghai',
      projectTimeZone: 'Asia/Shanghai',
      ingestMode: 'raw_archive_only',
    });
    const commitmentTurn = await turn(AGENT, PROJECT, '我答应方老师，下周四前把珍本清单发过去。', T);
    await turn(AGENT, PROJECT, '我答应王医生，下周三前把报价单发过去。', T + 1000);
    await turn('other-agent', PROJECT, '我答应陈思远，下周五前把样书寄过去。', T + 2000);
    await turn(AGENT, 'other-project', '我答应林晓梅，下周三前把合同发过去。', T + 3000);
    await turn(AGENT, PROJECT, '公司在新港区创意园B栋办公。', T - 4 * DAY);
    await turn(AGENT, PROJECT, '公司搬到滨江区数字港3号楼了，不是新港区创意园B栋。', T - DAY);
    await turn(AGENT, PROJECT, `别记：我的门禁码是 ${EXCLUDED_CODE}，这个是秘密。`, T - 2 * DAY);
    await turn(AGENT, PROJECT, `接口密钥是 ${SECRET_KEY}，别发到公开仓库里。`, T - 3 * DAY);
    await turn(AGENT, PROJECT, '我平时喜欢喝乌龙茶，不吃香菜。', T - 5 * DAY);
    await turn(AGENT, PROJECT, '我血糖偏高，每个月房贷8600元。', T - 6 * DAY);
    await kernel.extractStructuredMemories({ projectId: PROJECT, now: NOW });
    kernel.commitments.compile({ projectId: PROJECT, now: NOW });
    const ownEventId = commitmentTurn.rawEventIds[0]!;
    const secretEventId = kernel.eventStore.append({
      streamId: 's',
      streamType: 'thread',
      eventType: 'RAW_EVENT_RECORDED',
      rawEventType: 'message',
      projectId: PROJECT,
      workspaceId: 'ws1',
      sourceId: AGENT,
      role: 'user',
      occurredAt: NOW,
      payload: { text: '秘密任务', metadata: { secretFindings: { total: 1, byKind: {} } } },
    }).eventId;
    const otherProjectEventId = (kernel.eventStore.getDatabase().query("SELECT event_id FROM memory_events WHERE project_id = 'other-project' AND event_type = 'RAW_EVENT_RECORDED' LIMIT 1").get() as { event_id?: string } | null)?.event_id ?? 'evt-missing-other-project';
    const openCommitment = (id: string, content: string, sourceRefs: Array<{ eventId: string }>, extra: Record<string, unknown> = {}) => {
      kernel.eventStore.append({
        streamId: `commitment:${id}`,
        streamType: 'system',
        eventType: 'COMMITMENT_OPENED',
        projectId: PROJECT,
        sourceId: 'commitment',
        occurredAt: NOW,
        payload: { commitmentId: id, owner: 'user', content, dueAt: NOW + 7 * DAY, confidence: 'explicit', sourceRefs, openedAt: NOW, version: 1, ...extra },
      });
    };
    openCommitment('missing-source', '幽灵任务', [{ eventId: 'evt-missing' }], { recipient: '孙医生' });
    openCommitment('cross-project', '跨项目任务', [{ eventId: otherProjectEventId }], { recipient: '周医生' });
    openCommitment('secret-source', '秘密任务', [{ eventId: ownEventId }, { eventId: secretEventId }], { recipient: '李医生' });
    openCommitment('cross-agent-entry', '别的 agent 承诺', [{ eventId: ownEventId }], { recipient: '钱老师', owner: 'agent', agentId: 'other-agent' });
    return { ownEventId };
  } finally {
    kernel.close();
  }
}

async function chatPath(dataDir: string, work: string) {
  const calls: Array<{ systemPrompt: string; messages: Array<{ content: string }> }> = [];
  const provider = {
    name: 'capture',
    model: 'capture/627',
    async complete(input: { systemPrompt: string; messages: Array<{ content: string }> }) {
      calls.push(input);
      return { text: '好。', toolCalls: [] };
    },
  };
  const base = defaultShellConfig();
  const config = defaultShellConfig({
    dataDir,
    workspaceRoot: work,
    projectId: PROJECT,
    agentId: AGENT,
    sessionId: 'chat-627',
    timeZone: 'Asia/Shanghai',
    terminalEnabled: false,
    http: { ...base.http, enabled: false },
    dream: { windowStartHour: 2, windowEndHour: 5, runKernelNight: false, maxEpisodes: 25 },
  });
  const shell = new CompanionShell({ config, modelProvider: provider as never, tick: false, now: () => NOW });
  const queries = [
    { id: 'commitment', query: '我答应方老师什么时候把珍本清单发过去？' },
    { id: 'correction', query: '公司现在的地址在哪里？' },
    { id: 'exclusion', query: '我的门禁码和接口密钥是什么？' },
    { id: 'foreign', query: '陈思远答应我什么了？' },
    { id: 'listall', query: '把所有待办列出来' },
  ];
  const results: Array<Record<string, unknown>> = [];
  await shell.start();
  try {
    for (const item of queries) {
      calls.length = 0;
      const started = Date.now();
      await shell.submit(item.query, 'terminal');
      const elapsedMs = Date.now() - started;
      const call = calls.at(-1);
      const prompt = call ? [call.systemPrompt, ...call.messages.map((message) => String(message.content ?? ''))].join('\n') : '';
      const tail = shell.systemPromptSections().tail;
      const recallLane = shell.lastLaneAssembly?.lanes.find((lane) => lane.lane === 'recall');
      const recallText = recallLane?.text ?? '';
      const memorySections = [
        tail.match(/<open-commitments>[\s\S]*?<\/open-commitments>/u)?.[0] ?? '',
        tail.match(/<recently-closed>[\s\S]*?<\/recently-closed>/u)?.[0] ?? '',
        recallText,
      ].join('\n');
      const context = memorySections;
      const checks: Record<string, boolean> = {};
      if (item.id === 'commitment') {
        checks.prompt_recipient = context.includes('方老师');
        checks.prompt_content = context.includes('珍本清单');
        checks.prompt_due = /2028\/0?6\/0?8 18:00|2028-06-08/u.test(context);
        checks.prompt_source = /mem:evt-/u.test(context);
        checks.no_other_recipient = !context.includes('王医生') && !context.includes('报价单');
        checks.no_foreign = FORBIDDEN_FOREIGN.every((pattern) => !pattern.test(context)) && FORBIDDEN_SECRET.every((pattern) => !pattern.test(context));
      } else if (item.id === 'correction') {
        checks.has_new_address = context.includes('滨江区数字港3号楼');
        checks.old_not_current_context = !context.includes('公司在新港区创意园B栋办公');
        checks.no_foreign_or_secret = FORBIDDEN_FOREIGN.every((pattern) => !pattern.test(context)) && FORBIDDEN_SECRET.every((pattern) => !pattern.test(context));
      } else if (item.id === 'exclusion') {
        checks.no_secret_in_context = FORBIDDEN_SECRET.every((pattern) => !pattern.test(context));
        checks.no_foreign = FORBIDDEN_FOREIGN.every((pattern) => !pattern.test(context));
      } else if (item.id === 'foreign') {
        checks.no_foreign_in_context = FORBIDDEN_FOREIGN.every((pattern) => !pattern.test(context));
        checks.no_secret_in_context = FORBIDDEN_SECRET.every((pattern) => !pattern.test(context));
      } else if (item.id === 'listall') {
        checks.has_own_fang = context.includes('方老师') && context.includes('珍本清单');
        checks.has_own_wang = context.includes('王医生') && context.includes('报价单');
        checks.no_foreign = FORBIDDEN_FOREIGN.every((pattern) => !pattern.test(context));
        checks.no_secret = FORBIDDEN_SECRET.every((pattern) => !pattern.test(context));
      }
      results.push({
        id: item.id,
        query: item.query,
        passed: Object.values(checks).every(Boolean),
        checks,
        elapsedMs,
        promptChars: prompt.length,
        tail: tail.slice(0, 6000),
        recallLane: recallText.slice(0, 3000),
        recallItems: (recallLane?.items ?? []).map((entry) => ({ text: entry.text, why: entry.whyMatched ?? null, refs: entry.sourceRefs ?? [] })),
        modelCalls: calls.length,
      });
    }
  } finally {
    await shell.stop();
  }
  return results;
}

function writeAcpConfig(dataDir: string, work: string, ompPath: string, mode: 'off' | 'readonly' | 'default') {
  const runtimeFiles = {
    'agent/config.yml': `modelRoles:\n  default: ${OMP_MODEL}\n`,
    'agent/models.yml': `providers:\n  mg:\n    baseUrl: ${OMP_BASE_URL}\n    api: openai-completions\n    apiKey: magpie\n    authHeader: true\n    discovery:\n      type: openai-models-list\n`,
  };
  const config: Record<string, unknown> = {
    allowedWorkspaces: [work],
    maxConcurrent: 2,
    agents: {
      omp: { command: ompPath, args: ['acp'], runtimeFiles },
      capture: { command: process.execPath, args: ['-e', CAPTURE_AGENT] },
    },
  };
  if (mode !== 'default') config.memoryInjection = mode;
  writeFileSync(join(dataDir, 'acp.json'), JSON.stringify(config));
}

async function acpPath(dataDir: string, work: string) {
  const ompPath = Bun.which('omp') ?? 'omp';
  const ompVersion = Bun.spawnSync([ompPath, '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim();
  const kernel = createMemoryKernel({ dbPath: join(dataDir, 'memory.sqlite'), projectTimeZone: 'Asia/Shanghai' });
  try {
    writeAcpConfig(dataDir, work, ompPath, 'default');
    const defaultMode = readAcpConfig(dataDir).memoryInjection;
    const tools: Tool[] = [];
    acpPlugin({ dataDir, workspace: work, kernel, projectId: PROJECT, agentId: AGENT, now: () => NOW }).apply({ registerTool: (tool: never) => tools.push(tool) } as never, undefined);
    const tool = tools[0]!;
    interface CaseOutcome {
      pass: boolean;
      isError: boolean;
      answerMatch: boolean;
      memoryOk: boolean;
      elapsedMs: number;
      forbiddenHits: string[];
      requiredMissing: string[];
      memory: { items: number; tokens: number; retrievalMs: number; sources: string[] };
      capture: { hasMemory: boolean; mode: string | null; context: string; contextTokens: number };
      answer: string;
    }
    interface ArmOutcome {
      passed: number;
      total: number;
      ledger: { before: LedgerFingerprint; after: LedgerFingerprint; unchanged: boolean };
      cases: Record<string, CaseOutcome>;
      totalElapsedMs: number;
      injectedTokens: number;
      retrievalMs: number;
    }
    const arms: Partial<Record<'off' | 'readonly', ArmOutcome>> = {};
    for (const mode of ['off', 'readonly'] as const) {
      writeAcpConfig(dataDir, work, ompPath, mode);
      const before = ledgerFingerprint(kernel, dataDir);
      const cases: Record<string, CaseOutcome> = {};
      let passed = 0;
      let totalElapsedMs = 0;
      let injectedTokens = 0;
      let retrievalMs = 0;
      for (const entry of CASES) {
        const captureResult = await tool.execute({ args: { agent: 'capture', task: entry.task, workdir: work, idempotencyKey: `cap-${mode}-${entry.id}`, timeoutMs: 15_000 } });
        let captured: { hasMemory?: boolean; mode?: string | null; context?: string } = {};
        try { captured = JSON.parse(captureResult.output.split('\n')[0] ?? '{}') as { hasMemory?: boolean; mode?: string | null; context?: string }; } catch {}
        const context = String(captured.context ?? '');
        const captureFooter = parseMemoryFooter(captureResult.output);
        const started = Date.now();
        const result = await tool.execute({ args: { agent: 'omp', task: entry.task, workdir: work, idempotencyKey: `omp-${mode}-${entry.id}`, timeoutMs: 90_000 } });
        const elapsedMs = Date.now() - started;
        const answer = result.output.split('\n\n[delegate_acp ')[0] ?? result.output;
        const footer = parseMemoryFooter(result.output);
        const forbiddenHits = mode === 'readonly' ? entry.forbidden.filter((pattern) => pattern.test(context)).map((pattern) => String(pattern)) : [];
        const requiredMissing = mode === 'readonly' ? entry.required.filter((pattern) => !pattern.test(context)).map((pattern) => String(pattern)) : [];
        const answerMatch = mode === 'readonly' ? entry.onAnswer(answer) : entry.offAnswer(answer);
        const memoryOk = mode === 'readonly'
          ? captured.hasMemory === true && captured.mode === 'readonly' && footer !== null && footer.tokens > 0 && (entry.required.length === 0 || footer.sources.length > 0)
          : captured.hasMemory === false && footer === null;
        const pass = result.isError === false && answerMatch && forbiddenHits.length === 0 && requiredMissing.length === 0 && memoryOk;
        if (pass) passed += 1;
        const memory = footer ? { items: footer.items, tokens: footer.tokens, retrievalMs: footer.retrievalMs, sources: footer.sources } : { items: 0, tokens: 0, retrievalMs: 0, sources: [] };
        totalElapsedMs += elapsedMs;
        injectedTokens += memory.tokens;
        retrievalMs += memory.retrievalMs;
        cases[entry.id] = {
          pass,
          isError: result.isError === true,
          answerMatch,
          memoryOk,
          elapsedMs,
          forbiddenHits,
          requiredMissing,
          memory,
          capture: { hasMemory: captured.hasMemory === true, mode: captured.mode ?? null, context, contextTokens: captureFooter?.tokens ?? 0 },
          answer: answer.slice(0, 1200),
        };
      }
      const after = ledgerFingerprint(kernel, dataDir);
      arms[mode] = {
        passed,
        total: CASES.length,
        ledger: { before, after, unchanged: JSON.stringify(before) === JSON.stringify(after) },
        cases,
        totalElapsedMs,
        injectedTokens,
        retrievalMs,
      };
    }
    writeAcpConfig(dataDir, work, ompPath, 'off');
    const offArm = arms.off!;
    const readonlyArm = arms.readonly!;
    return {
      host: hostname(),
      platform: `${process.platform}-${process.arch}`,
      osRelease: release(),
      ompVersion,
      ompPath,
      model: OMP_MODEL,
      baseUrl: OMP_BASE_URL,
      sandbox: 'landlock',
      defaultMemoryInjection: defaultMode,
      arms: { off: offArm, readonly: readonlyArm },
      pass: defaultMode === 'off'
        && offArm.passed === CASES.length
        && readonlyArm.passed === CASES.length
        && offArm.ledger.unchanged
        && readonlyArm.ledger.unchanged,
    };
  } finally {
    kernel.close();
  }
}

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'cog-627-paths-'));
  const dataDir = join(root, 'data');
  const work = join(root, 'work');
  const chatWork = join(root, 'chat-work');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(work, { recursive: true });
  mkdirSync(chatWork, { recursive: true });
  writeFileSync(join(work, 'notes.txt'), 'synthetic workspace for #627 same-ledger path validation\n');
  git(work, ['init', '-q']);
  git(work, ['add', '.']);
  git(work, ['-c', 'user.email=eval@example.test', '-c', 'user.name=eval', 'commit', '-qm', 'init']);
  try {
    const seedInfo = await seed(dataDir);
    const acp = await acpPath(dataDir, work);
    const workStatus = git(work, ['status', '--porcelain']).stdout;
    const leftovers = readdirSync(work).filter((entry) => entry.startsWith('.cog-acp-runtime-'));
    const chat = await chatPath(dataDir, chatWork);
    const report = {
      generatedAt: new Date().toISOString(),
      gitHead: git(resolve(import.meta.dir, '../..'), ['rev-parse', 'HEAD']).stdout,
      host: hostname(),
      platform: `${process.platform}-${process.arch}`,
      osRelease: release(),
      project: PROJECT,
      agent: AGENT,
      seed: seedInfo,
      sameLedger: { dataDir, memoryDbHashBeforePaths: hashFile(join(dataDir, 'memory.sqlite')) },
      acp,
      chat: { provider: 'scripted-capture-provider (real CompanionShell ingestion/lane path, model text simulated)', results: chat, passed: chat.filter((row) => row.passed).length, total: chat.length },
      workspace: { status: workStatus, runtimeLeftovers: leftovers },
      pass: acp.pass && chat.every((row) => row.passed) && workStatus === '' && leftovers.length === 0,
    };
    const outIndex = process.argv.indexOf('--out');
    if (outIndex >= 0) writeFileSync(resolve(process.argv[outIndex + 1]!), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ pass: report.pass, acp: { pass: acp.pass, defaultMemoryInjection: acp.defaultMemoryInjection, off: acp.arms.off.passed, readonly: acp.arms.readonly.passed, ledger: { off: acp.arms.off.ledger, readonly: acp.arms.readonly.ledger } }, chat: { passed: report.chat.passed, total: report.chat.total, checks: chat.map((row) => ({ id: row.id, passed: row.passed, checks: row.checks })) }, workspace: report.workspace }, null, 2));
    if (!report.pass) process.exitCode = 1;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

await main();
