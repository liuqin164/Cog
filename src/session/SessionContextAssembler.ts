
import { ImportanceSignalDetector } from '../engine/ImportanceSignalDetector.js';
import { digestAnchors, type SessionDigest, type SessionDigestEntry } from './SessionDigest.js';
import { sessionError } from './SessionErrors.js';
import { serializeUntrustedLaneText, serializeUntrustedMemory } from '../agent/UntrustedMemorySerializer.js';
import type { ConversationSpeaker } from '../conversation/index.js';
import type { MemoryEventRole } from '../types/index.js';

export const SESSION_CONTEXT_LANES = ['pinned', 'profile', 'digest', 'working_set', 'tail', 'recall', 'sediment'] as const;
export type SessionContextLaneName = (typeof SESSION_CONTEXT_LANES)[number];

export const SESSION_CONTEXT_LANE_PRIORITY: Readonly<Record<SessionContextLaneName, number>> = {
  pinned: 60,
  profile: 50,
  recall: 45,
  sediment: 42,
  tail: 40,
  working_set: 20,
  digest: 10,
};

export const SESSION_CONTEXT_STABLE_LANES = ['pinned', 'profile'] as const;

export const SESSION_CONTEXT_DECISION_FIELDS = [
  'lane',
  'action',
  'reason',
  'tokensBefore',
  'tokensAfter',
  'omittedItems',
  'browseIds',
] as const;

export interface SessionContextItem {
  id: string;
  text: string;
  sourceSession?: string;
  sourceRefs?: string[];
  speaker?: ConversationSpeaker;
  anchorEvent?: string;
  sourceLocator?: string;
  whyMatched?: string;
  pulseTrace?: Array<{ pulse: 1 | 2; stage: string; candidateCount: number; reason: string; edge?: { from: string; relation: string; to: string; confidence: number }; seedEventId?: string; neighborEpisodeId?: string; truncated?: boolean; scanCapped?: boolean }>;
  trust?: 'tool_observation';
  role?: MemoryEventRole;
  localDate?: string;
  pairedEvidence?: Array<{ eventId: string; text: string; role?: MemoryEventRole; localDate?: string; trust?: 'tool_observation' }>;
  originalText?: string;
  historical?: boolean;
  originalRole?: MemoryEventRole;
  originalLocalDate?: string;
  autoExpanded?: boolean;
  protected?: boolean;
}

export interface AssembleSessionContextInput {
  projectId: string;
  agentId: string;
  sessionId: string;
  previousSessionId?: string;
  targetTokens: number;
  pinned?: string[];
  profile?: string[];
  workingSet?: string[];
  openLoops?: SessionContextItem[];
  recall?: SessionContextItem[];
  sediment?: SessionContextItem[];
  protectedIds?: readonly string[];
  tailTurns?: number;
  excludeTurnIds?: readonly string[];
  recentText?: readonly string[];
  digestStubs?: readonly SessionDigestEntry[];
  cachedDigest?: SessionDigest;
}

export type SessionContextLaneStatus = 'included' | 'downgraded' | 'empty';

export interface SessionContextLane {
  lane: SessionContextLaneName;
  priority: number;
  stable: boolean;
  status: SessionContextLaneStatus;
  tokens: number;
  items: SessionContextItem[];
  browseIds: string[];
  text: string;
}

export interface SessionContextDecision {
  lane: SessionContextLaneName;
  action: 'downgraded' | 'trimmed';
  reason: 'budget_exceeded';
  tokensBefore: number;
  tokensAfter: number;
  omittedItems: number;
  browseIds: string[];
}

export interface SessionContextAssembly {
  projectId: string;
  agentId: string;
  sessionId: string;
  targetTokens: number;
  usedTokens: number;
  lanes: SessionContextLane[];
  decisionTrace: SessionContextDecision[];
  stablePrefix: string;
  text: string;
  digest: SessionDigest;
  autoExpanded: readonly string[];
}

const ASCII_TOKENS_PER_CHAR = 0.25;
const NON_ASCII_TOKENS_PER_CHAR = 0.64;

export function sessionTokens(text: string): number {
  return Math.ceil(textTokenUnits(text));
}

