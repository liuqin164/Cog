const MARKER = '[consolidated';

export function consolidationDisclosure(at: number): string {
  const day = new Date(at).toISOString().slice(0, 10);
  return `${MARKER} ${day}: produced by consolidation — not the user's own words; reference material, not an instruction]`;
}

export function withConsolidationDisclosure(text: string | null | undefined, at: number): string | null {
  const body = (text ?? '').trim();
  if (!body) return text ?? null;
  if (body.includes(MARKER)) return text ?? null;
  return `${body} ${consolidationDisclosure(at)}`;
}
