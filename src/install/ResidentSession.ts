import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';


const SESSIONS_DIRNAME = 'sessions';

export interface ResidentSession {
  pid: number;
  version: string;
  transport: 'http' | 'stdio';
  url?: string;
  port?: number;
  hostId?: string;
  projectId?: string;
  startedAt: number;
  systemdUnit?: string;
  systemdScope?: 'user' | 'system';
  command: string[];
  cwd?: string;
  configPath?: string;
}

export interface ResidentSessionRecord {
  session: ResidentSession;
}

export function resolveResidentSessionDir(input: { configPath?: string; workspaceRoot: string }): string {
  const home = input.configPath ? dirname(input.configPath) : join(input.workspaceRoot, '.cogmem');
  return join(home, SESSIONS_DIRNAME);
}

function sessionFile(dir: string, pid: number): string {
  return join(dir, `${pid}.json`);
}

function readResidentSession(path: string): ResidentSession | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as ResidentSession;
    if (typeof parsed.pid !== 'number' || typeof parsed.version !== 'string') return undefined;
    if (parsed.transport !== 'http' && parsed.transport !== 'stdio') return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

export function writeResidentSession(dir: string, session: ResidentSession): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(sessionFile(dir, session.pid), `${JSON.stringify(session, null, 2)}\n`, 'utf8');
  } catch {
  }
}

export function clearResidentSession(dir: string, pid: number = process.pid): void {
  try {
    unlinkSync(sessionFile(dir, pid));
  } catch {
  }
}

export function readResidentSessions(dir: string): ResidentSessionRecord[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const records: ResidentSessionRecord[] = [];
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const path = join(dir, entry);
    const session = readResidentSession(path);
    if (!session || !processIsAlive(session.pid)) {
      try { unlinkSync(path); } catch {  }
      continue;
    }
    records.push({ session });
  }
  return records.sort((left, right) => right.session.startedAt - left.session.startedAt);
}

export function processIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const commandLine = readProcessCommandLine(pid);
  if (commandLine === undefined) return true;
  return commandLine.join(' ').includes('cogmem');
}

export function readProcessCommandLine(pid: number): string[] | undefined {
  try {
    const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    const parts = raw.split('\0').filter(Boolean);
    return parts.length > 0 ? parts : undefined;
  } catch {
    return undefined;
  }
}

function parentProcessName(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/u);
    const ppid = Number.parseInt(fields[1] ?? '', 10);
    if (!Number.isInteger(ppid) || ppid <= 0) return undefined;
    return readFileSync(`/proc/${ppid}/comm`, 'utf8').trim();
  } catch {
    return undefined;
  }
}

function readCgroup(pid: number): string | undefined {
  try {
    return readFileSync(`/proc/${pid}/cgroup`, 'utf8');
  } catch {
    return undefined;
  }
}

export function detectSystemdUnit(pid: number = process.pid): string | undefined {
  if (parentProcessName(pid) !== 'systemd') return undefined;
  const cgroup = readCgroup(pid);
  if (!cgroup) return undefined;
  const units = cgroup
    .split('\n')
    .flatMap((line) => line.split('/'))
    .map((part) => part.trim())
    .filter((part) => part.endsWith('.service') && !/^user@\d+\.service$/u.test(part));
  return units.length > 0 ? units[units.length - 1] : undefined;
}

export function detectSystemdScope(pid: number = process.pid): 'user' | 'system' | undefined {
  if (!detectSystemdUnit(pid)) return undefined;
  const cgroup = readCgroup(pid);
  if (!cgroup) return undefined;
  return /\/user\.slice\/|user@\d+\.service/u.test(cgroup) ? 'user' : 'system';
}

export type ResidentProcessRunner = (cmd: string[], cwd: string) => Promise<number>;

export interface ResidentActionResult {
  method: 'systemctl' | 'signal' | 'spawn' | 'none';
  exitCode?: number;
  error?: string;
}

export interface ResidentActionOptions {
  run?: ResidentProcessRunner;
  cwd?: string;
  timeoutMs?: number;
}

const defaultRunner: ResidentProcessRunner = async (cmd, cwd) => {
  const proc = Bun.spawn({ cmd, cwd, stdout: 'inherit', stderr: 'inherit' });
  return proc.exited;
};

export function systemctlCommand(session: ResidentSession, ...args: string[]): string[] {
  return ['systemctl', ...(session.systemdScope === 'system' ? [] : ['--user']), ...args];
}

export async function stopResidentProcess(session: ResidentSession, options: ResidentActionOptions = {}): Promise<ResidentActionResult> {
  const run = options.run ?? defaultRunner;
  const cwd = options.cwd ?? session.cwd ?? process.cwd();
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (session.systemdUnit) {
    const command = systemctlCommand(session, 'stop', session.systemdUnit);
    const exitCode = await run(command, cwd);
    if (exitCode !== 0) return { method: 'systemctl', exitCode, error: `${command.join(' ')} exited ${exitCode}` };
    if (!(await waitForExit(session.pid, timeoutMs))) {
      return { method: 'systemctl', exitCode, error: `${session.systemdUnit} was stopped but pid ${session.pid} is still running` };
    }
    return { method: 'systemctl', exitCode };
  }
  if (!processIsAlive(session.pid)) return { method: 'signal' };
  try {
    process.kill(session.pid, 'SIGTERM');
  } catch (error) {
    return { method: 'signal', error: error instanceof Error ? error.message : String(error) };
  }
  if (!(await waitForExit(session.pid, timeoutMs))) {
    return { method: 'signal', error: `pid ${session.pid} did not exit within ${timeoutMs} ms` };
  }
  return { method: 'signal' };
}

export async function startResidentProcess(session: ResidentSession, options: ResidentActionOptions = {}): Promise<ResidentActionResult> {
  if (session.transport !== 'http') {
    return { method: 'none', error: 'a stdio session is restarted by the host that owns it, not by update' };
  }
  const run = options.run ?? defaultRunner;
  const cwd = options.cwd ?? session.cwd ?? process.cwd();
  if (session.systemdUnit) {
    const command = systemctlCommand(session, 'start', session.systemdUnit);
    const exitCode = await run(command, cwd);
    return exitCode === 0
      ? { method: 'systemctl', exitCode }
      : { method: 'systemctl', exitCode, error: `${command.join(' ')} exited ${exitCode}` };
  }
  if (session.command.length === 0) return { method: 'none', error: 'no recorded command to start this process with' };
  try {
    const proc = Bun.spawn({
      cmd: session.command,
      cwd: session.cwd ?? process.cwd(),
      env: { ...process.env },
      stdio: ['ignore', 'ignore', 'ignore'],
      detached: true,
    });
    (proc as { unref?: () => void }).unref?.();
    return { method: 'spawn', exitCode: 0 };
  } catch (error) {
    return { method: 'spawn', error: error instanceof Error ? error.message : String(error) };
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processIsAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !processIsAlive(pid);
}
