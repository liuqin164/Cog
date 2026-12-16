import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';


export type InstallActor = 'agent' | 'operator' | 'host';

export interface InstallStep {
  id: string;
  actor: InstallActor;
  safeForAutomation: boolean;
  command: string;
  when: string;
  purpose: string;
}

export type InstallGateLevel = 'not_installed' | 'ok' | 'warn' | 'fail';

export interface InstallGateDiagnostic {
  code: string;
  message: string;
}

export interface InstallGate {
  level: InstallGateLevel;
  exitCode: 0 | 1;
  summary: string;
  diagnostics: InstallGateDiagnostic[];
  nextSteps: InstallStep[];
}

const EXIT_CODE: Record<InstallGateLevel, 0 | 1> = {
  not_installed: 0,
  ok: 0,
  warn: 0,
  fail: 1,
};

const SUMMARY: Record<InstallGateLevel, string> = {
  not_installed: 'not installed yet',
  ok: 'installed and working',
  warn: 'installed but degraded',
  fail: 'broken',
};

export function buildGate(
  level: InstallGateLevel,
  diagnostics: InstallGateDiagnostic[],
  nextSteps: InstallStep[],
): InstallGate {
  return {
    level,
    exitCode: EXIT_CODE[level],
    summary: SUMMARY[level],
    diagnostics,
    nextSteps,
  };
}

export function installGateStep(bin: string, when = 'after the install'): InstallStep {
  return {
    id: 'install_gate',
    actor: 'agent',
    safeForAutomation: true,
    command: `${bin} doctor --json`,
    when,
    purpose: 'the Install gate: not installed, OK, WARN or FAIL, plus the next step',
  };
}

export function installPathSteps(bin: string): InstallStep[] {
  return [
    {
      id: 'companion_install',
      actor: 'operator',
      safeForAutomation: false,
      command: `${bin} install`,
      when: 'with a terminal available',
      purpose: 'the companion installer: preflight, place, model, rhythm, resident, awake',
    },
    installGateStep(bin),
  ];
}

export function resolveCliBinDir(
  argv1: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const override = env.COGMEM_BIN_DIR?.trim();
  if (override) return resolve(override);
  if (!argv1) return undefined;
  const script = resolve(argv1);
  const leaf = basename(script);
  if (leaf !== 'cogmem' && !/^cogmem\.[cm]?js$/.test(leaf)) return undefined;
  const dir = dirname(script);
  const base = basename(dir);
  if ((base === 'bin' || base === '.bin') && leaf === 'cogmem') return dir;

  if (base === 'bin') {
    const shimDir = join(dirname(dirname(dirname(dir))), '.bin');
    if (existsSync(join(shimDir, 'cogmem'))) return shimDir;
    const above = dirname(dirname(dirname(dirname(dir))));
    const prefix = basename(above) === 'lib' ? dirname(above) : above;
    if (existsSync(join(prefix, 'bin', 'cogmem'))) return join(prefix, 'bin');
  }

  let launchedFile: string;
  try {
    launchedFile = realpathSync(script);
  } catch {
    return undefined;
  }
  for (const entry of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(resolve(entry), 'cogmem');
    if (!existsSync(candidate)) continue;
    try {
      if (realpathSync(candidate) === launchedFile) return resolve(entry);
    } catch {
    }
  }
  return undefined;
}

export function cogmemLauncherDir(env: Record<string, string | undefined> = process.env): string {
  return env.COGMEM_LAUNCHER_DIR?.trim() || join(env.HOME || homedir(), '.cogmem', 'bin');
}

export function cogmemLauncherPath(env: Record<string, string | undefined> = process.env): string {
  return join(cogmemLauncherDir(env), 'cogmem');
}

export function cogmemLauncherRecordPath(env: Record<string, string | undefined> = process.env): string {
  return join(cogmemLauncherDir(env), 'cogmem.target');
}

export function hasCogmemLauncher(env: Record<string, string | undefined> = process.env): boolean {
  return existsSync(cogmemLauncherPath(env));
}

export function readCogmemLauncherTarget(env: Record<string, string | undefined> = process.env): string | undefined {
  const recorded = readCogmemLauncherRecord(env);
  if (!recorded || recorded === cogmemLauncherPath(env)) return undefined;
  return isExecutableFile(recorded) ? recorded : undefined;
}

function readCogmemLauncherRecord(env: Record<string, string | undefined>): string | undefined {
  try {
    return readFileSync(cogmemLauncherRecordPath(env), 'utf8').split('\n')[0]?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function isExecutableFile(path: string): boolean {
  try {
    const stat = statSync(path);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

export function resolveCogmemInvocation(
  env: Record<string, string | undefined> = process.env,
  argv1: string | undefined = process.argv[1],
): string {
  const explicit = env.COGMEM_BIN?.trim();
  if (explicit) return explicit;
  if (hasCogmemLauncher(env)) return cogmemLauncherPath(env);
  const installation = resolveCogmemInstallation(env, argv1);
  if (!installation) return 'cogmem';
  return isOnPath(dirname(installation), env) ? 'cogmem' : installation;
}

export function resolveCogmemInstallation(
  env: Record<string, string | undefined> = process.env,
  argv1: string | undefined = process.argv[1],
): string | undefined {
  const binDir = resolveCliBinDir(argv1, env);
  if (!hasInstalledLauncher(binDir)) return undefined;
  return join(binDir, 'cogmem');
}

export function hasInstalledLauncher(binDir: string | undefined): binDir is string {
  return Boolean(binDir && existsSync(join(binDir, 'cogmem')));
}

export function isOnPath(dir: string, env: Record<string, string | undefined> = process.env): boolean {
  const pathValue = env.PATH ?? '';
  return pathValue.split(':').filter(Boolean).some((entry) => resolve(entry) === resolve(dir));
}

export function pathWarningSteps(binDir: string): InstallStep[] {
  return [
    {
      id: 'fix_path',
      actor: 'operator',
      safeForAutomation: false,
      command: `export PATH="${binDir}:$PATH"`,
      when: 'now, and in your shell profile if you want it to persist',
      purpose: 'put the cogmem CLI on PATH so `cogmem` resolves without an absolute path',
    },
    {
      id: 'use_absolute_bin',
      actor: 'agent',
      safeForAutomation: true,
      command: `${resolve(binDir)}/cogmem`,
      when: 'instead of fixing PATH',
      purpose: 'call the CLI by absolute path; do not depend on PATH being set',
    },
  ];
}