function textTokenUnits(text: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (const char of text) {
    if (char.codePointAt(0)! < 128) ascii += 1;
    else nonAscii += 1;
  }
  return ascii * ASCII_TOKENS_PER_CHAR + nonAscii * NON_ASCII_TOKENS_PER_CHAR;
}

const BROWSE_ID_LIMIT = 20;

export function assembleSessionContext(input: AssembleSessionContextInput, digest: SessionDigest): SessionContextAssembly {
  if (!Number.isInteger(input.targetTokens) || input.targetTokens <= 0) {
    throw sessionError('invalid_target_tokens');
  }
  const mergedDigest = mergeTaskStubs(digest, input.digestStubs ?? []);
  const lanes = buildLanes(input, mergedDigest);
  const decisions: SessionContextDecision[] = [];
  const evicted = new Map<SessionContextLaneName, { items: SessionContextItem[]; tokensBefore: number }>(); const cap = Math.max(8, Math.min(40, Math.floor(input.targetTokens / 150))); const dl = lanes.find((lane) => lane.lane === 'digest'); if (dl && input.targetTokens >= 1000 && dl.items.length > cap) { const before = dl.tokens; const prot = dl.items.filter((item) => item.protected === true); const rest = dl.items.filter((item) => item.protected !== true); const keep = new Set([...prot, ...(cap > prot.length ? rest.slice(-(cap - prot.length)) : [])].map((item) => item.id)); const omitted = dl.items.filter((item) => !keep.has(item.id)); dl.items = dl.items.filter((item) => keep.has(item.id)); dl.browseIds = [...omitted.map((item) => item.id), ...dl.browseIds]; const previews = new Map<string, string>(); for (const item of omitted) { const key = browseKey(item); if (key !== undefined) previews.set(key, item.text); } dl.text = renderDigestLane(dl.items) + '\n' + renderBrowseStub('digest', omitted.map((item) => item.id), browseKeys(omitted), previews); dl.tokens = sessionTokens(dl.text); decisions.push({ lane: 'digest', action: 'trimmed', reason: 'budget_exceeded', tokensBefore: before, tokensAfter: dl.tokens, omittedItems: omitted.length, browseIds: omitted.slice(-20).map((item) => item.id) }); }
  let total = lanes.reduce((sum, lane) => sum + lane.tokens, 0);

  while (total > input.targetTokens) {
    const lane = lanes
      .filter((candidate) => candidate.status === 'included' && !candidate.stable && hasFoldableItems(candidate))
      .sort((left, right) => left.priority - right.priority || SESSION_CONTEXT_LANES.indexOf(left.lane) - SESSION_CONTEXT_LANES.indexOf(right.lane))[0];
    if (!lane) break;
    const before = lane.tokens;
    const expanded = lane.items.filter((item) => item.autoExpanded === true);
    if (expanded.length > 0) {
      lane.items = lane.items.filter((item) => item.autoExpanded !== true);
      lane.text = renderLane(lane.lane, lane.items);
      lane.tokens = sessionTokens(lane.text);
      lane.browseIds = expanded.map((item) => item.id);
      decisions.push({
        lane: lane.lane,
        action: 'trimmed',
        reason: 'budget_exceeded',
        tokensBefore: before,
        tokensAfter: lane.tokens,
        omittedItems: expanded.length,
        browseIds: expanded.slice(-BROWSE_ID_LIMIT).map((item) => item.id),
      });
      total = lanes.reduce((sum, entry) => sum + entry.tokens, 0);
      continue;
    }
    const kept = lane.items.filter((item) => item.protected === true);
    if (kept.length > 0) {
      const omitted = lane.items.filter((item) => item.protected !== true);
      lane.items = kept;
      lane.text = renderLane(lane.lane, kept);
      lane.tokens = sessionTokens(lane.text);
      lane.browseIds = omitted.map((item) => item.id);
      decisions.push({
        lane: lane.lane,
        action: 'trimmed',
        reason: 'budget_exceeded',
        tokensBefore: before,
        tokensAfter: lane.tokens,
        omittedItems: omitted.length,
        browseIds: omitted.slice(-BROWSE_ID_LIMIT).map((item) => item.id),
      });
      total = lanes.reduce((sum, entry) => sum + entry.tokens, 0);
      continue;
    }
    const previewStub = renderBrowseStub(lane.lane, lane.items.map((item) => item.id), browseKeys(lane.items), previewMapFor(lane.items)); const plainStub = renderBrowseStub(lane.lane, lane.items.map((item) => item.id), browseKeys(lane.items));
    const stub = sessionTokens(previewStub) <= input.targetTokens - (total - before) ? previewStub : plainStub;
    const after = sessionTokens(stub) <= input.targetTokens - (total - before) ? stub : '';
    evicted.set(lane.lane, { items: lane.items, tokensBefore: before });
    lane.browseIds = lane.items.map((item) => item.id);
    lane.items = [];
    lane.status = 'downgraded';
    lane.text = after;
    lane.tokens = sessionTokens(after);
    total = lanes.reduce((sum, entry) => sum + entry.tokens, 0);
  }

  while (total > input.targetTokens) {
    const lane = lanes
      .filter((candidate) => candidate.status === 'included' && hasFoldableItems(candidate))
      .sort((left, right) => left.priority - right.priority || SESSION_CONTEXT_LANES.indexOf(left.lane) - SESSION_CONTEXT_LANES.indexOf(right.lane))[0];
    if (!lane) break;
    const before = lane.tokens;
    const index = lastFoldableIndex(lane.items);
    if (index < 0) break;
    const [dropped] = lane.items.splice(index, 1);
    lane.text = renderLane(lane.lane, lane.items);
    lane.tokens = sessionTokens(lane.text);
    if (lane.items.length === 0) lane.status = lane.text ? 'included' : 'empty';
    decisions.push({
      lane: lane.lane,
      action: 'trimmed',
      reason: 'budget_exceeded',
      tokensBefore: before,
      tokensAfter: lane.tokens,
      omittedItems: 1,
      browseIds: [dropped!.id],
    });
    total = lanes.reduce((sum, entry) => sum + entry.tokens, 0);
  }

  for (const lane of [...lanes]
    .filter((entry) => evicted.has(entry.lane))
    .sort((left, right) => right.priority - left.priority || SESSION_CONTEXT_LANES.indexOf(left.lane) - SESSION_CONTEXT_LANES.indexOf(right.lane))) {
    const { items, tokensBefore } = evicted.get(lane.lane)!;
    const previewBrowse = renderBrowseStub(lane.lane, items.map((item) => item.id), browseKeys(items), previewMapFor(items)); const browseStub = sessionTokens(previewBrowse) <= input.targetTokens - total + lane.tokens ? previewBrowse : renderBrowseStub(lane.lane, items.map((item) => item.id), browseKeys(items));
    const room = () => input.targetTokens - total + lane.tokens;
    let start = items.length;
    if (browseStub !== '' && sessionTokens(browseStub) <= room()) {
      const fixed = textTokenUnits(renderLane(lane.lane, [{ id: '', text: 'x' }])) - textTokenUnits(renderItemLine({ id: '', text: 'x' }));
      const line = items.map((item) => textTokenUnits(renderItemLine(item)));
      const stub = textTokenUnits(browseStub);
      let body = 0;
      for (let index = items.length - 1; index >= 0; index -= 1) {
        const next = body + (start === items.length ? fixed : ASCII_TOKENS_PER_CHAR) + line[index]!;
        if (Math.ceil(next + ASCII_TOKENS_PER_CHAR + stub) > room()) break;
        body = next;
        start = index;
      }
    }
    if (start === items.length) {
      decisions.push({
        lane: lane.lane,
        action: 'downgraded',
        reason: 'budget_exceeded',
        tokensBefore,
        tokensAfter: lane.tokens,
        omittedItems: items.length,
        browseIds: items.slice(-BROWSE_ID_LIMIT).map((item) => item.id),
      });
      continue;
    }
    const included = items.slice(start);
    const omitted = items.slice(0, start);
    const previewPointer = omitted.length > 0 ? renderBrowseStub(lane.lane, omitted.map((item) => item.id), browseKeys(omitted), previewMapFor(omitted)) : ''; const plainPointer = omitted.length > 0 ? renderBrowseStub(lane.lane, omitted.map((item) => item.id), browseKeys(omitted)) : ''; const pointer = omitted.length > 0 ? (sessionTokens(previewPointer) <= input.targetTokens - total + lane.tokens ? previewPointer : plainPointer) : '';
    const text = [renderLane(lane.lane, included), pointer].filter(Boolean).join('\n');
    lane.items = included;
    lane.text = text;
    lane.tokens = sessionTokens(text);
    lane.browseIds = omitted.map((item) => item.id);
    lane.status = 'included';
    total = lanes.reduce((sum, entry) => sum + entry.tokens, 0);
    decisions.push({
      lane: lane.lane,
      action: 'trimmed',
      reason: 'budget_exceeded',
      tokensBefore,
      tokensAfter: lane.tokens,
      omittedItems: omitted.length,
      browseIds: omitted.slice(-BROWSE_ID_LIMIT).map((item) => item.id),
    });
  }

  const ordered = SESSION_CONTEXT_LANES.map((name) => lanes.find((lane) => lane.lane === name)!);
  const autoExpanded = ordered
    .find((lane) => lane.lane === 'working_set')!
    .items.filter((item) => item.autoExpanded === true)
    .map((item) => item.id);
  return {
    projectId: input.projectId,
    agentId: input.agentId,
    sessionId: input.sessionId,
    targetTokens: input.targetTokens,
    usedTokens: total,
    lanes: ordered,
    decisionTrace: decisions,
    stablePrefix: ordered
      .filter((lane) => (lane.stable || lane.lane === 'digest') && lane.status === 'included')
      .map((lane) => lane.text)
      .filter(Boolean)
      .join('\n'),
    text: ordered.map((lane) => lane.text).filter(Boolean).join('\n'),
    digest: mergedDigest,
    autoExpanded,
  };
}

