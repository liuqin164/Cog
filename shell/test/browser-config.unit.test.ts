import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBrowserConfig, writeBrowserConfig } from '../src/plugins/browser.ts';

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
});
