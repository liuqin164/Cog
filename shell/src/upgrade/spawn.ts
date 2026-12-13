import { spawn } from 'node:child_process';
import type { Runner } from '../install/service.ts';
import { parseEnvFile } from '../install/installer.ts';
import { supervisorEntryPath } from './paths.ts';
import type { UpgradeRequest } from './records.ts';
export interface SpawnSupervisorResult {
  ok: boolean;
  detail: string;
  pid?: number;
}
export interface SpawnSupervisorDeps {
  run: Runner;
  spawnDetached?: (command: string[], options: { cwd: string; env: Record<string, string> }) => number | undefined;
}
export function upgradeUnitName(id: string): string {
  return `cogmem-upgrade-${id.replace(/^upgrade-/u, '').slice(0, 20)}`;
}
export function systemdStartedThisProcess(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.INVOCATION_ID || env.NOTIFY_SOCKET);
}
export async function spawnUpgradeSupervisor(
  request: UpgradeRequest,
  requestPath: string,
  deps: SpawnSupervisorDeps,
): Promise<SpawnSupervisorResult> {
  if (request.platform !== 'linux' && request.platform !== 'darwin') {
    const label = request.platform;
    return { ok: false, detail: `平台 ${label} 不受支持：Cogmem 5.0 支持 Linux 与 macOS，升级已拒绝，服务未动。` };
  }
  const entry = supervisorEntryPath(request.fromTree);
  const command = [request.bunPath, entry, '--request', requestPath];
  const env = { ...process.env, ...parseEnvFile(request.envFile) } as Record<string, string>;
  if (request.platform === 'darwin') {
    const pid = (deps.spawnDetached ?? spawnDetached)(command, { cwd: request.workspaceRoot, env });
    return pid === undefined
      ? { ok: false, detail: `could not spawn ${command.join(' ')}` }
      : { ok: true, detail: `detached pid ${pid}`, pid };
  }
  if (request.serviceMode) {
    const unit = upgradeUnitName(request.id);
    const result = await deps.run(
      'systemd-run',
      ['--user', `--unit=${unit}`, '--collect', ...command],
      { cwd: request.workspaceRoot },
    );
    if (result.code !== 0) {
      return {
        ok: false,
        detail: `cannot start the upgrade outside the service's cgroup (systemd-run exited ${result.code}: ${(result.stderr || result.stdout).trim().slice(0, 200)}); `
          + 'a supervisor inside the unit would be stopped by the stop it performs, so this upgrade is refused rather than run in a shape that dies silently',
      };
    }
    return { ok: true, detail: `transient unit ${unit}` };
  }
  const pid = (deps.spawnDetached ?? spawnDetached)(command, { cwd: request.workspaceRoot, env });
  return pid === undefined
    ? { ok: false, detail: `could not spawn ${command.join(' ')}` }
    : { ok: true, detail: `detached pid ${pid}`, pid };
}
export function spawnDetached(command: string[], options: { cwd: string; env: Record<string, string> }): number | undefined {
  const child = spawn(command[0]!, command.slice(1), { cwd: options.cwd, env: { ...process.env, ...options.env }, detached: true, stdio: 'ignore' });
  child.unref();
  return child.pid;
}
