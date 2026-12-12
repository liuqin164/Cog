import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { residentArgs, servicePath, type Platform, type ServiceSpec } from '../install/service.ts';
import { parseEnvFile } from '../install/installer.ts';
import { isInstalledShell, supervisorEntry } from '../install/layout.ts';
import type { UpgradeRequest } from './records.ts';
export function treeOfThisProcess(): string {
  return resolve(fileURLToPath(new URL('../../..', import.meta.url)));
}
export function shellDirOfTree(tree: string): string {
  return existsSync(join(tree, 'shell', 'src', 'cli.ts')) ? join(tree, 'shell') : tree;
}
export function looksLikeCogTree(tree: string): boolean {
  const source = existsSync(join(tree, 'shell', 'src', 'cli.ts')) && existsSync(join(tree, 'src', 'public.ts'));
  const installed = isInstalledShell(tree) && existsSync(join(tree, 'dist', 'public.js'));
  return source || installed;
}
export function readTreeVersion(tree: string): string {
  for (const path of [join(tree, 'package.json'), join(tree, 'shell', 'package.json')]) {
    try {
      const manifest = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown };
      if (typeof manifest.version === 'string' && manifest.version !== '') return manifest.version;
    } catch {
    }
  }
  return 'unknown';
}
export interface InstallStateRecord {
  done?: string[];
  failedAt?: string;
  pid?: number;
  choices?: {
    dataDir?: string;
    workspaceRoot?: string;
    projectId?: string;
    agentId?: string;
    httpPort?: number;
    serviceName?: string;
    platform?: string;
    timeZone?: string;
  };
}
export function readInstallState(dataDir: string): InstallStateRecord | undefined {
  try {
    return JSON.parse(readFileSync(join(dataDir, 'install.json'), 'utf8')) as InstallStateRecord;
  } catch {
    return undefined;
  }
}
export function serviceSpecFromRequest(request: UpgradeRequest, shellDir: string): ServiceSpec {
  return {
    serviceName: request.serviceName,
    bunPath: request.bunPath,
    shellDir,
    dataDir: request.dataDir,
    workspaceRoot: request.workspaceRoot,
    projectId: request.projectId,
    agentId: request.agentId,
    httpPort: request.httpPort,
    envFile: request.envFile,
    logFile: request.logFile,
    homeDir: request.homeDir,
    env: parseEnvFile(request.envFile),
  };
}
export function serviceUnitPathFor(request: UpgradeRequest, tree: string): string | undefined {
  if (request.serviceName === '') return undefined;
  if (request.platform !== 'linux' && request.platform !== 'darwin') return undefined;
  return servicePath(serviceSpecFromRequest(request, tree), request.platform as Platform);
}
export function serviceFileExists(request: UpgradeRequest): boolean {
  const path = serviceUnitPathFor(request, request.fromTree);
  return path !== undefined && existsSync(path);
}
export function supervisorEntryPath(tree: string): string {
  return supervisorEntry(shellDirOfTree(tree));
}
export function residentArgsFor(request: UpgradeRequest, shellDir: string): string[] {
  return residentArgs(serviceSpecFromRequest(request, shellDir));
}
