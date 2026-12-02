import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomicFile } from './upgrade/records.ts';

export const DEFAULT_COMPANION_NAME = 'Cog';

export function normalizeCompanionName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  return name === '' ? DEFAULT_COMPANION_NAME : name;
}

export function companionAvatar(name: string): string {
  const trimmed = normalizeCompanionName(name);
  if (/^[\x00-\x7F]+$/u.test(trimmed)) return trimmed.slice(0, 1).toUpperCase();
  return [...trimmed].slice(0, 2).join('');
}

export function readCompanionName(dataDir: string): string | undefined {
  try {
    const state = JSON.parse(readFileSync(join(dataDir, 'install.json'), 'utf8')) as { choices?: { companionName?: unknown } };
    return state.choices?.companionName === undefined ? undefined : normalizeCompanionName(state.choices.companionName);
  } catch {
    return undefined;
  }
}

export function writeCompanionName(dataDir: string, value: unknown): string | undefined {
  try {
    const path = join(dataDir, 'install.json');
    const state = JSON.parse(readFileSync(path, 'utf8')) as { choices?: Record<string, unknown> };
    const name = normalizeCompanionName(value);
    writeAtomicFile(path, `${JSON.stringify({ ...state, choices: { ...state.choices, companionName: name } }, null, 2)}\n`);
    return name;
  } catch {
    return undefined;
  }
}
