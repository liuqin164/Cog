import Database from 'bun:sqlite';
import { randomUUID } from 'crypto';
import { registerDerivation } from '../governance/DerivationLedger.js';
import { eventTextForMemory } from '../episode/CogmemBlockStripper.js';

export type SedimentLayer = 'global' | 'node' | 'topic';
export type SedimentKind = 'conclusion' | 'decision' | 'residual';
export type SedimentStatus = 'active' | 'superseded' | 'dirty' | 'rejected' | 'archived';
export type SedimentTier = 'hot' | 'warm' | 'archive';
const WARM_MS = 7 * 24 * 60 * 60 * 1000;
const ARCHIVE_MS = 30 * 24 * 60 * 60 * 1000;
const RELATED_SUFFIX = /^(?:(?:推进|负责|进行|执行|落实|实施|运行|工作|处理)(?:中|了)?|中|了)*$/u;
export function sedimentTextKey(text: string): string {
  const normalized = text.normalize('NFKC').toLowerCase();
  const kept: string[] = [];
  const masked = normalized.replace(/[\s\p{P}\p{S}]+/gu, (match, offset: number, whole: string) => {
    const before = whole[offset - 1] ?? '';
    const after = whole[offset + match.length] ?? '';
    const betweenDigits = /\d/u.test(before) && /\d/u.test(after);
    const unit = /[%‰\p{Sc}]/u.test(match) && (/\d/u.test(before) || /\d/u.test(after));
    const sign = /^[+\-−]$/u.test(match) && /\d/u.test(after);
    if (!betweenDigits && !unit && !sign) return '';
    kept.push(match.replace(/\s+/gu, ''));
    return `\uE000${kept.length - 1}\uE001`;
  });
  return masked.replace(/(?:目前|现在|已经|正在|的)/gu, '').replace(/\uE000(\d+)\uE001/gu, (_, index: string) => kept[Number(index)] ?? '');
}
function sedimentClauseRelated(left: string, right: string): boolean {
  if (left === right) return true;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  if (!longer.includes(shorter)) return false;
  for (let at = longer.indexOf(shorter); at !== -1; at = longer.indexOf(shorter, at + 1)) {
    const residual = longer.slice(0, at) + longer.slice(at + shorter.length);
    if (RELATED_SUFFIX.test(residual) || (/^(?:元|块)$/u.test(residual) && /[十百千万亿]$/u.test(shorter))) return true;
  }
  return false;
}
function sedimentClausesRelated(shorter: string[], longer: string[]): boolean {
  const used = new Set<number>();
  for (const clause of shorter) {
    const index = longer.findIndex((candidate, position) => !used.has(position) && sedimentClauseRelated(clause, candidate));
    if (index < 0) return false;
    used.add(index);
  }
  return true;
}
export function sedimentTextRelated(a: string, b: string): boolean {
  const left = sedimentTextKey(a);
  const right = sedimentTextKey(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const leftClauses = a.split(/[，,。！？；;!?\n、]+/u).flatMap((part) => /[\u4e00-\u9fff]/u.test(part) ? part.split(/\s+/u) : [part]).map((part) => sedimentTextKey(part)).filter(Boolean);
  const rightClauses = b.split(/[，,。！？；;!?\n、]+/u).flatMap((part) => /[\u4e00-\u9fff]/u.test(part) ? part.split(/\s+/u) : [part]).map((part) => sedimentTextKey(part)).filter(Boolean);
  if (leftClauses.length === 0 || rightClauses.length === 0) return false;
  return leftClauses.length <= rightClauses.length ? sedimentClausesRelated(leftClauses, rightClauses) : sedimentClausesRelated(rightClauses, leftClauses);
}
export function sedimentTextScore(query: string, text: string): number {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return 0;
  const lower = text.toLowerCase();
  let score = 0;
  for (const token of trimmed.split(/\s+/)) if (token && lower.includes(token)) score += 10;
  const grams = new Set<string>();
  for (const run of trimmed.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let index = 0; index + 1 < run.length; index += 1) grams.add(run.slice(index, index + 2));
  }
  for (const gram of grams) if (lower.includes(gram)) score += 1;
  return score;
}

