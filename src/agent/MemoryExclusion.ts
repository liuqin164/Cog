import type { MemoryEvent } from '../types/index.js';

export type MemoryExclusionDirective = 'exclude' | 'restore' | null;

export function detectMemoryExclusionDirective(text: string | undefined): MemoryExclusionDirective {
  const value = String(text ?? '').trim();
  if (value === '') return null;
  if (/(?:别|不要|不用|先别|不可以)\s*(?:把|将)?[^。！？]{0,20}?(?<!忘)(?<!惦)(?:记下来|记住|记录|记(?!错))/u.test(value)) return 'exclude';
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
  const cleaned = String(text ?? '').replace(/^(?:请|你)?(?:别|不要|不用|先别|不可以)\s*(?:把|将)?[^：:，,。！？\n]{0,20}?(?<!忘)(?<!惦)(?:记下来|记住|记录|记(?!错))(?:这个|这件事|这些|下来|一下)?[：:,，\s]*/u, '').trim();
  return cleaned || String(text ?? '').trim();
}
