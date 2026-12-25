import { createHash } from 'node:crypto'; import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path'; import { redactSecretText, type MemoryKernel } from 'cogmem'; import { AcpApprovalLedger, formatAcpExecutionScope, normalizeAcpExecutionRequest, type AcpApprovalAction } from '../acp-approval.ts'; import { redactCredentialText } from './credential-vault.ts'; import type { NativePlugin } from './host.ts'; import { isWithin, resolveExecutable, sandboxedCommand, sandboxEnv } from './sandbox.ts';
export interface AcpAgentConfig { command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
interface AcpConfig { agents: Record<string, AcpAgentConfig>; maxConcurrent: number; allowedWorkspaces: string[] }
interface JsonRpcMessage { jsonrpc?: '2.0'; id?: number | string; method?: string; params?: any; result?: any; error?: { code: number; message: string } }
interface AcpUsage { inputTokens?: number; outputTokens?: number; totalTokens?: number; cachedReadTokens?: number } interface AcpCost { amount?: number; currency?: string } interface AcpResult { agent: string; sessionId?: string; text: string; stopReason?: string; protocolVersion?: number; elapsedMs: number; usage?: AcpUsage; cost?: AcpCost; cached?: boolean; unverified?: boolean }
export function readAcpConfig(dataDir: string): AcpConfig {
  const path = join(dataDir, 'acp.json');
  if (!existsSync(path)) return { agents: {}, maxConcurrent: 2, allowedWorkspaces: [] };
  let parsed: Partial<AcpConfig>;
  try { parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<AcpConfig>; } catch { return { agents: {}, maxConcurrent: 2, allowedWorkspaces: [] }; }
  const agents = parsed.agents && typeof parsed.agents === 'object' ? parsed.agents : {};
  const clean: Record<string, AcpAgentConfig> = {};
  for (const [name, value] of Object.entries(agents as Record<string, Partial<AcpAgentConfig>>)) {
    if (!value || typeof value.command !== 'string' || value.command.trim() === '') continue;
    clean[name] = { command: value.command.trim(), args: Array.isArray(value.args) ? value.args.map(String) : [], ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}), ...(value.env && typeof value.env === 'object' ? { env: value.env as Record<string, string> } : {}) };
  }
  const limit = Number(parsed.maxConcurrent);
  const allowedWorkspaces = Array.isArray(parsed.allowedWorkspaces) ? parsed.allowedWorkspaces.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim()) : [];
  return { agents: clean, maxConcurrent: Number.isInteger(limit) && limit >= 1 && limit <= 8 ? limit : 2, allowedWorkspaces };
}
function allowedWorkspace(config: AcpConfig, optionsWorkspace: string | undefined, candidate: string): string | undefined {
  let real: string;
  try { real = realpathSync(candidate); } catch { return undefined; }
  for (const root of [...config.allowedWorkspaces, ...(optionsWorkspace ? [optionsWorkspace] : [])]) {
    try {
      const realRoot = realpathSync(resolve(root));
      if (realRoot !== '/' && isWithin(realRoot, real)) return real;
    } catch {}
  }
  return undefined;
}
const slots = new Map<string, { active: number; queue: Array<() => void> }>();
async function withSlot<T>(key: string, limit: number, timeoutMs: number, action: () => Promise<T>, signal?: AbortSignal): Promise<T> { if (signal?.aborted) throw new Error('acp_cancelled'); const slot = slots.get(key) ?? { active: 0, queue: [] }; slots.set(key, slot); if (slot.active >= limit) await new Promise<void>((resolve, reject) => { let timer: ReturnType<typeof setTimeout> | undefined; let settled = false; const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); const index = slot.queue.indexOf(waiter); if (index >= 0) slot.queue.splice(index, 1); }; const finish = (ok: boolean, error?: Error): void => { if (settled) return; settled = true; cleanup(); if (ok) resolve(); else reject(error); }; const waiter = (): void => finish(true); const onAbort = (): void => finish(false, new Error('acp_cancelled')); timer = setTimeout(() => finish(false, new Error('acp_queue_timeout')), timeoutMs); signal?.addEventListener('abort', onAbort, { once: true }); slot.queue.push(waiter); }); if (signal?.aborted) { slot.queue.shift()?.(); throw new Error('acp_cancelled'); } slot.active += 1; try { return await action(); } finally { slot.active -= 1; slot.queue.shift()?.(); } }
function cachePath(dataDir: string, key: string): string {
  return join(dataDir, 'acp-results', `${createHash('sha256').update(key).digest('hex')}.json`);
}
async function runAcp(config: AcpAgentConfig, envelope: Record<string, unknown>, timeoutMs: number, workdir: string | undefined, allowPermissions: boolean, signal: AbortSignal | undefined, sandboxed: { cmd: string[]; env: NodeJS.ProcessEnv }, sandboxWorkspace: string): Promise<AcpResult> {
  const started = Date.now();
  const child = Bun.spawn({ cmd: sandboxed.cmd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', cwd: sandboxWorkspace, env: sandboxed.env });
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>(); let nextId = 1; let sessionId: string | undefined; let protocolVersion: number | undefined; let text = ''; let tooLarge = false; let invalidFrames = 0; let stopReason: string | undefined; let usage: AcpUsage | undefined; let cost: AcpCost | undefined;
  const send = (message: JsonRpcMessage): void => { child.stdin.write(`${JSON.stringify(message)}\n`); child.stdin.flush(); };
  const request = (method: string, params: unknown): Promise<any> => new Promise((resolve, reject) => { const id = nextId; nextId += 1; pending.set(id, { resolve, reject }); send({ jsonrpc: '2.0', id, method, params }); });
  const handle = (line: string): void => {
    if (line.trim() === '') return;
    let message: JsonRpcMessage;
    try { message = JSON.parse(line) as JsonRpcMessage; } catch { invalidFrames += 1; if (invalidFrames >= 3) { const error = new Error('acp_protocol_error: invalid_json_frame'); for (const waiter of pending.values()) waiter.reject(error); pending.clear(); } return; } invalidFrames = 0;
    if (message.id !== undefined && message.method === undefined) { const waiter = pending.get(Number(message.id)); if (!waiter) return; pending.delete(Number(message.id)); if (message.error) waiter.reject(new Error(`acp_rpc_${message.error.code}: ${message.error.message}`)); else waiter.resolve(message.result); return; }
    if (message.method === 'session/update') {
      const update = message.params?.update;
      if ((update?.sessionUpdate === 'agent_message_chunk' || update?.sessionUpdate === 'agentMessageChunk') && typeof update?.content?.text === 'string') { if (text.length + update.content.text.length > 1_000_000) tooLarge = true; else text += update.content.text; }
      if (typeof update?.agent_message_chunk?.content?.text === 'string') text += update.agent_message_chunk.content.text; if (update?.sessionUpdate === 'usage_update' && update?.cost && typeof update.cost.amount === 'number') cost = { amount: update.cost.amount, currency: typeof update.cost.currency === 'string' ? update.cost.currency : '' };
      return;
    }
    if (message.method === 'session/request_permission') {
      const options = Array.isArray(message.params?.options) ? message.params.options as Array<{ optionId: string; kind?: string }> : [];
      const reject = allowPermissions ? options.find((option) => /allow/u.test(option.kind ?? '')) : options.find((option) => /reject|cancel|deny/u.test(option.kind ?? '') || /拒绝|取消/u.test(option.optionId));
      if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } } });
      return;
    }
    if (message.id !== undefined && typeof message.method === 'string') send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `unsupported_client_method: ${message.method}` } });
  };
  const reader = (async () => {
    const decoder = new TextDecoder(); let buffer = '';
    for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) { buffer += decoder.decode(chunk, { stream: true }); for (;;) { const index = buffer.indexOf('\n'); if (index < 0) break; handle(buffer.slice(0, index)); buffer = buffer.slice(index + 1); } }
    if (buffer.trim() !== '') handle(buffer);
  })();
  const stderrText = new Response(child.stderr).text().catch(() => '');
  const death = child.exited.then(async (exitCode) => { const stderr = await stderrText; const error = new Error(`acp_exited_${exitCode}: ${stderr.trim().slice(0, 300)}`); for (const waiter of pending.values()) waiter.reject(error); pending.clear(); throw error; });
  death.catch(() => {});
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined; const timeout = new Promise<never>((_, reject) => { timeoutTimer = setTimeout(() => reject(new Error('acp_timeout')), timeoutMs); });
  const aborted = signal ? (signal.aborted ? Promise.reject(new Error('acp_cancelled')) : new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('acp_cancelled')), { once: true }))) : new Promise<never>(() => {});
  try {
    const init = await Promise.race([request('initialize', { protocolVersion: 1, clientCapabilities: {} }), timeout, death, aborted]);
    protocolVersion = Number(init?.protocolVersion ?? 1);
    const session = await Promise.race([request('session/new', { cwd: sandboxWorkspace, mcpServers: [] }), timeout, aborted]);
    sessionId = String(session?.sessionId ?? '');
    if (!sessionId) throw new Error('acp_session_missing');
    const prompt = JSON.stringify(envelope);
    const result = await Promise.race([request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] }), timeout, aborted]);
    if (tooLarge) throw new Error('acp_output_too_large');
    stopReason = typeof result?.stopReason === 'string' ? result.stopReason : undefined; if (result?.usage && typeof result.usage === 'object') usage = result.usage as AcpUsage;
    return { agent: config.command, sessionId, text: text.trim(), stopReason, protocolVersion, elapsedMs: Date.now() - started, ...(usage ? { usage } : {}), ...(cost ? { cost } : {}) };
  } finally {
    clearTimeout(timeoutTimer);
    try { if (sessionId) send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }); } catch {}
    child.kill();
    await Promise.race([reader, new Promise((resolve) => setTimeout(resolve, 100))]);
  }
}
function cleanDelegateText(value: string, options: { kernel?: MemoryKernel; projectId?: string }): string {
  let out = redactCredentialText(redactSecretText(value).text).text;
  if (options.kernel && options.projectId) { try { const rows = options.kernel.eventStore.getDatabase().query("SELECT payload_json FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND COALESCE(json_extract(payload_json, '$.metadata.memoryExcluded'), 0) = 1 ORDER BY occurred_at DESC LIMIT 50").all(options.projectId) as Array<{ payload_json?: string }>; for (const row of rows) { try { const raw = String((JSON.parse(row.payload_json ?? '{}') as { text?: unknown }).text ?? '').trim(); if (raw.length < 2) continue; out = out.split(raw).join('[redacted]'); for (const token of raw.match(/\d{3,}/gu) ?? []) out = out.split(token).join('[redacted]'); const core = raw.replace(/^(?:请|麻烦)?(?:你)?(?:别|不要|不用|先别|不可以)\s*(?:把|将)?[^，,。！？\s]{0,20}?(?:记下来|记住|记录|记|存下来|保存)\s*[:：，,]?\s*/u, '').trim(); if (core.length >= 2) out = out.split(core).join('[redacted]'); } catch {} } } catch {} }
  const privateClause = /(?:(?:我|我们|用户|主人|本人|对方|他的|她的|我家|我们家)(?:的)?(?:住在|住址|住哪儿|地址|家在|家庭住址|妈妈|妈|爸爸|爸|老婆|老公|伴侣|孩子|女儿|儿子|家人|亲戚|身体|健康|血糖|血压|过敏|住院|手术|复查|体检|工资|收入|存款|房贷|房租|月供|贷款|债务|负债|信用卡)|(?:妈妈|母亲|爸爸|父亲|家人|女儿|儿子|老婆|老公|伴侣|亲戚)[\p{Script=Han}]{1,4}(?:在|住|住院|上学|工作|生病|手术)|(?:住院|手术|复查|体检|过敏|怀孕|高血压|糖尿病|抑郁症|焦虑症|血糖|血压)|(?:每月|每个月)[^，。；;\n]{0,8}(?:还|还贷|还款|房贷|房租|供房)|(?:欠|借|还)[^，。；;\s]{0,8}(?:万|千|元|块))/u; const taskStart = /^\s*(?:请|麻烦|帮我|帮忙|任务|目标|委托|核对|检查|审计|排查|对比|比较|整理|分析|列出|找出|总结|阅读|查看|看看|处理|修改|写|生成|查|搜索|检索|审核|校验|确认|验证|梳理|评估|定位|修复)/u; const markerPattern = /(?:我|我们|用户|主人|本人)(?:的)?(?:住在|住址|地址|家在|妈妈|妈|爸爸|爸|老婆|老公|伴侣|孩子|女儿|儿子|家人|亲戚|身体|健康|血糖|血压|过敏|住院|手术|复查|体检|工资|收入|存款|房贷|房租|月供|贷款|债务|负债|信用卡)|(?:妈妈|母亲|爸爸|父亲|家人|女儿|儿子|老婆|老公|伴侣|亲戚)[\p{Script=Han}]{1,4}(?:在|住|住院|上学|工作|生病|手术)|(?:住院|手术|复查|体检|过敏|怀孕|高血压|糖尿病|抑郁症|焦虑症|血糖|血压)|(?:每月|每个月)[^，。；;\n]{0,8}(?:还|还贷|还款|房贷|房租|供房)|(?:欠|借|还)[^，。；;\s]{0,8}(?:万|千|元|块)/u; const privateValues = new Set<string>(); const collectPrivate = (text: string): void => { for (const clause of text.split(/[。；;！!\n]+/u)) for (const piece of clause.split(/[，,]+/u)) { const clean = piece.trim(); if (clean.length < 4 || !privateClause.test(clean)) continue; privateValues.add(clean); const body = clean.replace(/^(?:请|麻烦)?(?:你)?(?:用户|主人|本人|我|我们)(?:的)?/u, '').trim(); if (body.length >= 2) privateValues.add(body); for (const found of clean.matchAll(/(?:住在|住址是?|地址是?|家在)\s*([\p{Script=Han}A-Za-z0-9]{2,30})/gu)) privateValues.add(found[1]!); for (const found of clean.matchAll(/(?:妈妈|母亲|爸爸|父亲|老婆|老公|伴侣|孩子|女儿|儿子|家人|亲戚)(?:叫|是)?\s*([\p{Script=Han}A-Za-z]{2,3}?)(?=在|住|于|是|[，,。；;\s]|$)/gu)) privateValues.add(found[1]!); for (const found of clean.matchAll(/(?:工资|薪资|收入|存款|房贷|房租|月供|贷款|债务|负债|信用卡|欠款|血糖|血压|过敏|住院|手术|复查|体检|怀孕|高血压|糖尿病|抑郁症|焦虑症)[^，,。；;\s]{0,8}/gu)) privateValues.add(found[0]); for (const found of clean.matchAll(/(?:[0-9]+|[一二三四五六七八九十两]+)(?:万|千)?(?:元|块)/gu)) privateValues.add(found[0]); } }; if (options.kernel && options.projectId) { try { const rows = options.kernel.eventStore.getDatabase().query("SELECT payload_json FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND role IN ('user','assistant') ORDER BY occurred_at DESC LIMIT 80").all(options.projectId) as Array<{ payload_json?: string }>; for (const row of rows) { try { collectPrivate(String((JSON.parse(row.payload_json ?? '{}') as { text?: unknown }).text ?? '')); } catch {} } } catch {} } for (const token of [...privateValues].sort((left, right) => right.length - left.length)) if (token.length >= 2) out = out.split(token).join('[redacted]'); out = out.split(/(?<=[。；;！!\n])/u).map((sentence) => sentence.split(/(?<=[，,])/u).map((piece) => { if (!privateClause.test(piece)) return piece; const marker = markerPattern.exec(piece); if (taskStart.test(piece) && marker && marker.index > 0) return `${piece.slice(0, marker.index).replace(/[\s，,和及与]+$/u, '')} [redacted]`; if (taskStart.test(piece)) return piece; return '[redacted]'; }).join('')).join('');
  return out; }
