export const EXPLICIT_EXCLUSION_INLINE_OPEN = '<COGMEM_PRIVATE>';
export const EXPLICIT_EXCLUSION_INLINE_CLOSE = '</COGMEM_PRIVATE>';
export const EXPLICIT_EXCLUSION_WHOLE_TURN = '<COGMEM_PRIVATE_ALL>';

export interface ExplicitExclusionResult {
  text: string;
  excludedSpanCount: number;
  excludedChars: number;
  wholeTurn: boolean;
}

export function excludeExplicitSpans(text: string | undefined | null): ExplicitExclusionResult {
  const input = String(text ?? '');
  if (input.includes(EXPLICIT_EXCLUSION_WHOLE_TURN)) {
    return { text: '', excludedSpanCount: 1, excludedChars: input.length, wholeTurn: true };
  }
  if (!input.includes(EXPLICIT_EXCLUSION_INLINE_OPEN)) {
    return { text: input, excludedSpanCount: 0, excludedChars: 0, wholeTurn: false };
  }
  let excludedSpanCount = 0;
  let excludedChars = 0;
  let remaining = input;
  for (;;) {
    const start = remaining.indexOf(EXPLICIT_EXCLUSION_INLINE_OPEN);
    if (start < 0) break;
    const bodyStart = start + EXPLICIT_EXCLUSION_INLINE_OPEN.length;
    const close = remaining.indexOf(EXPLICIT_EXCLUSION_INLINE_CLOSE, bodyStart);
    const end = close < 0 ? remaining.length : close + EXPLICIT_EXCLUSION_INLINE_CLOSE.length;
    excludedChars += end - start;
    excludedSpanCount += 1;
    remaining = remaining.slice(0, start) + remaining.slice(end);
  }
  return { text: remaining, excludedSpanCount, excludedChars, wholeTurn: false };
}