function buildLanes(input: AssembleSessionContextInput, digest: SessionDigest): SessionContextLane[] {
  const protectedIds = new Set(input.protectedIds ?? []);
  const stubIds = new Set((input.digestStubs ?? []).map((stub) => stub.entryId));
  const working: SessionContextItem[] = [
    ...(input.workingSet ?? []).map((text, index) => ({ id: `working:${index}`, text })),
    ...(input.openLoops ?? []),
  ];
  const seen = new Set<string>();
  const workingItems = working.filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)));
  const itemsByLane: Record<SessionContextLaneName, SessionContextItem[]> = {
    pinned: (input.pinned ?? []).map((text, index) => ({ id: `pinned:${index}`, text })),
    profile: (input.profile ?? []).map((text, index) => ({ id: `profile:${index}`, text })),
    digest: digest.entries.map((entry) => ({
      id: entry.entryId,
      text: entry.text,
      speaker: entry.speaker,
      sourceRefs: entry.sourceRefs,
      ...(entry.sessionId !== input.sessionId ? { sourceSession: entry.sessionId } : {}),
      ...(stubIds.has(entry.entryId) || entry.kind === 'deep' ? { anchorEvent: entry.sourceRefs[0] } : {}),
    })),
    working_set: workingItems,
    recall: [...(input.recall ?? [])],
    tail: digest.tail.map((turn) => ({ id: turn.eventId, text: turn.text, speaker: turn.speaker, sourceRefs: [turn.eventId], ...(turn.sessionId !== input.sessionId ? { sourceSession: turn.sessionId } : {}) })),
    sediment: [...(input.sediment ?? [])],
  };
  itemsByLane.working_set = [
    ...workingItems,
    ...expandStubs(input, itemsByLane, protectedIds),
    ...expandDeepCards(input, digest, workingItems, protectedIds),
  ];
  const lanes: SessionContextLane[] = SESSION_CONTEXT_LANES.map((lane) => {
    const items = itemsByLane[lane].map((item) => isProtected(item, protectedIds) ? { ...item, protected: true } : item);
    const text = renderLane(lane, items);
    return {
      lane,
      priority: SESSION_CONTEXT_LANE_PRIORITY[lane],
      stable: (SESSION_CONTEXT_STABLE_LANES as readonly string[]).includes(lane),
      status: items.length > 0 ? 'included' : 'empty',
      tokens: sessionTokens(text),
      items,
      browseIds: [],
      text,
    };
  });
  return lanes;
}

