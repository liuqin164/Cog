import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { dlopen, FFIType, ptr, type Pointer } from 'bun:ffi';

export type SandboxMode = 'ro' | 'rw';
export type SandboxBackend = 'bwrap' | 'sandbox-exec' | 'landlock';
export type SandboxNetwork = 'allow' | 'deny';
export const SANDBOX_SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc'];
export const BASH_ENV_ALLOWLIST = [
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
  'LC_NUMERIC',
  'LC_TIME',
  'LC_COLLATE',
  'LC_MONETARY',
  'TZ',
  'TERM',
  'COLORTERM',
  'NO_COLOR',
  'FORCE_COLOR',
];
export const SANDBOX_PATH = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
export function isWithin(root: string, candidate: string): boolean {
  const resolved = resolve(root);
  const child = resolve(candidate);
  return child === resolved || child.startsWith(resolved + sep);
}
export function runtimeBin(): string | undefined {
  const dir = dirname(realpathSync(process.execPath));
  return SANDBOX_SYSTEM_DIRS.some((system) => isWithin(system, dir)) ? undefined : dir;
}
export function bashEnv(sandboxed: boolean, cliConfigPath?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of BASH_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  const ownBin = sandboxed ? runtimeBin() : undefined;
  env.PATH = sandboxed ? (ownBin ? `${ownBin}:${SANDBOX_PATH}` : SANDBOX_PATH) : process.env.PATH ?? SANDBOX_PATH;
  env.HOME = sandboxed ? '/tmp' : process.env.HOME ?? '/tmp';
  env.TMPDIR = sandboxed ? '/tmp' : process.env.TMPDIR ?? '/tmp';
  env.SHELL = '/bin/bash';
  if (cliConfigPath) env.COGMEM_CONFIG = cliConfigPath;
  return env;
}
export function sandboxEnv(extra?: Record<string, string>, cliConfigPath?: string): NodeJS.ProcessEnv {
  const env = bashEnv(true, cliConfigPath);
  if (extra) for (const [key, value] of Object.entries(extra)) env[key] = value;
  return env;
}
let bwrapProbe: boolean | undefined;
let sandboxExecProbe: boolean | undefined;
function sandboxExecUsable(): boolean {
  if (sandboxExecProbe !== undefined) return sandboxExecProbe;
  sandboxExecProbe = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
  return sandboxExecProbe;
}
export function bashSandboxUsable(): boolean {
  return process.platform === 'darwin' ? sandboxExecUsable() : bwrapUsable();
}
export function bwrapUsable(): boolean {
  if (bwrapProbe !== undefined) return bwrapProbe;
  const probe = spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-net', '--', '/bin/true'], {
    timeout: 2_000,
    stdio: 'ignore',
  });
  bwrapProbe = probe.status === 0;
  return bwrapProbe;
}
const LANDLOCK_CREATE_RULESET_VERSION = 1;
const LANDLOCK_RULE_PATH_BENEATH = 1;
const O_PATH = 0o10000000;
const O_CLOEXEC = 0o2000000;
const PR_SET_NO_NEW_PRIVS = 38;
const LL_EXECUTE = 1n << 0n;
const LL_WRITE_FILE = 1n << 1n;
const LL_READ_FILE = 1n << 2n;
const LL_READ_DIR = 1n << 3n;
const LL_REMOVE_DIR = 1n << 4n;
const LL_REMOVE_FILE = 1n << 5n;
const LL_MAKE_DIR = 1n << 7n;
const LL_MAKE_REG = 1n << 8n;
const LL_MAKE_SOCK = 1n << 9n;
const LL_MAKE_FIFO = 1n << 10n;
const LL_MAKE_SYM = 1n << 12n;
const LL_REFER = 1n << 13n;
const LL_TRUNCATE = 1n << 14n;
const LL_NET_BIND_TCP = 1n << 0n;
const LL_NET_CONNECT_TCP = 1n << 1n;
interface Libc {
  symbols: {
    syscall: (a: number, b: number, c: number, d: number, e: number) => bigint;
    open: (path: Pointer, flags: number, mode: number) => number;
    close: (fd: number) => number;
    prctl: (option: number, a: number, b: number, c: number, d: number) => number;
    execve: (file: Pointer, argv: Pointer, envp: Pointer) => number;
  };
}
let libcCache: Libc | undefined;
function openLibc(): Libc {
  return dlopen('libc.so.6', {
    syscall: { args: [FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64], returns: FFIType.i64 },
    open: { args: [FFIType.ptr, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    close: { args: [FFIType.i32], returns: FFIType.i32 },
    prctl: { args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.i32 },
    execve: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  });
}
function libc() {
  if (!libcCache) libcCache = openLibc();
  return libcCache;
}
let landlockAbiCache: number | undefined;
function landlockAbi(): number {
  if (landlockAbiCache !== undefined) return landlockAbiCache;
  if (process.platform !== 'linux') {
    landlockAbiCache = 0;
    return 0;
  }
  try {
    const version = Number(libc().symbols.syscall(444, 0, 0, LANDLOCK_CREATE_RULESET_VERSION, 0));
    landlockAbiCache = version >= 1 ? version : 0;
  } catch {
    landlockAbiCache = 0;
  }
  return landlockAbiCache;
}
let backendCache: SandboxBackend | null | undefined;
export function sandboxBackend(): SandboxBackend | null {
  if (backendCache !== undefined) return backendCache;
  if (process.platform === 'darwin') backendCache = sandboxExecUsable() ? 'sandbox-exec' : null;
  else if (process.platform === 'linux') backendCache = bwrapUsable() ? 'bwrap' : landlockAbi() >= 1 ? 'landlock' : null;
  else backendCache = null;
  return backendCache;
}
export function resolveExecutable(command: string, pathEnv: string | undefined, baseDir?: string): string {
  if (command.includes('/')) {
    const path = resolve(baseDir ?? process.cwd(), command);
    if (!existsSync(path)) throw new Error(`acp_command_not_found: ${command}`);
    return realpathSync(path);
  }
  for (const dir of (pathEnv ?? SANDBOX_PATH).split(':')) {
    if (!dir) continue;
    const candidate = join(dir, command);
    try {
      if (statSync(candidate).isFile()) {
        accessSync(candidate, constants.X_OK);
        return realpathSync(candidate);
      }
    } catch {}
  }
  throw new Error(`acp_command_not_found: ${command}`);
}
function isSystemPath(path: string): boolean {
  return SANDBOX_SYSTEM_DIRS.some((dir) => isWithin(dir, path));
}
export function sandboxedCommand(
  command: string[],
  options: { workspace: string; mode: SandboxMode; env: NodeJS.ProcessEnv; dataDir?: string; backend?: SandboxBackend | null; network?: SandboxNetwork },
): { cmd: string[]; env: NodeJS.ProcessEnv } {
  const backend = options.backend === undefined ? sandboxBackend() : options.backend;
  if (!backend) throw new Error('os_sandbox_unavailable: no usable OS sandbox (bwrap, sandbox-exec, or Landlock)');
  const network = options.network ?? 'allow';
  if (!existsSync(options.workspace) || !statSync(options.workspace).isDirectory()) throw new Error(`os_sandbox_workspace_invalid: ${options.workspace}`);
  const workspace = realpathSync(options.workspace);
  if (workspace === '/') throw new Error('os_sandbox_workspace_invalid: /');
  const dataDir = options.dataDir && existsSync(options.dataDir) ? realpathSync(options.dataDir) : undefined;
  if (dataDir === workspace) throw new Error('os_sandbox_unavailable: data dir equals workspace');
  const dataInside = dataDir !== undefined && isWithin(workspace, dataDir);
  if (backend === 'landlock' && dataInside) throw new Error('os_sandbox_unavailable: data dir is inside workspace and cannot be excluded by Landlock');
  const executable = resolveExecutable(command[0]!, options.env.PATH, workspace);
  const args = command.slice(1);
  if (backend === 'bwrap') {
    const bargs = ['--die-with-parent'];
    if (network === 'deny') bargs.push('--unshare-net');
    for (const dir of SANDBOX_SYSTEM_DIRS) if (existsSync(dir)) bargs.push('--ro-bind', dir, dir);
    bargs.push('--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--remount-ro', '/tmp', '--tmpfs', '/var/tmp', '--remount-ro', '/var/tmp');
    const ownBin = runtimeBin();
    if (ownBin) bargs.push('--ro-bind', ownBin, ownBin);
    if (!isSystemPath(executable) && !(ownBin && isWithin(ownBin, executable))) bargs.push('--ro-bind', executable, executable);
    if (options.mode === 'rw') bargs.push('--bind', workspace, workspace);
    else bargs.push('--ro-bind', workspace, workspace);
    if (dataInside && dataDir) bargs.push('--tmpfs', dataDir, '--remount-ro', dataDir);
    bargs.push('--chdir', workspace, '--', executable, ...args);
    return { cmd: ['bwrap', ...bargs], env: options.env };
  }
  if (backend === 'sandbox-exec') {
    const ownBin = runtimeBin();
    const readPaths = [...SANDBOX_SYSTEM_DIRS, '/System', '/Library', '/private/etc', '/private/var/db', '/dev', workspace, ...(ownBin ? [ownBin] : [])].filter(existsSync);
    const readRules = readPaths.map((path) => `(subpath ${JSON.stringify(path)})`).join(' ');
    const writeRules = options.mode === 'rw' ? `(subpath ${JSON.stringify(workspace)}) (literal "/dev/null")` : '(literal "/dev/null")';
    const deny = dataInside && dataDir ? `(deny file-read* (subpath ${JSON.stringify(dataDir)}))(deny file-write* (subpath ${JSON.stringify(dataDir)}))` : '';
    const profile = `(version 1)(deny default)(allow process*)(allow file-read* ${readRules} (literal ${JSON.stringify(executable)}))(allow file-write* ${writeRules})${network === 'deny' ? '(deny network*)' : '(allow network*)'}${deny}`;
    return { cmd: ['/usr/bin/sandbox-exec', '-p', profile, '--', executable, ...args], env: options.env };
  }
  const wrapper = join(import.meta.dir, `sandbox${extname(import.meta.path)}`);
  return { cmd: [process.execPath, wrapper, workspace, options.mode, network, executable, ...args], env: options.env };
}
if (import.meta.main) {
  const [workspaceArg, modeArg, networkArg, command, ...args] = process.argv.slice(2);
  const fail = (message: string): never => {
    process.stderr.write(`${message}\n`);
    process.exit(126);
  };
  if (!workspaceArg || (modeArg !== 'ro' && modeArg !== 'rw') || (networkArg !== 'allow' && networkArg !== 'deny') || !command) fail('os_sandbox_landlock_invalid_args');
  const abi = landlockAbi();
  if (abi < 1) fail('os_sandbox_unavailable: landlock');
  if (networkArg === 'deny' && abi < 4) fail('os_sandbox_network_unavailable: landlock');
  const workspace = realpathSync(workspaceArg);
  process.chdir(workspace);
  const lib = libc();
  const handled = LL_EXECUTE | LL_WRITE_FILE | LL_READ_FILE | LL_READ_DIR | LL_REMOVE_DIR | LL_REMOVE_FILE | LL_MAKE_DIR | LL_MAKE_REG | LL_MAKE_SOCK | LL_MAKE_FIFO | LL_MAKE_SYM | (abi >= 2 ? LL_REFER : 0n) | (abi >= 3 ? LL_TRUNCATE : 0n);
  const attr = new BigUint64Array(abi >= 4 ? 2 : 1);
  attr[0] = handled;
  if (abi >= 4) attr[1] = networkArg === 'deny' ? LL_NET_BIND_TCP | LL_NET_CONNECT_TCP : 0n;
  const ruleset = Number(lib.symbols.syscall(444, ptr(attr), attr.byteLength, 0, 0));
  if (ruleset < 0) fail('os_sandbox_landlock_ruleset_failed');
  const allow = (path: string, access: bigint, required = false): void => {
    const fd = Number(lib.symbols.open(ptr(Buffer.from(`${path}\0`)), O_PATH | O_CLOEXEC, 0));
    if (fd < 0) {
      if (required) fail(`os_sandbox_landlock_open_failed: ${path}`);
      return;
    }
    const buf = new ArrayBuffer(12);
    const view = new DataView(buf);
    view.setBigUint64(0, access, true);
    view.setInt32(8, fd, true);
    const rc = Number(lib.symbols.syscall(445, ruleset, LANDLOCK_RULE_PATH_BENEATH, ptr(buf), 0));
    lib.symbols.close(fd);
    if (rc !== 0) fail(`os_sandbox_landlock_rule_failed: ${path}`);
  };
  const ro = LL_EXECUTE | LL_READ_FILE | LL_READ_DIR;
  const rw = ro | LL_WRITE_FILE | LL_REMOVE_DIR | LL_REMOVE_FILE | LL_MAKE_DIR | LL_MAKE_REG | LL_MAKE_SOCK | LL_MAKE_FIFO | LL_MAKE_SYM | (abi >= 2 ? LL_REFER : 0n) | (abi >= 3 ? LL_TRUNCATE : 0n);
  for (const dir of [...SANDBOX_SYSTEM_DIRS, '/proc', '/dev']) if (existsSync(dir)) allow(dir, ro);
  for (const file of ['/dev/null', '/dev/zero', '/dev/urandom', '/dev/random']) if (existsSync(file)) allow(file, LL_READ_FILE | LL_WRITE_FILE);
  const ownBin = runtimeBin();
  if (ownBin) allow(ownBin, ro);
  if (!isSystemPath(command) && !(ownBin && isWithin(ownBin, command))) allow(command, LL_EXECUTE | LL_READ_FILE, true);
  allow(workspace, modeArg === 'rw' ? rw : ro, true);
  let parent = dirname(workspace);
  while (parent !== '/' && parent !== '.') {
    if (!isSystemPath(parent) && !(ownBin && isWithin(ownBin, parent))) allow(parent, LL_READ_DIR);
    parent = dirname(parent);
  }
  if (lib.symbols.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) !== 0) fail('os_sandbox_landlock_no_new_privs_failed');
  if (Number(lib.symbols.syscall(446, ruleset, 0, 0, 0)) !== 0) fail('os_sandbox_landlock_restrict_failed');
  lib.symbols.close(ruleset);
  const buffers = [command, ...args].map((value) => Buffer.from(`${value}\0`));
  const argv = new BigUint64Array(buffers.length + 1);
  buffers.forEach((buffer, index) => {
    argv[index] = BigInt(ptr(buffer));
  });
  const envBuffers = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined).map(([key, value]) => Buffer.from(`${key}=${value}\0`));
  const envp = new BigUint64Array(envBuffers.length + 1);
  envBuffers.forEach((buffer, index) => {
    envp[index] = BigInt(ptr(buffer));
  });
  lib.symbols.execve(ptr(buffers[0]!), ptr(argv), ptr(envp));
  fail(`os_sandbox_landlock_exec_failed: ${command}`);
}
