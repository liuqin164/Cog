import Database from 'bun:sqlite';
import { randomUUID } from 'crypto';
import { registerDerivation } from '../governance/DerivationLedger.js';

export type SedimentLayer = 'global' | 'node' | 'topic';
export type SedimentKind = 'conclusion' | 'decision' | 'residual';
export type SedimentStatus = 'active' | 'superseded' | 'dirty' | 'rejected' | 'archived';
export type SedimentTier = 'hot' | 'warm' | 'archive';
const WARM_MS = 7 * 24 * 60 * 60 * 1000;
const ARCHIVE_MS = 30 * 24 * 60 * 60 * 1000;

export interface SedimentAnchor {
  eventId: string;
  at: number;
}

export interface SedimentRecord {
  sedimentId: string;
  layer: SedimentLayer;
  kind: SedimentKind;
  scopeKey: string;
  projectId?: string;
  text: string;
  confidence: number;
  status: SedimentStatus;
  tier: SedimentTier;
  anchors: SedimentAnchor[];
  supersededBySedimentId?: string;
  dirtyReason?: string;
  lastRecalledAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface SedimentInput {
  sedimentId?: string;
  layer: SedimentLayer;
  kind: SedimentKind;
  scopeKey: string;
  projectId?: string;
  text: string;
  confidence: number;
  status?: SedimentStatus;
  anchors: SedimentAnchor[];
  createdAt?: number;
  updatedAt?: number;
}

type SedimentRow = {
  sediment_id: string;
  layer: SedimentLayer;
  kind: SedimentKind;
  scope_key: string;
  project_id: string | null;
  text: string;
  confidence: number;
  status: SedimentStatus;
  tier: SedimentTier;
  anchors_json: string;
  superseded_by: string | null;
  dirty_reason: string | null;
  last_recalled_at: number | null;
  created_at: number;
  updated_at: number;
};

export class SedimentStore {
  private readonly db: Database;
  constructor(dbOrPath: Database | string = ':memory:') {
    this.db = typeof dbOrPath === 'string' ? new Database(dbOrPath) : dbOrPath;
    this.initSchema();
  }
  getDatabase(): Database { return this.db; }
  initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sediments (
        sediment_id TEXT PRIMARY KEY,
        layer TEXT NOT NULL,
        kind TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        project_id TEXT,
        text TEXT NOT NULL,
        confidence REAL NOT NULL,
        status TEXT NOT NULL,
        tier TEXT NOT NULL DEFAULT 'hot',
        anchors_json TEXT NOT NULL,
        superseded_by TEXT,
        dirty_reason TEXT,
        last_recalled_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sediments_scope ON sediments(layer, scope_key, status);
      CREATE INDEX IF NOT EXISTS idx_sediments_project ON sediments(project_id, layer);
      CREATE VIRTUAL TABLE IF NOT EXISTS sediments_fts USING fts5(text, content='sediments', content_rowid='rowid');
      CREATE TRIGGER IF NOT EXISTS sediments_ai AFTER INSERT ON sediments BEGIN
        INSERT INTO sediments_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS sediments_ad AFTER DELETE ON sediments BEGIN
        INSERT INTO sediments_fts(sediments_fts, rowid, text) VALUES('delete', old.rowid, old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS sediments_au AFTER UPDATE ON sediments BEGIN
        INSERT INTO sediments_fts(sediments_fts, rowid, text) VALUES('delete', old.rowid, old.text);
        INSERT INTO sediments_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
    `);
    this.ensureColumn('tier', `TEXT NOT NULL DEFAULT 'hot'`);
    this.ensureColumn('last_recalled_at', 'INTEGER');
  }
  private ensureColumn(column: string, definition: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(sediments)`).all() as Array<{ name: string }>;
    if (columns.some((item) => item.name === column)) return;
    this.db.exec(`ALTER TABLE sediments ADD COLUMN ${column} ${definition}`);
  }
  insert(input: SedimentInput): SedimentRecord {
    const now = Date.now();
    const rec: SedimentRecord = {
      sedimentId: input.sedimentId || `sed-${randomUUID()}`,
      layer: input.layer,
      kind: input.kind,
      scopeKey: input.scopeKey,
      projectId: input.projectId,
      text: input.text,
      confidence: input.confidence,
      status: input.status ?? 'active',
      tier: 'hot',
      anchors: input.anchors,
      createdAt: input.createdAt ?? now,
      updatedAt: input.updatedAt ?? now,
    };
    this.db.prepare(`
      INSERT INTO sediments (sediment_id, layer, kind, scope_key, project_id, text, confidence, status, anchors_json, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `).run(rec.sedimentId, rec.layer, rec.kind, rec.scopeKey, rec.projectId ?? null, rec.text, rec.confidence, rec.status, JSON.stringify(rec.anchors), rec.createdAt, rec.updatedAt);
    registerDerivation(this.db, { kind: 'sediments', derivedId: rec.sedimentId, sourceEventIds: rec.anchors.map(a=>a.eventId), projectId: rec.projectId, createdAt: rec.createdAt });
    return rec;
  }
  getById(id: string): SedimentRecord | null {
    const row = this.db.prepare(`SELECT * FROM sediments WHERE sediment_id = ?`).get(id) as SedimentRow | null;
    return row ? this.mapRow(row) : null;
  }
  listByScope(layer: SedimentLayer, scopeKey: string, options?: { kind?: SedimentKind; includeDirty?: boolean; projectId?: string }): SedimentRecord[] {
    const params: any[] = [layer, scopeKey];
    let sql = `SELECT * FROM sediments WHERE layer=? AND scope_key=?`;
    if (options?.projectId) { sql += ` AND project_id=?`; params.push(options.projectId); }
    if (options?.kind) { sql += ` AND kind=?`; params.push(options.kind); }
    if (!options?.includeDirty) { sql += ` AND status IN ('active')`; }
    sql += ` ORDER BY updated_at DESC, sediment_id DESC`;
    return (this.db.prepare(sql).all(...params) as SedimentRow[]).map(r=>this.mapRow(r));
  }
  listGlobal(projectId?: string): SedimentRecord[] {
    const params: string[] = [];
    let sql = `SELECT * FROM sediments WHERE layer='global' AND status='active'`;
    if (projectId) { sql += ` AND (project_id IS NULL OR project_id=?)`; params.push(projectId); }
    sql += ` ORDER BY updated_at DESC`;
    const records = (this.db.prepare(sql).all(...params) as SedimentRow[]).map(r=>this.mapRow(r));
    this.touchRecalled(records.map((record) => record.sedimentId));
    return records;
  }
  findRelevant(query: string, projectId?: string, limit: number = 5): SedimentRecord[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const ftsQuery = trimmed.split(/\s+/).slice(0, 8).join(' OR ');
    const params: any[] = [ftsQuery];
    let sql = `SELECT s.* FROM sediments_fts f JOIN sediments s ON s.rowid=f.rowid WHERE sediments_fts MATCH ? AND s.status='active'`;
    if (projectId) { sql += ` AND (s.project_id IS NULL OR s.project_id=?)`; params.push(projectId); }
    sql += ` ORDER BY s.confidence DESC, s.updated_at DESC LIMIT ?`;
    params.push(limit);
    const fallback = (): SedimentRecord[] => {
      const params: string[] = [];
      let sql = `SELECT * FROM sediments WHERE status='active'`;
      if (projectId) { sql += ` AND (project_id IS NULL OR project_id=?)`; params.push(projectId); }
      sql += ` LIMIT 100`;
      const rows = this.db.prepare(sql).all(...params) as SedimentRow[];
      const toks = trimmed.toLowerCase().split(/\s+/);
      const grams = new Set<string>();
      for (const run of trimmed.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
        for (let i = 0; i + 1 < run.length; i += 1) grams.add(run.slice(i, i + 2));
      }
      const found = rows.map((r) => {
        const lower = r.text.toLowerCase();
        const direct = toks.filter((t) => lower.includes(t)).length;
        const overlap = [...grams].filter((g) => lower.includes(g)).length;
        return { r, score: direct * 10 + overlap };
      }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => this.mapRow(x.r));
      this.touchRecalled(found.map((record) => record.sedimentId));
      return found;
    };
    try {
      const rows = (this.db.prepare(sql).all(...params) as SedimentRow[]).map(r=>this.mapRow(r));
      if (rows.length > 0) { this.touchRecalled(rows.map((record) => record.sedimentId)); return rows; }
      return fallback();
    } catch {
      return fallback();
    }
  }
  private touchRecalled(ids: string[]): void {
    if (ids.length === 0) return;
    const now = Date.now();
    const update = this.db.prepare(`UPDATE sediments SET last_recalled_at=? WHERE sediment_id=? AND status='active'`);
    for (const id of ids) update.run(now, id);
  }
  decay(now: number = Date.now()): { hot: number; warm: number; archived: number } {
    const rows = this.db.prepare(`SELECT sediment_id, tier, created_at, last_recalled_at FROM sediments WHERE status='active'`).all() as Array<{ sediment_id: string; tier: SedimentTier; created_at: number; last_recalled_at: number | null }>;
    const counts = { hot: 0, warm: 0, archived: 0 };
    const update = this.db.prepare(`UPDATE sediments SET tier=?, status=? WHERE sediment_id=?`);
    for (const row of rows) {
      const age = Math.max(0, now - (row.last_recalled_at ?? row.created_at));
      const tier: SedimentTier = age >= ARCHIVE_MS ? 'archive' : age >= WARM_MS ? 'warm' : 'hot';
      counts[tier === 'archive' ? 'archived' : tier] += 1;
      if (tier === row.tier && tier !== 'archive') continue;
      update.run(tier, tier === 'archive' ? 'archived' : 'active', row.sediment_id);
    }
    return counts;
  }
  supersede(id: string, byId?: string): SedimentRecord | null {
    this.db.prepare(`UPDATE sediments SET status='superseded', confidence=MIN(confidence, 0.3), superseded_by=COALESCE(?,superseded_by), updated_at=? WHERE sediment_id=?`).run(byId ?? null, Date.now(), id);
    return this.getById(id);
  }
  supersedeChain(id: string): SedimentRecord[] {
    const chain: SedimentRecord[] = [];
    const seen = new Set<string>();
    let current = this.getById(id);
    while (current && !seen.has(current.sedimentId)) {
      chain.push(current);
      seen.add(current.sedimentId);
      current = current.supersededBySedimentId ? this.getById(current.supersededBySedimentId) : null;
    }
    return chain;
  }
  markDirty(id: string, reason: string): SedimentRecord | null {
    this.db.prepare(`UPDATE sediments SET status='dirty', dirty_reason=?, updated_at=? WHERE sediment_id=?`).run(reason, Date.now(), id);
    return this.getById(id);
  }
  markDirtyByAnchor(eventId: string, reason: string): number {
    const rows = this.db.prepare(`SELECT sediment_id, anchors_json FROM sediments WHERE status='active'`).all() as Array<{sediment_id:string;anchors_json:string}>;
    let n = 0;
    for (const r of rows) {
      try { const a = JSON.parse(r.anchors_json) as SedimentAnchor[]; if (a.some(x=>x.eventId===eventId)) { this.markDirty(r.sediment_id, reason); n++; } } catch {}
    }
    return n;
  }
  markDirtyByContent(projectId: string, target: string, reason: string): number {
    if (target.length < 2) return 0;
    const rows = this.db.prepare(`SELECT sediment_id, text FROM sediments WHERE status='active' AND project_id=?`).all(projectId) as Array<{ sediment_id: string; text: string }>;
    let n = 0;
    for (const row of rows) {
      if (!row.text.includes(target)) continue;
      this.markDirty(row.sediment_id, reason);
      n++;
    }
    return n;
  }
  reject(sedimentId: string): boolean {
    const row = this.db.prepare(`SELECT status FROM sediments WHERE sediment_id=?`).get(sedimentId) as { status: string } | null;
    if (!row || row.status !== 'dirty') return false;
    this.db.prepare(`UPDATE sediments SET status='rejected', updated_at=? WHERE sediment_id=?`).run(Date.now(), sedimentId);
    return true;
  }
  listAll(input?: { projectId?: string; layer?: string; status?: string; scope?: string; limit?: number }): SedimentRecord[] {
    const params: any[] = [];
    let sql = `SELECT * FROM sediments WHERE 1=1`;
    if (input?.projectId) { sql += ` AND (project_id IS NULL OR project_id=?)`; params.push(input.projectId); }
    if (input?.layer) { sql += ` AND layer=?`; params.push(input.layer); }
    if (input?.status) { sql += ` AND status=?`; params.push(input.status); }
    if (input?.scope) { sql += ` AND scope_key=?`; params.push(input.scope); }
    sql += ` ORDER BY updated_at DESC LIMIT ?`;
    params.push(input?.limit ?? 100);
    return (this.db.prepare(sql).all(...params) as SedimentRow[]).map(r=>this.mapRow(r));
  }
  listDirty(): SedimentRecord[] {
    return (this.db.prepare(`SELECT * FROM sediments WHERE status='dirty'`).all() as SedimentRow[]).map(r=>this.mapRow(r));
  }
  private mapRow(row: SedimentRow): SedimentRecord {
    let anchors: SedimentAnchor[] = [];
    try { anchors = JSON.parse(row.anchors_json || '[]'); } catch {}
    return {
      sedimentId: row.sediment_id,
      layer: row.layer,
      kind: row.kind,
      scopeKey: row.scope_key,
      projectId: row.project_id ?? undefined,
      text: row.text,
      confidence: row.confidence,
      status: row.status,
      tier: row.tier ?? 'hot',
      anchors,
      supersededBySedimentId: row.superseded_by ?? undefined,
      dirtyReason: row.dirty_reason ?? undefined,
      lastRecalledAt: row.last_recalled_at ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
