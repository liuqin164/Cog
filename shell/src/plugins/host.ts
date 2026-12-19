import { EventBus, type BusHandler } from '../bus.ts';
import type { ToolResult } from '../state/agent-loop.ts';
export const RESERVED_BUILTIN_TOOLS: readonly string[] = ['read', 'write', 'edit', 'bash', 'http_request'];
const BUILTIN_SOURCE = 'plugin:builtin-tools';
export const RESERVED_CORE_COMMANDS: readonly string[] = [
  'soul',
  'commitments',
  'candidates',
  'wake',
  'surfacing',
  'status',
  'approvals',
  'resend',
  'context',
  'sleep',
  'dream',
  'help',
  'exit',
  'model',
  'pause',
  'continue',
  'resume',
  'upgrade',
  'plugins',
  'forget',
  'export',
  'correct',
  'hold',
  'goal',
  'browser',
  'pet',
  'proactivity',
  'settings',
  'pin',
  'unpin',
];
export const RESERVED_PLUGIN_SERVICES: readonly string[] = [
  'shell',
  'credentials',
  'proposals',
  'commands',
  'cage',
  'kernel',
  'memory',
  'eventBus',
  'stateMachine',
  'trace',
  'channelRegistry',
];
class ToolNameConflictError extends Error {
  readonly code = 'tool_name_conflict';
  constructor(readonly toolName: string, readonly existingSource: string, readonly nextSource: string, readonly existingBuiltin = false) {
    super(
      existingBuiltin
        ? `tool_name_conflict: "${toolName}" is a builtin tool and cannot be overridden (from ${nextSource})`
        : `tool_name_conflict: "${toolName}" is already registered by ${existingSource} (from ${nextSource})`,
    );
  }
}
export class ServiceConflictError extends Error {
  readonly code = 'service_conflict';
  constructor(readonly serviceName: string, readonly existingSource: string, readonly nextSource: string) {
    super(`service_conflict: "${serviceName}" is already provided by ${existingSource} (from ${nextSource})`);
  }
}
export class CommandNameConflictError extends Error {
  readonly code = 'command_name_conflict';
  constructor(readonly commandName: string, readonly existingSource: string, readonly nextSource: string, readonly reservedCore = false) {
    super(
      reservedCore
        ? `command_name_conflict: "${commandName}" is a core command and cannot be taken by ${nextSource}`
        : `command_name_conflict: "${commandName}" is already registered by ${existingSource} (from ${nextSource})`,
    );
  }
}
export class PluginDependencyError extends Error {
  readonly code = 'plugin_dependency_missing';
}
class PluginCycleError extends Error {
  readonly code = 'plugin_dependency_cycle';
}
export interface ToolExecuteInput {
  toolCallId: string;
  args: any;
  signal?: AbortSignal;
  ctx: any;
}
export interface ToolOutcome {
  output: string;
  isError?: boolean;
}
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: unknown;
  replay?: 'never' | 'safe';
  execute(input: ToolExecuteInput): Promise<ToolResult | ToolOutcome | string> | ToolResult | ToolOutcome | string;
}
export interface RegisteredTool extends ToolDefinition {
  source: string;
  builtin: boolean;
  replay: 'never' | 'safe';
}
export interface CommandDefinition {
  name: string;
  description?: string;
  argumentHint?: string;
  handler(args: string, ctx: any): Promise<string | void> | string | void;
}
class ToolRegistry {
  private readonly registry = new Map<string, RegisteredTool>();
  register(definition: ToolDefinition, options: { source: string; builtin?: boolean }): RegisteredTool {
    const existing = this.registry.get(definition.name);
    if (existing) throw new ToolNameConflictError(definition.name, existing.source, options.source, existing.builtin);
    const wantsBuiltin = options.builtin === true;
    if (RESERVED_BUILTIN_TOOLS.includes(definition.name) && !wantsBuiltin) {
      throw new ToolNameConflictError(definition.name, 'builtin', options.source, true);
    }
    if (wantsBuiltin && options.source !== BUILTIN_SOURCE) {
      throw new Error(`builtin_flag_forbidden: "${definition.name}" from ${options.source} cannot claim to be a builtin`);
    }
    const registered: RegisteredTool = { ...definition, source: options.source, builtin: options.builtin === true, replay: definition.replay ?? 'never' };
    this.registry.set(definition.name, registered);
    return registered;
  }
  unregisterBySource(source: string): string[] {
    const removed: string[] = [];
    for (const [name, tool] of this.registry) {
      if (tool.source === source) {
        this.registry.delete(name);
        removed.push(name);
      }
    }
    return removed;
  }
  has(name: string): boolean {
    return this.registry.has(name);
  }
  get(name: string): RegisteredTool | undefined {
    return this.registry.get(name);
  }
  list(): RegisteredTool[] {
    return [...this.registry.values()];
  }
  async invoke(name: string, call: { toolCallId: string; input: unknown }, ctx: { runId: string; signal?: AbortSignal }): Promise<ToolResult> {
    const tool = this.registry.get(name);
    if (!tool) {
      return { toolCallId: call.toolCallId, toolName: name, output: `unknown_tool: ${name} is not registered`, isError: true };
    }
    try {
      const raw = await tool.execute({ toolCallId: call.toolCallId, args: call.input, signal: ctx.signal, ctx });
      if (typeof raw === 'string') return { toolCallId: call.toolCallId, toolName: name, output: raw, isError: false };
      return { ...raw, toolCallId: call.toolCallId, toolName: name, isError: raw.isError === true };
    } catch (error) {
      return {
        toolCallId: call.toolCallId,
        toolName: name,
        output: `tool_error: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
      };
    }
  }
}
class CommandRegistry {
  private readonly registry = new Map<string, CommandDefinition & { source: string }>();
  constructor(private readonly trace?: { append(kind: string, record?: Record<string, unknown>, now?: number): void }) {}
  register(definition: CommandDefinition, source: string): void {
    if (RESERVED_CORE_COMMANDS.includes(definition.name)) {
      throw new CommandNameConflictError(definition.name, 'core', source, true);
    }
    if (this.registry.has(definition.name)) {
      throw new CommandNameConflictError(definition.name, this.registry.get(definition.name)!.source, source);
    }
    this.registry.set(definition.name, { ...definition, source });
  }
  unregisterBySource(source: string): void {
    for (const [name, command] of this.registry) if (command.source === source) this.registry.delete(name);
  }
  has(name: string): boolean {
    return this.registry.has(name);
  }
  list(): Array<CommandDefinition & { source: string }> {
    return [...this.registry.values()];
  }
  async run(name: string, args: string, ctx: any): Promise<string | undefined> {
    const command = this.registry.get(name);
    if (!command) return undefined;
    try {
      const result = await command.handler(args, ctx);
      return result ?? undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.trace?.append('command_failed', { command: name, source: command.source, message });
      return `命令 /${name} 失败：${message}`;
    }
  }
}
export interface PluginContext {
  readonly pluginName: string;
  readonly config: unknown;
  readonly logger: { info(message: string, data?: unknown): void; warn(message: string, data?: unknown): void; error(message: string, data?: unknown): void };
  provide(name: string, value: unknown): void;
  inject(names: string[], callback: (ctx: PluginContext) => void): void;
  getService<T = unknown>(name: string): T;
  on(event: string, handler: BusHandler): () => void;
  registerTool(definition: ToolDefinition, options?: { builtin?: boolean }): RegisteredTool;
  registerCommand(definition: CommandDefinition): void;
  registerProvider(name: string, value: unknown): void;
  dispose(fn: () => void | Promise<void>): void;
}
export interface NativePlugin {
  name: string;
  inject?: string[];
  provide?: string[];
  apply(ctx: PluginContext, config: unknown): void | Promise<void> | (() => void);
}
interface PluginRecord {
  plugin: NativePlugin;
  config: unknown;
  trusted: boolean;
  status: 'registered' | 'started' | 'failed' | 'stopped';
  provided: string[];
  disposers: Array<() => void | Promise<void>>;
  unsubscribes: Array<() => void>;
  fatal: boolean;
  error?: string;
}
export interface PluginHostOptions {
  trace?: { append(kind: string, record?: Record<string, unknown>, now?: number): void };
}
export class PluginHost {
  readonly bus: EventBus;
  readonly tools = new ToolRegistry();
  readonly commands: CommandRegistry;
  readonly providers = new Map<string, unknown>();
  readonly plugins = new Map<string, PluginRecord>();
  private readonly services = new Map<string, { value: unknown; source: string }>();
  private readonly order: string[] = [];
  private started = false;
  constructor(private readonly options: PluginHostOptions = {}) {
    this.bus = new EventBus({ trace: this.options.trace });
    this.commands = new CommandRegistry(this.options.trace);
  }
  seedService(name: string, value: unknown, source = 'core'): void {
    if (this.services.has(name)) throw new ServiceConflictError(name, this.services.get(name)!.source, source);
    this.services.set(name, { value, source });
  }
  hasService(name: string): boolean {
    return this.services.has(name);
  }
  getService<T = unknown>(name: string): T {
    const entry = this.services.get(name);
    if (!entry) throw new PluginDependencyError(`plugin_dependency_missing: service "${name}" is not provided`);
    return entry.value as T;
  }
  register(plugin: NativePlugin, config: unknown = {}, options: { fatal?: boolean; trusted?: boolean } = {}): void {
    if (this.started) throw new Error('plugin_host_started: register plugins before start()');
    if (this.plugins.has(plugin.name)) throw new Error(`plugin_name_conflict: "${plugin.name}" is registered twice`);
    for (const name of plugin.provide ?? []) {
      const existing = this.findProvider(name);
      if (existing && existing !== plugin.name) throw new ServiceConflictError(name, existing, plugin.name);
    }
    this.plugins.set(plugin.name, {
      plugin,
      config,
      trusted: options.trusted !== false,
      status: 'registered',
      provided: plugin.provide ?? [],
      disposers: [],
      unsubscribes: [],
      fatal: options.fatal ?? true,
    });
    this.order.push(plugin.name);
  }
  private findProvider(service: string): string | undefined {
    for (const [name, record] of this.plugins) {
      if (record.status !== 'stopped' && record.provided.includes(service)) return name;
    }
    return undefined;
  }
  private resolveOrder(): string[] {
    const ordered: string[] = [];
    const pending = new Set(this.order);
    while (pending.size > 0) {
      let progressed = false;
      for (const name of [...pending]) {
        const record = this.plugins.get(name)!;
        const injections = record.plugin.inject ?? [];
        const missing = injections.filter((service) => !this.services.has(service) && !this.findProvider(service));
        if (missing.length > 0) {
          throw new PluginDependencyError(
            `plugin_dependency_missing: plugin "${name}" injects ${missing.map((service) => `"${service}"`).join(', ')} which nothing provides`,
          );
        }
        const ready = injections.every((service) =>
          this.services.has(service) || ordered.some((done) => this.plugins.get(done)!.provided.includes(service)),
        );
        if (!ready) continue;
        ordered.push(name);
        pending.delete(name);
        progressed = true;
      }
      if (!progressed) throw new PluginCycleError(`plugin_dependency_cycle: ${[...pending].join(', ')}`);
    }
    return ordered;
  }
  async start(): Promise<void> {
    if (this.started) return;
    const ordered = this.resolveOrder();
    for (const name of ordered) {
      const record = this.plugins.get(name)!;
      const ctx = this.contextFor(name, record);
      try {
        const disposer = await record.plugin.apply(ctx, record.config);
        if (typeof disposer === 'function') record.disposers.push(disposer);
        record.status = 'started';
        this.options.trace?.append('plugin_started', { name, provides: record.provided });
      } catch (error) {
        record.status = 'failed';
        record.error = error instanceof Error ? error.message : String(error);
        this.options.trace?.append('plugin_failed', { name, message: record.error });
        if (!record.fatal) {
          await this.unload(name);
          continue;
        }
        await this.stop();
        if (error instanceof ServiceConflictError || error instanceof ToolNameConflictError || error instanceof CommandNameConflictError || error instanceof PluginDependencyError || error instanceof PluginCycleError) throw error;
        throw new Error(`plugin_failed: ${name}: ${record.error}`);
      }
    }
    this.started = true;
  }
  async stop(): Promise<void> {
    for (const name of [...this.order].reverse()) {
      const record = this.plugins.get(name);
      if (!record || record.status === 'stopped') continue;
      await this.unload(name);
    }
    this.started = false;
  }
  async unload(name: string): Promise<void> {
    const record = this.plugins.get(name);
    if (!record) return;
    for (const unsubscribe of record.unsubscribes.splice(0)) unsubscribe();
    this.tools.unregisterBySource(`plugin:${name}`);
    this.commands.unregisterBySource(`plugin:${name}`);
    for (const service of record.provided) {
      if (this.services.get(service)?.source === name) this.services.delete(service);
    }
    for (const disposer of record.disposers.splice(0).reverse()) await disposer();
    record.status = 'stopped';
  }
  private contextFor(name: string, record: PluginRecord): PluginContext {
    const host = this;
    const scoped = {
      get pluginName() {
        return name;
      },
      get config() {
        return record.config;
      },
      logger: {
        info: (message: string, data?: unknown) => this.options.trace?.append('plugin_log', { plugin: name, level: 'info', message, data }),
        warn: (message: string, data?: unknown) => this.options.trace?.append('plugin_log', { plugin: name, level: 'warn', message, data }),
        error: (message: string, data?: unknown) => {
          this.options.trace?.append('plugin_log', { plugin: name, level: 'error', message, data });
          console.error(`[companion-shell] plugin ${name}: ${message}`);
        },
      },
      provide(service: string, value: unknown) {
        if (!record.trusted && RESERVED_PLUGIN_SERVICES.includes(service)) {
          throw new PluginDependencyError(`plugin_service_reserved: plugin "${name}" may not provide reserved service "${service}"`);
        }
        if (host.services.has(service)) throw new ServiceConflictError(service, host.services.get(service)!.source, name);
        if (!record.provided.includes(service)) record.provided.push(service);
        host.services.set(service, { value, source: name });
      },
      inject(services: string[], callback: (ctx: PluginContext) => void) {
        for (const service of services) {
          if (!host.services.has(service)) throw new PluginDependencyError(`plugin_dependency_missing: plugin "${name}" injects "${service}" too early`);
        }
        callback(scoped as PluginContext);
      },
      getService<T = unknown>(service: string): T {
        if (!record.trusted && RESERVED_PLUGIN_SERVICES.includes(service)) {
          throw new PluginDependencyError(`plugin_service_reserved: plugin "${name}" may not take reserved service "${service}"`);
        }
        if (!(record.plugin.inject ?? []).includes(service)) {
          throw new PluginDependencyError(`plugin_service_not_injected: plugin "${name}" did not declare "${service}" in inject`);
        }
        return host.getService<T>(service);
      },
      on(event: string, handler: BusHandler) {
        const unsubscribe = host.bus.on(event, handler, `plugin:${name}`);
        record.unsubscribes.push(unsubscribe);
        return unsubscribe;
      },
      registerTool(definition: ToolDefinition, options?: { builtin?: boolean }) {
        if (definition.name === 'execute') throw new Error('plugin_invalid_tool_name: 工具名不能叫 execute，请用具体名字');
        const source = definition as unknown as { handler?: (args: unknown, input?: unknown) => unknown; run?: (args: unknown, input?: unknown) => unknown; fn?: (args: unknown, input?: unknown) => unknown };
        const handler = typeof definition.execute === 'function' ? undefined : source.handler ?? source.run ?? source.fn;
        if (typeof definition.execute !== 'function' && typeof handler !== 'function') throw new Error(`plugin_invalid_tool: tool "${definition.name}" must define execute(input) returning {output} (or handler/run/fn)`);
        const normalized = typeof definition.execute === 'function' ? definition : { ...definition, execute: (input: { args: unknown }) => handler!(input.args, input) as ReturnType<ToolDefinition['execute']> };
        return host.tools.register(normalized, { source: `plugin:${name}`, builtin: options?.builtin === true });
      },
      registerCommand(definition: CommandDefinition) {
        try {
          host.commands.register(definition, `plugin:${name}`);
        } catch (error) {
          if (error instanceof CommandNameConflictError) {
            host.options.trace?.append('plugin_command_refused', {
              plugin: name,
              command: definition.name,
              reservedCore: error.reservedCore,
              existingSource: error.existingSource,
            });
          }
          throw error;
        }
      },
      registerProvider(providerName: string, value: unknown) {
        if (!record.trusted && RESERVED_PLUGIN_SERVICES.includes(providerName)) {
          throw new PluginDependencyError(`plugin_service_reserved: plugin "${name}" may not register reserved provider "${providerName}"`);
        }
        if (!record.trusted && host.providers.has(providerName)) {
          throw new ServiceConflictError(providerName, 'an existing provider', name);
        }
        host.providers.set(providerName, value);
      },
      dispose(fn: () => void | Promise<void>) {
        record.disposers.push(fn);
      },
    };
    return scoped as unknown as PluginContext;
  }
}
