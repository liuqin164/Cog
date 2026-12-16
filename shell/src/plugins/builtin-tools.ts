import { spawn, spawnSync } from 'node:child_process';
import { lookup as dnsLookup } from 'node:dns/promises';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { occasionMaterialOf, occasionVisibility, type MemoryEvent, type MemoryKernel, type Occasion } from 'cogmem';
import { maskCredentialValues, type CredentialMask } from '../credentials.ts';
import type { TraceLog } from '../trace.ts';
import { ensureWorkspaceDirectory } from '../workspace.ts';
import type { NativePlugin, ToolDefinition, ToolOutcome } from './host.ts';
import { fetchPinned, validateRemoteUrl, type LookupAddress } from './web.ts';
const MAX_READ_BYTES = 256 * 1024;
const MAX_HTTP_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 50 * 1024;
const MAX_OUTPUT_LINES = 2000;
const BASH_TIMEOUT_MS = 30_000;
const MAX_BASH_TIMEOUT_MS = 2_147_483_647;
const BASH_OUTPUT_DIR = '.cogmem-shell/bash-output';
const HTTP_TIMEOUT_MS = 30_000;
const CREDENTIAL_PLACEHOLDER = /\{\{([a-z][a-z0-9_]*)\}\}/gu;
export interface BuiltinToolsConfig {
  workspaceRoot: string;
  dataDir?: string;
  cliConfigPath?: string;
  trace?: TraceLog;
  kernel?: MemoryKernel;
  projectId?: string; occasion?: () => Occasion;
  onMemoryRead?: (eventId: string) => void;
  credentials?: {
    use(ref: string, caller: string, options?: { toolCallId?: string; url?: string }): Record<string, string>;
    masksFor?(toolCallId: string): CredentialMask[];
    forgetMasks?(toolCallId: string): void;
  };
  http?: {
    lookup?: (hostname: string) => Promise<LookupAddress[]>;
    fetch?: (input: string | URL, init?: RequestInit, pin?: LookupAddress) => Promise<Response>;
    allowLoopback?: boolean;
  };
}
function realPath(path: string): string | undefined {
  let current = path;
  const tail: string[] = [];
  for (;;) {
    try {
      lstatSync(current);
      break;
    } catch {
      const parent = dirname(current);
      if (parent === current) break;
      tail.unshift(basename(current));
      current = parent;
    }
  }
  let real: string;
  try {
    real = realpathSync(current);
  } catch {
    return undefined;
  }
  return resolve(real, ...tail);
}
function inside(root: string, candidate: string): string {
  const real = realPath(resolve(root, candidate));
  const realRoot = realPath(resolve(root));
  if (real === undefined || realRoot === undefined || (real !== realRoot && !real.startsWith(realRoot + sep))) {
    throw new Error(`path_outside_workspace: ${candidate}`);
  }
  return real;
}
export function insideWorkspace(root: string, candidate: string, dataDir?: string): string {
  const real = inside(root, candidate);
  if (dataDir) {
    const data = realPath(resolve(dataDir));
    if (data !== undefined && (real === data || real.startsWith(data + sep))) {
      throw new Error(`path_in_data_dir: ${candidate}`);
    }
  }
  return real;
}
const MEMORY_PATH_PREFIX = 'mem:';
function memoryEventId(path: string): string | undefined {
  if (!path.startsWith(MEMORY_PATH_PREFIX)) return undefined;
  const eventId = path.slice(MEMORY_PATH_PREFIX.length);
  if (eventId === '') throw new Error('invalid_memory_path: expected mem:<eventId>');
  return eventId;
}
function memoryEventText(event: MemoryEvent): string {
  const payload = event.payload as { text?: unknown; output?: unknown; title?: unknown };
  if (typeof payload.text === 'string') return payload.text;
  if (typeof payload.output === 'string') return payload.output;
  if (typeof payload.title === 'string') return payload.title;
  return JSON.stringify(event.payload);
}
function refuseMemoryWrite(path: string, tool: 'write' | 'edit', trace?: TraceLog): void {
  if (!path.startsWith(MEMORY_PATH_PREFIX)) return;
  trace?.append('memory_path_write_refused', { tool, path });
  throw new Error(`read_only_memory_path: ${path} is a ledger event; read it with read mem:<eventId>`);
}
let bwrapProbe: boolean | undefined;
let sandboxExecProbe: boolean | undefined;
export function sandboxExecUsable(): boolean { if (sandboxExecProbe !== undefined) return sandboxExecProbe; sandboxExecProbe = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec'); return sandboxExecProbe; }
export function bashSandboxUsable(): boolean { return process.platform === 'darwin' ? sandboxExecUsable() : bwrapUsable(); }
export function bwrapUsable(): boolean {
  if (bwrapProbe !== undefined) return bwrapProbe;
  const probe = spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-net', '--', '/bin/true'], {
    timeout: 2_000,
    stdio: 'ignore',
  });
  bwrapProbe = probe.status === 0;
  return bwrapProbe;
}
const SANDBOX_SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc'];
const BASH_ENV_ALLOWLIST = [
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
const SANDBOX_PATH = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
function isWithin(root: string, candidate: string): boolean {
  const resolved = resolve(root);
  const child = resolve(candidate);
  return child === resolved || child.startsWith(resolved + sep);
}
function runtimeBin(): string | undefined {
  const dir = dirname(realpathSync(process.execPath));
  return SANDBOX_SYSTEM_DIRS.some((system) => isWithin(system, dir)) ? undefined : dir;
}
function bashEnv(sandboxed: boolean, cliConfigPath?: string): NodeJS.ProcessEnv {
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
function sandboxArgs(workspaceRoot: string, dataDir: string, command: string): string[] {
  if (process.platform === 'darwin') { const workspace = realpathSync(workspaceRoot); const data = realpathSync(dataDir); const profile = `(version 1)(deny default)(allow process*)(allow file-read*)(allow file-write* (subpath "${workspace}") (subpath "${data}") (subpath "/tmp") (subpath "/private/tmp"))(allow network*)`; return ['-p', profile, '--', '/bin/bash', '-lc', command]; }
  const workspace = realpathSync(workspaceRoot);
  const data = realpathSync(dataDir);
  const args = ['--die-with-parent', '--unshare-net'];
  for (const dir of SANDBOX_SYSTEM_DIRS) {
    if (existsSync(dir)) args.push('--ro-bind', dir, dir);
  }
  args.push('--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--tmpfs', '/var/tmp');
  if (data !== workspace && isWithin(workspace, data)) {
    args.push('--bind', workspace, workspace, '--tmpfs', data, '--remount-ro', data);
  } else if (data !== workspace) {
    args.push('--tmpfs', data, '--bind', workspace, workspace, '--remount-ro', data);
  } else {
    args.push('--bind', workspace, workspace);
  }
  const ownBin = runtimeBin();
  if (ownBin) args.push('--ro-bind', ownBin, ownBin);
  args.push('--chdir', workspace, '--', '/bin/bash', '-lc', command);
  return args;
}
const SANDBOX_DENIAL = /read-only file system|attempt to write a readonly database|sqlite_readonly|unable to open database file|Operation not permitted/i;
function asString(args: unknown, key: string, required = true): string {
  const value = (args as Record<string, unknown> | undefined)?.[key];
  if (typeof value !== 'string' || (required && value.length === 0)) throw new Error(`invalid_arguments: "${key}" must be a non-empty string`);
  return value;
}
function resolveBashTimeoutMs(args: unknown): number {
  const raw = (args as Record<string, unknown> | undefined)?.['timeout'];
  if (raw === undefined) return BASH_TIMEOUT_MS;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) throw new Error('invalid_arguments: "timeout" must be a finite number of seconds');
  const timeoutMs = raw * 1000;
  if (timeoutMs > MAX_BASH_TIMEOUT_MS) throw new Error(`invalid_arguments: "timeout" maximum is ${MAX_BASH_TIMEOUT_MS / 1000} seconds`);
  return timeoutMs;
}
function injectCredentialFields(value: string, fields: Record<string, string>): string {
  return value.replace(CREDENTIAL_PLACEHOLDER, (_match, name: string) => {
    const field = fields[name];
    if (field === undefined) throw new Error(`credential_field_missing: ${name}`);
    return field;
  });
}
function credentialHeaders(args: unknown): Record<string, string> {
  const raw = (args as Record<string, unknown> | undefined)?.['headers'];
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('invalid_arguments: "headers" must be an object of strings');
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== 'string') throw new Error(`invalid_arguments: header "${name}" must be a string`);
    headers[name] = value;
  }
  return headers;
}
function httpMethod(args: unknown): string {
  const raw = (args as Record<string, unknown> | undefined)?.['method'];
  if (raw === undefined) return 'GET';
  if (typeof raw !== 'string' || !/^[A-Za-z]+$/u.test(raw)) throw new Error('invalid_arguments: "method" must be an HTTP method name');
  return raw.toUpperCase();
}
function httpBody(args: unknown): string | undefined {
  const raw = (args as Record<string, unknown> | undefined)?.['body'];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') throw new Error('invalid_arguments: "body" must be a string');
  return raw;
}
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}
function headBytes(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString('utf8');
}
function tailBytes(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8');
  let start = buffer.length - maxBytes;
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1;
  return buffer.subarray(start).toString('utf8');
}
async function readCappedBody(response: Response, limit: number): Promise<{ text: string; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { text: '', truncated: false };
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    bytes += value.byteLength;
    if (bytes < limit) continue;
    truncated = bytes > limit || !(await reader.read()).done;
    break;
  }
  if (truncated) await reader.cancel();
  const buffer = Buffer.concat(chunks);
  let end = Math.min(buffer.length, limit);
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return { text: buffer.subarray(0, end).toString('utf8'), truncated };
}
export function readMemoryEvent(
  eventId: string,
  kernel: MemoryKernel | undefined,
  trace?: TraceLog,
  onRead?: (eventId: string) => void,
  scope?: { projectId?: string; occasion?: Occasion },
): string {
  if (!kernel) throw new Error('memory_unavailable: this shell has no kernel attached');
  const event = kernel.getEventContext(eventId, { before: 0, after: 0 })?.event;
  if (!event) {
    throw new Error(`memory_event_not_found: no ledger event ${eventId}; use a mem:<eventId> key from a recall anchor or session digest`);
  }
  if (scope?.projectId && event.projectId !== scope.projectId) {
    throw new Error(`memory_event_out_of_scope: event ${eventId} belongs to project ${event.projectId}`);
  }
  if ((event.payload as { metadata?: { memoryExcluded?: unknown } })?.metadata?.memoryExcluded === true) throw new Error('memory_event_excluded: 主人要求不要记住这条内容，原内容已屏蔽；如需恢复请明确说“记回来”。');
  const text = memoryEventText(event);
  if (scope?.occasion && scope.occasion !== 'private') {
    const classification = kernel.surfacing.classify({ projectId: event.projectId ?? scope.projectId ?? '', eventIds: [event.eventId], text, ...(event.rawEventType ? { sourceType: event.rawEventType } : {}) });
    const decision = occasionVisibility(scope.occasion, classification.tier, occasionMaterialOf([event]));
    if (!decision.allowed) throw new Error(`memory_event_withheld: ${decision.reason ?? 'occasion_private_tier'}`);
  }
  onRead?.(eventId);
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= MAX_READ_BYTES) return text;
  trace?.append('memory_read_truncated', { eventId, bytes, cap: MAX_READ_BYTES });
  return `${headBytes(text, MAX_READ_BYTES)}\n\n[memory event truncated: showing ${formatSize(MAX_READ_BYTES)} of ${formatSize(bytes)}]`;
}
function capBashOutput(fullText: string, workspaceRoot: string): string {
  const lines = (fullText.endsWith('\n') ? fullText.slice(0, -1) : fullText).split('\n');
  const totalLines = lines.length;
  if (totalLines <= MAX_OUTPUT_LINES && Buffer.byteLength(fullText, 'utf8') <= MAX_OUTPUT_BYTES) return fullText;
  const visible: string[] = [];
  let bytes = 0;
  let partial = false;
  let truncatedByBytes = false;
  for (let index = lines.length - 1; index >= 0 && visible.length < MAX_OUTPUT_LINES; index -= 1) {
    const line = lines[index];
    const lineBytes = Buffer.byteLength(line, 'utf8') + (visible.length > 0 ? 1 : 0);
    if (bytes + lineBytes > MAX_OUTPUT_BYTES) {
      truncatedByBytes = true;
      if (visible.length === 0) {
        visible.unshift(tailBytes(line, MAX_OUTPUT_BYTES));
        bytes = Buffer.byteLength(visible[0], 'utf8');
        partial = true;
      }
      break;
    }
    visible.unshift(line);
    bytes += lineBytes;
  }
  const shown = visible.join('\n');
  const limit = truncatedByBytes ? ` (${formatSize(MAX_OUTPUT_BYTES)} limit)` : '';
  const full = join(workspaceRoot, BASH_OUTPUT_DIR, `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.log`);
  let pointer: string;
  try {
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, fullText, 'utf8');
    pointer = relative(workspaceRoot, full);
  } catch (error) {
    return `${shown}\n\n[output truncated${limit}; full output could not be written: ${error instanceof Error ? error.message : String(error)}]`;
  }
  if (partial) return `${shown}\n\n[showing the last ${formatSize(bytes)} of line ${totalLines}; full output: ${pointer}]`;
  const startLine = totalLines - visible.length + 1;
  return `${shown}\n\n[showing lines ${startLine}-${totalLines} of ${totalLines}${limit}; full output: ${pointer}]`;
}
function definitions(
  workspaceRoot: string,
  dataDir: string | undefined,
  sandboxed: boolean,
  ledger: { kernel?: MemoryKernel; trace?: TraceLog; onMemoryRead?: (eventId: string) => void },
  cliConfigPath?: string,
  credentials?: BuiltinToolsConfig['credentials'],
  scope?: { projectId?: string; occasion?: () => Occasion },
  http: BuiltinToolsConfig['http'] = {},
): ToolDefinition[] {
  const sandbox = sandboxed && dataDir !== undefined ? { dataDir, trace: ledger.trace } : undefined;
  const offNote = dataDir !== undefined && !sandboxed
    ? '[sandbox: off] bwrap is unavailable: this command ran without isolation (filesystem and network are shared)'
    : undefined;
  return [
    {
      name: 'read',
      description: 'Read a UTF-8 text file inside the workspace, or a ledger event by mem:<eventId>. Output is capped at 256 KiB.',
      replay: 'safe',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute({ args }) {
        const requested = asString(args, 'path');
        const eventId = memoryEventId(requested);
        if (eventId !== undefined) {
          const occasion = scope?.occasion?.();
          return readMemoryEvent(eventId, ledger.kernel, ledger.trace, ledger.onMemoryRead, { projectId: scope?.projectId, ...(occasion ? { occasion } : {}) });
        }
        const path = insideWorkspace(workspaceRoot, requested, dataDir);
        const size = statSync(path).size;
        if (size > MAX_READ_BYTES) throw new Error(`file_too_large: ${size} bytes (cap ${MAX_READ_BYTES})`);
        return readFileSync(path, 'utf8');
      },
    },
    {
      name: 'write',
      description: 'Write a UTF-8 text file inside the workspace, creating parent directories.',
      replay: 'never',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
      execute({ args }) {
        const requested = asString(args, 'path');
        refuseMemoryWrite(requested, 'write', ledger.trace);
        const path = insideWorkspace(workspaceRoot, requested, dataDir);
        const content = asString(args, 'content', false);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content, 'utf8');
        return `wrote ${Buffer.byteLength(content)} bytes to ${path}`;
      },
    },
    {
      name: 'edit',
      description: 'Replace exactly one occurrence of old_string with new_string in a workspace file. Fails loud when it does not match exactly once.',
      replay: 'never',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } },
        required: ['path', 'old_string', 'new_string'],
      },
      execute({ args }) {
        const requested = asString(args, 'path');
        refuseMemoryWrite(requested, 'edit', ledger.trace);
        const path = insideWorkspace(workspaceRoot, requested, dataDir);
        const oldString = asString(args, 'old_string');
        const newString = asString(args, 'new_string', false);
        const original = readFileSync(path, 'utf8');
        const matches = original.split(oldString).length - 1;
        if (matches !== 1) throw new Error(`edit_not_unique: old_string occurs ${matches} times in ${path}`);
        writeFileSync(path, original.replace(oldString, () => newString), 'utf8');
        return `edited ${path}`;
      },
    },
    {
      name: 'bash',
      replay: 'never',
      description: 'Run a bash command in the workspace, 30s timeout by default. It runs with no network access and sees only system directories and the workspace: the shell data directory and the operator home are not mounted, and only a small variable allowlist reaches the child. stdout/stderr are combined; the last 2000 lines or 50 KiB (whichever is hit first) are returned, and the full text is written under .cogmem-shell/bash-output/ and named in the result. A non-zero exit is an error. The optional `timeout` is in seconds. Credentials are never passed to bash; use http_request.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          timeout: { type: 'number' },
        },
        required: ['command'],
      },
      execute({ args, signal }) {
        ensureWorkspaceDirectory(workspaceRoot);
        if (args !== undefined && args !== null && typeof args === 'object' && 'credential' in args) {
          throw new Error('credential_not_supported: bash no longer takes a credential; use http_request with credentialRef');
        }
        const command = asString(args, 'command');
        const timeoutMs = resolveBashTimeoutMs(args);
        const env = bashEnv(sandbox !== undefined, cliConfigPath);
        return new Promise<ToolOutcome>((resolvePromise, rejectPromise) => {
          const child = sandbox
            ? spawn(process.platform === 'darwin' ? 'sandbox-exec' : 'bwrap', sandboxArgs(workspaceRoot, sandbox.dataDir, command), { cwd: workspaceRoot, signal, stdio: ['ignore', 'pipe', 'pipe'], env })
            : spawn('/bin/bash', ['-lc', command], { cwd: workspaceRoot, signal, stdio: ['ignore', 'pipe', 'pipe'], env });
          let output = '';
          let settled = false;
          let timer: ReturnType<typeof setTimeout>;
          const settle = (note: string | undefined, isError: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (sandbox && SANDBOX_DENIAL.test(output)) {
              sandbox.trace?.append('bash_sandbox_denied', {
                command: command.length > 240 ? `${command.slice(0, 240)}…` : command,
                dataDir: sandbox.dataDir,
              });
            }
            const capped = capBashOutput(output, workspaceRoot);
            const parts = [capped];
            if (note) parts.push(note);
            if (offNote) parts.push(offNote);
            resolvePromise({ output: parts.join('\n\n'), isError });
          };
          timer = setTimeout(() => {
            child.kill('SIGKILL');
            settle(`Command timed out after ${timeoutMs / 1000} seconds`, true);
          }, timeoutMs);
          const stdoutDecoder = new StringDecoder('utf8');
          const stderrDecoder = new StringDecoder('utf8');
          child.stdout.on('data', (chunk: Buffer) => {
            output += stdoutDecoder.write(chunk);
          });
          child.stderr.on('data', (chunk: Buffer) => {
            output += stderrDecoder.write(chunk);
          });
          child.stdout.on('end', () => {
            output += stdoutDecoder.end();
          });
          child.stderr.on('end', () => {
            output += stderrDecoder.end();
          });
          child.on('error', (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            sandbox?.trace?.append('bash_sandbox_failed', { message: error.message });
            rejectPromise(new Error(error.message));
          });
          child.on('close', (code) => {
            if (code === null) settle('Command terminated without an exit code', true);
            else if (code === 0) settle(undefined, false);
            else settle(`Command exited with code ${code}`, true);
          });
        });
      },
    },
    {
      name: 'http_request',
      replay: 'never',
      description: 'Send one HTTP request from the host with a stored credential. Pass the reference returned by request_credential as credentialRef. The request only goes to an origin the owner registered for that credential; loopback, private, link-local and reserved destinations are refused. Header values may contain {{field}} placeholders; the host replaces each with that credential field before sending, so the value never enters the conversation. Returns "HTTP <status>" and the response body streamed up to 1 MiB, with any echo of a credential value masked and a truncation note when the body is longer. Redirects are refused.',
      parameters: {
        type: 'object',
        properties: {
          credentialRef: { type: 'string' },
          url: { type: 'string' },
          method: { type: 'string' },
          headers: { type: 'object', additionalProperties: { type: 'string' } },
          body: { type: 'string' },
        },
        required: ['credentialRef', 'url'],
      },
      async execute({ toolCallId, args, signal }) {
        const input = args;
        const ref = asString(input, 'credentialRef');
        const url = asString(input, 'url');
        if (!credentials) throw new Error('credential_unavailable: this shell has no credential service');
        const target = await validateRemoteUrl(url, {
          lookup: http.lookup ?? ((hostname: string) => dnsLookup(hostname, { all: true })),
          allowLoopback: http.allowLoopback === true,
        });
        const values = credentials.use(ref, 'http_request', { url: target.url.href, toolCallId });
        const masks = credentials.masksFor?.(toolCallId) ?? [];
        const mask = (text: string): string => {
          const result = maskCredentialValues(text, masks, ledger.trace);
          if (result.hits > 0) {
            ledger.trace?.append('credential_value_masked', {
              tool: 'http_request',
              ref,
              fields: result.fields,
              replacements: result.hits,
            });
          }
          return result.text;
        };
        try {
          const headers = Object.fromEntries(
            Object.entries(credentialHeaders(input)).map(([name, value]) => [name, injectCredentialFields(value, values)]),
          );
          const method = httpMethod(input);
          const body = httpBody(input);
          const signals = [AbortSignal.timeout(HTTP_TIMEOUT_MS)];
          if (signal) signals.push(signal);
          const send = http.fetch ?? ((target: string | URL, init: RequestInit, pin?: LookupAddress) => (pin ? fetchPinned(target, init, pin) : fetch(target, init)));
          const response = await send(target.url, {
            method,
            headers,
            ...(body !== undefined ? { body } : {}),
            redirect: 'error',
            signal: AbortSignal.any(signals),
          }, target.pin);
          const received = await readCappedBody(response, MAX_HTTP_BYTES);
          const text = mask(received.text);
          const bytes = Buffer.byteLength(text, 'utf8');
          const shown = !received.truncated && bytes <= MAX_HTTP_BYTES
            ? text
            : `${headBytes(text, MAX_HTTP_BYTES)}\n\n[response body truncated: showing the first ${formatSize(MAX_HTTP_BYTES)}]`;
          return { output: `HTTP ${response.status} ${response.statusText}\n\n${shown}`, isError: false };
        } catch (error) {
          throw new Error(mask(error instanceof Error ? error.message : String(error)));
        } finally {
          credentials.forgetMasks?.(toolCallId);
        }
      },
    },
  ];
}
export function builtinToolsPlugin(): NativePlugin {
  return {
    name: 'builtin-tools',
    provide: ['builtinTools'],
    apply(ctx, config) {
      const { workspaceRoot, dataDir, cliConfigPath, trace, kernel, projectId, occasion, onMemoryRead, credentials, http } = config as BuiltinToolsConfig;
      const sandboxed = dataDir !== undefined && bashSandboxUsable();
      if (dataDir !== undefined && !sandboxed) trace?.append('bash_sandbox_unavailable', { dataDir, reason: process.platform === 'darwin' ? 'sandbox_exec_not_usable' : 'bwrap_not_usable' });
      if (sandboxed) trace?.append('bash_sandbox_network', { network: 'unshared' });
      for (const definition of definitions(workspaceRoot, dataDir, sandboxed, { kernel, trace, onMemoryRead }, cliConfigPath, credentials, { projectId, occasion }, http)) {
        ctx.registerTool(definition, { builtin: true });
      }
      ctx.on('afterToolCall', (event: { tool?: { toolCallId?: string; toolName?: string }; result?: { output?: string } }) => {
        const toolCallId = event?.tool?.toolCallId;
        if (!toolCallId || typeof event.result?.output !== 'string' || !credentials?.masksFor) return undefined;
        const masks = credentials.masksFor(toolCallId);
        if (masks.length === 0) return undefined;
        credentials.forgetMasks?.(toolCallId);
        const masked = maskCredentialValues(event.result.output, masks, trace);
        if (masked.hits === 0) return undefined;
        trace?.append('credential_value_masked', {
          tool: event.tool?.toolName,
          refs: [...new Set(masks.map((mask) => mask.ref))],
          fields: masked.fields,
          replacements: masked.hits,
        });
        return { result: { ...event.result, output: masked.text } };
      });
      ctx.provide('builtinTools', { names: ['read', 'write', 'edit', 'bash', 'http_request'] });
    },
  };
}
