import { expect, test } from 'bun:test';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeTempDir } from './helpers/tmp.js';

const coreRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const installScript = join(coreRoot, 'install.sh');
const bunDir = dirname(process.execPath);

test('a clean tarball install has an importable local embedding runtime (#601)', () => {
  const scratch = makeTempDir('cogmem-install-embedding-');
  const packDir = join(scratch, 'pack');
  const home = join(scratch, 'home');
  mkdirSync(packDir, { recursive: true });
  mkdirSync(home, { recursive: true });

  const pack = Bun.spawnSync({
    cmd: ['npm', 'pack', '--ignore-scripts', '--json', '--pack-destination', packDir, '--cache', join(scratch, 'npm-cache')],
    cwd: coreRoot,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(pack.exitCode).toBe(0);
  const packed = JSON.parse(pack.stdout.toString()) as { filename: string }[];
  const tarball = join(packDir, packed[0]!.filename);

  const installHome = join(scratch, 'pkg');
  const proc = Bun.spawnSync({
    cmd: ['bash', installScript],
    cwd: scratch,
    env: {
      ...process.env,
      PATH: `${bunDir}:${process.env.PATH ?? ''}`,
      HOME: home,
      COGMEM_INSTALL_HOME: installHome,
      COGMEM_BIN_DIR: join(scratch, 'bin'),
      COGMEM_PACKAGE_SPEC: tarball,
      BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR ?? join(process.env.HOME ?? home, '.bun', 'install', 'cache'),
      NO_COLOR: '1',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(proc.exitCode).toBe(0);
  expect(existsSync(join(installHome, 'node_modules', '@huggingface', 'transformers', 'package.json'))).toBe(true);

  const imported = Bun.spawnSync({
    cmd: [process.execPath, '-e', 'const t = await import("@huggingface/transformers"); if (typeof t.pipeline !== "function") process.exit(1);'],
    cwd: installHome,
    env: { ...process.env, HOME: home },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(imported.exitCode).toBe(0);
}, 120_000);
