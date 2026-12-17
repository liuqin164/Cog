/**
 * #277: a `cogmem` invocation inside the companion must resolve the companion's own database.
 *
 * The bug was not that the CLI was wrong; it was that the CLI resolved the operator's global
 * config (`~/.cogmem/config.toml`, db `~/.cogmem/memory.db`) while the resident served
 * `<dataDir>/memory.sqlite`. The shell now writes a config for its bash children and exports it as
 * `COGMEM_CONFIG`.
 */
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };

describe('the companion CLI resolves to the companion database (#277)', () => {
  test('unknown flags, missing values and malformed boolean flags fail with exit 2', () => {
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const dir = makeTempDir('bad-flag-shape-');
    for (const [args, expected] of [
      [['start', '--data', dir, '--bogus', '--no-terminal', '--no-http'], 'unknown flag: --bogus'],
      [['start', '--data', '--no-terminal', '--no-http'], '--data requires a value'],
      [['start', '--data', dir, '--no-terminal=1'], '--no-terminal does not take a value'],
    ] as const) {
      const result = spawnSync(process.execPath, ['run', cli, ...args], { env: { ...process.env, COGMEM_UPDATE_CHECK: '0' }, encoding: 'utf8', timeout: 15_000 });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(expected);
    }
  });

  test('malformed COG_* numeric and boolean env values fail honestly', () => {
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const cases = [
      [['COG_HTTP_PORT', 'abc'], ['--data', '/tmp/x', '--no-terminal'], 'invalid_env_integer: COG_HTTP_PORT=abc'],
      [['COG_HTTP', 'maybe'], ['--data', '/tmp/x', '--no-terminal'], 'invalid_env_boolean: COG_HTTP=maybe'],
      [['COG_DREAM_START', '99'], ['--data', '/tmp/x', '--no-terminal', '--no-http'], 'invalid_env_integer: COG_DREAM_START=99'],
      [['COG_DREAM_KERNEL', 'maybe'], ['--data', '/tmp/x', '--no-terminal', '--no-http'], 'invalid_env_boolean: COG_DREAM_KERNEL=maybe'],
    ] as const;
    for (const [[name, value], args, expected] of cases) {
      const dir = makeTempDir('bad-env-');
      const result = spawnSync(process.execPath, ['run', cli, 'start', ...args.map((arg) => arg === '/tmp/x' ? dir : arg)], {
        env: { ...process.env, COGMEM_UPDATE_CHECK: '0', [name]: value }, encoding: 'utf8', timeout: 15_000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(expected);
      expect(result.stderr).not.toContain('\n    at ');
    }
  });

  test('data directory as file or unwritable fails before shell startup', () => {
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const base = makeTempDir('bad-datadir-');
    const asFile = join(base, 'occupied');
    writeFileSync(asFile, 'not a directory', 'utf8');
    const fileResult = spawnSync(process.execPath, ['run', cli, 'start', '--data', asFile, '--no-terminal', '--no-http'], {
      env: { ...process.env, COGMEM_UPDATE_CHECK: '0' }, encoding: 'utf8', timeout: 15_000,
    });
    expect(fileResult.status).toBe(1);
    expect(fileResult.stderr).toContain(`data_dir_not_directory: ${asFile}`);
    expect(fileResult.stderr).not.toContain('\n    at ');
    const readonly = join(base, 'readonly');
    mkdirSync(readonly, { recursive: true });
    chmodSync(readonly, 0o500);
    try {
      const readOnlyResult = spawnSync(process.execPath, ['run', cli, 'start', '--data', readonly, '--no-terminal', '--no-http'], {
        env: { ...process.env, COGMEM_UPDATE_CHECK: '0' }, encoding: 'utf8', timeout: 15_000,
      });
      expect(readOnlyResult.status).toBe(1);
      expect(readOnlyResult.stderr).toContain(`data_dir_unusable: ${readonly}`);
    } finally {
      chmodSync(readonly, 0o700);
      rmSync(readonly, { recursive: true, force: true });
    }
  });

  test('occupied HTTP port fails honestly and releases the data directory lock', () => {
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    const dir = makeTempDir('port-busy-');
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch() { return new Response('busy'); } });
    try {
      const result = spawnSync(process.execPath, ['run', cli, 'start', '--data', dir, '--no-terminal', '--http-port', String(server.port)], {
        env: { ...process.env, COGMEM_UPDATE_CHECK: '0' }, encoding: 'utf8', timeout: 15_000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`http_port_in_use: port ${server.port} in use`);
      expect(result.stderr).not.toContain('\n    at ');
    } finally {
      server.stop(true);
    }
  });

  test('a failed occupied port start releases the lock for a later successful start', async () => {
    const dir = makeTempDir('port-restart-');
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch() { return new Response('busy'); } });
    const busyPort = server.port!;
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {
      dream: NO_DREAM,
      http: { enabled: true, port: busyPort, hostname: '127.0.0.1' },
    });
    await expect(shell.start()).rejects.toThrow(`http_port_in_use: port ${busyPort} in use`);
    server.stop(true);
    const restarted = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dream: NO_DREAM });
    try {
      await restarted.start();
      expect(restarted.state).toBe('IDLE');
    } finally {
      server.stop(true);
      await restarted.stop();
    }
  }, 30_000);

  test('malformed numeric flags fail with an actionable error', () => {
    const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
    for (const [flag, value] of [['--http-port', 'abc'], ['--turns', '0'], ['--tokens', 'x']]) {
      const dir = makeTempDir('bad-flag-');
      const result = spawnSync(process.execPath, ['run', cli, 'start', '--data', dir, '--no-terminal', flag, value], {
        cwd: dir, env: { ...process.env, COGMEM_UPDATE_CHECK: '0' }, encoding: 'utf8', timeout: 15_000,
      });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(`--${flag.slice(2)} must be an integer`);
    }
  });

  test('the shell writes a config pointing at its own db and exports it to bash', async () => {
    const dir = makeTempDir('cli-config-');
    const shell = makeShell(dir, new ScriptedProvider([{ text: '记下了。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const cliConfig = join(dir, 'data', 'cogmem-cli.toml');
      expect(readFileSync(cliConfig, 'utf8')).toContain(`db_path = ${JSON.stringify(shell.config.dbPath)}`);

      const printed = await shell.host.tools.invoke('bash', {
        toolCallId: 'cli-config-env',
        input: { command: 'printf %s "$COGMEM_CONFIG"' },
      }, { runId: 'cli-config-env' });
      expect(printed.isError).toBe(false);
      expect(printed.output).toBe(cliConfig);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('the CLI reads a turn the resident wrote, through the generated config', async () => {
    const dir = makeTempDir('cli-config-read-');
    const shell = makeShell(dir, new ScriptedProvider([{ text: '记下了。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const token = 'companion-cli-db-probe-277';
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: shell.config.sessionId,
        turnId: 'cli-config-seed',
        userText: token,
        assistantText: '记下了。',
        ingestMode: 'immediate_compile',
      });

      const home = join(dir, 'home');
      mkdirSync(home, { recursive: true });
      const memoryBin = join(import.meta.dir, '..', '..', 'src', 'bin', 'memory.ts');
      const result = spawnSync(process.execPath, ['run', memoryBin, 'search', '--query', token, '--json'], {
        cwd: shell.config.workspaceRoot,
        env: {
          ...process.env,
          HOME: home,
          COGMEM_CONFIG: join(dir, 'data', 'cogmem-cli.toml'),
          COGMEM_UPDATE_CHECK: '0',
        },
        encoding: 'utf8',
        timeout: 20_000,
      });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(token);
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
