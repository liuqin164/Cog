import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KernelEventStreamError, type KernelEvent, type KernelEventType, type KernelEventStream } from '../events/index.js';
import type { CandidateReviewResult } from '../governance/CandidateReviewService.js';
import { SoulError, type SoulSnapshot, type SoulVersion } from '../soul/index.js';
import type { MemoryObservatory } from './MemoryObservatory.js';
import { OBSERVATORY_TOKEN_HEADER, exchangeObservatoryPairingCode, observatoryTokenPath, observatoryTokensMatch } from './token.js';
export const OBSERVATORY_PREFIX = '/observatory';
export interface ObservatorySoulFace {
  snapshot(agentId: string): SoulSnapshot;
  save(input: { agentId: string; content: string; actor: 'user'; reason?: string }): SoulVersion;
  rollback(input: { agentId: string; version: number; actor: 'user'; reason?: string }): SoulVersion;
}
export interface ObservatoryGoalFace {
  list(projectId: string): unknown[];
  open(input: { projectId: string; objective: string; criteria: string }): unknown;
  progress(input: { projectId: string; goalId: string; note: string }): unknown;
  status(input: { projectId: string; goalId: string; status: 'active' | 'paused' }): unknown;
  done(input: { projectId: string; goalId: string }): unknown;
}
export interface ObservatoryRouteOptions {
  token?: string;
  dataDir?: string;
  credentials?: ObservatoryCredentialFace;
  candidates?: ObservatoryCandidateFace;
  channels?: ObservatoryChannelFace;
  tasks?: ObservatoryTaskFace;
  uiSlots?: () => ObservatoryUiSlot[];
  companionName?: () => string;
  companionAvatar?: () => string;
  goal?: ObservatoryGoalFace;
  life?: () => unknown;
  emotion?: () => unknown;
  profile?: ObservatoryProfileFace; search?: (input: { query: string; limit?: number; offset?: number; projectId?: string; agent?: string }) => unknown;
  sediments?: { list(input: { projectId?: string; layer?: string; status?: string; scope?: string; limit?: number }): unknown[]; };
}
export interface ObservatoryProfileFace { versions(): unknown[]; entries(): unknown[]; rollbacks?(): unknown[]; rollback(input: { version: number; reason?: string }): unknown; }
export type ObservatoryUiGroup = 'chat' | 'memory' | 'settings';
export interface ObservatoryUiSlot {
  id: string;
  label: string;
  script: string;
  style?: string;
  group?: ObservatoryUiGroup;
}
export interface ObservatoryCredentialField {
  name: string;
  label?: string;
  secret?: boolean;
}
export interface ObservatoryCredentialFace {
  pending(): Array<{ id: string; service: string; purpose: string; fields: ObservatoryCredentialField[]; requestedBy: string; createdAt: number; allowedOrigins?: string[] }>;
  refs(): Array<{ ref: string; service: string; createdAt: number; allowedOrigins?: string[] }>;
  submit(id: string, values: Record<string, string>, surface: string, allowedOrigins?: string[]): { ok: true; ref: string } | { ok: false; reason: string };
  cancel(id: string, surface: string): boolean;
  revoke(ref: string): boolean;
}
export interface ObservatoryCandidate {
  candidateId: string;
  runId: string;
  candidateType: string;
  status: string;
  confidence: number;
  content: unknown;
  statusReason?: string;
  reviewAfter?: number;
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
  contentHash: string;
}
export type ObservatoryCandidateAction = 'promote' | 'reject' | 'defer';
export interface ObservatoryCandidateReviewInput {
  candidateId: string;
  projectId: string;
  action: ObservatoryCandidateAction;
  contentHash: string;
  reviewAfter?: number;
  reason?: string;
}
export interface ObservatoryCandidateBatchInput {
  projectId: string;
  action: ObservatoryCandidateAction;
  items: Array<{ candidateId: string; contentHash: string }>;
  reviewAfter?: number;
  reason?: string;
}
export interface ObservatoryCandidateFace {
  readonly readOnly?: boolean;
  list(input: { projectId?: string; limit?: number }): ObservatoryCandidate[];
  review(input: ObservatoryCandidateReviewInput): CandidateReviewResult;
  reviewBatch(input: ObservatoryCandidateBatchInput): CandidateReviewResult[];
}
export interface ObservatoryChannelCard {
  id: string;
  name: string;
  state: 'disconnected' | 'pairing' | 'connected' | 'error';
  detail?: string;
  pairingCode?: string;
  config: ObservatoryCredentialField[];
  allowedOrigins?: string[];
  connectable: boolean;
}
export interface ObservatoryChannelFace {
  list(): ObservatoryChannelCard[];
  begin(id: string): { ok: boolean; requestId?: string; error?: string };
  start(id: string, ref: string): { ok: boolean; channel?: ObservatoryChannelCard; error?: string };
  disconnect(id: string): { ok: boolean; channel?: ObservatoryChannelCard; error?: string };
}
export interface ObservatoryTaskActionResult {
  ok: boolean;
  error?: string;
  approval?: unknown;
  id?: string;
  status?: string;
  alreadyFinished?: boolean;
  cancelRequested?: boolean;
  cancelled?: boolean;
}
export interface ObservatoryTaskFace {
  list(): unknown;
  decideApproval(input: { id: string; decision: 'approve' | 'deny'; requestHash: string }): ObservatoryTaskActionResult;
  cancelTask(input: { id: string }): ObservatoryTaskActionResult;
}
const STATIC_FILES: Record<string, { file: string; type: string }> = {
  '/observatory/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/token-store.js': { file: 'token-store.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/channels.js': { file: 'channels.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/life.js': { file: 'life.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/emotion.js': { file: 'emotion.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/profile.js': { file: 'profile.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/search.js': { file: 'search.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/sediments.js': { file: 'sediments.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/tasks.js': { file: 'tasks.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/tasks.css': { file: 'tasks.css', type: 'text/css; charset=utf-8' },
  '/observatory/channels.css': { file: 'channels.css', type: 'text/css; charset=utf-8' },
  '/observatory/three.bundle.js': { file: 'three.bundle.js', type: 'text/javascript; charset=utf-8' },
  '/observatory/three.LICENSE': { file: 'three.LICENSE', type: 'text/plain; charset=utf-8' },
  '/observatory/demo.json': { file: 'demo.json', type: 'application/json; charset=utf-8' },
  '/observatory/fonts/noto-sans-sc-400-latin.woff2': { file: 'fonts/noto-sans-sc-400-latin.woff2', type: 'font/woff2' },
  '/observatory/fonts/noto-sans-sc-400-chinese-simplified.woff2': { file: 'fonts/noto-sans-sc-400-chinese-simplified.woff2', type: 'font/woff2' },
  '/observatory/fonts/noto-sans-sc-600-latin.woff2': { file: 'fonts/noto-sans-sc-600-latin.woff2', type: 'font/woff2' },
  '/observatory/fonts/noto-sans-sc-600-chinese-simplified.woff2': { file: 'fonts/noto-sans-sc-600-chinese-simplified.woff2', type: 'font/woff2' },
  '/observatory/fonts/noto-serif-sc-600-latin.woff2': { file: 'fonts/noto-serif-sc-600-latin.woff2', type: 'font/woff2' },
  '/observatory/fonts/noto-serif-sc-600-chinese-simplified.woff2': { file: 'fonts/noto-serif-sc-600-chinese-simplified.woff2', type: 'font/woff2' },
};
function defaultWebRoot(): string {
  return fileURLToPath(new URL('./web/', import.meta.url));
}
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  return normalized === '127.0.0.1'
    || normalized === '::1'
    || normalized === 'localhost'
    || normalized.startsWith('127.');
}
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1']);
function hostnameFrom(authority: string | null | undefined): string | undefined {
  if (!authority) return undefined;
  if (authority.includes('@')) return undefined;
  try {
    return new URL(`http://${authority}`).hostname.replace(/^\[|\]$/gu, '');
  } catch {
    return undefined;
  }
}
export function isLocalAuthority(authority: string | null | undefined): boolean {
  const hostname = hostnameFrom(authority);
  return hostname !== undefined && LOCAL_HOSTNAMES.has(hostname);
}
function isLocalOrigin(origin: string): boolean {
  try {
    return LOCAL_HOSTNAMES.has(new URL(origin).hostname.replace(/^\[|\]$/gu, ''));
  } catch {
    return false;
  }
}
export function jsonResponse(body: unknown, status = 200, acceptEncoding?: string | null): Response {
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  const gzip = (acceptEncoding ?? '').includes('gzip');
  return new Response(gzip ? Bun.gzipSync(bytes) : bytes, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(gzip ? { 'content-encoding': 'gzip' } : {}),
      'cache-control': 'no-store',
    },
  });
}
const EVENT_STREAM_HEARTBEAT_MS = 15_000;
function queryParam(url: URL, name: string): string | undefined {
  const value = url.searchParams.get(name);
  return value === null || value === '' ? undefined : value;
}
export async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text) as unknown;
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}
export function refuseWrite(request: Request, token: string | undefined, acceptEncoding?: string | null): Response | null {
  const contentType = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (contentType !== 'application/json') {
    return jsonResponse({ error: 'unsupported_media_type', message: 'content-type must be application/json' }, 415, acceptEncoding);
  }
  const origin = request.headers.get('origin');
  if (origin !== null && !isLocalOrigin(origin)) {
    return jsonResponse({ error: 'cross_origin_write_refused' }, 403, acceptEncoding);
  }
  if (!token) {
    return jsonResponse({
      error: 'observatory_write_token_unavailable',
      message: 'no observatory write token: rerun the installer (or create <dataDir>/observatory-token) to enable the soul editor',
    }, 403, acceptEncoding);
  }
  if (!observatoryTokensMatch(token, request.headers.get(OBSERVATORY_TOKEN_HEADER))) {
    return jsonResponse({ error: 'invalid_observatory_token' }, 403, acceptEncoding);
  }
  return null;
}
function createEventStreamResponse(events: KernelEventStream, url: URL, signal: AbortSignal): Response {
  const types = queryParam(url, 'types')?.split(',').map((type) => type.trim()).filter(Boolean) as KernelEventType[] | undefined;
  const sinceParam = queryParam(url, 'since');
  const queue: KernelEvent[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  let subscription: ReturnType<KernelEventStream['subscribe']>;
  try {
    subscription = events.subscribe(
      { project: queryParam(url, 'project'), agent: queryParam(url, 'agent'), topic: queryParam(url, 'topic'), types },
      (event) => {
        queue.push(event);
        wake?.();
        wake = null;
      },
      { since: sinceParam === undefined ? undefined : Number(sinceParam) },
    );
  } catch (error) {
    if (error instanceof KernelEventStreamError) {
      return jsonResponse({
        error: error.code,
        message: error.message,
        oldestCursor: error.oldestCursor,
        headCursor: error.headCursor,
      }, error.code === 'cursor_expired' ? 409 : 400);
    }
    throw error;
  }
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stop = (): void => {
    if (finished) return;
    finished = true;
    subscription.unsubscribe();
    if (heartbeat !== undefined) clearInterval(heartbeat);
    wake?.();
    wake = null;
  };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(': connected\n\n'));
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': ping\n\n'));
        } catch {
          stop();
        }
      }, EVENT_STREAM_HEARTBEAT_MS);
    },
    async pull(controller) {
      while (!finished && queue.length === 0) await new Promise<void>((resolve) => { wake = resolve; });
      for (const event of queue.splice(0)) {
        controller.enqueue(encoder.encode(`id: ${event.cursor}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
      }
      if (finished) controller.close();
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    },
  });
}
export function createObservatoryRoutes(
  observatory: MemoryObservatory,
  events: KernelEventStream,
  soul?: ObservatorySoulFace,
  options: ObservatoryRouteOptions = {},
) {
  const webRoot = defaultWebRoot();
  const indexFile = `${webRoot}index.html`;
  async function page(): Promise<Response> {
    let html = await Bun.file(indexFile).text();
    const slots = options.uiSlots?.() ?? [];
    const grouped: Record<ObservatoryUiGroup, ObservatoryUiSlot[]> = { chat: [], memory: [], settings: [] };
    for (const slot of slots) grouped[slot.group === 'chat' || slot.group === 'memory' ? slot.group : 'settings'].push(slot);
    const name = options.companionName?.() ?? 'Cog';
    const avatar = options.companionAvatar?.() ?? 'C';
    const tokenPath = options.dataDir ? observatoryTokenPath(resolve(options.dataDir)) : undefined;
    const data = JSON.stringify({ name, avatar, ...(tokenPath ? { tokenPath } : {}) }).replace(/</gu, '\\u003c');
    const tabs = (group: ObservatoryUiGroup) => grouped[group].map((slot) => `<button class="nav-item" id="tab-${slot.id}" role="tab" aria-controls="view-${slot.id}" aria-selected="false"><span data-i18n="slot_${slot.id}">${slot.label}</span></button>`).join('');
    html = html
      .replace(/<!--ui:tabs:(chat|memory|settings)-->/gu, (_, group: ObservatoryUiGroup) => tabs(group))
      .replace('<!--ui:views-->', slots.map((slot) =>
        `<section class="view" id="view-${slot.id}" role="tabpanel" aria-labelledby="tab-${slot.id}" data-slot="${slot.id}"></section>`,
      ).join(''))
      .replace('<!--ui:assets-->', slots.map((slot) =>
        `${slot.style ? `<link rel="stylesheet" href="${slot.style}">` : ''}<script type="module" src="${slot.script}"></script>`,
      ).join(''))
      .replace('<!--ui:companion-->', `<script>window.__COGMEM_COMPANION__=${data}</script>`);
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  return async function handleObservatory(request: Request, remoteAddress?: string): Promise<Response | null> {
    const url = new URL(request.url);
    if (url.pathname !== OBSERVATORY_PREFIX && !url.pathname.startsWith(`${OBSERVATORY_PREFIX}/`)) return null;
    if (!isLoopbackAddress(remoteAddress)) {
      return new Response('forbidden: the observatory answers on loopback only', { status: 403 });
    }
    if (!isLocalAuthority(request.headers.get('host') ?? url.host)) {
      return new Response('forbidden: unexpected Host (loopback only)', { status: 403 });
    }
    const acceptEncoding = request.headers.get('accept-encoding');
    if (url.pathname === '/observatory/pair') {
      if (request.method !== 'POST') return new Response('method_not_allowed', { status: 405, headers: { allow: 'POST' } });
      const contentType = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (contentType !== 'application/json') return jsonResponse({ error: 'unsupported_media_type', message: 'content-type must be application/json' }, 415, acceptEncoding);
      const origin = request.headers.get('origin');
      if (origin !== null && !isLocalOrigin(origin)) return jsonResponse({ error: 'cross_origin_write_refused' }, 403, acceptEncoding);
      if (!options.dataDir) return jsonResponse({ error: 'pairing_refused', message: 'pairing code refused' }, 403, acceptEncoding);
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'invalid_json' }, 400, acceptEncoding);
      const token = exchangeObservatoryPairingCode(options.dataDir, typeof body.code === 'string' ? body.code : '');
      return token
        ? jsonResponse({ token }, 200, acceptEncoding)
        : jsonResponse({ error: 'pairing_refused', message: 'pairing code refused' }, 403, acceptEncoding);
    }
    const soulRead = url.pathname === '/observatory/soul';
    const soulRollback = url.pathname === '/observatory/soul/rollback';
    if (url.pathname === '/observatory/sediments' && request.method === 'GET') {
      if (!options.sediments) return jsonResponse({ error: 'sediments_unavailable' }, 404, acceptEncoding);
      const list = options.sediments.list({
        projectId: url.searchParams.get('projectId') ?? undefined,
        layer: url.searchParams.get('layer') ?? undefined,
        status: url.searchParams.get('status') ?? undefined,
        scope: url.searchParams.get('scope') ?? undefined,
        limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 100,
      });
      return jsonResponse({ items: list }, 200, acceptEncoding);
    }
    if (soulRollback && request.method !== 'POST') {
      return new Response('method_not_allowed', { status: 405, headers: { allow: 'POST' } });
    }
    if (soulRead && request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'POST') {
      return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, HEAD, POST' } });
    }
    if (soulRead || soulRollback) {
      if (!soul) return jsonResponse({ error: 'soul_editor_unavailable' }, 404, acceptEncoding);
      if (request.method === 'POST') {
        const refused = refuseWrite(request, options.token, acceptEncoding);
        if (refused) return refused;
      }
      try {
        if (soulRollback) {
          const body = await readJsonBody(request);
          if (!body) return jsonResponse({ error: 'invalid_json' }, 400, acceptEncoding);
          return jsonResponse(soul.rollback({
            agentId: typeof body.agentId === 'string' ? body.agentId : '',
            version: typeof body.version === 'number' ? body.version : Number.NaN,
            actor: 'user',
            reason: typeof body.reason === 'string' ? body.reason : undefined,
          }), 200, acceptEncoding);
        }
        if (request.method === 'POST') {
          const body = await readJsonBody(request);
          if (!body) return jsonResponse({ error: 'invalid_json' }, 400, acceptEncoding);
          return jsonResponse(soul.save({
            agentId: typeof body.agentId === 'string' ? body.agentId : '',
            content: typeof body.content === 'string' ? body.content : '',
            actor: 'user',
            reason: typeof body.reason === 'string' ? body.reason : undefined,
          }), 200, acceptEncoding);
        }
        const agent = queryParam(url, 'agent');
        if (!agent) return jsonResponse({ error: 'agent_id_required' }, 400, acceptEncoding);
        return jsonResponse(soul.snapshot(agent), 200, acceptEncoding);
      } catch (error) {
        if (error instanceof SoulError) {
          return jsonResponse({ error: error.code, message: error.message }, 400, acceptEncoding);
        }
        return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500, acceptEncoding);
      }
    }
    const credentialRead = url.pathname === '/observatory/credentials';
    const credentialSubmit = url.pathname === '/observatory/credentials/submit';
    const credentialCancel = url.pathname === '/observatory/credentials/cancel';
    const credentialRevoke = url.pathname === '/observatory/credentials/revoke';
    if (credentialRead || credentialSubmit || credentialCancel || credentialRevoke) {
      if (credentialRead && request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      if (!credentialRead && request.method !== 'POST') {
        return new Response('method_not_allowed', { status: 405, headers: { allow: 'POST' } });
      }
      if (!options.credentials) return jsonResponse({ error: 'credentials_unavailable' }, 404, acceptEncoding);
      if (credentialRead) {
        return jsonResponse({ pending: options.credentials.pending(), refs: options.credentials.refs() }, 200, acceptEncoding);
      }
      const refused = refuseWrite(request, options.token, acceptEncoding);
      if (refused) return refused;
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'invalid_json' }, 400, acceptEncoding);
      try {
        if (credentialSubmit) {
          const values: Record<string, string> = {};
          if (body.values !== null && typeof body.values === 'object' && !Array.isArray(body.values)) {
            for (const [key, value] of Object.entries(body.values as Record<string, unknown>)) {
              if (typeof value === 'string') values[key] = value;
            }
          }
          const allowedOrigins = Array.isArray(body.allowedOrigins)
            ? body.allowedOrigins.filter((entry): entry is string => typeof entry === 'string')
            : undefined;
          const result = options.credentials.submit(typeof body.id === 'string' ? body.id : '', values, 'web', allowedOrigins);
          return result.ok
            ? jsonResponse(result, 200, acceptEncoding)
            : jsonResponse({ ok: false, error: result.reason }, 400, acceptEncoding);
        }
        if (credentialCancel) {
          return jsonResponse({ ok: options.credentials.cancel(typeof body.id === 'string' ? body.id : '', 'web') }, 200, acceptEncoding);
        }
        return jsonResponse({ ok: options.credentials.revoke(typeof body.ref === 'string' ? body.ref : '') }, 200, acceptEncoding);
      } catch (error) {
        return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500, acceptEncoding);
      }
    }
    if (url.pathname === '/observatory/emotion') { if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, HEAD' } }); return jsonResponse(options.emotion?.() ?? { current: null, history: [] }, 200, acceptEncoding); }
    if (url.pathname === '/observatory/search') { if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, HEAD' } }); const q = (url.searchParams.get('q') ?? '').trim(); if (q === '') return jsonResponse({ error: 'query_required' }, 400, acceptEncoding); if (q.length > 200) return jsonResponse({ error: 'query_too_long' }, 400, acceptEncoding); if (!options.search) return jsonResponse({ error: 'search_unavailable' }, 503, acceptEncoding); try { return jsonResponse(options.search({ query: q, limit: Number(url.searchParams.get('limit') ?? 20), offset: Number(url.searchParams.get('offset') ?? 0), projectId: url.searchParams.get('project') ?? undefined, agent: url.searchParams.get('agent') ?? undefined }), 200, acceptEncoding); } catch (error) { return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500, acceptEncoding); } }
    if (url.pathname === '/observatory/profile') { if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, HEAD' } }); return jsonResponse({ versions: options.profile?.versions() ?? [], entries: options.profile?.entries() ?? [], rollbacks: options.profile?.rollbacks?.() ?? [] }, 200, acceptEncoding); }
    if (url.pathname === '/observatory/profile/rollback') { if (request.method !== 'POST') return new Response('method_not_allowed', { status: 405, headers: { allow: 'POST' } }); if (!options.profile) return jsonResponse({ error: 'profile_unavailable' }, 404, acceptEncoding); const refused = refuseWrite(request, options.token, acceptEncoding); if (refused) return refused; const body = await readJsonBody(request); if (!body) return jsonResponse({ error: 'invalid_json' }, 400, acceptEncoding); try { return jsonResponse(options.profile.rollback({ version: typeof body.version === 'number' ? body.version : Number.NaN, reason: typeof body.reason === 'string' ? body.reason : undefined }), 200, acceptEncoding); } catch (error) { return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 400, acceptEncoding); } }
    if (url.pathname === '/observatory/life') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
      return jsonResponse(options.life?.() ?? { entries: [] }, 200, acceptEncoding);
    }
    const candidateRead = url.pathname === '/observatory/candidates';
    const candidateBatch = url.pathname === '/observatory/candidates/batch';
    const candidateAction = url.pathname.match(/^\/observatory\/candidates\/([^/]+)\/(promote|reject|defer)$/u);
    if (candidateRead || candidateBatch || candidateAction) {
      if (candidateRead && request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      if (!candidateRead && request.method !== 'POST') {
        return new Response('method_not_allowed', { status: 405, headers: { allow: 'POST' } });
      }
      if (!options.candidates) return jsonResponse({ error: 'candidates_unavailable' }, 404, acceptEncoding);
      if (candidateRead) {
        const requested = Number(url.searchParams.get('limit') ?? '100');
        return jsonResponse({
          candidates: options.candidates.list({
            projectId: queryParam(url, 'project'),
            limit: Number.isFinite(requested) ? requested : 100,
          }),
        }, 200, acceptEncoding);
      }
      if (options.candidates.readOnly) {
        return jsonResponse({ error: 'candidates_read_only_resident_running', message: '请在常驻星海操作' }, 409, acceptEncoding);
      }
      const refused = refuseWrite(request, options.token, acceptEncoding);
      if (refused) return refused;
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'invalid_json' }, 400, acceptEncoding);
      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      if (!projectId) return jsonResponse({ error: 'project_id_required' }, 400, acceptEncoding);
      const reason = typeof body.reason === 'string' ? body.reason : undefined;
      const reviewAfter = typeof body.reviewAfter === 'number' ? body.reviewAfter : undefined;
      try {
        if (candidateBatch) {
          const action = body.action;
          if (action !== 'promote' && action !== 'reject' && action !== 'defer') {
            return jsonResponse({ error: 'invalid_action' }, 400, acceptEncoding);
          }
          const items = Array.isArray(body.items) ? body.items : [];
          if (items.length === 0) return jsonResponse({ error: 'items_required' }, 400, acceptEncoding);
          if (items.length > 20) return jsonResponse({ error: 'batch_limit_exceeded' }, 400, acceptEncoding);
          if (body.confirm !== true) return jsonResponse({ error: 'batch_confirmation_required' }, 400, acceptEncoding);
          const parsed: Array<{ candidateId: string; contentHash: string }> = [];
          for (const item of items) {
            const record = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : null;
            if (!record || typeof record.candidateId !== 'string' || typeof record.contentHash !== 'string') {
              return jsonResponse({ error: 'invalid_batch_item' }, 400, acceptEncoding);
            }
            parsed.push({ candidateId: record.candidateId, contentHash: record.contentHash });
          }
          const seen = new Set<string>();
          for (const item of parsed) {
            if (seen.has(item.candidateId)) {
              return jsonResponse({ error: 'duplicate_candidate_id', candidateId: item.candidateId }, 400, acceptEncoding);
            }
            seen.add(item.candidateId);
          }
          const current = new Map(options.candidates.list({ projectId, limit: 500 }).map((candidate) => [candidate.candidateId, candidate.contentHash]));
          for (const item of parsed) {
            if (!current.has(item.candidateId)) return jsonResponse({ error: 'candidate_not_found', candidateId: item.candidateId }, 400, acceptEncoding);
            if (current.get(item.candidateId) !== item.contentHash) {
              return jsonResponse({ error: 'candidate_content_changed', candidateId: item.candidateId }, 400, acceptEncoding);
            }
          }
          return jsonResponse({
            results: options.candidates.reviewBatch({ projectId, action, items: parsed, reviewAfter, reason }).map((result, index) => ({
              candidateId: parsed[index]!.candidateId,
              ...result,
            })),
          }, 200, acceptEncoding);
        }
        const [, rawId, action] = candidateAction!;
        const contentHash = typeof body.contentHash === 'string' ? body.contentHash.trim() : '';
        if (!contentHash) return jsonResponse({ error: 'content_hash_required' }, 400, acceptEncoding);
        return jsonResponse(options.candidates.review({
          candidateId: decodeURIComponent(rawId!),
          projectId,
          action: action as ObservatoryCandidateAction,
          contentHash,
          reviewAfter,
          reason,
        }), 200, acceptEncoding);
      } catch (error) {
        return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 400, acceptEncoding);
      }
    }
    const channelRead = url.pathname === '/observatory/channels';
    const channelAction = url.pathname.match(/^\/observatory\/channels\/([a-z0-9-]+)\/(begin|start|disconnect)$/u);
    if (channelRead || channelAction) {
      if (channelRead && request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      if (!channelRead && request.method !== 'POST') {
        return new Response('method_not_allowed', { status: 405, headers: { allow: 'POST' } });
      }
      if (!options.channels) return jsonResponse({ error: 'channels_unavailable' }, 404, acceptEncoding);
      if (channelRead) {
        if (!options.token) return jsonResponse({ error: 'observatory_write_token_unavailable' }, 403, acceptEncoding);
        if (!observatoryTokensMatch(options.token, request.headers.get(OBSERVATORY_TOKEN_HEADER))) {
          return jsonResponse({ error: 'invalid_observatory_token' }, 403, acceptEncoding);
        }
        return jsonResponse({ channels: options.channels.list() }, 200, acceptEncoding);
      }
      const refused = refuseWrite(request, options.token, acceptEncoding);
      if (refused) return refused;
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'invalid_json' }, 400, acceptEncoding);
      const [, id, action] = channelAction!;
      try {
        if (action === 'begin') return jsonResponse(options.channels.begin(id), 200, acceptEncoding);
        if (action === 'start') return jsonResponse(options.channels.start(id, typeof body.ref === 'string' ? body.ref : ''), 200, acceptEncoding);
        return jsonResponse(options.channels.disconnect(id), 200, acceptEncoding);
      } catch (error) {
        return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500, acceptEncoding);
      }
    }
    const taskRead = url.pathname === '/observatory/tasks';
    const taskApproval = url.pathname === '/observatory/tasks/approval';
    const taskCancel = url.pathname === '/observatory/tasks/cancel';
    if (taskRead || taskApproval || taskCancel) {
      if (taskRead && request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
      }
      if (!taskRead && request.method !== 'POST') {
        return new Response('method_not_allowed', { status: 405, headers: { allow: 'POST' } });
      }
      if (!options.tasks) return jsonResponse({ error: 'tasks_unavailable' }, 404, acceptEncoding);
      if (taskRead) {
        if (!options.token) return jsonResponse({ error: 'observatory_write_token_unavailable' }, 403, acceptEncoding);
        if (!observatoryTokensMatch(options.token, request.headers.get(OBSERVATORY_TOKEN_HEADER))) {
          return jsonResponse({ error: 'invalid_observatory_token' }, 403, acceptEncoding);
        }
        return jsonResponse(options.tasks.list(), 200, acceptEncoding);
      }
      const refused = refuseWrite(request, options.token, acceptEncoding);
      if (refused) return refused;
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'invalid_json' }, 400, acceptEncoding);
      if (taskApproval) {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        const requestHash = typeof body.requestHash === 'string' ? body.requestHash.trim() : '';
        const decision = body.decision;
        if (id === '' || requestHash === '' || (decision !== 'approve' && decision !== 'deny')) {
          return jsonResponse({ error: 'invalid_approval_decision' }, 400, acceptEncoding);
        }
        const result = options.tasks.decideApproval({ id, decision, requestHash });
        return jsonResponse(result, result.ok ? 200 : 409, acceptEncoding);
      }
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (id === '') return jsonResponse({ error: 'task_id_required' }, 400, acceptEncoding);
      const result = options.tasks.cancelTask({ id });
      return jsonResponse(result, result.ok ? 200 : 409, acceptEncoding);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD' && !(url.pathname === '/observatory/goal' && request.method === 'POST')) {
      return new Response('method_not_allowed: this endpoint is read-only', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    if (url.pathname === OBSERVATORY_PREFIX) return new Response(null, { status: 301, headers: { location: `${OBSERVATORY_PREFIX}/${url.search}` } });
    if (url.pathname === '/observatory/' || url.pathname === '/observatory/index.html') return page();
    if (url.pathname === '/observatory/events') {
      if (request.method === 'HEAD') return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET' } });
      return createEventStreamResponse(events, url, request.signal);
    }
    const staticFile = STATIC_FILES[url.pathname];
    if (staticFile) {
      const file = Bun.file(`${webRoot}${staticFile.file}`);
      if (!(await file.exists())) return new Response(`missing_asset: ${staticFile.file}`, { status: 500 });
      return new Response(file, { headers: { 'content-type': staticFile.type, 'cache-control': 'no-store' } });
    }
    const project = url.searchParams.get('project') ?? undefined;
    const agent = url.searchParams.get('agent') ?? undefined;
    try {
      if (url.pathname === '/observatory/goal') {
        if (request.method === 'GET') {
          if (!options.goal) return jsonResponse({ error: 'goal_unavailable' }, 503, acceptEncoding);
          const projectId = queryParam(url, 'project') ?? 'companion';
          const goals = options.goal.list(projectId);
          return jsonResponse({ projectId, goals, active: goals.find((goal) => (goal as { status?: string }).status !== 'done') ?? null }, 200, acceptEncoding);
        }
        if (request.method !== 'POST') return new Response('method_not_allowed', { status: 405, headers: { allow: 'GET, POST' } });
        if (!options.goal) return jsonResponse({ error: 'goal_unavailable' }, 503, acceptEncoding);
        const refused = refuseWrite(request, options.token, acceptEncoding);
        if (refused) return refused;
        const body = await readJsonBody(request);
        if (!body) return jsonResponse({ error: 'invalid_json' }, 400, acceptEncoding);
        const projectId = typeof body.projectId === 'string' && body.projectId !== '' ? body.projectId : 'companion';
        const goalId = typeof body.goalId === 'string' && body.goalId !== '' ? body.goalId : undefined;
        try {
          if (body.action === 'set') {
            return jsonResponse({ goal: options.goal.open({ projectId, objective: String(body.objective ?? ''), criteria: String(body.criteria ?? '主人确认完成') }) }, 200, acceptEncoding);
          }
          const activeId = goalId ?? (options.goal.list(projectId).find((goal) => (goal as { status?: string }).status !== 'done') as { goalId?: string } | undefined)?.goalId;
          if (!activeId) return jsonResponse({ error: 'goal_not_found' }, 404, acceptEncoding);
          if (body.action === 'progress') return jsonResponse({ goal: options.goal.progress({ projectId, goalId: activeId, note: String(body.note ?? '') }) }, 200, acceptEncoding);
          if (body.action === 'pause') return jsonResponse({ goal: options.goal.status({ projectId, goalId: activeId, status: 'paused' }) }, 200, acceptEncoding);
          if (body.action === 'resume') return jsonResponse({ goal: options.goal.status({ projectId, goalId: activeId, status: 'active' }) }, 200, acceptEncoding);
          if (body.action === 'done') return jsonResponse({ goal: options.goal.done({ projectId, goalId: activeId }) }, 200, acceptEncoding);
          return jsonResponse({ error: 'invalid_goal_action' }, 400, acceptEncoding);
        } catch (error) {
          return jsonResponse({ error: 'goal_action_failed', message: error instanceof Error ? error.message : String(error) }, 400, acceptEncoding);
        }
      }
      if (url.pathname === '/observatory/health') {
        return jsonResponse(observatory.health({ projectId: project }), 200, acceptEncoding);
      }
      if (url.pathname === '/observatory/snapshot') {
        return jsonResponse(observatory.snapshot({ projectId: project, agent }), 200, acceptEncoding);
      }
      if (url.pathname === '/observatory/event-context') { const eventId = url.searchParams.get('eventId')?.trim() ?? ''; if (!eventId) return jsonResponse({ error: 'event_id_required' }, 400, acceptEncoding); const rawWindow = Number(url.searchParams.get('window') ?? '2'); const context = observatory.eventContext(eventId, { projectId: project, agent, window: Number.isFinite(rawWindow) ? rawWindow : 2 }); if (!context) return jsonResponse({ error: 'event_not_found', eventId }, 404, acceptEncoding); if ('error' in context) return jsonResponse({ error: context.error, eventId, ...(context.error === 'memory_excluded' ? { message: '主人要求不要记住这条内容，原内容已屏蔽；如需恢复请明确说“记回来”。' } : {}) }, context.error === 'memory_excluded' ? 403 : 422, acceptEncoding); return jsonResponse(context, 200, acceptEncoding); }
      if (url.pathname === '/observatory/timeline') {
        return jsonResponse(observatory.timeline({
          projectId: project, agent,
          from: url.searchParams.get('from') ?? undefined,
          to: url.searchParams.get('to') ?? undefined,
        }), 200, acceptEncoding);
      }
      if (url.pathname === '/observatory/recalls') {
        const limit = Number(url.searchParams.get('limit') ?? '50');
        return jsonResponse(observatory.recalls({ projectId: project, agent, limit: Number.isFinite(limit) ? limit : 50 }), 200, acceptEncoding);
      }
      const recallMatch = /^\/observatory\/recalls\/([^/]+)$/u.exec(url.pathname);
      if (recallMatch) {
        const detail = observatory.recall(decodeURIComponent(recallMatch[1]!), { projectId: project, agent });
        if (!detail) return jsonResponse({ error: 'trace_not_found' }, 404, acceptEncoding);
        return jsonResponse(detail, 200, acceptEncoding);
      }
      const nodeMatch = /^\/observatory\/node\/(.+)$/u.exec(url.pathname);
      if (nodeMatch) {
        const detail = observatory.node(decodeURIComponent(nodeMatch[1]!), { projectId: project, agent });
        if (!detail) return jsonResponse({ error: 'node_not_found_in_scope' }, 404, acceptEncoding);
        return jsonResponse(detail, 200, acceptEncoding);
      }
    } catch (error) {
      return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500, acceptEncoding);
    }
    return jsonResponse({
      error: 'not_found',
      endpoints: ['/snapshot', '/node/:id', '/timeline', '/recalls', '/recalls/:recallId', '/health', '/events', '/soul', '/soul/rollback', '/credentials', '/pair'],
    }, 404, acceptEncoding);
  };
}
