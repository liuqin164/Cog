import { stripCogmemRecallBlocks } from './ContextHygiene.js';
const LANE_HEADER_RE = /^([ \t]*)\[(pinned|profile|digest|working_set|recall|tail)(?=[\]\s:])/gmu;
function stripEnvelope(input: unknown): string {
  return stripCogmemRecallBlocks(String(input ?? '')).text
    .replace(/<\/?COGMEM_[A-Z0-9_:-]+[^>]*>/gi, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
}
function escapeMarkup(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
export function serializeUntrustedMemory(input: unknown, limit = 500): string {
  const clean = escapeMarkup(stripEnvelope(input).replace(/\s+/g, ' ').trim());
  return clean.slice(0, Math.max(0, limit));
}
export function serializeUntrustedLaneText(input: unknown): string {
  return stripEnvelope(input).replace(LANE_HEADER_RE, '$1&#91;$2');
}
