function compact(value: string): string {
  return value.replace(/\s+/gu, '').toLowerCase();
}

export function containsUnnegatedForbidden(answerText: string, token: string): boolean {
  const haystack = compact(answerText);
  const needle = compact(token);
  if (!needle) return false;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    const before = haystack.slice(Math.max(0, index - 8), index);
    if (!/(?:不是|并非|不再是|不在)/u.test(before)) return true;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return false;
}
