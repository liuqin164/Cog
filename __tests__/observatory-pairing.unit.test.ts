import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { createObservatoryRoutes } from '../src/observatory/routes.js';
import { ensureObservatoryPairingCode, ensureObservatoryToken, mintObservatoryPairingCode, observatoryTokenPath } from '../src/observatory/token.js';
import { makeTempDir } from './helpers/tmp.js';

const scratch = makeTempDir('cogmem-observatory-pairing-');
const token = ensureObservatoryToken(scratch);
const handle = createObservatoryRoutes({} as never, {} as never, undefined, { token, dataDir: scratch });

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

async function pair(code: string, host = '127.0.0.1:7338'): Promise<Response> {
  const response = await handle(new Request(`http://${host}/observatory/pair`, {
    method: 'POST',
    headers: { host, 'content-type': 'application/json', origin: 'http://127.0.0.1:7338' },
    body: JSON.stringify({ code }),
  }), '127.0.0.1');
  if (!response) throw new Error('pair route did not answer');
  return response;
}

describe('observatory pairing (#543)', () => {
  test('minting a code leaves a write token behind', () => {
    const dir = makeTempDir('cogmem-observatory-mint-');
    try {
      mintObservatoryPairingCode(dir);
      const path = observatoryTokenPath(dir);
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path, 'utf8').trim().length).toBe(64);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an existing pairing code repairs a missing write token', () => {
    const dir = makeTempDir('cogmem-observatory-repair-');
    try {
      mintObservatoryPairingCode(dir);
      unlinkSync(observatoryTokenPath(dir));
      expect(ensureObservatoryPairingCode(dir)).toBeUndefined();
      expect(existsSync(observatoryTokenPath(dir))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a minted code exchanges once for the write token', async () => {
    const code = mintObservatoryPairingCode(scratch);
    const first = await pair(code);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ token });

    const second = await pair(code);
    expect(second.status).toBe(403);
    expect(await second.json()).toEqual({ error: 'pairing_refused', message: 'pairing code refused' });
  });

  test('the pairing file is owner-only and records its expiry and failures', () => {
    const code = mintObservatoryPairingCode(scratch);
    const path = join(scratch, 'pairing-code');
    const record = JSON.parse(readFileSync(path, 'utf8')) as { code: string; expiresAt: number; failedAttempts: number };
    expect(record.code).toBe(code);
    expect(record.expiresAt).toBeGreaterThan(Date.now());
    expect(record.failedAttempts).toBe(0);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test('startup mints only when there is no valid code', () => {
    rmSync(join(scratch, 'pairing-code'), { force: true });
    const first = ensureObservatoryPairingCode(scratch);
    expect(first).toMatch(/^[0-9a-f]{8}$/u);
    expect(ensureObservatoryPairingCode(scratch)).toBeUndefined();
    expect(mintObservatoryPairingCode(scratch)).not.toBe(first);
  });

  test('an expired code is refused without revealing which check failed', async () => {
    const code = mintObservatoryPairingCode(scratch, Date.now() - 11 * 60_000);
    const response = await pair(code);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'pairing_refused', message: 'pairing code refused' });
  });

  test('five wrong attempts burn the code, and each attempt increments the counter', async () => {
    const code = mintObservatoryPairingCode(scratch);
    const wrong = code === '00000000' ? '11111111' : '00000000';
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect((await pair(wrong)).status).toBe(403);
      const record = JSON.parse(readFileSync(join(scratch, 'pairing-code'), 'utf8')) as { failedAttempts: number };
      expect(record.failedAttempts).toBe(attempt);
    }
    expect((await pair(wrong)).status).toBe(403);
    expect((await pair(code)).status).toBe(403);
  });

  test('the endpoint refuses a non-loopback Host like every other observatory route', async () => {
    const code = mintObservatoryPairingCode(scratch);
    const response = await pair(code, 'rebind.evil.example:7338');
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(text).not.toContain(code);
    expect(text).not.toContain(token);
  });

  test('the endpoint is POST-only and requires a JSON content type', async () => {
    const code = mintObservatoryPairingCode(scratch);
    const get = await handle(new Request('http://127.0.0.1:7338/observatory/pair'), '127.0.0.1');
    expect(get.status).toBe(405);
    const text = await handle(new Request('http://127.0.0.1:7338/observatory/pair', {
      method: 'POST',
      headers: { host: '127.0.0.1:7338', 'content-type': 'text/plain' },
      body: JSON.stringify({ code }),
    }), '127.0.0.1');
    expect(text.status).toBe(415);
    expect((await pair(code)).status).toBe(200);
  });

  test('the page carries the token path and both prompts exchange through the pairing endpoint', async () => {
    const page = await (await handle(new Request('http://127.0.0.1:7338/observatory/'), '127.0.0.1'))!.text();
    expect(page).toContain(observatoryTokenPath(scratch));
    const channels = await (await handle(new Request('http://127.0.0.1:7338/observatory/channels.js'), '127.0.0.1'))!.text();
    expect(channels).toContain('/observatory/pair');
    expect(channels).toContain("from './token-store.js'");
    expect(channels).toContain('readWriteToken()');
  });

  test('the web chat prompt stores a successful pairing under the paste key', () => {
    const chat = readFileSync(new URL('../shell/web-channel/app.js', import.meta.url), 'utf8');
    expect(chat).toContain("fetch('/observatory/pair'");
    expect(chat).toContain("from '/observatory/token-store.js'");
    expect(chat).toContain('readWriteToken()');
    expect(chat).toContain('companion.tokenPath');
  });

  test('the browser token store is served beside the page scripts', async () => {
    const response = await handle(new Request('http://127.0.0.1:7338/observatory/token-store.js'), '127.0.0.1');
    expect(response?.status).toBe(200);
    expect(await response!.text()).toContain('export function readWriteToken()');
  });
});
