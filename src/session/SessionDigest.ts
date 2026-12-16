
import type { ConversationSpeaker } from '../conversation/index.js';
import type { SessionTurn } from './SessionLedger.js';

export const SESSION_DIGEST_ENTRY_FIELDS = [
  'entryId',
  'kind',
  'sessionId',
  'occurredAt',
  'speaker',
  'text',
  'sourceRefs',
  'anchor',
] as const;

export const SESSION_DIGEST_ENTRY_KINDS = ['turn', 'deep'] as const;
export type SessionDigestEntryKind = (typeof SESSION_DIGEST_ENTRY_KINDS)[number];

export const SESSION_DIGEST_TAIL_TURNS = 8;

export interface SessionDigestEntry {
  entryId: string;
  kind: SessionDigestEntryKind;
  sessionId: string;
  occurredAt: number;
  speaker: ConversationSpeaker;
  text: string;
  sourceRefs: string[];
  anchor: boolean;
}

export interface SessionDigest {
  sessionId: string;
  entries: SessionDigestEntry[];
  tail: SessionTurn[];
  truncated: boolean;
}

export interface SessionDeepCompileInput {
  projectId: string;
  agentId: string;
  sessionId: string;
  entries: SessionDigestEntry[];
  now: number;
}

export interface SessionDeepCompiler {
  compile(input: SessionDeepCompileInput): Promise<SessionDigestEntry[]>;
}

export function digestAnchors(text: string): string[] {
  const anchors = new Set<string>();
  for (const match of text.matchAll(/[0-9][0-9.,:%+\-/]*/gu)) anchors.add(match[0]!);
  for (const match of text.matchAll(/[「“"]([^」”"\n]{1,40})[」”"]/gu)) anchors.add(match[1]!);
  for (const match of text.matchAll(/(?:叫|名叫|名字是)([\u4e00-\u9fa5]{2,4})/gu)) anchors.add(match[1]!);
  return [...anchors];
}

export function buildSessionDigest(
  turns: readonly SessionTurn[],
  input: { sessionId?: string; tailTurns?: number; truncated?: boolean } = {},
): SessionDigest {
  const tailTurns = input.tailTurns ?? SESSION_DIGEST_TAIL_TURNS;
  if (!Number.isInteger(tailTurns) || tailTurns < 0) throw new Error('invalid_tail_turns');
  const split = Math.max(0, turns.length - tailTurns);
  const old = turns.slice(0, split);
  const tail = turns.slice(split);
  return {
    sessionId: input.sessionId ?? turns[0]?.sessionId ?? '',
    entries: old.map((turn) => ({
      entryId: `digest:${turn.eventId}`,
      kind: 'turn',
      sessionId: turn.sessionId,
      occurredAt: turn.occurredAt,
      speaker: turn.speaker,
      text: turn.text,
      sourceRefs: [turn.eventId],
      anchor: digestAnchors(turn.text).length > 0,
    })),
    tail,
    truncated: input.truncated === true,
  };
}
