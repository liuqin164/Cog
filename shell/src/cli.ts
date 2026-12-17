import { accessSync, constants, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryKernel, KernelAgentMemoryBackend } from 'cogmem';
import { CompanionShell } from './app.ts';
import { defaultShellConfig, type ShellConfig } from './config.ts';
import { runGapProbes, renderGapsMarkdown } from './probes/gaps.ts';
import { runUpgradeGate } from './upgrade/gate.ts';
import { BROWSER_BACKENDS, writeBrowserConfig } from './plugins/browser.ts';
interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Map<string, string | boolean | string[]>;
}
function parseArgs(argv: string[]): ParsedArgs {
  const [command = 'start', ...rest] = argv;
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token.startsWith('--')) {
      const [name, inline] = token.slice(2).split('=');
      if (inline !== undefined) {
        flags.set(name, inline);
      } else if (rest[index + 1] && !rest[index + 1].startsWith('--')) {
        flags.set(name, rest[index + 1]);
        index += 1;
      } else flags.set(name, true);
    } else positionals.push(token);
  }
  return { command, positionals, flags };
}
function overridesFrom(parsed: ParsedArgs): Partial<ShellConfig> {
  const flags = parsed.flags;
  const stringFlag = (name: string): string | undefined => (typeof flags.get(name) === 'string' ? (flags.get(name) as string) : undefined);
  const csv = (name: string): string[] | undefined => stringFlag(name)?.split(',').map((item) => item.trim()).filter(Boolean);
  const base = defaultShellConfig();
  const overrides: Partial<ShellConfig> = {};
  if (stringFlag('workspace')) overrides.workspaceRoot = stringFlag('workspace');
  if (stringFlag('data')) overrides.dataDir = stringFlag('data');
  if (stringFlag('db')) overrides.dbPath = stringFlag('db');
  if (stringFlag('project')) overrides.projectId = stringFlag('project');
  if (stringFlag('agent')) overrides.agentId = stringFlag('agent');
  if (flags.get('no-terminal')) overrides.terminalEnabled = false;
  if (flags.get('attach')) overrides.attach = { ...base.attach, enabled: true };
  if (flags.get('no-http')) overrides.http = { ...base.http, enabled: false };
  if (stringFlag('http-port')) overrides.http = { ...base.http, enabled: true, port: Number(stringFlag('http-port')) };
  if (csv('tools')) overrides.budgets = { ...base.budgets, toolWhitelist: csv('tools')! };
  if (stringFlag('turns')) overrides.budgets = { ...(overrides.budgets ?? base.budgets), maxTurnsPerRun: Number(stringFlag('turns')) };
  if (stringFlag('tokens')) overrides.budgets = { ...(overrides.budgets ?? base.budgets), maxTokensPerRun: Number(stringFlag('tokens')) };
  return overrides;
}
function dataDirError(dataDir: string): string | undefined { try { mkdirSync(dataDir, { recursive: true }); if (!statSync(dataDir).isDirectory()) return `data_dir_not_directory: ${dataDir}`; accessSync(dataDir, constants.R_OK | constants.W_OK | constants.X_OK); return undefined; } catch (error) { const code = (error as NodeJS.ErrnoException).code; return code === 'EEXIST' ? `data_dir_not_directory: ${dataDir}` : `data_dir_unusable: ${dataDir}: ${error instanceof Error ? error.message : String(error)}`; } }
async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  const valueFlags = new Set(['workspace', 'data', 'db', 'project', 'agent', 'http-port', 'tools', 'turns', 'tokens', 'browser']); const boolFlags = new Set(['no-terminal', 'attach', 'no-http', 'json']);
  for (const [name, value] of parsed.flags) { if (!valueFlags.has(name) && !boolFlags.has(name)) { process.stderr.write(`unknown flag: --${name}\n`); return 2; } if (valueFlags.has(name) && (typeof value !== 'string' || value === '')) { process.stderr.write(`--${name} requires a value\n`); return 2; } if (boolFlags.has(name) && value !== true) { process.stderr.write(`--${name} does not take a value\n`); return 2; } }
  for (const [flag, min, max] of [['http-port', 0, 65535], ['turns', 1, Number.MAX_SAFE_INTEGER], ['tokens', 1, Number.MAX_SAFE_INTEGER]] as const) {
    const raw = parsed.flags.get(flag);
    if (typeof raw !== 'string') continue;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isInteger(value) || value < min || value > max) {
      process.stderr.write(`--${flag} must be an integer ${min}-${max}\n`);
      return 2;
    }
  }
  const overrides = overridesFrom(parsed);
  if (parsed.command === 'probe') {
    const config = defaultShellConfig({ ...overrides, dbPath: overrides.dbPath ?? ':memory:' });
    const kernel = createMemoryKernel({ dbPath: config.dbPath, projectTimeZone: config.timeZone });
    const backend = new KernelAgentMemoryBackend(kernel, {
      binding: kernel.occasionScope.register({ channelId: 'probe', occasion: 'private' }),
    });
    try {
      const result = await runGapProbes({ kernel, backend, projectId: config.projectId, agentId: config.agentId, sessionId: config.sessionId });
      mkdirSync(config.dataDir, { recursive: true });
      writeFileSync(join(config.dataDir, 'gaps.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
      const markdown = renderGapsMarkdown(result);
      writeFileSync(join(config.dataDir, 'gaps.md'), `${markdown}\n`, 'utf8');
      process.stdout.write(`${markdown}\n`);
      return 0;
    } finally {
      kernel.close();
    }
  }
  if (parsed.command === 'gate') {
    const config = defaultShellConfig(overrides);
    const result = await runUpgradeGate({
      dataDir: config.dataDir,
      dbPath: config.dbPath,
      agentId: config.agentId,
      projectId: config.projectId,
    });
    process.stdout.write(`${JSON.stringify({ command: 'upgrade.gate', ok: result.ok, treeVersion: result.treeVersion, checks: result.checks })}\n`);
    return result.ok ? 0 : 1;
  }
  const config = defaultShellConfig({ ...overrides, terminalEnabled: parsed.command === 'once' ? false : overrides.terminalEnabled });
  const dirError = dataDirError(config.dataDir);
  if (dirError) { process.stderr.write(`[companion-shell] fatal: ${dirError}\n`); return 1; }
  const browserFlag = parsed.flags.get('browser');
  if (typeof browserFlag === 'string') {
    if (!BROWSER_BACKENDS.includes(browserFlag as never)) {
      process.stderr.write(`--browser must be one of ${BROWSER_BACKENDS.join('|')}\n`);
      return 2;
    }
    writeBrowserConfig(config.dataDir, browserFlag as never);
  }
  const shell = new CompanionShell({ config, embedding: true, onAlarm: () => process.exit(3) });
  await shell.start();
  if (parsed.command === 'once') {
    const text = parsed.positionals[0] ?? 'ping';
    const summary = await shell.submit(text);
    process.stdout.write(`${summary?.assistantText ?? '(no reply)'}\n`);
    await shell.stop();
    return 0;
  }
  process.stdout.write(`companion shell started: state=${shell.state} data=${config.dataDir}${shell.httpUrl ? ` http=${shell.httpUrl}` : ''}\n`);
  if (shell.startupPairingCode) process.stdout.write(`observatory pairing code: ${shell.startupPairingCode} (10 minutes, shown once)\n`);
  for (const plugin of shell.pluginResults) {
    process.stdout.write(`plugin ${plugin.spec}: ${plugin.status}${plugin.reason ? ` reason=${plugin.reason}` : ''} tools=[${plugin.tools.join(', ')}] commands=[${plugin.commands.join(', ')}]\n`);
  }
  const shutdown = async () => {
    await shell.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  await new Promise(() => {});
  return 0;
}
main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`[companion-shell] fatal: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
