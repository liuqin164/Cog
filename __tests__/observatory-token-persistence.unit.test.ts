import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { WRITE_TOKEN_KEY, clearWriteToken, readWriteToken, rejectWriteToken, saveWriteToken } from '../src/observatory/web/token-store.js';

const root = join(import.meta.dir, '..');
const localDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const sessionDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');

function memoryStorage(entries: Record<string, string> = {}) {
  const data = new Map(Object.entries(entries));
  return {
    data,
    getItem(key: string) { return data.has(key) ? data.get(key)! : null; },
    setItem(key: string, value: string) { data.set(key, String(value)); },
    removeItem(key: string) { data.delete(key); },
  };
}

function installStorage(localEntries: Record<string, string> = {}, sessionEntries: Record<string, string> = {}) {
  const local = memoryStorage(localEntries);
  const session = memoryStorage(sessionEntries);
  Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true, writable: true });
  return { local, session };
}

afterEach(() => {
  if (localDescriptor) Object.defineProperty(globalThis, 'localStorage', localDescriptor);
  else Reflect.deleteProperty(globalThis, 'localStorage');
  if (sessionDescriptor) Object.defineProperty(globalThis, 'sessionStorage', sessionDescriptor);
  else Reflect.deleteProperty(globalThis, 'sessionStorage');
});

describe('observatory write token persistence', () => {
  test('a saved token survives into a fresh tab through localStorage', () => {
    expect(WRITE_TOKEN_KEY).toBe('observatory-write-token');
    const { local, session } = installStorage();
    saveWriteToken('persisted-token');
    expect(local.data.get('observatory-write-token')).toBe('persisted-token');
    expect(session.data.size).toBe(0);
    const freshSession = memoryStorage();
    Object.defineProperty(globalThis, 'sessionStorage', { value: freshSession, configurable: true, writable: true });
    expect(readWriteToken()).toBe('persisted-token');
  });

  test('a legacy sessionStorage token migrates into localStorage and is removed', () => {
    const { local, session } = installStorage({}, { 'observatory-write-token': 'legacy-token' });
    expect(readWriteToken()).toBe('legacy-token');
    expect(local.data.get('observatory-write-token')).toBe('legacy-token');
    expect(session.data.has('observatory-write-token')).toBe(false);
  });

  test('localStorage wins over a stale legacy sessionStorage copy', () => {
    const { local, session } = installStorage(
      { 'observatory-write-token': 'current-token' },
      { 'observatory-write-token': 'legacy-token' },
    );
    expect(readWriteToken()).toBe('current-token');
    expect(local.data.get('observatory-write-token')).toBe('current-token');
    expect(session.data.has('observatory-write-token')).toBe(false);
  });

  test('clearing removes the token from both storages', () => {
    const { local, session } = installStorage(
      { 'observatory-write-token': 'saved-token' },
      { 'observatory-write-token': 'legacy-token' },
    );
    clearWriteToken();
    expect(local.data.has('observatory-write-token')).toBe(false);
    expect(session.data.has('observatory-write-token')).toBe(false);
  });

  test('saving the token notifies same-document views', () => {
    installStorage();
    const events: Array<{ type: string; detail: string }> = [];
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', {
      value: { dispatchEvent(event: { type: string; detail: string }) { events.push({ type: event.type, detail: event.detail }); return true; } },
      configurable: true,
      writable: true,
    });
    try {
      saveWriteToken('paired-token');
      clearWriteToken();
    } finally {
      if (previous) Object.defineProperty(globalThis, 'document', previous);
      else Reflect.deleteProperty(globalThis, 'document');
    }
    expect(events).toEqual([
      { type: 'observatory-token', detail: 'paired-token' },
      { type: 'observatory-token', detail: '' },
    ]);
  });

  test('401 and 403 clear a rejected token while other statuses keep it', () => {
    for (const status of [401, 403]) {
      const { local, session } = installStorage(
        { 'observatory-write-token': 'stale-token' },
        { 'observatory-write-token': 'stale-token' },
      );
      expect(rejectWriteToken(new Response(null, { status }))).toBe(true);
      expect(local.data.has('observatory-write-token')).toBe(false);
      expect(session.data.has('observatory-write-token')).toBe(false);
    }
    for (const status of [200, 400, 404, 405, 500]) {
      const { local } = installStorage({ 'observatory-write-token': 'kept-token' });
      expect(rejectWriteToken(new Response(null, { status }))).toBe(false);
      expect(local.data.get('observatory-write-token')).toBe('kept-token');
    }
  });
});

describe('observatory web surfaces share the persistent token store', () => {
  const files = [
    'src/observatory/web/app.js',
    'src/observatory/web/channels.js',
    'src/observatory/web/profile.js',
    'shell/web-channel/app.js',
  ];
  for (const file of files) {
    test(`${file} reads, saves and clears through token-store and rejects 401/403`, () => {
      const source = readFileSync(join(root, file), 'utf8');
      expect(source).toContain('token-store.js');
      expect(source).toContain('readWriteToken()');
      expect(source).toContain('saveWriteToken(');
      expect(source).toContain('rejectWriteToken(response)');
      expect(source).not.toContain('sessionStorage.');
      expect(source).not.toContain("localStorage.getItem('observatory-write-token')");
      expect(source).not.toContain("localStorage.setItem('observatory-write-token'");
    });
  }

  test('channels and web chat return to their pairing entries after rejection', () => {
    const channels = readFileSync(join(root, 'src/observatory/web/channels.js'), 'utf8');
    expect(channels).toContain("token = '';\n      cards = [];");
    expect(channels).toContain('function tokenRow() {\n  if (token) return null;');
    const chat = readFileSync(join(root, 'shell/web-channel/app.js'), 'utf8');
    expect(chat).toContain("token = '';\n      pairing = true;\n      tokenInput.value = '';\n      syncTokenBar();");
    const profile = readFileSync(join(root, 'src/observatory/web/profile.js'), 'utf8');
    expect(profile).toContain("token = '';\n        tokenInput.value = '';");
  });

  test('the observatory page app clears its in-memory token on rejection', () => {
    const app = readFileSync(join(root, 'src/observatory/web/app.js'), 'utf8');
    expect(app).toContain('if (rejectWriteToken(response)) {\n    writeToken = null;');
  });
});
