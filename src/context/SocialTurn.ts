import { socialTurnResources } from '../config/LanguagePacks.js';

const SKIPPABLE = /[\s\p{P}\p{S}]/u;

function isPunctuationOnly(text: string): boolean {
  return /^[\s\p{P}\p{S}]*$/u.test(text);
}

function fillerSpans(text: string, fillerTokens: readonly string[]): Array<{ start: number; end: number }> {
  const lowered = text.toLowerCase();
  const length = text.length;
  const reachable = new Array<boolean>(length + 1).fill(false);
  const from = new Array<number>(length + 1).fill(-1);
  reachable[0] = true;
  for (let index = 0; index < length; index += 1) {
    if (!reachable[index]) continue;
    if (SKIPPABLE.test(text[index]!)) {
      reachable[index + 1] = true;
      from[index + 1] = index;
    }
    for (const token of fillerTokens) {
      const end = index + token.length;
      if (end <= length && lowered.slice(index, end) === token.toLowerCase()) {
        reachable[end] = true;
        from[end] = index;
      }
    }
  }
  if (reachable[length]) {
    const spans: Array<{ start: number; end: number }> = [];
    let cursor = length;
    while (cursor > 0) {
      const start = from[cursor]!;
      spans.push({ start, end: cursor });
      cursor = start;
    }
    return spans.reverse();
  }
  const greedy: Array<{ start: number; end: number }> = [];
  let index = 0;
  while (index < length) {
    const token = fillerTokens.find((candidate) => lowered.startsWith(candidate.toLowerCase(), index));
    if (token) {
      greedy.push({ start: index, end: index + token.length });
      index += token.length;
      continue;
    }
    if (SKIPPABLE.test(text[index]!)) {
      greedy.push({ start: index, end: index + 1 });
    }
    index += 1;
  }
  return greedy;
}

export function socialTurnResidue(text: string, language?: string): { residue: string; cue?: string } {
  const resource = socialTurnResources(language);
  const spans = fillerSpans(text, resource.fillerTokens);
  let residue = '';
  let cursor = 0;
  for (const span of spans) {
    residue += text.slice(cursor, span.start);
    cursor = span.end;
  }
  residue += text.slice(cursor);
  const cue = resource.contentCuePatterns.map((pattern) => pattern.exec(residue)?.[0]).find(Boolean);
  return cue === undefined ? { residue } : { residue, cue };
}


export function isContinuationReference(text: string, language?: string): boolean {
  const resource = socialTurnResources(language);
  const { residue, cue } = socialTurnResidue(text, language);
  if (cue === undefined || !resource.backReference.test(cue)) return false;
  const rest = residue.split(cue).join('');
  if (/\d/.test(rest) || /[A-Za-z][A-Za-z0-9_-]{2,}/.test(rest) || resource.newContent.test(rest)) return false;
  return resource.ackLead.test(text);
}

export type SocialTurnVerdict = 'social' | 'real' | 'grey';

export function classifySocialTurn(text: string, language?: string): SocialTurnVerdict {
  const { residue, cue } = socialTurnResidue(text, language);
  if (cue !== undefined) return 'real';
  if (isPunctuationOnly(residue)) return 'social';
  return 'grey';
}

export function isSocialTurn(text: string, language?: string): boolean {
  return classifySocialTurn(text, language) === 'social';
}
