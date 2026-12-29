import type Database from 'bun:sqlite';
import type { MemoryEvent } from '../types/index.js';

const MEMORY_SCOPE_REVISION = new WeakMap<object, number>();
const MEMORY_APPEND_REVISION = new WeakMap<object, number>();

export function bumpMemoryScopeRevision(db: object): void {
  MEMORY_SCOPE_REVISION.set(db, (MEMORY_SCOPE_REVISION.get(db) ?? 0) + 1);
}

export function bumpMemoryAppendRevision(db: object): void {
  MEMORY_APPEND_REVISION.set(db, (MEMORY_APPEND_REVISION.get(db) ?? 0) + 1);
}

export function memoryAppendRevision(db: object): number {
  return MEMORY_APPEND_REVISION.get(db) ?? 0;
}

export function memoryScopeStamp(db: Database): string {
  let dataVersion = 0;
  try {
    const row = db.query('PRAGMA data_version').get() as { data_version?: number } | null;
    dataVersion = Number(row?.data_version ?? 0);
  } catch {}
  return `${MEMORY_SCOPE_REVISION.get(db) ?? 0}:${dataVersion}`;
}

export function memoryRevision(db: Database): string {
  return `${memoryScopeStamp(db)}:${memoryAppendRevision(db)}`;
}

export type MemoryExclusionDirective = 'exclude' | 'restore' | null;

export function detectMemoryExclusionDirective(text: string | undefined): MemoryExclusionDirective {
  const value = String(text ?? '').trim();
  if (value === '') return null;
  if (/(?:别|不要|不用|先别|不可以)\s*忘/u.test(value)) return null;
  if (/(?:别|不要|不用|先别|不可以)\s*(?:把|将)?[^。！？]{0,20}?(?<!忘)(?<!惦)(?:记下来|记住|记录|记(?!错|的)|存下来|保存|存(?!款|钱))/u.test(value)) {
    if (/(?:别记的(?:事|内容|东西)|(?:让|叫)我?(?:别记|不要记|不用记)|(?:别记|不要记|不用记).{0,4}(?:什么|哪些|哪件|啥)[？?]?\s*$)/u.test(value)) return null;
    return 'exclude';
  }
  if (/(?:覚えないで|覚えなくていい|記憶しないで|記憶しなくていい|記録しないで|記録しなくていい|覚えておかなくていい|(?:記憶|記録|メモ)[にをは]?\s*(?:残さ|保存し)(?:ないで|なくていい))/u.test(value)) return 'exclude';
  if (!/(?:不可以|不能记|别记|不要记)/u.test(value) && (/(?:记回来|恢复(?:记忆|记录)|解除(?:记忆)?排除|重新记下来)/u.test(value) || /可以记(?:下来|住|了)?(?:吧|啊)?[。.!！]?\s*$/u.test(value))) return 'restore';
  return null;
}

export function eventMemoryExcluded(event: MemoryEvent | undefined): boolean {
  const metadata = (event?.payload as { metadata?: { memoryExcluded?: unknown } } | undefined)?.metadata;
  return metadata?.memoryExcluded === true;
}

export function memoryExclusionMetadata(excluded: boolean): Record<string, unknown> {
  return excluded ? { memoryExcluded: true, memoryExclusionReason: 'owner_dont_remember' } : {};
}

export function restoreTextFromExcluded(text: string): string {
  const cleaned = String(text ?? '').replace(/^.{0,16}?(?:请|你)?(?:别|不要|不用|先别|不可以)\s*(?:把|将)?[^：:，,。！？\n]{0,24}?(?<!忘)(?<!惦)(?:记下来|记住|记录|记(?!错)|存下来|保存|存(?!款|钱))(?:这个|这件事|这些|下来|一下)?[：:,，\s]*/u, '').trim();
  return cleaned || String(text ?? '').trim();
}

export interface ExcludedRestoreCandidate { eventId: string; role?: string; text: string; }
export interface ExcludedRestoreSelection { chosen?: ExcludedRestoreCandidate; explicit: boolean; }
export function selectExcludedForRestore(requestText: string, candidates: readonly ExcludedRestoreCandidate[]): ExcludedRestoreSelection {
  const usable = candidates.filter((item) => restoreTextFromExcluded(item.text).trim().length > 0);
  if (usable.length === 0) return { explicit: false };
  const chronological = [...usable].reverse();
  const cleaned = String(requestText ?? '').replace(/[。.!！?？\s]/gu, '');
  const ordinal = /第\s*([一二三1-3])\s*(?:件|条|个|项)?/u.exec(cleaned)?.[1];
  if (ordinal) { const index = '一二三'.includes(ordinal) ? '一二三'.indexOf(ordinal) : Number(ordinal) - 1; const item = chronological[index]; return item ? { chosen: item, explicit: true } : { explicit: true }; }
  if (/(?:最早|最开始|前面那件|第一件)/u.test(cleaned)) return { chosen: chronological[0], explicit: true };
  if (/(?:最后|最新|最近那件|第二件)/u.test(cleaned)) return { chosen: usable[0], explicit: true };
  const keyword = cleaned.replace(/(?:请|你)?(?:把|将)?(?:刚才|之前|那个|这件|这件事)?(?:内容|记忆|事情)?(?:记回来|可以记下来|可以记了|恢复记忆|恢复记录|解除排除|重新记下来|吧|啊|的)/gu, '').trim();
  if (keyword.length >= 2) {
    const grams = (input: string) => { const out = new Set<string>(); for (const run of input.match(/[\u3400-\u9fff]+/gu) ?? []) for (let i = 0; i < run.length - 1; i += 1) out.add(run.slice(i, i + 2)); for (const token of input.toLowerCase().match(/[a-z0-9_]{2,}/gu) ?? []) out.add(token); return out; };
    const wanted = grams(keyword); const scored = usable.map((item, index) => ({ item, index, score: [...grams(item.text)].filter((gram) => wanted.has(gram)).length, exact: item.text.includes(keyword) })).sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.index - b.index);
    if (scored[0] && (scored[0].exact || scored[0].score >= 2) && (!scored[1] || scored[1].score < scored[0].score || scored[0].exact)) return { chosen: scored[0].item, explicit: true };
    return { explicit: true };
  }
  if (usable.length === 1) return { chosen: usable[0], explicit: false };
  return { explicit: false };
}
