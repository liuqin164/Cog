import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
export interface MemoryReading {
  rssBytes: number;
  limitBytes?: number;
  highBytes?: number;
  source: 'cgroup-v2' | 'cgroup-v1' | 'proc';
}
export interface MemoryReadOptions {
  pid?: number;
  procRoot?: string;
  cgroupRoot?: string;
  readFile?: (path: string) => string;
  rss?: () => number;
}
function parseCgroupLimit(raw: string): number | undefined {
  const text = raw.trim();
  if (text === '' || text === 'max') return undefined;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 0 || value >= 2 ** 50) return undefined;
  return value;
}
function readRss(options: MemoryReadOptions, read: (path: string) => string): number {
  if (options.rss) return options.rss();
  const procRoot = options.procRoot ?? '/proc';
  const pid = options.pid ?? process.pid;
  try {
    const status = read(join(procRoot, String(pid), 'status'));
    const match = /^VmRSS:\s+(\d+)\s+kB$/mu.exec(status);
    if (match) return Number(match[1]) * 1024;
  } catch {
  }
  return process.memoryUsage().rss;
}
function readV2Limits(
  leaf: string,
  root: string,
  read: (path: string) => string,
): { limitBytes?: number; highBytes?: number } {
  let limitBytes: number | undefined;
  let highBytes: number | undefined;
  for (let current = leaf; current.startsWith(root); current = dirname(current)) {
    try {
      const limit = parseCgroupLimit(read(join(current, 'memory.max')));
      if (limit !== undefined) limitBytes = limitBytes === undefined ? limit : Math.min(limitBytes, limit);
    } catch {
    }
    try {
      const high = parseCgroupLimit(read(join(current, 'memory.high')));
      if (high !== undefined) highBytes = highBytes === undefined ? high : Math.min(highBytes, high);
    } catch {
    }
    if (current === root) break;
  }
  return { limitBytes, highBytes };
}
export function readMemoryUsage(options: MemoryReadOptions = {}): MemoryReading {
  const read = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const rssBytes = readRss(options, read);
  const procRoot = options.procRoot ?? '/proc';
  const cgroupRoot = options.cgroupRoot ?? '/sys/fs/cgroup';
  const pid = options.pid ?? process.pid;
  try {
    const lines = read(join(procRoot, String(pid), 'cgroup')).split('\n');
    const v2 = lines.find((line) => line.startsWith('0::'));
    if (v2) {
      const base = join(cgroupRoot, v2.slice(3));
      return { rssBytes, ...readV2Limits(base, cgroupRoot, read), source: 'cgroup-v2' };
    }
    const v1 = lines.find((line) => /^\d+:memory:/u.test(line));
    if (v1) {
      const base = join(cgroupRoot, 'memory', v1.split(':').slice(2).join(':'));
      return { rssBytes, limitBytes: parseCgroupLimit(read(join(base, 'memory.limit_in_bytes'))), source: 'cgroup-v1' };
    }
  } catch {
  }
  return { rssBytes, source: 'proc' };
}
export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) return 'none';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}
export function memoryPressureAction(reading: MemoryReading, warned: boolean): 'warn' | 'hold' | 'reset' {
  const ceiling = reading.highBytes ?? reading.limitBytes;
  if (ceiling === undefined) return 'reset';
  if (reading.rssBytes < ceiling * 0.9) return 'reset';
  if (reading.rssBytes >= ceiling && !warned) return 'warn';
  return 'hold';
}
