
export const EVENT_CONTRACT_VERSION = 1;

export const KERNEL_EVENT_TYPES = ['ledger-append', 'prospective-due', 'compile-done', 'candidate-pending', 'health-changed'] as const;

export type KernelEventType = (typeof KERNEL_EVENT_TYPES)[number];

export interface KernelEvent {
  cursor: number;
  type: KernelEventType;
  at: number;
  projectId?: string;
  agentIds?: string[];
  topic?: string;
  payload: Record<string, unknown>;
}

export interface KernelEventFilter {
  project?: string;
  agent?: string;
  topic?: string;
  types?: readonly KernelEventType[];
}

export type KernelEventStreamErrorCode = 'invalid_cursor' | 'cursor_expired' | 'invalid_filter';

export const KERNEL_EVENT_STREAM_ERROR_CODES = ['invalid_cursor', 'cursor_expired', 'invalid_filter'] as const;

export class KernelEventStreamError extends Error {
  readonly oldestCursor?: number;
  readonly headCursor?: number;

  constructor(
    readonly code: KernelEventStreamErrorCode,
    message: string,
    detail: { oldestCursor?: number; headCursor?: number } = {},
  ) {
    super(message);
    this.name = 'KernelEventStreamError';
    this.oldestCursor = detail.oldestCursor;
    this.headCursor = detail.headCursor;
  }
}

export interface KernelEventSubscription {
  readonly cursor: number;
  readonly active: boolean;
  unsubscribe(): void;
}

export const DEFAULT_EVENT_BUFFER_CAPACITY = 1024;

function matchesFilter(event: KernelEvent, filter: KernelEventFilter): boolean {
  if (filter.project !== undefined && event.projectId !== filter.project) return false;
  if (filter.agent !== undefined && !(event.agentIds ?? []).includes(filter.agent)) return false;
  if (filter.topic !== undefined && event.topic !== filter.topic) return false;
  if (filter.types && filter.types.length > 0 && !filter.types.includes(event.type)) return false;
  return true;
}

export class KernelEventStream {
  private readonly capacity: number;
  private readonly buffer: KernelEvent[] = [];
  private readonly listeners = new Set<(event: KernelEvent) => void>();
  private head = 0;

  constructor(options: { capacity?: number } = {}) {
    this.capacity = Math.max(1, Math.trunc(options.capacity ?? DEFAULT_EVENT_BUFFER_CAPACITY));
  }

  get headCursor(): number {
    return this.head;
  }

  get oldestCursor(): number {
    return this.buffer[0]?.cursor ?? this.head + 1;
  }

  emit(input: Omit<KernelEvent, 'cursor'>): KernelEvent {
    const event: KernelEvent = { ...input, cursor: ++this.head };
    this.buffer.push(event);
    if (this.buffer.length > this.capacity) this.buffer.splice(0, this.buffer.length - this.capacity);
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        this.listeners.delete(listener);
      }
    }
    return event;
  }

  subscribe(
    filter: KernelEventFilter,
    onEvent: (event: KernelEvent) => void,
    options: { since?: number } = {},
  ): KernelEventSubscription {
    this.assertFilter(filter);
    const since = options.since ?? this.head;
    this.assertResumable(since);

    let cursor = since;
    let active = true;
    const listeners = this.listeners;
    const consume = (event: KernelEvent): boolean => {
      cursor = event.cursor;
      if (!matchesFilter(event, filter)) return true;
      try {
        onEvent(event);
        return true;
      } catch {
        active = false;
        listeners.delete(listener);
        return false;
      }
    };
    const listener = (event: KernelEvent) => {
      if (active) consume(event);
    };

    for (const event of [...this.buffer]) {
      if (event.cursor <= since) continue;
      if (!consume(event)) break;
    }
    if (active) this.listeners.add(listener);

    return {
      get cursor() {
        return cursor;
      },
      get active() {
        return active;
      },
      unsubscribe() {
        active = false;
        listeners.delete(listener);
      },
    };
  }

  private assertFilter(filter: KernelEventFilter): void {
    if (!filter.types || filter.types.length === 0) return;
    const known = KERNEL_EVENT_TYPES as readonly string[];
    const unknown = (filter.types as readonly string[]).filter((type) => !known.includes(type));
    if (unknown.length > 0) {
      throw new KernelEventStreamError('invalid_filter', `unknown event type(s): ${unknown.join(', ')}`);
    }
  }

  private assertResumable(since: number): void {
    if (!Number.isInteger(since) || since < 0) {
      throw new KernelEventStreamError('invalid_cursor', `since must be a non-negative integer, got ${String(since)}`);
    }
    if (since > this.head) {
      throw new KernelEventStreamError(
        'cursor_expired',
        `cursor ${since} is beyond this stream's head ${this.head}`,
        { oldestCursor: this.oldestCursor, headCursor: this.head },
      );
    }
    if (since < this.oldestCursor - 1) {
      throw new KernelEventStreamError(
        'cursor_expired',
        `cursor ${since} predates the oldest buffered event ${this.oldestCursor}`,
        { oldestCursor: this.oldestCursor, headCursor: this.head },
      );
    }
  }
}
