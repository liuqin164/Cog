import { mkdirSync, statSync } from 'node:fs';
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
