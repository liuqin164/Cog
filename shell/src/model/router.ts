import type { ModelCompletionInput, ModelProvider, ModelTurn } from '../state/agent-loop.ts';
import type { NativePlugin } from '../plugins/host.ts';
import { MgModelProvider, type MgProviderConfig } from '../plugins/mg-provider.ts';
import { BUILTIN_ROUTE_NAME, RouteStore, redactUrl, summarizeRoute, type ModelRoute, type RouteSummary } from './routes.ts';
export interface ModelRouterOptions {
  store: RouteStore;
  builtin: ModelRoute;
  builtinAvailable?: boolean;
  timeoutMs: number;
  cacheKey?: string;
  onRetry?: (event: { attempt: number; status: number; delayMs: number }) => void;
}
export class ModelRouter implements ModelProvider {
  private provider: ModelProvider;
  private activeName: string;
  private current: ModelRoute;
  private readonly timeoutMs: number;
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
  get targetTokens(): number | undefined {
    const route = this.routes().find((entry) => entry.name === this.activeName);
    return route?.targetTokens ?? this.options.builtin.targetTokens;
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
  complete(input: ModelCompletionInput): Promise<ModelTurn> {
    return this.provider.complete(input);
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
