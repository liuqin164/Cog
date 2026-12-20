import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Database } from 'bun:sqlite';
import { tableExists } from '../../utils/Values.js';
import {
  compareReleaseVersions,
  isReleaseVersion,
  migrationChecksum,
  readAppliedMigrations,
  recordAppliedMigration,
  type AppliedMigration,
} from './Receipts.js';
import { baseMigration } from './v5_0_0.js';

export interface SchemaMigration {
  version: string;
  description: string;
  schemaVersion: number;
  checksum?: string;
  apply(db: Database): void;
  rebuildDerived?(db: Database): void;
}

export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [baseMigration];

export interface MigrationResult {
  from: string | undefined;
  to: string | undefined;
  applied: string[];
  backup?: string;
}

export interface MigrationOptions {
  dbPath?: string;
  chain?: readonly SchemaMigration[];
}

export interface LedgerProbe {
  count: number;
  maxSeq: number;
  term: string | undefined;
  ids: string[];
}

export function latestMigration(): SchemaMigration {
  return SCHEMA_MIGRATIONS[SCHEMA_MIGRATIONS.length - 1]!;
}

export function latestSchemaVersion(): number {
  return latestMigration().schemaVersion;
}

interface MigrationPlan {
  from: string;
  stampBase: boolean;
  steps: readonly SchemaMigration[];
}

function planMigrations(db: Database, chain: readonly SchemaMigration[]): MigrationPlan | undefined {
  const latest = chain[chain.length - 1]!;
  const releases = readAppliedMigrations(db).filter((entry) => isReleaseVersion(entry.version));
  if (releases.length > 0) {
    const current = [...releases].sort((left, right) => compareReleaseVersions(right.version, left.version))[0]!;
    if (compareReleaseVersions(current.version, latest.version) > 0) {
      throw new Error(`unsupported_development_schema:${current.version}`);
    }
    assertReceiptChecksums(chain, releases);
    const index = chain.findIndex((step) => step.version === current.version);
    if (index < 0) throw new Error(`unknown_schema_release:${current.version}`);
    return { from: current.version, stampBase: false, steps: chain.slice(index + 1) };
  }
  if (readSchemaVersion(db) !== chain[0]!.schemaVersion) return undefined;
  return { from: chain[0]!.version, stampBase: true, steps: chain.slice(1) };
}

export function migrateDatabase(db: Database, options: MigrationOptions = {}): MigrationResult {
  const chain = options.chain ?? SCHEMA_MIGRATIONS;
  const planned = planMigrations(db, chain);
  if (!planned) return { from: undefined, to: undefined, applied: [] };
  if (!planned.stampBase && planned.steps.length === 0) {
    return { from: planned.from, to: planned.from, applied: [] };
  }
  const applied: string[] = [];
  let backup: string | undefined = undefined;
  let failureVersion = planned.from;
  let current = planned;
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('BEGIN IMMEDIATE');
    try {
      const locked = planMigrations(db, chain);
      if (!locked) throw new Error('database_identity_changed');
      current = locked;
      failureVersion = locked.from;
      if (!locked.stampBase && locked.steps.length === 0) {
        db.exec('COMMIT');
        return { from: locked.from, to: locked.from, applied: [] };
      }
      if (options.dbPath && options.dbPath !== ':memory:') {
        backup = writeMigrationBackup(options.dbPath, locked.from);
      }
      const before = probeLedger(db);
      if (locked.stampBase) {
        failureVersion = chain[0]!.version;
        recordAppliedMigration(db, chain[0]!);
        writeSchemaVersion(db, chain[0]!.schemaVersion);
        applied.push(chain[0]!.version);
      }
      for (const step of locked.steps) {
        failureVersion = step.version;
        step.apply(db);
        step.rebuildDerived?.(db);
        recordAppliedMigration(db, step);
        writeSchemaVersion(db, step.schemaVersion);
        applied.push(step.version);
        assertLedgerProbe(db, before, probeLedger(db));
      }
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
      }
      throw error;
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`schema_migration_failed:${failureVersion}:${detail}`);
  }
  return {
    from: current.from,
    to: applied[applied.length - 1] ?? current.from,
    applied,
    backup,
  };
}

