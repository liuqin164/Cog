import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginHost } from '../src/plugins/host.ts';
import { browserPlugin, readBrowserConfig, writeBrowserConfig } from '../src/plugins/browser.ts';

describe('browser backend config', () => {
  test('missing config defaults to none and stealth off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'browser-config-'));
    expect(readBrowserConfig(dir)).toEqual({ backend: 'none', stealth: false });
  });

  test('writing a backend persists and round-trips', () => {
    const dir = mkdtempSync(join(tmpdir(), 'browser-config-'));
    expect(writeBrowserConfig(dir, 'system')).toEqual({ backend: 'system', stealth: false });
    expect(readBrowserConfig(dir)).toEqual({ backend: 'system', stealth: false });
    expect(JSON.parse(readFileSync(join(dir, 'browser.json'), 'utf8')).stealth).toBe(false);
  });

  test('all four backends round-trip and obscura reports unavailable honestly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'browser-config-all-'));
    for (const backend of ['none', 'obscura', 'chromium', 'system'] as const) {
      expect(writeBrowserConfig(dir, backend)).toEqual({ backend, stealth: false });
      expect(readBrowserConfig(dir)).toEqual({ backend, stealth: false });
    }
    writeBrowserConfig(dir, 'obscura');
    const host = new PluginHost();
    host.register(browserPlugin({ dataDir: dir }));
    await host.start();
    try {
      const result = await host.tools.invoke('browser_fetch', { toolCallId: 'obs', input: { url: 'https://example.com' } }, { runId: 'r' });
      expect(result.isError).toBe(true);
      expect(result.output).toContain('browser_backend_unavailable');
      expect(result.output).toMatch(/Obscura|obscura/);
    } finally {
      await host.stop();
    }
  });

  test('malformed or unknown browser.json fails with the config path and valid choices', () => {
    const dir = mkdtempSync(join(tmpdir(), 'browser-config-bad-'));
    writeFileSync(join(dir, 'browser.json'), '{bad', 'utf8');
    expect(() => readBrowserConfig(dir)).toThrow(`browser_config_invalid: ${join(dir, 'browser.json')}`);
    writeFileSync(join(dir, 'browser.json'), JSON.stringify({ backend: 'netscape' }), 'utf8');
    expect(() => readBrowserConfig(dir)).toThrow('backend must be one of none|obscura|chromium|system');
  });

  test('tools report missing backends and malformed config consistently', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'browser-config-tool-'));
    const host = new PluginHost();
    host.register(browserPlugin({ dataDir: dir }));
    await host.start();
    try {
      const fetchNone = await host.tools.invoke('browser_fetch', { toolCallId: 'b1', input: { url: 'https://example.com' } }, { runId: 'r' });
      expect(fetchNone.isError).toBe(true);
      expect(fetchNone.output).toContain('no browser backend is configured');
      const shotNone = await host.tools.invoke('browser_screenshot', { toolCallId: 'b2', input: { url: 'https://example.com' } }, { runId: 'r' });
      expect(shotNone.isError).toBe(true);
      expect(shotNone.output).toContain('no browser backend is configured');
      writeFileSync(join(dir, 'browser.json'), '{bad', 'utf8');
      const broken = await host.tools.invoke('browser_fetch', { toolCallId: 'b3', input: { url: 'https://example.com' } }, { runId: 'r' });
      expect(broken.isError).toBe(true);
      expect(broken.output).toContain(`browser_config_invalid: ${join(dir, 'browser.json')}`);
      writeBrowserConfig(dir, 'chromium');
      const oldPath = process.env.PATH;
      process.env.PATH = '';
      try {
        const missing = await host.tools.invoke('browser_fetch', { toolCallId: 'b4', input: { url: 'https://example.com' } }, { runId: 'r' });
        expect(missing.isError).toBe(true);
        expect(missing.output).toContain('browser_backend_unavailable: chromium binary not found');
      } finally {
        process.env.PATH = oldPath;
      }
    } finally {
      await host.stop();
    }
  });
});
