import { createHash } from 'node:crypto';

export function workspaceScope(workspaceRoot: string): string {
  const hash = createHash('sha256').update(workspaceRoot).digest('hex').slice(0, 8);
  return `workspace-${hash}`;
}
