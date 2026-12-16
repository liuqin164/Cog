import Database from 'bun:sqlite';
import { describeSqliteTempDirectoryFailure } from '../utils/SqliteTempDirectory.js';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { SnapshotHeader, SnapshotMeta } from './SnapshotHeader.js';

export interface SnapshotExporterOptions {
  embeddingDimension: number;
  coreVersion?: string;
}

export class SnapshotExporter {
  constructor(private readonly options: SnapshotExporterOptions) {}

  async export(dbPath: string, outputPath: string): Promise<SnapshotMeta> {
    if (dbPath === ':memory:') {
      throw new Error('MemorySnapshot export requires a file-backed sqlite database');
    }
    mkdirSync(dirname(outputPath), { recursive: true });
    const tempPath = join(dirname(outputPath), `.snapshot-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    const db = new Database(dbPath, { readonly: true });
    try {
      db.exec(`VACUUM INTO '${tempPath.replace(/'/g, "''")}'`);
      this.removeForgottenRows(tempPath);
      const dbBytes = readFileSync(tempPath);
      const checksum = createHash('sha256').update(dbBytes).digest('hex');
      const header: SnapshotHeader = {
        version: 1,
        schemaVersion: this.readSchemaVersion(db),
        embeddingDimension: this.options.embeddingDimension,
        neuronCount: this.readNeuronCount(db),
        createdAt: new Date().toISOString(),
        coreVersion: this.options.coreVersion ?? '2.7.1',
        checksum,
      };
      const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
      const prefix = Buffer.alloc(4);
      prefix.writeUInt32LE(headerBytes.length, 0);
      const snapshotBytes = Buffer.concat([prefix, headerBytes, dbBytes]);
      writeFileSync(outputPath, snapshotBytes);
      return {
        header,
        snapshotPath: outputPath,
        byteLength: snapshotBytes.byteLength,
      };
    } finally {
      db.close();
      rmSync(tempPath, { force: true });
    }
  }

  private removeForgottenRows(dbPath: string): void {
    const snapshotDb = new Database(dbPath);
    try {
      snapshotDb.exec(`PRAGMA secure_delete = ON`);
      snapshotDb.exec(`PRAGMA temp_store = MEMORY`);
      snapshotDb.exec(`VACUUM`);
    } catch (error) {
      const tempFailure = describeSqliteTempDirectoryFailure('exporting a snapshot', error);
      if (tempFailure) throw tempFailure;
      throw error;
    } finally {
      snapshotDb.close();
    }
  }

  private readSchemaVersion(db: Database): number {
    try {
      const row = db.prepare(`SELECT value FROM _meta WHERE key = 'schema_version'`).get() as { value?: string } | undefined;
      return Number(row?.value ?? 0);
    } catch {
      return 0;
    }
  }

  private readNeuronCount(db: Database): number {
    try {
      const row = db.prepare(`SELECT COUNT(*) AS count FROM memory_events WHERE event_type = 'RAW_EVENT_RECORDED'`).get() as { count?: number } | undefined;
      return Number(row?.count ?? 0);
    } catch {
      return 0;
    }
  }
}
