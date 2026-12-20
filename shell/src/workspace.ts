import { cpSync, mkdirSync, statSync } from 'node:fs';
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
  cpSync(join(docsDir, 'plugin-authoring.md'), join(target, 'plugin-authoring.md'));
  cpSync(join(docsDir, 'examples', 'plugin-hello.ts'), join(target, 'example-hello.ts'));
}
