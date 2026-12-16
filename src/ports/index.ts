
export interface SharedItem {
  itemHash: string;
  sourceHost: string;
  sourceItem: string;
  collection: string;
  payload: Record<string, unknown>;
  publishedAt: number;
}

export interface SharedRetraction {
  itemHash: string;
  retractedAt: number;
  retractedBy: string;
}

export interface SharedCollection {
  collection: string;
  ownerHost: string;
  readers: string[];
  createdAt: number;
  itemCount: number;
}

export interface SharedMemoryPort {
  publish(items: SharedItem[]): Promise<number>;
  retract(retraction: SharedRetraction): Promise<void>;
  subscribe(collections: string[], options: { readerHost?: string; limit?: number }): Promise<SharedItem[]>;
  subscribeSync?(collections: string[], options?: { readerHost?: string; limit?: number }): SharedItem[];
  explain(itemHash: string): Promise<{ item: SharedItem; retractedAt: number | null } | null>;
  grantReader(collection: string, readerHost: string, actorHost: string): Promise<void>;
  revokeReader(collection: string, readerHost: string, actorHost: string): Promise<void>;
  listCollections(): Promise<SharedCollection[]>;
  listCollectionsSync?(): SharedCollection[];
}
