import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSecretText } from 'cogmem';
import {
  createObservatoryCandidateFace,
  createObservatoryRoutes,
  MemoryObservatory,
  readObservatoryToken,
  type MemoryKernel,
  type ObservatoryTaskFace,
} from 'cogmem';
import { readMemoryUsage } from './memory.ts';
export interface HttpGoalFace {
  list(projectId: string): unknown[];
  open(input: { projectId: string; objective: string; criteria: string }): unknown;
  progress(input: { projectId: string; goalId: string; note: string }): unknown;
  status(input: { projectId: string; goalId: string; status: 'active' | 'paused' }): unknown;
  done(input: { projectId: string; goalId: string }): unknown;
}
function productVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 4; depth += 1) {
    try {
      const version = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version?: unknown }).version;
      if (typeof version === 'string' && version !== '') return version;
    } catch {
    }
    dir = dirname(dir);
  }
  return 'unknown';
}
export interface HttpFaceOptions {
  port: number;
  hostname: string;
  health?: () => Record<string, unknown>;
  healthStatus?: () => string;
  connectedAgents?: () => string[];
  tracePath?: string;
  credentials?: HttpCredentialFace;
  channels?: HttpChannelFace;
  tasks?: ObservatoryTaskFace;
  companionName?: () => string;
  companionAvatar?: () => string;
  goal?: HttpGoalFace;
  life?: () => unknown;
  emotion?: () => unknown; profile?: { versions(): unknown[]; entries(): unknown[]; rollbacks?(): unknown[]; rollback(input: { version: number; reason?: string }): unknown }; search?: (input: { query: string; limit?: number; offset?: number; projectId?: string; agent?: string }) => unknown;
  webChannel?: () => {
    handle(request: Request, remoteAddress?: string): Promise<Response | null>;
    uiContribution?(): { id: string; label: string; script: string; style?: string; group?: 'chat' | 'memory' | 'settings' };
  } | undefined;
}
export interface HttpCredentialFace {
  pending(): Array<{ id: string; service: string; purpose: string; fields: Array<{ name: string; label?: string; secret?: boolean }>; requestedBy: string; createdAt: number; allowedOrigins?: string[] }>;
  refs(): Array<{ ref: string; service: string; createdAt: number; allowedOrigins?: string[] }>;
  submit(id: string, values: Record<string, string>, surface: string, allowedOrigins?: string[]): { ok: true; ref: string } | { ok: false; reason: string };
  cancel(id: string, surface: string): boolean;
  revoke(ref: string): boolean;
}
export interface HttpChannelCard {
  id: string;
  name: string;
  state: 'disconnected' | 'pairing' | 'connected' | 'error';
  detail?: string;
  pairingCode?: string;
  config: Array<{ name: string; label?: string; secret?: boolean }>;
  connectable: boolean;
}
export interface HttpChannelFace {
  list(): HttpChannelCard[];
  begin(id: string): { ok: boolean; requestId?: string; error?: string };
  start(id: string, ref: string): { ok: boolean; channel?: HttpChannelCard; error?: string };
  disconnect(id: string): { ok: boolean; channel?: HttpChannelCard; error?: string };
}
export interface HttpFaceHandle {
  baseUrl: string;
  healthUrl: string;
  port: number;
  stop(): void;
}
async function openObservatory(
  kernel: unknown,
  dbPath: string | undefined,
  connectedAgents?: () => string[],
  tracePath?: string,
  credentials?: HttpCredentialFace,
  channels?: HttpChannelFace,
  goal?: HttpGoalFace,
  tasks?: ObservatoryTaskFace,
  ui?: { life?: () => unknown; emotion?: () => unknown; profile?: { versions(): unknown[]; entries(): unknown[]; rollback(input: { version: number; reason?: string }): unknown }; search?: (input: { query: string; limit?: number; offset?: number; projectId?: string; agent?: string }) => unknown; sediments?: { list(input: { projectId?: string; layer?: string; status?: string; scope?: string; limit?: number }): unknown[] }; slots: () => Array<{ id: string; label: string; script: string; style?: string; group?: 'chat' | 'memory' | 'settings' }>; name: () => string; avatar: () => string },
): Promise<{ db: Database; handle: (request: Request, remoteAddress?: string) => Promise<Response | null> } | undefined> {
  if (!dbPath || dbPath === ':memory:' || dbPath.startsWith('file:')) return undefined;
  const db = new Database(dbPath, { readonly: true });
  const resident = kernel as MemoryKernel;
  const atlas = (kernel as { memoryAtlasService?: { node(...args: unknown[]): any } }).memoryAtlasService;
  const events = (kernel as { events?: unknown }).events as Parameters<typeof createObservatoryRoutes>[1];
  const soul = (kernel as { soul?: unknown }).soul as Parameters<typeof createObservatoryRoutes>[2];
  const observatory = new MemoryObservatory({
    db,
    nodeDetail: atlas ? (nodeId: string, projectId: string) => atlas.node(nodeId, { projectId, includeEvidence: true, evidenceLimit: 8, refresh: false, staleOk: true }) : undefined,
    connectedAgents,
    books: (projectId: string) => ({ commitments: resident.commitments.list({ projectId, limit: 100 }), intentions: resident.intentions.list({ projectId, limit: 100 }) }),
    tracePath: tracePath ?? (dbPath ? join(dirname(dbPath), 'shell-events.jsonl') : undefined),
  });
  return {
    db,
    handle: createObservatoryRoutes(observatory, events, soul, {
      token: readObservatoryToken(dirname(dbPath)),
      dataDir: dirname(dbPath),
      credentials,
      channels,
      goal,
      tasks,
      life: ui?.life,
      emotion: ui?.emotion, profile: ui?.profile, search: ui?.search,
      sediments: { list: (input) => (kernel as any).sedimentStore ? (kernel as any).sedimentStore.listAll ? (kernel as any).sedimentStore.listAll(input) : [] : [] },
      candidates: createObservatoryCandidateFace(kernel as MemoryKernel),
      uiSlots: ui?.slots,
      companionName: ui?.name,
      companionAvatar: ui?.avatar,
    }),
  };
}
export async function startKernelHttpFace(kernel: unknown, options: HttpFaceOptions): Promise<HttpFaceHandle> {
  const kernelHealth = (): Record<string, unknown> => {
    try {
      const health = (kernel as { getHealthStatus?: () => { status?: string; package?: string; dbPath?: string; storage?: unknown; backlog?: unknown } }).getHealthStatus?.();
      if (!health) return { status: 'unknown' };
      return { status: health.status ?? 'unknown', package: health.package, dbPath: health.dbPath, storage: health.storage, backlog: health.backlog };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message : String(error) };
    }
  };
  const observatory = await openObservatory(kernel, kernelHealth().dbPath as string | undefined, options.connectedAgents, options.tracePath, options.credentials, options.channels, options.goal, options.tasks, {
    slots: () => {
      const slots = [];
      const web = options.webChannel?.()?.uiContribution?.();
      if (web) slots.push(web);
      if (options.tasks) slots.push({ id: 'tasks', label: '任务', script: '/observatory/tasks.js', style: '/observatory/tasks.css', group: 'chat' as const });
      if (options.channels) slots.push({ id: 'channels', label: '渠道', script: '/observatory/channels.js', style: '/observatory/channels.css', group: 'settings' as const });
      if (options.life) slots.push({ id: 'life', label: '生活', script: '/observatory/life.js', group: 'memory' as const }); if (options.emotion) slots.push({ id: 'emotion', label: '情绪', script: '/observatory/emotion.js', group: 'memory' as const }); if (options.profile) slots.push({ id: 'profile', label: '画像版本', script: '/observatory/profile.js', group: 'memory' as const }); if (options.search) slots.push({ id: 'search', label: '搜索', script: '/observatory/search.js', group: 'memory' as const }); slots.push({ id: 'sediments', label: '沉淀', script: '/observatory/sediments.js', group: 'memory' as const });
      return slots;
    },
    name: () => options.companionName?.() ?? 'Cog',
    avatar: () => options.companionAvatar?.() ?? 'C',
    life: options.life,
    emotion: options.emotion, profile: options.profile, search: options.search, sediments: { list: (input: any) => (kernel as any).sedimentStore ? (kernel as any).sedimentStore.listAll ? (kernel as any).sedimentStore.listAll(input) : [] : [] },
  });
  let httpServer: Bun.Server<undefined>; try { httpServer = Bun.serve({
    port: options.port,
    hostname: options.hostname,
    async fetch(request: Request, server): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/health') {
        const { storage, backlog, ...kernel } = kernelHealth();
        return Response.json({
          status: options.healthStatus?.() ?? 'ok',
          service: 'cogmem-companion-shell',
          version: productVersion(),
          bind: options.hostname,
          port: httpServer.port ?? options.port,
          kernel,
          storage,
          backlog,
          memory: readMemoryUsage(),
          ...options.health?.(),
        });
      }
      const channel = options.webChannel?.();
      if (channel) {
        const response = await channel.handle(request, server.requestIP(request)?.address ?? undefined);
        if (response) return response;
      }
      if (observatory) {
        const response = await observatory.handle(request, server.requestIP(request)?.address ?? undefined);
        if (response) return response;
      }
      return new Response('not_found', { status: 404, headers: { 'cache-control': 'no-store' } });
    },
  }); } catch (error) { const message = error instanceof Error ? error.message : String(error); if (/EADDRINUSE|address already in use|Failed to start server|port \d+ in use/iu.test(message)) throw new Error(`http_port_in_use: port ${options.port} in use`); throw error; }
  const actualPort = httpServer.port ?? options.port;
  return {
    baseUrl: `http://${options.hostname}:${actualPort}`,
    healthUrl: `http://${options.hostname}:${actualPort}/health`,
    port: actualPort,
    stop() {
      observatory?.db.close();
      httpServer.stop(true);
    },
  };
}
export class SecretRedactor {
  redact<T>(value: T): { value: T; count: number; chars: number } {
    return redactValue(value);
  }
  mark<T>(value: T): { value: T; metadata: Record<string, unknown> } {
    const result = this.redact(value);
    if (result.count === 0) return { value: result.value, metadata: {} };
    return {
      value: result.value,
      metadata: { secretFindings: { total: result.count }, redaction: { count: result.count, chars: result.chars } },
    };
  }
}
function redactValue<T>(value: T): { value: T; count: number; chars: number } {
  if (typeof value === 'string') {
    const result = redactSecretText(value);
    return { value: result.text as T, count: result.count, chars: result.chars };
  }
  if (Array.isArray(value)) {
    let count = 0;
    let chars = 0;
    const redacted = value.map((item) => {
      const result = redactValue(item);
      count += result.count;
      chars += result.chars;
      return result.value;
    });
    return { value: redacted as T, count, chars };
  }
  if (value && typeof value === 'object') {
    let count = 0;
    let chars = 0;
    const redacted: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const result = redactValue(child);
      count += result.count;
      chars += result.chars;
      redacted[key] = result.value;
    }
    return { value: redacted as T, count, chars };
  }
  return { value, count: 0, chars: 0 };
}
