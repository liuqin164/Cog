import type Database from 'bun:sqlite';

import { excludeExplicitSpans } from '../context/ExplicitExclusion.js';
import type { MemoryEvent, MemoryEventRole } from '../types/index.js';
import type { RawMemoryEventInput } from '../factory.js';

export const CONVERSATION_CAPTURE_CONTRACT_VERSION = 1;

export const CONVERSATION_SPEAKERS = ['owner', 'other', 'agent'] as const;
export type ConversationSpeaker = (typeof CONVERSATION_SPEAKERS)[number];

export const CONVERSATION_CAPTURE_LANE = 'conversation';

export const CONVERSATION_SPEAKER_ROLES: Readonly<Record<ConversationSpeaker, MemoryEventRole>> = {
  owner: 'user',
  other: 'other',
  agent: 'assistant',
};

export const CONVERSATION_TURN_FIELDS = [
  'eventId', 'projectId', 'agentId', 'sessionId', 'threadId', 'turnId', 'turnSeq',
  'speaker', 'speakerLabel', 'channel', 'lane', 'role', 'text', 'occurredAt',
] as const;

export const CONVERSATION_CAPTURE_ERROR_CODES = [
  'project_id_required',
  'agent_id_required',
  'conversation_session_id_required',
  'conversation_channel_required',
  'conversation_text_required',
  'invalid_conversation_speaker',
  'invalid_limit',
] as const;

export interface ConversationTurnInput {
  projectId: string;
  agentId: string;
  sessionId: string;
  threadId?: string;
  turnId?: string;
  speaker: ConversationSpeaker;
  speakerLabel?: string;
  channel: string;
  text: string;
  occurredAt?: number;
  metadata?: Record<string, unknown>;
}

export interface ConversationTurnRecord {
  eventId: string;
  projectId: string;
  agentId: string;
  sessionId: string;
  threadId: string;
  turnId: string;
  turnSeq: number;
  speaker: ConversationSpeaker;
  speakerLabel?: string;
  channel: string;
  lane: typeof CONVERSATION_CAPTURE_LANE;
  role: MemoryEventRole;
  text: string;
  occurredAt: number;
}

export interface ConversationTurnQuery {
  projectId: string;
  speaker?: ConversationSpeaker;
  channel?: string;
  threadId?: string;
  sessionId?: string;
  limit?: number;
}

export interface ConversationCapturePorts {
  recordTurn(input: RawMemoryEventInput): MemoryEvent;
  nextTurnSeq(threadId: string, projectId: string): number;
  assembleTurn(
    events: MemoryEvent[],
    context: { projectId: string; sessionId: string; sourceAgent: string; conversationThreadId: string; now: number },
  ): void;
}

export class ConversationCaptureService {
  constructor(private readonly db: Database, private readonly ports: ConversationCapturePorts) {}

  async captureTurn(input: ConversationTurnInput): Promise<ConversationTurnRecord> {
    const projectId = requireText(input.projectId, 'project_id_required');
    const agentId = requireText(input.agentId, 'agent_id_required');
    const sessionId = requireText(input.sessionId, 'conversation_session_id_required');
    const channel = requireText(input.channel, 'conversation_channel_required');
    const text = input.text ?? '';
    if (!text.trim()) throw new Error('conversation_text_required');
    const speaker = requireSpeaker(input.speaker);
    const excluded = excludeExplicitSpans(text).text;
    const occurredAt = input.occurredAt ?? Date.now();
    const threadId = input.threadId?.trim() || sessionId;
    const turnSeq = this.ports.nextTurnSeq(threadId, projectId);
    const turnId = input.turnId?.trim() || `${agentId}:${sessionId}:${turnSeq}:${occurredAt}`;
    const speakerLabel = input.speakerLabel?.trim();

    const event = this.ports.recordTurn({
      projectId,
      threadId,
      sessionId,
      turnId,
      turnSeq,
      role: CONVERSATION_SPEAKER_ROLES[speaker],
      content: excluded,
      occurredAt,
      sourceId: `${agentId}:${sessionId}`,
      metadata: {
        ...(input.metadata ?? {}),
        sourceAgent: agentId,
        captureLane: CONVERSATION_CAPTURE_LANE,
        speaker,
        ...(speakerLabel ? { speakerLabel } : {}),
        channel,
      },
    });

    const written = (event.payload as { text: string }).text;

    this.ports.assembleTurn([event], {
      projectId,
      sessionId,
      sourceAgent: agentId,
      conversationThreadId: threadId,
      now: occurredAt,
    });

    return {
      eventId: event.eventId,
      projectId,
      agentId,
      sessionId,
      threadId,
      turnId,
      turnSeq,
      speaker,
      ...(speakerLabel ? { speakerLabel } : {}),
      channel,
      lane: CONVERSATION_CAPTURE_LANE,
      role: CONVERSATION_SPEAKER_ROLES[speaker],
      text: written,
      occurredAt,
    };
  }

