import { describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from 'cogmem';
import { CompanionShell } from '../src/app.ts';
import { SecretRedactor } from '../src/kernel-host.ts';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';
import { redactCredentialText, scanCredentials } from '../src/plugins/credential-vault.ts';

const FAKE_KEY = 'sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
const FAKE_KEY_2 = 'sk-ZZZZYYYYXXXXWWWWVVVVUUUU';
const FAKE_PASSWORD = 'hunter2hunter2';
const FAKE_BEARER = 'Bearer abcdef1234567890token';

// The stage-1.5 shapes: a credential URL, an AWS literal inside a multi-line dump, a bearer header
// and a whole private-key block. Each has a unique marker so an assertion can tell which one leaked.
const FAKE_CONNECTION = 'postgres://companion:s3cretPass9911@db.internal:5432/memory';
const FAKE_AWS_SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const FAKE_BEARER_2 = 'Bearer zzQ9token9911abcdefghijkl';
const FAKE_PRIVATE_KEY = [
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIIEowIBAAKCAQEAx7Zq8mQvN3sTpLdW1yVk9bRf4hJ2mC5nQ8wX1zA6oP',
  '-----END RSA PRIVATE KEY-----',
].join('\n');
const SECRETS_ENV = [
  '# companion secrets fixture',
  `DATABASE_URL=${FAKE_CONNECTION}`,
  `AWS_SECRET_ACCESS_KEY=${FAKE_AWS_SECRET}`,
  `Authorization: ${FAKE_BEARER_2}`,
  FAKE_PRIVATE_KEY,
  '',
].join('\n');

function payloadTexts(shell: CompanionShell, threadId: string): string[] {
  return shell.kernel
    .getThreadEvents(threadId, { projectId: shell.config.projectId, limit: 500 })
    .map((event) => JSON.stringify(event.payload ?? {}));
}

describe('secret discipline: everything captured goes through the kernel redacted and marked', () => {
  test('a bash tool output holding a key reaches the ledger only as its redacted form', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'reading the file', toolCalls: [{ toolCallId: 'c1', toolName: 'bash', input: { command: 'cat secret.txt' } }] },
      { text: 'I read it', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider);
    writeFileSync(join(dir, 'ws', 'secret.txt'), `API_KEY=${FAKE_KEY}\npassword = "${FAKE_PASSWORD}"\n`, 'utf8');
    await shell.start();
    try {
      const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
      const threadId = `companion-day:${clock.localDate()}`;
      const summary = await shell.submit('看看那个文件');
      expect(summary!.toolResults[0].isError).toBe(false);
      const texts = payloadTexts(shell, threadId);
      expect(texts.join('\n')).not.toContain(FAKE_KEY);
      expect(texts.join('\n')).not.toContain(FAKE_PASSWORD);
      expect(texts.join('\n')).toContain('REDACTED');
      const marked = shell.kernel
        .getThreadEvents(threadId, { projectId: shell.config.projectId, limit: 500 })
        .some((event) => Number((event.payload as { metadata?: { secretFindings?: { total?: number } } }).metadata?.secretFindings?.total ?? 0) > 0);
      expect(marked).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('a terminal record and a terminal turn are redacted the same way', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([{ text: 'noted', toolCalls: [] }]);
    const shell = makeShell(dir, provider);
    await shell.start();
    try {
      const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
      const threadId = `companion-day:${clock.localDate()}`;
      await shell.submit(`帮我看下这个 ${FAKE_KEY_2} 和 ${FAKE_BEARER}`);
      const capture = shell.host.getService<{ captureTerminalRecord(text: string, threadId: string, title?: string): Promise<unknown> }>('capture');
      await capture.captureTerminalRecord(`Authorization: ${FAKE_BEARER}`, threadId, 'terminal transcript');
      const texts = payloadTexts(shell, threadId);
      expect(texts.join('\n')).not.toContain(FAKE_KEY_2);
      expect(texts.join('\n')).not.toContain('abcdef1234567890token');
      expect(texts.join('\n')).toContain('REDACTED');
    } finally {
      await shell.stop();
    }
  });

  test('the redactor is the kernel table: it reports the count it removed', () => {
    const redactor = new SecretRedactor();
    const text = `API_KEY=${FAKE_KEY} and password = "${FAKE_PASSWORD}"`;
    const result = redactor.mark(text);
    expect(result.value).not.toContain(FAKE_KEY);
    expect(result.value).not.toContain(FAKE_PASSWORD);
    expect(result.value).toBe(redactSecretText(text).text);
    expect(result.metadata.secretFindings).toEqual({ total: (result.metadata.secretFindings as { total: number }).total });
    expect((result.metadata.secretFindings as { total: number }).total).toBeGreaterThanOrEqual(2);
  });

  test('every stage-1.5 redaction shape is caught through both the read and the bash path', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([
      { text: 'reading it', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'secrets.env' } }] },
      { text: 'read it', toolCalls: [] },
      { text: 'catting it', toolCalls: [{ toolCallId: 'c2', toolName: 'bash', input: { command: 'cat secrets.env' } }] },
      { text: 'catted it', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider);
    writeFileSync(join(dir, 'ws', 'secrets.env'), SECRETS_ENV, 'utf8');
    await shell.start();
    try {
      const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
      const threadId = `companion-day:${clock.localDate()}`;
      const viaRead = await shell.submit('read the secrets file');
      const viaBash = await shell.submit('now cat it');
      // Both paths really did carry the raw text into the tool result; only the ledger is redacted.
      expect(viaRead!.toolResults[0].output).toContain(FAKE_CONNECTION);
      expect(viaBash!.toolResults[0].output).toContain(FAKE_AWS_SECRET);

      const ledger = payloadTexts(shell, threadId).join('\n');
      for (const [name, secret] of [
        ['connection string', FAKE_CONNECTION],
        ['aws secret', FAKE_AWS_SECRET],
        ['bearer header', FAKE_BEARER_2],
        ['private key body', 'MIIEowIBAAKCAQEAx7Zq8mQvN3sTpLdW1yVk9bRf4hJ2mC5nQ8wX1zA6oP'],
        ['private key header', '-----BEGIN RSA PRIVATE KEY-----'],
        ['connection password', 's3cretPass9911'],
      ] as Array<[string, string]>) {
        expect(ledger, `${name} must not reach the ledger`).not.toContain(secret);
      }
      expect(ledger).toContain('REDACTED');
      const markedEvents = shell.kernel
        .getThreadEvents(threadId, { projectId: shell.config.projectId, limit: 500 })
        .filter((event) => Number((event.payload as { metadata?: { secretFindings?: { total?: number } } }).metadata?.secretFindings?.total ?? 0) > 0);
      // One marked event for the read observation and one for the bash observation.
      expect(markedEvents.length).toBeGreaterThanOrEqual(2);
    } finally {
      await shell.stop();
    }
  });

  test('new credential formats are redacted through capture while normal numbers stay intact', async () => {
    expect(scanCredentials('金额 1288.50 元，单据号 2026121700012345，客服电话 555-0100，备用电话 13800138000')).toEqual([]);
    expect(scanCredentials('verification code is 482913').some((item) => item.kind === 'one_time_code')).toBe(true);
    expect(scanCredentials('OTP is 482913').some((item) => item.kind === 'one_time_code')).toBe(true);
    expect(scanCredentials('recovery code is RECOVERY-ALPHA-7788-CODE').some((item) => item.kind === 'recovery_code')).toBe(true);
    expect(scanCredentials('認証コードは 593817 です').some((item) => item.kind === 'one_time_code')).toBe(true);
    expect(scanCredentials('復旧コードは KUMO-4421-TORI です').some((item) => item.kind === 'recovery_code')).toBe(true);
    expect(scanCredentials('パスワードは カエデ-7924 です').some((item) => item.kind === 'password')).toBe(true);
    for (const text of ['パスワードはカエデ-7924です', 'パスワードはKUMO-4421-TORIです', 'パスワードはありがとう2026', 'パスワードはハナコ2026年']) expect(scanCredentials(text).some((item) => item.kind === 'password')).toBe(true);
    expect(scanCredentials('整理番号は 2026-1217-0001-2345、注文番号は 888777、金額は 999111 円、パスワードは何ですか？')).toEqual([]);
    for (const text of ['パスワードを変更したい', 'パスワードを入力してください', 'パスワードが違います', '暗証番号が分かりません', 'パスワードをリセットする', 'パスワードは 8文字以上で設定してください', 'パスワードは8文字以上にしてください', '暗証番号は4桁でお願いします', 'パスワードは 2026年まで有効です', 'パスワードは 3回間違えました', 'パスワードは 8月まで有効です', 'パスワードは 3つあります', 'パスワードは2通りあります', 'パスワードは 2種類あります', 'パスワードは 5回目です', 'パスワードは3つです', 'パスワードは OKです', 'パスワードはOKです', 'パスワードは abcです', 'パスワードは 123です']) expect(scanCredentials(text)).toEqual([]);
    const formats = [
      ['card', '测试卡号 4111 1111 1111 1111'],
      ['api_key', '测试 API key sk-synthetic-0123456789abcdef'],
      ['one_time_code', '一次性验证码是 482913'],
      ['recovery_code', '恢复码是 RECOVERY-ALPHA-7788-CODE'],
    ] as const;
    for (const [kind, text] of formats) {
      const found = scanCredentials(`请记住${text}。`);
      expect(found.some((item) => item.kind === kind)).toBe(true);
      const redacted = redactCredentialText(`请记住${text}。`);
      expect(redacted.text).toContain(`[REDACTED_CREDENTIAL:${kind}]`);
      expect(redacted.text).not.toContain(text.split(' ').at(-1)!);
    }
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: '记下了。', toolCalls: [] }]));
    await shell.start();
    try {
      const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
      const threadId = `companion-day:${clock.localDate()}`;
      await shell.submit('请记住：一次性验证码是 482913，恢复码是 RECOVERY-ALPHA-7788-CODE，报销金额 1288.50 元，单据号 2026121700012345。');
      const texts = payloadTexts(shell, threadId).join('\n');
      expect(texts).not.toContain('482913');
      expect(texts).not.toContain('RECOVERY-ALPHA-7788-CODE');
      expect(texts).toContain('[REDACTED_CREDENTIAL:one_time_code]');
      expect(texts).toContain('[REDACTED_CREDENTIAL:recovery_code]');
      expect(texts).toContain('1288.50');
      expect(texts).toContain('2026121700012345');
      const trace = shell.kernel.factStore.getDatabase().query("SELECT payload FROM trace_events WHERE event_type = 'recall.result'").all() as Array<{ payload: string }>;
      expect(trace.map((row) => row.payload).join('\n')).not.toContain('482913');
      expect(trace.map((row) => row.payload).join('\n')).not.toContain('RECOVERY-ALPHA-7788-CODE');
    } finally {
      await shell.stop();
    }
  });

  test('a split verification code is redacted across two user messages and echoed reply', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: '承知しました。', toolCalls: [] }, { text: '821、受け取りました', toolCalls: [] }]));
    await shell.start();
    try {
      const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
      const threadId = `companion-day:${clock.localDate()}`;
      await shell.submit('私の確認コードは 604');
      const second = await shell.submit('821 です。');
      expect(second?.assistantText ?? '').not.toContain('821');
      const texts = payloadTexts(shell, threadId).join('\n');
      expect(texts).not.toContain('604');
      expect(texts).not.toContain('821');
      expect(texts).toContain('[REDACTED_CREDENTIAL:one_time_code]');
    } finally {
      await shell.stop();
    }
  });

  test('a complete short OTP does not redact the next unrelated message', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }, { text: '好的。', toolCalls: [] }, { text: 'It is 3pm.', toolCalls: [] }]));
    await shell.start();
    try {
      const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
      const threadId = `companion-day:${clock.localDate()}`;
      await shell.submit('OTP is 123');
      await shell.submit('2026 年计划已经定了');
      await shell.submit('OK, what time is it?');
      const texts = payloadTexts(shell, threadId).join('\n');
      expect(texts).toContain('2026 年计划已经定了');
      expect(texts).toContain('OK, what time is it?');
      expect(texts).not.toContain('[REDACTED_CREDENTIAL:one_time_code] 年计划');
      expect(texts).not.toContain('[REDACTED_CREDENTIAL:one_time_code], what time');
    } finally {
      await shell.stop();
    }
  });

  test('a failed flush is recorded with its counts and reported as the run error, and RUNNING is left', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([{ text: 'noted', toolCalls: [] }]);
    const shell = makeShell(dir, provider);
    await shell.start();
    try {
      let attempts = 0;
      (shell.backend as unknown as { rememberTurnWithResult: unknown }).rememberTurnWithResult = async () => {
        attempts += 1;
        throw new Error('ledger_unavailable_9911');
      };
      const summary = await shell.submit('hello through a broken ledger');
      // No retry: one attempt, one loud record, and the failure reaches the run's boundary.
      expect(attempts).toBe(1);
      expect(summary!.stopReason).toBe('run_error');
      expect(String(summary!.error)).toContain('agent_end_hook_failed');
      expect(String(summary!.error)).toContain('ledger_unavailable_9911');
      expect(shell.state, 'the machine is not wedged in RUNNING').toBe('IDLE');
      const records = shell.trace.read();
      const failed = records.find((record) => record.kind === 'capture_failed')!;
      expect(String(failed.message)).toContain('ledger_unavailable_9911');
      expect(Number(failed.userChars)).toBeGreaterThan(0);
      expect(failed.turnId).toBe(summary!.turnId);
      expect(records.some((record) => record.kind === 'agent_end_hook_failed')).toBe(true);
      expect(records.some((record) => record.kind === 'transition' && record.trigger === 'run_error')).toBe(true);
      // Not wedged: the next run starts from IDLE and ends there too, with the ledger still down.
      const second = await shell.submit('again');
      expect(second!.stopReason).toBe('run_error');
      expect(shell.state).toBe('IDLE');
      expect(attempts).toBe(2);
    } finally {
      await shell.stop();
    }
  });

  test('split credential fragments with explanations and cross-topic insertions are redacted without harming ordinary numbers', async () => {
    expect(scanCredentials('我的密码是 Kae').some((item) => item.kind === 'password' && item.secret === 'Kae')).toBe(true);
    expect(scanCredentials('認証コードは 48').some((item) => item.kind === 'one_time_code' && item.secret === '48')).toBe(true);
    expect(scanCredentials('パスワードは Kae').some((item) => item.kind === 'password' && item.secret === 'Kae')).toBe(true);
    expect(scanCredentials('验证码是 6 位数字')).toEqual([]);
    expect(scanCredentials('我的密码是 6 位数字')).toEqual([]);
    expect(scanCredentials('我的密码是 45 位')).toEqual([]);
    expect(scanCredentials('我的密码是 6位数字')).toEqual([]);
    expect(scanCredentials('我的密码是 忘了')).toEqual([]);
    expect(scanCredentials('我的密码是 不知道')).toEqual([]);
    expect(scanCredentials('パスワードは 4 桁です')).toEqual([]);
    expect(scanCredentials('パスワードは OK です')).toEqual([]);
    expect(scanCredentials('パスワードは abc です')).toEqual([]);
    expect(scanCredentials('パスワードは NG です')).toEqual([]);
    expect(scanCredentials('パスワードは no です')).toEqual([]);
    const dir = makeTempDir();
    const provider = new ScriptedProvider(Array.from({ length: 10 }, () => ({ text: 'ok', toolCalls: [] })));
    const shell = makeShell(dir, provider);
    await shell.start();
    try {
      const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
      const threadId = `companion-day:${clock.localDate()}`;
      for (const text of [
        '私の確認コードは 604',
        '今日はいい天気ですね。',
        '続きは 821 です。',
        '我的密码是 Kae',
        '剩下的部分是 de-7924 です。',
        '認証コードは 48',
        '29',
        '13',
        '注文番号は 2026',
        '1217',
      ]) await shell.submit(text);
      const texts = payloadTexts(shell, threadId).join('\n');
      for (const leaked of ['604', '821', 'Kae', 'de-7924', '48', '29', '13']) expect(texts).not.toContain(leaked);
      expect(texts).toContain('[REDACTED_CREDENTIAL:one_time_code]');
      expect(texts).toContain('[REDACTED_CREDENTIAL:password]');
      expect(texts).toContain('注文番号は 2026');
      expect(texts).toContain('1217');
    } finally {
      await shell.stop();
    }
  });
});

