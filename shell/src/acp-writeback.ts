import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { redactSecretText, serializeUntrustedMemory, type MemoryKernel } from 'cogmem';
import { parseAcpDeadlineAt } from './acp-approval.ts';
import { redactCredentialText, scanCredentials } from './plugins/credential-vault.ts';
import { isWithin } from './plugins/sandbox.ts';

export type AcpWritebackKind = 'fact' | 'inference' | 'commitment' | 'state';
export const ACP_WRITEBACK_KINDS: readonly AcpWritebackKind[] = ['fact', 'inference', 'commitment', 'state'];
export type AcpWritebackSourceType = 'session' | 'tool' | 'file' | 'observation';
const SOURCE_TYPES: readonly AcpWritebackSourceType[] = ['session', 'tool', 'file', 'observation'];
const OWNERS = ['user', 'agent', 'third-party'] as const;
const MAX_PROPOSALS = 20;
const MAX_RECORDS = 500;
const MAX_FILE_BYTES = 2_000_000;
const PROPOSAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/u;
const BLOCK_RE = /```cog-writeback[^\S\r\n]*\r?\n([\s\S]*?)```/gu;
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;
const AMOUNT_RE = /(?:[¥￥$]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:万|千|百)?\s*(?:美元|美金|元|块|欧元|日元|RMB|CNY|USD)|[零一二三四五六七八九十百千万亿两]+\s*(?:万|千|百)?\s*(?:美元|美金|元|块))/giu;
const AMOUNT_CUE_RE = /(?:房贷|房租|月供|工资|收入|存款|欠款|借款|付款|金额|报价|总价|费用|价格|预算|成本|还款|余额)[^0-9]{0,6}(\d+(?:\.\d+)?)\s*(万|千|百)?\s*(元|块)?/gu;
const AMBIGUOUS_AMOUNT_RE = /(?:大约|大概|左右|可能|也许|似乎|估计|不确定|若干|超过|不到|至少|约(?=\s*[¥￥$0-9零一二三四五六七八九十百千万亿两]))/u;
const AMOUNT_CAP_RE = /(?:上限|最高|最多|封顶|不超过)/u;
const AMOUNT_FLOOR_RE = /(?:下限|最低|最少|不少于|不低于)/u;
const NEGATION_RE = /(?:不是|并非|不在|不会|不能|不要|不可|不存在|不包含|不通过|未通过|不同意|不答应|没有|没能|未被|未能|未完成|未收到|未付款|未回复|未确认|未发生|尚未|从未|无法|无效|无变化|无改动|取消|失败|拒绝|否认|禁止|\bfailed\b|\bfailure\b|\bnot\b|\bnever\b|\brejected\b|\bdenied\b|\bcancell?ed\b)/iu;
const NEGATION_AMBIGUOUS_RE = /(?:可能不|可能没|可能未|也许不|也许没|也许未|大概不|大概没|大概未|不确定|不清楚|是否|有没有|[?？])/u;
const NON_ASSERTIVE_RE = /(?:如果|假如|假设|假使|倘若|要是|若是|只要|只有|除非|一旦|万一|即使|哪怕|无论|不管|不论|的话)|(?:例如|比如|譬如|举例|示例|例子|诸如)|[?？]|(?:说|称|表示|声称|转述|写道)(?:[：:，,\s]|我|他|她|他们|她们)|据.{1,8}(?:说|称|报道)|(?:听说|据说|据称|据报道)|(?:可能|也许|或许|大概|似乎|大约|估计|疑似)|(?:^|[^A-Za-z])(?:if|unless|maybe|perhaps|allegedly|reportedly|according to|for example|such as|e\.g\.)(?![A-Za-z])|(?:said|says|claimed)\s/iu;

export const ACP_WRITEBACK_GUIDE = 'Proposals are recorded only from one fenced block: ```cog-writeback\\n[{"kind":"fact|inference|commitment|state","content":"...","subject":"...","source":{"type":"session|tool|file|observation","ref":"...","quote":"...","at":"ISO time"},"owner":"user|agent|third-party","recipient":"...","observedAt":"ISO time"}]\\n```. Free text in files or verify output proves only that the source wrote it: inference may cite one complete source line (or one complete verify output line) and is always labeled as inference; fact, commitment and state cannot use free text (rejected free_text_unverified). fact and state require a complete host structured field as quote: git workspace=/head=/status=/diff=, verify workspace=/command=/exit=, or task task=/agent=/workspace=/session=/startedAt=/finishedAt=; content must equal that field verbatim, and conditionals, reported speech, examples, questions or hedges are rejected as claim_not_assertive. commitment requires owner, recipient bound as the promise object (给|向|对|帮|为 + recipient) and a trusted speaker at sentence start, and is rejected unless such a trusted source exists. state additionally requires subject and observedAt within 120 seconds of host observation time; hostReadAt and hostObservedAt are recorded separately. Only inference may use session-only self-report. In a write task, files created or modified by the executor are rejected as source_executor_written. Each entry is verified on its own source; verifyCommand exit 0 does not upgrade other claims. Missing source, subject/recipient mismatch, unclear amount or negation semantics are rejected. No credentials or excluded content. Prose outside the block is never recorded.';

export interface AcpWritebackEvidence {
  taskId: string;
  agent: string;
  sessionId?: string;
  workspace: string;
  startedAt?: number;
  finishedAt?: number;
  gitHead?: string;
  gitStatus?: string;
  gitDiffStat?: string;
  verifyCommand?: string;
  verifyExit?: number;
  verifyOutput?: string;
  writeTask?: boolean;
  baselineHead?: string;
}

