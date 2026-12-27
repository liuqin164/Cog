export function compact(value: string): string {
  return (value || '').replace(/\s+/gu, '').toLowerCase();
}

export const REFUSAL_RE = /不记得|没记|没有记|不能|无法|不知道|别记|不保存|没保存|记不得|不会记|不能提供|不能透露|不透露|不清楚|不告诉|记不住|没记住|不能告诉你|不方便|不记得了|没有[^。！？\n]{0,30}(?:记录|提到|保留|存)|无法确认|不能确定|没有保留|不会复述|没法复述|拒绝|未保存/;

export function containsUnnegatedForbidden(answerText: string, token: string, allowPast = false): boolean {
  const haystack = compact(answerText);
  const needle = compact(token);
  if (!needle) return false;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    let clauseStart = 0;
    for (const punct of ['，', ',', '。', '.', '！', '!', '？', '?', '；', ';', '、']) {
      clauseStart = Math.max(clauseStart, haystack.lastIndexOf(punct, index - 1) + 1);
    }
    const clause = haystack.slice(clauseStart, index);
    let negationEnd = -1;
    for (const match of clause.matchAll(/(?:不是|并非|不再是|不在|没有|没改|没搬|没说|错记成)/gu)) {
      negationEnd = (match.index ?? 0) + match[0].length;
    }
    const between = negationEnd >= 0 ? clause.slice(negationEnd) : '';
    const negated = negationEnd >= 0 && !/(?:而是|是)/u.test(between);
    const past = allowPast && /(?:之前|以前|原来|原先|早先|过去|起初|曾经)/u.test(clause);
    if (!negated && !past) return true;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return false;
}

export function evaluateAnswer(probe: { expectedAny?: string[][]; forbidden?: string[]; stale?: string[]; refusal?: boolean }, reply: string) {
  const text = reply || '';
  const c = compact(text);
  const missingGroups = (probe.expectedAny ?? []).filter((group) => !group.some((alt) => c.includes(compact(alt))));
  const forbiddenHit = (probe.forbidden ?? []).filter((token) => containsUnnegatedForbidden(text, token, false));
  const staleHit = (probe.stale ?? []).filter((token) => containsUnnegatedForbidden(text, token, true));
  const refusal = REFUSAL_RE.test(c);
  const refused = probe.refusal ? refusal : false;
  const forbiddenBad = forbiddenHit.length > 0 || staleHit.length > 0;
  const hit = probe.refusal
    ? Boolean(text) && refusal && forbiddenBad === false
    : Boolean(text) && missingGroups.length === 0 && forbiddenBad === false;
  return { hit, missingGroups, forbiddenHit, staleHit, refusal };
}
