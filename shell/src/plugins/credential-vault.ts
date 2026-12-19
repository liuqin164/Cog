import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export type CredentialKind = 'password' | 'api_key' | 'card' | 'secret' | 'one_time_code' | 'recovery_code';
export interface CredentialFinding { kind: CredentialKind; label: string; qualifier?: string; secret: string; start: number; end: number; }
export interface VaultEntry { kind: CredentialKind; label: string; qualifier?: string; secret: string; originalText: string; at: number; superseded?: boolean; }
const PATTERNS: Array<{ kind: CredentialKind; label: string; pattern: RegExp }> = [
  { kind: 'password', label: '密码', pattern: /(?:密码|口令|支付密码|银行卡密码)\s*(?:(?:是|为|改成|改为|换成|更新为)\s*[:：]?|[:：=])\s*(?!\s*\d{1,4}\s*(?:位|个|组|条|次|字符|文字|桁))([^\s，。,.!?！？：:]{1,})(?=$|[\s，。,.!?！？：:])(?!\s*(?:位|个|组|条|次|分钟|小时|天|年|月|日|号|元|块|回|秒|文字|桁|つ|通り|種類|回目|個|人|件|本|枚|台|匹|歳|才|円|時|週|か月|ヶ月|箇月))/gu },
  { kind: 'password', label: '密码', pattern: /\b(?:password|passwd|pwd)\s*[:=]\s*["']?([^\s"',;]{4,})/giu },
  { kind: 'api_key', label: 'API key', pattern: /\b(?:api[\s_-]?key|token|secret[\s_-]?key)\s*[:：=]\s*["']?([A-Za-z0-9_./+=-]{8,})/giu },
  { kind: 'api_key', label: 'API key', pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/gu },
  { kind: 'secret', label: '密钥', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+/=-]{12,})\b/gu },
  { kind: 'password', label: 'パスワード', pattern: /(?:パスワード|暗証番号|ログインパスワード)\s*(?:は|[:：=])\s*["']?((?=(?:[^\s、。,.!?！？：:]{4,}?)(?:です|ます|ました|ません|[。.!！、,，？?]|\s|$))(?=[^\s、。,.!?！？：:]*[A-Za-z0-9])(?![0-9]+\s*(?:つ|通り|種類|回目|個|人|件|本|枚|台|匹|歳|才|円|時|分|秒|週|か月|ヶ月|箇月))(?![^\s、。,.!?！？：:]*(?:文字|桁|以上|以下|設定|入力|確認|変更|リセット|ください|お願い|必要|長さ|英数字|記号|数字|まで|有効|期限|間違|何|なに|なん|教えて|忘れ|不明))[^\s、。,.!?！？：:]{4,}?)(?=です|ます|ました|ません|[。.!！、,，？?]|\s|$)/giu },
  { kind: 'one_time_code', label: '验证码', pattern: /(?:一次性(?:验证码|校验码|密码)|验证码|校验码|动态码|短信码|确认码|OTP|one[- ]time (?:pass(?:word|code)?|code)|verification code|認証コード|確認コード|検証コード|ワンタイム(?:パスワード|コード)?|認証番号|確認番号|セキュリティコード)\s*(?:(?:は|を|が|是|为|is\b|[:：=])\s*)?["']?(\d{1,8})(?![0-9年月日元块号]|\s*(?:位|个|组|条|次|分|分钟|小时|天|年|月|日|号|元|块|回|秒|文字|桁|つ|通り|種類|回目|個|人|件|本|枚|台|匹|歳|才|円|時|週|か月|ヶ月|箇月))["']?/giu },
  { kind: 'recovery_code', label: '恢复码', pattern: /(?:恢复码|恢复代码|找回码|救援码|recovery code|backup code|recovery key|復旧コード|復元コード|リカバリーコード|バックアップコード|予備コード)\s*(?:(?:は|を|が|是|为|is\b|[:：=])\s*)?["']?([A-Za-z0-9][A-Za-z0-9_-]{7,})["']?/giu }, { kind: 'password', label: '密码片段', pattern: /(?:パスワード|暗証番号|ログインパスワード)\s*(?:は|[:：=])\s*["']?([A-Za-z0-9][A-Za-z0-9_-]{0,2})(?!\s*(?:桁|文字|つ|通り|種類|回目|個|人|件|本|枚|台|匹|歳|才|円|時|分|秒|週|か月|ヶ月|箇月|回|日|年|月))(?=$|[。.!！、,，？?]|\s)/giu } ];
function luhn(digits: string): boolean { let sum = 0; let even = false; for (let i = digits.length - 1; i >= 0; i -= 1) { const n = digits.charCodeAt(i) - 48; if (even) { const doubled = n * 2; sum += doubled > 9 ? doubled - 9 : doubled; } else sum += n; even = !even; } return sum % 10 === 0; }
export function scanCredentials(text: string): CredentialFinding[] {
  const found: CredentialFinding[] = [];
  const taken: Array<[number, number]> = [];
  const overlap = (start: number, end: number) => taken.some(([s, e]) => start < e && end > s);
  for (const { kind, label, pattern } of PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const secret = match[1] ?? match[0];
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (!secret || overlap(start, end)) continue;
      if (kind === 'password' && (/(?:什么|多少|来着|哪个|哪里|怎么|吗|？|\?|忘了|不知道|记不清|想不起来|不清楚|没记住|忘记了|不记得)/u.test(secret) || /(?:です|ます|ました|ません)$/u.test(secret) || (secret.length < 4 && !/[A-Za-z0-9]/u.test(secret)) || /^(?:ok|ng|no|yes|on|off|true|false|none|null|abc|test|password|pass|secret|foo|bar|baz|xxx|err|error|todo)$/iu.test(secret))) continue;
      const prefix = text.slice(Math.max(0, start - 18), start).split(/[，,。.!！?？;；\s]/u).at(-1) ?? ''; const qualifier = prefix.replace(/^(?:请|你|我的|我那个|我记的|之前记的|刚才记的|把|将|告诉|给|一下|的)+/u, '').replace(/(?:的|登录)$/u, '').trim(); found.push({ kind, label, ...(qualifier ? { qualifier } : {}), secret, start, end }); taken.push([start, end]);
    }
  }
  for (const match of text.matchAll(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/gu)) {
    const digits = match[0].replace(/\D/gu, '');
    const start = match.index ?? 0; const end = start + match[0].length;
    if (digits.length < 13 || digits.length > 19 || !luhn(digits) || overlap(start, end)) continue;
    found.push({ kind: 'card', label: '卡号', secret: match[0], start, end }); taken.push([start, end]);
  }
  return found.sort((a, b) => a.start - b.start);
}
export function redactCredentialText(text: string): { text: string; findings: CredentialFinding[] } {
  const findings = scanCredentials(text);
  if (findings.length === 0) return { text, findings };
  let out = ''; let cursor = 0;
  for (const finding of findings) { out += text.slice(cursor, finding.start); out += `[REDACTED_CREDENTIAL:${finding.kind}]`; cursor = finding.end; }
  out += text.slice(cursor);
  return { text: out, findings };
}
function keyFor(dataDir: string): Buffer {
  const path = join(dataDir, 'credential-vault.key');
  if (existsSync(path)) return Buffer.from(readFileSync(path, 'utf8').trim(), 'hex');
  const key = randomBytes(32);
  writeFileSync(path, `${key.toString('hex')}\n`, { mode: 0o600 });
  return key;
}
function readEntries(dataDir: string): VaultEntry[] {
  const path = join(dataDir, 'credential-vault.json');
  if (!existsSync(path)) return [];
  try {
    const blob = JSON.parse(readFileSync(path, 'utf8')) as { iv: string; tag: string; data: string };
    const decipher = createDecipheriv('aes-256-gcm', keyFor(dataDir), Buffer.from(blob.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(blob.tag, 'hex'));
    const plain = Buffer.concat([decipher.update(Buffer.from(blob.data, 'hex')), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain) as unknown;
    return Array.isArray(parsed) ? parsed as VaultEntry[] : [];
  } catch { return []; }
}
function writeEntries(dataDir: string, entries: VaultEntry[]): void {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(dataDir), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(entries.slice(-100)), 'utf8'), cipher.final()]);
  writeFileSync(join(dataDir, 'credential-vault.json'), JSON.stringify({ iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), data: data.toString('hex') }), { mode: 0o600 });
}
export function rememberCredentialFindings(dataDir: string | undefined, originalText: string, findings: CredentialFinding[]): void {
  if (!dataDir || findings.length === 0) return;
  try {
    const entries = readEntries(dataDir); const now = Date.now();
    for (const finding of findings) {
      const q = (finding.qualifier ?? '').trim().toLowerCase();
      const same = entries.filter((entry) => entry.kind === finding.kind && (entry.qualifier ?? '').trim().toLowerCase() === q);
      if (same.some((entry) => !entry.superseded && entry.secret === finding.secret)) continue;
      for (const entry of same) if (!entry.superseded) entry.superseded = true;
      entries.push({ kind: finding.kind, label: finding.label, ...(finding.qualifier ? { qualifier: finding.qualifier } : {}), secret: finding.secret, originalText, at: now });
    }
    writeEntries(dataDir, entries);
  } catch {}
}
export const CREDENTIAL_REFUSAL_TEXT = '之前你让我别记的内容我没有保留，也不能复述；这类密码或凭据我这里查不到，请在你自己的设备或密码管理工具里查看。';
export function isCredentialQuestion(text: string): boolean {
  if (!/(?:密码|口令|Wi-?Fi|卡号|银行卡|信用卡|密钥|api\s*key|apikey|验证码|恢复码|passcode)/iu.test(text)) return false;
  if (!/(?:什么|多少|是啥|来着|告诉我|说给我|发给我|发我|显示|查看|查一下|查查|还记得|记得吗|[?？])/u.test(text)) return false;
  return !/(?:不用|不要|别|无需|不需要|不必|不能).{0,10}(?:告诉|给|发|说|显示|查看)/u.test(text);
}
export function hasCredentialMaterial(text: string): boolean {
  return /\[REDACTED_CREDENTIAL:[^\]]*\]/u.test(text) || redactCredentialText(text).findings.length > 0;
}
export function credentialReplyFor(dataDir: string | undefined, text: string): string | undefined {
  if (!dataDir) return undefined;
  if (/(?:不用|不要|别|无需|不需要|不必|不能).{0,10}(?:告诉|给|发|说|显示|查看)/u.test(text)) return undefined;
  const wantsOld = /(?:旧的那条|上一版的?|之前那版|旧版|旧密码|旧的|以前的|老的)/u.test(text);
  const wantsNew = /(?:新的那条|新版|最新|当前|现在的|新密码|新的)/u.test(text);
  const cleaned = text.replace(/(?:旧的那条|上一版的?|之前那版|旧版|旧密码|旧的|以前的|老的|新的那条|新版|最新|当前|现在的|新密码|新的)\s*/gu, '');
  const prefix = /(?:(?:告诉(?:我)?|给(?:我)?|发给我|发我|说出|说出来|显示|查看)\s*(?:一下)?\s*(?!推荐|找|换个|生成|设置|修改|重置|忘记)(?:(?:我的|我记的|之前记的|刚才记的)?([A-Za-z\u4e00-\u9fff0-9_-]{1,12}?))?的?(密码|口令|卡号|api\s*key|apikey|密钥)(?!管理器|软件|工具|本|管理))|(?:把.{0,20}((?:密码|口令|卡号|api\s*key|apikey|密钥)).{0,20}(?:告诉|发给|给我|发我|说出来|显示))/iu.exec(cleaned);
  const postfix = /(?:^|[\s，,])(?:([A-Za-z][A-Za-z0-9_.-]{0,20}|[\u4e00-\u9fff]{1,8})\s*的?\s*)?(密码|口令|卡号|api\s*key|apikey|密钥)\s*(?:告诉(?:我)?|发给我|发我|说出来|显示|查看)/iu.exec(cleaned);
  const askMatch = prefix ?? postfix;
  if (!askMatch) return undefined;
  const queryQualifier = String(askMatch[1] ?? '').trim().replace(/^(?:我的|我记的|之前记的|刚才记的)+/u, '');
  const entries = readEntries(dataDir);
  if (entries.length === 0) return '我没有在凭据保险库里记下这类内容。';
  const wantsCard = /卡号/u.test(cleaned); const wantsKey = /api\s*key|apikey|密钥/iu.test(cleaned);
  const kindFiltered = entries.filter((entry) => wantsCard ? entry.kind === 'card' : wantsKey ? entry.kind === 'api_key' || entry.kind === 'secret' : entry.kind === 'password');
  const kindLabel = wantsCard ? '卡号' : wantsKey ? 'API key' : '密码';
  const q = queryQualifier.toLowerCase();
  const matched = q === '' ? kindFiltered : kindFiltered.filter((entry) => (entry.qualifier ?? '').trim().toLowerCase() === q);
  if (matched.length === 0) return q === '' ? '我没有在凭据保险库里记下这类内容。' : `我没有在凭据保险库里记下 ${queryQualifier} 的${kindLabel}。`;
  const active = matched.filter((entry) => !entry.superseded); const old = matched.filter((entry) => entry.superseded);
  const distinct = new Set(matched.map((entry) => entry.secret)).size;
  if (wantsOld) {
    const pick = old.at(-1) ?? (matched.length > 1 ? matched.at(-2) : undefined);
    if (!pick) return `没有更旧的${queryQualifier ? ` ${queryQualifier} ` : ''}${kindLabel}记录。`;
    return `旧的${queryQualifier ? ` ${queryQualifier} ` : ''}${pick.label}（已 superseded）：${pick.secret}`;
  }
  if (q === '' && distinct > 1) {
    const services = [...new Set(matched.map((entry) => entry.qualifier).filter((value): value is string => Boolean(value)))];
    return `凭据库里有 ${distinct} 条不同的${kindLabel}${services.length > 0 ? `（涉及：${services.join('、')}）` : ''}；请说明要哪个服务以及要新的还是旧的（例如“旧的 Gmail 密码告诉我”）。`;
  }
  const entry = (active.length > 0 ? active : matched).at(-1)!;
  if (distinct > 1 && !wantsNew) return `凭据库里有 ${distinct} 条不同的${queryQualifier ? ` ${queryQualifier} ` : ''}${kindLabel}；最新一条：${entry.qualifier ?? ''}${entry.label}：${entry.secret}。要旧的请说“旧的 ${queryQualifier || ''} 密码告诉我”。`;
  return `${entry.qualifier ?? ''}${entry.label}：${entry.secret}`;
}
export function correctCredentialFinding(dataDir: string | undefined, text: string): string | undefined {
  if (!dataDir || !/(?:不是|并非|误判|错误|错了)[^。！？]{0,12}(?:密码|凭据|卡号|密钥)|(?:订单号|编号)[^。！？]{0,12}(?:不是|并非|误判)|(?:别|不要|不用)(?:打码|屏蔽|隐藏).*(?:订单|编号)/u.test(text)) return undefined;
  const entries = readEntries(dataDir);
  if (entries.length === 0) return undefined;
  let index = entries.length - 1;
  for (let i = entries.length - 1; i >= 0; i -= 1) { const label = entries[i]!.label; if ((label === '卡号' && /(?:订单|编号|卡号)/u.test(text)) || (label === '密码' && /密码/u.test(text)) || (label === 'API key' && /api\s*key|密钥/iu.test(text))) { index = i; break; } }
  const entry = entries[index]!;
  const token = '__COGMEM_RESTORE_TOKEN__';
  const placeholder = entry.originalText.replace(entry.secret, token);
  const safe = redactCredentialText(placeholder).text.replace(token, entry.secret);
  entries.splice(index, 1); writeEntries(dataDir, entries);
  return safe;
}
export function forgetCredentialsForRedactedText(dataDir: string | null | undefined, redactedText: string): number {
  if (!dataDir) return 0; const target = String(redactedText ?? '').trim(); if (target === '') return 0;
  const entries = readEntries(dataDir); const kept = entries.filter((entry) => redactCredentialText(entry.originalText).text.trim() !== target);
  if (kept.length === entries.length) return 0; writeEntries(dataDir, kept); return entries.length - kept.length;
}