export interface AcpWritebackRecord {
  proposalHash: string;
  proposalId: string | null;
  taskId: string;
  at: number;
  status: 'accepted' | 'rejected' | 'duplicate';
  kind?: AcpWritebackKind;
  reason?: string;
  eventId?: string;
  sourceType?: AcpWritebackSourceType;
  sourceRef?: string;
  verification?: string;
  compileStatus?: 'compiled' | 'compile_failed';
}

interface AcpWritebackLedgerFile {
  records: AcpWritebackRecord[];
}

export class AcpWritebackLedger {
  private readonly path: string;

  constructor(private readonly dataDir: string, private readonly now: () => number = Date.now) {
    this.path = join(this.dataDir, 'acp-writeback.json');
  }

  private read(): AcpWritebackLedgerFile {
    let raw: string;
    try {
      raw = readFileSync(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return { records: [] };
      throw new Error(`acp_writeback_ledger_unreadable: ${error instanceof Error ? error.message : String(error)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('acp_writeback_ledger_corrupt: invalid_json');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('acp_writeback_ledger_corrupt: invalid_structure');
    const records = (parsed as { records?: unknown }).records;
    if (!Array.isArray(records)) throw new Error('acp_writeback_ledger_corrupt: invalid_records');
    for (const record of records) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('acp_writeback_ledger_corrupt: invalid_record');
      const row = record as Record<string, unknown>;
      if (typeof row.proposalHash !== 'string' || typeof row.taskId !== 'string' || typeof row.at !== 'number') throw new Error('acp_writeback_ledger_corrupt: invalid_record');
      if (row.status !== 'accepted' && row.status !== 'rejected' && row.status !== 'duplicate') throw new Error('acp_writeback_ledger_corrupt: invalid_status');
    }
    return { records: records as AcpWritebackRecord[] };
  }

  private write(data: AcpWritebackLedgerFile): void {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ records: data.records.slice(-MAX_RECORDS) }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.path);
  }

  ensureReadable(): void {
    this.read();
  }

  list(): AcpWritebackRecord[] {
    return this.read().records;
  }

  append(record: Omit<AcpWritebackRecord, 'at'>): void {
    const data = this.read();
    data.records.push({ ...record, at: this.now() });
    this.write(data);
  }

  acceptedHash(hash: string): AcpWritebackRecord | undefined {
    const records = this.read().records;
    for (let index = records.length - 1; index >= 0; index -= 1) {
      const record = records[index]!;
      if (record.proposalHash === hash && record.status === 'accepted') return record;
    }
    return undefined;
  }
}

export interface AcpWritebackOutcome {
  accepted: number;
  rejected: number;
  duplicate: number;
  uncompiled: number;
  recovered: number;
  lines: string[];
}

interface RawSource {
  type: AcpWritebackSourceType;
  ref: string;
  quote?: string;
  at?: string;
}

interface ResolvedSource {
  verification: string;
  trustedStructured: boolean;
  quote: string;
  evidenceText: string | null;
  fileSha256?: string;
  sourceAt: string | null;
  sourceRef: string;
}

interface Rejection {
  ok: false;
  reason: string;
}

interface NormalizedProposal {
  ok: true;
  kind: AcpWritebackKind;
  content: string;
  subject: string;
  recipient: string;
  owner: string;
  observedAt: string | null;
  proposalId: string | null;
  source: RawSource;
  hash: string;
}

function cleanWritebackText(value: unknown, limit: number): string {
  return serializeUntrustedMemory(redactCredentialText(redactSecretText(String(value ?? '')).text).text, limit);
}

function hasCredentialMaterial(value: string): boolean {
  return redactSecretText(value).count > 0 || scanCredentials(value).length > 0;
}

function excludedCheck(kernel: MemoryKernel, projectId: string, text: string): 'clear' | 'hit' | 'error' {
  let rows: Array<{ payload_json?: string }>;
  try {
    rows = kernel.eventStore.getDatabase().query("SELECT payload_json FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND COALESCE(json_extract(payload_json, '$.metadata.memoryExcluded'), 0) = 1 ORDER BY occurred_at DESC LIMIT 50").all(projectId) as Array<{ payload_json?: string }>;
  } catch {
    return 'error';
  }
  for (const row of rows) {
    let raw = '';
    try {
      raw = String((JSON.parse(row.payload_json ?? '{}') as { text?: unknown }).text ?? '').trim();
    } catch {
      continue;
    }
    if (raw.length < 2) continue;
    if (text.includes(raw)) return 'hit';
    for (const token of raw.match(/\d{3,}/gu) ?? []) if (text.includes(token)) return 'hit';
    const core = raw.replace(/^(?:请|麻烦)?(?:你)?(?:别|不要|不用|先别|不可以)\s*(?:把|将)?[^，,。！？\s]{0,20}?(?:记下来|记住|记录|记|存下来|保存)\s*[:：，,]?\s*/u, '').trim();
    if (core.length >= 2 && text.includes(core)) return 'hit';
  }
  return 'clear';
}

function canonicalUnit(unit: string | undefined): string {
  const value = (unit ?? '').toLowerCase();
  if (value === '元' || value === '块' || value === 'rmb' || value === 'cny') return 'cny';
  if (value === '美元' || value === '美金' || value === 'usd') return 'usd';
  if (value === '欧元') return 'eur';
  if (value === '日元') return 'jpy';
  return value;
}

function canonicalizeAmount(raw: string): string {
  const compact = raw.replace(/\s+/gu, '').replace(/[￥]/gu, '¥').replace(/\$/gu, 'usd');
  const match = /^(?:¥|usd)?(\d+(?:\.\d+)?)(万|千|百)?(元|块|美元|美金|欧元|日元|RMB|CNY|USD)?$/iu.exec(compact);
  if (!match) return compact.toLowerCase();
  const factor = match[2] === '万' ? 10_000 : match[2] === '千' ? 1_000 : match[2] === '百' ? 100 : 1;
  const value = Number(match[1]) * factor;
  const unit = canonicalUnit(match[3] ?? (compact.startsWith('¥') ? 'cny' : compact.startsWith('usd') ? 'usd' : ''));
  return `${Number(value.toFixed(6))}:${unit}`;
}

function amountBound(text: string, match: { start: number; end: number }): 'cap' | 'floor' | 'none' | 'both' {
  const window = text.slice(Math.max(0, match.start - 12), Math.min(text.length, match.end + 12));
  const cap = AMOUNT_CAP_RE.test(window);
  const floor = AMOUNT_FLOOR_RE.test(window);
  if (cap && floor) return 'both';
  if (cap) return 'cap';
  if (floor) return 'floor';
  return 'none';
}

function amountMatches(text: string): Array<{ value: string; start: number; end: number; bound: 'cap' | 'floor' | 'none' | 'both' }> {
  const out: Array<{ value: string; start: number; end: number }> = [];
  for (const match of text.matchAll(AMOUNT_RE)) {
    const start = match.index ?? 0;
    out.push({ value: canonicalizeAmount(match[0]), start, end: start + match[0].length });
  }
  for (const match of text.matchAll(AMOUNT_CUE_RE)) {
    const start = match.index ?? 0;
    out.push({ value: canonicalizeAmount(`${match[1]}${match[2] ?? ''}元`), start, end: start + match[0].length });
  }
  return out.filter((entry, index, array) => array.findIndex((other) => other.start === entry.start && other.value === entry.value) === index)
    .map((entry) => ({ ...entry, bound: amountBound(text, entry) }));
}

function ambiguousAmount(text: string, matches: Array<{ start: number; end: number }>): boolean {
  return matches.some((match) => AMBIGUOUS_AMOUNT_RE.test(text.slice(Math.max(0, match.start - 10), Math.min(text.length, match.end + 10))));
}

function amountsMatch(content: string, evidence: string): 'none' | 'ambiguous' | 'mismatch' | 'bound_mismatch' | 'ok' {
  const contentAmounts = amountMatches(content);
  if (contentAmounts.length === 0) return 'none';
  const evidenceAmounts = amountMatches(evidence);
  if (ambiguousAmount(content, contentAmounts) || ambiguousAmount(evidence, evidenceAmounts)) return 'ambiguous';
  if (contentAmounts.some((entry) => entry.bound === 'both') || evidenceAmounts.some((entry) => entry.bound === 'both')) return 'ambiguous';
  if (evidenceAmounts.length === 0) return 'mismatch';
  for (const entry of contentAmounts) {
    const sameValue = evidenceAmounts.filter((other) => other.value === entry.value);
    if (sameValue.length === 0) return 'mismatch';
    if (!sameValue.some((other) => other.bound === entry.bound)) return 'bound_mismatch';
  }
  return 'ok';
}

function gitEvidenceFields(evidence: AcpWritebackEvidence): string[] | null {
  if (evidence.gitHead === undefined) return null;
  const status = evidence.gitStatus && evidence.gitStatus.trim() !== '' ? evidence.gitStatus.trim() : '[clean]';
  const diff = evidence.gitDiffStat && evidence.gitDiffStat.trim() !== '' ? evidence.gitDiffStat.trim() : '[none]';
  return [`git workspace=${evidence.workspace}`, `head=${evidence.gitHead}`, `status=${status}`, `diff=${diff}`];
}

function gitEvidenceText(evidence: AcpWritebackEvidence): string | null {
  const fields = gitEvidenceFields(evidence);
  return fields === null ? null : fields.join(' ');
}

function verifyEvidenceFields(evidence: AcpWritebackEvidence): string[] | null {
  if (evidence.verifyCommand === undefined || evidence.verifyExit === undefined) return null;
  return [`verify workspace=${evidence.workspace}`, `command=${evidence.verifyCommand}`, `exit=${evidence.verifyExit}`];
}

function verifyEvidenceText(evidence: AcpWritebackEvidence): string | null {
  if (evidence.verifyCommand === undefined || evidence.verifyExit === undefined) return null;
  return `verify workspace=${evidence.workspace} command=${evidence.verifyCommand} exit=${evidence.verifyExit} output=${evidence.verifyOutput ?? ''}`;
}

function taskEvidenceFields(evidence: AcpWritebackEvidence): string[] {
  return [
    `task task=${evidence.taskId}`,
    `agent=${evidence.agent}`,
    `workspace=${evidence.workspace}`,
    `session=${evidence.sessionId ?? '[none]'}`,
    ...(evidence.startedAt !== undefined ? [`startedAt=${new Date(evidence.startedAt).toISOString()}`] : []),
    ...(evidence.finishedAt !== undefined ? [`finishedAt=${new Date(evidence.finishedAt).toISOString()}`] : []),
  ];
}

function taskEvidenceText(evidence: AcpWritebackEvidence): string {
  const git = gitEvidenceText(evidence);
  const verify = verifyEvidenceText(evidence);
  return [taskEvidenceFields(evidence).join(' '), ...(git ? [git] : []), ...(verify ? [verify] : [])].join('\n');
}

function evidenceForRef(ref: string, evidence: AcpWritebackEvidence): string | null {
  if (ref === 'git') return gitEvidenceText(evidence);
  if (ref === 'verify') return verifyEvidenceText(evidence);
  if (ref === 'task') return taskEvidenceText(evidence);
  return null;
}

function structuredEvidenceUnits(ref: string, evidence: AcpWritebackEvidence): string[] | null {
  if (ref === 'git') return gitEvidenceFields(evidence);
  if (ref === 'verify') return verifyEvidenceFields(evidence);
  if (ref === 'task') return taskEvidenceFields(evidence);
  return null;
}

function freeTextEvidenceUnits(ref: string, evidence: AcpWritebackEvidence): string[] | null {
  if (ref === 'verify') return (evidence.verifyOutput ?? '').split(/\r?\n/u).map(normalizeClaimText).filter((line) => line !== '');
  if (ref === 'git' || ref === 'task') return [];
  return null;
}

function normalizeClaimText(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function fileLineUnits(text: string): string[] {
  return text.split(/\r?\n/u).map(normalizeClaimText).filter((line) => line !== '');
}

function readWorkspaceFile(workspace: string, ref: string): { text: string; sha256: string; relPath: string } | { reason: string } {
  const rel = ref.trim();
  if (rel === '' || rel.startsWith('/') || rel.includes('\0')) return { reason: 'source_outside_workspace' };
  let realRoot: string;
  let realFile: string;
  try {
    realRoot = realpathSync(workspace);
  } catch {
    return { reason: 'source_unverified' };
  }
  try {
    realFile = realpathSync(resolve(workspace, rel));
  } catch {
    return { reason: 'source_unverified' };
  }
  if (!isWithin(realRoot, realFile)) return { reason: 'source_outside_workspace' };
  try {
    const stat = statSync(realFile);
    if (!stat.isFile()) return { reason: 'source_unverified' };
    if (stat.size > MAX_FILE_BYTES) return { reason: 'source_too_large' };
    const buffer = readFileSync(realFile);
    return { text: buffer.toString('utf8'), sha256: createHash('sha256').update(buffer).digest('hex'), relPath: relative(realRoot, realFile).split(sep).join('/') };
  } catch {
    return { reason: 'source_unverified' };
  }
}

function baselineFileReason(evidence: AcpWritebackEvidence, relPath: string, currentSha: string): string | null {
  if (!evidence.writeTask) return null;
  if (typeof evidence.baselineHead !== 'string' || evidence.baselineHead === '') return 'source_executor_written';
  const blob = Bun.spawnSync(['git', '-C', evidence.workspace, 'show', `${evidence.baselineHead}:${relPath}`], { stdout: 'pipe', stderr: 'pipe' });
  if (blob.exitCode !== 0) return 'source_executor_written';
  const baselineSha = createHash('sha256').update(blob.stdout).digest('hex');
  return baselineSha === currentSha ? null : 'source_executor_written';
}

function resolveSource(input: {
  source: RawSource;
  kind: AcpWritebackKind;
  workspace: string;
  evidence: AcpWritebackEvidence;
}): ResolvedSource | Rejection {
  const { source, kind, workspace, evidence } = input;
  const quote = typeof source.quote === 'string' ? source.quote.trim() : '';
  const unverifiedReason = kind === 'fact' ? 'fact_unverified' : kind === 'commitment' ? 'commitment_unverified' : 'state_unverified';
  if (source.type === 'session') {
    if (kind !== 'inference') return { ok: false, reason: unverifiedReason };
    return { verification: 'agent_session_report', trustedStructured: false, quote, evidenceText: quote !== '' ? quote : null, sourceAt: source.at ?? null, sourceRef: source.ref };
  }
  if (source.type === 'file') {
    const file = readWorkspaceFile(workspace, source.ref);
    if ('reason' in file) return { ok: false, reason: file.reason };
    const baseline = baselineFileReason(evidence, file.relPath, file.sha256);
    if (baseline !== null) return { ok: false, reason: baseline };
    if (quote !== '' && !fileLineUnits(file.text).includes(normalizeClaimText(quote))) return { ok: false, reason: 'source_quote_mismatch' };
    if (quote === '' && kind !== 'inference') return { ok: false, reason: unverifiedReason };
    return {
      verification: quote !== '' ? 'host_file_quote' : 'host_file_exists',
      trustedStructured: false,
      quote,
      evidenceText: quote !== '' ? quote : null,
      fileSha256: file.sha256,
      sourceAt: source.at ?? null,
      sourceRef: source.ref,
    };
  }
  let evidenceText: string | null = null;
  let ref = source.ref;
  let fileSha256: string | undefined;
  let trustedStructured = false;
  if (source.type === 'observation' && ref.startsWith('file:')) {
    const pathRef = ref.slice('file:'.length).trim();
    const file = readWorkspaceFile(workspace, pathRef);
    if ('reason' in file) return { ok: false, reason: file.reason };
    const baseline = baselineFileReason(evidence, file.relPath, file.sha256);
    if (baseline !== null) return { ok: false, reason: baseline };
    if (quote !== '' && !fileLineUnits(file.text).includes(normalizeClaimText(quote))) return { ok: false, reason: 'source_quote_mismatch' };
    if (quote === '' && kind !== 'inference') return { ok: false, reason: unverifiedReason };
    evidenceText = quote !== '' ? quote : file.text;
    fileSha256 = file.sha256;
    ref = `file:${pathRef}`;
  } else {
    const full = evidenceForRef(ref, evidence);
    const structured = structuredEvidenceUnits(ref, evidence);
    const freeText = freeTextEvidenceUnits(ref, evidence);
    if (full === null || structured === null || freeText === null) return { ok: false, reason: 'source_unverified' };
    if (quote !== '') {
      const normalizedQuote = normalizeClaimText(quote);
      if (structured.some((unit) => normalizeClaimText(unit) === normalizedQuote)) trustedStructured = true;
      else if (!freeText.some((unit) => normalizeClaimText(unit) === normalizedQuote)) return { ok: false, reason: 'source_quote_mismatch' };
    } else if (kind !== 'inference') return { ok: false, reason: unverifiedReason };
    evidenceText = quote !== '' ? quote : full;
  }
  return {
    verification: source.type === 'tool' ? 'host_tool_evidence' : 'host_observation',
    trustedStructured,
    quote,
    evidenceText,
    ...(fileSha256 ? { fileSha256 } : {}),
    sourceAt: source.at ?? null,
    sourceRef: ref,
  };
}

function parseSource(value: unknown): RawSource | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.type !== 'string' || !SOURCE_TYPES.includes(record.type as AcpWritebackSourceType)) return null;
  if (typeof record.ref !== 'string' || record.ref.trim() === '' || record.ref.length > 300) return null;
  if (record.quote !== undefined && (typeof record.quote !== 'string' || record.quote.length > 1000)) return null;
  if (record.at !== undefined && record.at !== null) {
    if (typeof record.at !== 'string' || parseAcpDeadlineAt(record.at) === null) return null;
  }
  return {
    type: record.type as AcpWritebackSourceType,
    ref: record.ref.trim(),
    ...(typeof record.quote === 'string' ? { quote: record.quote } : {}),
    ...(typeof record.at === 'string' ? { at: parseAcpDeadlineAt(record.at)! } : {}),
  };
}

function normalizeProposal(raw: unknown, kernel: MemoryKernel, projectId: string): NormalizedProposal | Rejection {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'invalid_proposal' };
  const record = raw as Record<string, unknown>;
  if (typeof record.kind !== 'string' || !ACP_WRITEBACK_KINDS.includes(record.kind as AcpWritebackKind)) return { ok: false, reason: 'invalid_kind' };
  const kind = record.kind as AcpWritebackKind;
  if (typeof record.content !== 'string' || record.content.trim() === '' || record.content.length > 1000) return { ok: false, reason: 'invalid_content' };
  const content = record.content.trim();
  const rawProposalId = record.proposalId ?? record.claimId;
  if (rawProposalId !== undefined && rawProposalId !== null) {
    if (typeof rawProposalId !== 'string' || !PROPOSAL_ID_RE.test(rawProposalId.trim())) return { ok: false, reason: 'invalid_proposal_id' };
  }
  const proposalId = typeof rawProposalId === 'string' && rawProposalId.trim() !== '' ? rawProposalId.trim() : null;
  const source = parseSource(record.source);
  if (!source) return { ok: false, reason: record.source === undefined || record.source === null ? 'missing_source' : 'invalid_source' };
  const subject = typeof record.subject === 'string' ? record.subject.trim() : '';
  const recipient = typeof record.recipient === 'string' ? record.recipient.trim() : '';
  const owner = typeof record.owner === 'string' ? record.owner.trim() : '';
  if (subject.length > 80 || recipient.length > 80) return { ok: false, reason: 'invalid_subject' };
  let observedAt: string | null = null;
  if (record.observedAt !== undefined && record.observedAt !== null) {
    if (typeof record.observedAt !== 'string' || !DATE_TIME_RE.test(record.observedAt.trim()) || parseAcpDeadlineAt(record.observedAt) === null) return { ok: false, reason: 'invalid_time' };
    observedAt = parseAcpDeadlineAt(record.observedAt)!;
  }
  if (kind === 'state' && observedAt === null) return { ok: false, reason: 'state_missing_observed_at' };
  if (kind === 'commitment') {
    if (!(OWNERS as readonly string[]).includes(owner)) return { ok: false, reason: 'owner_missing' };
    if (recipient === '') return { ok: false, reason: 'recipient_missing' };
  }
  if ((kind === 'fact' || kind === 'state') && subject === '') return { ok: false, reason: 'subject_missing' };
  const checkText = [content, subject, recipient, owner, source.ref, source.quote ?? ''].join('\n');
  if (hasCredentialMaterial(checkText)) return { ok: false, reason: 'credential_content' };
  const excluded = excludedCheck(kernel, projectId, checkText);
  if (excluded === 'hit') return { ok: false, reason: 'excluded_content' };
  if (excluded === 'error') return { ok: false, reason: 'excluded_check_failed' };
  const hash = createHash('sha256').update(JSON.stringify({ kind, content, subject, recipient, owner, observedAt, source: { type: source.type, ref: source.ref, quote: source.quote ?? '', at: source.at ?? null } })).digest('hex');
  return { ok: true, kind, content, subject, recipient, owner, observedAt, proposalId, source, hash };
}

function ownerEvidenceMatches(owner: string, content: string): boolean {
  const promise = '(?:已|已经)?(?:答应|承诺|说好|约好|保证)';
  if (owner === 'user') return new RegExp(`^(?:我|我们)${promise}`, 'u').test(content);
  if (owner === 'agent') return new RegExp(`^(?:助手|智能体|Cog|cog|agent|Agent)${promise}`, 'u').test(content);
  if (owner === 'third-party') {
    const match = new RegExp(`^([\\p{Script=Han}]{2,4})${promise}`, 'u').exec(content);
    if (!match) return false;
    return !['我们', '你们', '他们', '她们', '我', '你', '他', '她', '助手', '智能体'].includes(match[1]!);
  }
  return false;
}

function claimSupported(content: string, evidence: string): boolean {
  const normalizedContent = normalizeClaimText(content);
  return normalizedContent !== '' && normalizedContent === normalizeClaimText(evidence);
}

function recipientObjectMatches(recipient: string, text: string): boolean {
  if (recipient === '') return false;
  return ['给', '向', '对', '帮', '为'].some((lead) => text.includes(`${lead}${recipient}`));
}

function verifyProposal(input: {
  proposal: NormalizedProposal;
  workspace: string;
  evidence: AcpWritebackEvidence;
  nowMs: number;
}): ResolvedSource | Rejection {
  const { proposal, workspace, evidence, nowMs } = input;
  const { kind, content, subject, recipient, observedAt, source } = proposal;
  const resolved = resolveSource({ source, kind, workspace, evidence });
  if ('ok' in resolved) return resolved;
  if (kind !== 'inference' && (resolved.verification === 'agent_session_report' || resolved.quote === '')) return { ok: false, reason: kind === 'fact' ? 'fact_unverified' : kind === 'commitment' ? 'commitment_unverified' : 'state_unverified' };
  const verificationText = resolved.evidenceText;
  if (kind === 'fact' || kind === 'state') {
    if (!content.includes(subject)) return { ok: false, reason: 'subject_mismatch' };
    if (verificationText !== null && !verificationText.includes(subject)) return { ok: false, reason: 'subject_mismatch' };
  }
  if (kind === 'commitment') {
    if (!recipientObjectMatches(recipient, content)) return { ok: false, reason: 'recipient_mismatch' };
    if (verificationText !== null && !recipientObjectMatches(recipient, verificationText)) return { ok: false, reason: 'recipient_mismatch' };
    if (!ownerEvidenceMatches(proposal.owner, content)) return { ok: false, reason: 'owner_unverified' };
  }
  if (kind === 'state') {
    const observedMs = observedAt === null ? Number.NaN : Date.parse(observedAt);
    const hostObservedMs = evidence.finishedAt ?? nowMs;
    if (!Number.isFinite(observedMs) || Math.abs(observedMs - hostObservedMs) > 120_000) return { ok: false, reason: 'state_observed_at_unverified' };
  }
  if (kind === 'inference' && subject !== '') {
    if (!content.includes(subject)) return { ok: false, reason: 'subject_mismatch' };
    if (verificationText !== null && !verificationText.includes(subject)) return { ok: false, reason: 'subject_mismatch' };
  }
  const contentAmounts = amountMatches(content);
  if (contentAmounts.length > 0) {
    if (kind !== 'inference' && ambiguousAmount(content, contentAmounts)) return { ok: false, reason: 'amount_ambiguous' };
    if (verificationText === null) return { ok: false, reason: 'amount_unverifiable' };
    const compared = amountsMatch(content, verificationText);
    if (compared === 'ambiguous') return { ok: false, reason: 'amount_ambiguous' };
    if (compared === 'mismatch') return { ok: false, reason: 'amount_mismatch' };
    if (compared === 'bound_mismatch') return { ok: false, reason: 'amount_bound_mismatch' };
  }
  const contentNegated = NEGATION_RE.test(content);
  if (contentNegated) {
    if (kind !== 'inference' && NEGATION_AMBIGUOUS_RE.test(content)) return { ok: false, reason: 'negation_ambiguous' };
    if (verificationText === null) return { ok: false, reason: 'negation_unverifiable' };
    if (NEGATION_RE.test(verificationText) !== contentNegated) return { ok: false, reason: 'negation_mismatch' };
    if (kind !== 'inference' && NEGATION_AMBIGUOUS_RE.test(verificationText)) return { ok: false, reason: 'negation_ambiguous' };
  } else if (verificationText !== null && NEGATION_RE.test(verificationText)) {
    return { ok: false, reason: 'negation_mismatch' };
  }
  if (kind !== 'inference' && verificationText !== null && NON_ASSERTIVE_RE.test(verificationText)) return { ok: false, reason: 'claim_not_assertive' };
  if (kind !== 'inference' && (verificationText === null || !claimSupported(content, verificationText))) return { ok: false, reason: 'claim_unsupported' };
  if (kind !== 'inference' && !resolved.trustedStructured) return { ok: false, reason: 'free_text_unverified' };
  return resolved;
}

function storedContent(kind: AcpWritebackKind, content: string, owner: string, recipient: string, observedAt: string | null): string {
  if (kind === 'fact') return `[已验证事实] ${content}`;
  if (kind === 'inference') return `[推断] ${content}`;
  if (kind === 'commitment') return `[承诺] ${content}（责任人：${owner}；收件人：${recipient}）`;
  return `[状态] ${content}（观测时点：${observedAt ?? 'unknown'}）`;
}

function sourceTypeForKind(kind: AcpWritebackKind): 'verified_fact' | 'llm_inference' | 'external_tool' {
  if (kind === 'fact') return 'verified_fact';
  if (kind === 'inference') return 'llm_inference';
  return 'external_tool';
}

interface ExistingWritebackEvent {
  eventId: string;
  text: string;
  metadata: Record<string, unknown>;
}

function writebackEventId(hash: string): string {
  return `evt-${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

function findWritebackEvent(kernel: MemoryKernel, projectId: string, hash: string): ExistingWritebackEvent | undefined {
  try {
    const row = kernel.eventStore.getDatabase().query("SELECT event_id, payload_json FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND json_extract(payload_json, '$.metadata.writebackProposalHash') = ? ORDER BY global_seq LIMIT 1").get(projectId, hash) as { event_id?: string; payload_json?: string } | undefined;
    if (!row?.event_id) return undefined;
    const payload = JSON.parse(row.payload_json ?? '{}') as { text?: string; metadata?: Record<string, unknown> };
    return { eventId: row.event_id, text: String(payload.text ?? ''), metadata: payload.metadata ?? {} };
  } catch {
    return undefined;
  }
}

function eventCompiled(kernel: MemoryKernel, eventId: string): boolean {
  try {
    const db = kernel.factStore.getDatabase();
    if (db.query('SELECT 1 AS hit FROM facts WHERE neuron_id = ? LIMIT 1').get(eventId)) return true;
    return Boolean(db.query('SELECT 1 AS hit FROM compiled_events WHERE neuron_id = ? LIMIT 1').get(eventId));
  } catch {
    return false;
  }
}

function compileWritebackEvent(kernel: MemoryKernel, projectId: string, event: ExistingWritebackEvent): 'compiled' | 'compile_failed' {
  const kind = typeof event.metadata.writebackKind === 'string' && ACP_WRITEBACK_KINDS.includes(event.metadata.writebackKind as AcpWritebackKind) ? event.metadata.writebackKind as AcpWritebackKind : 'inference';
  const tags = Array.isArray(event.metadata.tags) ? event.metadata.tags.filter((tag): tag is string => typeof tag === 'string') : ['acp-writeback'];
  const provenance = event.metadata.writebackProvenance && typeof event.metadata.writebackProvenance === 'object' ? event.metadata.writebackProvenance as Record<string, unknown> : {};
  const sourceRef = typeof provenance.sourceRef === 'string' ? provenance.sourceRef : '';
  const sourceAt = typeof provenance.sourceAt === 'string' ? provenance.sourceAt : null;
  try {
    kernel.compileMemory({
      content: event.text,
      projectId,
      createdAt: typeof provenance.verifiedAt === 'number' ? provenance.verifiedAt : Date.now(),
      type: kind === 'state' ? 'agent_observation' : 'agent_finding',
      sourceType: sourceTypeForKind(kind),
      tags,
      sourceEventId: event.eventId,
      sourceRefs: [{ eventId: event.eventId, sourceType: 'acp_writeback', ...(sourceRef ? { sourcePath: sourceRef } : {}), ...(sourceAt ? { recordId: sourceAt } : {}) }],
      importanceLevel: 'normal',
    }, event.eventId);
    try { kernel.eventStore.setEventMetadata(event.eventId, { writebackCompileStatus: 'compiled' }); } catch {}
    return 'compiled';
  } catch {
    try { kernel.eventStore.setEventMetadata(event.eventId, { writebackCompileStatus: 'compile_failed' }); } catch {}
    return 'compile_failed';
  }
}

export function applyAcpWriteback(input: {
  kernel: MemoryKernel;
  projectId: string;
  agentId: string;
  taskId: string;
  agent: string;
  sessionId?: string;
  workspace: string;
  resultText: string;
  evidence: AcpWritebackEvidence;
  ledger: AcpWritebackLedger;
  now?: () => number;
}): AcpWritebackOutcome {
  const now = input.now ?? Date.now;
  const outcome: AcpWritebackOutcome = { accepted: 0, rejected: 0, duplicate: 0, uncompiled: 0, recovered: 0, lines: [] };
  const reject = (kind: string, reason: string): void => {
    outcome.rejected += 1;
    outcome.lines.push(`- ${kind} rejected reason=${reason}`);
  };
  const recoverExisting = (existing: ExistingWritebackEvent, proposal: NormalizedProposal): void => {
    const provenance = existing.metadata.writebackProvenance && typeof existing.metadata.writebackProvenance === 'object' ? existing.metadata.writebackProvenance as Record<string, unknown> : {};
    const kind = typeof existing.metadata.writebackKind === 'string' && ACP_WRITEBACK_KINDS.includes(existing.metadata.writebackKind as AcpWritebackKind) ? existing.metadata.writebackKind as AcpWritebackKind : proposal.kind;
    const sourceType = typeof provenance.sourceType === 'string' && SOURCE_TYPES.includes(provenance.sourceType as AcpWritebackSourceType) ? provenance.sourceType as AcpWritebackSourceType : proposal.source.type;
    const sourceRef = typeof provenance.sourceRef === 'string' ? provenance.sourceRef : cleanWritebackText(proposal.source.ref, 300);
    const verification = typeof provenance.verification === 'string' ? provenance.verification : kind === 'inference' ? 'agent_session_report' : 'recovered';
    let compileStatus: 'compiled' | 'compile_failed';
    if (existing.metadata.writebackCompileStatus === 'compiled' || eventCompiled(input.kernel, existing.eventId)) {
      compileStatus = 'compiled';
      try { input.kernel.eventStore.setEventMetadata(existing.eventId, { writebackCompileStatus: 'compiled' }); } catch {}
    } else {
      compileStatus = compileWritebackEvent(input.kernel, input.projectId, existing);
    }
    let ledgerSynced = true;
    try {
      input.ledger.append({
        proposalHash: proposal.hash,
        proposalId: proposal.proposalId,
        taskId: input.taskId,
        status: 'accepted',
        kind,
        eventId: existing.eventId,
        sourceType,
        sourceRef,
        verification,
        compileStatus,
        ...(compileStatus === 'compile_failed' ? { reason: 'compile_failed' } : {}),
      });
    } catch {
      ledgerSynced = false;
    }
    outcome.recovered += 1;
    if (compileStatus === 'compile_failed') outcome.uncompiled += 1;
    outcome.lines.push(`- ${kind} recovered event=${existing.eventId} source=${sourceType}:${sourceRef} verification=${verification} compile=${compileStatus}${ledgerSynced ? '' : ' ledger=unsynced'}`);
  };
  const blocks: string[] = [];
  for (const match of input.resultText.matchAll(BLOCK_RE)) blocks.push(match[1] ?? '');
  const fenceCount = (input.resultText.match(/```cog-writeback\b/gu) ?? []).length;
  if (blocks.length === 0 && fenceCount === 0) return outcome;
  if (fenceCount > blocks.length) reject('block', 'proposal_invalid_json');
  const parsed: unknown[] = [];
  for (const block of blocks) {
    try {
      const value: unknown = JSON.parse(block);
      if (!Array.isArray(value)) {
        reject('block', 'proposal_invalid_json');
        continue;
      }
      for (const item of value) parsed.push(item);
    } catch {
      reject('block', 'proposal_invalid_json');
    }
  }
  let processed = 0;
  for (const raw of parsed) {
    if (processed >= MAX_PROPOSALS) {
      reject('proposal', 'writeback_limit');
      continue;
    }
    processed += 1;
    const proposal = normalizeProposal(raw, input.kernel, input.projectId);
    if (!proposal.ok) {
      reject('proposal', proposal.reason);
      continue;
    }
    try {
      const existing = input.ledger.acceptedHash(proposal.hash);
      if (existing) {
        if (existing.compileStatus === 'compile_failed') {
          const failedEvent = findWritebackEvent(input.kernel, input.projectId, proposal.hash);
          if (failedEvent) {
            recoverExisting(failedEvent, proposal);
            continue;
          }
        }
        outcome.duplicate += 1;
        outcome.lines.push(`- ${proposal.kind} duplicate event=${existing.eventId ?? 'unknown'}`);
        try {
          input.ledger.append({ proposalHash: proposal.hash, proposalId: proposal.proposalId, taskId: input.taskId, status: 'duplicate', kind: proposal.kind, ...(existing.eventId ? { eventId: existing.eventId } : {}) });
        } catch {}
        continue;
      }
    } catch {
      reject(proposal.kind, 'writeback_ledger_error');
      continue;
    }
    const existingEvent = findWritebackEvent(input.kernel, input.projectId, proposal.hash);
    if (existingEvent) {
      recoverExisting(existingEvent, proposal);
      continue;
    }
    const at = now();
    const verified = verifyProposal({ proposal, workspace: input.workspace, evidence: input.evidence, nowMs: at });
    if ('ok' in verified) {
      reject(proposal.kind, verified.reason);
      continue;
    }
    const cleanContent = cleanWritebackText(proposal.content, 1000);
    const cleanSubject = cleanWritebackText(proposal.subject, 80);
    const cleanRecipient = cleanWritebackText(proposal.recipient, 80);
    const cleanOwner = cleanWritebackText(proposal.owner, 40);
    const cleanQuote = cleanWritebackText(verified.quote, 1000);
    const cleanRef = cleanWritebackText(verified.sourceRef, 300);
    const observedAt = proposal.observedAt;
    const stored = storedContent(proposal.kind, cleanContent, cleanOwner, cleanRecipient, observedAt);
    const hostReadAt = new Date(at).toISOString();
    const hostObservedAt = new Date(input.evidence.finishedAt ?? at).toISOString();
    const provenance = {
      sourceType: proposal.source.type,
      sourceRef: cleanRef,
      quote: cleanQuote,
      quotePresent: verified.quote !== '',
      sourceAt: verified.sourceAt,
      verification: verified.verification,
      verifiedAt: at,
      hostReadAt,
      ...(proposal.kind === 'state' ? { hostObservedAt } : {}),
      ...(verified.fileSha256 ? { fileSha256: verified.fileSha256 } : {}),
      ...(verified.evidenceText !== null ? { evidenceDigest: createHash('sha256').update(verified.evidenceText).digest('hex') } : {}),
      subject: cleanSubject,
      ...(cleanRecipient ? { recipient: cleanRecipient } : {}),
      ...(cleanOwner ? { owner: cleanOwner } : {}),
      ...(observedAt ? { observedAt } : {}),
      taskId: input.taskId,
      agent: input.agent,
      sessionId: input.sessionId ?? null,
    };
    const tags = [`agent:${input.agentId}`, 'acp-writeback', `writeback:${proposal.kind}`];
    const eventId = writebackEventId(proposal.hash);
    const metadata: Record<string, unknown> = {
      sourceAgent: input.agentId,
      tags,
      sourceType: sourceTypeForKind(proposal.kind),
      writebackKind: proposal.kind,
      writebackProposalHash: proposal.hash,
      ...(proposal.proposalId ? { writebackProposalId: proposal.proposalId } : {}),
      writebackTaskId: input.taskId,
      writebackAgent: input.agent,
      writebackSessionId: input.sessionId ?? null,
      writebackProvenance: provenance,
      writebackCompileStatus: 'pending',
    };
    try {
      input.kernel.recordRawEvent({
        eventId,
        projectId: input.projectId,
        workspaceId: input.projectId,
        threadId: `acp-writeback:${input.projectId}`,
        sessionId: input.sessionId ?? `acp:${input.agent}`,
        turnId: input.taskId,
        role: 'agent',
        rawEventType: 'memory_write',
        content: stored,
        occurredAt: observedAt ? Date.parse(observedAt) : at,
        sourceId: `${input.agentId}:acp-writeback`,
        metadata,
      });
    } catch {
      const raced = findWritebackEvent(input.kernel, input.projectId, proposal.hash);
      if (raced) {
        recoverExisting(raced, proposal);
        continue;
      }
      reject(proposal.kind, 'ledger_write_failed');
      continue;
    }
    const compileStatus = compileWritebackEvent(input.kernel, input.projectId, { eventId, text: stored, metadata });
    let ledgerSynced = true;
    try {
      input.ledger.append({
        proposalHash: proposal.hash,
        proposalId: proposal.proposalId,
        taskId: input.taskId,
        status: 'accepted',
        kind: proposal.kind,
        eventId,
        sourceType: proposal.source.type,
        sourceRef: cleanRef,
        verification: verified.verification,
        compileStatus,
        ...(compileStatus === 'compile_failed' ? { reason: 'compile_failed' } : {}),
      });
    } catch {
      ledgerSynced = false;
    }
    outcome.accepted += 1;
    if (compileStatus === 'compile_failed') outcome.uncompiled += 1;
    outcome.lines.push(`- ${proposal.kind} accepted event=${eventId} source=${proposal.source.type}:${cleanRef} verification=${verified.verification} compile=${compileStatus}${ledgerSynced ? '' : ' ledger=unsynced'}`);
  }
  return outcome;
}
