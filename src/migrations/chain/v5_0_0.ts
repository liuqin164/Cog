import type Database from 'bun:sqlite';
import { recordAppliedMigration } from './Receipts.js';
import type { SchemaMigration } from './SchemaChain.js';

export const baseMigration: SchemaMigration = {
  version: '5.0.0',
  description: '5.0 frozen schema',
  schemaVersion: 34,
  checksum: 'e04555a418ddaf310fbfb67d16629714b502baec979ff00a820176c5b87c4ab5',
  apply(): void {},
};

export function recordBaseMigration(db: Database): void {
  recordAppliedMigration(db, baseMigration);
}
