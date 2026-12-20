import { parentPort } from 'node:worker_threads';
import { env, pipeline } from '@huggingface/transformers';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, EMBEDDING_QUERY_PREFIX } from './model.ts';
interface Extract {
  (texts: string | string[], options?: { pooling?: 'mean' | 'cls'; normalize?: boolean }): Promise<{
    data: Float32Array;
    dims?: number[];
  }>;
}
const EMBED_MAX_BATCH = 4;
let extract: Extract | undefined;
let failure: string | undefined;
let queue: Promise<void> = Promise.resolve();
let queryPrefix = EMBEDDING_QUERY_PREFIX;
function enqueue(work: () => Promise<void>): void {
  queue = queue.then(work, work);
}
async function init(modelsRoot: string, allowRemoteModels: boolean, prefix: string): Promise<void> {
  queryPrefix = prefix;
  env.localModelPath = modelsRoot;
  env.cacheDir = modelsRoot;
  env.allowLocalModels = true;
  env.allowRemoteModels = allowRemoteModels;
  env.useBrowserCache = false;
  if (env.backends.onnx.wasm) {
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.proxy = false;
  }
  const startedAt = performance.now();
  try {
    const loaded = await pipeline('feature-extraction', EMBEDDING_MODEL, {
      dtype: 'q8',
      session_options: { enableCpuMemArena: false, enableMemPattern: false },
      progress_callback: (progress: { status?: string; file?: string; progress?: number }) => {
        parentPort?.postMessage({ type: 'progress', ...progress });
      },
    });
    extract = loaded as unknown as Extract;
    parentPort?.postMessage({
      type: 'ready',
      dimensions: EMBEDDING_DIMENSIONS,
      loadMs: Math.round(performance.now() - startedAt),
    });
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    parentPort?.postMessage({ type: 'failed', message: failure });
  }
}
async function embedMany(texts: string[]): Promise<Float32Array[]> {
  if (!extract) throw new Error(failure ?? 'embedding model not loaded');
  if (texts.length === 0) return [];
  const vectors: Float32Array[] = [];
  for (let start = 0; start < texts.length; start += EMBED_MAX_BATCH) {
    const chunk = texts.slice(start, start + EMBED_MAX_BATCH);
    const result = await extract(chunk, { pooling: 'mean', normalize: true });
    const rows = result.dims?.[0] ?? chunk.length;
    const dimensions = result.dims?.[1] ?? Math.floor(result.data.length / rows);
    for (let index = 0; index < rows; index += 1) {
      vectors.push(result.data.slice(index * dimensions, (index + 1) * dimensions));
    }
  }
  return vectors;
}
parentPort?.on('message', (message: Record<string, unknown>) => {
  if (message.type === 'init') {
    enqueue(() => init(String(message.modelsRoot), message.allowRemoteModels !== false, String(message.queryPrefix ?? EMBEDDING_QUERY_PREFIX)));
    return;
  }
  if (message.type === 'embed') {
    const id = Number(message.id);
    const texts = message.texts as string[];
    enqueue(async () => {
      try {
        const vectors = await embedMany(texts);
        parentPort?.postMessage({ type: 'embedded', id, vectors });
      } catch (error) {
        parentPort?.postMessage({ type: 'embed_failed', id, message: error instanceof Error ? error.message : String(error) });
      }
    });
    return;
  }
  if (message.type === 'embedSync') {
    const sab = message.sab as SharedArrayBuffer;
    const prefix = message.prefix !== false;
    const flag = new Int32Array(sab, 0, 1);
    const out = new Float32Array(sab, 4);
    enqueue(async () => {
      try {
        const text = String(message.text);
        const [vector] = await embedMany([prefix ? queryPrefix + text : text]);
        if (vector && vector.length === out.length) out.set(vector);
        Atomics.store(flag, 0, vector && vector.length === out.length ? 1 : -1);
      } catch {
        Atomics.store(flag, 0, -1);
      }
      Atomics.notify(flag, 0);
    });
  }
});
