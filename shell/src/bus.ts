export type BusResult = void | {
  block?: boolean;
  stop?: boolean;
  terminate?: boolean;
  reason?: string;
  value?: unknown;
  hookFailed?: boolean;
  [key: string]: unknown;
};
export type BusHandler = (payload: any, ctx: any) => unknown;
export interface BusTraceSink {
  append(kind: string, record?: Record<string, unknown>, now?: number): void;
}
export interface EventBusOptions {
  trace?: BusTraceSink;
}
export class EventBus {
  private readonly handlers = new Map<string, Array<{ id: number; handler: BusHandler; label?: string }>>();
  private nextId = 1;
  constructor(private readonly options: EventBusOptions = {}) {}
  on(event: string, handler: BusHandler, label?: string): () => void {
    const entry = { id: this.nextId++, handler, label };
    const list = this.handlers.get(event) ?? [];
    list.push(entry);
    this.handlers.set(event, list);
    return () => {
      const current = this.handlers.get(event);
      if (!current) return;
      const index = current.findIndex((item) => item.id === entry.id);
      if (index >= 0) current.splice(index, 1);
    };
  }
  listenerCount(event: string): number {
    return this.handlers.get(event)?.length ?? 0;
  }
  async emit(event: string, payload: any, ctx: any = {}): Promise<BusResult> {
    const list = this.handlers.get(event);
    if (!list || list.length === 0) return undefined;
    let last: BusResult = undefined;
    let failure: BusResult = undefined;
    for (const { handler, label } of [...list]) {
      let result: BusResult;
      try {
        result = (await handler(payload, ctx)) as BusResult;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.options.trace?.append('bus_handler_failed', { event, label, message });
        failure ??= { block: true, reason: `hook_failed:${event}: ${message}`, hookFailed: true };
        continue;
      }
      if (result === undefined || result === null) continue;
      last = result;
      if (result.block || result.stop || result.terminate) return result;
    }
    return failure ?? last;
  }
  async pipeline(name: string, value: unknown, ctx: any = {}): Promise<unknown> {
    const list = this.handlers.get(name);
    if (!list || list.length === 0) return value;
    let current = value;
    for (const { handler, label } of [...list]) {
      let result: unknown;
      try {
        result = await handler(current, ctx);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.options.trace?.append('bus_handler_failed', { event: name, label, message });
        continue;
      }
      if (result === undefined || result === null) continue;
      if (typeof result === 'object' && 'value' in result) current = (result as { value: unknown }).value;
      else current = result;
    }
    return current;
  }
}
