import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeAtomicFile } from '../upgrade/records.ts';
export interface ModelRoute {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  targetTokens?: number;
  contextWindow?: number;
  maxOutputTokens?: number;
}
export const BUILTIN_ROUTE_NAME = 'mg';
const ROUTES_SCHEMA = 1;
interface RoutesFile {
  schema: number;
  active?: string;
  routes: ModelRoute[];
}
export interface RouteSummary {
  name: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  builtin: boolean;
  targetTokens?: number;
  contextWindow?: number;
  maxOutputTokens?: number;
}
export function summarizeRoute(route: ModelRoute, builtin = false): RouteSummary {
  return {
    name: route.name,
    baseUrl: route.baseUrl,
    model: route.model,
    hasKey: route.apiKey !== '',
    builtin,
    ...(route.targetTokens === undefined ? {} : { targetTokens: route.targetTokens }),
    ...(route.contextWindow === undefined ? {} : { contextWindow: route.contextWindow }),
    ...(route.maxOutputTokens === undefined ? {} : { maxOutputTokens: route.maxOutputTokens }),
  };
}
function asRoute(value: unknown): ModelRoute | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : '';
  const model = typeof record.model === 'string' ? record.model.trim() : '';
  const apiKey = typeof record.apiKey === 'string' ? record.apiKey : '';
  if (name === '' || baseUrl === '' || model === '') return undefined;
  const targetTokens = Number(record.targetTokens);
  const contextWindow = Number(record.contextWindow ?? record.context_window ?? record.contextLength ?? record.context_length);
  const maxOutputTokens = Number(record.maxOutputTokens ?? record.max_output_tokens ?? record.maxOutput ?? record.max_output);
  return {
    name,
    baseUrl,
    apiKey,
    model,
    ...(Number.isInteger(targetTokens) && targetTokens > 0 ? { targetTokens } : {}),
    ...(Number.isInteger(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
    ...(Number.isInteger(maxOutputTokens) && maxOutputTokens > 0 ? { maxOutputTokens } : {}),
  };
}
export function redactSecrets(text: string | undefined, secrets: Array<string | undefined>): string {
  let out = text ?? '';
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join('***');
  }
  return out;
}
export function redactUrl(url: string | undefined, secrets: Array<string | undefined> = []): string {
  if (!url) return '';
  let masked = url;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
    }
    for (const [key, value] of parsed.searchParams) {
      if (value !== '' && secrets.some((secret) => secret !== undefined && secret === value)) parsed.searchParams.set(key, '***');
    }
    masked = parsed.toString();
  } catch {
  }
  return redactSecrets(masked, secrets);
}
export class RouteStore {
  private data: RoutesFile = { schema: ROUTES_SCHEMA, routes: [] };
  private loadError?: string;
  constructor(readonly path: string) {}
  load(): this {
    this.loadError = undefined;
    let raw: RoutesFile;
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8')) as RoutesFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        this.loadError = `routes_unreadable: ${error instanceof Error ? error.message : String(error)}`;
      }
      this.data = { schema: ROUTES_SCHEMA, routes: [] };
      return this;
    }
    if (!raw || raw.schema !== ROUTES_SCHEMA || !Array.isArray(raw.routes)) {
      this.loadError = `routes_schema: ${this.path} 不是 schema ${ROUTES_SCHEMA} 的路线表`;
      this.data = { schema: ROUTES_SCHEMA, routes: [] };
      return this;
    }
    const routes = raw.routes.map(asRoute).filter((route): route is ModelRoute => route !== undefined && route.name !== BUILTIN_ROUTE_NAME);
    const dropped = raw.routes.length - routes.length;
    if (dropped > 0) this.loadError = `routes_invalid_entries: ${dropped} 条路线字段不全或重名内置，已忽略`;
    this.data = { schema: ROUTES_SCHEMA, active: typeof raw.active === 'string' ? raw.active : undefined, routes };
    return this;
  }
  get error(): string | undefined {
    return this.loadError;
  }
  list(): ModelRoute[] {
    return this.data.routes.map((route) => ({ ...route }));
  }
  get active(): string | undefined {
    return this.data.active;
  }
  find(name: string): ModelRoute | undefined {
    const route = this.data.routes.find((entry) => entry.name === name);
    return route ? { ...route } : undefined;
  }
  add(route: ModelRoute): ModelRoute {
    const clean = asRoute(route);
    if (!clean) throw new Error('route_invalid: name, baseUrl and model are required');
    if (clean.name === BUILTIN_ROUTE_NAME) throw new Error(`route_name_reserved: "${BUILTIN_ROUTE_NAME}" is the built-in route`);
    const index = this.data.routes.findIndex((entry) => entry.name === clean.name);
    if (index === -1) this.data.routes.push(clean);
    else this.data.routes[index] = clean;
    this.save();
    return clean;
  }
  remove(name: string): boolean {
    const before = this.data.routes.length;
    this.data.routes = this.data.routes.filter((entry) => entry.name !== name);
    const removed = this.data.routes.length !== before;
    if (this.data.active === name) this.data.active = undefined;
    if (removed) this.save();
    return removed;
  }
  setActive(name: string | undefined): void {
    this.data.active = name;
    this.save();
  }
  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    if (this.loadError && existsSync(this.path)) {
      try {
        renameSync(this.path, `${this.path}.broken`);
        this.loadError = undefined;
      } catch {
      }
    }
    writeAtomicFile(this.path, `${JSON.stringify(this.data, null, 2)}\n`);
  }
}
export function safeRouteName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === BUILTIN_ROUTE_NAME) return 'custom';
  return trimmed;
}
