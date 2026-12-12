import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OllamaEmbeddingProvider, type EmbeddingProvider } from 'cogmem';
import {
  EMBEDDING_DIMENSIONS,
  type EmbeddingConfig,
  type EmbeddingStatus,
} from './model.ts';
import { buildInnerProvider, RemoteEmbeddingProvider } from './remote.ts';
import { XenovaEmbeddingProvider } from './xenova.ts';
export interface ShellEmbeddingProvider extends EmbeddingProvider {
  status(): EmbeddingStatus;
  warm(): Promise<void>;
  dispose?(): void;
  embedSync?: (text: string) => Float32Array;
  embedSyncDocument?: (text: string) => Float32Array;
}
export function readEmbeddingApiKey(dataDir: string): string {
  const path = join(dataDir, 'env');
  if (!existsSync(path)) return '';
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^COGMEM_EMBEDDING_API_KEY=(.*)$/u.exec(line);
    if (match) return match[1]!.trim();
  }
  return '';
}
export function resolveEmbeddingDimensions(config: EmbeddingConfig): number {
  if (config.provider === 'local') return EMBEDDING_DIMENSIONS;
  if (config.dimensions !== undefined) return config.dimensions;
  if (config.provider === 'openai') return 1024;
  return new OllamaEmbeddingProvider({ baseUrl: config.baseUrl, model: config.model }).dimensions;
}
export function createEmbeddingProvider(
  config: EmbeddingConfig,
  dataDir: string,
  onState?: (status: EmbeddingStatus) => void,
): ShellEmbeddingProvider {
  if (config.provider === 'local') {
    return new XenovaEmbeddingProvider(dataDir, onState, 15_000, true, config.queryPrefix);
  }
  return new RemoteEmbeddingProvider(
    {
      kind: config.provider,
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey: config.provider === 'openai' ? readEmbeddingApiKey(dataDir) : '',
      dimensions: resolveEmbeddingDimensions(config),
    },
    config.queryPrefix,
    onState,
  );
}
export interface EmbeddingProbeResult {
  ok: boolean;
  dimensions?: number;
  detail: string;
}
export async function probeEmbedding(config: EmbeddingConfig, apiKey: string): Promise<EmbeddingProbeResult> {
  if (config.provider === 'local') {
    return { ok: true, dimensions: EMBEDDING_DIMENSIONS, detail: 'local model is checked by the resident' };
  }
  const dimensions = resolveEmbeddingDimensions(config);
  try {
    const provider = buildInnerProvider({
      kind: config.provider,
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey,
      dimensions,
    });
    const [vector] = await provider.embedBatch(['安装自检：向量探针']);
    if (!vector) return { ok: false, detail: 'provider returned no vector' };
    if (vector.length !== dimensions) {
      return { ok: false, detail: `维度 ${vector.length}，期望 ${dimensions}` };
    }
    return { ok: true, dimensions: vector.length, detail: `${config.provider} returned ${vector.length} dimensions` };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}
