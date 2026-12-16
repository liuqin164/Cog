import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultCogmemHome, resolveCogmemConfigPath, type EnvLike } from '../config/ConfigPath.js';
import { CORE_VERSION } from '../version.js';

const DEFAULT_NPM_PACKAGE = 'cogmem';


const DEFAULT_UPDATE_REGISTRY = 'https://registry.npmjs.org';
const DEFAULT_UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000;
export const UPDATE_CHECK_FAILURE_RETRY_MS = 60 * 60 * 1000;
const UPDATE_CACHE_FILENAME = 'update-check.json';
const REQUEST_TIMEOUT_MS = 3000;

export interface UpdateSettings {
  check: boolean;
  registryUrl: string;
  packageName: string;
  cachePath: string;
  configPath?: string;
}

export interface UpdateCache {
  checkedAt: number;
  latestVersion?: string;
  error?: string;
}

export interface UpdateStatus {
  enabled: boolean;
  currentVersion: string;
  latestVersion?: string;
  updateAvailable: boolean;
  checkedAt?: number;
  stale: boolean;
}

export interface UpdateCheckOptions {
  env?: EnvLike;
  cwd?: string;
  configPath?: string;
  now?: number;
  cachePath?: string;
}

export function loadUpdateSettings(options: UpdateCheckOptions = {}): UpdateSettings {
  const env = options.env ?? process.env;
  const homeDir = defaultCogmemHome(env);
  const explicitConfig = options.configPath ?? env.COGMEM_UPDATE_CONFIG?.trim() ?? undefined;
  const resolution = resolveCogmemConfigPath({ env, cwd: options.cwd, configPath: explicitConfig });
  let update: Record<string, unknown> = {};
  if (resolution.kind === 'toml') {
    try {
      const root = Bun.TOML.parse(readFileSync(resolution.path, 'utf8')) as Record<string, unknown>;
      const section = root.update;
      if (section && typeof section === 'object' && !Array.isArray(section)) update = section as Record<string, unknown>;
    } catch {
    }
  }
  const registry = env.COGMEM_UPDATE_REGISTRY?.trim() || DEFAULT_UPDATE_REGISTRY;
  return {
    check: envUpdateCheck(env) ?? (update.check !== false),
    registryUrl: registry.replace(/\/+$/u, ''),
    packageName: DEFAULT_NPM_PACKAGE,
    cachePath: options.cachePath ?? join(homeDir, UPDATE_CACHE_FILENAME),
    configPath: resolution.kind === 'toml' ? resolution.path : undefined,
  };
}

function envUpdateCheck(env: EnvLike): boolean | undefined {
  const raw = env.COGMEM_UPDATE_CHECK?.trim().toLowerCase();
  if (raw === undefined || raw === '') return undefined;
  if (['0', 'false', 'off', 'no'].includes(raw)) return false;
  if (['1', 'true', 'on', 'yes'].includes(raw)) return true;
  return undefined;
}

