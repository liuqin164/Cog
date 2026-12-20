
import type Database from 'bun:sqlite';

import {
  installFinalSchema,
  multidimensionalMemoryGraph374Issue,
} from './FinalSchemaInstall.js';
import { tableExists } from '../../utils/Values.js';
import { SCHEMA_MIGRATIONS, latestMigration, latestSchemaVersion } from '../chain/SchemaChain.js';
import { compareReleaseVersions, isReleaseVersion, migrationChecksum, readAppliedMigrations } from '../chain/Receipts.js';

export const LATEST_SCHEMA_VERSION = latestSchemaVersion();

export function createFinalSchema(db: Database): void {
  db.exec('PRAGMA temp_store = MEMORY');
  db.transaction(() => installFinalSchema(db))();
}

function finalSchemaIssue(db: Database): string | undefined {
  return multidimensionalMemoryGraph374Issue(db);
}

export function hasUserSchema(db: Database): boolean {
  const tables = (db.prepare(`
    SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
  `).all() as Array<{ name: string }>).map((row) => row.name);
  return tables.some((name) => name !== '_cogmem_bootstrap_state');
}

const UNMARKED_DATABASE_GRACE_MS = 1000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function assertSupportedDatabase(db: Database): void {
  const deadline = Date.now() + UNMARKED_DATABASE_GRACE_MS;
  for (;;) {
    try {
      assertSupportedDatabaseOnce(db);
      return;
    } catch (error) {
      const racy = error instanceof Error
        && error.message.startsWith('unsupported_database_identity')
        && hasUserSchema(db);
      if (!racy || Date.now() >= deadline) throw error;
      sleepSync(50);
    }
  }
}

function assertSupportedDatabaseOnce(db: Database): void {
  if (tableExists(db, '_schema_migrations')) {
    const applied = readAppliedMigrations(db);
    const releases = applied.filter((entry) => isReleaseVersion(entry.version));
    if (releases.length > 0) {
      const current = [...releases].sort((left, right) => compareReleaseVersions(right.version, left.version))[0]!;
      const latest = latestMigration();
      const order = compareReleaseVersions(current.version, latest.version);
      if (order > 0) throw new Error(`unsupported_development_schema:${current.version}`);
      if (order < 0) throw new Error(`migration_required:${current.version}`);
      for (const receipt of releases) {
        const step = SCHEMA_MIGRATIONS.find((candidate) => candidate.version === receipt.version);
        if (step && receipt.checksum && receipt.checksum !== migrationChecksum(step)) {
          throw new Error(`migration_checksum_mismatch:${receipt.version}`);
        }
      }
      if (readsSchemaVersion(db) === LATEST_SCHEMA_VERSION) return;
      assertFinalSchema(db);
      return;
    }
    const versions = applied.map((entry) => entry.version).sort((left, right) => Number(left) - Number(right));
    if (versions.length > 0) {
      const newer = versions.find((version) => Number(version) > LATEST_SCHEMA_VERSION);
      if (newer) throw new Error(`unsupported_development_schema:${newer}`);
      if (versions.some((version) => Number(version) === LATEST_SCHEMA_VERSION)) {
        if (readsSchemaVersion(db) === LATEST_SCHEMA_VERSION) return;
        assertFinalSchema(db);
        return;
      }
      throw new Error(refusalMessage(versions[versions.length - 1]));
    }
  }

  if (readsSchemaVersion(db) === LATEST_SCHEMA_VERSION) return;
  throw new Error(unknownIdentityMessage());
}

function assertFinalSchema(db: Database): void {
  const issue = finalSchemaIssue(db);
  if (issue === undefined) return;
  if (issue.startsWith('trigger_definition:trg_memory_atlas_dirty_')
    || issue.startsWith('trigger_missing:trg_memory_atlas_dirty_')) return;
  throw new Error(`final_schema_postcondition_failed:0032:${issue}`);
}

function unknownIdentityMessage(): string {
  return 'unsupported_database_identity - this file has tables Cog 5.0 does not recognise and no '
    + 'Cog version marker, so 5.0 will not open it. Point 5.0 at a new database path (a new `db_path` in the '
    + 'config, or --db for one command), or check that this is the file you meant. This file has not been changed.';
}

function refusalMessage(latest: string): string {
  return `no_upgrade_path:${latest} - this database predates the 5.0 schema and this release does not upgrade an old database. `
    + 'Keep it for the install that created it, or point 5.0 at a new database path (a new `db_path` in the config, or --db for one command) '
    + 'and import history exported from the old install. This file has not been changed.';
}

function readsSchemaVersion(db: Database): number {
  try {
    const row = db.prepare(`SELECT value FROM _meta WHERE key = 'schema_version'`).get() as { value?: string } | undefined;
    return Number(row?.value ?? 0);
  } catch {
    return 0;
  }
}
