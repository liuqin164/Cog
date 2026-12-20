import type Database from 'bun:sqlite';
import { recordAppliedMigration } from './Receipts.js';
import type { SchemaMigration } from './SchemaChain.js';

export const baseMigration: SchemaMigration = {
  version: '5.0.0',
  description: '5.0 frozen schema',
  schemaVersion: 34,
  checksum: '81df0bfbf96f8a855104941689212c2d66bce21cd5bcde50814188f705b9f490',
  apply(): void {},
};

export function recordBaseMigration(db: Database): void {
  recordAppliedMigration(db, baseMigration);
}
