import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const OFFICIAL_PLUGIN_SPECS = ['builtin:web-channel', 'builtin:telegram-channel'] as const;
export function isOfficialPluginSpec(spec: string): boolean {
  return (OFFICIAL_PLUGIN_SPECS as readonly string[]).includes(spec);
}
export function pluginsConfigPath(dataDir: string): string {
  return join(dataDir, 'plugins.json');
}
export function readPluginRegistry(dataDir: string): string[] {
  const path = pluginsConfigPath(dataDir);
  if (!existsSync(path)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`invalid_plugins_config: ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`invalid_plugins_config: ${path}: expected an array of package specs`);
  return parsed.map((entry, index) => {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new Error(`invalid_plugins_config: ${path}: [${index}] must be a non-empty string`);
    }
    return entry.trim();
  });
}
export function writePluginRegistry(dataDir: string, specs: readonly string[]): void {
  const path = pluginsConfigPath(dataDir);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, `${JSON.stringify(specs, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}
