function compact(value: string): string {
  return value.replace(/\s+/gu, '').toLowerCase();
}

export function containsUnnegatedForbidden(answerText: string, token: string): boolean {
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
    for (const match of clause.matchAll(/(?:不是|并非|不再是|不在|没有)/gu)) {
      negationEnd = (match.index ?? 0) + match[0].length;
    }
    const between = negationEnd >= 0 ? clause.slice(negationEnd) : '';
    if (negationEnd < 0 || /(?:而是|是)/u.test(between)) return true;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return false;
}
