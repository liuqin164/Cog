import { createHash } from 'node:crypto';
import type Database from 'bun:sqlite';
import { tableExists } from '../../utils/Values.js';
import type { SchemaMigration } from './SchemaChain.js';

export interface AppliedMigration {
  version: string;
  checksum?: string | null;
}

export function isReleaseVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+$/u.test(version);
}

export function compareReleaseVersions(leftVersion: string, rightVersion: string): number {
  const left = leftVersion.split('.').map(Number);
  const right = rightVersion.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function readAppliedMigrations(db: Database): AppliedMigration[] {
  if (!tableExists(db, '_schema_migrations')) return [];
  const columns = db.prepare(`PRAGMA table_info(_schema_migrations)`).all() as Array<{ name: string }>;
  const hasChecksum = columns.some((column) => column.name === 'checksum');
  return db.prepare(`SELECT version${hasChecksum ? ', checksum' : ''} FROM _schema_migrations`).all() as AppliedMigration[];
}

export function migrationChecksum(migration: SchemaMigration): string {
  return migration.checksum ?? createHash('sha256')
    .update([migration.version, migration.description, String(migration.schemaVersion), migration.apply.toString()].join('\n'))
    .digest('hex');
}

export function recordAppliedMigration(db: Database, migration: SchemaMigration, appliedAt = new Date()): void {
  db.prepare(`
    INSERT OR REPLACE INTO _schema_migrations(version, description, applied_at, checksum)
    VALUES (?, ?, ?, ?)
  `).run(migration.version, migration.description, appliedAt.toISOString(), migrationChecksum(migration));
}
