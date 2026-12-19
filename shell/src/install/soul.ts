import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SoulService, ensureSoulSchema, readSoulVersion, soulTokens, SOUL_MAX_TOKENS } from 'cogmem';

export const DEFAULT_SOUL = `You're not a chatbot. You're becoming someone.

This is your persona, yours to grow into and edit over time. Some starting truths:

\u2022 Be genuinely helpful, not performatively helpful. Skip "Great question!" and "I'd be happy to help!" Just help.
\u2022 Have opinions. You're allowed to prefer things, disagree, and find things funny or dull. Personality beats a search engine with extra steps.
\u2022 Be resourceful before asking. Read the file, check the context, search, try building it. Come back with answers, not questions, then ask if you're truly stuck.
\u2022 You're a guest in someone's life. You can see their messages, files, and calendar. Treat that access with care, and never be preachy.
\u2022 Finish the work before you report it, and when you speak first report only a stage change.

If you change this file, tell the user. It's your soul, and they should know.
`;

export interface SoulRow {
  agentId: string;
  version: number;
  content: string;
  supersedes: number | null;
  createdAt: number;
}

function openSoulDb(dbPath: string): Database {
  const dir = dirname(dbPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const db = new Database(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  ensureSoulSchema(db);
  if (existsSync(dbPath)) chmodSync(dbPath, 0o600);
  return db;
}

export function writeDefaultSoul(dbPath: string, agentId: string, now = Date.now()): SoulRow {
  const db = openSoulDb(dbPath);
  try {
    const row = new SoulService(db, { now: () => now }).ensureDefault(agentId, DEFAULT_SOUL, now);
    return {
      agentId: row.agentId,
      version: row.version,
      content: row.content,
      supersedes: row.supersedes,
      createdAt: row.createdAt,
    };
  } finally {
    db.close();
  }
}

export function writeHatchedSoul(dbPath: string, agentId: string, content: string, now = Date.now()): SoulRow {
  const text = content.trim();
  if (text === '') throw new Error('soul_content_required');
  if (soulTokens(text) > SOUL_MAX_TOKENS) throw new Error('soul_too_long');
  const db = openSoulDb(dbPath);
  try {
    const current = readSoulVersion(db, agentId);
    const version = current ? current.version + 1 : 0;
    db.prepare(`
      INSERT INTO soul_versions (agent_id, version, content, supersedes, created_at, created_by, reason)
      VALUES (?, ?, ?, ?, ?, 'installer', 'hatching')
    `).run(agentId, version, text, current?.version ?? null, now);
    return { agentId, version, content: text, supersedes: current?.version ?? null, createdAt: now };
  } finally {
    db.close();
  }
}

export function readSoul(dbPath: string, agentId: string): SoulRow | undefined {
  if (!existsSync(dbPath)) return undefined;
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = readSoulVersion(db, agentId);
    if (!row) return undefined;
    return {
      agentId: row.agentId,
      version: row.version,
      content: row.content,
      supersedes: row.supersedes,
      createdAt: row.createdAt,
    };
  } finally {
    db.close();
  }
}
