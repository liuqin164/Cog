import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from './helpers/tmp.js';

const CLI = join(import.meta.dir, '..', 'src', 'bin', 'cogmem.ts');

function run(args: string[], home: string): { code: number; out: string; err: string } {
  const result = spawnSync('bun', [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, COGMEM_UPDATE_CHECK: '0' },
    timeout: 20_000,
  });
  return { code: result.status ?? -1, out: result.stdout ?? '', err: result.stderr ?? '' };
}

test('malformed TOML reports a readable code and sentence without parser internals', () => {
  const dir = makeTempDir('cli-bad-toml-');
  const configDir = join(dir, '.cogmem');
  mkdirSync(configDir, { recursive: true });
  const config = join(configDir, 'config.toml');
  writeFileSync(config, 'core = [', 'utf8');
  const result = run(['memory', 'list', '--limit', '1'], dir);
  expect(result.code).toBe(1);
  expect(result.err.split('\n')[0]).toBe(`invalid_toml: Cannot parse TOML config at ${config}: Unexpected end of file.`);
  expect(result.err).not.toContain('BuildMessage');
});

test('observatory port failures name the option and its range', () => {
  const dir = makeTempDir('cli-bad-port-');
  const invalid = run(['observatory', '--port', 'abc'], dir);
  expect(invalid.code).toBe(1);
  expect(invalid.err.split('\n')[0]).toBe('invalid_port: --port must be an integer 1-65535.');
  const missing = run(['observatory', '--port'], dir);
  expect(missing.code).toBe(1);
  expect(missing.err.split('\n')[0]).toBe('missing_option_value: --port requires a value.');
});

test('missing bundle and snapshot files report their own codes', () => {
  const dir = makeTempDir('cli-missing-files-');
  const bundle = join(dir, 'missing.bundle');
  const restored = run(['backup', 'restore', '--bundle', bundle, '--db', join(dir, 'restore.db')], dir);
  expect(restored.code).toBe(1);
  expect(restored.err.split('\n')[0]).toBe(`bundle_not_found: ${bundle} does not exist.`);
  const snapshot = join(dir, 'missing.snap');
  const imported = run(['snapshot', 'import', '--snap', snapshot, '--db', join(dir, 'import.db')], dir);
  expect(imported.code).toBe(1);
  expect(imported.err.split('\n')[0]).toBe(`snapshot_not_found: ${snapshot} does not exist.`);
});

test('an unwritable --out destination fails with a code and sentence, not a temp path', () => {
  const dir = makeTempDir('cli-bad-out-');
  const target = join(dir, 'missing-dir', 'report.json');
  const result = run(['doctor', '--json', '--out', target], dir);
  expect(result.code).toBe(1);
  expect(result.err.split('\n')[0]).toBe(`output_write_failed: cannot write ${target}: parent directory does not exist.`);
  expect(result.err).not.toContain('.tmp');
});