export function probeLedgerFile(dbPath: string): LedgerProbe | undefined {
  let db: Database | undefined = undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    return probeLedger(db);
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

export function ledgerProbeMatches(before: LedgerProbe, after: LedgerProbe): boolean {
  if (before.count !== after.count || before.maxSeq !== after.maxSeq) return false;
  if (before.term && before.term !== after.term) return false;
  return sameIds(before.ids, after.ids);
}

function assertReceiptChecksums(chain: readonly SchemaMigration[], receipts: readonly AppliedMigration[]): void {
  for (const receipt of receipts) {
    const step = chain.find((candidate) => candidate.version === receipt.version);
    if (step && receipt.checksum && receipt.checksum !== migrationChecksum(step)) {
      throw new Error(`migration_checksum_mismatch:${receipt.version}`);
    }
  }
}

function readSchemaVersion(db: Database): number {
  try {
    const row = db.prepare(`SELECT value FROM _meta WHERE key = 'schema_version'`).get() as { value?: string } | undefined;
    return Number(row?.value ?? 0);
  } catch {
    return 0;
  }
}

function writeSchemaVersion(db: Database, version: number): void {
  db.exec(`CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  db.prepare(`INSERT OR REPLACE INTO _meta(key, value) VALUES ('schema_version', ?)`).run(String(version));
}

function writeMigrationBackup(dbPath: string, from: string): string {
  const directory = join(dirname(dbPath), 'snapshots');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  const file = join(directory, `pre-migration-${from}-${stamp}-${process.pid}.sqlite`);
  const source = new Database(dbPath, { readonly: true });
  try {
    source.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
  } finally {
    source.close();
  }
  chmodSync(file, 0o600);
  return file;
}

function probeLedger(db: Database): LedgerProbe {
  if (!tableExists(db, 'memory_events')) return { count: 0, maxSeq: 0, term: undefined, ids: [] };
  const totals = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(MAX(global_seq), 0) AS max_seq FROM memory_events
  `).get() as { count: number; max_seq: number };
  const rows = db.prepare(`
    SELECT payload_json FROM memory_events WHERE role = 'user'
    ORDER BY COALESCE(global_seq, 0) DESC LIMIT 50
  `).all() as Array<{ payload_json: string }>;
  let term: string | undefined = undefined;
  for (const row of rows) {
    const text = payloadText(row.payload_json);
    if (!text) continue;
    term = probeTerm(text);
    if (term) break;
  }
  return {
    count: totals.count,
    maxSeq: totals.max_seq,
    term,
    ids: term ? ledgerProbeIds(db, term) : [],
  };
}

function assertLedgerProbe(db: Database, before: LedgerProbe, after: LedgerProbe): void {
  if (before.count !== after.count || before.maxSeq !== after.maxSeq) {
    throw new Error(`ledger_changed:${before.count}->${after.count}`);
  }
  if (before.term && !sameIds(before.ids, ledgerProbeIds(db, before.term))) {
    throw new Error(`recall_probe_changed:${before.term}`);
  }
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function ledgerProbeIds(db: Database, term: string): string[] {
  return (db.prepare(`
    SELECT event_id FROM memory_events WHERE payload_json LIKE ? ORDER BY event_id LIMIT 1000
  `).all(`%${term}%`) as Array<{ event_id: string }>).map((row) => row.event_id);
}

function payloadText(payloadJson: string): string | undefined {
  try {
    const payload = JSON.parse(payloadJson) as { text?: unknown; content?: unknown };
    const value = typeof payload.text === 'string' ? payload.text : payload.content;
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

function probeTerm(text: string): string | undefined {
  const han = text.match(/[\p{Script=Han}]{2,}/u)?.[0];
  if (han) return han.slice(0, 8);
  const latin = text.match(/[A-Za-z][A-Za-z0-9_-]{3,}/u)?.[0];
  return latin ? latin.slice(0, 12) : undefined;
}
