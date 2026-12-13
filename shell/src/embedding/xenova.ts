import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type { EmbeddingProvider } from 'cogmem';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  EMBEDDING_QUERY_PREFIX,
  embeddingModelsRoot,
  type EmbeddingState,
  type EmbeddingStatus,
} from './model.ts';
export type { EmbeddingState, EmbeddingStatus } from './model.ts';
type Pending = { resolve: (vectors: Float32Array[]) => void; reject: (error: Error) => void };
const EMPTY = new Float32Array(0);
export function embeddingWorkerScript(): string {
  return fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url));
}
export class XenovaEmbeddingProvider implements EmbeddingProvider {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  readonly modelId = EMBEDDING_MODEL;
  private worker?: Worker;
  private ready?: Promise<void>;
  private resolveReady?: () => void;
  private rejectReady?: (error: Error) => void;
  private state: EmbeddingState = 'idle';
  private disposed = false;
  private detail?: string;
  private loadMs?: number;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  constructor(
    private readonly dataDir: string,
    private readonly onState?: (status: EmbeddingStatus) => void,
    private readonly syncTimeoutMs = 15_000,
    private readonly allowRemoteModels = true,
    private readonly queryPrefix = EMBEDDING_QUERY_PREFIX,
  ) {}
  status(): EmbeddingStatus {
    return {
      state: this.state,
      modelId: this.modelId,
      dimensions: this.dimensions,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(this.loadMs !== undefined ? { loadMs: this.loadMs } : {}),
    };
  }
  warm(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.setState('loading');
    try {
      this.worker = new Worker(embeddingWorkerScript());
    } catch (error) {
      this.fail(error);
      return this.ready;
    }
    this.worker.on('message', (message: Record<string, unknown>) => this.onMessage(message));
    this.worker.on('error', (error) => this.fail(error));
    this.worker.on('exit', (code) => {
      if (!this.disposed) this.fail(new Error(`embedding worker exited with code ${code}`));
    });
    this.worker.unref();
    this.worker.postMessage({
      type: 'init',
      modelsRoot: embeddingModelsRoot(this.dataDir),
      allowRemoteModels: this.allowRemoteModels,
      queryPrefix: this.queryPrefix,
    });
    return this.ready;
  }
  async embed(text: string): Promise<Float32Array> {
    const [vector] = await this.embedBatch([this.queryPrefix + text]);
    if (!vector) throw new Error('embedding returned no vector');
    return vector;
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    await this.whenReady();
    const id = this.nextId++;
    const response = new Promise<Float32Array[]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.worker!.postMessage({ type: 'embed', id, texts });
    return response;
  }
  readonly embedSync = (text: string): Float32Array => {
    return this.embedSyncWith(text, true);
  };
  readonly embedSyncDocument = (text: string): Float32Array => {
    return this.embedSyncWith(text, false);
  };
  private embedSyncWith(text: string, prefix: boolean): Float32Array {
    if (this.state !== 'active' || !this.worker) return EMPTY;
    const sab = new SharedArrayBuffer(4 + this.dimensions * 4);
    const flag = new Int32Array(sab, 0, 1);
    const out = new Float32Array(sab, 4);
    this.worker.postMessage({ type: 'embedSync', text, sab, prefix });
    const waited = Atomics.wait(flag, 0, 0, this.syncTimeoutMs);
    if (waited !== 'ok' || Atomics.load(flag, 0) !== 1) return EMPTY;
    return out.slice();
  }
  dispose(): void {
    this.disposed = true;
    const worker = this.worker;
    this.worker = undefined;
    this.rejectReady?.(new Error('embedding_unavailable: worker_not_ready: provider disposed'));
    for (const pending of this.pending.values()) pending.reject(new Error('embedding_unavailable: worker_not_ready: provider disposed'));
    this.pending.clear();
    if (worker && this.state === 'degraded') void worker.terminate().catch(() => {});
  }
  private whenReady(): Promise<void> {
    if (this.state === 'active') return Promise.resolve();
    if (this.ready) return this.ready;
    return Promise.reject(new Error('embedding_unavailable: worker_not_ready: provider was not warmed'));
  }
  private onMessage(message: Record<string, unknown>): void {
    if (this.disposed) return;
    switch (message.type) {
      case 'ready':
        this.loadMs = Number(message.loadMs ?? 0);
        this.setState('active');
        this.resolveReady?.();
        return;
      case 'failed':
        this.fail(new Error(String(message.message ?? 'embedding model failed to load')), 'model_load_failed');
        return;
      case 'progress':
        return;
      case 'embedded': {
        const pending = this.pending.get(Number(message.id));
        if (!pending) return;
        this.pending.delete(Number(message.id));
        pending.resolve((message.vectors as Float32Array[]).map((vector) => new Float32Array(vector)));
        return;
      }
      case 'embed_failed': {
        const pending = this.pending.get(Number(message.id));
        if (!pending) return;
        this.pending.delete(Number(message.id));
        pending.reject(new Error(`embedding_unavailable: inference_failed: ${String(message.message ?? 'embedding failed')}`));
        return;
      }
    }
  }
  private fail(error: unknown, reason: 'worker_not_ready' | 'model_load_failed' = 'worker_not_ready'): void {
    if (this.disposed) return;
    const message = error instanceof Error ? error.message : String(error);
    this.detail = `${reason}: ${message}`;
    this.setState('degraded');
    this.rejectReady?.(new Error(`embedding_unavailable: ${this.detail}`));
    for (const pending of this.pending.values()) pending.reject(new Error(`embedding_unavailable: ${this.detail}`));
    this.pending.clear();
  }
  private setState(state: EmbeddingState): void {
    this.state = state;
    this.onState?.(this.status());
  }
}
