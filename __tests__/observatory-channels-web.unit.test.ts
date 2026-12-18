import { afterEach, describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';

import { saveWriteToken } from '../src/observatory/web/token-store.js';

const globals = ['document', 'window', 'localStorage', 'sessionStorage', 'fetch', 'setInterval', 'Event', 'CustomEvent'] as const;
const descriptors = new Map<string, PropertyDescriptor | undefined>();

function memoryStorage(entries: Record<string, string> = {}) {
  const data = new Map(Object.entries(entries));
  return {
    data,
    getItem(key: string) { return data.has(key) ? data.get(key)! : null; },
    setItem(key: string, value: string) { data.set(key, String(value)); },
    removeItem(key: string) { data.delete(key); },
  };
}

function keepGlobal(name: string): void {
  if (!descriptors.has(name)) descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
}

function setGlobal(name: string, value: unknown): void {
  keepGlobal(name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

afterEach(() => {
  for (const [name, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  descriptors.clear();
});

async function flush(): Promise<void> {
  for (let index = 0; index < 40; index += 1) await Promise.resolve();
}

describe('observatory web channel page', () => {
  test('main-page pairing lets channels open without a second pairing and preset origins flow through submit', async () => {
    const { document, window } = parseHTML('<!doctype html><html><body><section id="view-channels"></section></body></html>');
    const slot = document.getElementById('view-channels')!;
    const local = memoryStorage();
    const session = memoryStorage();
    const requests: Array<{ path: string; body: unknown; token: string }> = [];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    let intervalCallback: (() => void) | null = null;

    setGlobal('document', document);
    setGlobal('window', window);
    setGlobal('Event', window.Event);
    setGlobal('CustomEvent', window.CustomEvent);
    setGlobal('localStorage', local);
    setGlobal('sessionStorage', session);
    setGlobal('setInterval', ((callback: () => void) => { intervalCallback = callback; return 1; }) as typeof setInterval);
    setGlobal('fetch', (async (input: unknown, init?: RequestInit) => {
      const path = String(input);
      const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
      const headers = init?.headers as Record<string, string> | undefined;
      requests.push({ path, body, token: headers?.['x-observatory-token'] ?? '' });
      if (path.endsWith('/observatory/channels')) {
        return json({
          channels: [{
            id: 'telegram',
            name: 'Telegram',
            state: 'disconnected',
            detail: 'test',
            config: [{ name: 'token', label: 'Bot Token', secret: true }],
            allowedOrigins: ['https://api.telegram.org'],
            connectable: true,
          }],
        });
      }
      if (path.endsWith('/observatory/channels/telegram/begin')) return json({ ok: true, requestId: 'credential-1' });
      if (path.endsWith('/observatory/credentials/submit')) return json({ ok: true, ref: 'credential-ref-1' });
      if (path.endsWith('/observatory/channels/telegram/start')) return json({ ok: true });
      throw new Error(`unexpected fetch ${path}`);
    }) as typeof fetch);

    await import(`../src/observatory/web/channels.js?case=${Date.now()}`);

    expect(requests).toHaveLength(0);
    expect(slot.querySelector('.channel-token')).not.toBeNull();

    saveWriteToken('paired-token');
    expect(requests).toHaveLength(0);

    slot.classList.add('on');
    document.dispatchEvent(new CustomEvent('observatory-view', { detail: 'channels' }));
    await flush();

    expect(requests[0]).toMatchObject({ path: '/observatory/channels', token: 'paired-token' });
    expect(slot.querySelector('.channel-token')).toBeNull();
    const connect = slot.querySelector('.channel-card .channel-actions .primary');
    expect(connect).not.toBeNull();
    connect?.dispatchEvent(new Event('click'));
    await flush();

    expect(slot.querySelector('.channel-form .channel-detail')?.textContent).toContain('https://api.telegram.org');
    const input = slot.querySelector('.channel-form input');
    expect(input).not.toBeNull();
    if (input) {
      const field = input as unknown as HTMLInputElement;
      field.value = 'synthetic-bot-token';
      field.dispatchEvent(new Event('input'));
    }
    const save = slot.querySelector('.channel-form .channel-actions .primary');
    expect(save).not.toBeNull();
    save?.dispatchEvent(new Event('click'));
    await flush();

    expect(requests.find((request) => request.path === '/observatory/credentials/submit')).toMatchObject({
      token: 'paired-token',
      body: { id: 'credential-1', values: { token: 'synthetic-bot-token' }, allowedOrigins: ['https://api.telegram.org'] },
    });
    expect(requests.find((request) => request.path === '/observatory/channels/telegram/start')).toMatchObject({
      token: 'paired-token',
      body: { ref: 'credential-ref-1' },
    });
    expect(intervalCallback).not.toBeNull();
  });
});
