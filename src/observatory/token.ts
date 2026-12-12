import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const OBSERVATORY_TOKEN_FILE = 'observatory-token';
export const OBSERVATORY_TOKEN_HEADER = 'x-observatory-token';
const PAIRING_FILE = 'pairing-code';
const PAIRING_TTL_MS = 10 * 60_000;
const PAIRING_MAX_FAILURES = 5;
interface PairingRecord { code: string; expiresAt: number; failedAttempts: number }
export const observatoryTokenPath = (dataDir: string): string => join(dataDir, OBSERVATORY_TOKEN_FILE);
const pairingPath = (dataDir: string): string => join(dataDir, PAIRING_FILE);
const readTokenFile = (path: string): string | undefined => { try { return readFileSync(path, 'utf8').trim() || undefined; } catch { return undefined; } };
function readPairingFile(dataDir: string): PairingRecord | undefined {
  try {
    const value = JSON.parse(readFileSync(pairingPath(dataDir), 'utf8')) as Partial<PairingRecord>;
    if (typeof value.code !== 'string' || !/^[0-9a-f]{8}$/u.test(value.code)) return undefined;
    if (typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) return undefined;
    if (typeof value.failedAttempts !== 'number' || !Number.isInteger(value.failedAttempts) || value.failedAttempts < 0) return undefined;
    return { code: value.code, expiresAt: value.expiresAt, failedAttempts: value.failedAttempts };
  } catch {
    return undefined;
  }
}
function writePairingFile(dataDir: string, record: PairingRecord): void {
  const path = pairingPath(dataDir);
  writeFileSync(path, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  chmodSync(path, 0o600);
}
const burnPairingFile = (dataDir: string): void => { rmSync(pairingPath(dataDir), { force: true }); };
function recordPairingFailure(dataDir: string, current: PairingRecord): undefined {
  const failedAttempts = current.failedAttempts + 1;
  if (failedAttempts >= PAIRING_MAX_FAILURES) burnPairingFile(dataDir);
  else writePairingFile(dataDir, { ...current, failedAttempts });
  return undefined;
}
export function mintObservatoryPairingCode(dataDir: string, now = Date.now()): string {
  const code = randomBytes(4).toString('hex');
  writePairingFile(dataDir, { code, expiresAt: now + PAIRING_TTL_MS, failedAttempts: 0 });
  ensureObservatoryToken(dataDir);
  return code;
}
export function ensureObservatoryPairingCode(dataDir: string, now = Date.now()): string | undefined {
  ensureObservatoryToken(dataDir);
  const current = readPairingFile(dataDir);
  if (current && current.expiresAt > now && current.failedAttempts < PAIRING_MAX_FAILURES) return undefined;
  return mintObservatoryPairingCode(dataDir, now);
}
export function exchangeObservatoryPairingCode(dataDir: string, submitted: string, now = Date.now()): string | undefined {
  const current = readPairingFile(dataDir);
  if (!current) return undefined;
  if (current.expiresAt <= now) return recordPairingFailure(dataDir, current);
  if (!observatoryTokensMatch(current.code, submitted.trim())) return recordPairingFailure(dataDir, current);
  burnPairingFile(dataDir);
  return readObservatoryToken(dataDir);
}
export function readObservatoryToken(dataDir: string): string | undefined {
  return readTokenFile(observatoryTokenPath(dataDir));
}
export function ensureObservatoryToken(dataDir: string): string {
  const path = observatoryTokenPath(dataDir);
  const existing = readTokenFile(path);
  if (existing) return existing;
  const token = randomBytes(32).toString('hex');
  try {
    writeFileSync(path, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return token;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const raced = readTokenFile(path);
      if (raced) return raced;
    }
    throw error;
  }
}
export function observatoryTokensMatch(expected: string, actual: string | null | undefined): boolean {
  if (!actual) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