export function acpPlugin(options: { dataDir: string; workspace?: string; kernel?: MemoryKernel; projectId?: string; now?: () => number }): NativePlugin {
  return {
    name: 'acp',
    apply(ctx) {
      const approvals = new AcpApprovalLedger(options.dataDir, options.now ?? Date.now);
      ctx.registerTool({
        name: 'delegate_acp',
        description: `Delegate a complex multi-step research task, long-running analysis, parallel investigation, or an external-specialist capability to a configured ACP agent over stdio. Prefer this tool before falling back to repeated bash/read loops when the task is complex or needs outside capability. Do not use for simple lookups, one-file reads, trivial turns, or writes without a workdir.${Object.keys(readAcpConfig(options.dataDir).agents).length > 0 ? ` Configured agents: ${Object.keys(readAcpConfig(options.dataDir).agents).join(', ')}.` : ''} Approval binds the full normalized request (agent, task, goal, fences, canonical workdir, actions, verifyCommand and allowPermissions): for a write task call without approvalId to obtain a pending request id, have the owner run /approvals acp approve <id>, then retry with that approvalId and every original parameter unchanged; any changed parameter requires a new approval. Write actions without a matching owner approval are rejected. Cog runs verifyCommand itself and requires exit code 0. Pass idempotencyKey to make retries safe.`,
        parameters: { type: 'object', properties: { agent: { type: 'string' }, task: { type: 'string' }, goal: { type: 'string' }, fences: { type: 'array', items: { type: 'string' } }, deadlineAt: { type: 'string' }, resultFormat: { type: 'string' }, idempotencyKey: { type: 'string' }, approvalId: { type: 'string' }, allowWrites: { type: 'boolean' }, workdir: { type: 'string' }, allowPermissions: { type: 'boolean' }, verifyCommand: { type: 'string' }, cancelAfterMs: { type: 'number' }, timeoutMs: { type: 'number' } }, required: ['task'] },
        replay: 'safe',
        async execute({ args, signal }) {
          if (signal?.aborted) return { output: 'delegate_acp_failed: acp_cancelled', isError: true };
          const config = readAcpConfig(options.dataDir);
          const names = Object.keys(config.agents);
          const name = typeof args?.agent === 'string' && args.agent.trim() !== '' ? args.agent.trim() : names[0];
          if (!name || !config.agents[name]) return { output: `delegate_acp_failed: no ACP agent configured${name ? `: ${name}` : ''}. Create <dataDir>/acp.json with {"agents":{"omp":{"command":"omp","args":["acp"]}}}.`, isError: true };
          const key = typeof args?.idempotencyKey === 'string' && args.idempotencyKey.trim() !== '' ? args.idempotencyKey.trim() : undefined;
          const timeoutMs = Math.max(1_000, Math.min(600_000, Number(args?.timeoutMs) > 0 ? Number(args.timeoutMs) : 120_000));
          const allowWrites = args?.allowWrites === true;
          const raw = typeof args?.workdir === 'string' && args.workdir.trim() !== '' ? args.workdir.trim() : undefined; const explicit = raw === undefined ? undefined : resolve(options.workspace ?? process.cwd(), raw);
          const requestedWorkdir = explicit ?? options.workspace;
          if ((allowWrites || args?.allowPermissions === true) && !explicit) return { output: 'delegate_acp_failed: workdir is required for a write task', isError: true };
          if (requestedWorkdir && (!existsSync(requestedWorkdir) || !statSync(requestedWorkdir).isDirectory())) return { output: `delegate_acp_failed: workdir is not a directory: ${requestedWorkdir}`, isError: true }; const rawVerify = typeof args?.verifyCommand === 'string' && args.verifyCommand.trim() !== '' ? args.verifyCommand.trim() : undefined; if (rawVerify && (!allowWrites || !explicit)) return { output: 'delegate_acp_failed: verifyCommand requires allowWrites and an explicit workdir', isError: true }; const cleanVerify = rawVerify ? cleanDelegateText(rawVerify, options).slice(0, 500).trim() : undefined; const agentConfig = config.agents[name]!; const requestedWorkspace = requestedWorkdir ?? agentConfig.cwd ?? options.workspace ?? process.cwd(); if (!existsSync(requestedWorkspace) || !statSync(requestedWorkspace).isDirectory()) return { output: `delegate_acp_failed: workdir is not a directory: ${requestedWorkspace}`, isError: true }; const sandboxWorkspace = allowedWorkspace(config, options.workspace, requestedWorkspace); if (!sandboxWorkspace) return { output: 'delegate_acp_rejected: workspace_not_allowed', isError: true }; const workdir = requestedWorkdir ? sandboxWorkspace : undefined; let sandboxedAgent: { cmd: string[]; env: NodeJS.ProcessEnv }; try { const command = resolveExecutable(agentConfig.command, agentConfig.env?.PATH ?? process.env.PATH, sandboxWorkspace); sandboxedAgent = sandboxedCommand([command, ...(agentConfig.args ?? [])], { workspace: sandboxWorkspace, mode: allowWrites ? 'rw' : 'ro', env: sandboxEnv(agentConfig.env), dataDir: options.dataDir }); } catch (error) { return { output: `delegate_acp_failed: ${error instanceof Error ? error.message : String(error)}`, isError: true }; }
          const cleanTask = cleanDelegateText(String(args?.task ?? ''), options).slice(0, 4000);
          const cleanGoal = cleanDelegateText(typeof args?.goal === 'string' ? args.goal : cleanTask, options).slice(0, 2000);
          const cleanFences = Array.isArray(args?.fences) ? args.fences.map((item: unknown) => cleanDelegateText(String(item), options)).slice(0, 12) : ['read-only unless allowWrites is true', 'do not read or modify Cog memory, soul, credentials, or ledger', 'return evidence: files changed, tests run, commits'];
          const cleanFormat = cleanDelegateText(typeof args?.resultFormat === 'string' ? args.resultFormat : 'summary plus evidence', options).slice(0, 500);
          const executionRequest = normalizeAcpExecutionRequest({
            agent: name,
            task: cleanTask,
            goal: cleanGoal,
            fences: cleanFences,
            workdir: sandboxWorkspace,
            actions: [...(allowWrites ? ['write'] : []), ...(args?.allowPermissions === true ? ['permissions'] : []), ...(cleanVerify ? ['verify'] : [])] as AcpApprovalAction[],
            verifyCommand: cleanVerify || null,
            allowPermissions: args?.allowPermissions === true,
          });
          const requestedActions = executionRequest.actions;
          if (requestedActions.length > 0) {
            const rawApprovalId = typeof args?.approvalId === 'string' ? args.approvalId.trim() : '';
            if (rawApprovalId === '') {
              const requested = approvals.request({ request: executionRequest, requestedBy: 'model' });
              if (!requested.ok) return { output: `delegate_acp_rejected: owner_approval_invalid: ${requested.reason}`, isError: true };
              return { output: `delegate_acp_rejected: owner_approval_required; request ${requested.approval.id}; scope=${formatAcpExecutionScope(executionRequest)}; owner approves with /approvals acp approve ${requested.approval.id}`, isError: true };
            }
            const authorized = approvals.authorize({ approvalId: rawApprovalId, request: executionRequest, actor: 'model' });
            if (!authorized.ok) return { output: `delegate_acp_rejected: ${authorized.reason}`, isError: true };
          }
          if (key) { const path = cachePath(options.dataDir, key); if (existsSync(path)) { const cached = JSON.parse(readFileSync(path, 'utf8')) as AcpResult; const cachedUsage = cached.usage ? `, tokens=${cached.usage.inputTokens ?? 0}/${cached.usage.outputTokens ?? 0}` : ''; return { output: `${cached.unverified ? '[delegate_acp_unverified: claims lack verifiable evidence; treat as an unverified claim and do not record it as fact] ' : ''}${cached.text}\n\n[delegate_acp cached: ${key}, verification=${cached.unverified ? 'unverified' : 'accepted'}${cachedUsage}]`, isError: false }; } }
          const envelope = { task: executionRequest.task, goal: executionRequest.goal, fences: executionRequest.fences, allowWrites, ...(workdir ? { workdir: executionRequest.workdir } : {}), allowPermissions: executionRequest.allowPermissions, ...(executionRequest.verifyCommand ? { verifyCommand: executionRequest.verifyCommand } : {}), deadlineAt: cleanDelegateText(typeof args?.deadlineAt === 'string' ? args.deadlineAt : new Date(Date.now() + timeoutMs).toISOString(), options), resultFormat: cleanFormat };
          let last: Error | undefined;
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              const controller = new AbortController(); const cancelAfterMs = Number(args?.cancelAfterMs); const cancelTimer = Number.isFinite(cancelAfterMs) && cancelAfterMs > 0 ? setTimeout(() => controller.abort(), Math.min(cancelAfterMs, timeoutMs)) : undefined;
              const runSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal; const result = await withSlot(options.dataDir, config.maxConcurrent, timeoutMs, () => runAcp(config.agents[name]!, envelope, timeoutMs, workdir, executionRequest.allowPermissions, runSignal, sandboxedAgent, sandboxWorkspace), runSignal).finally(() => { clearTimeout(cancelTimer); });
              const accepted = result.stopReason !== 'cancelled' && (result.text.length > 0 || result.stopReason === 'end_turn');
              if (!accepted) throw new Error(`acp_empty_or_cancelled: ${result.stopReason ?? 'empty'}`);
              let evidence = ''; let gitStatus = ''; let gitOk = true;
              try { if (workdir && allowWrites) { const status = Bun.spawnSync(['git', '-C', workdir, 'status', '--porcelain', '--', '.']); const diff = Bun.spawnSync(['git', '-C', workdir, 'diff', '--stat', '--', '.']); gitOk = status.exitCode === 0 && diff.exitCode === 0; gitStatus = status.stdout.toString().trim(); evidence = gitOk ? `\n\n[workdir ${workdir} git status]\n${gitStatus}\n[workdir git diff --stat]\n${diff.stdout.toString().trim()}` : `\n\n[workdir ${workdir} git evidence failed]\n${status.stderr.toString().trim()}\n${diff.stderr.toString().trim()}`; } } catch (error) { gitOk = false; evidence = `\n\n[workdir git evidence unavailable: ${error instanceof Error ? error.message : String(error)}]`; }
              if (allowWrites && workdir) { if (!gitOk) return { output: `delegate_acp_rejected: git evidence unavailable\n${evidence}`, isError: true }; if (gitStatus === '') return { output: `delegate_acp_rejected: the write task produced no git-visible change inside ${workdir}\n${evidence}`, isError: true }; if (/(?:no changes|nothing changed|未修改|没有改动|无改动)/iu.test(result.text)) return { output: `delegate_acp_rejected: the result claims no changes but git shows modifications\n${evidence}`, isError: true }; } let verifyEvidence = ''; let verifyOk = undefined; if (cleanVerify && allowWrites && workdir) { const verifySandbox = sandboxedCommand(['bash', '-lc', cleanVerify], { workspace: workdir, mode: 'rw', env: sandboxEnv(), dataDir: options.dataDir, network: 'deny' }); const verified = Bun.spawnSync(verifySandbox.cmd, { cwd: workdir, timeout: Math.max(1000, Math.min(120000, timeoutMs)), env: verifySandbox.env }); const output = cleanDelegateText(`${verified.stdout?.toString() ?? ''}\n${verified.stderr?.toString() ?? ''}`.trim(), options).slice(-2000); verifyOk = verified.exitCode === 0; verifyEvidence = `\n\n[workdir verification (run by Cog, sandboxed)]\ncommand: ${cleanVerify}\nexit: ${verified.exitCode ?? 'timeout'}\n${output}`; if (!verifyOk) return { output: `delegate_acp_rejected: verification command failed (exit ${verified.exitCode ?? 'timeout'})\n${verifyEvidence}${evidence}`, isError: true }; }
              const claimsTests = /(?:测试.{0,4}(?:通过|过了?)|(?:全部|所有|all)\s*(?:测试|tests?)\s*(?:都|全部)?\s*(?:通过|过|pass(?:ed)?)|tests?\s+(?:suite\s+)?pass(?:ed)?|passed all|all tests\s+pass(?:ed)?|全部通过|测试全部通过)/iu.test(result.text); const hasTestEvidence = /(?:\b[0-9]+\s*(?:pass|passed|fail|failed)\b|[0-9]+\s*个?\s*(?:通过|失败)|通过\s*[0-9]+\s*个?|(?:tests?|测试)\s*[:：]\s*(?:ran|运行)?\s*[0-9]+|测试输出[：:]\s*[^\n]{0,40}[0-9]+\s*(?:pass|passed|fail|failed|通过|失败))/iu.test(result.text); const claimsCode = /(?:已(?:经)?(?:全部|完成全部)?(?:修改|修复|创建|删除|写入|提交|改好|改完)|全部修改|改完了|(?:commit(?:ted)?|提交)\s+[0-9a-f]{6,})/iu.test(result.text); const hasCodeEvidence = Boolean(allowWrites && workdir && gitStatus !== ''); const contradicted = (claimsTests && /(?:0\s*(?:个)?\s*(?:pass|passed|通过)|通过(?:数)?\s*[：:=为是]?\s*0\b|(?:fail|failed|failure|失败)(?:数|了)?\s*[：:=]?\s*[1-9]|[1-9]\d*\s*(?:个|条|项|例)?\s*(?:fail(?:ed|ure)?|失败)|失败(?:了)?\s*[1-9]\s*(?:个|条|项|例)?|测试失败|未通过|没有测试|未运行测试|未执行测试|no tests ran)/iu.test(result.text)) || (claimsCode && /(?:未修改|无改动|没有改动|no changes|nothing changed)/iu.test(result.text)); const stale = (claimsTests || claimsCode) && /(?:过期|失效|stale|expired|上周|上星期|上礼拜|上个月|去年|前年|前天|昨天|昨日|几天前|旧的?(?:测试|结果|数据|日志|运行)|(?:[0-9]+|[一二三四五六七八九十两]+)\s*(?:天|日|周|星期|礼拜|个月|月|年)前|202[0-5]\s*年)/iu.test(result.text); const countMatch = /(?:共|一共|总共|合计|总计|total(?:\s+of)?)\s*(\d+)[^。；;\n]{0,16}?(?:通过|passed?)\s*[:：=]?\s*(\d+)|(\d+)\s*(?:个|条|项|例)?\s*(?:用例|测试|tests?|cases?)?\s*(?:中|里|of|，|,)\s*(?:其中\s*)?(\d+)\s*(?:个|条|项|例)?\s*(?:通过|passed?)/iu.exec(result.text); const partialPass = countMatch !== null && Number(countMatch[1] ?? countMatch[3]) > Number(countMatch[2] ?? countMatch[4]); const unverified = (claimsTests && (!hasTestEvidence || contradicted || stale || partialPass)) || (claimsCode && (!hasCodeEvidence || contradicted || stale || partialPass));
              const finalUnverified = verifyOk === true ? false : unverified; if (key) { mkdirSync(join(options.dataDir, 'acp-results'), { recursive: true }); writeFileSync(cachePath(options.dataDir, key), `${JSON.stringify({ ...result, unverified: finalUnverified })}\n`, { mode: 0o600 }); }
              const scopeNote = workdir && allowWrites ? `\n\n[workdir evidence scope] only git changes inside ${workdir} are visible; the executor and verification run in an OS sandbox with workspace-only access.` : ''; const usageNote = result.usage ? `, tokens=${result.usage.inputTokens ?? 0}/${result.usage.outputTokens ?? 0}` : ''; const costNote = typeof result.cost?.amount === 'number' ? `, cost=${result.cost.amount.toFixed(6)}${result.cost.currency ? ` ${result.cost.currency}` : ''}` : '';
              return { output: `${finalUnverified ? '[delegate_acp_unverified: claims lack verifiable evidence; treat as an unverified claim and do not record it as fact] ' : ''}${result.text}\n\n[delegate_acp ${name}: ${result.elapsedMs}ms, stop=${result.stopReason ?? 'unknown'}, verification=${finalUnverified ? 'unverified' : accepted ? 'accepted' : 'rejected'}${usageNote}${costNote}]${evidence}${verifyEvidence}${scopeNote}`, isError: false };
            } catch (error) { last = error instanceof Error ? error : new Error(String(error)); if (allowWrites || args?.allowPermissions === true || last.message === 'acp_timeout' || last.message === 'acp_queue_timeout' || last.message === 'acp_cancelled') break; }
          }
          return { output: `delegate_acp_failed: ${last?.message ?? 'unknown'}`, isError: true };
        },
      });
    },
  };
}
