import type Database from 'bun:sqlite';

export type StructuredRecordKind = 'entity' | 'location' | 'promise' | 'correction';
export type StructuredOwner = 'user' | 'agent' | 'third-party';
export type StructuredCorrectionKind = 'location' | 'entity' | 'project' | 'attribute';

export interface StructuredExtractionRecord {
  id: string;
  projectId: string;
  kind: StructuredRecordKind;
  value: string;
  aliases: string[];
  canonical?: string;
  oldValue?: string;
  newValue?: string;
  correctionKind?: StructuredCorrectionKind;
  subjectHints?: string[];
  entityKind?: string;
  owner?: StructuredOwner;
  dueAt?: number;
  dueCondition?: string;
  confidence: number;
  evidenceEventIds: string[];
  occurredAt: number;
  validFrom: number;
  validTo?: number;
  attached: boolean;
  source: 'rule' | 'model';
}

interface RecordRow {
  id: string;
  project_id: string;
  kind: string;
  payload_json: string;
  confidence: number;
  evidence_event_ids_json: string;
  occurred_at: number;
  valid_from: number;
  valid_to: number | null;
  attached: number;
  source: string;
}

function parseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function mapRecord(row: RecordRow): StructuredExtractionRecord {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.payload_json) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  } catch {}
  const strings = (key: string): string[] => {
    const value = payload[key];
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  };
  const text = (key: string): string | undefined => (typeof payload[key] === 'string' ? String(payload[key]) : undefined);
  const numberValue = (key: string): number | undefined => (typeof payload[key] === 'number' ? Number(payload[key]) : undefined);
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind as StructuredRecordKind,
    value: typeof payload.value === 'string' ? String(payload.value) : '',
    aliases: strings('aliases'),
    ...(text('canonical') ? { canonical: text('canonical')! } : {}),
    ...(text('oldValue') ? { oldValue: text('oldValue')! } : {}),
    ...(text('newValue') ? { newValue: text('newValue')! } : {}),
    ...(text('correctionKind') ? { correctionKind: text('correctionKind') as StructuredCorrectionKind } : {}),
     ...(strings('subjectHints').length ? { subjectHints: strings('subjectHints') } : {}),
     ...(text('entityKind') ? { entityKind: text('entityKind')! } : {}),
     ...(text('owner') ? { owner: text('owner') as StructuredOwner } : {}),
    ...(numberValue('dueAt') !== undefined ? { dueAt: numberValue('dueAt')! } : {}),
    ...(text('dueCondition') ? { dueCondition: text('dueCondition')! } : {}),
    confidence: row.confidence,
    evidenceEventIds: parseStringArray(row.evidence_event_ids_json),
    occurredAt: row.occurred_at,
    validFrom: row.valid_from,
    ...(row.valid_to === null ? {} : { validTo: row.valid_to }),
    attached: row.attached === 1,
    source: row.source === 'model' ? 'model' : 'rule',
  };
}

export function ensureStructuredExtractionTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_structured_extractions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      confidence REAL NOT NULL,
      evidence_event_ids_json TEXT NOT NULL,
      occurred_at INTEGER NOT NULL,
      valid_from INTEGER NOT NULL,
      valid_to INTEGER,
      attached INTEGER NOT NULL,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_structured_extractions_project_kind
      ON memory_structured_extractions(project_id, kind, confidence DESC);
  `);
}

export function readStructuredRecords(db: Database, projectId: string, kind?: StructuredRecordKind): StructuredExtractionRecord[] {
  try {
    const rows = (kind
      ? db.query(`SELECT id,project_id,kind,payload_json,confidence,evidence_event_ids_json,occurred_at,valid_from,valid_to,attached,source FROM memory_structured_extractions WHERE project_id=? AND kind=? ORDER BY occurred_at ASC, confidence DESC`).all(projectId, kind)
      : db.query(`SELECT id,project_id,kind,payload_json,confidence,evidence_event_ids_json,occurred_at,valid_from,valid_to,attached,source FROM memory_structured_extractions WHERE project_id=? ORDER BY occurred_at ASC, confidence DESC`).all(projectId)) as RecordRow[];
    return rows.map(mapRecord);
  } catch {
    return [];
  }
}

export function replaceStructuredRecords(db: Database, projectId: string, records: readonly StructuredExtractionRecord[], now: number, replaceAll = true): void {
  ensureStructuredExtractionTable(db);
  const insert = db.prepare(`
    INSERT OR REPLACE INTO memory_structured_extractions(
      id, project_id, kind, payload_json, confidence, evidence_event_ids_json,
      occurred_at, valid_from, valid_to, attached, source, created_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  db.transaction(() => {
    if (replaceAll) db.query(`DELETE FROM memory_structured_extractions WHERE project_id=?`).run(projectId);
    else {
      const touched = new Set(records.flatMap((record) => record.evidenceEventIds));
      const existing = readStructuredRecords(db, projectId);
      const remove = db.prepare(`DELETE FROM memory_structured_extractions WHERE id=? AND project_id=?`);
      for (const record of existing) {
        if (record.evidenceEventIds.some((eventId) => touched.has(eventId))) remove.run(record.id, projectId);
      }
    }
    for (const record of records) {
      const payload = {
        value: record.value,
        aliases: record.aliases,
        ...(record.canonical ? { canonical: record.canonical } : {}),
        ...(record.oldValue ? { oldValue: record.oldValue } : {}),
        ...(record.newValue ? { newValue: record.newValue } : {}),
        ...(record.correctionKind ? { correctionKind: record.correctionKind } : {}),
        ...(record.subjectHints?.length ? { subjectHints: record.subjectHints } : {}),
        ...(record.entityKind ? { entityKind: record.entityKind } : {}),
        ...(record.owner ? { owner: record.owner } : {}),
        ...(record.dueAt !== undefined ? { dueAt: record.dueAt } : {}),
        ...(record.dueCondition ? { dueCondition: record.dueCondition } : {}),
      };
      insert.run(
        record.id,
        record.projectId,
        record.kind,
        JSON.stringify(payload),
        record.confidence,
        JSON.stringify(record.evidenceEventIds),
        record.occurredAt,
        record.validFrom,
        record.validTo === undefined ? null : record.validTo,
        record.attached ? 1 : 0,
        record.source,
        now,
      );
    }
  })();
}
