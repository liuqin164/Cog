import { CONVERSATION_CAPTURE_LANE, GoalBook, KernelAgentMemoryBackend, type AgentTurnReceipt, type MemoryEvent, type MemoryKernel } from 'cogmem';
import type { RunSummary } from '../state/agent-loop.ts';
import { SecretRedactor } from '../kernel-host.ts';
import type { TraceLog } from '../trace.ts';
import type { NativePlugin } from './host.ts';
import { CREDENTIAL_REFUSAL_TEXT, correctCredentialFinding, credentialReplyFor, forgetCredentialsForRedactedText, hasCredentialMaterial, isCredentialQuestion, redactCredentialText, rememberCredentialFindings } from './credential-vault.ts';
let pendingCorrection: { projectId: string; from: string; to: string } | undefined;
const MAX_CAPTURED_TOOL_RESULT_CHARS = 48_000;
const MEMORY_REQUEST_RE = /记住|不要忘记|别忘记|remember|don't forget/i;
const TOOL_REFERENCE_RE = /工具|读取|读到|文件|结果|这条|这个|tool|read|result/i;
const TOOL_OBSERVATION_PROMOTED_KEY = 'toolObservationPromoted';
function promotesToolObservations(userText: string): boolean {
  return MEMORY_REQUEST_RE.test(userText) && TOOL_REFERENCE_RE.test(userText);
}
function boundToolResult(text: string): string {
  if (text.length <= MAX_CAPTURED_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_CAPTURED_TOOL_RESULT_CHARS)}\n\n[tool result truncated: ${text.length - MAX_CAPTURED_TOOL_RESULT_CHARS} chars omitted]`;
}
function contentOverlaps(left: string, right: string): boolean { const grams = (value: string) => { const set = new Set<string>(); for (const run of value.match(/[\u3400-\u9fff]{2,}|[A-Za-z0-9]{2,}/gu) ?? []) for (let index = 0; index < run.length - 1; index += 1) set.add(run.slice(index, index + 2)); return set; }; const a = grams(left); const b = grams(right); let count = 0; for (const gram of a) if (b.has(gram)) count += 1; return count >= 2; }
export function hasMemoryExclusions(kernel: MemoryKernel, projectId: string): boolean {
  try {
    const row = kernel.eventStore.getDatabase().query("SELECT 1 AS hit FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND COALESCE(json_extract(payload_json,'$.metadata.memoryExcluded'),0)=1 AND COALESCE(json_extract(payload_json,'$.metadata.restoredFrom'),'')='' LIMIT 1").get(projectId);
    return Boolean(row);
  } catch {
    return false;
  }
}
export interface CaptureServiceOptions {
  backend: KernelAgentMemoryBackend;
  kernel: MemoryKernel;
  agentId: string;
  projectId: string;
  sessionId: string;
  channel?: () => string;
  redactor?: SecretRedactor;
  trace?: TraceLog;
  paused?: () => boolean;
  now?: () => number;
  dataDir?: string;
}
export interface CaptureResult {
  turnId: string;
  userEventId?: string;
  assistantEventId?: string;
  toolCallEventIds: string[];
  toolResultEventIds: string[];
  redactionCount: number;
  receipt?: AgentTurnReceipt;
}
export interface CapturedTurn {
  userEventId: string;
  assistantEventIds: string[];
  toolCallEventIds: string[];
  toolResultEventIds: string[];
  redactionCount: number;
  userText: string;
}
export class CaptureService {
  private readonly redactor: SecretRedactor; private pendingCredentialKind?: string; private pendingCredentialLength = 0; private pendingCredentialTurns = 0; private continuationTurnArmed = false; private continuationToken?: { value: string; kind: string };
  constructor(private readonly options: CaptureServiceOptions) {
    this.redactor = options.redactor ?? new SecretRedactor();
  } continuationTokenFor(text: string, kind: string, allowPure: boolean): { token: string; index: number } | undefined { const tokenPattern = kind === 'one_time_code' ? '\\d{1,8}' : '[A-Za-z0-9][A-Za-z0-9_-]{0,15}'; const pure = allowPure ? new RegExp(`^\\s*(${tokenPattern})\\s*(?:です)?[。.!！]?\\s*$`, 'u').exec(text) : null; if (pure?.[1]) return { token: pure[1], index: pure.index + pure[0].indexOf(pure[1]) }; const cue = /(?:続きは|続き|残りの部分|残りは|残り|後半|剩下的部分|剩下的|剩余|余下|剩下|补充|the rest|remaining)[^A-Za-z0-9]{0,12}([A-Za-z0-9][A-Za-z0-9_-]{0,15})\s*(?:です|だ)?[。.!！?？\s]*$/iu.exec(text); const token = cue?.[1]; if (!token || (kind === 'one_time_code' && !/^\d{1,8}$/u.test(token))) return undefined; return { token, index: cue!.index + cue![0].lastIndexOf(token) }; }
  redactUserContinuation(text: string): string { this.continuationTurnArmed = true; const kind = this.pendingCredentialKind; if (!kind) { this.continuationToken = undefined; return text; } if (/\[REDACTED_CREDENTIAL:/.test(text)) { this.continuationTurnArmed = false; return text; } const found = this.continuationTokenFor(text, kind, this.pendingCredentialTurns === 0); if (!found) { this.continuationToken = undefined; this.pendingCredentialTurns += 1; if (this.pendingCredentialTurns > 3) { this.pendingCredentialKind = undefined; this.pendingCredentialLength = 0; this.pendingCredentialTurns = 0; } return text; } const token = found.token; this.continuationTurnArmed = false; this.continuationToken = { value: token, kind }; this.pendingCredentialLength += token.length; this.pendingCredentialTurns = 0; if (kind !== 'one_time_code' || this.pendingCredentialLength >= 6) { this.pendingCredentialKind = undefined; this.pendingCredentialLength = 0; this.pendingCredentialTurns = 0; } return text.slice(0, found.index) + `[REDACTED_CREDENTIAL:${kind}]` + text.slice(found.index + token.length); }
  paused(): boolean {
    return this.options.paused?.() === true;
  }
  markWithVault(value: any, remember = true, isUser = false): { value: any; metadata: Record<string, unknown> } { if (typeof value !== 'string') { if (Array.isArray(value)) { let count = 0; const redacted = value.map((item) => { const r = this.markWithVault(item, remember, isUser); count += Number((r.metadata.credentialFindings as { total?: number } | undefined)?.total ?? 0); return r.value; }); return { value: redacted, metadata: count > 0 ? { secretFindings: { total: count }, credentialFindings: { total: count } } : {} }; } if (value && typeof value === 'object') { let count = 0; const out: Record<string, unknown> = {}; for (const [key, child] of Object.entries(value)) { const r = this.markWithVault(child, remember, isUser); count += Number((r.metadata.credentialFindings as { total?: number } | undefined)?.total ?? 0); out[key] = r.value; } return { value: out, metadata: count > 0 ? { secretFindings: { total: count }, credentialFindings: { total: count } } : {} }; } return this.redactor.mark(value); } const pendingKind = isUser ? this.pendingCredentialKind : undefined; let source = value; let continuation = false; if (!isUser && this.continuationToken) { const token = this.continuationToken; const pattern = new RegExp(`(?<![A-Za-z0-9])${token.value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![A-Za-z0-9])`, 'gu'); if (pattern.test(value)) { source = value.replace(pattern, `[REDACTED_CREDENTIAL:${token.kind}]`); continuation = true; } } if (pendingKind && !continuation && isUser && !/\[REDACTED_CREDENTIAL:/.test(source)) { const found = this.continuationTokenFor(source, pendingKind, this.pendingCredentialTurns === 0); if (found) { source = source.slice(0, found.index) + `[REDACTED_CREDENTIAL:${pendingKind}]` + source.slice(found.index + found.token.length); continuation = true; this.continuationTurnArmed = false; this.continuationToken = { value: found.token, kind: pendingKind }; this.pendingCredentialLength += found.token.length; this.pendingCredentialTurns = 0; if (pendingKind !== 'one_time_code' || this.pendingCredentialLength >= 6) { this.pendingCredentialKind = undefined; this.pendingCredentialLength = 0; this.pendingCredentialTurns = 0; } } else if (this.continuationTurnArmed) this.continuationTurnArmed = false; else { this.pendingCredentialTurns += 1; if (this.pendingCredentialTurns > 3) { this.pendingCredentialKind = undefined; this.pendingCredentialLength = 0; this.pendingCredentialTurns = 0; } } } const scan = redactCredentialText(source); if (isUser && !continuation) { for (const finding of scan.findings) { if ((finding.kind === 'one_time_code' || finding.kind === 'password') && finding.secret.length < 4 && /^(?:\s*(?:です|だ))?[。.!！?？\s]*$/u.test(source.slice(finding.end))) { this.pendingCredentialKind = finding.kind; this.pendingCredentialLength = finding.secret.length; this.pendingCredentialTurns = 0; this.continuationTurnArmed = false; this.continuationToken = { value: finding.secret, kind: finding.kind }; } } } if (remember) rememberCredentialFindings(this.options.dataDir, source, scan.findings); const marked = this.redactor.mark(scan.text); const credentialCount = scan.findings.length + (continuation ? 1 : 0); if (credentialCount === 0) return marked; const prior = Number((marked.metadata.secretFindings as { total?: number } | undefined)?.total ?? 0); return { value: marked.value, metadata: { ...marked.metadata, secretFindings: { total: Math.max(prior, credentialCount), ...(marked.metadata.secretFindings as object ?? {}) }, credentialFindings: { total: credentialCount } } }; }
  credentialReply(text: string): string | undefined { return credentialReplyFor(this.options.dataDir, text); }
  credentialCorrection(text: string): string | undefined { return correctCredentialFinding(this.options.dataDir, text); }
  matchesExclusionKeyword(payloadJson: string, keyword: string): boolean { let text = ''; try { text = String((JSON.parse(payloadJson) as { text?: string }).text ?? ''); } catch { return false; } if (text.includes(keyword)) return true; const alt = keyword.replace(/(?:的)?(?:密码|口令|卡号|api\s*key|apikey|密钥|那条|内容)/giu, '').trim(); return alt.length >= 2 && alt !== keyword && text.includes(alt); }
  forgetCredentialsForText(text: string): number { return forgetCredentialsForRedactedText(this.options.dataDir, text); }
  exclusionReference(text: string): { referenced: boolean; keyword: string } { if (!this.isMemoryExclusion(text)) return { referenced: false, keyword: '' }; const referenced = /(?:刚才|上一句|你刚才|上面|刚说|之前说|前面说|之前提|前面提|那条|那件|那句|(?<!别记)(?<!不要记)(?<!不用记)(?<!先别记)(?<!不可以记)(?<!别存)(?<!不要存)(?<!别保存)(?<!不要保存)(?:这个|这条|这一条)|这件事)/u.test(text); if (!referenced) return { referenced: false, keyword: '' }; let value = text.trim().replace(/^(?:请|麻烦)?(?:你)?(?:把|将)?/u, '').replace(/^(?:别记|不要记|不用记|先别记|不可以记|别存|不要存|别保存|不要保存)/u, ''); value = value.replace(/(?:别记|不要记|不用记|先别记|不可以记|别存|不要存|别保存|不要保存|记下来|记住|记录|保存)[\s\S]*$/u, '').replace(/(?:你|我)?(?:刚才|前面|之前|上面|刚刚)(?:说|提|讲)?的?|上一句|刚说|那条|那件|那句|那些|这个|那个|的|内容|事情|句子|话/gu, '').replace(/[。.!！?？:：\s]/gu, '').trim(); return { referenced: true, keyword: value }; }
  earlierExclusionClarification(text: string): string | undefined { const { referenced, keyword } = this.exclusionReference(text); if (!referenced || !keyword) return undefined; const rows = this.options.kernel.eventStore.getDatabase().query("SELECT event_id, payload_json, occurred_at FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND role = 'user' AND COALESCE(json_extract(payload_json, '$.metadata.memoryExcluded'), 0) = 0 ORDER BY occurred_at DESC, global_seq DESC LIMIT 50").all(this.options.projectId) as Array<{ event_id: string; payload_json: string; occurred_at: number }>; const hits = rows.filter((row) => this.matchesExclusionKeyword(row.payload_json, keyword)); if (hits.length === 1) return undefined; if (hits.length === 0) return /(?:刚才|上一句|前面|之前|上面|刚说|那条|那件|那句)/u.test(text) ? `我没有找到包含「${keyword}」的那条记录，所以没有排除任何内容；请给我更准确的关键词。` : '好，这条不记，内容不会保留。'; const list = hits.slice(0, 5).map((row, index) => { let snippet = ''; try { snippet = String((JSON.parse(row.payload_json) as { text?: string }).text ?? '').slice(0, 28); } catch {} return `${index + 1}. ${new Date(row.occurred_at).toISOString().slice(0, 16).replace('T', ' ')} ${snippet}`; }).join('\n'); return `包含「${keyword}」的记录有 ${hits.length} 条：\n${list}\n请说更具体的关键词，我不会猜，也没有排除任何内容。`; }
  suppressCommitmentsForExcluded(kernel: MemoryKernel, projectId: string, eventIds: string[], evidenceEventId: string, now: number): void { const ids = new Set(eventIds); for (const entry of kernel.commitments.list({ projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] })) { if (entry.sourceRefs.some((ref) => ref.eventId && ids.has(ref.eventId))) { try { kernel.commitments.cancel({ projectId, commitmentId: entry.commitmentId, evidenceEventId, now }); } catch {} } } }
  applyEarlierExclusion(kernel: MemoryKernel, projectId: string, content: string, currentEventId: string, now: number): void { const { referenced, keyword } = this.exclusionReference(content); if (!referenced) return; const db = kernel.eventStore.getDatabase(); const base = "SELECT event_id, turn_id, role, payload_json FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND COALESCE(json_extract(payload_json, '$.metadata.memoryExcluded'), 0) = 0 AND event_id != ?"; const ids: string[] = []; const mark = (row: { event_id: string; payload_json: string } | null | undefined) => { if (!row?.event_id) return; kernel.eventStore.setMemoryExcluded(row.event_id, true); ids.push(row.event_id); try { const parsed = JSON.parse(row.payload_json) as { text?: string }; if (typeof parsed.text === 'string') this.forgetCredentialsForText(parsed.text); } catch {} }; if (keyword) { const rows = db.query(`${base} AND role = 'user' ORDER BY occurred_at DESC, global_seq DESC LIMIT 50`).all(projectId, currentEventId) as Array<{ event_id: string; turn_id: string | null; payload_json: string }>; const hits = rows.filter((row) => this.matchesExclusionKeyword(row.payload_json, keyword)); if (hits.length !== 1) return; mark(hits[0]!); const reply = hits[0]!.turn_id ? db.query("SELECT event_id, payload_json FROM memory_events WHERE project_id = ? AND turn_id = ? AND role = 'assistant' AND event_type = 'RAW_EVENT_RECORDED' ORDER BY occurred_at ASC LIMIT 1").get(projectId, hits[0]!.turn_id) as { event_id: string; payload_json: string } | undefined : undefined; mark(reply); } else { for (const role of ['user', 'assistant']) { const prev = db.query(`${base} AND role = ? ORDER BY occurred_at DESC, global_seq DESC LIMIT 1`).get(projectId, currentEventId, role) as { event_id: string; payload_json: string } | undefined; mark(prev); } } if (ids.length > 0) this.suppressCommitmentsForExcluded(kernel, projectId, ids, currentEventId, now); }
  isMemoryExclusion(content: string): boolean { if (/(?:别|不要|不用|先别|不可以)\s*忘/u.test(content)) return false; return (/(?:别|不要|不用|先别|不可以)\s*(?:把|将)?[^。！？]{0,20}?(?<!忘)(?<!惦)(?:记下来|记住|记录|记(?!错|的)|存下来|保存|存(?!款|钱))/u.test(content) && !/(?:别记的(?:事|内容|东西)|(?:让|叫)我?(?:别记|不要记|不用记)|(?:别记|不要记|不用记).{0,4}(?:什么|哪些|哪件|啥)[？?]?\s*$)/u.test(content)) || /(?:覚えないで|覚えなくていい|記憶しないで|記憶しなくていい|記録しないで|記録しなくていい|覚えておかなくていい|(?:記憶|記録|メモ)[にをは]?\s*(?:残さ|保存し)(?:ないで|なくていい))/u.test(content); }  autoResolveThirdParty(kernel: MemoryKernel, projectId: string, text: string, evidenceEventId: string, now: number): void {
  const open = kernel.commitments.list({ projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] }).filter((entry) => entry.owner === 'third-party'); if (open.length === 0 || /[?？]\s*$|吗\s*[。.!！]?\s*$/u.test(text)) return;
  const grams = (value: string) => { const out = new Set<string>(); for (const run of value.match(/[\u3400-\u9fff]+/gu) ?? []) for (let i = 0; i < run.length - 1; i += 1) out.add(run.slice(i, i + 2)); return out; };
  const mine = grams(text); const scored = open.map((entry) => ({ entry, score: [...grams(entry.content)].filter((gram) => mine.has(gram)).length })).sort((a, b) => b.score - a.score); if (!scored[0] || scored[0].score < 1 || (scored[1] && scored[1].score === scored[0].score)) return; const target = scored[0]!.entry;
  if (/(?:改到|改成|改期|推迟|延后|挪到|推后|延至)/u.test(text)) { try { kernel.commitments.rescheduleFromText({ projectId, text, evidenceEventId, commitmentId: target.commitmentId, now }); } catch {} return; }
  const factor = (unit?: string) => unit === '万' || unit === 'w' ? 10000 : unit === '千' || unit === 'k' ? 1000 : unit === '百' ? 100 : 1; const fmt = (value: number) => value % 10000 === 0 ? `${value / 10000}万` : value % 1 === 0 ? `${Math.round(value)}元` : `${Number(value.toFixed(2))}元`;
  const baseContent = target.content.replace(/（已部分兑现[^）]*）/gu, ''); const amountOf = (source: string, pattern: RegExp) => { const match = pattern.exec(source); return match ? Number(match[1]) * factor(match[2]) : undefined; };
  const contentTotal = amountOf(baseContent, /(\d+(?:\.\d+)?)\s*(万|千|百|元|块|w|k)?(?!\s*[月日号点周天])/iu); const existing = /剩余\s*(\d+(?:\.\d+)?)\s*(万|千|百|元|块)?\s*仍待追踪/u.exec(target.content); const hasPartial = /已部分兑现/u.test(target.content); const remainingBefore = existing ? Number(existing[1]) * factor(existing[2]) : hasPartial ? undefined : contentTotal;
  const paid = amountOf(text, /(?:退|还|付|给|转|打款|兑现)[^。！？\d]{0,4}(\d+(?:\.\d+)?)\s*(万|千|百|元|块|w|k)?(?!\s*[月日号点周天])/iu);
  const partialCue = /(?:一半|部分|一部分|还剩|还差|剩下|余下|没(?:退|还|给|付)完|先(?:退|还|给|付)|只(?:退|还|给|付)|(?:退|还|付|给|转)[^。！？]{0,6}(?:一半|部分))/u.test(text);
  if (paid !== undefined && remainingBefore !== undefined) { if (paid >= remainingBefore - 1e-9) { if (hasPartial) { try { kernel.commitments.correctContent({ projectId, commitmentId: target.commitmentId, content: baseContent, evidenceEventId, now }); } catch {} } try { kernel.commitments.complete({ projectId, commitmentId: target.commitmentId, evidenceEventId, now }); } catch {} return; } const nextRemaining = remainingBefore - paid; const already = contentTotal !== undefined ? contentTotal - remainingBefore : undefined; const paidTotal = already !== undefined ? already + paid : paid; try { kernel.commitments.correctContent({ projectId, commitmentId: target.commitmentId, content: `${baseContent}（已部分兑现：已兑现${fmt(paidTotal)}，剩余${fmt(nextRemaining)}仍待追踪）`, evidenceEventId, now }); } catch {} return; }
  if (partialCue) { if (!hasPartial) { try { kernel.commitments.correctContent({ projectId, commitmentId: target.commitmentId, content: `${baseContent}（已部分兑现，剩余金额未明，仍待追踪）`, evidenceEventId, now }); } catch {} } return; }
  if (/(?:不|没|别|未)[^。！？]{0,6}(?:退|还|给|付|转|到账|完成|结清)|不退了|不还了|取消|算了|不用了|别等|没有下文|黄了|还不上|退不了|给不了|付不了|拿不到|没戏/u.test(text)) { if (/(?:取消|算了|不用了|别等|没有下文|黄了|还不上|退不了|给不了|付不了|拿不到|没戏|不退了|不还了|(?:不|没|别|未)[^。！？]{0,4}(?:退|还|给|付|转))/u.test(text)) { try { kernel.commitments.cancel({ projectId, commitmentId: target.commitmentId, evidenceEventId, now }); } catch {} } return; }
  const stripped = target.content.replace(/^(?:大后天|后天|明天|今天|今晚|这周|本周|下周|下个月|月底|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上|早上)\s*/u, '');
  const actor = /^([\p{Script=Han}]{2,4}?)(?:答应|承诺|说好|表示|会|将|称|说)/u.exec(stripped)?.[1] ?? /^([\p{Script=Han}]{2,3})(?=交|发|送|给|还|退|付|寄|来|去|做|完成|处理|确认|联系|通知|安排|准备)/u.exec(stripped)?.[1];
  const actorIndex = actor ? text.indexOf(actor) : -1;
  const outbound = Boolean(actor && actorIndex >= 0 && /(?:给|向|找|跟|和|与|替|帮|代|(?<![因认以])为|提醒|问|告诉|联系|通知|发|送|寄|交|转)(?:了|过|给|到)?\s*$/.test(text.slice(0, actorIndex)));
  const actorLed = Boolean(actor && text.trim().startsWith(actor));
  const received = /(?:到账|已退|已还|结清|打款|收到退款|退款到账)/u.test(text);
  if (!outbound && /(?:退|还|给|付|转|打款|结清|兑现|完成|搞定|拿到|收到)[^。！？]{0,6}了|到账|已退|已还|结清/u.test(text) && (actorLed || received || scored[0].score >= 3)) { try { kernel.commitments.complete({ projectId, commitmentId: target.commitmentId, evidenceEventId, now }); } catch {} }
}
  recordMessage(input: {
    threadId: string;
    turnId: string;
    turnSeq?: number;
    role: 'user' | 'assistant';
    content: string;
    eventOrdinal: number;
    memoryExcluded?: boolean;
    parentEventId?: string;
    prevEventId?: string;
    causalityType?: 'replies_to';
  }): { event: MemoryEvent; redactions: number; turnSeq: number } | undefined {
    if (this.paused()) return undefined;
    const { kernel, agentId, projectId, sessionId } = this.options;
    const channel = this.options.channel?.();
    const memoryExcluded = input.memoryExcluded ?? (input.role === 'user' && this.isMemoryExclusion(input.content));
    const marked = this.markWithVault(input.content, !memoryExcluded && input.role === 'user', input.role === 'user');
    const turnSeq = input.turnSeq ?? this.options.backend.nextTurnSeq(input.threadId, projectId);
    const event = kernel.recordRawEvent({
      projectId,
      workspaceId: projectId,
      threadId: input.threadId,
      sessionId,
      turnId: input.turnId,
      turnSeq,
      role: input.role, ...(this.options.now ? { occurredAt: this.options.now() } : {}),
      content: marked.value,
      eventOrdinal: input.eventOrdinal,
      parentEventId: input.parentEventId,
      prevEventId: input.prevEventId,
      causalityType: input.causalityType,
      sourceId: `${agentId}:${sessionId}`,
      metadata: { sourceAgent: agentId, source: 'companion-shell', kind: 'turn', captureLane: CONVERSATION_CAPTURE_LANE, ...(channel ? { channel } : {}), ...marked.metadata, ...(memoryExcluded ? { memoryExcluded: true, memoryExclusionReason: 'owner_dont_remember', ...(input.role === 'assistant' ? { memoryExclusionAutoReply: true } : {}) } : {}) },
    });
    return { event, redactions: markTotal(marked.metadata), turnSeq };
  }
  async recordToolCall(input: {
    threadId: string;
    turnId: string;
    turnSeq: number;
    assistantEventId?: string;
    toolCallId: string;
    toolName: string;
    input?: unknown;
    eventOrdinal: number;
    memoryExcluded?: boolean;
  }): Promise<{ event: MemoryEvent; redactions: number } | undefined> {
    if (this.paused()) return undefined;
    const { backend, agentId, projectId, sessionId } = this.options;
    const marked = this.markWithVault(input.input, !input.memoryExcluded);
    const event = await backend.ingestToolCall({
      agentId,
      projectId,
      workspaceId: projectId,
      sessionId,
      threadId: input.threadId,
      turnId: input.turnId,
      turnSeq: input.turnSeq,
      assistantEventId: input.assistantEventId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      input: marked.value,
      eventOrdinal: input.eventOrdinal,
      metadata: { sourceAgent: agentId, ...marked.metadata, ...(input.memoryExcluded ? { memoryExcluded: true, memoryExclusionReason: 'owner_dont_remember' } : {}) },
    });
    return { event, redactions: markTotal(marked.metadata) };
  }
  async recordToolResult(input: {
    threadId: string;
    turnId: string;
    turnSeq: number;
    toolCallEventId: string;
    toolCallId: string;
    toolName: string;
    output: string;
    isError: boolean;
    blockedReason?: string;
    eventOrdinal: number;
    promotesToolObservation?: boolean;
    memoryExcluded?: boolean;
  }): Promise<{ event: MemoryEvent; redactions: number } | undefined> {
    if (this.paused()) return undefined;
    const { backend, agentId, projectId, sessionId } = this.options;
    const marked = this.markWithVault(input.output, !input.memoryExcluded);
    const event = await backend.ingestToolObservation({
      agentId,
      projectId,
      workspaceId: projectId,
      sessionId,
      threadId: input.threadId,
      turnId: input.turnId,
      turnSeq: input.turnSeq,
      toolCallEventId: input.toolCallEventId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      output: boundToolResult(marked.value),
      eventOrdinal: input.eventOrdinal,
      metadata: {
        sourceAgent: agentId,
        isError: input.isError,
        ...(input.blockedReason ? { blockedReason: input.blockedReason } : {}),
        ...(input.promotesToolObservation ? { [TOOL_OBSERVATION_PROMOTED_KEY]: true } : {}),
        ...marked.metadata,
        ...(input.memoryExcluded ? { memoryExcluded: true, memoryExclusionReason: 'owner_dont_remember' } : {}),
      },
    });
    return { event, redactions: markTotal(marked.metadata) };
  }
  async finalizeRun(summary: RunSummary, threadId: string, captured: CapturedTurn): Promise<CaptureResult> {
    if (this.paused()) {
      this.options.trace?.append('capture_paused', {
        kind: 'run',
        runId: summary.runId,
        turnId: summary.turnId,
        toolCalls: summary.toolCalls.length,
        toolResults: summary.toolResults.length,
        userChars: summary.userText.length,
        assistantChars: summary.assistantText.length,
      });
      return { turnId: summary.turnId, toolCallEventIds: [], toolResultEventIds: [], redactionCount: 0 };
    }
    const { backend, agentId, projectId, sessionId } = this.options;
    const channel = this.options.channel?.();
    const assistantEventId = captured.assistantEventIds.at(-1);
    const result = await backend.rememberTurnWithResult({
      agentId,
      projectId,
      workspaceId: projectId,
      sessionId,
      threadId,
      turnId: summary.turnId,
      userText: captured.userText,
      assistantText: summary.assistantText || undefined,
      ingestMode: 'selective_compile',
      metadata: { sourceAgent: agentId, source: 'companion-shell', kind: 'turn', captureLane: CONVERSATION_CAPTURE_LANE, ...(channel ? { channel } : {}) },
      prewritten: { userEventId: captured.userEventId, assistantEventIds: captured.assistantEventIds },
    });
    this.options.trace?.append('capture_run', {
      runId: summary.runId,
      turnId: summary.turnId,
      redactionCount: captured.redactionCount,
      toolCalls: summary.toolCalls.length,
      toolResults: summary.toolResults.length,
    });
    return {
      turnId: summary.turnId,
      userEventId: captured.userEventId,
      assistantEventId,
      toolCallEventIds: captured.toolCallEventIds,
      toolResultEventIds: captured.toolResultEventIds,
      redactionCount: captured.redactionCount,
      ...(result.receipt ? { receipt: result.receipt } : {}),
    };
  }
  async captureRun(summary: RunSummary, threadId: string): Promise<CaptureResult> {
    if (this.paused()) {
      this.options.trace?.append('capture_paused', {
        kind: 'run',
        runId: summary.runId,
        turnId: summary.turnId,
        toolCalls: summary.toolCalls.length,
        toolResults: summary.toolResults.length,
        userChars: summary.userText.length,
        assistantChars: summary.assistantText.length,
      });
      return { turnId: summary.turnId, toolCallEventIds: [], toolResultEventIds: [], redactionCount: 0 };
    }
    if (summary.origin === 'emergence') return this.captureAutonomousRun(summary, threadId);
    const { backend, agentId, projectId, sessionId } = this.options;
    const channel = this.options.channel?.();
    const user = this.markWithVault(summary.userText);
    const assistant = this.markWithVault(summary.assistantText);
    const marks = mergeMarks([user.metadata, assistant.metadata]);
    let redactionCount = markTotal(user.metadata) + markTotal(assistant.metadata);
    const result = await backend.rememberTurnWithResult({
      agentId,
      projectId,
      workspaceId: projectId,
      sessionId,
      threadId,
      turnId: summary.turnId,
      userText: user.value,
      assistantText: assistant.value || undefined,
      ingestMode: 'selective_compile',
      metadata: { sourceAgent: agentId, source: 'companion-shell', kind: 'turn', captureLane: CONVERSATION_CAPTURE_LANE, ...(channel ? { channel } : {}), ...marks },
    });
    const assistantEventId = result.rawEventIds[1];
    const toolCallEventIds: string[] = [];
    const toolResultEventIds: string[] = [];
    const byCallId = new Map<string, string>();
    const promotesToolObservation = promotesToolObservations(summary.userText);
    for (const call of summary.toolCalls) {
      const input = this.markWithVault(call.input);
      redactionCount += markTotal(input.metadata);
      const event = await backend.ingestToolCall({
        agentId,
        projectId,
        workspaceId: projectId,
        sessionId,
        threadId,
        turnId: summary.turnId,
        assistantEventId,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        input: input.value,
        metadata: { sourceAgent: agentId, ...input.metadata, ...(this.isMemoryExclusion(summary.userText) ? { memoryExcluded: true, memoryExclusionReason: 'owner_dont_remember' } : {}) },
      });
      toolCallEventIds.push(event.eventId);
      byCallId.set(call.toolCallId, event.eventId);
    }
    for (const resultEntry of summary.toolResults) {
      const toolCallEventId = byCallId.get(resultEntry.toolCallId);
      if (!toolCallEventId) continue;
      const output = this.markWithVault(resultEntry.output);
      redactionCount += markTotal(output.metadata);
      const event = await backend.ingestToolObservation({
        agentId,
        projectId,
        workspaceId: projectId,
        sessionId,
        threadId,
        turnId: summary.turnId,
        toolCallEventId,
        toolCallId: resultEntry.toolCallId,
        toolName: resultEntry.toolName,
        output: boundToolResult(output.value),
        metadata: {
          sourceAgent: agentId,
          isError: resultEntry.isError,
          ...((promotesToolObservation || (resultEntry.toolName === 'delegate_acp' && !resultEntry.isError && !/verification=unverified/u.test(resultEntry.output))) ? { [TOOL_OBSERVATION_PROMOTED_KEY]: true } : {}),
          ...output.metadata,
          ...(this.isMemoryExclusion(summary.userText) ? { memoryExcluded: true, memoryExclusionReason: 'owner_dont_remember' } : {}),
        },
      });
      toolResultEventIds.push(event.eventId);
    }
    this.options.trace?.append('capture_run', {
      runId: summary.runId,
      turnId: summary.turnId,
      redactionCount,
      toolCalls: summary.toolCalls.length,
      toolResults: summary.toolResults.length,
    });
    return {
      turnId: summary.turnId,
      userEventId: result.rawEventIds[0],
      assistantEventId,
      toolCallEventIds,
      toolResultEventIds,
      redactionCount,
      ...(result.receipt ? { receipt: result.receipt } : {}),
    };
  }
  private async captureAutonomousRun(summary: RunSummary, threadId: string): Promise<CaptureResult> {
    const { backend, agentId, projectId, sessionId } = this.options;
    const assistant = this.markWithVault(summary.assistantText || '(no assistant text)');
    let redactionCount = markTotal(assistant.metadata);
    const event = await backend.ingestTaskEvent({
      agentId,
      projectId,
      workspaceId: projectId,
      sessionId,
      threadId,
      turnId: summary.turnId,
      title: 'autonomous run',
      content: assistant.value,
      metadata: {
        sourceAgent: agentId,
        source: 'companion-shell',
        kind: 'autonomous-run',
        origin: 'emergence',
        ...assistant.metadata,
      },
    });
    const assistantEventId = event.eventId;
    const toolCallEventIds: string[] = [];
    const toolResultEventIds: string[] = [];
    const byCallId = new Map<string, string>();
    for (const call of summary.toolCalls) {
      const input = this.markWithVault(call.input);
      redactionCount += markTotal(input.metadata);
      const toolEvent = await backend.ingestToolCall({
        agentId,
        projectId,
        workspaceId: projectId,
        sessionId,
        threadId,
        turnId: summary.turnId,
        assistantEventId,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        input: input.value,
        metadata: { sourceAgent: agentId, origin: 'emergence', ...input.metadata },
      });
      toolCallEventIds.push(toolEvent.eventId);
      byCallId.set(call.toolCallId, toolEvent.eventId);
    }
    for (const resultEntry of summary.toolResults) {
      const toolCallEventId = byCallId.get(resultEntry.toolCallId);
      if (!toolCallEventId) continue;
      const output = this.markWithVault(resultEntry.output);
      redactionCount += markTotal(output.metadata);
      const toolEvent = await backend.ingestToolObservation({
        agentId,
        projectId,
        workspaceId: projectId,
        sessionId,
        threadId,
        turnId: summary.turnId,
        toolCallEventId,
        toolCallId: resultEntry.toolCallId,
        toolName: resultEntry.toolName,
        output: boundToolResult(output.value),
        metadata: { sourceAgent: agentId, origin: 'emergence', isError: resultEntry.isError, ...output.metadata },
      });
      toolResultEventIds.push(toolEvent.eventId);
    }
    this.options.trace?.append('capture_run', {
      runId: summary.runId,
      turnId: summary.turnId,
      origin: 'emergence',
      redactionCount,
      toolCalls: summary.toolCalls.length,
      toolResults: summary.toolResults.length,
    });
    return { turnId: summary.turnId, assistantEventId, toolCallEventIds, toolResultEventIds, redactionCount };
  }
  async captureTerminalRecord(text: string, threadId: string, title = 'terminal record'): Promise<MemoryEvent | undefined> {
    if (this.paused()) {
      this.options.trace?.append('capture_paused', { kind: 'terminal-record', threadId, chars: text.length });
      return undefined;
    }
    const { backend, agentId, projectId, sessionId } = this.options;
    const redacted = this.markWithVault(text);
    return backend.ingestTaskEvent({
      agentId,
      projectId,
      workspaceId: projectId,
      sessionId,
      threadId,
      title,
      content: redacted.value,
      metadata: { sourceAgent: agentId, kind: 'terminal-record', ...redacted.metadata },
    });
  }
}
function markTotal(metadata: Record<string, unknown>): number {
  return Number((metadata.secretFindings as { total?: number } | undefined)?.total ?? 0);
}
function mergeMarks(list: Array<Record<string, unknown>>): Record<string, unknown> {
  let total = 0;
  let chars = 0;
  for (const mark of list) {
    total += markTotal(mark);
    chars += Number((mark.redaction as { chars?: number } | undefined)?.chars ?? 0);
  }
  if (total === 0) return {};
  return { secretFindings: { total }, redaction: { count: total, chars } };
}
export interface CapturePluginConfig {
  agentId: string;
  projectId: string;
  sessionId: string;
  channel?: () => string;
  paused?: () => boolean;
  steeringPending?: () => boolean;
  now?: () => number;
  dataDir?: string;
}
export function capturePlugin(config: CapturePluginConfig): NativePlugin {
  return {
    name: 'capture',
    inject: ['eventBus', 'memory', 'kernel', 'clock', 'trace'],
    provide: ['capture'],
    apply(ctx) {
      const backend = ctx.getService<KernelAgentMemoryBackend>('memory');
      const kernel = ctx.getService<MemoryKernel>('kernel');
      const clock = ctx.getService<{ localDate(at?: number): string }>('clock');
      const trace = ctx.getService<TraceLog>('trace');
      const eventBus = ctx.getService<{ emit(name: string, payload: unknown): unknown }>('eventBus');
      const service = new CaptureService({
        backend,
        kernel,
        agentId: config.agentId,
        projectId: config.projectId,
        get sessionId() {
          return config.sessionId;
        },
        channel: config.channel,
        ...(config.dataDir ? { dataDir: config.dataDir } : {}),
        ...(config.now ? { now: config.now } : {}),
        trace,
        paused: config.paused,
      });
      interface Buffer {
        userText: string;
        assistantText: string[];
        toolCalls: RunSummary['toolCalls'];
        toolResults: RunSummary['toolResults'];
        userEventId?: string;
        primaryUserText?: string;
        assistantEventIds: string[];
        toolCallEventIds: string[];
        toolResultEventIds: string[];
        byCallId: Map<string, string>;
        turnSeq?: number;
        ordinal: number;
        redactionCount: number;
        memoryExcluded?: boolean;
      }
      const buffers = new Map<string, Buffer>();
      let previousToolResultEventIds: string[] = [];
      const ensure = (runId: string): Buffer => {
        const existing = buffers.get(runId);
        if (existing) return existing;
        const created: Buffer = {
          userText: '',
          assistantText: [],
          toolCalls: [],
          toolResults: [],
          assistantEventIds: [],
          toolCallEventIds: [],
          toolResultEventIds: [],
          byCallId: new Map(),
          ordinal: 0,
          redactionCount: 0,
        };
        buffers.set(runId, created);
        return created;
      };
      ctx.on('message_end', async (event: { message?: { role?: string; content?: string; toolsAdded?: string[]; toolsRemoved?: string[] } }, busCtx?: { runId?: string }) => {
        if (!busCtx?.runId) return;
        const added = event.message?.toolsAdded ?? [];
        const removed = event.message?.toolsRemoved ?? [];
        if (event.message?.role === 'system' && (added.length > 0 || removed.length > 0)) {
          if (service.paused()) {
            trace?.append('capture_paused', { kind: 'tool-loadout', toolsAdded: added.length, toolsRemoved: removed.length });
            return;
          }
          await backend.ingestTaskEvent({
            agentId: config.agentId,
            projectId: config.projectId,
            workspaceId: config.projectId,
            sessionId: config.sessionId,
            threadId: `companion-day:${clock.localDate()}`,
            title: 'tool-loadout declaration',
            content: JSON.stringify({ toolsAdded: added, toolsRemoved: removed }),
            metadata: { sourceAgent: config.agentId, source: 'companion-shell', kind: 'tool-loadout', toolsAdded: added, toolsRemoved: removed },
          });
          return;
        }
        const buffer = ensure(busCtx.runId);
        const content = event.message?.content ?? '';
        if (event.message?.role === 'user') {
          if (promotesToolObservations(content) && previousToolResultEventIds.length > 0) {
            for (const eventId of previousToolResultEventIds) backend.markToolObservationPromoted(eventId);
            previousToolResultEventIds = [];
          }
          buffer.userText = content;
          buffer.memoryExcluded = service.isMemoryExclusion(content);
          const written = service.recordMessage({
            threadId: `companion-day:${clock.localDate()}`,
            turnId: `${busCtx.runId}:0`,
            turnSeq: buffer.turnSeq,
            role: 'user',
            content,
            eventOrdinal: ++buffer.ordinal,
            memoryExcluded: buffer.memoryExcluded,
          });
          if (written) {
            buffer.turnSeq = written.turnSeq;
            buffer.redactionCount += written.redactions;
            if (!buffer.userEventId) {
              buffer.userEventId = written.event.eventId;
              buffer.primaryUserText = content;
              const ordinal = /^\s*第\s*([一二三1-3])\s*(?:条|个)\s*[。.!！]?\s*$/u.exec(content)?.[1];
              const ordinalIndex = ordinal ? '一二三'.indexOf(ordinal) : -1;
              const ordinalPosition = ordinalIndex >= 0 ? ordinalIndex : ordinal ? Number(ordinal) - 1 : -1;
              const selected = ordinal && pendingCorrection?.projectId === config.projectId && ordinalPosition >= 0
                ? kernel.commitments.list({ projectId: config.projectId, now: Date.now(), statuses: ['pending', 'due_soon', 'overdue'], limit: 100 }).filter((entry) => entry.content.includes(pendingCorrection!.from))[ordinalPosition]
                : undefined;
              if (selected && pendingCorrection) {
                kernel.commitments.correctContent({ projectId: config.projectId, commitmentId: selected.commitmentId, content: selected.content.replace(pendingCorrection.from, pendingCorrection.to), evidenceEventId: written.event.eventId, now: Date.now() });
                pendingCorrection = undefined;
              } else {
                const correction = kernel.commitments.correctContentFromText({ projectId: config.projectId, text: content, evidenceEventId: written.event.eventId, now: Date.now() });
                pendingCorrection = correction.status === 'ambiguous' && correction.from && correction.to ? { projectId: config.projectId, from: correction.from, to: correction.to } : undefined;
              }
              kernel.commitments.changeRecurrenceFromText({ projectId: config.projectId, text: content, evidenceEventId: written.event.eventId, now: Date.now() });
              kernel.commitments.rescheduleFromText({ projectId: config.projectId, text: content, evidenceEventId: written.event.eventId, now: Date.now() });
              kernel.commitments.completeBatchFromText({ projectId: config.projectId, text: content, evidenceEventId: written.event.eventId, now: Date.now() });
              kernel.commitments.cancelBatchFromText({ projectId: config.projectId, text: content, evidenceEventId: written.event.eventId, now: Date.now() });
              kernel.commitments.cancelMinuteFromText({ projectId: config.projectId, text: content, evidenceEventId: written.event.eventId, now: Date.now() }); service.autoResolveThirdParty(kernel, config.projectId, content, written.event.eventId, config.now ? config.now() : Date.now()); if (buffer.memoryExcluded) service.applyEarlierExclusion(kernel, config.projectId, content, written.event.eventId, config.now ? config.now() : Date.now());
            }
          }
        }
        if (event.message?.role === 'assistant' && content) {
          const safeContent = isCredentialQuestion(buffer.userText) && (hasCredentialMaterial(content) || hasMemoryExclusions(kernel, config.projectId)) ? CREDENTIAL_REFUSAL_TEXT : content;
          buffer.assistantText.push(safeContent);
          if (buffer.userEventId) {
            const written = service.recordMessage({
              threadId: `companion-day:${clock.localDate()}`,
              turnId: `${busCtx.runId}:0`,
              turnSeq: buffer.turnSeq,
              role: 'assistant',
              content: safeContent,
              eventOrdinal: ++buffer.ordinal,
              memoryExcluded: buffer.memoryExcluded,
              parentEventId: buffer.assistantEventIds.at(-1) ?? buffer.userEventId,
              prevEventId: buffer.assistantEventIds.at(-1) ?? buffer.userEventId,
              causalityType: 'replies_to',
            });
            if (written) {
              buffer.assistantEventIds.push(written.event.eventId);
              buffer.redactionCount += written.redactions;
            }
          }
        }
      });
      ctx.on('tool_execution_start', async (event: { toolCallId?: string; toolName?: string; input?: unknown }, busCtx?: { runId?: string }) => {
        if (!busCtx?.runId || !event.toolCallId || !event.toolName) return;
        const buffer = ensure(busCtx.runId);
        buffer.toolCalls.push({ toolCallId: event.toolCallId, toolName: event.toolName, input: event.input });
        if (!buffer.userEventId || buffer.turnSeq === undefined) return;
        const written = await service.recordToolCall({
          threadId: `companion-day:${clock.localDate()}`,
          turnId: `${busCtx.runId}:0`,
          turnSeq: buffer.turnSeq,
          assistantEventId: buffer.assistantEventIds.at(-1) ?? buffer.userEventId,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          input: event.input,
          eventOrdinal: ++buffer.ordinal,
          memoryExcluded: buffer.memoryExcluded,
        });
        if (written) {
          buffer.toolCallEventIds.push(written.event.eventId);
          buffer.byCallId.set(event.toolCallId, written.event.eventId);
          buffer.redactionCount += written.redactions;
        }
      });
      ctx.on('tool_execution_end', async (event: { toolCallId?: string; toolName?: string; result?: RunSummary['toolResults'][number] }, busCtx?: { runId?: string }) => {
        if (!busCtx?.runId || !event.result) return;
        const buffer = ensure(busCtx.runId);
        buffer.toolResults.push(event.result);
        const toolCallEventId = event.toolCallId ? buffer.byCallId.get(event.toolCallId) : undefined;
        if (!toolCallEventId || !event.result.toolCallId || buffer.turnSeq === undefined) return;
        const written = await service.recordToolResult({
          threadId: `companion-day:${clock.localDate()}`,
          turnId: `${busCtx.runId}:0`,
          turnSeq: buffer.turnSeq,
          toolCallEventId,
          toolCallId: event.result.toolCallId,
          toolName: event.result.toolName,
          output: event.result.output,
          isError: event.result.isError,
          blockedReason: event.result.blocked?.reason,
          eventOrdinal: ++buffer.ordinal,
          promotesToolObservation: (event.result.toolName === 'delegate_acp' && !event.result.isError && !/verification=unverified/u.test(event.result.output)) || promotesToolObservations(buffer.userText),
          memoryExcluded: buffer.memoryExcluded,
        });
        if (written) {
          buffer.toolResultEventIds.push(written.event.eventId);
          buffer.redactionCount += written.redactions;
          if (event.result.toolName === 'delegate_acp' && !event.result.isError && !/verification=unverified/u.test(event.result.output) && !config.steeringPending?.()) { try { const call = buffer.toolCalls.find((entry) => entry.toolCallId === event.result!.toolCallId); const task = String((call?.input && typeof call.input === 'object' ? (call.input as { task?: unknown }).task : undefined) ?? buffer.primaryUserText ?? buffer.userText ?? '').trim(); const now = config.now ? config.now() : Date.now(); if (task) { kernel.commitments.compile({ projectId: config.projectId, now }); const open = kernel.commitments.list({ projectId: config.projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue'] }); const matched = open.filter((entry) => contentOverlaps(entry.content, `${task} ${buffer.primaryUserText ?? buffer.userText ?? ''}`)); if (matched.length === 1) kernel.commitments.complete({ projectId: config.projectId, commitmentId: matched[0]!.commitmentId, evidenceEventId: written.event.eventId, now }); const goalBook = new GoalBook(kernel.eventStore); const goals = goalBook.list(config.projectId).filter((goal) => goal.status === 'active').filter((goal) => contentOverlaps(`${goal.objective} ${goal.criteria}`, `${task} ${buffer.primaryUserText ?? buffer.userText ?? ''}`)); if (goals.length === 1) goalBook.progress({ projectId: config.projectId, goalId: goals[0]!.goalId, note: `委托外部完成：${task.slice(0, 120)}`, now }); } } catch {} }
        }
      });
      ctx.on('agent_end', async (event: { summary?: RunSummary }, busCtx?: { runId?: string }) => {
        const runId = busCtx?.runId ?? event.summary?.runId;
        if (!runId) return;
        const origin = event.summary?.origin ?? 'user';
        const buffer = buffers.get(runId);
        if (!buffer && origin === 'user') return;
        const toolResultEventIds = buffer?.toolResultEventIds ?? [];
        buffers.delete(runId);
        const summary: RunSummary = {
          runId,
          sessionId: event.summary?.sessionId ?? config.sessionId,
          turnId: event.summary?.turnId ?? `${runId}:0`,
          origin,
          userText: buffer?.userText ?? '',
          assistantText: buffer?.assistantText.join('\n') ?? '',
          toolCalls: buffer?.toolCalls ?? [],
          toolResults: buffer?.toolResults ?? [],
          turns: event.summary?.turns ?? 0,
          tokens: event.summary?.tokens ?? 0,
          stopReason: event.summary?.stopReason ?? 'run_complete',
          error: event.summary?.error,
        };
        const threadId = `companion-day:${clock.localDate()}`;
        try {
          if (origin === 'user' && buffer?.userEventId) {
            const result = await service.finalizeRun(summary, threadId, {
              userEventId: buffer.userEventId,
              assistantEventIds: buffer.assistantEventIds,
              toolCallEventIds: buffer.toolCallEventIds,
              toolResultEventIds: buffer.toolResultEventIds,
              redactionCount: buffer.redactionCount,
              userText: buffer.primaryUserText ?? buffer.userText,
            });
            if (result.receipt) await eventBus.emit('commitment_receipt', result.receipt);
            previousToolResultEventIds = toolResultEventIds;
          } else {
            const result = await service.captureRun(summary, threadId);
            if (result.receipt) await eventBus.emit('commitment_receipt', result.receipt);
          }
          kernel.commitments.compile({ projectId: config.projectId, now: Date.now() });
        } catch (error) {
          trace?.append('capture_failed', {
            runId,
            turnId: summary.turnId,
            message: error instanceof Error ? error.message : String(error),
            userChars: summary.userText.length,
            assistantChars: summary.assistantText.length,
            toolCalls: summary.toolCalls.length,
            toolResults: summary.toolResults.length,
          });
          throw error;
        }
      });
      ctx.provide('capture', service);
    },
  };
}
