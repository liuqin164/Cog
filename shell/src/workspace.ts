import { cpSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
export function ensureWorkspaceDirectory(path: string): void {
  try {
    const info = statSync(path);
    if (!info.isDirectory()) throw new Error(`workspace_path_is_file: ${path} is not a directory`);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
}
export function ensurePluginDocs(workspaceRoot: string, docsDir = fileURLToPath(new URL('../../docs', import.meta.url))): void {
  const target = join(workspaceRoot, 'cogmem-plugins');
  mkdirSync(target, { recursive: true });
  for (const [from, to] of [['plugin-authoring.md', 'plugin-authoring.md'], ['examples/plugin-hello.ts', 'example-hello.ts']] as const) {
    if (!existsSync(join(target, to))) cpSync(join(docsDir, from), join(target, to));
  }
}
