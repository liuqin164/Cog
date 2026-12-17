export interface SecretPattern {
  kind: string;
  pattern: RegExp;
  replacement: string;
  validate?: (match: string) => boolean;
}

function passesLuhn(value: string): boolean {
  const digits = value.replace(/\D/gu, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let even = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    const digit = digits.charCodeAt(index) - 48;
    if (even) {
      const doubled = digit * 2;
      sum += doubled > 9 ? doubled - 9 : doubled;
    } else {
      sum += digit;
    }
    even = !even;
  }
  return sum % 10 === 0;
}

const PLACEHOLDER = String.raw`(?!x{3,}|X{3,}|<[^>]*>|\$\{[^}]*\}|%[A-Z_]+%|\.\.\.|REDACTED|CHANGEME|change-me|your[-_]?key|placeholder|example|dummy|test)`;
const LITERAL = String.raw`["']?${PLACEHOLDER}(?![A-Za-z0-9_]*\(\))[A-Za-z0-9_./+=:@-]{12,}`;

export const SECRET_PATTERNS: SecretPattern[] = [
  { kind: 'bearer_token', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/g, replacement: 'Bearer [REDACTED]' },
  { kind: 'openai_key', pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: 'sk-[REDACTED]' },
  {
    kind: 'aws_access_key',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: 'AKIA[REDACTED]',
  },
  {
    kind: 'github_token',
    pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    replacement: 'ghp_[REDACTED]',
  },
  {
    kind: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  {
    kind: 'credential_url',
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|rediss):\/\/[^\s:@/]+:[^\s:@/]{6,}@[^\s/]+/gi,
    replacement: '[REDACTED_CREDENTIAL_URL]',
  },
  {
    kind: 'assigned_api_key',
    pattern: new RegExp(String.raw`\b[A-Za-z0-9_]*API[_-]?KEY[A-Za-z0-9_]*\s*[:=]\s*${LITERAL}`, 'gi'),
    replacement: 'API_KEY=[REDACTED]',
  },
  {
    kind: 'assigned_password',
    pattern: new RegExp(String.raw`\b(password|passwd|pwd)\s*[:=]\s*${LITERAL}`, 'gi'),
    replacement: '$1=[REDACTED]',
  },
  {
    kind: 'assigned_secret',
    pattern: new RegExp(String.raw`\b[A-Za-z0-9_]*(?:_SECRET|_TOKEN|_PASSWORD|_KEY)\s*[:=]\s*${LITERAL}`, 'gi'),
    replacement: '[REDACTED]',
  },
  {
    kind: 'private_key_block',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  {
    kind: 'payment_card',
    pattern: /\b\d{4}(?:[ -]\d{4}){3}\b/g,
    replacement: '[REDACTED_CARD]',
    validate: passesLuhn,
  },
  {
    kind: 'assigned_password_ja',
    pattern: /(?:パスワード|暗証番号|ログインパスワード)\s*(?:は|[:：=])\s*["']?((?=(?:[^\s、。,.!?！？：:]{4,}?)(?:です|ます|ました|ません|[。.!！、,，？?]|\s|$))(?=[^\s、。,.!?！？：:]*[A-Za-z0-9])(?![0-9]+\s*(?:つ|通り|種類|回目|個|人|件|本|枚|台|匹|歳|才|円|時|分|秒|週|か月|ヶ月|箇月))(?![^\s、。,.!?！？：:]*(?:文字|桁|以上|以下|設定|入力|確認|変更|リセット|ください|お願い|必要|長さ|英数字|記号|数字|まで|有効|期限|間違|何|なに|なん|教えて|忘れ|不明))[^\s、。,.!?！？：:]{4,}?)(?=です|ます|ました|ません|[。.!！、,，？?]|\s|$)/giu,
    replacement: '[REDACTED_PASSWORD]',
    validate: (match) => !/(?:です|ます|ました|ません)$/u.test(match),
  },
  {
    kind: 'one_time_code',
    pattern: /(?:一次性(?:验证码|校验码|密码)|验证码|校验码|动态码|短信码|确认码|OTP|one[- ]time (?:pass(?:word|code)?|code)|verification code|認証コード|確認コード|検証コード|ワンタイム(?:パスワード|コード)?|認証番号|確認番号|セキュリティコード)\s*(?:(?:は|を|が|是|为|is\b|[:：=])\s*)?["']?(\d{3,8})(?![0-9年月日元块号])["']?/giu,
    replacement: '[REDACTED_OTP]',
  },
  {
    kind: 'recovery_code',
    pattern: /(?:恢复码|恢复代码|找回码|救援码|recovery code|backup code|recovery key|復旧コード|復元コード|リカバリーコード|バックアップコード|予備コード)\s*(?:(?:は|を|が|是|为|is\b|[:：=])\s*)?["']?([A-Za-z0-9][A-Za-z0-9_-]{7,})["']?/giu,
    replacement: '[REDACTED_RECOVERY_CODE]',
  },
];

export function countSecretFindings(text: string): { total: number; byKind: Record<string, number> } {
  const byKind: Record<string, number> = {};
  let total = 0;
  if (!text) return { total, byKind };
  for (const { kind, pattern, validate } of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    const matches = Array.from(text.matchAll(pattern), (match) => match[0]).filter((value) => !validate || validate(value));
    if (matches.length > 0) {
      byKind[kind] = (byKind[kind] ?? 0) + matches.length;
      total += matches.length;
    }
  }
  return { total, byKind };
}

export function redactSecretText(text: string): { text: string; count: number; chars: number } {
  let value = text;
  let count = 0;
  let chars = 0;
  for (const { pattern, replacement, validate } of SECRET_PATTERNS) {
    value = value.replace(pattern, (match) => {
      if (validate && !validate(match)) return match;
      count += 1;
      chars += match.length;
      return replacement.includes('$1') ? match.replace(pattern, replacement) : replacement;
    });
  }
  return { text: value, count, chars };
}

export function secretFindingsMetadata(
  text: string | undefined,
  key: 'secretFindings' | 'secretFindingsAssistant' = 'secretFindings',
): Record<string, unknown> {
  const found = countSecretFindings(String(text ?? ''));
  return found.total > 0 ? { [key]: { total: found.total, byKind: found.byKind } } : {};
}