export function readUpdateCache(cachePath: string): UpdateCache | undefined {
  if (!existsSync(cachePath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as UpdateCache;
    if (typeof parsed.checkedAt !== 'number' || !Number.isFinite(parsed.checkedAt)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

export function isUpdateCacheFresh(cache: UpdateCache | undefined, now: number): boolean {
  if (!cache) return false;
  const window = cache.latestVersion ? DEFAULT_UPDATE_CHECK_TTL_MS : UPDATE_CHECK_FAILURE_RETRY_MS;
  return now - cache.checkedAt < window;
}

function writeUpdateCache(cachePath: string, cache: UpdateCache): void {
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    const temporary = `${cachePath}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
    renameSync(temporary, cachePath);
  } catch {
  }
}

export function checkForUpdate(options: UpdateCheckOptions = {}): UpdateStatus {
  const settings = loadUpdateSettings(options);
  const now = options.now ?? Date.now();
  const currentVersion = CORE_VERSION;
  if (!settings.check) {
    return { enabled: false, currentVersion, updateAvailable: false, stale: false };
  }
  const cache = readUpdateCache(settings.cachePath);
  const latestVersion = cache?.latestVersion;
  return {
    enabled: true,
    currentVersion,
    latestVersion,
    updateAvailable: latestVersion !== undefined && isNewerVersion(latestVersion, currentVersion),
    checkedAt: cache?.checkedAt,
    stale: !isUpdateCacheFresh(cache, now),
  };
}

export interface FetchLatestOptions {
  registryUrl?: string;
  packageName?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function fetchLatestVersion(options: FetchLatestOptions = {}): Promise<string | undefined> {
  const registryUrl = (options.registryUrl ?? DEFAULT_UPDATE_REGISTRY).replace(/\/+$/u, '');
  const packageName = options.packageName ?? DEFAULT_NPM_PACKAGE;
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  try {
    const response = await doFetch(`${registryUrl}/${encodeURIComponent(packageName)}/latest`, {
      headers: { Accept: 'application/json', 'User-Agent': 'cogmem-update' },
      signal: controller.signal,
    });
    if (!response.ok) return undefined;
    const payload = await response.json() as { version?: unknown };
    const version = typeof payload.version === 'string' ? payload.version.trim() : '';
    return version || undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

export async function refreshUpdateCache(options: UpdateCheckOptions & FetchLatestOptions = {}): Promise<UpdateCache> {
  const settings = loadUpdateSettings(options);
  const cachePath = settings.cachePath;
  const latestVersion = await fetchLatestVersion({
    registryUrl: options.registryUrl ?? settings.registryUrl,
    packageName: options.packageName ?? settings.packageName,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
  });
  const cache: UpdateCache = latestVersion
    ? { checkedAt: options.now ?? Date.now(), latestVersion }
    : { checkedAt: options.now ?? Date.now(), error: 'registry_unreachable' };
  writeUpdateCache(cachePath, cache);
  return cache;
}

export function compareVersions(a: string, b: string): number {
  const left = versionSegments(a);
  const right = versionSegments(b);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

function versionSegments(version: string): number[] {
  return version.trim().replace(/^v/u, '').split('-')[0]!.split('.').map((part) => Number.parseInt(part, 10) || 0);
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

export function renderUpdateNotice(status: UpdateStatus): string | undefined {
  if (!status.enabled || !status.updateAvailable || !status.latestVersion) return undefined;
  return `cogmem ${status.latestVersion} is available (you have ${status.currentVersion}). Run \`/upgrade\` in cog; it stops the resident, swaps the package, verifies it and starts it again.`;
}

export function maybeStartVersionCheck(options: UpdateCheckOptions = {}): { started: boolean; reason: string } {
  const settings = loadUpdateSettings(options);
  if (!settings.check) return { started: false, reason: 'check_disabled' };
  const now = options.now ?? Date.now();
  if (isUpdateCacheFresh(readUpdateCache(settings.cachePath), now)) {
    return { started: false, reason: 'cache_fresh' };
  }
  const entry = resolveSiblingBin('version-check-refresh');
  if (!entry) return { started: false, reason: 'entrypoint_missing' };
  try {
    const env = { ...(options.env ?? process.env) };
    if (settings.configPath) env.COGMEM_UPDATE_CONFIG = settings.configPath;
    const child = Bun.spawn({
      cmd: [process.execPath || 'bun', entry],
      cwd: options.cwd ?? process.cwd(),
      env,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    (child as { unref?: () => void }).unref?.();
    return { started: true, reason: 'started' };
  } catch {
    return { started: false, reason: 'spawn_failed' };
  }
}

export function resolveSiblingBin(name: string): string | undefined {
  const binDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin');
  const compiled = join(binDir, `${name}.js`);
  if (existsSync(compiled)) return compiled;
  const source = join(binDir, `${name}.ts`);
  return existsSync(source) ? source : undefined;
}