function expandStubs(
  input: AssembleSessionContextInput,
  itemsByLane: Record<SessionContextLaneName, SessionContextItem[]>,
  protectedIds: ReadonlySet<string>,
): SessionContextItem[] {
  const haystack = normalizeMatchText((input.recentText ?? []).join('\n'));
  if (!haystack) return [];
  const present = new Set<string>();
  for (const items of Object.values(itemsByLane)) for (const item of items) present.add(item.text);
  const items: SessionContextItem[] = [];
  for (const item of input.recall ?? []) {
    const original = item.originalText;
    if (!original || original === item.text) continue;
    if (present.has(original) || isProtected(item, protectedIds)) continue;
    if (!stubMatches(item, haystack)) continue;
    present.add(original);
    items.push({
      id: item.id,
      text: original,
      ...(item.sourceRefs === undefined ? {} : { sourceRefs: item.sourceRefs }),
      ...(item.anchorEvent === undefined ? {} : { anchorEvent: item.anchorEvent }),
      ...(item.sourceLocator === undefined ? {} : { sourceLocator: item.sourceLocator }),
      ...(item.role === undefined && item.originalRole === undefined ? {} : { role: item.role ?? item.originalRole }),
      ...(item.localDate === undefined && item.originalLocalDate === undefined ? {} : { localDate: item.localDate ?? item.originalLocalDate }),
      ...(item.historical === true ? { historical: true } : {}),
      autoExpanded: true,
    });
  }
  return items;
}

