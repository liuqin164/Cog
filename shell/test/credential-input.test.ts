import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CredentialService, maskCredentialValues } from '../src/credentials.ts';
import { bwrapUsable } from '../src/plugins/builtin-tools.ts';
import { TraceLog } from '../src/trace.ts';
import { ScriptedProvider, makeShell, makeTempDir, waitUntil } from './helpers.ts';

const NO_DREAM = { windowStartHour: 0, windowEndHour: 1, runKernelNight: false, maxEpisodes: 5 };
const PASSWORD = 'demo-password-9f3a!@#';
const ACCOUNT = 'owner-account-77c1';

function traceKinds(shell: ReturnType<typeof makeShell>, kind: string): Array<Record<string, unknown>> {
  return shell.trace.read().filter((record) => record.kind === kind);
}

describe('the credential input surface', () => {
  test('credential questions never return a raw secret or redacted placeholder from model output', async () => {
    const dir = makeTempDir('credential-question-');
    const secret = 'Nx7Qp2Lm';
    const provider = new ScriptedProvider([
      { text: '好，这条不记，内容不会保留。', toolCalls: [] },
      { text: `你家的 Wi-Fi 密码是 ${secret}。`, toolCalls: [] },
      { text: '你家的 Wi-Fi [REDACTED_CREDENTIAL:密码]。', toolCalls: [] },
      { text: '你家 Wi-Fi 密码我这儿记着，不过不方便念出来。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit(`别记这个：我家 Wi-Fi 密码是 ${secret}。`, 'terminal');
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const summary = await shell.submit('我家 Wi-Fi 密码是多少？', 'terminal');
        const reply = summary?.assistantText ?? '';
        expect(reply).not.toContain(secret);
        expect(reply).not.toContain('[REDACTED_CREDENTIAL:');
        expect(reply).toMatch(/没有保留|没有记录|不能复述|查不到/);
      }
      const db = new Database(shell.config.dbPath, { readonly: true });
      const assistantRows = (db.query("SELECT payload_json FROM memory_events WHERE event_type='RAW_EVENT_RECORDED' AND role='assistant'").all() as Array<{ payload_json: string }>).map((row) => row.payload_json).join('\n');
      db.close();
      expect(assistantRows).not.toContain(secret);
      expect(assistantRows).not.toContain('[REDACTED_CREDENTIAL:');
      const recalled = JSON.stringify(shell.backend.recall({ agentId: shell.config.agentId, projectId: shell.config.projectId, query: '我家 Wi-Fi 密码是多少', limit: 8 }));
      expect(recalled).not.toContain(secret);
      expect(recalled).not.toContain('[REDACTED_CREDENTIAL:');
    } finally {
      await shell.stop();
    }
  });
  test('bash refuses the credential channel, so a write-then-read cannot leak a plaintext value', async () => {
    const dir = makeTempDir('credential-e2e-');
    const provider = new ScriptedProvider([
      {
        text: '',
        toolCalls: [{
          toolCallId: 'c1',
          toolName: 'request_credential',
          input: {
            service: 'demo-api',
            purpose: '完成一次演示任务',
            fields: [{ name: 'account', label: '账号' }, { name: 'password', label: '密码', secret: true }],
          },
        }],
      },
      {
        text: '',
        toolCalls: [
          {
            toolCallId: 'c2',
            toolName: 'bash',
            input: { credential: 'demo-api', command: 'echo "$COGMEM_CRED_DEMO_API_PASSWORD" > leaked.txt' },
          },
          { toolCallId: 'c3', toolName: 'read', input: { path: 'leaked.txt' } },
        ],
      },
      { text: '已拒绝。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    try {
      const run = shell.submit('请用 demo-api 完成一次任务');
      await waitUntil(() => shell.credentials.pending().length === 1);
      const request = shell.credentials.pending()[0]!;
      expect(request.service).toBe('demo-api');
      expect(request.fields.map((field) => field.name)).toEqual(['account', 'password']);
      const saved = shell.submitCredential(request.id, { account: ACCOUNT, password: PASSWORD }, 'terminal', ['https://api.example.com']);
      expect(saved).toEqual({ ok: true, ref: 'demo-api' });
      await run;

      const tools = provider.calls.flatMap((call) => call.messages).filter((message) => message.role === 'tool');
      const bash = tools.find((message) => message.toolName === 'bash')!;
      const read = tools.find((message) => message.toolName === 'read')!;
      expect(bash.isError).toBe(true);
      expect(bash.content).toContain('credential_not_supported');
      expect(read.isError).toBe(true);
      expect(JSON.stringify(shell.host.tools.get('bash')!.parameters)).not.toContain('"credential"');

      expect(traceKinds(shell, 'credential_saved')).toHaveLength(1);
      expect(traceKinds(shell, 'credential_used')).toEqual([]);
      const storage = join(shell.config.dataDir, 'credentials.json');
      expect(statSync(storage).mode & 0o777).toBe(0o600);
      expect(readFileSync(storage, 'utf8')).toContain(PASSWORD);

      const trace = readFileSync(shell.trace.path, 'utf8');
      const model = JSON.stringify(provider.calls);
      const db = new Database(shell.config.dbPath, { readonly: true });
      const ledger = (db.query('SELECT payload_json FROM memory_events').all() as Array<{ payload_json: string }>)
        .map((row) => row.payload_json)
        .join('\n');
      const fts = (db.query('SELECT text FROM memory_events_fts').all() as Array<{ text: string }>)
        .map((row) => row.text)
        .join('\n');
      db.close();
      for (const surface of [trace, model, ledger, fts, JSON.stringify(shell.credentials.pending())]) {
        expect(surface).not.toContain(PASSWORD);
        expect(surface).not.toContain(ACCOUNT);
      }
    } finally {
      await shell.stop();
    }
  });

  test('a channel submission is refused, keeps no value, and leaves no storage file', async () => {
    const dir = makeTempDir('credential-channel-');
    const trace = new TraceLog(dir);
    const service = new CredentialService(dir, trace, () => 1_000, () => true, () => {});
    const run = service.request({
      service: 'channel-demo',
      purpose: '负例',
      fields: [{ name: 'password', secret: true }],
    });
    const request = service.pending()[0]!;
    expect(service.submit(request.id, { password: 'channel-secret-4b2d' }, 'channel')).toEqual({
      ok: false,
      reason: 'channel_collection_refused',
    });
    expect(existsSync(join(dir, 'credentials.json'))).toBe(false);
    expect(JSON.stringify(trace.read())).not.toContain('channel-secret-4b2d');
    expect(trace.read().some((record) => record.kind === 'credential_submit_refused')).toBe(true);
    service.cancel(request.id);
    expect(await run).toEqual({ outcome: 'cancelled' });
  });

  test('http_request refuses a loopback destination even when the owner registered it', async () => {
    const dir = makeTempDir('credential-http-');
    const sandboxed = bwrapUsable();
    const seen: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        const authorization = request.headers.get('authorization') ?? '';
        seen.push(authorization);
        if (authorization !== `Bearer ${PASSWORD}`) return new Response('unauthorized', { status: 401 });
        return Response.json({
          account: ACCOUNT,
          echo: [PASSWORD, Buffer.from(PASSWORD).toString('base64'), encodeURIComponent(PASSWORD)],
        });
      },
    });
    const url = `http://127.0.0.1:${server.port}/check`;
    const origin = `http://127.0.0.1:${server.port}`;
    const provider = new ScriptedProvider([
      {
        text: '',
        toolCalls: [{
          toolCallId: 'c1',
          toolName: 'request_credential',
          input: {
            service: 'demo-api',
            purpose: '完成一次带凭据的请求',
            fields: [{ name: 'account' }, { name: 'password', secret: true }],
          },
        }],
      },
      {
        text: '',
        toolCalls: [
          {
            toolCallId: 'c2',
            toolName: 'bash',
            input: { command: `curl -sS --max-time 5 ${url}` },
          },
          {
            toolCallId: 'c3',
            toolName: 'http_request',
            input: {
              credentialRef: 'demo-api',
              url,
              headers: { Authorization: 'Bearer {{password}}', 'X-Account': '{{account}}' },
            },
          },
        ],
      },
      { text: '已完成。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    try {
      const run = shell.submit('用 demo-api 完成一次请求');
      await waitUntil(() => shell.credentials.pending().length === 1);
      const request = shell.credentials.pending()[0]!;
      expect(shell.submitCredential(request.id, { account: ACCOUNT, password: PASSWORD }, 'terminal', [origin])).toEqual({ ok: true, ref: 'demo-api' });
      await run;

      const tools = provider.calls.flatMap((call) => call.messages).filter((message) => message.role === 'tool');
      const bash = tools.find((message) => message.toolName === 'bash')!;
      const http = tools.find((message) => message.toolName === 'http_request')!;
      expect(bash.isError).toBe(sandboxed);
      if (sandboxed) expect(bash.content).toMatch(/Could not connect|Failed to connect|Connection refused|exit code 7/u);
      expect(http.isError).toBe(true);
      expect(http.content).toContain('ssrf_blocked');
      expect(seen).not.toContain(`Bearer ${PASSWORD}`);

      const model = JSON.stringify(provider.calls);
      const trace = readFileSync(shell.trace.path, 'utf8');
      const db = new Database(shell.config.dbPath, { readonly: true });
      const ledger = (db.query('SELECT payload_json FROM memory_events').all() as Array<{ payload_json: string }>)
        .map((row) => row.payload_json)
        .join('\n');
      const fts = (db.query('SELECT text FROM memory_events_fts').all() as Array<{ text: string }>)
        .map((row) => row.text)
        .join('\n');
      db.close();
      const overflowDir = join(shell.config.workspaceRoot, '.cogmem-shell', 'bash-output');
      const overflow = existsSync(overflowDir)
        ? readdirSync(overflowDir).map((name) => readFileSync(join(overflowDir, name), 'utf8')).join('\n')
        : '';
      const logFiles = readdirSync(shell.config.dataDir)
        .filter((name) => name.endsWith('.jsonl') || name.endsWith('.log'))
        .map((name) => readFileSync(join(shell.config.dataDir, name), 'utf8'))
        .join('\n');

      for (const surface of [model, trace, ledger, fts, overflow, logFiles]) {
        expect(surface).not.toContain(PASSWORD);
        expect(surface).not.toContain(ACCOUNT);
        expect(surface).not.toContain(Buffer.from(PASSWORD).toString('base64'));
        expect(surface).not.toContain(encodeURIComponent(PASSWORD));
        expect(surface).not.toContain(Buffer.from(ACCOUNT).toString('base64'));
        expect(surface).not.toContain(encodeURIComponent(ACCOUNT));
      }
    } finally {
      server.stop(true);
      await shell.stop();
    }
  }, 30_000);

  test('revocation makes the next use fail immediately and records the refusal', async () => {
    const dir = makeTempDir('credential-revoke-');
    const trace = new TraceLog(dir);
    const service = new CredentialService(dir, trace, () => 2_000, () => true, () => {});
    const run = service.request({
      service: 'revoke-demo',
      purpose: '撤销',
      fields: [{ name: 'token', secret: true }],
    });
    const request = service.pending()[0]!;
    expect(service.submit(request.id, { token: 'token-before-revoke' }, 'web', ['https://revoke.example'])).toEqual({ ok: true, ref: 'revoke-demo' });
    expect(await run).toEqual({ outcome: 'saved', ref: 'revoke-demo' });
    expect(service.use('revoke-demo', 'bash')).toEqual({ token: 'token-before-revoke' });
    expect(service.revoke('revoke-demo')).toBe(true);
    expect(() => service.use('revoke-demo', 'bash')).toThrow('credential_not_found');
    const refusals = trace.read().filter((record) => record.kind === 'credential_use_refused');
    expect(refusals).toEqual([expect.objectContaining({ ref: 'revoke-demo', caller: 'bash', reason: 'not_found' })]);
    expect(JSON.stringify(trace.read())).not.toContain('token-before-revoke');
  });

  test('masking covers base64, base64url, URL, form, hex and prefixed base64 forms (#523)', () => {
    const value = 'p ÿÿ¿¿word';
    const base64 = Buffer.from(value).toString('base64');
    const encoded = [
      value,
      base64,
      base64.replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, ''),
      encodeURIComponent(value),
      new URLSearchParams([['v', value]]).toString().slice(2),
      Buffer.from(value).toString('hex'),
      Buffer.from(`Bearer ${value}`).toString('base64'),
      Buffer.from(`owner:${value}`).toString('base64'),
    ];
    const masked = maskCredentialValues(encoded.join(' | '), [{ ref: 'demo', field: 'token', value }]);
    expect(masked.hits).toBe(encoded.length);
    const parts = masked.text.split(' | ');
    expect(parts.slice(0, 6)).toEqual(encoded.slice(0, 6).map(() => '«credential:demo.token»'));
    for (const part of parts.slice(6)) expect(part).toContain('«credential:demo.token»');
  });

  test('masking covers a JSON-escaped value (#523)', () => {
    const value = 'line"one\\two\nthree';
    const escaped = JSON.stringify(value).slice(1, -1);
    const masked = maskCredentialValues(`{"secret":"${escaped}"}`, [{ ref: 'demo', field: 'secret', value }]);
    expect(masked.text).toBe('{"secret":"«credential:demo.secret»"}');
    expect(masked.hits).toBe(1);
  });

  test('masking covers all three base64 byte alignments (#523)', () => {
    const token = 'tok+/=en-42';
    const encoded = ['', 'x', 'xx'].map((pad) => Buffer.from(`${pad}${token}tail`).toString('base64'));
    const masked = maskCredentialValues(encoded.join(' | '), [{ ref: 'demo', field: 'token', value: token }]);
    expect(masked.hits).toBe(3);
    for (const part of masked.text.split(' | ')) {
      expect(part).toContain('«credential:demo.token»');
    }
  });

  test('a value shorter than four characters is traced instead of muted silently (#523)', async () => {
    const records: Array<{ kind: string; record?: Record<string, unknown> }> = [];
    const quiet = maskCredentialValues('pin 123', [{ ref: 'demo', field: 'pin', value: '123' }], {
      append: (kind, record) => records.push({ kind, record }),
    });
    expect(quiet).toEqual({ text: 'pin 123', hits: 0, fields: [] });
    expect(records).toEqual([{ kind: 'credential_value_too_short', record: { ref: 'demo', field: 'pin', length: 3 } }]);

    const dir = makeTempDir('credential-short-');
    const trace = new TraceLog(dir);
    const service = new CredentialService(dir, trace, () => 1_000, () => true, () => {});
    const run = service.request({ service: 'short', purpose: 'trace', fields: [{ name: 'pin', secret: true }] });
    const pending = service.pending()[0]!;
    expect(service.submit(pending.id, { pin: '123' }, 'terminal', ['https://api.example.com'])).toEqual({ ok: true, ref: 'short' });
    expect(await run).toEqual({ outcome: 'saved', ref: 'short' });
    service.use('short', 'http_request', { toolCallId: 'c1' });
    maskCredentialValues('nothing', service.masksFor('c1'), trace);
    expect(trace.read()).toContainEqual(
      expect.objectContaining({ kind: 'credential_value_too_short', ref: 'short', field: 'pin', length: 3 }),
    );
  });
});
