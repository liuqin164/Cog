import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
export function isSourceShell(home: string): boolean {
  return existsSync(join(home, 'src', 'cli.ts'));
}
export function isInstalledShell(home: string): boolean {
  return existsSync(join(home, 'dist', 'shell', 'cli.js'));
}
export function cliEntry(home: string): string {
  return isSourceShell(home) ? join(home, 'src', 'cli.ts') : join(home, 'dist', 'shell', 'cli.js');
}
export function cogEntry(home: string): string {
  return isSourceShell(home) ? join(home, 'src', 'cog.ts') : join(home, 'dist', 'shell', 'cog.js');
}
export function supervisorEntry(home: string): string {
  return isSourceShell(home) ? join(home, 'src', 'upgrade', 'supervisor.ts') : join(home, 'dist', 'shell', 'upgrade', 'supervisor.js');
}
export function defaultShellHome(start: string): string {
  let dir = resolve(start);
  for (let depth = 0; depth < 6; depth += 1) {
    if (isSourceShell(dir) || isInstalledShell(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(start, '..', '..');
}