function stubMatches(item: SessionContextItem, haystack: string): boolean {
  const keys = [item.anchorEvent, item.sourceLocator, ...(item.sourceRefs ?? [])]
    .filter((key): key is string => typeof key === 'string' && key.length > 0);
  if (keys.some((key) => haystack.includes(normalizeMatchText(key)))) return true;
  if (item.historical === true) return false;
  return digestAnchors(item.text)
    .filter((term) => term.length >= 2)
    .some((term) => haystack.includes(normalizeMatchText(term)));
}

function expandDeepCards(
  input: AssembleSessionContextInput,
  digest: SessionDigest,
  workingItems: readonly SessionContextItem[],
  protectedIds: ReadonlySet<string>,
): SessionContextItem[] {
  const haystack = normalizeMatchText((input.recentText ?? []).join('\n'));
  if (!haystack) return [];
  const presentIds = new Set(workingItems.map((item) => item.id));
  const presentText = new Set(workingItems.map((item) => item.text));
  const items: SessionContextItem[] = [];
  for (const entry of digest.entries) {
    if (entry.kind !== 'deep' || presentIds.has(entry.entryId) || presentText.has(entry.text)) continue;
    if (isProtected({ id: entry.entryId, text: entry.text, sourceRefs: entry.sourceRefs }, protectedIds)) continue;
    if (!deepCardMatches(entry, haystack)) continue;
    items.push({
      id: entry.entryId,
      text: entry.text,
      sourceRefs: entry.sourceRefs,
      anchorEvent: entry.sourceRefs[0],
      whyMatched: 'deep_card',
      autoExpanded: true,
    });
  }
  return items;
}

function deepCardMatches(entry: SessionDigestEntry, haystack: string): boolean {
  if (entry.sourceRefs.some((ref) => haystack.includes(normalizeMatchText(ref)))) return true;
  const anchors = entry.text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('指针：'))
    .join('\n');
  return digestAnchors(anchors)
    .filter((term) => term.length >= 2)
    .some((term) => haystack.includes(normalizeMatchText(term)));
}

function normalizeMatchText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\u3000]+/gu, '');
}

function isProtected(item: SessionContextItem, ids: ReadonlySet<string>): boolean {
  return item.protected === true
    || ids.has(item.id)
    || (item.sourceRefs ?? []).some((ref) => ids.has(ref))
    || ImportanceSignalDetector.detect(item.text) === 'permanent';
}

function hasFoldableItems(lane: SessionContextLane): boolean {
  return lane.items.some((item) => item.protected !== true);
}

