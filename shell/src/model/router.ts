import type { ModelCompletionInput, ModelProvider, ModelTurn } from '../state/agent-loop.ts';
import type { NativePlugin } from '../plugins/host.ts';
import { MgModelProvider, type MgProviderConfig } from '../plugins/mg-provider.ts';
import { BUILTIN_ROUTE_NAME, RouteStore, redactUrl, summarizeRoute, type ModelRoute, type RouteSummary } from './routes.ts';
import { planContextBudget, probeModelMetadata, resolveModelCapability, type ContextBudgetPlan, type ModelCapability, type ModelProbeStatus } from './capability.ts';
const DEFAULT_PROBE_BACKOFF_BASE_MS = 30_000;
const DEFAULT_PROBE_BACKOFF_MAX_MS = 15 * 60_000;
const DEFAULT_PROBE_CACHE_TTL_MS = 24 * 60 * 60_000;
export interface ModelRouterOptions {
  store: RouteStore;
  builtin: ModelRoute;
  builtinAvailable?: boolean;
  timeoutMs: number;
  cacheKey?: string;
  onRetry?: (event: { attempt: number; status: number; delayMs: number }) => void;
  onCapability?: (event: { route: string; capability: ModelCapability }) => void;
  probeTimeoutMs?: number;
  probeBackoffBaseMs?: number;
  probeBackoffMaxMs?: number;
  probeCacheTtlMs?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
}
type ProbedMetadata = { contextWindow?: number; maxOutputTokens?: number };
interface ProbeRecord {
  probe: ModelProbeStatus;
  metadata?: ProbedMetadata;
}
export class ModelRouter implements ModelProvider {
  private provider: ModelProvider;
  private activeName: string;
  private current: ModelRoute;
  private readonly timeoutMs: number;
  private readonly probeStates = new Map<string, ProbeRecord>();
  private readonly probes = new Map<string, Promise<ModelCapability>>();
  private readonly traced = new Map<string, string>();
  constructor(private readonly options: ModelRouterOptions) {
    this.timeoutMs = options.timeoutMs;
    const stored = options.store.active;
    const route = stored ? options.store.find(stored) : undefined;
    const initial = route ?? options.builtin;
    this.activeName = initial.name;
    this.current = initial;
    this.provider = this.build(initial);
  }
  get name(): string {
    return this.provider.name;
  }
  get model(): string {
    return this.provider.model;
  }
  get active(): string {
    return this.activeName;
  }
  get activeRoute(): ModelRoute {
    return this.current;
  }
  get builtinUnavailable(): boolean {
    return this.options.builtinAvailable === false && this.options.store.list().length > 0;
  }
  get capability(): ModelCapability {
    return this.resolve(this.current);
  }
  get contextPlan(): ContextBudgetPlan {
    return planContextBudget(this.capability);
  }
  get targetTokens(): number | undefined {
    const route = this.routes().find((entry) => entry.name === this.activeName);
    const explicit = route?.targetTokens ?? this.options.builtin.targetTokens;
    return explicit ?? this.contextPlan.inputTokens;
  }
  routes(): ModelRoute[] {
    return [this.options.builtin, ...this.options.store.list().filter((route) => route.name !== BUILTIN_ROUTE_NAME)];
  }
  summaries(): RouteSummary[] {
    return this.routes().map((route) => summarizeRoute(route, route.name === BUILTIN_ROUTE_NAME));
  }
  labels(): string[] {
    return this.routes().map((route) => `${route.name}/${route.model}`);
  }
  switchTo(name: string): ModelRoute {
    const route = this.routes().find((entry) => entry.name === name);
    if (!route) throw new Error(`route_unknown: "${name}" 不在路线表里（可用：${this.routes().map((entry) => entry.name).join('、')}）`);
    this.provider = this.build(route);
    this.activeName = route.name;
    this.current = route;
    this.options.store.setActive(route.name === BUILTIN_ROUTE_NAME ? undefined : route.name);
    return route;
  }
  get storeError(): string | undefined {
    return this.options.store.error;
  }
  async ensureCapability(): Promise<ModelCapability> {
    const route = this.current;
    const key = this.key(route);
    const declared = this.declared(route);
    if (declared.contextWindow !== undefined && declared.maxOutputTokens !== undefined) {
      this.probeStates.set(key, { probe: { state: 'not_needed', attempts: 0 } });
      const capability = this.resolve(route);
      this.traceCapability(route, capability);
      return capability;
    }
    const existing = this.probes.get(key);
    if (existing) return existing;
    const now = this.options.now ? this.options.now() : Date.now();
    const current = this.probeStates.get(key);
    const ttl = this.options.probeCacheTtlMs ?? DEFAULT_PROBE_CACHE_TTL_MS;
    if (current?.probe.state === 'ok' && current.probe.at !== undefined && now - current.probe.at < ttl) return this.resolve(route);
    if (current?.probe.state === 'failed' && current.probe.nextRetryAt !== undefined && now < current.probe.nextRetryAt) return this.resolve(route);
    const probe = (async () => {
      const probed = await probeModelMetadata({
        baseUrl: route.baseUrl,
        apiKey: route.apiKey,
        model: route.model,
        timeoutMs: this.options.probeTimeoutMs ?? 2_000,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
      });
      const at = this.options.now ? this.options.now() : Date.now();
      if (probed !== undefined) {
        this.probeStates.set(key, { probe: { state: 'ok', attempts: 0, at }, metadata: probed });
      } else {
        const attempts = (this.probeStates.get(key)?.probe.attempts ?? 0) + 1;
        const base = this.options.probeBackoffBaseMs ?? DEFAULT_PROBE_BACKOFF_BASE_MS;
        const max = this.options.probeBackoffMaxMs ?? DEFAULT_PROBE_BACKOFF_MAX_MS;
        const delay = Math.min(base * 2 ** Math.max(0, attempts - 1), max);
        this.probeStates.set(key, {
          probe: { state: 'failed', attempts, at, nextRetryAt: at + delay, error: 'models_probe_failed' },
          ...(this.probeStates.get(key)?.metadata ? { metadata: this.probeStates.get(key)!.metadata! } : {}),
        });
      }
      const capability = this.resolve(route);
      this.traceCapability(route, capability);
      return capability;
    })().finally(() => {
      this.probes.delete(key);
    });
    this.probes.set(key, probe);
    return probe;
  }
  complete(input: ModelCompletionInput): Promise<ModelTurn> {
    return this.provider.complete(input);
  }
  private declared(route: ModelRoute): { contextWindow?: number; maxOutputTokens?: number } {
    return {
      ...(route.contextWindow !== undefined ? { contextWindow: route.contextWindow } : {}),
      ...(route.maxOutputTokens !== undefined ? { maxOutputTokens: route.maxOutputTokens } : {}),
    };
  }
  private key(route: ModelRoute): string {
    return `${route.name}\u0000${route.baseUrl}\u0000${route.model}`;
  }
  private resolve(route: ModelRoute): ModelCapability {
    const key = this.key(route);
    const record = this.probeStates.get(key);
    const capability = resolveModelCapability({
      model: route.model,
      declared: this.declared(route),
      ...(record?.metadata ? { probed: record.metadata } : {}),
    });
    return record ? { ...capability, probe: { ...record.probe } } : capability;
  }
  private traceCapability(route: ModelRoute, capability: ModelCapability): void {
    const key = this.key(route);
    const probe = capability.probe;
    const signature = `${capability.source}:${capability.maxOutputSource}:${probe?.state ?? ''}:${probe?.attempts ?? 0}:${probe?.at ?? 0}`;
    if (this.traced.get(key) === signature) return;
    this.traced.set(key, signature);
    this.options.onCapability?.({ route: route.name, capability });
  }
  private build(route: ModelRoute): ModelProvider {
    const config: MgProviderConfig = {
      baseUrl: route.baseUrl,
      apiKey: route.apiKey,
      model: route.model,
      timeoutMs: this.timeoutMs,
      ...(this.options.cacheKey === undefined ? {} : { cacheKey: this.options.cacheKey }),
      ...(this.options.onRetry ? { onRetry: this.options.onRetry } : {}),
    };
    return new MgModelProvider(config, route.name);
  }
}
export function routeLine(route: ModelRoute, active: boolean, unavailable = false): string {
  const marker = active ? '●' : '○';
  const where = redactUrl(route.baseUrl, [route.apiKey]);
  return `${marker} ${route.name} · ${route.model} · ${where}${unavailable ? ' · 不可用（本机未配置 MG_BASE_URL）' : ''}`;
}
export function modelRouterPlugin(router: ModelRouter): NativePlugin {
  return {
    name: 'model-router',
    provide: ['model'],
    apply(ctx) {
      ctx.provide('model', router);
      for (const route of router.routes()) ctx.registerProvider(route.name, { baseUrl: route.baseUrl, model: route.model });
    },
  };
}
