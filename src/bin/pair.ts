#!/usr/bin/env bun
import { dirname, resolve } from 'node:path';

import { loadCogmemConfig, resolveCogmemConfigPath } from '../config/CogmemConfig.js';
import { mintObservatoryPairingCode } from '../observatory/token.js';
import { assertCliArgs } from './CliArgs.js';

const USAGE = [
  'Usage: cogmem pair [--data <dir>|--db <memory.db>|--config <config.toml>]',
  '',
  'Mints a fresh observatory pairing code on this machine; the previous code stops working.',
  'Enter the code on the observatory pairing page within 10 minutes to exchange it for the write token.',
].join('\n');

function readArg(name: string): string | undefined {
  const args = process.argv.slice(2);
  const index = args.indexOf(`--${name}`);
  const value = index >= 0 ? args[index + 1] : undefined;
  return value && !value.startsWith('--') ? value : undefined;
}

function dataDir(): string {
  const explicit = readArg('data');
  if (explicit) return resolve(explicit);
  const dbArg = readArg('db');
  if (dbArg) return dirname(resolve(dbArg));
  const resolution = resolveCogmemConfigPath({ configPath: readArg('config') });
  if (resolution.kind === 'missing') throw new Error(`missing_config: ${resolution.path} does not exist.`);
  const dbPath = loadCogmemConfig({ configPath: resolution.path }).options.dbPath;
  if (!dbPath) throw new Error(`missing_db_path: config does not define a database path: ${resolution.path}`);
  return dirname(resolve(dbPath));
}

function main(): void {
  assertCliArgs(process.argv.slice(2), { usage: USAGE, extraFlags: ['config', 'data', 'db'] });
  const code = mintObservatoryPairingCode(dataDir());
  process.stdout.write(`观测台配对码：${code}（10 分钟内有效，只显示这一次；旧码已失效）\n`);
  process.stdout.write('在观测台配对页输入即可换出写入令牌。\n');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
