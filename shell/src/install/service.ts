import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { cliEntry } from './layout.ts';
export type Platform = 'linux' | 'darwin';
export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}
export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}
export type Runner = (command: string, args: string[], options?: RunOptions) => Promise<CommandResult>;
export function defaultRunner(): Runner {
  return (command, args, options = {}) =>
    new Promise<CommandResult>((resolvePromise) => {
      const child = spawn(command, args, {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
      child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
      const timer = options.timeoutMs ? setTimeout(() => child.kill('SIGKILL'), options.timeoutMs) : undefined;
      child.on('error', (error) => {
        if (timer) clearTimeout(timer);
        resolvePromise({ code: 127, stdout, stderr: `${stderr}${error.message}` });
      });
      child.on('close', (code) => {
        if (timer) clearTimeout(timer);
        resolvePromise({ code: code ?? 1, stdout, stderr });
      });
    });
}
export const COMPANION_MEMORY_HIGH = '1536M';
export const COMPANION_MEMORY_MAX = '2048M';
export interface ServiceSpec {
  serviceName: string;
  bunPath: string;
  shellDir: string;
  dataDir: string;
  workspaceRoot: string;
  projectId: string;
  agentId: string;
  httpPort: number;
  envFile: string;
  logFile: string;
  homeDir: string;
  env: Record<string, string>;
}
export function launchdLabel(serviceName: string): string {
  return `com.cogmem.${serviceName.replace(/^cogmem-?/, '') || 'companion'}`;
}
function quote(value: string): string {
  return /[^A-Za-z0-9_@%+=:,./-]/u.test(value) ? `"${value.replace(/(["\\$])/gu, '\\$1')}"` : value;
}
export function residentArgs(spec: ServiceSpec): string[] {
  return [
    spec.bunPath,
    'run',
    cliEntry(spec.shellDir),
    'start',
    '--attach',
    '--no-terminal',
    '--data', spec.dataDir,
    '--workspace', spec.workspaceRoot,
    '--project', spec.projectId,
    '--agent', spec.agentId,
    '--http-port', String(spec.httpPort),
  ];
}
export function systemdUnitPath(spec: ServiceSpec): string {
  return join(spec.homeDir, '.config', 'systemd', 'user', `${spec.serviceName}.service`);
}
export function launchdPlistPath(spec: ServiceSpec): string {
  return join(spec.homeDir, 'Library', 'LaunchAgents', `${launchdLabel(spec.serviceName)}.plist`);
}
export function servicePath(spec: ServiceSpec, platform: Platform): string {
  return platform === 'linux' ? systemdUnitPath(spec) : launchdPlistPath(spec);
}
export function renderSystemdUnit(spec: ServiceSpec): string {
  return [
    '[Unit]',
    'Description=Cogmem companion (resident, user service)',
    'Documentation=https://github.com/liuqin164/Cog',
    'After=network.target',
    'StartLimitIntervalSec=300',
    'StartLimitBurst=5',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${residentArgs(spec).map(quote).join(' ')}`,
    `EnvironmentFile=${quote(spec.envFile)}`,
    `WorkingDirectory=${quote(spec.workspaceRoot)}`,
    'Restart=always',
    'RestartSec=3',
    `MemoryHigh=${COMPANION_MEMORY_HIGH}`,
    `MemoryMax=${COMPANION_MEMORY_MAX}`,
    'NoNewPrivileges=true',
    'PrivateTmp=true',
    'ProtectSystem=strict',
    'ProtectHome=read-only',
    `ReadWritePaths=${[spec.workspaceRoot, spec.dataDir].map(quote).join(' ')}`,
    'RestrictSUIDSGID=true',
    'LockPersonality=true',
    'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK',
    'StandardOutput=append:' + spec.logFile,
    'StandardError=append:' + spec.logFile,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}
function xmlEscape(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}
export function renderLaunchdPlist(spec: ServiceSpec): string {
  const args = residentArgs(spec).map((arg) => `    <string>${xmlEscape(arg)}</string>`).join('\n');
  const env = Object.entries(spec.env)
    .flatMap(([key, value]) => [`    <key>${xmlEscape(key)}</key>`, `    <string>${xmlEscape(value)}</string>`])
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(launchdLabel(spec.serviceName))}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    args,
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    env,
    '  </dict>',
    '  <key>WorkingDirectory</key>',
    `  <string>${xmlEscape(spec.workspaceRoot)}</string>`,
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(spec.logFile)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(spec.logFile)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}
export interface ServiceHandle {
  platform: Platform;
  spec: ServiceSpec;
}
async function must(run: Runner, command: string, args: string[]): Promise<CommandResult> {
  const result = await run(command, args);
  if (result.code !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.code}): ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result;
}
export async function installService(run: Runner, spec: ServiceSpec, platform: Platform): Promise<{ path: string; autostart: string }> {
  const path = servicePath(spec, platform);
  mkdirSync(dirname(path), { recursive: true });
  if (platform === 'linux') {
    writeFileSync(path, renderSystemdUnit(spec), { mode: 0o644 });
    await must(run, 'systemctl', ['--user', 'daemon-reload']);
    await must(run, 'systemctl', ['--user', 'enable', '--now', `${spec.serviceName}.service`]);
    return { path, autostart: 'WantedBy=default.target（用户登录即起；无人登录也在跑需要 loginctl enable-linger）' };
  }
  writeFileSync(path, renderLaunchdPlist(spec), { mode: 0o600 });
  chmodSync(path, 0o600);
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  await run('launchctl', ['bootout', `gui/${uid}/${launchdLabel(spec.serviceName)}`]);
  await must(run, 'launchctl', ['bootstrap', `gui/${uid}`, path]);
  return { path, autostart: 'RunAtLoad=true + KeepAlive=true（登录即起，退出自动拉起）' };
}
export async function restartService(run: Runner, spec: ServiceSpec, platform: Platform): Promise<void> {
  if (platform === 'linux') {
    await must(run, 'systemctl', ['--user', 'restart', `${spec.serviceName}.service`]);
    return;
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  await must(run, 'launchctl', ['kickstart', '-k', `gui/${uid}/${launchdLabel(spec.serviceName)}`]);
}
export async function serviceStatus(run: Runner, spec: ServiceSpec, platform: Platform): Promise<string> {
  if (platform === 'linux') {
    const result = await run('systemctl', ['--user', 'is-active', `${spec.serviceName}.service`]);
    return result.stdout.trim() || (result.code === 0 ? 'active' : 'inactive');
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  const result = await run('launchctl', ['print', `gui/${uid}/${launchdLabel(spec.serviceName)}`]);
  return result.code === 0 ? 'loaded' : 'missing';
}
export async function uninstallService(run: Runner, spec: ServiceSpec, platform: Platform): Promise<void> {
  const path = servicePath(spec, platform);
  if (platform === 'linux') {
    await run('systemctl', ['--user', 'disable', '--now', `${spec.serviceName}.service`]);
    rmSync(path, { force: true });
    await run('systemctl', ['--user', 'daemon-reload']);
    return;
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  await run('launchctl', ['bootout', `gui/${uid}/${launchdLabel(spec.serviceName)}`]);
  rmSync(path, { force: true });
}