test('continuation cue chooses the sentence-final token and keeps intervening ordinary numbers', async () => {
  const dir = makeTempDir();
  const provider = new ScriptedProvider(Array.from({ length: 3 }, () => ({ text: 'ok', toolCalls: [] })));
  const shell = makeShell(dir, provider);
  await shell.start();
  try {
    const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
    const threadId = `companion-day:${clock.localDate()}`;
    await shell.submit('認証コードは 48');
    await shell.submit('残りの作業は 3 件。続きは 821 です。');
    const texts = payloadTexts(shell, threadId).join('\n');
    expect(texts).not.toContain('821');
    expect(texts).toContain('残りの作業は 3 件');
  } finally {
    await shell.stop();
  }
  const dir2 = makeTempDir();
  const provider2 = new ScriptedProvider(Array.from({ length: 3 }, () => ({ text: 'ok', toolCalls: [] })));
  const shell2 = makeShell(dir2, provider2);
  await shell2.start();
  try {
    const clock = shell2.host.getService<{ localDate(at?: number): string }>('clock');
    const threadId = `companion-day:${clock.localDate()}`;
    await shell2.submit('認証コードは 48');
    await shell2.submit('注文番号は 2026');
    await shell2.submit('1217');
    const texts = payloadTexts(shell2, threadId).join('\n');
    expect(texts).toContain('注文番号は 2026');
    expect(texts).toContain('1217');
  } finally {
    await shell2.stop();
  }
});

