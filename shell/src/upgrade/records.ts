import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
export type UpgradeStep = 'requested' | 'stop' | 'snapshot' | 'gate' | 'switch' | 'health' | 'done';
export type UpgradeStatus = 'completed' | 'rolled_back' | 'failed';
export interface UpgradeRequest {
  id: string;
  at: number;
  fromVersion: string;
  fromTree: string;
  toVersion: string;
  toTree: string;
  pid: number;
  dataDir: string;
  dbPath: string;
  workspaceRoot: string;
  projectId: string;
  agentId: string;
  httpPort: number;
  socketPath: string;
  bunPath: string;
  homeDir: string;
  serviceMode: boolean;
  serviceName: string;
  platform: string;
  envFile: string;
  logFile: string;
  handoffGraceMs: number;
}
export interface UpgradeCheck {
  id: string;
  ok: boolean;
  detail: string;
  phase?: 'pre-switch' | 'post-switch';
  warn?: boolean;
}
export function mergeUpgradeChecks(preSwitch: readonly UpgradeCheck[], postSwitch: readonly UpgradeCheck[]): UpgradeCheck[] {
  const merged = new Map<string, UpgradeCheck>();
  for (const check of preSwitch) merged.set(check.id, { ...check, phase: 'pre-switch' });
  for (const check of postSwitch) merged.set(check.id, { ...check, phase: 'post-switch' });
  return [...merged.values()];
}
export interface UpgradeOutcome {
  id: string;
  fromVersion: string;
  toVersion: string;
  fromTree: string;
  toTree: string;
  status: UpgradeStatus;
  step: UpgradeStep;
  startedAt: number;
  finishedAt: number;
  snapshot?: string;
  snapshotBytes?: number;
  checks: UpgradeCheck[];
  rollback?: string;
  error?: string;
  reportedAt?: number;
}
export function upgradeDir(dataDir: string): string {
  return join(dataDir, 'upgrade');
}
export function upgradeRequestPath(dataDir: string): string {
  return join(upgradeDir(dataDir), 'request.json');
}
export function upgradeOutcomePath(dataDir: string): string {
  return join(upgradeDir(dataDir), 'last.json');
}
export function upgradeVersionsDir(dataDir: string): string {
  return join(dataDir, 'app', 'versions');
}
export function upgradeSupervisorPidPath(dataDir: string): string {
  return join(upgradeDir(dataDir), 'supervisor.pid');
}
export function readUpgradeSupervisorPid(dataDir: string): number | undefined {
  if (!existsSync(upgradeSupervisorPidPath(dataDir))) return undefined;
  try {
    const pid = Number.parseInt(readFileSync(upgradeSupervisorPidPath(dataDir), 'utf8').trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
export function supervisorIsAlive(dataDir: string): boolean {
  const pid = readUpgradeSupervisorPid(dataDir);
  return pid !== undefined && processAlive(pid);
}
export function writeUpgradeJson(path: string, value: unknown): void {
  writeAtomicFile(path, `${JSON.stringify(value, null, 2)}\n`);
}
export function writeAtomicFile(path: string, contents: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  const fd = openSync(temp, 'w', 0o600);
  try {
    writeFileSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(temp, 0o600);
  renameSync(temp, path);
  try {
    const dir = openSync(dirname(path), 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } catch {}
}
function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
}
export function readUpgradeRequest(dataDir: string): UpgradeRequest | undefined {
  return readJson<UpgradeRequest>(upgradeRequestPath(dataDir));
}
export function readUpgradeOutcome(dataDir: string): UpgradeOutcome | undefined {
  return readJson<UpgradeOutcome>(upgradeOutcomePath(dataDir));
}
export function clearUpgradeRequest(dataDir: string): void {
  rmSync(upgradeRequestPath(dataDir), { force: true });
}
export function newUpgradeId(now: number): string {
  return `upgrade-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
export function upgradePromiseReason(id: string): string {
  return `upgrade_report:${id}`;
}
export function isUpgradePromise(reason: string): boolean {
  return reason.startsWith('upgrade_report:');
}
export function describeUpgradeOutcome(outcome: UpgradeOutcome): string {
  const versions = `${outcome.fromVersion} → ${outcome.toVersion}`;
  const failedCheck = outcome.checks.find((check) => !check.ok);
  switch (outcome.status) {
    case 'completed':
      return `升级完成：${versions}；健康门两半都过（迁移后 doctor + 召回自检；切换后 doctor 全检）。`;
    case 'rolled_back':
      return `升级未成功，已回滚到 ${outcome.fromVersion}（卡在「${outcome.step}」${failedCheck ? `：${failedCheck.detail}` : ''}）；旧版仍在服务。`;
    default:
      return `升级失败（${outcome.step}）：${outcome.error ?? '未说明原因'}；旧版状态见回滚栏「${outcome.rollback ?? '无'}」。`;
  }
}
export function readSnapshotDimension(path: string): number | undefined {
  try {
    const bytes = readFileSync(path);
    if (bytes.byteLength < 5) return undefined;
    const headerLength = bytes.readUInt32LE(0);
    const header = JSON.parse(bytes.subarray(4, 4 + headerLength).toString('utf8')) as { embeddingDimension?: number };
    return typeof header.embeddingDimension === 'number' ? header.embeddingDimension : undefined;
  } catch {
    return undefined;
  }
}
