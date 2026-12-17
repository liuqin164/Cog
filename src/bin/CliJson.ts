import { renameSync, rmSync, writeFileSync } from 'node:fs';

export const CLI_JSON_SCHEMA_VERSION = 'cogmem.cli.v1' as const;

interface QueueCounters {
  candidate?: unknown;
  promoted?: unknown;
  needsConfirmation?: unknown;
  needs_confirmation?: unknown;
}

export function formatCliJson(
  command: string,
  payload: unknown,
  options: { queue?: QueueCounters; beliefs?: number } = {},
): Record<string, unknown> {
  const queue = options.queue;
  const output: Record<string, unknown> = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? { ...(payload as Record<string, unknown>), schemaVersion: CLI_JSON_SCHEMA_VERSION, command }
    : { schemaVersion: CLI_JSON_SCHEMA_VERSION, command, items: Array.isArray(payload) ? payload : [payload] };
  if (queue) {
    output.candidate = finiteCounter(queue.candidate);
    output.promoted = finiteCounter(queue.promoted);
    output.needs_confirmation = finiteCounter(queue.needs_confirmation ?? queue.needsConfirmation);
    output.beliefs = finiteCounter(options.beliefs);
  }
  return output;
}

const OUT_USAGE = '--out needs a file path: `--out <path>` or `--out=<path>`';

function failUsage(message: string): never {
  console.error(message);
  process.exit(1);
}

function outputPathFromArgv(exemptCommand?: string): string | undefined {
  if (exemptCommand) return undefined;
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out') {
      const value = argv[index + 1];
      if (value === undefined || value === '' || value.startsWith('-')) failUsage(OUT_USAGE);
      return value;
    }
    if (arg?.startsWith('--out=')) {
      const value = arg.slice('--out='.length);
      if (value === '') failUsage(OUT_USAGE);
      return value;
    }
  }
  return undefined;
}

function writeReportFile(path: string, body: string): void {
  const tempPath = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tempPath, body);
    renameSync(tempPath, path);
  } catch (error) {
    try {
      rmSync(tempPath, { force: true });
    } catch {
    }
    const failure = error as NodeJS.ErrnoException;
    const detail = failure.code === 'ENOENT'
      ? 'parent directory does not exist'
      : failure.code === 'EACCES' || failure.code === 'EPERM'
        ? 'permission denied'
        : error instanceof Error ? error.message : String(error);
    throw new Error(`output_write_failed: cannot write ${path}: ${detail}.`);
  }
}

export function printJsonDocument(body: string, options: { outExempt?: boolean } = {}): void {
  const outPath = outputPathFromArgv(options.outExempt ? 'exempt' : undefined);
  if (outPath) writeReportFile(outPath, `${body}\n`);
  console.log(body);
}

export function printCliJson(
  command: string,
  payload: unknown,
  options: { queue?: QueueCounters; beliefs?: number; outExempt?: boolean } = {},
): void {
  printJsonDocument(JSON.stringify(formatCliJson(command, payload, options), null, 2), options);
}

function finiteCounter(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}