export interface SedimentAnchor {
  eventId: string;
  at: number;
  quote?: string;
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
    return (this.db.prepare(sql).all(...params) as SedimentRow[]).map(r=>this.mapRow(r));
  }
  findRelevant(query: string, projectId?: string, limit: number = 5): SedimentRecord[] {
    const trimmed = query.trim();
    if (!trimmed || limit <= 0) return [];
    const loadAll = (): SedimentRow[] => {
      const params: string[] = [];
      let sql = `SELECT * FROM sediments WHERE status='active'`;
      if (projectId) { sql += ` AND (project_id IS NULL OR project_id=?)`; params.push(projectId); }
      return this.db.prepare(sql).all(...params) as SedimentRow[];
    };
    let rows: SedimentRow[] = [];
    try {
      const ftsQuery = trimmed.split(/\s+/).slice(0, 8).join(' OR ');
      const params: string[] = [ftsQuery];
      let sql = `SELECT s.* FROM sediments_fts f JOIN sediments s ON s.rowid=f.rowid WHERE sediments_fts MATCH ? AND s.status='active'`;
      if (projectId) { sql += ` AND (s.project_id IS NULL OR s.project_id=?)`; params.push(projectId); }
      rows = this.db.prepare(sql).all(...params) as SedimentRow[];
    } catch {
      rows = [];
    }
    const candidates = (rows.length > 0 ? rows : loadAll())
      .map((row) => ({ row, score: sedimentTextScore(trimmed, row.text) }))
      .filter((item) => item.score >= 2)
      .sort((a, b) => b.score - a.score || b.row.confidence - a.row.confidence || b.row.updated_at - a.row.updated_at || b.row.sediment_id.localeCompare(a.row.sediment_id));
    const out: SedimentRecord[] = [];
    for (const { row } of candidates) {
      const record = this.mapRow(row);
      const index = out.findIndex((kept) => kept.kind === record.kind && sedimentTextRelated(kept.text, record.text));
      if (index < 0) {
        out.push(record);
        if (out.length >= limit) break;
        continue;
      }
      const kept = out[index]!;
      const survivor = record.text.length > kept.text.length ? record : kept;
      survivor.anchors = [...new Map([...(kept.anchors ?? []), ...(record.anchors ?? [])].map((anchor) => [anchor.eventId, anchor])).values()];
      if (survivor !== kept) out[index] = survivor;
    }
    return out.slice(0, limit);
  }
  touchRecalled(ids: string[]): void {
    if (ids.length === 0) return;
    const now = Date.now();
    const update = this.db.prepare(`UPDATE sediments SET last_recalled_at=? WHERE sediment_id=? AND status='active'`);
    for (const id of ids) update.run(now, id);
  }
  decay(now: number = Date.now()): { hot: number; warm: number; archived: number } {
    const rows = (this.db.prepare(`SELECT * FROM sediments WHERE status='active'`).all() as SedimentRow[]).map((row) => this.mapRow(row));
    const counts = { hot: 0, warm: 0, archived: 0 };
    const update = this.db.prepare(`UPDATE sediments SET tier=?, status=? WHERE sediment_id=?`);
    for (const row of rows) {
      const age = Math.max(0, now - (row.lastRecalledAt ?? row.createdAt));
      const tier: SedimentTier = age >= ARCHIVE_MS ? 'archive' : age >= WARM_MS ? 'warm' : 'hot';
      counts[tier === 'archive' ? 'archived' : tier] += 1;
      if (tier === row.tier && tier !== 'archive') continue;
      update.run(tier, tier === 'archive' ? 'archived' : 'active', row.sedimentId);
    }
    this.pruneArchived(now);
    return counts;
  }
  private pruneArchived(now: number): void {
    const parents = (this.db.prepare(`SELECT * FROM sediments WHERE status='active' AND layer IN ('node','global')`).all() as SedimentRow[]).map((row) => this.mapRow(row));
    if (parents.length === 0) return;
    const archived = (this.db.prepare(`SELECT * FROM sediments WHERE status='archived' AND text != ''`).all() as SedimentRow[]).map((row) => this.mapRow(row));
    const archivedKeys = new Map<string, Map<string, Set<string>>>();
    for (const record of archived) {
      if (!record.projectId) continue;
      const key = sedimentTextKey(record.text);
      if (!key) continue;
      const anchors = new Set(record.anchors.map((anchor) => anchor.eventId).filter(Boolean));
      if (anchors.size === 0) continue;
      const byKey = archivedKeys.get(record.projectId) ?? new Map<string, Set<string>>();
      const keys = byKey.get(key) ?? new Set<string>();
      for (const eventId of anchors) keys.add(eventId);
      byKey.set(key, keys);
      archivedKeys.set(record.projectId, byKey);
    }
    const sourceTexts = new Map<string, string>();
    const sourceTextOf = (eventId: string): string => {
      const cached = sourceTexts.get(eventId);
      if (cached !== undefined) return cached;
      let text = '';
      try {
        const row = this.db.prepare(`SELECT payload_json FROM memory_events WHERE event_id = ?`).get(eventId) as { payload_json?: string } | null;
        if (row?.payload_json) {
          const parsed: unknown = JSON.parse(row.payload_json);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) text = eventTextForMemory({ payload: parsed as Record<string, unknown> }).trim();
        }
      } catch {
        text = '';
      }
      sourceTexts.set(eventId, text);
      return text;
    };
    const prune = this.db.prepare(`UPDATE sediments SET text=?, updated_at=? WHERE sediment_id=?`);
    const archive = this.db.prepare(`UPDATE sediments SET status='archived', tier='archive', updated_at=? WHERE sediment_id=?`);
    for (const parent of parents) {
      const byKey = parent.projectId ? archivedKeys.get(parent.projectId) : undefined;
      if (!byKey || byKey.size === 0) continue;
      const parentAnchors = [...new Set(parent.anchors.map((anchor) => anchor.eventId))];
      const wholeKeys = byKey.get(sedimentTextKey(parent.text));
      if (wholeKeys) {
        if (parentAnchors.length > 0 && parentAnchors.every((eventId) => wholeKeys.has(eventId))) archive.run(now, parent.sedimentId);
        continue;
      }
      const parts = parent.text.split(/([\s]+|[。！？；;!?，,\n])/u);
      const kept: Array<{ text: string; after: string }> = [];
      let dropped = false;
      for (let index = 0; index < parts.length; index += 2) {
        const text = (parts[index] ?? '').trim();
        if (!text) continue;
        const after = parts[index + 1] ?? '';
        const keys = byKey.get(sedimentTextKey(text));
        if (!keys || !parentAnchors.some((eventId) => keys.has(eventId))) {
          kept.push({ text, after });
          continue;
        }
        const freshSupport = parentAnchors.some((eventId) => {
          if (keys.has(eventId)) return false;
          const source = sourceTextOf(eventId);
          return source !== '' && (source.includes(text) || sedimentTextRelated(source, text));
        });
        if (freshSupport) {
          kept.push({ text, after });
          continue;
        }
        dropped = true;
      }
      if (!dropped) continue;
      if (kept.length === 0) {
        archive.run(now, parent.sedimentId);
        continue;
      }
      const keptText = kept.map((entry) => entry.text + entry.after).join('').replace(/[，,、；;\s]+$/u, '').trim();
      if (keptText) prune.run(keptText, now, parent.sedimentId);
      else archive.run(now, parent.sedimentId);
    }
  }
  restore(id: string, now: number = Date.now()): SedimentRecord | null {
    this.db.prepare(`UPDATE sediments SET status='active', tier='hot', last_recalled_at=?, updated_at=? WHERE sediment_id=? AND status='archived'`).run(now, now, id);
    return this.getById(id);
  }
  updateContent(id: string, text: string, anchors: SedimentAnchor[], updatedAt: number): SedimentRecord | null {
    this.db.prepare(`UPDATE sediments SET text=?, anchors_json=?, updated_at=? WHERE sediment_id=?`).run(text, JSON.stringify(anchors), updatedAt, id);
    const record = this.getById(id);
    if (record) registerDerivation(this.db, { kind: 'sediments', derivedId: record.sedimentId, sourceEventIds: anchors.map((anchor) => anchor.eventId), projectId: record.projectId, createdAt: record.createdAt });
    return record;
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
