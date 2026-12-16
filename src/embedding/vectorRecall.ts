import type { EmbeddingProvider } from './EmbeddingProvider.js';

export interface SyncEmbeddingProvider extends EmbeddingProvider {
  embedSync?: (text: string) => Float32Array;
  embedSyncDocument?: (text: string) => Float32Array;
}

