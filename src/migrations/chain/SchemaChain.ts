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

export function migrateDatabase(db: Database, options: MigrationOptions = {}): MigrationResult {
  const chain = options.chain ?? SCHEMA_MIGRATIONS;
  const latest = chain[chain.length - 1]!;
  const releases = readAppliedMigrations(db).filter((entry) => isReleaseVersion(entry.version));
  let from: string;
  let plan: readonly SchemaMigration[];
  let stampBase = false;
  if (releases.length > 0) {
    const current = [...releases].sort((left, right) => compareReleaseVersions(right.version, left.version))[0]!;
    if (compareReleaseVersions(current.version, latest.version) > 0) {
      throw new Error(`unsupported_development_schema:${current.version}`);
    }
    assertReceiptChecksums(chain, releases);
    const index = chain.findIndex((step) => step.version === current.version);
    if (index < 0) throw new Error(`unknown_schema_release:${current.version}`);
    from = current.version;
    plan = chain.slice(index + 1);
  } else {
    if (readSchemaVersion(db) !== chain[0]!.schemaVersion) {
      return { from: undefined, to: undefined, applied: [] };
    }
    from = chain[0]!.version;
    stampBase = true;
    plan = chain.slice(1);
  }
  if (!stampBase && plan.length === 0) return { from, to: from, applied: [] };
  const backup = options.dbPath && options.dbPath !== ':memory:'
    ? writeMigrationBackup(db, options.dbPath, from)
    : undefined;
  const before = probeLedger(db);
  let applying = from;
  try {
    db.transaction(() => {
      if (stampBase) {
        applying = chain[0]!.version;
        recordAppliedMigration(db, chain[0]!);
        writeSchemaVersion(db, chain[0]!.schemaVersion);
      }
      for (const step of plan) {
        applying = step.version;
        step.apply(db);
        step.rebuildDerived?.(db);
        recordAppliedMigration(db, step);
        writeSchemaVersion(db, step.schemaVersion);
      }
      assertLedgerProbe(db, before, probeLedger(db));
    })();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`schema_migration_failed:${applying}:${detail}`);
  }
  return {
    from,
    to: plan[plan.length - 1]?.version ?? from,
    applied: [...(stampBase ? [chain[0]!.version] : []), ...plan.map((step) => step.version)],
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

function writeMigrationBackup(db: Database, dbPath: string, from: string): string {
  const directory = join(dirname(dbPath), 'snapshots');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  const file = join(directory, `pre-migration-${from}-${stamp}-${process.pid}.sqlite`);
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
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
