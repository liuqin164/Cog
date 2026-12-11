import { mkdirSync, statSync } from 'node:fs';

/**
 * The configured workspace must be a directory. A fresh path is created (0700); a path that is a
 * file is refused with a named error instead of the raw EEXIST from mkdir. Both the resident and the
 * `cog` front door create it before spawn, so they share this.
 */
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