function lastFoldableIndex(items: readonly SessionContextItem[]): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (items[index]!.protected !== true) return index;
  }
  return -1;
}

function renderLane(lane: SessionContextLaneName, items: SessionContextItem[]): string {
  if (items.length === 0) return '';
  if (lane === 'recall') return renderRecallLane(items);
  if (lane === 'sediment') return renderSedimentLane(items);
  if (lane === 'digest') return renderDigestLane(items);
  return [`[${lane}]`, ...items.map(renderItemLine)].join('\n');
}

function renderDigestLane(items: SessionContextItem[]): string {
  const lines = ['[digest]'];
  for (const item of items) {
    lines.push(renderItemLine(item));
    if (item.anchorEvent) lines.push('  anchorEvent=' + serializeUntrustedMemory(item.anchorEvent, 160));
  }
  return lines.join('\n');
}

function renderItemLine(item: SessionContextItem): string {
  const speaker = item.speaker === undefined ? '' : `${item.speaker}: `;
  const source = item.sourceSession === undefined ? '' : `[from ${serializeUntrustedMemory(item.sourceSession, 160)}] `;
  const line = `- ${speaker}${source}${serializeUntrustedLaneText(item.text).replace(/\n/gu, '\n  ')}`;
  if (item.historical !== true) return line;
  const keys: string[] = [];
  if (item.anchorEvent) keys.push('anchorEvent=' + serializeUntrustedMemory(item.anchorEvent, 160));
  if (item.role) keys.push('role=' + serializeUntrustedMemory(item.role, 20));
  if (item.localDate) keys.push('localDate=' + serializeUntrustedMemory(item.localDate, 20));
  return keys.length > 0 ? `${line}\n  ${keys.join('; ')}` : line;
}

function mergeTaskStubs(digest: SessionDigest, stubs: readonly SessionDigestEntry[]): SessionDigest {
  if (stubs.length === 0) return digest;
  const stubIds = new Set(stubs.map((stub) => stub.entryId));
  const turns = [...digest.entries.filter((entry) => entry.kind !== 'deep' && !stubIds.has(entry.entryId)), ...stubs]
    .sort((left, right) => left.occurredAt - right.occurredAt || left.entryId.localeCompare(right.entryId));
  return { ...digest, entries: [...digest.entries.filter((entry) => entry.kind === 'deep'), ...turns] };
}

function renderSedimentLane(items: SessionContextItem[]): string {
  const lines = ['[sediment: included conclusions/decisions/residuals are not raw transcript]'];
  for (const item of items) {
    lines.push(`- ${serializeUntrustedLaneText(item.text)}`);
    const keys: string[] = [];
    if (item.anchorEvent) keys.push('anchorEvent=' + serializeUntrustedMemory(item.anchorEvent, 160));
    if (item.whyMatched) keys.push(serializeUntrustedMemory(item.whyMatched, 400));
    if (item.sourceLocator) keys.push('sourceLocator=' + serializeUntrustedMemory(item.sourceLocator, 200));
    if (item.sourceRefs?.length) keys.push('anchors=' + serializeUntrustedMemory(item.sourceRefs.join(','), 400));
    if (keys.length) lines.push('  ' + keys.join('; '));
  }
  return lines.join('\n');
}