  listTurns(query: ConversationTurnQuery): ConversationTurnRecord[] {
    const projectId = requireText(query.projectId, 'project_id_required');
    const speaker = query.speaker === undefined ? undefined : requireSpeaker(query.speaker);
    const conditions = [
      `event_type = 'RAW_EVENT_RECORDED'`,
      `COALESCE(project_id, '') = ?`,
      `json_valid(payload_json)`,
      `json_extract(payload_json, '$.metadata.captureLane') = ?`,
    ];
    const params: Array<string | number> = [projectId, CONVERSATION_CAPTURE_LANE];
    if (speaker !== undefined) {
      conditions.push(`json_extract(payload_json, '$.metadata.speaker') = ?`);
      params.push(speaker);
    }
    if (query.channel !== undefined) {
      conditions.push(`json_extract(payload_json, '$.metadata.channel') = ?`);
      params.push(query.channel);
    }
    if (query.threadId !== undefined) {
      conditions.push(`COALESCE(thread_id, '') = ?`);
      params.push(query.threadId);
    }
    if (query.sessionId !== undefined) {
      conditions.push(`COALESCE(session_id, '') = ?`);
      params.push(query.sessionId);
    }
    params.push(boundedLimit(query.limit));
    const rows = this.db.prepare(`
      SELECT event_id, project_id, session_id, thread_id, turn_id, turn_seq, role, occurred_at,
             json_extract(payload_json, '$.text') AS text, payload_json
      FROM memory_events
      WHERE ${conditions.join(' AND ')}
      ORDER BY occurred_at ASC, global_seq ASC
      LIMIT ?
    `).all(...params) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const payload = JSON.parse(String(row.payload_json)) as { metadata?: Record<string, unknown> };
      const metadata = payload.metadata ?? {};
      return {
        eventId: String(row.event_id),
        projectId: String(row.project_id ?? ''),
        agentId: String(metadata.sourceAgent ?? ''),
        sessionId: String(row.session_id ?? ''),
        threadId: String(row.thread_id ?? ''),
        turnId: String(row.turn_id ?? ''),
        turnSeq: Number(row.turn_seq ?? 0),
        speaker: metadata.speaker as ConversationSpeaker,
        ...(metadata.speakerLabel ? { speakerLabel: String(metadata.speakerLabel) } : {}),
        channel: String(metadata.channel ?? ''),
        lane: CONVERSATION_CAPTURE_LANE,
        role: row.role as MemoryEventRole,
        text: String(row.text ?? ''),
        occurredAt: Number(row.occurred_at ?? 0),
      };
    });
  }
}

function requireSpeaker(value: ConversationSpeaker): ConversationSpeaker {
  if (!CONVERSATION_SPEAKERS.includes(value)) {
    throw new Error(`invalid_conversation_speaker: expected one of ${CONVERSATION_SPEAKERS.join(', ')}`);
  }
  return value;
}

function requireText(value: string | undefined, code: string): string {
  const normalized = (value ?? '').trim();
  if (!normalized) throw new Error(code);
  return normalized;
}

function boundedLimit(value: number | undefined): number {
  const limit = value ?? 50;
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('invalid_limit');
  return Math.min(500, limit);
}
