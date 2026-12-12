import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export function resolveSqliteTempDirectory(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const candidate of [env.SQLITE_TMPDIR, env.TMPDIR, '/var/tmp', '/tmp']) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return undefined;
}
export function sqliteTempDirectoryIsWritable(directory: string): boolean {
  const probe = join(directory, `.cogmem-temp-probe-${process.pid}`);
  try {
    writeFileSync(probe, '');
    rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}
export function ensureUsableTempSpace(
  db: { exec: (sql: string) => unknown },
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const directory = resolveSqliteTempDirectory(env);
  if (directory !== undefined && sqliteTempDirectoryIsWritable(directory)) return false;
  db.exec('PRAGMA temp_store = MEMORY');
  return true;
}
export const LARGE_VACUUM_FILE_THRESHOLD_BYTES = 256 * 1024 * 1024;
export function vacuumTempStore(liveBytes: number, directoryWritable: boolean): 'MEMORY' | 'FILE' {
  return directoryWritable && Number.isFinite(liveBytes) && liveBytes >= LARGE_VACUUM_FILE_THRESHOLD_BYTES ? 'FILE' : 'MEMORY';
}
const TEMP_FILE_FAILURE = /unable to open database file|SQLITE_CANTOPEN|disk I\/O error/i;
export function describeSqliteTempDirectoryFailure(
  operation: string,
  error: unknown,
  env: NodeJS.ProcessEnv = process.env,
): Error | undefined {
  const message = error instanceof Error ? error.message : String(error);
  if (!TEMP_FILE_FAILURE.test(message)) return undefined;
  const directory = resolveSqliteTempDirectory(env);
  if (directory !== undefined && sqliteTempDirectoryIsWritable(directory)) return undefined;
  return new Error(
    `sqlite_temp_directory_unusable: ${operation} needs a writable SQLite temporary directory, and `
    + `${directory === undefined ? 'the directory SQLite fell back to' : `"${directory}"`} cannot be used. `
    + 'Set TMPDIR (or SQLITE_TMPDIR) to a writable directory before starting Cog: SQLite chooses this '
    + 'before any application code runs, so it cannot be changed afterwards in-process. '
    + `Underlying error: ${message}`,
  );
}
