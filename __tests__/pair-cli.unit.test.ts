import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createObservatoryRoutes } from '../src/observatory/routes.js';
import { ensureObservatoryToken, mintObservatoryPairingCode } from '../src/observatory/token.js';
import { makeTempDir } from './helpers/tmp.js';

const coreRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const cogmemBin = join(coreRoot, 'src/bin/cogmem.ts');
const BUN_DIR = dirname(process.execPath);

function run(args: string[], options: { cwd: string; home: string }) {
  const proc = Bun.spawn({
    cmd: [process.execPath, cogmemBin, ...args],
    cwd: options.cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      NO_COLOR: '1',
      HOME: options.home,
      COGMEM_CONFIG: '',
      COGMEM_UPDATE_CHECK: '0',
      PATH: [BUN_DIR, process.env.PATH].filter(Boolean).join(':'),
    },
  });
  return Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).then(([stdout, stderr, exitCode]) => ({ stdout, stderr, exitCode }));
}

function mintedCode(stdout: string): string {
  const code = /观测台配对码：([0-9a-f]{8})/u.exec(stdout)?.[1];
  if (!code) throw new Error(`missing pairing code in: ${stdout}`);
  return code;
}

describe('cogmem pair (#620)', () => {
  test('a fresh code replaces the previous one and exchanges once', async () => {
    const home = makeTempDir('cogmem-pair-cli-');
    const dataDir = join(home, 'data');
    mkdirSync(dataDir, { recursive: true });
    const oldCode = mintObservatoryPairingCode(dataDir);

    const { stdout, stderr, exitCode } = await run(['pair', '--data', dataDir], { cwd: home, home });
    expect({ stderr, exitCode }).toEqual({ stderr: '', exitCode: 0 });

    const code = mintedCode(stdout);
    expect(code).not.toBe(oldCode);
    expect(JSON.parse(readFileSync(join(dataDir, 'pairing-code'), 'utf8'))).toMatchObject({ code, failedAttempts: 0 });

    const token = ensureObservatoryToken(dataDir);
    const handle = createObservatoryRoutes({} as never, {} as never, undefined, { token, dataDir });
    const exchange = async (submitted: string): Promise<Response> => {
      const response = await handle(new Request('http://127.0.0.1:7338/observatory/pair', {
        method: 'POST',
        headers: { host: '127.0.0.1:7338', 'content-type': 'application/json', origin: 'http://127.0.0.1:7338' },
        body: JSON.stringify({ code: submitted }),
      }), '127.0.0.1');
      if (!response) throw new Error('pair route did not answer');
      return response;
    };
    expect((await exchange(oldCode)).status).toBe(403);

    const first = await exchange(code);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ token });
    expect((await exchange(code)).status).toBe(403);
  }, 30_000);

  test('without flags it mints into the companion data dir from the CLI config', async () => {
    const home = makeTempDir('cogmem-pair-home-');
    const dataDir = join(home, '.cogmem', 'companion');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'cogmem-cli.toml'), `[core]\ndb_path = ${JSON.stringify(join(dataDir, 'memory.sqlite'))}\n`);
    writeFileSync(join(dataDir, 'install.json'), JSON.stringify({
      schema: 1,
      done: ['preflight', 'place', 'model', 'rhythm', 'resident', 'awake'],
      choices: { dataDir, projectId: 'companion', agentId: 'cogmem-companion' },
      updatedAt: 0,
    }));

    const { stdout, stderr, exitCode } = await run(['pair'], { cwd: home, home });
    expect({ stderr, exitCode }).toEqual({ stderr: '', exitCode: 0 });
    expect(mintedCode(stdout)).toMatch(/^[0-9a-f]{8}$/u);
    expect(existsSync(join(dataDir, 'pairing-code'))).toBe(true);
  }, 30_000);
});
