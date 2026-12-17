#!/usr/bin/env bun
import { join } from 'node:path';

import { SnapshotImporter, createMemoryKernel, createMemoryKernelFromConfig } from '../public.js';
import { loadCogmemConfig, resolveCogmemConfigPath, type LoadedCogmemConfig } from '../config/CogmemConfig.js';
import { parseVectorDimensionValue } from '../config/VectorDimension.js';
import { config } from '../utils/Config.js';
import { printCliJson } from './CliJson.js';
import { assertCliArgs } from './CliArgs.js';
import { emitRefusalDocument } from './RefusalDocument.js';

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith('--')) continue;
    const key = item.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      index += 1;
    }
  }
  return args;
}

function requireString(args: Record<string, string | boolean>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`missing_option: --${key} is required.`);
  }
  return value;
}

function stringArg(args: Record<string, string | boolean>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function optionalPositiveIntegerArg(args: Record<string, string | boolean>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`invalid_${key}: --${key} must be a positive integer.`);
  }
  const diagnostics: Array<{ severity: 'warning' | 'error'; code: string; message: string }> = [];
  const parsed = parseVectorDimensionValue(value, `--${key}`, diagnostics);
  const error = diagnostics.find((diagnostic) => diagnostic.severity === 'error');
  if (error || parsed === undefined) throw new Error(error ? `${error.code}: ${error.message}` : `invalid_${key}: --${key} must be a positive integer.`);
  return parsed;
}

function loadConfig(args: Record<string, string | boolean>): LoadedCogmemConfig | undefined {
  const explicit = stringArg(args, 'config');
  if (explicit) return loadCogmemConfig({ configPath: explicit });
  const resolution = resolveCogmemConfigPath();
  return resolution.kind === 'toml' ? loadCogmemConfig({ configPath: resolution.path }) : undefined;
}

function configuredDbPath(args: Record<string, string | boolean>, loaded?: LoadedCogmemConfig): string {
  return stringArg(args, 'db') || loaded?.options.dbPath || requireString(args, 'db');
}

function defaultSnapshotPath(loaded: LoadedCogmemConfig): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return join(loaded.paths.snapshotsDir, `memory-${stamp}.snap`);
}

async function main(): Promise<void> {
const USAGE = 'Usage: cogmem snapshot export [--config <config.toml>|--db <db>] [--out <snap>] | import --snap <snap> [--config <config.toml>|--db <db>] [--dry-run] [--overwrite] [--json]';
assertCliArgs(process.argv.slice(2), { usage: USAGE, extraFlags: ['config', 'db', 'dimension', 'dry-run', 'json', 'out', 'overwrite', 'project', 'snap'] });
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const loaded = loadConfig(args);
  if (command === 'export') {
    const dbPath = configuredDbPath(args, loaded);
    const outputPath = stringArg(args, 'out') || (loaded ? defaultSnapshotPath(loaded) : requireString(args, 'out'));
    const kernel = loaded && !stringArg(args, 'db')
      ? createMemoryKernelFromConfig({ configPath: loaded.configPath })
      : createMemoryKernel({ dbPath });
    const meta = await kernel.exportSnapshot(outputPath);
    kernel.close();
    printCliJson('snapshot.export', meta, { outExempt: true });
    return;
  }
  if (command === 'import') {
    const snapshotPath = requireString(args, 'snap');
    const dbPath = configuredDbPath(args, loaded);
    const importer = new SnapshotImporter({
      expectedEmbeddingDimension: optionalPositiveIntegerArg(args, 'dimension') ?? config.vector.dimension,
    });
    try {
      const result = await importer.import(snapshotPath, dbPath, {
        dryRun: args['dry-run'] === true,
        overwrite: args.overwrite === true,
      });
      printCliJson('snapshot.import', result, { outExempt: true });
    } catch (error) {
      const failure = error as NodeJS.ErrnoException;
      if (failure.code === 'ENOENT') throw new Error(`snapshot_not_found: ${snapshotPath} does not exist.`);
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`snapshot_import_failed: cannot import ${snapshotPath}: ${detail}`);
    }
    return;
  }
  if (!command) throw new Error(`missing_subcommand: cogmem snapshot needs a subcommand.\n${USAGE}`);
  throw new Error(`unknown_command: Unknown snapshot command: ${command}.\n${USAGE}`);
}

main().catch((error) => {
  if (emitRefusalDocument(error, 'snapshot')) return;
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
