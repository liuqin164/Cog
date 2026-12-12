import { closeSync, openSync, readSync, statSync, truncateSync, writeFileSync } from 'node:fs';
export const SERVICE_LOG_MAX_BYTES = 8 * 1024 * 1024;
export function rotateLogFile(path: string, maxBytes = SERVICE_LOG_MAX_BYTES): boolean {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return false;
  }
  if (size < maxBytes) return false;
  const keep = Math.min(size, maxBytes);
  const buffer = Buffer.allocUnsafe(keep);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, buffer, 0, keep, size - keep);
  } finally {
    closeSync(fd);
  }
  writeFileSync(`${path}.1`, buffer, { mode: 0o600 });
  truncateSync(path, 0);
  return true;
}
