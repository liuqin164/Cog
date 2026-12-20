import { describe, expect, test } from 'bun:test';
import Database from 'bun:sqlite';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { createMemoryKernel } from '../src/factory.js';
import { migrateDatabase, probeLedgerFile, SCHEMA_MIGRATIONS, type SchemaMigration } from '../src/migrations/chain/SchemaChain.js';
import { migrationChecksum } from '../src/migrations/chain/Receipts.js';
import { writeSchemaFiveDatabase } from './fixtures/schema-5.0.js';
import { makeTempDir } from './helpers/tmp.js';

function tempPath(): string {
  return join(makeTempDir('cogmem-schema-chain-'), 'memory.db');
}

function step(
  version: string,
  schemaVersion: number,
  apply: (db: Database) => void,
  rebuildDerived?: (db: Database) => void,
): SchemaMigration {
  return { version, description: version, schemaVersion, apply, ...(rebuildDerived ? { rebuildDerived } : {}) };
}

function scalar(db: Database, sql: string): unknown {
  return (db.prepare(sql).get() as { value?: unknown } | null)?.value ?? null;
}

describe('the 5.0 migration chain', () => {
  test('a 5.0 database with no receipts is stamped, backed up, and keeps its ledger', () => {
    const path = writeSchemaFiveDatabase(tempPath(), [
      { eventId: 'evt-resident-1', text: '我住在杭州。' },
    ]);
    const directory = dirname(path);

    createMemoryKernel({ dbPath: path }).close();

    const db = new Database(path, { readonly: true });
    const receipts = db.prepare(`SELECT version FROM _schema_migrations ORDER BY version`).all() as Array<{ version: string }>;
    const count = scalar(db, `SELECT COUNT(*) AS value FROM memory_events`);
    const marker = scalar(db, `SELECT value FROM _meta WHERE key='schema_version'`);
    db.close();

    expect(receipts.map((receipt) => receipt.version)).toEqual(['5.0.0']);
    expect(count).toBe(1);
    expect(Number(marker)).toBe(34);
    expect(readdirSync(join(directory, 'snapshots')).filter((name) => name.startsWith('pre-migration-5.0.0-'))).toHaveLength(1);
    expect(probeLedgerFile(path)?.ids).toEqual(['evt-resident-1']);
  });

  test('a stamped 5.0 database opens again without a second migration or backup', () => {
    const path = tempPath();
    createMemoryKernel({ dbPath: path }).close();
    createMemoryKernel({ dbPath: path }).close();

    expect(existsSync(join(dirname(path), 'snapshots'))).toBe(false);
  });

  test('a jump across releases runs every step in order and updates the marker', () => {
    const path = tempPath();
    createMemoryKernel({ dbPath: path }).close();
    const order: string[] = [];
    const chain = [
      SCHEMA_MIGRATIONS[0]!,
      step('5.1.0', 35, (db) => {
        order.push('5.1.0:apply');
        db.exec('CREATE TABLE chain_probe_51 (id TEXT)');
      }, () => order.push('5.1.0:rebuild')),
      step('6.0.0', 36, (db) => {
        order.push('6.0.0:apply');
        db.exec('CREATE TABLE chain_probe_60 (id TEXT)');
      }),
    ];

    const db = new Database(path);
    const result = migrateDatabase(db, { dbPath: path, chain });
    const receipts = db.prepare(`SELECT version FROM _schema_migrations ORDER BY version`).all() as Array<{ version: string }>;
    const marker = scalar(db, `SELECT value FROM _meta WHERE key='schema_version'`);
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'chain_probe_%' ORDER BY name`).all() as Array<{ name: string }>;
    db.close();

    expect(result.applied).toEqual(['5.1.0', '6.0.0']);
    expect(result.to).toBe('6.0.0');
    expect(order).toEqual(['5.1.0:apply', '5.1.0:rebuild', '6.0.0:apply']);
    expect(receipts.map((receipt) => receipt.version)).toEqual(['5.0.0', '5.1.0', '6.0.0']);
    expect(Number(marker)).toBe(36);
    expect(tables.map((table) => table.name)).toEqual(['chain_probe_51', 'chain_probe_60']);
  });

  test('a failing step rolls the database back and leaves the backup', () => {
    const path = tempPath();
    const kernel = createMemoryKernel({ dbPath: path });
    kernel.eventStore.append({
      eventId: 'evt-rollback',
      streamId: 'thread-rollback',
      streamType: 'thread',
      eventType: 'MESSAGE',
      projectId: 'companion-test',
      role: 'user',
      occurredAt: 1,
      payload: { text: '回滚前的内容。' },
    });
    kernel.close();
    const chain = [
      SCHEMA_MIGRATIONS[0]!,
      step('5.1.0', 35, (db) => {
        db.exec('CREATE TABLE chain_rollback_probe (id TEXT)');
        throw new Error('boom');
      }),
    ];

    const db = new Database(path);
    expect(() => migrateDatabase(db, { dbPath: path, chain })).toThrow(/schema_migration_failed:5\.1\.0:boom/);
    const table = scalar(db, `SELECT name AS value FROM sqlite_master WHERE name='chain_rollback_probe'`);
    const receipt = scalar(db, `SELECT version AS value FROM _schema_migrations WHERE version='5.1.0'`);
    const count = scalar(db, `SELECT COUNT(*) AS value FROM memory_events`);
    db.close();

    expect(table).toBeNull();
    expect(receipt).toBeNull();
    expect(count).toBe(1);
    expect(readdirSync(join(dirname(path), 'snapshots')).filter((name) => name.startsWith('pre-migration-5.0.0-'))).toHaveLength(1);
  });

  test('a migration that rewrites the ledger is rolled back by the probe', () => {
    const path = tempPath();
    const kernel = createMemoryKernel({ dbPath: path });
    kernel.eventStore.append({
      eventId: 'evt-probe',
      streamId: 'thread-probe',
      streamType: 'thread',
      eventType: 'MESSAGE',
      projectId: 'companion-test',
      role: 'user',
      occurredAt: 1,
      payload: { text: '杭州今天下雨。' },
    });
    kernel.close();
    const chain = [
      SCHEMA_MIGRATIONS[0]!,
      step('5.1.0', 35, (db) => {
        db.exec(`UPDATE memory_events SET payload_json='{"text":"被改写的内容。"}'`);
      }),
      step('6.0.0', 36, (db) => {
        db.exec(`UPDATE memory_events SET payload_json='{"text":"杭州今天下雨。"}'`);
      }),
    ];

    const db = new Database(path);
    expect(() => migrateDatabase(db, { dbPath: path, chain })).toThrow(/recall_probe_changed/);
    const payload = scalar(db, `SELECT payload_json AS value FROM memory_events WHERE event_id='evt-probe'`);
    const receipt = scalar(db, `SELECT version AS value FROM _schema_migrations WHERE version='5.1.0'`);
    db.close();

    expect(String(payload)).toContain('杭州今天下雨');
    expect(receipt).toBeNull();
  });

  test('an applied receipt whose checksum no longer matches is refused', () => {
    const path = tempPath();
    createMemoryKernel({ dbPath: path }).close();
    const db = new Database(path);
    db.exec(`UPDATE _schema_migrations SET checksum='tampered' WHERE version='5.0.0'`);

    expect(() => migrateDatabase(db)).toThrow(/migration_checksum_mismatch:5\.0\.0/);
    db.close();
  });

  test('every shipped step pins a checksum over its apply body', () => {
    for (const shipped of SCHEMA_MIGRATIONS) {
      const { checksum, ...raw } = shipped;
      expect(checksum).toBe(migrationChecksum(raw));
    }
  });

  test('an applied step whose apply body changed is refused', () => {
    const path = tempPath();
    createMemoryKernel({ dbPath: path }).close();
    const original = step('5.1.0', 35, (db) => {
      db.exec('CREATE TABLE body_probe (id TEXT)');
    });
    const changed = step('5.1.0', 35, (db) => {
      db.exec('CREATE TABLE body_probe_renamed (id TEXT)');
    });
    const db = new Database(path);
    migrateDatabase(db, { dbPath: path, chain: [...SCHEMA_MIGRATIONS, original] });

    expect(() => migrateDatabase(db, { chain: [...SCHEMA_MIGRATIONS, changed] })).toThrow(/migration_checksum_mismatch:5\.1\.0/);
    db.close();
  });

  test('concurrent first opens apply a step once', async () => {
    const path = tempPath();
    createMemoryKernel({ dbPath: path }).close();
    const modulePath = join(import.meta.dir, '..', 'src', 'migrations', 'chain', 'SchemaChain.ts');
    const script = `
      const { Database } = require('bun:sqlite');
      const { migrateDatabase, SCHEMA_MIGRATIONS } = await import(${JSON.stringify(modulePath)});
      const db = new Database(${JSON.stringify(path)});
      const step = {
        version: '5.1.0',
        description: 'concurrent',
        schemaVersion: 35,
        apply(db) {
          db.exec('CREATE TABLE IF NOT EXISTS concurrent_probe (id INTEGER PRIMARY KEY, runs INTEGER NOT NULL)');
          db.exec('INSERT INTO concurrent_probe VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET runs=runs+1');
        },
      };
      migrateDatabase(db, { dbPath: ${JSON.stringify(path)}, chain: [...SCHEMA_MIGRATIONS, step] });
      db.close();
    `;
    const children = Array.from({ length: 6 }, () => Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'pipe' }));
    const outcomes = await Promise.all(children.map(async (child) => ({
      code: await child.exited,
      stderr: await new Response(child.stderr).text(),
    })));
    expect(outcomes.filter((outcome) => outcome.code !== 0)).toEqual([]);

    const db = new Database(path, { readonly: true });
    const receipt = scalar(db, `SELECT COUNT(*) AS value FROM _schema_migrations WHERE version='5.1.0'`);
    const runs = scalar(db, `SELECT runs AS value FROM concurrent_probe WHERE id=1`);
    db.close();

    expect(receipt).toBe(1);
    expect(runs).toBe(1);
    expect(readdirSync(join(dirname(path), 'snapshots')).filter((name) => name.startsWith('pre-migration-5.0.0-'))).toHaveLength(1);
  });

  test('a database from a newer release is refused instead of downgraded', () => {
    const path = tempPath();
    createMemoryKernel({ dbPath: path }).close();
    const db = new Database(path);
    db.prepare(`
      INSERT INTO _schema_migrations(version, description, applied_at) VALUES ('6.0.0', 'future', '2026-01-01T00:00:00.000Z')
    `).run();

    expect(() => migrateDatabase(db)).toThrow(/unsupported_development_schema:6\.0\.0/);
    db.close();
  });
});
