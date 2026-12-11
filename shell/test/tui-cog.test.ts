/**
 * The `cog` command itself: attach to a running resident in line mode when there is no TTY, and
 * `--headless` reporting an already-running resident instead of spawning a second one.
 *
 * The TUI half needs a real TTY, so what is tested here is the process and socket wiring the TUI
 * rides on; the frame itself is covered by the layout snapshots.
 */
import { describe, expect, test } from 'bun:test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const COG = join(import.meta.dir, '..', 'src', 'cog.ts');
const SHELL_DIR = join(import.meta.dir, '..');

async function waitForText(read: () => string, needle: string, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!read().includes(needle)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${needle}; saw: ${read()}`);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 30));
  }
}

async function waitForExit(child: ChildProcessWithoutNullStreams, timeoutMs = 10_000): Promise<number | null> {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error('timeout waiting for cog to exit')), timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolvePromise(code);
    });
  });
}

describe('cog command (spec §0)', () => {
  test('non-TTY attaches to the running resident and answers line by line', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([{ text: '你好，我在。', toolCalls: [] }]);
    const shell = makeShell(dir, provider, { attach: { enabled: true } });
    await shell.start();
    let child: ChildProcessWithoutNullStreams | undefined;
    try {
      child = spawn(process.execPath, ['run', COG, '--data', join(dir, 'data'), '--no-http'], { cwd: SHELL_DIR });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      await waitForText(() => stderr, '行模式附着');
      child.stdin.write('你好\n');
      await waitForText(() => stdout, '你好，我在。');
      child.stdin.end();
      expect(await waitForExit(child)).toBe(0);
      expect(shell.state).toBe('IDLE');
    } finally {
      child?.kill('SIGKILL');
      await shell.stop();
    }
  }, 30_000);

  test('--headless reports an already-running resident instead of starting a second one', async () => {
    const dir = makeTempDir();
    const provider = new ScriptedProvider([{ text: 'unused', toolCalls: [] }]);
    const shell = makeShell(dir, provider, { attach: { enabled: true } });
    await shell.start();
    try {
      const child = spawn(process.execPath, ['run', COG, '--headless', '--data', join(dir, 'data'), '--no-http'], { cwd: SHELL_DIR });
      let stdout = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      expect(await waitForExit(child)).toBe(0);
      expect(stdout).toContain('resident already running');
      // Still exactly one resident: the attach count never dropped and no second lock was taken.
      expect(shell.attachedClients).toBe(0);
      expect(shell.state).toBe('IDLE');
    } finally {
      await shell.stop();
    }
  }, 20_000);

  test('--headless refuses a workspace path that is a file', async () => {
    const dir = makeTempDir();
    const workspace = join(dir, 'workspace-is-a-file');
    writeFileSync(workspace, 'not a directory\n');
    const child = spawn(process.execPath, ['run', COG, '--headless', '--data', join(dir, 'data'), '--workspace', workspace, '--no-http'], { cwd: SHELL_DIR });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    const code = await waitForExit(child);
    expect(code).toBe(1);
    expect(stderr).toContain('workspace_path_is_file');
  });

  test('--headless starts a resident whose workspace did not exist yet', async () => {
    const dir = makeTempDir();
    const workspace = join(dir, 'fresh-workspace');
    const dataDir = join(dir, 'data');
    const child = spawn(process.execPath, ['run', COG, '--headless', '--data', dataDir, '--workspace', workspace, '--no-http'], { cwd: SHELL_DIR });
    let stdout = '';
    let residentPid: number | undefined;
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    try {
      expect(await waitForExit(child, 30_000)).toBe(0);
      expect(stdout).toContain('resident started');
      expect(existsSync(workspace)).toBe(true);
      residentPid = (JSON.parse(readFileSync(join(dataDir, 'runtime.lock'), 'utf8')) as { pid: number }).pid;
    } finally {
      if (residentPid !== undefined) {
        try { process.kill(residentPid, 'SIGTERM'); } catch { /* already gone */ }
      }
    }
  }, 60_000);

  test('--help names the command and its flags', async () => {
    const child = spawn(process.execPath, ['run', COG, '--help'], { cwd: SHELL_DIR });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    expect(await waitForExit(child)).toBe(0);
    expect(stdout).toContain('cog [--headless]');
  }, 15_000);
});
