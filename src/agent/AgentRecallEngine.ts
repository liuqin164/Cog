import type { MemoryKernel } from '../factory.js';
import { classifySocialTurn, isSocialTurn } from '../context/SocialTurn.js';
import type { MemoryAtlasCard, MemoryAtlasEdge, MemoryAtlasNode, MemoryAtlasRelatedCard, MemoryAtlasRelaxationStep } from '../atlas/MemoryAtlasTypes.js';
import {
  memoryEventCharRange,
  memoryEventLabel,
  memoryEventSourceRange,
  normalizeSourceContextWindow,
} from '../recall/SourceContextMetadata.js';
import { filterSuperseded, type SupersessionView } from '../recall/SupersessionFilter.js';
import { applyValueCorrections, readValueCorrections } from '../recall/ValueCorrectionSupersede.js';
import { isOperationalNoiseText } from '../recall/RecallGovernance.js';
import { correctionAffects, profileCorrectionSignals, type ProfileCorrectionSignal } from '../profile/CorrectionSignal.js';
import { readStructuredRecords, type StructuredExtractionRecord } from '../engine/StructuredExtractionStore.js';
import { placeMentions } from '../atlas/GraphCurator.js';
import type { ProfileRecallEntry } from '../profile/index.js';
import type { MemoryEvent } from '../types/index.js';
import type { ChannelBinding, Occasion, OccasionWithholdReason } from '../occasion/index.js';
import { eventsVisibleToAgent, isAgentRawEvent } from './AgentScopeRules.js';
import {
  compileAgentRecallQuery,
  extractRecallKeywords,
  type AgentRecallIntent,
  type AgentRecallQueryPlan,
} from './AgentRecallQueryCompiler.js';
import { cliArg } from '../utils/CliArgument.js';
import { projectPhaseItems } from '../recall/PhaseProjection.js';
import { localDateRange, nextCivilDate } from '../utils/LocalDateContext.js';
import { relativeDateRange } from '../temporal/RelativeDateRange.js';
import { eventHoldsSecretMark } from '../security/SecretMarks.js';
import { eventMemoryExcluded } from './MemoryExclusion.js';
import { eventHoldsLifeSensitivityMark } from '../security/LifeSensitivity.js';
import { RecallDecisionTrace, type RecallTraceSuppression } from '../observability/RecallDecisionTrace.js';
import { TraceStore } from '../observability/TraceStore.js';
import { digestAnchors } from '../session/SessionDigest.js';
import { sessionTokens } from '../session/SessionContextAssembler.js';
import { detectBackReference, type BackReferenceRewrite, type BackReferenceTopicAnchor } from './BackReference.js';
import { namedPeopleInText } from '../commitment/CommitmentRecognition.js';
import type { CommitmentEntry, CommitmentStatus } from '../commitment/CommitmentBook.js';
import type {
  AgentRecallDecisionTrace,
  AgentRecallItem,
  AgentRecallQuery,
  AgentRecallResult,
  AgentRecallSourceAnchor,
  AgentRecallSourceContext,
  AgentRecallSourceContextEvent,
  RecallCoreResult,
  RecallSuppressionReason,
  ZeroExplanation,
} from './AgentMemoryTypes.js';
import {
  ATLAS_RECALL_NODE_TYPES,
  TOOL_OBSERVATION_TRUST,
  TOOL_OBSERVATION_WHY_MATCHED,
} from './AgentMemoryTypes.js';
import { isAllowedRawEventCollection } from './AgentMemoryScope.js';
import {
  contentCueOverlap,
  contentCues,
  discriminativeProbes,
  FORENSIC_SOCIAL_EXEMPT_INTENTS,
  isPromotedToolObservation,
  isToolObservationEvent,
  LIFE_SENSITIVITY_WITHHELD_EVENT_IDS,
  laneAllowed,
  localDateCue,
  mergeSuppressions,
  occasionChainEvents,
  occasionDecisionFor,
  occasionEventText,
  overlapIsOnlySmallTalk,
  recallDecisionTrace,
  recallDecisionTraceForSelection,
  SECRET_WITHHELD_EVENT_IDS,
  sameRecallContent,
  suppressionsForTrace,
  uniqueNonEmpty,
  withRedactionMarks,
  ZERO_EXPLANATION_SAMPLE,
} from './AgentRecallText.js';
const RRF_K = 60;
const RELATIVE_WINDOW_BOOST = 0.004;
const RELATIVE_QUERY_FILLERS = new Set([...'发生做聊说讨论问提干记告诉事情要跟去来刚才方', 'just', 'now', 'moments', 'ago']);
const RAW_TERM_DF_CACHE = new WeakMap<object, { watermark: number; counts: Map<string, number> }>();
const PRIVATE_CHECKED_ITEMS = new WeakMap<object, WeakSet<AgentRecallItem>>();
const FREQUENT_TERM_MIN = 3;
const DISCRIMINATIVE_TERM_BUDGET = 8;
const RAW_LANE_CANDIDATE_FLOOR = 40;
const RAW_LANE_CANDIDATE_CAP = 200;
const RERANK_ENABLED = process.env.COGMEM_RERANK !== '0';
const QUERY_EXPANSION_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/办公室|地址|新址/u, '公司 搬到 新址 地址'],
  [/设计|管设计/u, '设计 设计总监 视觉 负责'],
  [/周边|附近|交通/u, '附近 周边 地铁 站'],
  [/最后|定在|改到|改在|换到/u, '改到 搬到 现在 定在'],
  [/谁负责|谁在负责|负责人|谁管/u, '负责 负责人'],
  [/主要做什么|做什么的|干什么/u, '做 系统 项目'],
  [/什么时候|时间|几点/u, '时间 提醒 点'],
  [/新工作|新账号/u, '现在 改了 改成 不是'],
  [/下雨/u, '下雨 花箱 搬进 仓库'],
  [/团建|发布会/u, '团建 发布会 地点 改到'],
  [/方案|目标/u, '目标 方案 发布'],
  [/预算/u, '预算 审核 负责'],
  [/在哪|哪里|哪儿/u, '地址 位置 地点'],
];
const BACK_REFERENCE_ANCHOR_TTL_MS = 30 * 60_000;
const PULSE2_MAX_ITEMS = 2;
const PULSE2_TOKEN_BUDGET = 320;
const PULSE2_TIME_NEAR_DAYS = 2;
const PULSE2_OVERHEAD_TOKENS = 24;
const PULSE2_FACET_EDGE_LIMIT = 2000;
const PULSE2_NEIGHBOR_SCAN_LIMIT = 128;
const PULSE2_EDGE_WEIGHTS = {
  sameDay: 1,
  nearbyDay: 0.55,
  nearbyDayStepDecay: 0.15,
  entity: 0.8,
  topic: 0.7,
  place: 0.85,
} as const;
interface Pulse2Seed { item: AgentRecallItem; episodeId: string; seedEventId: string; occurredAt: number }
interface Pulse2EdgeInfo { relation: string; facetId: string; facetKind: 'time' | 'entity' | 'topic' | 'place'; weight: number }
interface Pulse2SeedFacet { facetId: string; edgeInfo: Pulse2EdgeInfo; seed: Pulse2Seed; confidence: number; weight: number; edgeFrom: string }
interface Pulse2Candidate { event: MemoryEvent; score: number; facet: Pulse2SeedFacet; edgeRelation: string; edgeConfidence: number; neighborEpisodeId: string }
const PROFILE_CUE_STOP_WORDS = new Set([
  '什么', '怎么', '为什么', '哪些', '哪个', '多少', '是否', '有没有', '我们', '你们', '他们',
  '上次', '之前', '以前', '当时', '现在', '最近', '问题', '记忆',
  'the', 'a', 'an', 'what', 'did', 'do', 'we', 'you', 'last', 'about',
]);
const NAME_AT_CUT = /(?:外婆|外公|妈妈|爸爸|爷爷|奶奶|姥姥|姥爷|婆婆|姐姐|妹妹|哥哥|弟弟)|[\p{Script=Han}](?:阿姨|叔叔|舅舅|老师|医生|师傅|先生|女士|同学|经理|主任|老板|姐(?!姐)|叔(?!叔)|哥(?!哥)|姨(?!姨)|总)/gu;
function clipName(text: string, limit: number): string {
  if (text.length <= limit) return text;
  for (const match of text.matchAll(NAME_AT_CUT)) {
    const start = match.index!;
    const end = start + match[0].length;
    if (start < limit && limit < end) return text.slice(0, end);
  }
  return text.slice(0, limit);
}
const COMMITMENT_PROMISE_CUE = /(?:承诺|答应|说好|约好|提醒|期限|截止|到期|待办|安排|约定|remind|promise|commitment|deadline|due)/iu;
const COMMITMENT_CONTEXT_CUE = /(?:承诺|答应|说好|约好|提醒|期限|截止|到期|待办|安排|约定|说过|说了|提到|聊过|remind|promise|commitment|deadline|due)/iu;
function commitmentTokensOf(value: string): Set<string> {
  const tokens = new Set<string>();
  const lower = value.toLowerCase();
  for (const run of lower.match(/[\u3400-\u9fff]+/gu) ?? []) {
    for (let index = 0; index + 1 < run.length; index += 1) tokens.add(run.slice(index, index + 2));
  }
  for (const word of lower.match(/[a-z0-9_]{2,}/gu) ?? []) tokens.add(word);
  return tokens;
}
function commitmentDueText(dueAt: number | undefined, dueCondition: string | undefined, timeZone: string | undefined): string {
  if (typeof dueAt === 'number') {
    try {
      return new Intl.DateTimeFormat('zh-CN', { ...(timeZone ? { timeZone } : {}), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(dueAt);
    } catch {
      return new Date(dueAt).toISOString();
    }
  }
  return dueCondition ? `条件：${dueCondition}` : '无期限';
}
export class AgentRecallEngine {
  private recallContextCache?: Map<string, { ids: string[]; index: Map<string, number> }>;
  private readonly privateAtlasEvidence = new WeakMap<AgentRecallItem, string[]>();
  constructor(private readonly kernel: MemoryKernel, private readonly binding?: ChannelBinding) {}
  recall(query: AgentRecallQuery): AgentRecallResult {
    const previous = this.recallContextCache;
    this.recallContextCache = new Map();
    try {
      return this.recallInternal(query);
    } finally {
      this.recallContextCache = previous;
    }
  }
  private recallInternal(query: AgentRecallQuery): AgentRecallResult {
    query = this.withRelativeDates(query);
    const rewrite = this.rewriteBackReference(query);
    if (rewrite?.topicAnchors !== undefined && rewrite.topicAnchors.length >= 2) {
      const menu = this.followUpMenu(query, rewrite);
      if (menu) {
        this.recordRecallTrace(query, menu, [], rewrite);
        return menu;
      }
    }
    if (rewrite?.anchorText) query = { ...query, anchorText: rewrite.anchorText };
    if (rewrite?.topicAnchor !== undefined && rewrite.anchorTime !== undefined) {
      query = { ...query, startTime: Math.max(query.startTime ?? 0, rewrite.anchorTime + 1) };
    }
    if (rewrite?.followUp && rewrite.kind === 'previous_session' && rewrite.anchorTime !== undefined) {
      query = { ...query, startTime: Math.max(query.startTime ?? 0, rewrite.anchorTime) };
    }
    query = this.scopeExcludedSessionTail(query);
    const { result, suppressedIds } = this.recallPrivate(rewrite ? { ...query, pulse2: false } : query);
    const answered = this.withSharedLane(query, result);
    const gated = this.applyOccasionGate(query, answered, suppressedIds);
    const finished = this.finishBackReference(query, rewrite, gated.result, gated.suppressedIds.length > 0);
    this.touchAtlasRecallHits(query, finished);
    this.recordRecallTrace(query, finished, gated.suppressedIds, rewrite);
    this.rememberCanonicalIds(query, finished);
    return finished;
  }
  private readonly lastCanonicalIds = new Map<string, { ids: string[]; at: number }>();
  private withRelativeDates(query: AgentRecallQuery): AgentRecallQuery {
    const timeZone = query.timeZone ?? this.kernel.eventStore.getProjectTimeZone();
    const relative = relativeDateRange(query.query, { now: query.now, localDateNow: query.localDateNow, timeZone });
    const hasContent = relative ? contentCues(relative.rest ?? query.query).some((cue) => !RELATIVE_QUERY_FILLERS.has(cue)) : false;
    return {
      ...query,
      ...(timeZone === undefined ? {} : { timeZone }),
      ...(relative && !hasContent ? { startTime: query.startTime ?? relative.from, endTime: query.endTime ?? relative.to } : {}),
      ...(relative && hasContent ? { relativeWindow: { from: relative.from, to: relative.to } } : {}),
    };
  }
  private rewriteBackReference(query: AgentRecallQuery): BackReferenceRewrite | undefined {
    if (query.anchorText?.trim()) return undefined;
    const detection = detectBackReference(query.query);
    if (!detection) return undefined;
    if (detection.kind === 'state_follow_up') {
      const sessionId = query.excludeSessionId ?? query.sessionId;
      const stored = sessionId === undefined ? undefined : this.lastCanonicalIds.get(this.canonicalKey(query, sessionId));
      const storedFresh = stored !== undefined && (query.now ?? Date.now()) - stored.at <= BACK_REFERENCE_ANCHOR_TTL_MS;
      if (!storedFresh) {
        const anchors = this.followUpTopicAnchors(query);
        if (anchors.length >= 2) return { ...detection, anchorText: '', terms: [], topicAnchors: anchors };
        if (anchors.length === 1) {
          const [anchor] = anchors;
          return { ...detection, anchorText: anchor.cues.join(' '), anchorTime: anchor.occurredAt, terms: anchor.cues, topicAnchor: anchor };
        }
      }
    }
    try {
      const anchor = this.backReferenceAnchor(query, detection.kind);
      return {
        ...detection,
        anchorText: anchor.text,
        anchorTime: anchor.occurredAt,
        terms: anchor.text === '' ? [] : anchor.text.split(/\s+/u).filter(Boolean),
      };
    } catch {
      return undefined;
    }
  }
  private backReferenceAnchor(query: AgentRecallQuery, kind: BackReferenceRewrite['kind']): { text: string; occurredAt?: number } {
    const terms = new Set<string>();
    let occurredAt: number | undefined;
    const scopeQuery = { ...query, sessionId: undefined, excludeSessionId: undefined, excludeSessionBeforeTurnSeq: undefined };
    const addText = (text: string | undefined): void => {
      if (!text) return;
      for (const term of digestAnchors(text)) if (term.trim() !== '') terms.add(term.trim());
      for (const term of extractRecallKeywords(text).slice(0, 6)) terms.add(term);
    };
    const inScope = (event: MemoryEvent): boolean => isAgentRawEvent(event, query.agentId)
      && this.isRawEventInRecallScope(event, scopeQuery, query.intent);
    if (kind === 'previous_session') {
      const previousSessionId = this.findPreviousSessionId(query);
      const events = previousSessionId ? this.getSessionEvents(previousSessionId, query, 24) : [];
      for (const event of events
        .filter((candidate) => candidate.role === 'user' || candidate.role === 'assistant')
        .filter((candidate) => this.hasReadableEventText(candidate) && inScope(candidate))
        .slice(-4)) {
        occurredAt = occurredAt === undefined ? event.occurredAt : Math.min(occurredAt, event.occurredAt);
        addText(this.rawEventText(event));
      }
    } else {
      const sessionId = query.excludeSessionId ?? query.sessionId;
      if (sessionId) {
        const page = this.kernel.eventStore.queryEvents(1, Math.max((query.excludeSessionTailTurns ?? 0) * 2, 12), {
          projectId: query.projectId !== undefined ? [query.projectId] : undefined,
          sessionId: [sessionId],
          order: 'desc',
        });
        let assistant = false;
        let user = false;
        for (const event of page.records) {
          if (event.role === 'tool' || !this.hasReadableEventText(event) || !inScope(event)) continue;
          const text = this.rawEventText(event);
          if (normalizeQueryText(text) === normalizeQueryText(query.query)) continue;
          if (event.role === 'assistant' && !assistant) {
            assistant = true;
            addText(text);
          } else if (event.role === 'user' && !user) {
            user = true;
            addText(text);
          }
          if (assistant && user) break;
        }
      }
      if (sessionId) {
        const at = query.now ?? Date.now();
        const stored = this.lastCanonicalIds.get(this.canonicalKey(query, sessionId));
        if (stored && at - stored.at <= BACK_REFERENCE_ANCHOR_TTL_MS) {
          for (const id of stored.ids) terms.add(id);
        }
      }
    }
    return { text: [...terms].filter((term) => term.length >= 2).slice(0, 12).join(' '), occurredAt };
  }
  private followUpTopicAnchors(query: AgentRecallQuery): BackReferenceTopicAnchor[] {
    const projectId = query.projectId;
    if (!projectId) return [];
    const now = query.now ?? Date.now();
    const scopeQuery = { ...query, sessionId: undefined, excludeSessionId: undefined, excludeSessionBeforeTurnSeq: undefined };
    const cuesOf = (text: string): string[] => [...new Set([...digestAnchors(text), ...extractRecallKeywords(text)])]
      .map((term) => term.trim())
      .filter((term) => term.length >= 2)
      .slice(0, 12);
    const inScope = (eventId?: string): boolean => {
      if (!eventId) return false;
      const event = this.kernel.eventStore.getEvent(eventId);
      return event !== null
        && !eventHoldsSecretMark(event)
        && !eventHoldsLifeSensitivityMark(event)
        && this.isRawEventInRecallScope(event, scopeQuery, query.intent);
    };
    const live: BackReferenceTopicAnchor[] = [];
    const episodes: BackReferenceTopicAnchor[] = [];
    try {
      for (const episode of this.kernel.listEpisodes({ projectId, statuses: ['soft_sealed', 'sealed'], limit: 6 })) {
        if (!inScope(episode.startEventId) || this.episodeHasPrivateEvent(episode.episodeId)) continue;
        const text = (episode.summary ?? episode.topicPath ?? episode.episodeType).trim();
        if (text === '') continue;
        episodes.push({
          kind: 'episode',
          text,
          cues: cuesOf(`${episode.topicPath ?? ''} ${text}`),
          occurredAt: Math.max(episode.sealedAt ?? 0, episode.updatedAt),
          eventId: episode.startEventId,
        });
      }
    } catch {  }
    try {
      for (const entry of this.kernel.commitments.list({ projectId, now, limit: 8 })) {
        if (entry.status === 'completed' || entry.status === 'cancelled') continue;
        const events = this.commitmentSourceEvents(entry.sourceRefs, scopeQuery, query.intent);
        if (!events) continue;
        const eventId = events[0]!.eventId;
        const text = entry.recipient && !entry.content.includes(entry.recipient) ? `${entry.content}（收件人：${entry.recipient}）` : entry.content;
        live.push({ kind: 'commitment', text, cues: cuesOf(text), occurredAt: entry.openedAt, eventId });
      }
    } catch {  }
    try {
      for (const entry of this.kernel.intentions.list({ projectId, now, statuses: ['active'], limit: 8 })) {
        const events = this.commitmentSourceEvents(entry.sourceRefs, scopeQuery, query.intent);
        if (!events) continue;
        const eventId = events[0]!.eventId;
        live.push({ kind: 'intention', text: entry.content, cues: cuesOf(entry.content), occurredAt: entry.openedAt, eventId });
      }
    } catch {  }
    const seen = new Set<string>();
    return (live.length > 0 ? live : episodes)
      .sort((left, right) => right.occurredAt - left.occurredAt)
      .filter((anchor) => {
        const key = normalizeQueryText(anchor.text);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 5);
  }
  private followUpMenu(query: AgentRecallQuery, rewrite: BackReferenceRewrite): AgentRecallResult | undefined {
    const candidates: AgentRecallItem[] = [];
    for (const anchor of rewrite.topicAnchors ?? []) {
      const event = anchor.eventId ? this.kernel.eventStore.getEvent(anchor.eventId) : undefined;
      if (!event) continue;
      candidates.push({
        id: anchor.eventId!,
        text: anchor.text.replace(/\s+/gu, ' ').slice(0, 100),
        tags: ['recall_menu', 'topic_anchor'],
        source: anchor.eventId!,
        sourceAnchor: this.toAgentSourceAnchor(event),
      });
    }
    const visible = this.gateOccasionEntries(candidates, query).items;
    if (visible.length < 2) return undefined;
    const text = [
      '<recent-items>',
      '最近像是有几件事，你想问哪一件？',
      ...visible.slice(0, 3).map((item) => `- ${item.text} · mem:${item.source}`),
      '</recent-items>',
    ].join('\n');
    return {
      recallMode: 'raw_ledger_fallback',
      semanticIndex: false,
      fallbackUsed: true,
      items: [{ id: 'topic-anchor-menu', text, tags: ['recall_menu', 'topic_anchor_menu'], source: 'recall_menu' }],
      decisionTrace: recallDecisionTrace('none', 'back_reference_menu', {
        graph: 0, navigation: 0, scopedNavigation: 0, brainFallback: 0, rawLedger: 0, atlas: 0,
      }, 1),
    };
  }
  private followUpStateChanges(query: AgentRecallQuery, anchor: BackReferenceTopicAnchor): string[] {
    const projectId = query.projectId;
    if (!projectId) return [];
    const now = query.now ?? Date.now();
    const bigrams = (text: string): string[] => {
      const chars = [...normalizeQueryText(text).replace(/\s+/gu, '')];
      const out: string[] = [];
      for (let index = 0; index + 1 < chars.length; index += 1) out.push(`${chars[index]}${chars[index + 1]}`);
      return out;
    };
    const anchorBigrams = new Set(bigrams(anchor.text));
    const matches = (text: string): boolean => bigrams(text).filter((pair) => anchorBigrams.has(pair)).length >= 2;
    const statusLabel: Record<string, string> = {
      pending: '仍待办', due_soon: '快到期', overdue: '已逾期', completed: '已完成', cancelled: '已取消',
      active: '进行中', done: '已完成', abandoned: '已放弃', converted: '已转成承诺', stale: '已过期',
    };
    const scope = { ...query, sessionId: undefined, excludeSessionId: undefined, excludeSessionTailTurns: undefined, excludeSessionBeforeTurnSeq: undefined, startTime: undefined, endTime: undefined };
    const lines: string[] = [];
    try {
      for (const entry of this.kernel.commitments.list({ projectId, now, limit: 50, statuses: ['pending', 'due_soon', 'overdue', 'completed', 'cancelled'] })) {
        if (!matches(entry.content)) continue;
        const sources = this.commitmentSourceEvents(entry.sourceRefs, scope, query.intent);
        if (!sources) continue;
        const mark = entry.recipient && !entry.content.includes(entry.recipient) ? `（收件人：${entry.recipient}）` : '';
        const origin = `；出处：mem:${sources[0]!.eventId}`;
        lines.push(`承诺「${clipName(entry.content.replace(/\s+/gu, ' '), 100 - mark.length)}${mark}」：${statusLabel[entry.status] ?? entry.status}；期限：${commitmentDueText(entry.dueAt, entry.dueCondition, this.kernel.eventStore.getProjectTimeZone())}${origin}`);
      }
    } catch {  }
    try {
      for (const entry of this.kernel.intentions.list({ projectId, now, limit: 50, statuses: ['active', 'done', 'abandoned', 'converted', 'stale'] })) {
        if (!matches(entry.content)) continue;
        const sources = this.commitmentSourceEvents(entry.sourceRefs, scope, query.intent);
        if (!sources) continue;
        lines.push(`打算「${entry.content.replace(/\s+/gu, ' ').slice(0, 100)}」：${statusLabel[entry.status] ?? entry.status}`);
      }
    } catch {  }
    return lines.slice(0, 3);
  }
  private finishBackReference(
    query: AgentRecallQuery,
    rewrite: BackReferenceRewrite | undefined,
    result: AgentRecallResult,
    gateWithheld: boolean,
  ): AgentRecallResult {
    if (!rewrite) return result;
    const ordered = !rewrite.followUp || result.items.length < 2
      ? result
      : {
          ...result,
          items: [...result.items].sort((left, right) => (
            (right.sourceAnchor?.occurredAt ?? right.sourceContext?.event?.occurredAt ?? 0)
            - (left.sourceAnchor?.occurredAt ?? left.sourceContext?.event?.occurredAt ?? 0)
          )),
        };
    const changes = rewrite.topicAnchor === undefined ? [] : this.followUpStateChanges(query, rewrite.topicAnchor);
    const withChanges = changes.length === 0
      ? ordered
      : {
          ...ordered,
          items: [{
            id: 'topic-state-changes',
            text: ['<state-changes>', ...changes, '</state-changes>'].join('\n'),
            tags: ['state_changes'],
            source: 'state_changes',
          }, ...ordered.items],
        };
    if (withChanges.items.length > 0 || !query.projectId) return withChanges;
    if (gateWithheld) return ordered;
    let episodes: ReturnType<MemoryKernel['listEpisodes']>;
    try {
      episodes = this.kernel.listEpisodes({ projectId: query.projectId, limit: 5 });
    } catch {
      return ordered;
    }
    if (episodes.length === 0) return ordered;
    const menuQuery = { ...query, sessionId: undefined, excludeSessionId: undefined, excludeSessionBeforeTurnSeq: undefined };
    const candidates: AgentRecallItem[] = [];
    for (const episode of episodes) {
      const event = this.kernel.eventStore.getEvent(episode.startEventId);
      if (!event || !this.isRawEventInRecallScope(event, menuQuery, query.intent) || this.episodeHasPrivateEvent(episode.episodeId)) continue;
      candidates.push({
        id: episode.startEventId,
        text: String(episode.summary ?? episode.topicPath ?? episode.episodeType).slice(0, 80),
        tags: ['recall_menu'],
        source: episode.startEventId,
        sourceAnchor: this.toAgentSourceAnchor(event),
      });
    }
    const visible = this.gateOccasionEntries(candidates, menuQuery).items;
    if (visible.length === 0) return ordered;
    const text = [
      '<recent-items>',
      '最近事项（可指代其一继续问）：',
      ...visible.map((item) => `- ${item.text} · mem:${item.source}`),
      '</recent-items>',
    ].join('\n');
    return {
      ...ordered,
      items: [{ id: 'recent-items-menu', text, tags: ['recall_menu'], source: 'recall_menu' }],
    };
  }
  private episodeHasPrivateEvent(episodeId: string): boolean {
    return this.kernel.episodeStore.listEventLinks(episodeId).some((link) => {
      const event = this.kernel.eventStore.getEvent(link.eventId);
      return !event || eventMemoryExcluded(event) || eventHoldsSecretMark(event) || eventHoldsLifeSensitivityMark(event);
    });
  }
  private rememberCanonicalIds(query: AgentRecallQuery, result: AgentRecallResult): void {
    const sessionId = query.excludeSessionId ?? query.sessionId;
    if (query.readOnly || !query.recordBackReferenceAnchor || !sessionId) return;
    const ids = result.items
      .map((item) => item.canonicalId)
      .filter((id): id is string => typeof id === 'string' && id.trim() !== '')
      .slice(0, 5);
    if (ids.length === 0) return;
    const at = query.now ?? Date.now();
    this.lastCanonicalIds.set(this.canonicalKey(query, sessionId), { ids, at });
    for (const [key, value] of this.lastCanonicalIds) {
      if (at - value.at > BACK_REFERENCE_ANCHOR_TTL_MS) this.lastCanonicalIds.delete(key);
    }
  }
  private canonicalKey(query: AgentRecallQuery, sessionId: string): string {
    return `${query.agentId}\u0000${sessionId}`;
  }
  private effectiveQueryText(query: AgentRecallQuery): string {
    return [query.query, query.anchorText]
      .map((text) => String(text ?? '').trim())
      .filter(Boolean)
      .join(' ');
  }
  private touchAtlasRecallHits(query: AgentRecallQuery, result: AgentRecallResult): void {
    if (query.readOnly || !query.projectId) return;
    const nodeIds = new Set<string>();
    for (const item of result.items) {
      if (!item.canonicalId) continue;
      if (!item.tags.some((tag) => tag === 'atlas_node' || tag === 'facet_graph' || tag === 'atlas_path')) continue;
      nodeIds.add(item.canonicalId);
    }
    if (!nodeIds.size) return;
    try {
      this.kernel.touchMemoryAtlas({
        projectId: query.projectId,
        nodeIds: [...nodeIds],
        reason: 'recall_hit',
        query: String(query.query ?? ''),
      });
    } catch (error) {
      this.kernel.pipelineMetrics.recordNonFatal('memory_atlas_recall_touch_failed', {
        projectId: query.projectId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  private scopeExcludedSessionTail(query: AgentRecallQuery): AgentRecallQuery {
    const sessionId = query.excludeSessionId;
    const turns = query.excludeSessionTailTurns;
    if (!sessionId || !turns || turns <= 0) return query;
    const page = this.kernel.eventStore.queryEvents(1, Math.max(turns * 2, 2), {
      projectId: query.projectId !== undefined ? [query.projectId] : undefined,
      sessionId: [sessionId],
      order: 'desc',
    });
    const sequences = page.records
      .map((event) => event.turnSeq)
      .filter((value): value is number => typeof value === 'number');
    if (sequences.length === 0) return query;
    const latest = Math.max(...sequences);
    return { ...query, excludeSessionBeforeTurnSeq: latest - turns + 1 };
  }
  visibleCommitmentEntries(input: { projectId: string; agentId: string; now?: number; limit?: number; statuses?: CommitmentStatus[] }): CommitmentEntry[] {
    const scope: AgentRecallQuery = { projectId: input.projectId, agentId: input.agentId, query: '' };
    const now = input.now ?? Date.now();
    return this.kernel.commitments.list({ projectId: input.projectId, now, limit: input.limit ?? 100, ...(input.statuses ? { statuses: input.statuses } : {}) })
      .filter((entry) => !entry.agentId || entry.agentId === input.agentId)
      .filter((entry) => this.commitmentSourceEvents(entry.sourceRefs, scope) !== null);
  }
  private commitmentSourceEvents(refs: ReadonlyArray<{ eventId?: string }> | undefined, scope: AgentRecallQuery, intent?: AgentRecallIntent): MemoryEvent[] | null {
    if (!Array.isArray(refs) || refs.length === 0) return null;
    const events: MemoryEvent[] = [];
    for (const ref of refs) {
      const eventId = typeof ref?.eventId === 'string' ? ref.eventId.trim() : '';
      if (!eventId) return null;
      const event = this.kernel.eventStore.getEvent(eventId);
      if (!event || eventMemoryExcluded(event) || eventHoldsSecretMark(event) || eventHoldsLifeSensitivityMark(event)) return null;
      if (!this.isRawEventInRecallScope(event, scope, intent)) return null;
      events.push(event);
    }
    return events;
  }
  private withoutUnrelatedCommitmentSources(query: AgentRecallQuery, items: readonly AgentRecallItem[]): AgentRecallItem[] {
    if (!query.projectId || items.length === 0) return [...items];
    const text = this.effectiveQueryText(query).trim();
    const named = namedPeopleInText(text);
    if (named.length === 0) return [...items];
    const queryTokens = commitmentTokensOf(text);
    const now = query.now ?? Date.now();
    let entries: CommitmentEntry[];
    try {
      entries = this.kernel.commitments.list({ projectId: query.projectId, now, limit: 100 });
    } catch {
      return [...items];
    }
    const bySource = new Map<string, CommitmentEntry[]>();
    for (const entry of entries) {
      for (const ref of entry.sourceRefs) {
        if (!ref.eventId) continue;
        const list = bySource.get(ref.eventId) ?? [];
        list.push(entry);
        bySource.set(ref.eventId, list);
      }
    }
    if (bySource.size === 0) return [...items];
    return items.filter((item) => {
      const raw = item.sourceType === 'raw_ledger' || item.tags.includes('raw_ledger');
      if (!raw) return true;
      const eventId = item.sourceAnchor?.eventId ?? item.id;
      const related = bySource.get(eventId);
      if (!related) return true;
      return related.some((entry) => {
        if (!named.some((name) => {
          const recipient = (entry.recipient ?? '').trim();
          return recipient ? recipient.includes(name) : entry.content.includes(name);
        })) return false;
        if (COMMITMENT_CONTEXT_CUE.test(text)) return true;
        const contentTokens = commitmentTokensOf(entry.content);
        for (const token of commitmentTokensOf(entry.recipient ?? '')) contentTokens.delete(token);
        let overlap = 0;
        for (const token of queryTokens) if (contentTokens.has(token)) overlap += 1;
        return overlap >= 2;
      });
    });
  }
  private withCommitmentItems(query: AgentRecallQuery, result: RecallCoreResult, limit: number): RecallCoreResult {
    if (!query.projectId || query.intent === 'forensic_quote' || query.intent === 'previous_session_summary') return result;
    const text = this.effectiveQueryText(query).trim();
    if (!text) return result;
    const queryTokens = commitmentTokensOf(text);
    const named = namedPeopleInText(text);
    const timeZone = this.kernel.eventStore.getProjectTimeZone();
    const now = query.now ?? Date.now();
    const scope = { ...query, sessionId: undefined, excludeSessionId: undefined, excludeSessionTailTurns: undefined, excludeSessionBeforeTurnSeq: undefined };
    const statusLabel: Record<string, string> = { pending: '仍待办', due_soon: '快到期', overdue: '已逾期', completed: '已完成', cancelled: '已取消' };
    const matches: Array<{ score: number; item: AgentRecallItem }> = [];
    for (const entry of this.kernel.commitments.list({ projectId: query.projectId, now, limit: 100, statuses: ['pending', 'due_soon', 'overdue', 'completed', 'cancelled'] })) {
      if (entry.agentId && entry.agentId !== query.agentId) continue;
      const content = entry.content.replace(/\s+/gu, ' ').trim();
      if (!content) continue;
      const recipient = (entry.recipient ?? '').trim();
      if (named.length > 0 && !(named.length === 1 && named[0] === recipient)) continue;
      const contentTokens = commitmentTokensOf(content);
      for (const token of commitmentTokensOf(recipient)) contentTokens.delete(token);
      let score = 0;
      for (const token of queryTokens) if (contentTokens.has(token)) score += 1;
      const recipientHit = recipient !== '' && text.includes(recipient);
      if (!(recipientHit ? COMMITMENT_PROMISE_CUE.test(text) || score >= 2 : score >= 4)) continue;
      const sources = this.commitmentSourceEvents(entry.sourceRefs, scope, query.intent);
      if (!sources) continue;
      const sourceEvent = sources[0]!;
      const mark = recipient && !content.includes(recipient) ? `（收件人：${recipient}）` : '';
      matches.push({
        score: score + (recipientHit ? 2 : 0),
        item: {
          id: `commitment:${entry.commitmentId}`,
          text: `承诺「${content}${mark}」｜期限：${commitmentDueText(entry.dueAt, entry.dueCondition, timeZone)}｜状态：${statusLabel[entry.status] ?? entry.status}｜出处：mem:${sourceEvent.eventId}`,
          projectId: query.projectId,
          canonicalId: entry.commitmentId,
          tags: ['commitment', `commitment:${entry.status}`, ...(entry.owner ? [`commitment_owner:${entry.owner}`] : [])],
          source: sourceEvent.eventId,
          sourceType: 'compiled_memory',
          sourceAnchor: this.toAgentSourceAnchor(sourceEvent),
          confidence: 1,
          whyMatched: 'commitment_match',
          canAnswerExactQuote: false,
        },
      });
    }
    if (matches.length === 0) return result;
    matches.sort((left, right) => right.score - left.score);
    return { ...result, items: [...matches.slice(0, Math.max(1, Math.min(4, limit))).map((entry) => entry.item), ...result.items] };
  }
  private withProfileItems(query: AgentRecallQuery, result: RecallCoreResult): RecallCoreResult {
    if (!query.projectId) return result;
    if (query.includeProfileLane === false) return result;
    if (!laneAllowed(query.retrievalPolicy, 'graph')) return result;
    const intent = result.queryPlan?.intent;
    if (intent === 'forensic_quote' || intent === 'previous_session_summary') return result;
    const cues = [...new Set(extractRecallKeywords(this.effectiveQueryText(query)).flatMap((keyword) => discriminativeProbes(keyword)))]
      .map((cue) => cue.toLowerCase())
      .filter((cue) => cue.length >= 2 && !PROFILE_CUE_STOP_WORDS.has(cue));
    if (cues.length === 0) return result;
    const entries = this.kernel.profile.recall({
      projectId: query.projectId,
      query: this.effectiveQueryText(query),
      cues,
      now: query.now,
    });
    if (entries.length === 0) return result;
    const seen = new Set(result.items.flatMap((item) => [item.canonicalId, item.sourceAnchor?.eventId, item.id]).filter(Boolean));
    const items = entries
      .map((entry) => this.toAgentProfileItem(entry, query))
      .filter((item): item is AgentRecallItem => Boolean(item))
      .filter((item) => {
        const keys = [item.canonicalId, item.sourceAnchor?.eventId, item.id].filter(Boolean);
        if (keys.some((key) => seen.has(key))) return false;
        keys.forEach((key) => seen.add(key));
        return true;
      })
      .slice(0, query.limit ?? 5);
    if (items.length === 0) return result;
    return { ...result, items: [...result.items, ...items] };
  }
  private withoutSupersededByProfile(
    query: AgentRecallQuery,
    result: RecallCoreResult,
    signals: readonly ProfileCorrectionSignal[],
  ): { result: RecallCoreResult; suppressed: RecallTraceSuppression[] } {
    if (!query.projectId || signals.length === 0) return { result, suppressed: [] };
    if (query.intent === 'forensic_quote' || query.intent === 'previous_session_summary') return { result, suppressed: [] };
    const dropped: string[] = [];
    let stripped = false;
    const items: AgentRecallItem[] = [];
    for (const item of result.items) {
      const pruned = this.pruneProfileStaleEvidence(item, signals);
      if (!pruned.keep) { dropped.push(item.id); continue; }
      if (pruned.stripped) stripped = true;
      items.push(pruned.item);
    }
    if (dropped.length === 0 && !stripped) return { result, suppressed: [] };
    return {
      result: { ...result, items },
      suppressed: dropped.length > 0 ? [{ reason: 'profile_superseded', count: dropped.length, ids: dropped }] : [],
    };
  }
  private withoutStaleValueCorrections(query: AgentRecallQuery, core: { result: RecallCoreResult; suppressed: RecallTraceSuppression[] }): { result: RecallCoreResult; suppressed: RecallTraceSuppression[] } {
    const intent = query.intent ?? core.result.queryPlan?.intent;
    if (!query.projectId || (intent && intent !== 'memory_recall')) return core;
    const scopeQuery = intent && !query.intent ? { ...query, intent } : query;
    const isVisibleEvent = (event: MemoryEvent) => this.isRawEventInRecallScope(event, scopeQuery, intent ?? query.intent);
    const outcome = applyValueCorrections({
      items: core.result.items ?? [],
      corrections: readValueCorrections(this.kernel.eventStore.getDatabase(), query.projectId),
      eventById: (eventId) => this.kernel.eventStore.getEvent(eventId),
      isVisible: isVisibleEvent,
      startTime: query.startTime,
      endTime: query.endTime,
      now: query.now,
    });
    if (!outcome.touched) return core;
    const items = [...outcome.items];
    for (const eventId of outcome.matchedEventIds) {
      if (items.some((item) => item.sourceAnchor?.eventId === eventId)) continue;
      const event = this.kernel.eventStore.getEvent(eventId);
      if (event && isVisibleEvent(event)) items.unshift(this.toAgentRawRecallItem(event, { sourceType: 'raw_ledger', whyMatched: 'value_correction', canAnswerExactQuote: true, query, intent: core.result.queryPlan?.intent }));
    }
    return {
      result: { ...core.result, items },
      suppressed: outcome.dropped.length > 0
        ? [...core.suppressed, { reason: 'superseded_value', count: outcome.dropped.length, ids: outcome.dropped }]
        : core.suppressed,
    };
  }
  private withoutStalePlaces(query: AgentRecallQuery, core: { result: RecallCoreResult; suppressed: RecallTraceSuppression[] }): { result: RecallCoreResult; suppressed: RecallTraceSuppression[] } {
    if (!query.projectId || query.intent === 'forensic_quote' || query.intent === 'previous_session_summary') return core;
    const isVisibleEvent = (event: MemoryEvent) => this.isRawEventInRecallScope(event, query, query.intent);
    const traces = this.kernel.placeSuppressionTrace(query.projectId);
    if (traces.length === 0) return core;
    const corrections: Array<{ event: MemoryEvent; removed: string[]; from: number; to: number }> = [];
    for (const trace of traces) {
      const event = this.kernel.eventStore.getEvent(trace.sourceEventId);
      if (!event || !isVisibleEvent(event)) continue;
      const payload = event.payload as { text?: unknown; content?: unknown };
      const text = typeof payload.text === 'string' ? payload.text : typeof payload.content === 'string' ? payload.content : '';
      const { removed } = placeMentions(text);
      if (removed.length > 0) corrections.push({ event, removed, from: trace.windowFrom, to: trace.windowTo });
    }
    if (corrections.length === 0) return core;
    const dropped: string[] = [];
    const kept: AgentRecallItem[] = [];
    let stripped = false;
    for (const item of core.result.items ?? []) {
      const anchor = item.sourceAnchor?.eventId;
      if (!anchor) { kept.push(item); continue; }
      const isStale = (part: { eventId?: string; text: string; occurredAt?: number }): boolean => {
        if (corrections.some((entry) => entry.event.eventId === part.eventId)) return false;
        if (!part.eventId) return false;
        const occurredAt = part.occurredAt ?? this.kernel.eventStore.getEvent(part.eventId)?.occurredAt;
        if (occurredAt === undefined) return false;
        return corrections.some((entry) => occurredAt >= entry.from && occurredAt <= entry.to && entry.removed.some((place) => part.text.includes(place)));
      };
      if (isStale({ eventId: anchor, text: item.text, occurredAt: item.sourceContext?.event?.occurredAt ?? item.sourceAnchor?.occurredAt })) {
        dropped.push(item.id);
        continue;
      }
      const stalePairs = new Set((item.pairedEvidence ?? []).filter((pair) => isStale(pair)).map((pair) => pair.eventId));
      if (stalePairs.size > 0) {
        kept.push(this.withoutPairedEvidence(item, stalePairs));
        stripped = true;
      } else {
        kept.push(item);
      }
    }
    if (dropped.length === 0 && !stripped) return core;
    const items = [...kept];
    for (const correction of corrections) {
      if (items.some((item) => item.sourceAnchor?.eventId === correction.event.eventId)) continue;
      if (!isVisibleEvent(correction.event)) continue;
      items.unshift(this.toAgentRawRecallItem(correction.event, { sourceType: 'raw_ledger', whyMatched: 'place_correction', canAnswerExactQuote: true, query, intent: core.result.queryPlan?.intent }));
    }
    return {
      result: { ...core.result, items },
      suppressed: dropped.length > 0 ? [...core.suppressed, { reason: 'place_superseded', count: dropped.length, ids: dropped }] : core.suppressed,
    };
  }
  private itemEvidenceParts(item: AgentRecallItem): Array<{ eventId?: string; text: string; occurredAt?: number }> {
    return [
      { eventId: item.sourceAnchor?.eventId, text: item.text, occurredAt: item.sourceContext?.event?.occurredAt ?? item.sourceAnchor?.occurredAt },
      ...(item.pairedEvidence ?? []).map((entry) => ({ eventId: entry.eventId, text: entry.text, occurredAt: entry.occurredAt })),
    ];
  }
  private withoutPairedEvidence(item: AgentRecallItem, removedIds: ReadonlySet<string>): AgentRecallItem {
    if (!item.pairedEvidence?.length || removedIds.size === 0) return item;
    const pairedEvidence = item.pairedEvidence.filter((entry) => !removedIds.has(entry.eventId));
    const evidenceEventIds = item.evidenceEventIds?.filter((eventId) => !removedIds.has(eventId));
    const context = item.sourceContext;
    return {
      ...item,
      pairedEvidence,
      ...(evidenceEventIds ? { evidenceEventIds } : {}),
      ...(context ? {
        sourceContext: {
          ...context,
          ...(context.parent && removedIds.has(context.parent.eventId) ? { parent: undefined } : {}),
          children: context.children.filter((entry) => !removedIds.has(entry.eventId)),
          before: context.before.filter((entry) => !removedIds.has(entry.eventId)),
          after: context.after.filter((entry) => !removedIds.has(entry.eventId)),
        },
      } : {}),
    };
  }
  private pruneProfileStaleEvidence(item: AgentRecallItem, signals: readonly ProfileCorrectionSignal[]): { item: AgentRecallItem; keep: boolean; stripped: boolean } {
    const anchor = item.sourceAnchor?.eventId;
    const pairedIds = new Set((item.pairedEvidence ?? []).map((entry) => entry.eventId));
    const fixedEvidence = new Set((item.evidenceEventIds ?? []).filter((eventId) => !pairedIds.has(eventId)));
    if (anchor) fixedEvidence.add(anchor);
    const recordedAt = item.sourceContext?.event?.occurredAt ?? item.sourceAnchor?.occurredAt ?? (anchor ? this.kernel.eventStore.getEvent(anchor)?.occurredAt : undefined);
    const mainText = { text: item.text, recordedAt };
    const stalePairedIds = new Set<string>();
    for (const signal of signals) {
      for (const ref of signal.previousSourceRefs) {
        if (!ref.eventId) continue;
        if (fixedEvidence.has(ref.eventId)) return { item, keep: false, stripped: false };
        if (pairedIds.has(ref.eventId)) stalePairedIds.add(ref.eventId);
      }
      if (this.itemSharesSignalKey(item, signal) && correctionAffects(signal, mainText)) return { item, keep: false, stripped: false };
      for (const pair of item.pairedEvidence ?? []) {
        const pairRecordedAt = pair.occurredAt ?? this.kernel.eventStore.getEvent(pair.eventId)?.occurredAt;
        if (correctionAffects(signal, { text: pair.text, recordedAt: pairRecordedAt })) stalePairedIds.add(pair.eventId);
      }
    }
    if (stalePairedIds.size === 0) return { item, keep: true, stripped: false };
    return { item: this.withoutPairedEvidence(item, stalePairedIds), keep: true, stripped: true };
  }
  private itemSharesSignalKey(item: AgentRecallItem, signal: ProfileCorrectionSignal): boolean {
    const key = signal.key.toLowerCase();
    return [item.canonicalId, item.displayTitle, item.topicPath, ...item.tags].some((value) => {
      const text = String(value ?? '').toLowerCase();
      return text === key || text === `canonicalkey:${key}` || text === `topic:${key}`;
    });
  }
  private toAgentProfileItem(entry: ProfileRecallEntry, query: AgentRecallQuery): AgentRecallItem | null {
    const eventId = entry.sourceRefs.find((ref) => ref.eventId)?.eventId;
    if (!eventId) return null;
    const sourceContext = this.toAgentSourceContext(eventId, query);
    const anchorEvent = sourceContext?.event;
    const allowRaw = laneAllowed(query.retrievalPolicy, 'raw_source');
    return {
      id: `profile:${entry.entryId}`,
      text: `${entry.key}: ${entry.value}`,
      projectId: query.projectId,
      canonicalId: entry.entryId,
      displayTitle: entry.key,
      tags: ['profile', `profile_ledger:${entry.ledger}`, `profile_version:${entry.version}`],
      source: eventId,
      sourceType: 'compiled_memory',
      sourceAnchor: anchorEvent ? this.toAgentSourceAnchorFromContextEvent(anchorEvent) : { eventId },
      sourceContext: allowRaw ? sourceContext : undefined,
      confidence: 0.9,
      whyMatched: `profile_${entry.ledger}`,
      canAnswerExactQuote: false,
    };
  }
  private recordRecallTrace(
    query: AgentRecallQuery,
    result: AgentRecallResult,
    suppressedIds: RecallTraceSuppression[],
    rewrite?: BackReferenceRewrite,
  ): void {
    if (query.readOnly) return;
    try {
      const trace = this.recallTrace(query);
      if (!trace) return;
      const decision = result.decisionTrace;
      trace.record({
        projectId: query.projectId,
        agentId: query.agentId,
        query: String(query.query ?? ''),
        lane: decision?.selectedLane ?? 'none',
        reason: decision?.reason ?? 'unknown',
        selectedIds: result.items.map((item) => item.id),
        suppressed: suppressionsForTrace(decision?.suppressed, suppressedIds),
        ...(rewrite ? { rewrite: { source: rewrite.source, termCount: rewrite.terms.length } } : {}),
      });
    } catch (error) {
      this.recordTraceFailure(query, error);
    }
  }
  private recallTraceWriter: RecallDecisionTrace | null | undefined;
  private recallTrace(query: AgentRecallQuery): RecallDecisionTrace | null {
    if (this.recallTraceWriter !== undefined) return this.recallTraceWriter;
    try {
      const store = new TraceStore(this.kernel.factStore.getDatabase());
      store.initSchema();
      this.recallTraceWriter = new RecallDecisionTrace(store);
    } catch (error) {
      this.recallTraceWriter = null;
      this.recordTraceFailure(query, error);
    }
    return this.recallTraceWriter;
  }
  private recordTraceFailure(query: AgentRecallQuery, error: unknown): void {
    try {
      this.kernel.pipelineMetrics.recordNonFatal('recall_trace_failed', {
        projectId: query.projectId,
        message: error instanceof Error ? error.message : String(error),
      });
    } catch {
    }
  }
  private withSharedLane(query: AgentRecallQuery, result: AgentRecallResult): AgentRecallResult {
    if (!this.kernel.sharedEnabled) return result;
    const agentId = query.agentId;
    if (!agentId) return result;
    const readable = this.kernel.listSharedCollectionsSync().map((collection) => collection.collection);
    if (readable.length === 0) return result;
    const injectionLimit = query.limit ?? 5;
    const budget = this.kernel.sharedRecallLimit ?? Math.max(1, Math.ceil(injectionLimit / 3));
    const available = this.kernel.subscribeSharedSync(readable, agentId, { limit: budget + 1 });
    const chosen = available.slice(0, budget);
    const shared: AgentRecallItem[] = chosen.map((item) => {
      const payload = item.payload as { text?: unknown; summary?: unknown };
      const text = typeof payload.text === 'string' ? payload.text
        : typeof payload.summary === 'string' ? payload.summary
        : JSON.stringify(item.payload);
      return {
        id: `shared:${item.itemHash}`,
        text,
        tags: ['shared_memory', `shared_host:${item.sourceHost}`, `shared_collection:${item.collection}`],
        source: 'shared_memory',
        shared: { sourceHost: item.sourceHost, collection: item.collection },
        whyMatched: `shared by ${item.sourceHost} in ${item.collection}`,
      };
    });
    return {
      ...result,
      items: [...result.items, ...shared],
      decisionTrace: result.decisionTrace
        ? { ...result.decisionTrace, sharedCount: shared.length, sharedDropped: Math.max(0, available.length - chosen.length) }
        : result.decisionTrace,
    };
  }
  private itemHoldsSecretMark(item: AgentRecallItem): boolean {
    const meta = item as { secretFindings?: { total?: number } };
    if (Number(meta.secretFindings?.total ?? 0) > 0) return true;
    return this.itemChainEvents(item).some((event) => eventHoldsSecretMark(event));
  }
  private itemHoldsLifeSensitivityMark(item: AgentRecallItem): boolean {
    return this.itemChainEvents(item).some((event) => eventHoldsLifeSensitivityMark(event));
  }
  private withholdPrivateItem(item: AgentRecallItem): boolean {
    if (this.itemHoldsSecretMark(item)) {
      const ids = SECRET_WITHHELD_EVENT_IDS.get(this) ?? new Set<string>();
      ids.add(item.id);
      SECRET_WITHHELD_EVENT_IDS.set(this, ids);
      return true;
    }
    if (this.itemHoldsLifeSensitivityMark(item)) {
      const ids = LIFE_SENSITIVITY_WITHHELD_EVENT_IDS.get(this) ?? new Set<string>();
      ids.add(item.id);
      LIFE_SENSITIVITY_WITHHELD_EVENT_IDS.set(this, ids);
      return true;
    }
    return false;
  }
  private itemChainEvents(item: AgentRecallItem): MemoryEvent[] {
    const chain = new Map<string, MemoryEvent>();
    const anchor = (item.sourceAnchor as { eventId?: string } | undefined)?.eventId;
    for (const id of [anchor, ...(item.evidenceEventIds ?? []), ...(this.privateAtlasEvidence.get(item) ?? []), ...(item.pairedEvidence ?? []).map((entry) => entry.eventId)]) {
      if (!id) continue;
      for (const event of occasionChainEvents(this.kernel, id)) chain.set(event.eventId, event);
    }
    return [...chain.values()];
  }
  private itemVisibleToAgent(item: AgentRecallItem, agentId: string): boolean {
    return eventsVisibleToAgent(this.itemChainEvents(item), agentId);
  }
  private projectPhases(items: AgentRecallItem[], query: AgentRecallQuery): { items: AgentRecallItem[]; suppressed: Array<{ reason: RecallSuppressionReason; count: number }> } {
    if (!this.kernel.phaseProjectionEnabled) return { items, suppressed: [] };
    const now = Number(query.now ?? Date.now());
    const projected = projectPhaseItems(items, this.effectiveQueryText(query), now);
    const suppressed: Array<{ reason: RecallSuppressionReason; count: number }> = [];
    if (projected.dormant > 0) suppressed.push({ reason: 'phase_dormant', count: projected.dormant });
    if (projected.gist > 0) suppressed.push({ reason: 'phase_gist', count: projected.gist });
    return { items: projected.items, suppressed };
  }
  private pulse2EdgeInfo(relation: string, facetId: string, projectId: string, seedAt?: number, neighborAt?: number): Pulse2EdgeInfo | undefined {
    const timePrefix = `time:${projectId}:`;
    if (facetId.startsWith(timePrefix)) {
      const value = facetId.slice(timePrefix.length);
      if (relation === 'OCCURRED_ON') return { relation, facetId, facetKind: 'time', weight: PULSE2_EDGE_WEIGHTS.sameDay };
      if (relation === 'OCCURRED_IN' && /^\d{4}-\d{2}$/u.test(value)) {
        if (seedAt !== undefined && neighborAt !== undefined && seedAt > 0 && neighborAt > 0) {
          const dayDiff = Math.floor(Math.abs(neighborAt - seedAt) / 86_400_000);
          if (dayDiff > PULSE2_TIME_NEAR_DAYS) return undefined;
          return { relation, facetId, facetKind: 'time', weight: PULSE2_EDGE_WEIGHTS.nearbyDay * (1 - PULSE2_EDGE_WEIGHTS.nearbyDayStepDecay * dayDiff) };
        }
        return { relation, facetId, facetKind: 'time', weight: PULSE2_EDGE_WEIGHTS.nearbyDay };
      }
      return undefined;
    }
    if (relation === 'INVOLVES_ENTITY' && facetId.startsWith('entity:')) return { relation, facetId, facetKind: 'entity', weight: PULSE2_EDGE_WEIGHTS.entity };
    if (relation === 'ABOUT_TOPIC' && facetId.startsWith('topic:')) return { relation, facetId, facetKind: 'topic', weight: PULSE2_EDGE_WEIGHTS.topic };
    if (facetId.startsWith('location:') || facetId.startsWith('place:') || ['LOCATED_AT', 'AT_LOCATION', 'HAS_LOCATION'].includes(relation)) return { relation, facetId, facetKind: 'place', weight: PULSE2_EDGE_WEIGHTS.place };
    return undefined;
  }
  private pulse2ExpiredOrSuperseded(event: MemoryEvent): boolean {
    const metadata = (event.payload as { metadata?: Record<string, unknown> }).metadata;
    if (!metadata) return false;
    const status = typeof metadata.status === 'string' ? metadata.status.toLowerCase() : '';
    return metadata.superseded === true || metadata.expired === true || ['superseded', 'expired', 'archived', 'cancelled', 'revoked'].includes(status);
  }
  private pulse2EventTags(event: MemoryEvent): string[] {
    const metadata = (event.payload as { metadata?: Record<string, unknown> }).metadata;
    const tags = Array.isArray(metadata?.tags) ? metadata.tags.filter((tag): tag is string => typeof tag === 'string') : [];
    const sourceAgent = typeof metadata?.sourceAgent === 'string' ? metadata.sourceAgent : '';
    return sourceAgent ? [...tags, `agent:${sourceAgent}`] : tags;
  }
  private pulse2Seeds(items: readonly AgentRecallItem[], projectId: string): Pulse2Seed[] {
    const store = this.kernel.memoryAtlasStore;
    const seeds: Pulse2Seed[] = [];
    const seen = new Set<string>();
    const addSeed = (item: AgentRecallItem, episodeId: string): void => {
      const key = `${item.id}\u0000${episodeId}`;
      if (seen.has(key)) return;
      seen.add(key);
      const episode = store.getNode(episodeId, projectId);
      seeds.push({
        item,
        episodeId,
        seedEventId: item.sourceAnchor?.eventId ?? item.id,
        occurredAt: episode?.occurredAt ?? item.sourceAnchor?.occurredAt ?? 0,
      });
    };
    for (const item of items) {
      if (item.pulseTrace?.some((entry) => entry.pulse === 2)) continue;
      const canonical = item.canonicalId ? store.getNode(item.canonicalId, projectId) : null;
      if (canonical?.nodeType === 'episode') addSeed(item, canonical.id);
      const eventIds = new Set<string>();
      if (item.sourceAnchor?.eventId) eventIds.add(item.sourceAnchor.eventId);
      for (const id of item.evidenceEventIds ?? []) eventIds.add(id);
      if (item.sourceType === 'raw_ledger') eventIds.add(item.id);
      for (const eventId of eventIds) {
        const rawNodeId = `raw_event:${eventId}`;
        for (const edge of store.listEdgesForNodes(projectId, [rawNodeId], 80)) {
          if (edge.relation !== 'HAS_EVIDENCE') continue;
          const other = edge.source === rawNodeId ? edge.target : edge.target === rawNodeId ? edge.source : '';
          if (other.startsWith('episode:')) addSeed(item, other);
        }
      }
    }
    return seeds;
  }
  private expandSecondPulse(query: AgentRecallQuery, pulse1: readonly AgentRecallItem[], slots: number, intent: AgentRecallIntent | undefined = query.intent): { items: AgentRecallItem[]; supersededPulse1Ids: Set<string>; candidateCount: number; edgeTruncated: boolean; scanCapped: boolean } {
    const empty = { items: [] as AgentRecallItem[], supersededPulse1Ids: new Set<string>(), candidateCount: 0, edgeTruncated: false, scanCapped: false };
    if (query.pulse2 === false || process.env.COG_PULSE2 === 'off') return empty;
    if (intent && intent !== 'memory_recall') return empty;
    if (!laneAllowed(query.retrievalPolicy, 'graph') || !laneAllowed(query.retrievalPolicy, 'raw_source')) return empty;
    const projectId = query.projectId;
    if (!projectId || pulse1.length === 0) return empty;
    const store = this.kernel.memoryAtlasStore;
    if (!store || typeof store.listEdgesForNodes !== 'function') return empty;
    const seeds = this.pulse2Seeds(pulse1, projectId);
    if (seeds.length === 0) return empty;
    const seedEpisodes = new Set(seeds.map((seed) => seed.episodeId));
    const pulse1EventIds = new Set<string>();
    for (const item of pulse1) {
      if (item.sourceAnchor?.eventId) pulse1EventIds.add(item.sourceAnchor.eventId);
      for (const id of item.evidenceEventIds ?? []) pulse1EventIds.add(id);
      if (item.sourceType === 'raw_ledger') pulse1EventIds.add(item.id);
    }
    const seedFacets = new Map<string, Pulse2SeedFacet>();
    const linkedEventSeeds = new Map<string, Pulse2Seed>();
    for (const edge of store.listEdgesForNodes(projectId, [...seedEpisodes], 600)) {
      const seed = seeds.find((candidate) => candidate.episodeId === edge.source) ?? seeds.find((candidate) => candidate.episodeId === edge.target);
      if (!seed) continue;
      const facetId = edge.source === seed.episodeId ? edge.target : edge.source;
      if (edge.relation === 'PART_OF_EVENT' && facetId.startsWith('event:')) { linkedEventSeeds.set(facetId, seed); continue; }
      if (facetId.startsWith('episode:') || facetId.startsWith('raw_event:') || facetId === seed.episodeId) continue;
      const edgeInfo = this.pulse2EdgeInfo(edge.relation, facetId, projectId, seed.occurredAt);
      if (!edgeInfo) continue;
      const confidence = Number(edge.confidence ?? 0);
      const weight = (seed.item.confidence ?? 1) * edgeInfo.weight * confidence;
      const previous = seedFacets.get(facetId);
      if (!previous || weight > previous.weight) {
        seedFacets.set(facetId, { facetId, edgeInfo, seed, confidence, weight, edgeFrom: seed.episodeId });
      }
    }
    for (const [eventNodeId, seed] of linkedEventSeeds) {
      for (const edge of store.listEdgesForNodes(projectId, [eventNodeId], 200)) {
        const facetId = edge.source === eventNodeId ? edge.target : edge.source;
        if (edge.relation === 'HAS_EVIDENCE' || edge.relation === 'PART_OF_EVENT' || edge.relation === 'SUPPORTED_BY') continue;
        const edgeInfo = this.pulse2EdgeInfo(edge.relation, facetId, projectId, seed.occurredAt);
        if (!edgeInfo) continue;
        const confidence = Number(edge.confidence ?? 0);
        const weight = (seed.item.confidence ?? 1) * edgeInfo.weight * confidence;
        const previous = seedFacets.get(facetId);
        if (!previous || weight > previous.weight) {
          seedFacets.set(facetId, { facetId, edgeInfo, seed, confidence, weight, edgeFrom: eventNodeId });
        }
      }
    }
    if (seedFacets.size === 0) return empty;
    const candidates = new Map<string, Pulse2Candidate>();
    const neighborEvents = new Map<string, MemoryEvent>();
    const facetEdges: Array<{ edge: MemoryAtlasEdge; facet: Pulse2SeedFacet }> = [];
    let edgeTruncated = false;
    let scanCapped = false;
    const facetEdgeBuckets: Array<{ facet: Pulse2SeedFacet; edges: MemoryAtlasEdge[] }> = [];
    for (const facet of seedFacets.values()) {
      const edges = store.listEdgesForNodes(projectId, [facet.facetId], PULSE2_FACET_EDGE_LIMIT + 1);
      if (edges.length > PULSE2_FACET_EDGE_LIMIT) edgeTruncated = true;
      facetEdgeBuckets.push({ facet, edges: edges.slice(0, PULSE2_FACET_EDGE_LIMIT) });
    }
    for (let index = 0; facetEdgeBuckets.some((bucket) => index < bucket.edges.length); index += 1) {
      for (const bucket of facetEdgeBuckets) {
        const edge = bucket.edges[index];
        if (edge) facetEdges.push({ edge, facet: bucket.facet });
      }
    }
    let scannedNeighbors = 0;
    for (const { edge, facet } of facetEdges) {
      const neighborEpisodeId = edge.source === facet.facetId ? edge.target : edge.source;
      if ((!neighborEpisodeId.startsWith('episode:') && !neighborEpisodeId.startsWith('event:')) || seedEpisodes.has(neighborEpisodeId) || linkedEventSeeds.has(neighborEpisodeId)) continue;
      if (scannedNeighbors >= PULSE2_NEIGHBOR_SCAN_LIMIT) { scanCapped = true; continue; }
      scannedNeighbors += 1;
      const neighborNode = store.getNode(neighborEpisodeId, projectId);
      if (!neighborNode || ['archived', 'rejected', 'needs_confirmation', 'superseded', 'expired'].includes(neighborNode.status)) continue;
      const edgeInfo = this.pulse2EdgeInfo(edge.relation, facet.facetId, projectId, facet.seed.occurredAt, neighborNode.occurredAt ?? 0);
      if (!edgeInfo) continue;
      let picked: MemoryEvent | undefined;
      for (const eventId of store.evidenceIds(neighborEpisodeId, projectId, 10)) {
        const event = this.kernel.eventStore.getEvent(eventId);
        if (!event || !this.hasReadableEventText(event)) continue;
        if (event.projectId !== projectId || pulse1EventIds.has(event.eventId)) continue;
        if (eventMemoryExcluded(event) || this.pulse2ExpiredOrSuperseded(event)) continue;
        const text = this.rawEventText(event);
        if (eventHoldsSecretMark(event) || text.includes('«credential:')) {
          SECRET_WITHHELD_EVENT_IDS.set(this, (SECRET_WITHHELD_EVENT_IDS.get(this) ?? new Set()).add(event.eventId));
          continue;
        }
        if (eventHoldsLifeSensitivityMark(event)) {
          LIFE_SENSITIVITY_WITHHELD_EVENT_IDS.set(this, (LIFE_SENSITIVITY_WITHHELD_EVENT_IDS.get(this) ?? new Set()).add(event.eventId));
          continue;
        }
        if (!isAgentRawEvent(event, query.agentId) || !this.isRawEventInRecallScope(event, query, query.intent)) continue;
        if (this.isOperationalNoiseRawEvent(event)) continue;
        neighborEvents.set(event.eventId, event);
        if (!picked || (event.role === 'user' && picked.role !== 'user') || (event.role === picked.role && event.occurredAt > picked.occurredAt)) picked = event;
      }
      if (!picked) continue;
      const edgeConfidence = Number(edge.confidence ?? 0);
      const score = Math.max(0, Math.min(1, (facet.seed.item.confidence ?? 1) * edgeInfo.weight * edgeConfidence));
      const previous = candidates.get(picked.eventId);
      if (!previous || score > previous.score) {
        candidates.set(picked.eventId, { event: picked, score, facet, edgeRelation: edge.relation, edgeConfidence, neighborEpisodeId });
      }
    }
    if (candidates.size === 0) return empty;
    const views = new Map<string, SupersessionView & { key: string }>();
    for (const item of pulse1) {
      const agentTag = item.tags.find((tag) => tag.startsWith('agent:'));
      views.set(`item:${item.id}`, {
        key: `item:${item.id}`,
        id: item.id,
        content: item.text,
        createdAt: item.sourceContext?.event?.occurredAt ?? item.sourceAnchor?.occurredAt,
        orderSeq: item.sourceContext?.event?.globalSeq,
        tags: item.tags,
        projectId: item.projectId,
        hostId: agentTag ? agentTag.slice('agent:'.length) : undefined,
      });
    }
    for (const event of neighborEvents.values()) {
      const tags = this.pulse2EventTags(event);
      const agentTag = tags.find((tag) => tag.startsWith('agent:'));
      views.set(`evt:${event.eventId}`, {
        key: `evt:${event.eventId}`,
        id: event.eventId,
        content: this.rawEventText(event),
        createdAt: event.occurredAt,
        orderSeq: event.globalSeq,
        tags,
        projectId: event.projectId,
        hostId: agentTag ? agentTag.slice('agent:'.length) : undefined,
      });
    }
    const supersededKept = new Set(filterSuperseded([...views.values()], (entry) => entry).map((entry) => entry.key));
    const supersededPulse1Ids = new Set<string>();
    for (const item of pulse1) if (!supersededKept.has(`item:${item.id}`)) supersededPulse1Ids.add(item.id);
    const filtered = [...candidates.values()].filter((candidate) => supersededKept.has(`evt:${candidate.event.eventId}`));
    if (filtered.length === 0) return { items: [], supersededPulse1Ids, candidateCount: 0, edgeTruncated, scanCapped };
    filtered.sort((left, right) => (right.score - left.score)
      || (right.event.occurredAt - left.event.occurredAt)
      || left.event.eventId.localeCompare(right.event.eventId));
    const result: AgentRecallItem[] = [];
    let usedTokens = 0;
    const candidateCount = filtered.length;
    const maxItems = Math.min(PULSE2_MAX_ITEMS, Math.max(0, slots));
    for (const candidate of filtered) {
      if (result.length >= maxItems) break;
      const base = this.toAgentRawRecallItem(candidate.event, {
        sourceType: 'raw_ledger',
        whyMatched: `pulse2_atlas:${candidate.edgeRelation} from ${candidate.facet.seed.seedEventId}`,
        canAnswerExactQuote: true,
        query,
        intent,
      });
      const chainEvents = this.itemChainEvents(base);
      if (chainEvents.some((event) => eventHoldsSecretMark(event) || eventHoldsLifeSensitivityMark(event))) continue;
      const edge = {
        from: candidate.facet.edgeFrom,
        relation: candidate.edgeRelation,
        to: candidate.facet.facetId,
        confidence: Number(candidate.edgeConfidence.toFixed(3)),
      };
      const association = candidate.facet.edgeInfo.facetKind === 'time'
        ? candidate.edgeRelation === 'OCCURRED_ON' ? 'same_day' : 'nearby_day'
        : candidate.facet.edgeInfo.facetKind === 'entity' ? 'same_person_or_entity'
          : candidate.facet.edgeInfo.facetKind === 'place' ? 'same_place' : 'same_topic';
      const pulseTrace = [{
        pulse: 2 as const,
        stage: 'atlas_one_hop',
        candidateCount,
        reason: `atlas_edge:${candidate.edgeRelation}:${candidate.facet.edgeInfo.facetKind}:${association}`,
        edge,
        seedEventId: candidate.facet.seed.seedEventId,
        neighborEpisodeId: candidate.neighborEpisodeId,
        ...(edgeTruncated ? { truncated: true } : {}),
        ...(scanCapped ? { scanCapped: true } : {}),
      }];
      const whyMatched = `pulse2_atlas:${candidate.edgeRelation} from ${candidate.facet.seed.seedEventId}; association=${association}; decay=${Number(candidate.score.toFixed(3))}`;
      const cost = sessionTokens(base.text) + sessionTokens(whyMatched) + sessionTokens(JSON.stringify(pulseTrace)) + PULSE2_OVERHEAD_TOKENS;
      if (usedTokens + cost > PULSE2_TOKEN_BUDGET) continue;
      usedTokens += cost;
      result.push({
        ...base,
        tags: [...base.tags, 'pulse:2', `pulse_edge:${candidate.edgeRelation}`, `pulse_kind:${candidate.facet.edgeInfo.facetKind}`],
        confidence: Number(candidate.score.toFixed(3)),
        whyMatched,
        pulseTrace,
      });
    }
    return { items: result, supersededPulse1Ids, candidateCount, edgeTruncated, scanCapped };
  }
  private recallPrivate(query: AgentRecallQuery): { result: AgentRecallResult; suppressedIds: RecallTraceSuppression[] } {
    SECRET_WITHHELD_EVENT_IDS.set(this, new Set());
    LIFE_SENSITIVITY_WITHHELD_EVENT_IDS.set(this, new Set());
    PRIVATE_CHECKED_ITEMS.set(this, new WeakSet());
    const queryText = this.effectiveQueryText(query);
    const forensic = FORENSIC_SOCIAL_EXEMPT_INTENTS.has(String(query.intent ?? ''));
    if (!forensic && classifySocialTurn(queryText) === 'social') {
      const empty = this.emptyRecallResult(query, 'social_query_residue_empty');
      const trace: AgentRecallDecisionTrace = {
        ...empty.decisionTrace!,
        suppressed: [{ reason: 'residue_empty', count: 0 }],
      };
      return { result: { ...empty, decisionTrace: trace, semanticIndex: this.kernel.semanticIndexEnabled() }, suppressedIds: [] };
    }
    const limit = query.limit ?? 5;
    const correctionSignals = query.projectId ? profileCorrectionSignals(this.kernel.eventStore, query.projectId) : [];
    const core = this.withoutSameNameCompetitors(
      query,
      this.withoutStructuredCorrections(
        query,
        this.withoutStaleValueCorrections(
          query,
          this.withoutStalePlaces(
            query,
            this.withoutSupersededByProfile(
              query,
              this.withCommitmentItems(query, this.recallCore(query, correctionSignals.length > 0 ? limit * 2 : limit), limit),
              correctionSignals,
            ),
          ),
        ),
      ),
    );
    const capped = core.result.items.length > limit ? { ...core.result, items: core.result.items.slice(0, limit) } : core.result;
    const result = this.withProfileItems(query, capped);
    const pulseExpansion = this.expandSecondPulse(query, result.items ?? [], limit, result.queryPlan?.intent);
    const baseItems = pulseExpansion.supersededPulse1Ids.size > 0
      ? (result.items ?? []).filter((item) => !pulseExpansion.supersededPulse1Ids.has(item.id))
      : result.items ?? [];
    const pulseItems = pulseExpansion.items.slice(0, Math.max(0, limit - baseItems.length));
    const pulseResult = pulseItems.length > 0 || pulseExpansion.supersededPulse1Ids.size > 0
      ? { ...result, items: [...baseItems, ...pulseItems] }
      : result;
    const filteredPulse = this.withoutSameNameCompetitors(
      query,
      this.withoutStructuredCorrections(query, this.withoutStaleValueCorrections(query, this.withoutStalePlaces(query, { result: pulseResult, suppressed: [] }))),
    );
    const quoteIntent = forensic || FORENSIC_SOCIAL_EXEMPT_INTENTS.has(String(result.queryPlan?.intent ?? ''));
    const gated = this.gateSocialEntries(filteredPulse.result.items ?? [], query, quoteIntent);
    const checked = PRIVATE_CHECKED_ITEMS.get(this);
    const secretWithheldItems = forensic ? [] : gated.items.filter((item) => !checked?.has(item) && this.itemHoldsSecretMark(item));
    const withheld = new Set(secretWithheldItems);
    const secretKept = forensic ? gated.items : gated.items.filter((item) => !withheld.has(item));
    const lifeWithheldItems = forensic ? [] : secretKept.filter((item) => !checked?.has(item) && this.itemHoldsLifeSensitivityMark(item));
    const lifeWithheld = new Set(lifeWithheldItems);
    const lifeKept = forensic ? secretKept : secretKept.filter((item) => !lifeWithheld.has(item));
    const rawWithheldIds = [...(SECRET_WITHHELD_EVENT_IDS.get(this) ?? [])];
    const secretWithheld = rawWithheldIds.length + secretWithheldItems.length;
    const secretIds = [...rawWithheldIds, ...secretWithheldItems.map((item) => item.id)];
    const suppressedIds: RecallTraceSuppression[] = [
      ...core.suppressed,
      ...gated.suppressedIds,
      ...(secretIds.length ? [{ reason: 'secret_bearing_withheld' as const, count: secretIds.length, ids: secretIds }] : []),
    ];
    if (secretWithheld > 0 && result.decisionTrace) {
      result.decisionTrace.suppressed = mergeSuppressions(result.decisionTrace.suppressed, [
        { reason: 'secret_bearing_withheld', count: secretWithheld },
      ]);
    }
    const rawLifeIds = [...(LIFE_SENSITIVITY_WITHHELD_EVENT_IDS.get(this) ?? [])];
    const lifeWithheldCount = rawLifeIds.length + lifeWithheldItems.length;
    const lifeIds = [...rawLifeIds, ...lifeWithheldItems.map((item) => item.id)];
    if (lifeIds.length) {
      suppressedIds.push({ reason: 'life_sensitivity_withheld', count: lifeIds.length, ids: lifeIds });
    }
    if (lifeWithheldCount > 0 && result.decisionTrace) {
      result.decisionTrace.suppressed = mergeSuppressions(result.decisionTrace.suppressed, [
        { reason: 'life_sensitivity_withheld', count: lifeWithheldCount },
      ]);
    }
    const agentKept = query.agentId
      ? lifeKept.filter((item) => Boolean((item as { shared?: unknown }).shared)
        || this.itemVisibleToAgent(item, String(query.agentId)))
      : lifeKept;
    const phased = this.projectPhases(agentKept, query);
    const scopedItems = this.withoutUnrelatedCommitmentSources(query, phased.items);
    const mainById = new Map<string, AgentRecallItem>();
    for (const item of scopedItems) {
      const eventId = item.sourceAnchor?.eventId ?? item.id;
      if (eventId && !mainById.has(eventId)) mainById.set(eventId, item);
    }
    const seenPairedIds = new Set<string>();
    const dedupedItems = scopedItems.map((item) => {
      if (!item.pairedEvidence?.length) return item;
      const pairedEvidence = item.pairedEvidence.filter((entry) => {
        const main = mainById.get(entry.eventId);
        if (main && main !== item && (main.text === entry.text || (main.sourceType === 'raw_ledger' && main.text.includes(entry.text)))) return false;
        if (seenPairedIds.has(entry.eventId)) return false;
        seenPairedIds.add(entry.eventId);
        return true;
      });
      if (pairedEvidence.length === item.pairedEvidence.length) return item;
      if (pairedEvidence.length === 0) {
        const { pairedEvidence: _paired, evidenceEventIds: _evidence, ...rest } = item;
        return rest;
      }
      return { ...item, pairedEvidence, evidenceEventIds: pairedEvidence.map((entry) => entry.eventId) };
    });
    const zeroExplanation = dedupedItems.length === 0 ? this.explainZeroResult(query) : undefined;
    const ordered = [...dedupedItems].sort((left, right) => (
      Number(left.trust === TOOL_OBSERVATION_TRUST) - Number(right.trust === TOOL_OBSERVATION_TRUST)
    ));
    const suppressions = mergeSuppressions(
      mergeSuppressions(
        mergeSuppressions(result.decisionTrace?.suppressed, core.suppressed.map(({ reason, count }) => ({ reason: reason as RecallSuppressionReason, count }))),
        gated.suppressed,
      ),
      phased.suppressed,
    );
    return {
      result: {
        ...result,
        items: ordered.map(withRedactionMarks),
        decisionTrace: result.decisionTrace
          ? {
            ...result.decisionTrace,
            selectedCount: ordered.length,
            ...(suppressions ? { suppressed: suppressions } : {}),
            ...(zeroExplanation ? { zeroExplanation } : {}),
            ...(pulseExpansion.items.length > 0 || pulseExpansion.edgeTruncated || pulseExpansion.scanCapped ? {
              pulseTrace: [{
                pulse: 2 as const,
                stage: 'atlas_one_hop',
                candidateCount: pulseExpansion.candidateCount,
                reason: pulseExpansion.edgeTruncated ? 'facet_edge_cap_truncated' : pulseExpansion.scanCapped ? 'neighbor_scan_cap' : 'atlas_one_hop',
                ...(pulseExpansion.edgeTruncated ? { truncated: true } : {}),
                ...(pulseExpansion.scanCapped ? { scanCapped: true } : {}),
              }],
            } : {}),
          }
          : result.decisionTrace,
        semanticIndex: this.kernel.semanticIndexEnabled(),
      },
      suppressedIds,
    };
  }
  private applyOccasionGate(
    query: AgentRecallQuery,
    result: AgentRecallResult,
    suppressedIds: RecallTraceSuppression[],
  ): { result: AgentRecallResult; suppressedIds: RecallTraceSuppression[] } {
    const gate = this.gateOccasionEntries(result.items, query);
    const occasionWithheld = gate.suppressed.reduce((sum, entry) => sum + entry.count, 0);
    const zeroExplanation = gate.items.length === 0
      ? occasionWithheld > 0
        ? { kind: 'occasion_filtered' as const, count: occasionWithheld }
        : result.decisionTrace?.zeroExplanation
      : undefined;
    const suppressions = mergeSuppressions(result.decisionTrace?.suppressed, gate.suppressed);
    const decisionTrace = result.decisionTrace
      ? {
        ...result.decisionTrace,
        occasion: gate.resolved.occasion,
        occasionBinding: gate.resolved.bound ? 'bound' as const : 'unbound' as const,
        ...(suppressions ? { suppressed: suppressions } : {}),
      }
      : undefined;
    if (decisionTrace) {
      if (zeroExplanation) decisionTrace.zeroExplanation = zeroExplanation;
      else delete decisionTrace.zeroExplanation;
    }
    return {
      result: {
        ...result,
        items: gate.items.map(withRedactionMarks),
        ...(decisionTrace ? { decisionTrace } : {}),
      },
      suppressedIds: [...suppressedIds, ...gate.suppressedIds],
    };
  }
  private explainZeroResult(query: AgentRecallQuery): ZeroExplanation {
    const text = this.effectiveQueryText(query).trim();
    if (!text) return { kind: 'no_match', thisScope: 0, otherScopes: 0 };
    const queryPlan = compileAgentRecallQuery({ query: query.query, intent: query.intent, anchorText: query.anchorText, taxonomy: this.kernel.taxonomy });
    let events: MemoryEvent[] = [];
    try {
      events = this.kernel.searchRawEvents(text, {
        projectId: query.projectId,
        workspaceId: query.workspaceId, includeLegacyUnlabelledWorkspace: query.includeLegacyUnlabelledWorkspace,
        startTime: query.startTime,
        endTime: query.endTime,
        limit: ZERO_EXPLANATION_SAMPLE,
      });
    } catch {
      return { kind: 'no_match', thisScope: 0, otherScopes: 0 };
    }
    const outOfScope = events.filter((event) => !this.isRawEventInRecallScope(event, query, queryPlan.intent)).length;
    if (outOfScope === 0) return { kind: 'no_match', thisScope: 0, otherScopes: 0 };
    return {
      kind: 'scope_filtered',
      thisScope: 0,
      otherScopes: outOfScope,
      ...(query.agentId ? { agentId: query.agentId } : {}),
    };
  }
  private emptyRecallResult(query: AgentRecallQuery, reason: AgentRecallDecisionTrace['reason']): RecallCoreResult {
    const queryPlan = compileAgentRecallQuery({ query: query.query, intent: query.intent, anchorText: query.anchorText, taxonomy: this.kernel.taxonomy });
    return {
      recallMode: 'social_turn_suppressed',
      items: [],
      fallbackUsed: false,
      queryPlan,
      decisionTrace: recallDecisionTrace('none', reason, {
        graph: 0, navigation: 0, scopedNavigation: 0, brainFallback: 0, rawLedger: 0,
      }, 0),
    };
  }
  private gateOccasionEntries(
    items: AgentRecallItem[],
    query: AgentRecallQuery,
  ): {
    items: AgentRecallItem[];
    resolved: { occasion: Occasion; bound: boolean };
    suppressed: Array<{ reason: RecallSuppressionReason; count: number }>;
    suppressedIds: RecallTraceSuppression[];
  } {
    const resolved = this.kernel.occasionScope.resolve(this.binding);
    if (resolved.occasion === 'private') return { items, resolved, suppressed: [], suppressedIds: [] };
    const kept: AgentRecallItem[] = [];
    const removed = new Map<OccasionWithholdReason, string[]>();
    for (const item of items) {
      const events = this.itemChainEvents(item);
      const decision = occasionDecisionFor(this.kernel, resolved.occasion, {
        projectId: query.projectId,
        text: String(item.text ?? ''),
        sourceType: events.find((event) => event.rawEventType)?.rawEventType,
        events,
      });
      if (decision.allowed) {
        kept.push(item);
        continue;
      }
      const reason = decision.reason ?? 'occasion_private_tier';
      removed.set(reason, [...(removed.get(reason) ?? []), item.id]);
    }
    const dropped = [...removed.entries()];
    return {
      items: kept,
      resolved,
      suppressed: dropped.map(([reason, ids]) => ({ reason, count: ids.length })),
      suppressedIds: dropped.map(([reason, ids]) => ({ reason, count: ids.length, ids })),
    };
  }
  private gateSocialEntries(
    items: AgentRecallItem[],
    query: AgentRecallQuery,
    forensic: boolean,
  ): {
    items: AgentRecallItem[];
    suppressed: Array<{ reason: RecallSuppressionReason; count: number }>;
    suppressedIds: RecallTraceSuppression[];
  } {
    if (forensic) return { items, suppressed: [], suppressedIds: [] };
    const { frequent, rare } = this.queryTermFrequencies(query);
    const measurable = frequent.size > 0 && rare.size > 0;
    const queryText = this.effectiveQueryText(query);
    const grey = classifySocialTurn(queryText) === 'grey';
    const hasContentCue = contentCues(queryText).length > 0;
    const kept: AgentRecallItem[] = [];
    const entrySocialIds: string[] = [], belowFloorIds: string[] = [];
    const belowRelevanceFloorIds: string[] = [];
    for (const item of items) {
      const text = String(item.text ?? '');
      if (isSocialTurn(text)) { entrySocialIds.push(item.id); continue; }
      if (item.pulseTrace?.some((entry) => entry.pulse === 2)) { kept.push(item); continue; }
      if (measurable) {
        const overlap = [...frequent, ...rare].filter((term) => text.includes(term));
        const onlyCommonWords = overlapIsOnlySmallTalk(overlap, frequent);
        if (onlyCommonWords) {
          if (grey) { belowFloorIds.push(item.id); continue; }
          belowRelevanceFloorIds.push(item.id);
          continue;
        }
      }
      if (hasContentCue && contentCueOverlap(queryText, text).length === 0) {
        belowRelevanceFloorIds.push(item.id);
        continue;
      }
      kept.push(item);
    }
    const removals: Array<{ reason: RecallSuppressionReason; ids: string[] }> = [
      { reason: 'entry_social', ids: entrySocialIds },
      { reason: 'grey_below_floor', ids: belowFloorIds },
      { reason: 'below_relevance_floor', ids: belowRelevanceFloorIds },
    ];
    const dropped = removals.filter((removal) => removal.ids.length > 0);
    return {
      items: kept,
      suppressed: dropped.map((removal) => ({ reason: removal.reason, count: removal.ids.length })),
      suppressedIds: dropped.map((removal) => ({ reason: removal.reason, count: removal.ids.length, ids: removal.ids })),
    };
  }
  private queryTermFrequencies(query: AgentRecallQuery): { frequent: Set<string>; rare: Set<string> } {
    const text = this.effectiveQueryText(query);
    const frequent = new Set<string>(); const rare = new Set<string>();
    if (!text.trim()) return { frequent, rare };
    const scopeKey = query.projectId ?? '*';
    const watermark = this.kernel.eventStore.getLatestGlobalSeq();
    let cache = RAW_TERM_DF_CACHE.get(this);
    if (!cache || cache.watermark !== watermark) RAW_TERM_DF_CACHE.set(this, cache = { watermark, counts: new Map() });
    let probes = 0;
    for (const probe of discriminativeProbes(text)) {
      if (probes >= DISCRIMINATIVE_TERM_BUDGET) break;
      probes += 1;
      const key = `${scopeKey}\u0000${probe}`;
      let count = cache.counts.get(key);
      if (count === undefined) {
        count = this.kernel.countRawEventMatches(probe, { projectId: query.projectId, cap: FREQUENT_TERM_MIN });
        cache.counts.set(key, count);
      }
      (count >= FREQUENT_TERM_MIN ? frequent : rare).add(probe);
    }
    return { frequent, rare };
  }
  private recallCore(query: AgentRecallQuery, laneLimit?: number): RecallCoreResult {
    const queryPlan = compileAgentRecallQuery({
      query: query.query,
      intent: query.intent,
      anchorText: query.anchorText,
      taxonomy: this.kernel.taxonomy,
    });
    const limit = query.limit ?? 5;
    const candidates = laneLimit ?? limit;
    const forensic = FORENSIC_SOCIAL_EXEMPT_INTENTS.has(String(query.intent ?? ''));
    const allowsGraph = laneAllowed(query.retrievalPolicy, 'graph');
    const allowsRawSource = laneAllowed(query.retrievalPolicy, 'raw_source');
    const withEarlyAtlasItems = (result: RecallCoreResult): RecallCoreResult =>
      query.projectId === undefined || !allowsGraph
        ? result
        : this.withAtlasItems(result, this.atlasItemsForAgentQuery(queryPlan.primarySearchText, query, allowsRawSource), candidates, forensic);
    if (queryPlan.intent === 'previous_session_summary') {
      return withEarlyAtlasItems(this.recallPreviousSession(query, queryPlan));
    }
    if (queryPlan.intent === 'forensic_quote') {
      return withEarlyAtlasItems(this.recallForensicQuote(query, queryPlan));
    }
    if (queryPlan.intent === 'historical_discussion' || queryPlan.intent === 'action_history') {
      return withEarlyAtlasItems(this.recallHistoricalDiscussion(query, queryPlan, candidates));
    }
    const atlasItems = allowsGraph ? this.atlasItemsForAgentQuery(queryPlan.primarySearchText, query, allowsRawSource) : [];
    const graphItems = allowsGraph ? this.memoryBindingGraphItemsForQuery(query, queryPlan, candidates) : [];
    const rawFallbackItems = allowsRawSource ? this.rawLedgerFallbackItemsForQuery(queryPlan, query, candidates) : [];
    const items = this.mergeRecallItems(graphItems, this.mergeRecallItems(rawFallbackItems, atlasItems, candidates, forensic), candidates, forensic);
    return {
      recallMode: 'raw_ledger_fallback',
      items,
      fallbackUsed: true,
      queryPlan,
      decisionTrace: recallDecisionTraceForSelection(
        graphItems,
        items,
        rawFallbackItems.length > 0 ? 'raw_ledger' : atlasItems.length > 0 ? 'mixed' : 'none',
        rawFallbackItems.length > 0 ? 'raw_ledger_only' : atlasItems.length > 0 ? 'graph_selected' : 'no_recall_evidence',
        {
          graph: graphItems.length,
          navigation: 0,
          scopedNavigation: 0,
          brainFallback: 0,
          rawLedger: rawFallbackItems.length,
          atlas: atlasItems.length,
        },
      ),
    };
  }
  private recallPreviousSession(query: AgentRecallQuery, queryPlan: AgentRecallQueryPlan): RecallCoreResult {
    const limit = query.limit ?? 5;
    const previousSessionId = this.findPreviousSessionId(query);
    const events = previousSessionId
      ? this.getSessionEvents(previousSessionId, query, Math.max(limit * 3, 24))
      : [];
    const items = events
      .filter((event) => this.isRawEventInRecallScope(event, query, queryPlan.intent))
      .filter((event) => !this.isOperationalNoiseRawEvent(event))
      .filter((event) => this.hasReadableEventText(event))
      .slice(0, limit)
      .map((event) => this.toAgentRawRecallItem(event, {
        sourceType: 'raw_ledger_session',
        whyMatched: 'previous_session_summary',
        canAnswerExactQuote: true,
        query,
        intent: queryPlan.intent,
      }));
    return {
      recallMode: 'raw_ledger_fallback',
      items,
      fallbackUsed: true,
      queryPlan,
      decisionTrace: recallDecisionTrace(items.length > 0 ? 'raw_ledger' : 'none', 'previous_session', {
        graph: 0,
        navigation: 0,
        scopedNavigation: 0,
        brainFallback: 0,
        rawLedger: items.length,
      }, items.length),
    };
  }
  private recallForensicQuote(query: AgentRecallQuery, queryPlan: AgentRecallQueryPlan): RecallCoreResult {
    const limit = query.limit ?? 5;
    const anchorItems = this.recallForensicAnchor(query, queryPlan, limit);
    const rawEvents = anchorItems.length > 0 && (queryPlan.anchorUsed || !!query.anchorEventId)
      ? []
      : [
        ...this.rawEventsForLocalDateCue(query, Math.max(limit * 4, 20)),
        ...this.searchRawEventsByQueryPlan(queryPlan, query, Math.max(limit * 4, 20)),
      ];
    const facetQuoteItems = anchorItems.length === 0 ? this.facetGraphQuoteItemsForQuery(query, queryPlan, limit) : [];
    const items = [
      ...anchorItems,
      ...rawEvents
      .filter((event) => isAgentRawEvent(event, query.agentId))
      .filter((event) => this.isRawEventInRecallScope(event, query, queryPlan.intent))
      .filter((event) => this.isQuoteSourceEvent(event))
      .filter((event) => this.hasReadableEventText(event))
      .sort((a, b) => this.quoteEventPriority(a, queryPlan) - this.quoteEventPriority(b, queryPlan))
      .slice(0, limit)
      .map((event) => this.toAgentRawRecallItem(event, {
        sourceType: 'raw_ledger',
        whyMatched: 'forensic_quote_raw_event',
        canAnswerExactQuote: true,
        query,
        intent: queryPlan.intent,
      })),
      ...facetQuoteItems,
    ].filter((item, index, array) => array.findIndex((candidate) => candidate.id === item.id) === index)
      .slice(0, limit);
    return {
      recallMode: 'raw_ledger_fallback',
      items,
      fallbackUsed: true,
      queryPlan,
      decisionTrace: recallDecisionTrace(
        items.length > 0 ? 'raw_ledger' : 'none',
        'forensic_quote',
        {
          graph: 0,
          navigation: 0,
          scopedNavigation: 0,
          brainFallback: 0,
          rawLedger: items.length,
        },
        items.length,
      ),
    };
  }
  private recallHistoricalDiscussion(query: AgentRecallQuery, queryPlan: AgentRecallQueryPlan, laneLimit?: number): RecallCoreResult {
    const limit = laneLimit ?? query.limit ?? 5;
    const allowsGraph = laneAllowed(query.retrievalPolicy, 'graph');
    const allowsRawSource = laneAllowed(query.retrievalPolicy, 'raw_source');
    const facetResult = allowsGraph ? this.facetGraphItemsForQuery(query, limit) : { items: [], cards: [], relatedButNotSelected: [], relaxationTrace: [] };
    const facetItems = allowsRawSource ? facetResult.items : [];
    const graphItems = allowsGraph ? this.memoryBindingGraphItemsForQuery(query, queryPlan, limit) : [];
    const rawItems = allowsRawSource ? this.rawLedgerFallbackItemsForQuery(queryPlan, query, Math.max(limit * 2, 10)) : [];
    const items = this.mergeRecallItems(facetItems, this.mergeRecallItems(rawItems, graphItems, limit), limit);
    const selectedLane = facetItems.length > 0
      ? 'facet_graph_raw_ledger'
      : rawItems.length > 0
        ? 'raw_ledger'
        : graphItems.length > 0
        ? 'graph'
        : 'none';
    return {
      recallMode: facetItems.length > 0
        ? (rawItems.length > 0 ? 'atlas_raw_grounded_recall' : 'atlas_facet_recall')
        : rawItems.length > 0 ? 'raw_ledger_fallback' : 'raw_ledger_fallback',
      items,
      fallbackUsed: facetItems.length === 0,
      queryPlan,
      atlasCards: facetResult.cards,
      relatedButNotSelected: facetResult.relatedButNotSelected,
      relaxationTrace: facetResult.relaxationTrace,
      decisionTrace: recallDecisionTrace(
        selectedLane,
        queryPlan.intent === 'action_history' ? 'action_history' : 'historical_discussion',
        {
          graph: graphItems.length + facetItems.length,
          navigation: 0,
          scopedNavigation: 0,
          brainFallback: 0,
          rawLedger: rawItems.length + facetItems.length,
        },
        items.length,
      ),
    };
  }
  private facetGraphQuoteItemsForQuery(
    query: AgentRecallQuery,
    queryPlan: AgentRecallQueryPlan,
    limit: number,
  ): AgentRecallItem[] {
    try {
      const atlas = this.kernel.graphExplore(this.effectiveQueryText(query), {
        projectId: query.projectId,
        limit: Math.max(limit * 2, 6),
        includeEvidence: true,
        evidenceLimit: 2,
        now: query.now,
        localDateNow: query.localDateNow,
        timeZone: query.timeZone,
        refresh: false,
        staleOk: true,
      } as any);
      const cards = (atlas.cards ?? []).slice(0, Math.max(limit * 2, 6));
      const events = cards
        .map((card) => card.sourceLocator?.eventId ?? card.evidenceEventIds[0])
        .filter((eventId): eventId is string => Boolean(eventId))
        .map((eventId) => this.kernel.getEventContext(eventId, { before: 0, after: 0 })?.event)
        .filter((event): event is MemoryEvent => Boolean(event))
        .filter((event) => this.isRawEventInRecallScope(event, query, queryPlan.intent))
        .filter((event) => this.isQuoteSourceEvent(event))
        .filter((event) => this.hasReadableEventText(event));
      return this.dedupeRawEventsByTurnPreferUser(events)
        .slice(0, limit)
        .map((event) => this.toAgentRawRecallItem(event, {
          sourceType: 'raw_ledger',
          whyMatched: 'forensic_quote_atlas_source_locator',
          canAnswerExactQuote: true,
          query,
          intent: queryPlan.intent,
        }));
    } catch {
      return [];
    }
  }
  private facetGraphItemsForQuery(query: AgentRecallQuery, limit: number): {
    items: AgentRecallItem[];
    cards: MemoryAtlasCard[];
    relatedButNotSelected: MemoryAtlasRelatedCard[];
    relaxationTrace: MemoryAtlasRelaxationStep[];
  } {
    try {
      const recall = this.kernel.searchAtlas(this.effectiveQueryText(query), {
        projectId: query.projectId,
        limit,
        now: query.now,
        localDateNow: query.localDateNow,
        timeZone: query.timeZone,
        readOnly: query.readOnly,
      });
      const atlas = recall.atlas;
      const plannedCards = atlas?.cards ?? [];
      const legacyAtlas = this.kernel.graphExplore(this.effectiveQueryText(query), {
        projectId: query.projectId,
        limit,
        includeEvidence: true,
        evidenceLimit: 2,
        now: query.now,
        localDateNow: query.localDateNow,
        timeZone: query.timeZone,
        refresh: false,
        staleOk: true,
      } as any);
      const cards = [...plannedCards, ...(legacyAtlas.cards ?? [])]
        .filter((card, index, all) => all.findIndex((candidate) => candidate.canonicalId === card.canonicalId) === index)
        .slice(0, limit);
      if (cards.length === 0) return { items: [], cards: [], relatedButNotSelected: [], relaxationTrace: [] };
      const rendered = cards.map((card) => ({ card, item: this.toAgentRecallItemFromAtlasCard(card, query) }));
      const keptCards = rendered.filter(({ item }) => item);
      return { items: keptCards.flatMap(({ item }) => item ? [item] : []), cards: keptCards.map(({ card }) => card), relatedButNotSelected: keptCards.flatMap(({ card }) => card.relatedButNotSelected ?? []).slice(0, 8), relaxationTrace: [...(atlas?.relaxationTrace ?? []), ...(legacyAtlas.relaxationTrace ?? [])] };
    } catch {
      return { items: [], cards: [], relatedButNotSelected: [], relaxationTrace: [] };
    }
  }
  private resolveAtlasRecallEvidence(atlasId: string, declaredEventIds: ReadonlyArray<string | undefined>, query: AgentRecallQuery): { anchor: MemoryEvent; evidenceEventIds: string[]; hiddenPrivateIds: string[] } | null {
    const declared = [...new Set(declaredEventIds.filter((id): id is string => Boolean(id)))]; if (declared.length === 0) return null;
    const events = [...new Set([...declared, ...(query.projectId ? this.kernel.memoryAtlasStore.evidenceIds(atlasId, query.projectId, 100_000) : [])])].map((id) => this.kernel.eventStore.getEvent(id)); if (events.some((event) => !event)) return null;
    const forensic = FORENSIC_SOCIAL_EXEMPT_INTENTS.has(String(query.intent ?? '')); const visible = new Map<string, MemoryEvent>(); const hiddenPrivateIds: string[] = [];
    for (const event of events) { if (!event) return null;
      if (isAgentRawEvent(event, query.agentId) && this.isRawEventInRecallScope(event, query, query.intent)) visible.set(event.eventId, event);
      else if (!forensic && isAgentRawEvent(event, query.agentId) && (eventHoldsSecretMark(event) || eventHoldsLifeSensitivityMark(event))) hiddenPrivateIds.push(event.eventId);
      else return null; }
    const anchor = declared.map((id) => visible.get(id)).find((event): event is MemoryEvent => Boolean(event));
    return anchor ? { anchor, evidenceEventIds: declared.filter((id) => visible.has(id)), hiddenPrivateIds } : null;
  }
  private toAgentRecallItemFromAtlasCard(card: MemoryAtlasCard, query: AgentRecallQuery): AgentRecallItem | null {
    const resolved = this.resolveAtlasRecallEvidence(card.canonicalId, [card.sourceLocator?.eventId, ...card.evidenceEventIds], query);
    if (!resolved) return null;
    const eventId = resolved.anchor.eventId;
    const sourceContext = this.toAgentSourceContext(eventId, query);
    const anchorEvent = sourceContext?.event;
    const allowRaw = laneAllowed(query.retrievalPolicy, 'raw_source');
    const item: AgentRecallItem = {
      id: `facet:${card.canonicalId}`,
      text: [card.displayTitle, card.oneLineSummary].filter(Boolean).join(': '),
      projectId: query.projectId,
      topicPath: card.parentTopics[0],
      canonicalId: card.canonicalId,
      displayTitle: card.displayTitle,
      matchedFacets: card.matchedFacets,
      matchedPaths: card.matchedPaths,
      tags: ['facet_graph', card.eventKind, card.issueType, query.agentId ? `agent:${query.agentId}` : ''].filter((tag): tag is string => Boolean(tag)),
      source: 'memory_atlas',
      sourceType: card.origin === 'legacy_facet' ? 'raw_ledger' : 'compiled_memory',
      sourceAnchor: allowRaw ? (anchorEvent ? this.toAgentSourceAnchorFromContextEvent(anchorEvent) : { eventId }) : undefined,
      sourceContext: allowRaw ? sourceContext : undefined,
      evidenceEventIds: resolved.evidenceEventIds,
      confidence: Math.min(1, 0.7 + card.matchedFacets.length * 0.08),
      whyMatched: card.whyMatched,
      canAnswerExactQuote: Boolean(sourceContext),
    };
    if (resolved.hiddenPrivateIds.length > 0) this.privateAtlasEvidence.set(item, resolved.hiddenPrivateIds);
    return item;
  }
  private toAgentRecallItemFromAtlasNode(node: MemoryAtlasNode, query: AgentRecallQuery): AgentRecallItem | null {
    const resolved = this.resolveAtlasRecallEvidence(node.id, (node.evidence ?? []).map((evidence) => evidence.eventId), query);
    if (!resolved) return null;
    const event = resolved.anchor;
    const eventId = event.eventId;
    const allowRaw = laneAllowed(query.retrievalPolicy, 'raw_source');
    const item: AgentRecallItem = {
      id: `atlas-node:${node.id}`,
      text: [node.label, node.summary].filter(Boolean).join(': '),
      projectId: query.projectId,
      canonicalId: node.id,
      displayTitle: node.label,
      tags: ['atlas_node', node.nodeType, ...(query.agentId ? [`agent:${query.agentId}`] : [])],
      source: 'memory_atlas',
      sourceType: 'compiled_memory',
      sourceAnchor: allowRaw ? this.toAgentSourceAnchor(event) : undefined,
      sourceContext: allowRaw ? this.toAgentSourceContext(eventId, query) : undefined,
      evidenceEventIds: resolved.evidenceEventIds,
      confidence: node.confidence,
      whyMatched: `atlas_${node.nodeType}`,
      canAnswerExactQuote: false,
    };
    if (resolved.hiddenPrivateIds.length > 0) this.privateAtlasEvidence.set(item, resolved.hiddenPrivateIds);
    return item;
  }
  private isAllowedAtlasCollection(item: AgentRecallItem, collection?: string): boolean {
    const eventId = item.sourceAnchor?.eventId;
    if (!eventId) return item.sourceType === 'compiled_memory' || item.sourceType === 'imported_summary' || !collection;
    const event = this.kernel.eventStore.getEvent(eventId);
    return event ? isAllowedRawEventCollection(event, collection) : !collection;
  }
  private recallForensicAnchor(query: AgentRecallQuery, queryPlan: AgentRecallQueryPlan, limit: number): AgentRecallItem[] {
    if (!query.anchorEventId) return [];
    const context = this.kernel.getEventContext(query.anchorEventId, { before: 4, after: 4 });
    if (!context) return [];
    const candidates = [context.event, ...context.before.slice().reverse(), ...context.after];
    return candidates
      .filter((event) => isAgentRawEvent(event, query.agentId))
      .filter((event) => this.isRawEventInRecallScope(event, query, queryPlan.intent))
      .filter((event) => !this.isOperationalNoiseRawEvent(event))
      .filter((event) => this.isQuoteSourceEvent(event))
      .filter((event) => this.hasReadableEventText(event))
      .sort((a, b) => {
        const anchorDelta = (a.eventId === query.anchorEventId ? 0 : 1) - (b.eventId === query.anchorEventId ? 0 : 1);
        if (anchorDelta !== 0) return anchorDelta;
        return this.quoteEventPriority(a, queryPlan) - this.quoteEventPriority(b, queryPlan);
      })
      .slice(0, limit)
      .map((event) => this.toAgentRawRecallItem(event, {
        sourceType: 'raw_ledger',
        whyMatched: 'forensic_quote_anchor_event',
        canAnswerExactQuote: true,
        query,
        intent: queryPlan.intent,
      }));
  }
  private searchRawEventsByQueryPlan(
    queryPlan: AgentRecallQueryPlan,
    query: AgentRecallQuery,
    limit: number,
  ): MemoryEvent[] {
    return this.searchRawEventsForTexts(this.expandRawSearchTexts(queryPlan), query, limit);
  }
  private searchRawEventsForTexts(searchTexts: readonly string[], query: AgentRecallQuery, limit: number): MemoryEvent[] {
    const seen = new Set<string>();
    const out: MemoryEvent[] = [];
    for (const searchText of searchTexts) {
      if (!searchText.trim()) continue;
      const searchOptions = {
        projectId: query.projectId,
        workspaceId: query.workspaceId, includeLegacyUnlabelledWorkspace: query.includeLegacyUnlabelledWorkspace,
        threadId: query.threadId,
        startTime: query.startTime,
        endTime: query.endTime,
        limit,
        orderBy: 'relevance' as const,
      };
      let events = this.kernel.searchRawEvents(searchText, searchOptions);
      if (query.excludeSessionId && events.length > 0 && events.every((event) => event.sessionId === query.excludeSessionId)) {
        events = this.kernel.searchRawEvents(searchText, { ...searchOptions, preferCjkPosting: true });
      }
      for (const event of events) {
        if (seen.has(event.eventId)) continue;
        seen.add(event.eventId);
        out.push(event);
        if (out.length >= limit) return out;
      }
    }
    return out;
  }
  private rawEventsForLocalDateCue(query: AgentRecallQuery, limit: number): MemoryEvent[] {
    const timeZone = query.timeZone ?? this.kernel.eventStore.getProjectTimeZone();
    const localDate = localDateCue(query.query, { now: query.now, localDateNow: query.localDateNow, timeZone });
    if (!localDate) return [];
    const [year, month, day] = localDate.split('-').map(Number);
    const scope = {
      projectId: query.projectId !== undefined ? [query.projectId] : undefined,
      workspaceId: query.workspaceId ? [query.workspaceId] : undefined, includeLegacyUnlabelledWorkspace: query.includeLegacyUnlabelledWorkspace,
    };
    const byLocalDate = this.kernel.eventStore.queryEvents(1, Math.max(1, limit), { ...scope, localDate }).records;
    if (byLocalDate.length) return byLocalDate;
    const next = nextCivilDate(year!, month!, day!, 1, timeZone);
    const range = localDateRange(year!, month!, day!, next[0], next[1], next[2], timeZone);
    return this.kernel.eventStore.queryEvents(1, Math.max(1, Math.min(limit, 200)), {
      ...scope,
      startTime: range.from,
      endTime: range.to,
    }).records;
  }
  private rawLedgerFallbackItemsForQuery(
    queryPlan: AgentRecallQueryPlan,
    query: AgentRecallQuery,
    limit: number
  ): AgentRecallItem[] {
    const scoped = this.collectRawLedgerItems(queryPlan, query, limit);
    if (scoped.length > 0 || !query.threadId) return scoped;
    return this.collectRawLedgerItems(queryPlan, { ...query, threadId: undefined }, limit)
      .map((item) => ({ ...item, tags: [...(item.tags ?? []), 'cross_thread'] }));
  }
  private collectRawLedgerItems(
    queryPlan: AgentRecallQueryPlan,
    query: AgentRecallQuery,
    limit: number
  ): AgentRecallItem[] {
    const candidateCap = Math.max(RAW_LANE_CANDIDATE_CAP, Math.min(2048, query.candidateBudget ?? 512));
    let candidateLimit = Math.min(Math.max(limit * 12, query.candidateBudget ?? 0, RAW_LANE_CANDIDATE_FLOOR), candidateCap);
    const semanticIds = this.kernel.nearestRawEventIds(
      this.effectiveQueryText(query) || queryPlan.primarySearchText,
      query.projectId,
      candidateCap,
      { startTime: query.startTime, endTime: query.endTime },
    );
    const lexicalTexts = this.expandRawSearchTexts(queryPlan);
    const expansionTexts = this.queryExpansionTexts(queryPlan, query);
    for (;;) {
      const rankedSemanticIds = semanticIds.slice(0, candidateLimit);
      const semanticEvents = this.kernel.eventStore.getEventsByIds(rankedSemanticIds);
      const lexicalEvents = this.searchRawEventsForTexts(lexicalTexts, query, candidateLimit);
      const expandedEvents = this.searchRawEventsForTexts(expansionTexts, query, candidateLimit);
      const searchedEvents = [
        ...semanticEvents,
        ...lexicalEvents,
        ...expandedEvents,
      ];
      const rawEvents = queryPlan.intent === 'forensic_quote'
        ? this.dedupeRawEventsByTurnPreferUser(searchedEvents)
        : this.dedupeRawEventsByTurnPreferCue(searchedEvents, queryPlan);
      const semanticRank = new Map(rankedSemanticIds.map((eventId, index) => [eventId, index + 1]));
      const lexicalRank = new Map(lexicalEvents.map((event, index) => [event.eventId, index + 1]));
      const expandedRank = new Map(expandedEvents.map((event, index) => [event.eventId, index + 1]));
      const rerankTerms = this.rerankTerms(queryPlan, query);
      const fusedScore = (event: MemoryEvent): number => (
        (semanticRank.has(event.eventId) ? 1 / (RRF_K + semanticRank.get(event.eventId)!) : 0)
        + (lexicalRank.has(event.eventId) ? 1.5 / (RRF_K + lexicalRank.get(event.eventId)!) : 0)
        + (expandedRank.has(event.eventId) ? 0.8 / (RRF_K + expandedRank.get(event.eventId)!) : 0)
        + this.relativeWindowBoost(event, query)
        + (RERANK_ENABLED ? this.rerankBoost(event, rerankTerms) : 0)
      );
      if (semanticEvents.length > 0 || expandedEvents.length > 0) {
        rawEvents.sort((left, right) => fusedScore(right) - fusedScore(left));
      } else if (query.relativeWindow) {
        rawEvents.sort((left, right) => (
          this.relativeWindowBoost(right, query) - this.relativeWindowBoost(left, query)
        ));
      }
      const scopedEvents = rawEvents
        .filter((event) => this.isRawEventInRecallScope(event, query, queryPlan.intent))
        .filter((event) => !this.isOperationalNoiseRawEvent(event));
      const textKeys = scopedEvents.map((event) => {
        const text = this.rawEventText(event).replace(/\s+/gu, ' ').trim().toLowerCase();
        return text ? `${event.role ?? ''}\u0000${text}` : event.eventId;
      });
      const textCounts = new Map<string, number>();
      for (const key of textKeys) textCounts.set(key, (textCounts.get(key) ?? 0) + 1);
      const seenTexts = new Set<string>();
      const items = scopedEvents
        .filter((_, index) => {
          const key = textKeys[index]!;
          if ((textCounts.get(key) ?? 1) > 10 && seenTexts.has(key)) return false;
          seenTexts.add(key);
          return true;
        })
        .slice(0, limit)
        .map((event) => {
          const item = this.toAgentRawRecallItem(event, { sourceType: 'raw_ledger', whyMatched: 'raw_ledger_text_fallback', canAnswerExactQuote: true, query, intent: queryPlan.intent });
          const tags = [...item.tags];
          if (semanticRank.has(event.eventId)) tags.push('retrieval:semantic');
          if (lexicalRank.has(event.eventId)) tags.push('retrieval:lexical');
          if (expandedRank.has(event.eventId)) tags.push('retrieval:expanded');
          return { ...item, tags };
        });
      const semanticExhausted = semanticIds.length <= candidateLimit;
      const lexicalExhausted = lexicalEvents.length < candidateLimit;
      const expandedExhausted = expandedEvents.length < candidateLimit;
      if (items.length >= limit || (semanticExhausted && lexicalExhausted && expandedExhausted) || candidateLimit >= candidateCap) return items;
      candidateLimit = Math.min(candidateLimit * 2, candidateCap);
    }
  }
  private memoryBindingGraphItemsForQuery(
    query: AgentRecallQuery,
    queryPlan: AgentRecallQueryPlan,
    limit: number
  ): AgentRecallItem[] {
    const anchors = this.kernel.recallMemoryBindingGraph(
      [query.query, queryPlan.primarySearchText, ...queryPlan.searchTexts].join('\n'),
      {
        projectId: query.projectId,
        limit: Math.max(limit * 2, 8),
      },
    );
    const items: AgentRecallItem[] = [];
    const seen = new Set<string>();
    for (const anchor of anchors) {
      if (seen.has(anchor.eventId)) continue;
      const event = this.kernel.getEventContext(anchor.eventId, { before: 0, after: 0 })?.event;
      if (!event) continue;
      if (!this.isRawEventInRecallScope(event, query, queryPlan.intent)) continue;
      if (this.isOperationalNoiseRawEvent(event)) continue;
      if (!this.hasReadableEventText(event)) continue;
      const item = this.toAgentRawRecallItem(event, {
        sourceType: 'raw_ledger',
        whyMatched: 'memory_binding_graph',
        canAnswerExactQuote: true,
        query,
        intent: queryPlan.intent,
      });
      items.push({
        ...item,
        topicPath: anchor.topicPath,
        confidence: anchor.confidence,
        tags: [
          ...item.tags,
          `topic:${anchor.topicPath}`,
          anchor.clusterId ? `cluster:${anchor.clusterId}` : '',
        ].filter(Boolean),
      });
      seen.add(anchor.eventId);
    }
    return items
      .sort((a, b) => this.graphRecallTextScore(b, query) - this.graphRecallTextScore(a, query))
      .slice(0, limit);
  }
  private graphRecallTextScore(item: AgentRecallItem, query: AgentRecallQuery): number {
    const queryTerms = discriminativeProbes(this.effectiveQueryText(query))
      .filter((term) => !/^(cogmem|memory|project|之前|什么|问题|why|did|say)$/i.test(term));
    const haystack = this.itemSearchableText(item).toLowerCase();
    const overlap = queryTerms.filter((term) => haystack.includes(term)).length;
    return overlap + (item.confidence || 0);
  }
  private recallCueTerms(queryPlan: AgentRecallQueryPlan): string[] {
    const terms = [
      ...queryPlan.keywords,
      ...queryPlan.semanticCuePhrases,
    ]
      .flatMap(discriminativeProbes)
      .filter((term) => term.length >= 2 && !/^(hermes|openclaw|cogmem)$/i.test(term));
    return uniqueNonEmpty(terms);
  }
  private itemSearchableText(item: AgentRecallItem): string {
    return [
      item.text,
      item.source || '',
      item.tags.join(' '),
    ].join('\n');
  }
  private mergeRecallItems(primary: AgentRecallItem[], secondary: AgentRecallItem[], limit: number, forensic = false): AgentRecallItem[] {
    const semanticAtlas = secondary.find((item) => item.source === 'memory_atlas' && (item.tags.includes('atlas_node') || item.tags.includes('facet_graph') || item.tags.includes('atlas_path')));
    const hasSemanticAtlas = primary.some((item) => item.source === 'memory_atlas' && (item.tags.includes('atlas_node') || item.tags.includes('facet_graph') || item.tags.includes('atlas_path')));
    const hasScopedPrimary = primary.some((item) => item.tags.some((tag) => tag.startsWith('agent:')));
    const promotesAtlas = Boolean(semanticAtlas) && !hasSemanticAtlas && !hasScopedPrimary && primary.length >= limit;
    const prioritizedPrimary = promotesAtlas
      ? [...primary.slice(0, Math.max(0, limit - 1)), semanticAtlas!]
      : primary;
    const merged: AgentRecallItem[] = [];
    const seen = new Set<string>();
    const keptByKey = new Map<string, AgentRecallItem>();
    const candidates = [...prioritizedPrimary, ...secondary.filter((candidate) => candidate !== semanticAtlas || !promotesAtlas)]
      .sort((left, right) => Number(left.trust === TOOL_OBSERVATION_TRUST) - Number(right.trust === TOOL_OBSERVATION_TRUST));
    for (const item of candidates) {
      const keys = [item.canonicalId, item.sourceAnchor?.eventId, item.id].filter((value): value is string => Boolean(value));
      const duplicate = keys.map((key) => keptByKey.get(key)).find((candidate): candidate is AgentRecallItem => Boolean(candidate));
      if (keys.some((key) => seen.has(key))) {
        if (!forensic && (this.itemHoldsSecretMark(item) || this.itemHoldsLifeSensitivityMark(item))) { this.withholdPrivateItem(item); continue; }
        if (duplicate && item.source === 'memory_atlas' && duplicate.source !== 'memory_atlas') {
          duplicate.displayTitle ??= item.displayTitle;
          duplicate.whyMatched ??= item.whyMatched;
          duplicate.canonicalId ??= item.canonicalId;
          for (const tag of item.tags) if (!duplicate.tags.includes(tag)) duplicate.tags.push(tag);
        }
        continue;
      }
      for (const key of keys) { seen.add(key); keptByKey.set(key, item); }
      if (item.trust === TOOL_OBSERVATION_TRUST
        && merged.some((existing) => existing.trust !== TOOL_OBSERVATION_TRUST && sameRecallContent(existing.text, item.text))) {
        continue;
      }
      merged.push(item);
    }
    const superseded = filterSuperseded(merged, (item) => ({
      id: item.id, content: item.text,
      createdAt: item.sourceContext?.event?.occurredAt ?? item.sourceAnchor?.occurredAt,
      orderSeq: item.sourceContext?.event?.globalSeq,
      tags: item.tags,
      projectId: item.projectId,
    }));
    const checked = PRIVATE_CHECKED_ITEMS.get(this);
    const kept = forensic ? superseded : superseded.filter((item) => {
      if (checked?.has(item)) return true;
      if (this.withholdPrivateItem(item)) return false;
      checked?.add(item);
      return true;
    });
    return kept.slice(0, limit);
  }
  private withAtlasItems(result: RecallCoreResult, atlasItems: AgentRecallItem[], limit: number, forensic = false): RecallCoreResult {
    if (!atlasItems.length) return result;
    return { ...result, items: this.mergeRecallItems(result.items, atlasItems, limit, forensic) };
  }
  private atlasItemsForAgentQuery(searchText: string, query: AgentRecallQuery, allowsRawSource: boolean): AgentRecallItem[] {
    const recall = this.kernel.searchAtlas(searchText, {
      projectId: query.projectId,
      limit: Math.max((query.limit ?? 5) * 4, 24),
      now: query.now,
      localDateNow: query.localDateNow,
      timeZone: query.timeZone,
      readOnly: query.readOnly,
    });
    const cards = (recall.atlas?.cards ?? []).map((card) => this.toAgentRecallItemFromAtlasCard(card, query));
    const nodes = (recall.atlas?.nodes ?? [])
      .filter((node) => ATLAS_RECALL_NODE_TYPES.includes(node.nodeType))
      .map((node) => this.toAgentRecallItemFromAtlasNode(node, query));
    return [...cards, ...nodes]
      .filter((item): item is AgentRecallItem => Boolean(item))
      .filter((item) => item.sourceType !== 'raw_ledger' || allowsRawSource)
      .filter((item) => this.isAllowedAtlasCollection(item, query.collection));
  }
  private rawTurnDedupeKey(event: MemoryEvent): string {
    if (!event.turnId) return event.eventId;
    return [event.projectId ?? '', event.workspaceId ?? '', event.threadId ?? '', event.sessionId ?? '', event.sourceId ?? '', event.turnId].join('\u0000');
  }
  private dedupeRawEventsByTurnPreferUser(events: MemoryEvent[]): MemoryEvent[] {
    const byTurn = new Map<string, MemoryEvent>();
    for (const event of events) {
      const key = this.rawTurnDedupeKey(event);
      const existing = byTurn.get(key);
      if (!existing) {
        byTurn.set(key, event);
        continue;
      }
      if (event.role === 'user' && existing.role !== 'user') {
        byTurn.set(key, event);
      }
    }
    return [...byTurn.values()].sort((a, b) => (
      (a.globalSeq || 0) - (b.globalSeq || 0)
      || this.quoteEventPriority(a) - this.quoteEventPriority(b)
      || a.eventId.localeCompare(b.eventId)
    ));
  }
  private withoutSameNameCompetitors(
    query: AgentRecallQuery,
    core: { result: RecallCoreResult; suppressed: RecallTraceSuppression[] },
  ): { result: RecallCoreResult; suppressed: RecallTraceSuppression[] } {
    const queryText = this.effectiveQueryText(query);
    if (!/\p{Script=Han}{1,4}组(?:的)?\p{Script=Han}{2,3}/u.test(queryText)) return core;
    const itemsBefore = core.result.items ?? [];
    if (itemsBefore.length === 0) return core;
    const records = query.projectId ? readStructuredRecords(this.kernel.factStore.getDatabase(), query.projectId, 'entity') : [];
    const namesFor = (entity: string): string[] => {
      const names = new Set<string>([entity]);
      for (const record of records) {
        const aliases = [record.value, ...record.aliases];
        if (aliases.includes(entity)) for (const name of aliases) names.add(name);
      }
      return [...names];
    };
    const isHanText = (value: string): boolean => /^[\p{Script=Han}]+$/u.test(value);
    const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
    const qualifiersIn = (text: string, knownNames: readonly string[]): Array<{ group: string; entity: string }> => {
      const words = [...segmenter.segment(text)]
        .filter((part) => part.isWordLike)
        .map((part) => ({ text: part.segment, index: part.index }));
      const found: Array<{ group: string; entity: string }> = [];
      for (let i = 0; i < words.length; i += 1) {
        if (words[i]!.text !== '组' || i === 0) continue;
        const previous = words[i - 1]!;
        if (!isHanText(previous.text) || previous.text.length > 4) continue;
        const groupParts = [previous.text];
        let groupLength = previous.text.length;
        let cursor = i - 2;
        if (previous.text.length === 1) {
          while (cursor >= 0) {
            const candidate = words[cursor]!;
            if (!isHanText(candidate.text) || groupLength + candidate.text.length > 4) break;
            if (candidate.index + candidate.text.length !== words[cursor + 1]!.index) break;
            groupParts.unshift(candidate.text);
            groupLength += candidate.text.length;
            cursor -= 1;
          }
        }
        const group = `${groupParts.join('')}组`;
        const groupEnd = words[i]!.index + words[i]!.text.length;
        let next = i + 1;
        if (words[next]?.text === '的' && words[next].index === groupEnd) next += 1;
        const nextWord = words[next];
        if (!nextWord) continue;
        const gap = text.slice(groupEnd, nextWord.index);
        if (!/^的?$/u.test(gap)) continue;
        const afterNameStart = text.slice(nextWord.index);
        let entity = '';
        for (const name of [...knownNames].sort((left, right) => right.length - left.length)) {
          if (afterNameStart.startsWith(name)) {
            entity = name;
            break;
          }
        }
        if (!entity && knownNames.length === 0) {
          const parts: string[] = [];
          let nameLength = 0;
          let nameEnd = nextWord.index;
          let wordIndex = next;
          while (wordIndex < words.length) {
            const word = words[wordIndex]!;
            if (!isHanText(word.text) || nameLength + word.text.length > 3 || word.index !== nameEnd) break;
            parts.push(word.text);
            nameLength += word.text.length;
            nameEnd += word.text.length;
            wordIndex += 1;
          }
          entity = parts.join('');
        }
        if (!isHanText(entity) || entity.length < 2 || entity.length > 3) continue;
        found.push({ group, entity });
      }
      return found;
    };
    const seedQualifiers = itemsBefore.flatMap((item) => qualifiersIn(String(item.text ?? ''), []));
    const knownNames = [...new Set([
      ...records.flatMap((record) => [record.value, ...record.aliases]),
      ...seedQualifiers.map((entry) => entry.entity),
    ].filter((name) => isHanText(name) && name.length >= 2 && name.length <= 3))];
    const qualifiers = qualifiersIn(queryText, knownNames);
    if (qualifiers.length === 0) return core;
    const items = itemsBefore.filter((item) => qualifiers.every(({ group, entity }) => {
      const names = namesFor(entity);
      if (!names.some((name) => item.text.includes(name))) return true;
      const groups = [...new Set(qualifiersIn(item.text, knownNames)
        .filter((entry) => names.includes(entry.entity))
        .map((entry) => entry.group))];
      if (groups.length === 0) return false;
      return groups.includes(group);
    }));
    if (items.length === itemsBefore.length) return core;
    return { result: { ...core.result, items }, suppressed: core.suppressed };
  }
  private queryExpansionTexts(queryPlan: AgentRecallQueryPlan, query: AgentRecallQuery): string[] {
    const queryText = this.effectiveQueryText(query);
    const baseTexts = this.expandRawSearchTexts(queryPlan);
    const texts: string[] = [];
    const add = (value: string): void => {
      if (value.trim()) texts.push(value);
    };
    for (const [pattern, expansion] of QUERY_EXPANSION_RULES) {
      if (pattern.test(queryText)) add(expansion);
    }
    if (query.projectId) {
      const records = readStructuredRecords(this.kernel.factStore.getDatabase(), query.projectId);
      for (const record of records) {
        if (!record.attached) continue;
        if (record.kind === 'correction') {
          if (record.correctionKind === 'project' && record.oldValue && record.newValue && (queryText.includes(record.oldValue) || queryText.includes(record.newValue))) {
            add(`${record.oldValue} ${record.newValue}`);
          } else if (record.newValue && record.subjectHints?.some((hint) => queryText.includes(hint))) {
            add(record.newValue);
          }
          continue;
        }
        if (record.kind !== 'entity' && record.kind !== 'location') continue;
        const names = [record.value, ...record.aliases].filter((name) => name.length >= 2);
        if (names.some((name) => queryText.includes(name))) add(names.join(' '));
      }
    }
    return uniqueNonEmpty(texts).filter((text) => !baseTexts.includes(text));
  }
  private rerankTerms(queryPlan: AgentRecallQueryPlan, query: AgentRecallQuery): string[] {
    const terms = new Set<string>();
    const add = (value: string): void => {
      const term = value.trim().toLowerCase();
      if (term.length >= 2) terms.add(term);
    };
    for (const keyword of queryPlan.keywords) add(keyword);
    for (const phrase of queryPlan.semanticCuePhrases) add(phrase);
    for (const probe of discriminativeProbes(this.effectiveQueryText(query))) add(probe);
    return [...terms];
  }
  private rerankBoost(event: MemoryEvent, terms: readonly string[]): number {
    if (terms.length === 0) return 0;
    const text = this.rawEventText(event).toLowerCase();
    if (!text) return 0;
    let hits = 0;
    for (const term of terms) if (text.includes(term)) hits += 1;
    return hits / terms.length * 0.02;
  }
  private withoutStructuredCorrections(
    query: AgentRecallQuery,
    core: { result: RecallCoreResult; suppressed: RecallTraceSuppression[] },
  ): { result: RecallCoreResult; suppressed: RecallTraceSuppression[] } {
    if (!query.projectId || query.intent === 'forensic_quote' || query.intent === 'previous_session_summary') return core;
    const projectId = query.projectId;
    const isVisibleEvent = (event: MemoryEvent) => this.isRawEventInRecallScope(event, query, query.intent);
    const corrections = readStructuredRecords(this.kernel.factStore.getDatabase(), projectId, 'correction')
      .filter((record) => record.attached && record.oldValue && record.newValue)
      .filter((record) => record.evidenceEventIds.length > 0 && record.evidenceEventIds.every((eventId) => {
        const event = this.kernel.eventStore.getEvent(eventId);
        return Boolean(event && isVisibleEvent(event));
      }))
      .filter((record) => query.now === undefined || record.occurredAt <= query.now);
    if (corrections.length === 0) return core;
    const entityNames = new Set<string>();
    for (const record of this.kernel.structuredExtractionRecords(projectId, 'entity')) {
      for (const name of [record.value, ...record.aliases]) entityNames.add(name.toLowerCase());
    }
    const partMatches = (part: { eventId?: string; text: string; occurredAt?: number }, correction: StructuredExtractionRecord): boolean => {
      if (part.eventId && correction.evidenceEventIds.includes(part.eventId)) return false;
      const occurredAt = part.occurredAt ?? (part.eventId ? this.kernel.eventStore.getEvent(part.eventId)?.occurredAt : undefined);
      if (occurredAt === undefined || occurredAt >= correction.validFrom) return false;
      if (correction.correctionKind === 'project') return false;
      const textLower = part.text.toLowerCase();
      const oldValue = correction.oldValue!;
      if (!textLower.includes(oldValue.toLowerCase())) return false;
      if (correction.correctionKind === 'entity' || correction.correctionKind === 'attribute') {
        const hints = correction.subjectHints ?? [];
        const knownEntity = correction.correctionKind === 'attribute' && entityNames.has(oldValue.toLowerCase());
        if (correction.correctionKind === 'entity' || knownEntity) {
          if (hints.length === 0 || !hints.some((hint) => textLower.includes(hint.toLowerCase()))) return false;
        }
      }
      return true;
    };
    const targetKeys = new Map<string, Set<string>>();
    for (const item of core.result.items ?? []) {
      const anchor = item.sourceAnchor?.eventId;
      if (!anchor) continue;
      const parts = [
        { key: anchor, eventId: anchor, text: item.text, occurredAt: item.sourceContext?.event?.occurredAt ?? item.sourceAnchor?.occurredAt },
        ...(item.pairedEvidence ?? []).map((pair, index) => ({ key: pair.eventId ?? `${item.id}:paired:${index}`, eventId: pair.eventId, text: pair.text, occurredAt: pair.occurredAt })),
      ];
      for (const part of parts) {
        for (const correction of corrections) {
          if (!partMatches(part, correction)) continue;
          const keys = targetKeys.get(correction.id) ?? new Set<string>();
          keys.add(part.key);
          targetKeys.set(correction.id, keys);
        }
      }
    }
    const ambiguous = new Set([...targetKeys].filter(([, keys]) => keys.size > 1).map(([id]) => id));
    const matched: StructuredExtractionRecord[] = [];
    const dropped: string[] = [];
    const kept: AgentRecallItem[] = [];
    let stripped = false;
    for (const item of core.result.items ?? []) {
      const anchor = item.sourceAnchor?.eventId;
      if (!anchor || corrections.some((correction) => correction.evidenceEventIds.includes(anchor))) { kept.push(item); continue; }
      const matchingCorrection = (part: { eventId?: string; text: string; occurredAt?: number }): StructuredExtractionRecord | undefined => {
        for (const correction of corrections) {
          if (ambiguous.has(correction.id)) continue;
          if (partMatches(part, correction)) return correction;
        }
        return undefined;
      };
      const mainMatch = matchingCorrection({ eventId: anchor, text: item.text, occurredAt: item.sourceContext?.event?.occurredAt ?? item.sourceAnchor?.occurredAt });
      if (mainMatch) {
        dropped.push(item.id);
        matched.push(mainMatch);
        continue;
      }
      const stalePairs = new Set<string>();
      for (const pair of item.pairedEvidence ?? []) {
        const pairMatch = matchingCorrection(pair);
        if (!pairMatch) continue;
        stalePairs.add(pair.eventId);
        matched.push(pairMatch);
      }
      if (stalePairs.size > 0) {
        kept.push(this.withoutPairedEvidence(item, stalePairs));
        stripped = true;
      } else {
        kept.push(item);
      }
    }
    if (dropped.length === 0 && !stripped) return core;
    const items = [...kept];
    for (const correction of matched) {
      const eventId = correction.evidenceEventIds[0];
      if (!eventId || items.some((item) => item.sourceAnchor?.eventId === eventId)) continue;
      const event = this.kernel.eventStore.getEvent(eventId);
      if (!event || !isVisibleEvent(event)) continue;
      items.unshift(this.toAgentRawRecallItem(event, { sourceType: 'raw_ledger', whyMatched: 'structured_correction', canAnswerExactQuote: true, query, intent: core.result.queryPlan?.intent }));
    }
    return {
      result: { ...core.result, items },
      suppressed: dropped.length > 0 ? [...core.suppressed, { reason: 'superseded_value', count: dropped.length, ids: dropped }] : core.suppressed,
    };
  }
  private expandRawSearchTexts(queryPlan: AgentRecallQueryPlan): string[] {
    const hostNeutralKeywords = queryPlan.keywords.filter((keyword) => !/^(hermes|openclaw|cogmem)$/i.test(keyword));
    return uniqueNonEmpty([
      queryPlan.originalQuery,
      queryPlan.keywords.join(' '),
      ...queryPlan.searchTexts,
      hostNeutralKeywords.join(' '),
      ...hostNeutralKeywords.filter((keyword) => keyword.length >= 2),
    ]);
  }
  private findPreviousSessionId(query: AgentRecallQuery): string | undefined {
    const currentSessionIds = [query.sessionId, query.excludeSessionId]
      .filter((value): value is string => Boolean(value));
    const sessionIds = this.kernel.eventStore.getLatestSessionIds({
      projectId: query.projectId,
      workspaceId: query.workspaceId, includeLegacyUnlabelledWorkspace: query.includeLegacyUnlabelledWorkspace,
      startTime: query.startTime,
      endTime: query.endTime,
      excludeSessionIds: currentSessionIds,
    }, 8);
    for (const sessionId of sessionIds) {
      const page = this.kernel.eventStore.queryEvents(1, 24, {
        projectId: query.projectId !== undefined ? [query.projectId] : undefined,
        workspaceId: query.workspaceId ? [query.workspaceId] : undefined, includeLegacyUnlabelledWorkspace: query.includeLegacyUnlabelledWorkspace,
        sessionId: [sessionId],
        startTime: query.startTime,
        endTime: query.endTime,
      });
      if (page.records.some((event) => isAgentRawEvent(event, query.agentId) && !this.isOperationalNoiseRawEvent(event))) {
        return sessionId;
      }
    }
    return undefined;
  }
  private getSessionEvents(sessionId: string, query: AgentRecallQuery, limit: number): MemoryEvent[] {
    const page = this.kernel.eventStore.queryEvents(1, Math.max(limit, 1), {
      projectId: query.projectId !== undefined ? [query.projectId] : undefined,
      workspaceId: query.workspaceId ? [query.workspaceId] : undefined, includeLegacyUnlabelledWorkspace: query.includeLegacyUnlabelledWorkspace,
      sessionId: [sessionId],
      startTime: query.startTime,
      endTime: query.endTime,
    });
    return page.records
      .slice()
      .sort((a, b) => (
        (a.globalSeq || 0) - (b.globalSeq || 0)
        || (a.threadSeq || 0) - (b.threadSeq || 0)
        || (a.eventOrdinal || 0) - (b.eventOrdinal || 0)
      || a.eventId.localeCompare(b.eventId)
    ));
  }
  private dedupeRawEventsByTurnPreferCue(events: MemoryEvent[], queryPlan: AgentRecallQueryPlan): MemoryEvent[] {
    const byTurn = new Map<string, MemoryEvent>();
    for (const event of events) {
      const key = this.rawTurnDedupeKey(event);
      const existing = byTurn.get(key);
      if (!existing) {
        byTurn.set(key, event);
        continue;
      }
      const eventUnusable = isToolObservationEvent(event) && !isPromotedToolObservation(event);
      const existingUnusable = isToolObservationEvent(existing) && !isPromotedToolObservation(existing);
      if (eventUnusable !== existingUnusable) { if (!eventUnusable) byTurn.set(key, event); continue; }
      const eventScore = this.rawEventCueScore(event, queryPlan);
      const existingScore = this.rawEventCueScore(existing, queryPlan);
      const rolePriority = this.quoteEventPriority(event) - this.quoteEventPriority(existing);
      if (eventScore > existingScore || (
        eventScore === existingScore
        && (
          rolePriority < 0
          || (rolePriority === 0 && this.rawEventTextLength(event) > this.rawEventTextLength(existing))
        )
      )) {
        byTurn.set(key, event);
      }
    }
    const searchRank = new Map(events.map((event, index) => [event.eventId, index]));
    return [...byTurn.values()].sort((a, b) => (
      this.quoteEventPriority(a, queryPlan) - this.quoteEventPriority(b, queryPlan)
      || (searchRank.get(a.eventId) ?? Number.MAX_SAFE_INTEGER) - (searchRank.get(b.eventId) ?? Number.MAX_SAFE_INTEGER)
      || a.eventId.localeCompare(b.eventId)
    ));
  }
  private rawEventCueScore(event: MemoryEvent, queryPlan: AgentRecallQueryPlan): number {
    const haystack = this.rawEventText(event).toLowerCase();
    return this.recallCueTerms(queryPlan)
      .reduce((score, cue) => score + (haystack.includes(cue.toLowerCase()) ? 1 : 0), 0);
  }
  private relativeWindowBoost(event: MemoryEvent, query: AgentRecallQuery): number {
    const window = query.relativeWindow;
    return window && event.occurredAt >= window.from && event.occurredAt < window.to ? RELATIVE_WINDOW_BOOST : 0;
  }
  private rawEventTextLength(event: MemoryEvent): number {
    return this.rawEventText(event).length;
  }
  private rawEventText(event: MemoryEvent): string {
    const payload = event.payload as { text?: unknown; output?: unknown; title?: unknown };
    if (typeof payload.text === 'string') return payload.text;
    if (typeof payload.output === 'string') return payload.output;
    if (typeof payload.title === 'string') return payload.title;
    return JSON.stringify(event.payload);
  }
  private isRawEventInRecallScope(event: MemoryEvent, query: AgentRecallQuery, effectiveIntent?: AgentRecallIntent): boolean {
    if (eventMemoryExcluded(event)) return false;
    if (event.eventType === 'SHELL_STATE_RECORDED') return false;
    if (query.startTime !== undefined && event.occurredAt < query.startTime) return false;
    if (query.endTime !== undefined && event.occurredAt >= query.endTime) return false;
    if (isToolObservationEvent(event) && !isPromotedToolObservation(event)) return false;
    if (eventHoldsSecretMark(event) && !FORENSIC_SOCIAL_EXEMPT_INTENTS.has(String(effectiveIntent ?? ''))) {
      SECRET_WITHHELD_EVENT_IDS.set(this, (SECRET_WITHHELD_EVENT_IDS.get(this) ?? new Set()).add(event.eventId));
      return false;
    }
    if (eventHoldsLifeSensitivityMark(event) && !FORENSIC_SOCIAL_EXEMPT_INTENTS.has(String(effectiveIntent ?? ''))) {
      LIFE_SENSITIVITY_WITHHELD_EVENT_IDS.set(this, (LIFE_SENSITIVITY_WITHHELD_EVENT_IDS.get(this) ?? new Set()).add(event.eventId));
      return false;
    }
    if (query.projectId !== undefined && (event.projectId ?? '') !== query.projectId) return false;
    if (query.workspaceId && event.workspaceId !== query.workspaceId && !(query.includeLegacyUnlabelledWorkspace && query.projectId && query.workspaceId === query.projectId && !event.workspaceId)) return false;
    if (query.threadId && event.threadId !== query.threadId) return false;
    if (!isAgentRawEvent(event, query.agentId)) return false;
    if (!this.isAllowedSession(event, query, effectiveIntent)) return false;
    if (!isAllowedRawEventCollection(event, query.collection)) return false;
    return true;
  }
  private isOperationalNoiseRawEvent(event: MemoryEvent): boolean {
    const payload = event.payload as { text?: unknown; metadata?: Record<string, unknown> };
    const tags = Array.isArray(payload.metadata?.tags) ? payload.metadata.tags : [];
    if (tags.some((tag) => (
      tag === 'operational_noise'
      || tag === 'record:heartbeat'
      || tag === 'system:heartbeat'
      || tag === 'routine:heartbeat'
    ))) {
      return true;
    }
    return isOperationalNoiseText(typeof payload.text === 'string' ? payload.text : JSON.stringify(event.payload));
  }
  private isAllowedSession(event: MemoryEvent, query: AgentRecallQuery, effectiveIntent: AgentRecallIntent | undefined = query.intent): boolean {
    if (query.excludeSessionId && event.sessionId === query.excludeSessionId
      && (query.excludeSessionBeforeTurnSeq === undefined
        || (event.turnSeq ?? 0) >= query.excludeSessionBeforeTurnSeq)) return false;
    if (query.sessionId && effectiveIntent && effectiveIntent !== 'memory_recall' && event.sessionId === query.sessionId) return false;
    return true;
  }
  private hasReadableEventText(event: MemoryEvent): boolean {
    const payload = event.payload as { text?: unknown; output?: unknown; title?: unknown };
    return typeof payload.text === 'string'
      || typeof payload.output === 'string'
      || typeof payload.title === 'string';
  }
  private quoteEventPriority(event: MemoryEvent, queryPlan?: AgentRecallQueryPlan): number {
    const cuePenalty = queryPlan && this.rawEventCueScore(event, queryPlan) > 0 ? 0 : queryPlan ? 10 : 0;
    if (event.role === 'user') return cuePenalty;
    if (event.role === 'assistant') return cuePenalty + 1;
    return cuePenalty + 2;
  }
  private isQuoteSourceEvent(event: MemoryEvent): boolean {
    return event.role === 'user' || (!event.role && event.rawEventType === 'message');
  }
  private toAgentRawRecallItem(
    event: MemoryEvent,
    options: {
      sourceType: NonNullable<AgentRecallItem['sourceType']>;
      whyMatched: string;
      canAnswerExactQuote: boolean;
      query?: AgentRecallQuery;
      intent?: AgentRecallIntent;
    }
  ): AgentRecallItem {
    const payload = event.payload as { text?: unknown; metadata?: Record<string, unknown> };
    const metadata = payload.metadata || {};
    const metadataTags = Array.isArray(metadata.tags) ? metadata.tags.filter((tag): tag is string => typeof tag === 'string') : [];
    const sourceAgent = typeof metadata.sourceAgent === 'string' ? metadata.sourceAgent : undefined;
    const importedSummary = metadataTags.includes('governance:imported_summary_support')
      || metadataTags.includes('provenance:imported_summary')
      || metadataTags.includes('memory_layer:summary_seed')
      || metadata.reliabilityClass === 'imported_summary'
      || metadata.importedSummarySupport === true;
    const tags = [
      'raw_ledger',
      event.rawEventType ? `raw:${event.rawEventType}` : '',
      event.role ? `role:${event.role}` : '',
      event.sessionId ? `session:${event.sessionId}` : '',
      sourceAgent ? `agent:${sourceAgent}` : '',
      ...metadataTags,
    ].filter(Boolean);
    const sourceRef = metadata.sourceRef && typeof metadata.sourceRef === 'object'
      ? metadata.sourceRef as { sourcePath?: string }
      : undefined;
    const toolObservation = isToolObservationEvent(event);
    const scope = options.query
      ? (options.intent && !options.query.intent ? { ...options.query, intent: options.intent } : options.query)
      : undefined;
    const pairedEvidence = scope ? this.pairedEvidenceFor(event, scope) : [];
    return {
      id: event.eventId,
      text: typeof payload.text === 'string' ? payload.text : JSON.stringify(event.payload),
      projectId: event.projectId,
      tags,
      source: importedSummary ? (sourceRef?.sourcePath || event.sourceId || event.eventId) : event.eventId,
      sourceType: importedSummary ? 'imported_summary' : options.sourceType,
      sourceAnchor: this.toAgentSourceAnchor(event),
      sourceContext: this.toAgentSourceContext(event.eventId, scope),
      ...(pairedEvidence.length > 0 ? { pairedEvidence, evidenceEventIds: pairedEvidence.map((entry) => entry.eventId) } : {}),
      confidence: importedSummary ? 0.45 : 1,
      whyMatched: importedSummary
        ? 'imported_summary_raw_source_fallback'
        : toolObservation ? TOOL_OBSERVATION_WHY_MATCHED : options.whyMatched,
      canAnswerExactQuote: importedSummary ? false : options.canAnswerExactQuote,
      ...(toolObservation ? { trust: TOOL_OBSERVATION_TRUST } : {}),
    };
  }
  private pairedEvidenceFor(event: MemoryEvent, query: AgentRecallQuery): AgentRecallSourceContextEvent[] {
    if ((event.role !== 'user' && event.role !== 'assistant')
      || isToolObservationEvent(event)
      || (event.rawEventType && event.rawEventType !== 'message')) return [];
    if (event.role === 'assistant') {
      const seen = new Set<string>([event.eventId]);
      let current = event;
      for (let depth = 0; depth < 8; depth += 1) {
        if (!current.parentEventId) break;
        if (current.causalityType && current.causalityType !== 'replies_to') break;
        const parent = this.kernel.eventStore.getEvent(current.parentEventId);
        if (!parent || seen.has(parent.eventId)) break;
        seen.add(parent.eventId);
        if (!this.pairedEventVisible(parent, event, query)) break;
        if (parent.role === 'user') return [this.toAgentSourceContextEvent(parent)];
        if (parent.role !== 'assistant') break;
        current = parent;
      }
      return [];
    }
    const reply = this.kernel.eventStore.getChildEvents(event.eventId, event.projectId)
      .filter((candidate) => candidate.parentEventId === event.eventId)
      .filter((candidate) => !candidate.causalityType || candidate.causalityType === 'replies_to')
      .filter((candidate) => candidate.role === 'assistant' && this.pairedEventVisible(candidate, event, query))
      .at(-1);
    return reply ? [this.toAgentSourceContextEvent(reply)] : [];
  }
  private pairedEventVisible(candidate: MemoryEvent, anchor: MemoryEvent, query: AgentRecallQuery): boolean {
    if (candidate.eventId === anchor.eventId) return false;
    if ((candidate.role !== 'user' && candidate.role !== 'assistant')
      || isToolObservationEvent(candidate)
      || (candidate.rawEventType && candidate.rawEventType !== 'message')) return false;
    if (!this.hasReadableEventText(candidate)) return false;
    if (!anchor.turnId || candidate.turnId !== anchor.turnId) return false;
    if (candidate.projectId !== anchor.projectId
      || candidate.workspaceId !== anchor.workspaceId
      || candidate.sessionId !== anchor.sessionId
      || candidate.threadId !== anchor.threadId) return false;
    if (candidate.sourceId && anchor.sourceId && candidate.sourceId !== anchor.sourceId) return false;
    const candidatePayload = candidate.payload as { metadata?: Record<string, unknown> };
    const anchorPayload = anchor.payload as { metadata?: Record<string, unknown> };
    const candidateAgent = candidatePayload.metadata?.sourceAgent;
    const anchorAgent = anchorPayload.metadata?.sourceAgent;
    if (typeof candidateAgent === 'string' && typeof anchorAgent === 'string' && candidateAgent !== anchorAgent) return false;
    if (this.isOperationalNoiseRawEvent(candidate)) return false;
    if (!this.isRawEventInRecallScope(candidate, query, query.intent)) return false;
    const occasion = this.kernel.occasionScope.resolve(this.binding).occasion;
    if (occasion !== 'private' && !occasionDecisionFor(this.kernel, occasion, {
      projectId: candidate.projectId,
      text: this.eventText(candidate),
      events: occasionChainEvents(this.kernel, candidate.eventId),
    }).allowed) return false;
    return true;
  }
  private toAgentSourceContext(eventId: string, scope?: AgentRecallQuery): AgentRecallSourceContext | undefined {
    const beforeCount = 2;
    const afterCount = 2;
    const context = this.recallContextCache
      ? this.kernel.eventStore.getEventContext(eventId, { before: beforeCount, after: afterCount }, this.recallContextCache)
      : this.kernel.getEventContext(eventId, { before: beforeCount, after: afterCount });
    if (!context) return undefined;
    if (eventMemoryExcluded(context.event)) return undefined;
    const secretExempt = Boolean(scope && FORENSIC_SOCIAL_EXEMPT_INTENTS.has(String(scope.intent ?? '')));
    if (eventHoldsSecretMark(context.event) && !secretExempt) return undefined;
    if (eventHoldsLifeSensitivityMark(context.event) && !secretExempt) return undefined;
    const event = this.toAgentSourceContextEvent(context.event);
    const occasion = this.kernel.occasionScope.resolve(this.binding).occasion;
    const inScope = (candidate: MemoryEvent) => {
      if (eventMemoryExcluded(candidate)) return false;
      if (isToolObservationEvent(candidate) && !isPromotedToolObservation(candidate)) return false;
      if (!secretExempt && eventHoldsSecretMark(candidate)) return false;
      if (occasion !== 'private' && !occasionDecisionFor(this.kernel, occasion, {
        projectId: candidate.projectId,
        text: this.eventText(candidate),
        events: occasionChainEvents(this.kernel, candidate.eventId),
      }).allowed) return false;
      if (!secretExempt && eventHoldsLifeSensitivityMark(candidate)) return false;
      return !scope || (isAgentRawEvent(candidate, scope.agentId) && this.isRawEventInRecallScope(candidate, scope, scope.intent));
    };
    const normalized = normalizeSourceContextWindow(context.event, context.before.filter(inScope), context.after.filter(inScope), {
      before: beforeCount,
      after: afterCount,
    });
    return {
      event,
      before: normalized.before.map((item) => this.toAgentSourceContextEvent(item)),
      after: normalized.after.map((item) => this.toAgentSourceContextEvent(item)),
      parent: context.parent && inScope(context.parent) ? this.toAgentSourceContextEvent(context.parent) : undefined,
      children: context.children.filter(inScope).map((item) => this.toAgentSourceContextEvent(item)),
      window: normalized.window,
      locator: {
        eventId: event.eventId,
        globalSeq: event.globalSeq,
        projectId: event.projectId,
        command: `cogmem memory show --event ${cliArg(event.eventId)}${event.projectId ? ` --project ${cliArg(event.projectId)}` : ''} --before 2 --after 2 --json`,
        contextCommand: `cogmem memory show --event ${cliArg(event.eventId)}${event.projectId ? ` --project ${cliArg(event.projectId)}` : ''} --before 3 --after 3 --json`,
        threadId: event.threadId,
        sessionId: event.sessionId,
        localDate: event.localDate,
      },
    };
  }
  private toAgentSourceContextEvent(event: MemoryEvent): AgentRecallSourceContextEvent {
    const text = this.eventText(event);
    return {
      eventId: event.eventId,
      globalSeq: event.globalSeq,
      label: memoryEventLabel(event),
      role: event.role,
      rawEventType: event.rawEventType,
      eventType: event.eventType,
      projectId: event.projectId,
      workspaceId: event.workspaceId,
      threadId: event.threadId,
      sessionId: event.sessionId,
      turnId: event.turnId,
      threadSeq: event.threadSeq,
      turnSeq: event.turnSeq,
      eventOrdinal: event.eventOrdinal,
      occurredAt: event.occurredAt,
      localDate: event.localDate,
      charRange: memoryEventCharRange(event),
      sourceRange: memoryEventSourceRange(event),
      textLength: text.length,
      text,
    };
  }
  private toAgentSourceAnchorFromContextEvent(event: AgentRecallSourceContextEvent): AgentRecallSourceAnchor {
    return {
      eventId: event.eventId,
      threadId: event.threadId,
      sessionId: event.sessionId,
      turnId: event.turnId,
      role: event.role,
      localDate: event.localDate,
      occurredAt: event.occurredAt,
      threadSeq: event.threadSeq,
      turnSeq: event.turnSeq,
      eventOrdinal: event.eventOrdinal,
    };
  }
  private toAgentSourceAnchor(event: MemoryEvent): AgentRecallSourceAnchor {
    return {
      eventId: event.eventId,
      threadId: event.threadId,
      sessionId: event.sessionId,
      turnId: event.turnId,
      role: event.role,
      localDate: event.localDate,
      occurredAt: event.occurredAt,
      threadSeq: event.threadSeq,
      turnSeq: event.turnSeq,
      eventOrdinal: event.eventOrdinal,
      parentEventId: event.parentEventId,
      prevEventId: event.prevEventId,
      nextEventId: event.nextEventId,
      causalityType: event.causalityType,
      orderingConfidence: event.orderingConfidence,
    };
  }
  private eventText(event: MemoryEvent): string {
    return occasionEventText(event);
  }
}
function normalizeQueryText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\u3000]+/gu, '');
}