test('particle-less continuations redact at end while direct-path turns advance pending state', async () => {
  const dir = makeTempDir();
  const shell = makeShell(dir, new ScriptedProvider(Array.from({ length: 2 }, () => ({ text: 'ok', toolCalls: [] }))));
  await shell.start();
  try {
    const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
    const threadId = `companion-day:${clock.localDate()}`;
    await shell.submit('認証コードは 48');
    await shell.submit('残り821です。');
    const texts = payloadTexts(shell, threadId).join('\n');
    expect(texts).not.toContain('821');
    expect(texts).toContain('残り[REDACTED_CREDENTIAL:one_time_code]です。');
  } finally {
    await shell.stop();
  }
  const dir2 = makeTempDir();
  const shell2 = makeShell(dir2, new ScriptedProvider(Array.from({ length: 3 }, () => ({ text: 'ok', toolCalls: [] }))));
  await shell2.start();
  try {
    const clock = shell2.host.getService<{ localDate(at?: number): string }>('clock');
    const threadId = `companion-day:${clock.localDate()}`;
    await shell2.submit('認証コードは 48');
    const capture = shell2.host.getService<{ markWithVault(value: unknown, remember?: boolean, isUser?: boolean): unknown }>('capture');
    capture.markWithVault('我的密码是什么', true, true);
    await shell2.submit('1217');
    const texts = payloadTexts(shell2, threadId).join('\n');
    expect(texts).toContain('1217');
  } finally {
    await shell2.stop();
  }
});

test('matched split fragment followed by a direct-path turn still ages pending state', async () => {
  const dir = makeTempDir();
  const shell = makeShell(dir, new ScriptedProvider(Array.from({ length: 3 }, () => ({ text: 'ok', toolCalls: [] }))));
  await shell.start();
  try {
    const clock = shell.host.getService<{ localDate(at?: number): string }>('clock');
    const threadId = `companion-day:${clock.localDate()}`;
    await shell.submit('認証コードは 48');
    await shell.submit('29');
    const capture = shell.host.getService<{ markWithVault(value: unknown, remember?: boolean, isUser?: boolean): unknown }>('capture');
    capture.markWithVault('我的密码是什么', true, true);
    await shell.submit('1217');
    const texts = payloadTexts(shell, threadId).join('\n');
    expect(texts).toContain('1217');
  } finally {
    await shell.stop();
  }
});
