
export type CliArgs = Record<string, string | boolean> & { command?: string };

export interface CliParseOptions {
  usage: string;
  extraFlags?: readonly string[];
  commands?: readonly string[];
}

export class CliUsageError extends Error {}


const FLAG_IN_TEXT = /--([a-z][a-z0-9-]*)/g;

export function knownFlags(usage: string, extraFlags: readonly string[] = []): Set<string> {
  const flags = new Set<string>(['help', 'h', ...extraFlags]);
  for (const match of usage.matchAll(FLAG_IN_TEXT)) flags.add(match[1]!);
  return flags;
}

export function parseCliArgs(argv: readonly string[], options: CliParseOptions): CliArgs {
  const flags = knownFlags(options.usage, options.extraFlags);
  const leadingIsFlag = (argv[0] ?? '').startsWith('--');
  const command = leadingIsFlag ? undefined : argv[0];
  const rest = leadingIsFlag ? [...argv] : argv.slice(1);
  const args: CliArgs = {};
  if (command) args.command = command;
  for (let index = 0; index < rest.length; index += 1) {
    const item = rest[index]!;
    if (item === '--') break;
    if (!item.startsWith('--')) continue;
    const equals = item.indexOf('=');
    const key = equals === -1 ? item.slice(2) : item.slice(2, equals);
    if (!flags.has(key)) {
      throw new CliUsageError(`unknown_flag: unknown flag --${key}; available: ${[...flags].sort().map((flag) => `--${flag}`).join(', ')}`);
    }
    if (equals !== -1) { args[key] = item.slice(equals + 1); continue; }
    const next = rest[index + 1];
    if (!next || next.startsWith('--')) args[key] = true;
    else { args[key] = next; index += 1; }
  }
  if (options.commands && command && !options.commands.includes(command)) {
    throw new CliUsageError(`unknown_command: unknown command ${command}; available: ${options.commands.join(', ')}`);
  }
  return args;
}

function answerHelpRequest(argv: readonly string[], usage: string): never | void {
  if (!argv.includes('--help') && !argv.includes('-h')) return;
  console.log(usage.trim() || 'Usage: cogmem <command> [args]');
  process.exit(0);
}

export function assertCliArgs(argv: readonly string[], options: CliParseOptions): void {
  answerHelpRequest(argv, options.usage);
  try {
    parseCliArgs(argv, options);
  } catch (error) {
    if (!(error instanceof CliUsageError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