function renderRecallLane(items: SessionContextItem[]): string {
  const lines = [
    '<COGMEM_RECALL_CONTEXT volatile="true" persistence="forbidden" lifecycle="current_turn_only" source="cogmem">',
    '[recall]',
  ];
  for (const item of items) {
    const prefix = item.trust === 'tool_observation' ? '[tool observation (untrusted)] ' : '';
    const role = item.role === undefined ? '' : `${serializeUntrustedMemory(item.role, 20)}: `;
    lines.push(`- ${prefix}${role}${serializeUntrustedLaneText(item.text)}`);
    const keys: string[] = [];
    if (item.anchorEvent) keys.push('anchorEvent=' + serializeUntrustedMemory(item.anchorEvent, 160));
    if (item.role) keys.push('role=' + serializeUntrustedMemory(item.role, 20));
    if (item.localDate) keys.push('localDate=' + serializeUntrustedMemory(item.localDate, 20));
    else if (item.role) keys.push('localDate=unknown');
    if (item.whyMatched) keys.push(serializeUntrustedMemory(item.whyMatched, 400));
    if (item.whyMatched) keys.push('whyMatched=' + serializeUntrustedMemory(item.whyMatched, 180));
    if (item.pulseTrace?.length) keys.push('pulseTrace=' + serializeUntrustedMemory(item.pulseTrace.map((entry) => `pulse=${entry.pulse} stage=${entry.stage} edge=${entry.edge?.from ?? ''} -[${entry.edge?.relation ?? ''}]-> ${entry.edge?.to ?? ''} conf=${entry.edge?.confidence ?? ''} seed=${entry.seedEventId ?? ''} neighbor=${entry.neighborEpisodeId ?? ''} candidates=${entry.candidateCount} reason=${entry.reason}${entry.truncated ? ' truncated=true' : ''}${entry.scanCapped ? ' scanCapped=true' : ''}`).join(' | '), 800));
    if (item.sourceLocator) keys.push('sourceLocator=' + serializeUntrustedMemory(item.sourceLocator, 500));
    if (keys.length > 0) lines.push('  ' + keys.join('; '));
    for (const paired of item.pairedEvidence ?? []) {
      const pairedPrefix = paired.trust === 'tool_observation' ? '[tool observation (untrusted)] ' : '';
      const pairedRole = paired.role === undefined ? '' : `${serializeUntrustedMemory(paired.role, 20)}: `;
      lines.push(`- ${pairedPrefix}${pairedRole}${serializeUntrustedLaneText(paired.text)}`);
      const pairedKeys = ['anchorEvent=' + serializeUntrustedMemory(paired.eventId, 160)];
      if (paired.role) pairedKeys.push('role=' + serializeUntrustedMemory(paired.role, 20));
      if (paired.localDate) pairedKeys.push('localDate=' + serializeUntrustedMemory(paired.localDate, 20));
      else if (paired.role) pairedKeys.push('localDate=unknown');
      lines.push('  ' + pairedKeys.join('; '));
    }
  }
  lines.push('</COGMEM_RECALL_CONTEXT>');
  return lines.join('\n');
}

function previewMapFor(items: readonly SessionContextItem[]): ReadonlyMap<string, string> { const map = new Map<string, string>(); for (const item of items) { const key = browseKey(item); if (key !== undefined) map.set(key, item.text); } return map; }
export function renderBrowseStub(lane: SessionContextLaneName, ids: readonly string[], keys: readonly string[] = ids.map(browseEventId).filter((id): id is string => id !== undefined), previews?: ReadonlyMap<string, string>): string {
  if (ids.length === 0) return '';
  const newest = keys.slice(-BROWSE_ID_LIMIT); const hasPreview = Boolean(previews && previews.size > 0);
  return [`[${lane}: browse-only, ${ids.length} item(s); keys: newest ${newest.length} of ${ids.length}]${hasPreview ? '; read mem:<anchorEvent> to open an item' : ''}`, ...newest.map((id) => '  anchorEvent=' + serializeUntrustedMemory(id, 160) + (previews?.get(id) ? ' · ' + serializeUntrustedMemory(previews.get(id)!, 80) : ''))].join('\n');
}

function browseKey(item: SessionContextItem): string | undefined {
  const own = browseEventId(item.id);
  if (own !== undefined) return own;
  const anchor = item.anchorEvent === undefined ? undefined : browseEventId(item.anchorEvent);
  if (anchor !== undefined) return anchor;
  return (item.sourceRefs ?? []).map(browseEventId).find((id) => id !== undefined);
}

function browseKeys(items: readonly SessionContextItem[]): string[] {
  return items.map(browseKey).filter((id): id is string => id !== undefined);
}

function browseEventId(id: string): string | undefined {
  if (id.startsWith('evt-')) return id;
  if (id.startsWith('digest:card:model:')) return id.slice('digest:card:model:'.length);
  if (id.startsWith('digest:card:rule:')) return id.slice('digest:card:rule:'.length);
  if (id.startsWith('digest:card:')) return id.slice('digest:card:'.length);
  if (id.startsWith('digest:evt-')) return id.slice('digest:'.length);
  return undefined;
}
