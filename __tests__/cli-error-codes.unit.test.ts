import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from './helpers/tmp.js';

const CLI = join(import.meta.dir, '..', 'src', 'bin', 'cogmem.ts');

function run(args: string[], cwd: string): { code: number; out: string; err: string } {
  const result = spawnSync('bun', [CLI, ...args], {
    encoding: 'utf8',
    cwd,
    env: { ...process.env, HOME: cwd, COGMEM_UPDATE_CHECK: '0' },
    timeout: 20_000,
  });
  return { code: result.status ?? -1, out: result.stdout ?? '', err: result.stderr ?? '' };
}

function firstLine(err: string): string {
  return err.split('\n')[0] ?? '';
}

test('unknown flags and commands carry a readable code prefix', () => {
  const dir = makeTempDir('cli-code-flag-');
  const flag = run(['memory', 'list', '--typo'], dir);
  expect(flag.code).toBe(1);
  expect(firstLine(flag.err)).toMatch(/^unknown_flag: unknown flag --typo; available: /);
  const memory = run(['memory', 'bogus'], dir);
  expect(memory.code).toBe(1);
  expect(firstLine(memory.err)).toBe('unknown_command: Unknown memory subcommand: bogus');
  const cogmem = run(['bogus'], dir);
  expect(cogmem.code).toBe(1);
  expect(firstLine(cogmem.err)).toBe('unknown_command: Unknown cogmem command: bogus');
});

test('missing required options report a code and a sentence', () => {
  const dir = makeTempDir('cli-code-missing-');
  const snapshot = run(['snapshot', 'import'], dir);
  expect(snapshot.code).toBe(1);
  expect(firstLine(snapshot.err)).toBe('missing_option: --snap is required.');
  const backup = run(['backup', 'restore', '--bundle', join(dir, 'bundle.snap')], dir);
  expect(backup.code).toBe(1);
  expect(firstLine(backup.err)).toBe('missing_option: --db is required.');
  const transcript = run(['normalize-transcript', '--json'], dir);
  expect(transcript.code).toBe(1);
  expect(firstLine(transcript.err)).toMatch(/^missing_option: --input is required\. Usage: /);
});

test('invalid option values report a code and a sentence', () => {
  const dir = makeTempDir('cli-code-choice-');
  const status = run(['memory', 'list', '--status', 'bogus'], dir);
  expect(status.code).toBe(1);
  expect(firstLine(status.err)).toBe('invalid_status: --status must be one of shadow, candidate, promoted, rejected, needs_confirmation, superseded.');
  const dream = run(['dream', 'tick', '--promote'], dir);
  expect(dream.code).toBe(1);
  expect(firstLine(dream.err)).toBe('invalid_option: dream tick does not promote; run `cogmem memory govern --project <id>` after the tick.');
  const action = run(['memory', 'list', '--action', 'bogus'], dir);
  expect(action.code).toBe(1);
  expect(firstLine(action.err)).toBe('invalid_action: --action must be one of approve, reject, defer, supersede, relink.');
});

test('usage-only entrypoints report a readable code and sentence', () => {
  const dir = makeTempDir('cli-code-usage-');
  const snapshotMissing = run(['snapshot'], dir);
  expect(snapshotMissing.code).toBe(1);
  expect(firstLine(snapshotMissing.err)).toBe('missing_subcommand: cogmem snapshot needs a subcommand.');
  const snapshotUnknown = run(['snapshot', 'bogus'], dir);
  expect(snapshotUnknown.code).toBe(1);
  expect(firstLine(snapshotUnknown.err)).toBe('unknown_command: Unknown snapshot command: bogus.');
  const db = join(dir, 'memory.db');
  const backupUnknown = run(['backup', 'bogus', '--db', db], dir);
  expect(backupUnknown.code).toBe(1);
  expect(firstLine(backupUnknown.err)).toBe('unknown_command: Unknown backup command: bogus.');
  mkdirSync(join(dir, '.cogmem'), { recursive: true });
  writeFileSync(join(dir, '.cogmem', 'config.toml'), '[core]\ndb_path = "memory.db"\n', 'utf8');
  const backupMissing = run(['backup'], dir);
  expect(backupMissing.code).toBe(1);
  expect(firstLine(backupMissing.err)).toBe('missing_subcommand: cogmem backup needs a subcommand.');
  const episodeUnknown = run(['episode', 'bogus', '--db', db], dir);
  expect(episodeUnknown.code).toBe(1);
  expect(firstLine(episodeUnknown.err)).toBe('unknown_command: Unknown episode command: bogus.');
  const dreamUnknown = run(['dream', 'bogus'], dir);
  expect(dreamUnknown.code).toBe(1);
  expect(firstLine(dreamUnknown.err)).toBe('unknown_command: unknown command bogus; available: tick, night, status, retry');
});

test('transcript family errors carry a code prefix', () => {
  const dir = makeTempDir('cli-code-family-');
  const input = join(dir, 'transcript.txt');
  writeFileSync(input, 'hello', 'utf8');
  const inferred = run(['normalize-transcript', '--input', input, '--output', join(dir, 'out.md')], dir);
  expect(inferred.code).toBe(1);
  expect(firstLine(inferred.err)).toMatch(/^unknown_family: Unable to infer transcript family\./);
  const unsupported = run(['normalize-transcript', '--input', input, '--output', join(dir, 'out.md'), '--family', 'bogus'], dir);
  expect(unsupported.code).toBe(1);
  expect(firstLine(unsupported.err)).toBe('unsupported_family: Unsupported --family: bogus');
});
