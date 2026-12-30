import type Database from 'bun:sqlite';
import type { EventStore } from '../store/EventStore.js';
import { MemoryAtlasStore } from '../store/MemoryAtlasStore.js';
import { eventTextForMemory } from '../episode/CogmemBlockStripper.js';
import type { MemoryEvent } from '../types/index.js';
import { EpisodeTitleGenerator } from './EpisodeTitleGenerator.js';
import { extractEntityCues, freeCorrectionRemovedLabels, inferActionKinds, normalizeEntityCueId } from '../utils/EntityCueExtractor.js';
import { DEFAULT_TAXONOMY, type MemoryTaxonomy } from '../config/MemoryTaxonomy.js';
import { localDateFor } from '../utils/LocalDateContext.js';
import { eventHoldsSecretMark } from '../security/SecretMarks.js';
import { eventHoldsLifeSensitivityMark } from '../security/LifeSensitivity.js';
import { readStructuredRecords, type StructuredExtractionRecord } from '../engine/StructuredExtractionStore.js';
import {
  invalidateMemoryEdgeSupportIds,
  mergeMemoryEdge,
  reduceMemoryEdges,
} from '../binding/MemoryEdgeMerge.js';
interface EpisodeRow {
  episode_id: string;
  project_id: string;
  session_id?: string | null;
  conversation_thread_id?: string | null;
  topic_path?: string | null;
  episode_type?: string | null;
  status: string;
  importance: number;
  summary?: string | null;
  start_event_id?: string | null;
  end_event_id?: string | null;
  event_count: number;
  started_at: number;
  updated_at: number;
}
interface FacetTarget {
  type: string;
  id: string;
  nodeId: string;
  label: string;
  relation: string;
  confidence: number;
}
interface EpisodeProjection {
  row: EpisodeRow;
  eventIds: string[];
  events: MemoryEvent[];
  issueHints: string[];
  topicHints: string[];
  localDate?: string;
}
export interface GraphCuratorResult {
  episodeCount: number;
  facetNodeCount: number;
  facetEdgeCount: number;
  reviewNeeded: number;
}
const FACET_EDGE_RELATIONS = new Set([
  'OCCURRED_ON',
  'OCCURRED_IN',
  'ABOUT_TOPIC',
  'PART_OF_ISSUE',
  'INVOLVES_ENTITY',
  'IN_SESSION',
  'IN_THREAD',
  'HAS_EVIDENCE',
  'HAS_MEMORY_KIND',
  'HAS_ACTION_KIND',
  'SAME_ISSUE',
  'FOLLOWS_UP',
  'REFINES',
  'CORRECTS',
  'CONTRADICTS',
  'SUPERSEDES',
  'RELATED_TO',
  'LOCATED_AT',
]);
const PLACE_PATTERNS = [
  /在\s*([^\s，。；、,.;!?！？]{1,12}?(?:区|县|市|镇|办公室|会议室|门店|总部|现场|车站|地铁站|火车站|机场|酒店|饭店|餐厅|咖啡馆|咖啡店|公园|商场|医院|学校|公司|大楼|广场|体育馆|健身房|图书馆|超市|工作室|宿舍|实验室))/gu,
  /(?:在\s*|\b(?:at|in)\s+)(?:the\s+)?([A-Z][\w'-]*(?:\s+(?!(?:and|or|but|while|when|because|so|that|to|for|with|we|i|they|it|he|she|would|could|should|might|may|must|will|can|be|is|are|was|were|do|does|did|have|has|had|seems|looks|sounds|yesterday|today|tomorrow|tonight|last|next|this|week|month|morning|afternoon|evening|here|there)\b)[A-Za-z][\w'-]*){0,2})/gu,
];
const PLACE_NEGATION_PREFIX = /(?:没|未|不|别|莫|勿|没有|并未|从未|未曾|不在|没在|没去|不去|不会|不可能|不用|不要|差点|本来|原本)[^，。；、,.;!?！？]{0,8}$/u;
const PLACE_HYPOTHETICAL_PREFIX = /(?:如果|假如|假设|要是|倘若|万一|若是|设想|想象|希望|想去|打算去|计划去|准备去|可能会|也许会|做梦|梦到)[^，。；、,.;!?！？]{0,12}$/u;
const PLACE_REPORTED_PREFIX = /(?:他说|她说|他们说|朋友说|同事说|听说|据说|转述|别人说)[^，。；、,.;!?！？]{0,12}$/u;
const PLACE_EN_HYPOTHETICAL_PREFIX = /\b(?:if|suppose|supposing|maybe|perhaps|wish|hope|wonder)\b[^,.;!?]{0,24}$/iu;
const PLACE_EN_REPORTED_PREFIX = /(?:\b(?:he|she|they|someone|friend|colleague)\b|(?:he|she|they|someone)'s)[^,.;!?]{0,24}$/iu;
const PLACE_EN_HYPOTHETICAL_SUFFIX = /^[^,.;!?]{0,24}\b(?:would|could|might|should)\b/iu;
const PLACE_OTHER_LOCATION = /(?:[，,；;]|但|而是|而)\s*(?:我|他|她|他们)?\s*(?:改在|改到|换到|搬到|转到|在|到|去|回)\s*[\p{L}\p{N}]{1,12}/u;
const PLACE_EN_NEGATION_PREFIX = /(?:\b(?:not|never|no\s+longer|cannot)\b|\b[a-z]+n['’]t\b)(?:[ \t]+(?:actually|really|even|just|ever|necessarily|currently|still|anymore|be|been|being))*[ \t]*$/iu;
const PLACE_CORRECTION_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
interface PlaceSuppressionRange { from: number; to: number; sourceEventId?: string }
interface PlaceSuppressedEntry { key: string; at: number }
interface PlaceSuppressionCacheEntry { candidatePayloads: Map<string, string>; suppressions: Map<string, PlaceSuppressionRange[]>; fingerprint?: string }
function localDateShift(at: number, timeZone: string, deltaDays: number): string {
  const day = localDateFor(at, timeZone);
  if (deltaDays === 0) return day;
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + deltaDays)).toISOString().slice(0, 10);
}
function zonedStartOfDay(date: string, timeZone: string): number {
  const [year, month, day] = date.split('-').map(Number);
  const base = Date.UTC(year!, month! - 1, day!, 0, 0, 0);
  const format = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  let target = base;
  for (let step = 0; step < 3; step += 1) {
    const parts = Object.fromEntries(format.formatToParts(new Date(target)).map((part) => [part.type, part.value]));
    const seen = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
    const delta = base - seen;
    if (delta === 0) break;
    target += delta;
  }
  return target;
}
function localDayRange(date: string, timeZone: string): PlaceSuppressionRange {
  const from = zonedStartOfDay(date, timeZone);
  const [year, month, day] = date.split('-').map(Number);
  const next = new Date(Date.UTC(year!, month! - 1, day! + 1)).toISOString().slice(0, 10);
  return { from, to: zonedStartOfDay(next, timeZone) - 1 };
}
function placeCorrectionRange(text: string, at: number, timeZone: string): PlaceSuppressionRange {
  const days = /(\d+)\s*(?:天|日)\s*前/u.exec(text) ?? /(\d+)\s+days?\s+ago/iu.exec(text);
  if (days) return localDayRange(localDateShift(at, timeZone, -Number(days[1])), timeZone);
  if (/前天|一昨日/u.test(text)) return localDayRange(localDateShift(at, timeZone, -2), timeZone);
  if (/昨天|昨日|\byesterday\b/iu.test(text)) return localDayRange(localDateShift(at, timeZone, -1), timeZone);
  const weeksBack = /先々週|上上周|上上星期|上上礼拜|\btwo\s+weeks\s+ago\b/iu.test(text) ? 2 : /上周|上星期|上礼拜|先週|\blast\s+week\b/iu.test(text) ? 1 : 0;
  if (weeksBack > 0) {
    const [year, month, day] = localDateFor(at, timeZone).split('-').map(Number);
    const localDay = Date.UTC(year!, month! - 1, day!);
    const monday = localDay - ((new Date(localDay).getUTCDay() + 6) % 7) * DAY_MS;
    const start = monday - weeksBack * 7 * DAY_MS;
    return { from: zonedStartOfDay(new Date(start).toISOString().slice(0, 10), timeZone), to: zonedStartOfDay(new Date(start + 7 * DAY_MS).toISOString().slice(0, 10), timeZone) - 1 };
  }
  return { from: at - PLACE_CORRECTION_WINDOW_MS, to: at };
}
function placeEventInactive(event: MemoryEvent): boolean {
  const meta = (event.payload as { metadata?: Record<string, unknown> } | undefined)?.metadata;
  return meta?.memoryExcluded === true || meta?.superseded === true || ['superseded', 'expired', 'archived', 'cancelled', 'revoked'].includes(String(meta?.status ?? '').toLowerCase());
}
function placeKey(place: string): string {
  return place.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '');
}
export function placeMentions(text: string): { added: string[]; removed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  const scan = text.replace(/(?<![出发实存体表保展闪浮涌呈显再现露突叠加重交层])现在/gu, '  ');
  for (const pattern of PLACE_PATTERNS) {
    for (const match of scan.matchAll(pattern)) {
      const start = match.index ?? 0;
      const end = start + (match[0]?.length ?? 0);
      if (ranges.some((range) => start < range.end && end > range.start)) continue;
      const place = match[1]?.trim().replace(/[，。；、,.;:!?！？]+$/u, '') ?? '';
      if (place.length < 2) continue;
      if (place.includes('而')) continue;
      if (/(?:开了|開店|有一家|一家|叫做?|名为|经营|卖|制作)/u.test(place)) continue;
      ranges.push({ start, end });
      const clauseStart = Math.max(...['。', '！', '？', '；', ';', '!', '?'].map((mark) => scan.lastIndexOf(mark, start - 1) + 1), 0);
      const prefix = scan.slice(clauseStart, start);
      const suffix = scan.slice(end, end + 36);
      if (PLACE_HYPOTHETICAL_PREFIX.test(prefix) || PLACE_REPORTED_PREFIX.test(prefix) || PLACE_EN_HYPOTHETICAL_PREFIX.test(prefix) || PLACE_EN_REPORTED_PREFIX.test(prefix) || PLACE_EN_HYPOTHETICAL_SUFFIX.test(suffix)) continue;
      if (PLACE_NEGATION_PREFIX.test(prefix) || PLACE_EN_NEGATION_PREFIX.test(prefix)) { removed.push(place); continue; }
      added.push(place);
    }
  }
  if (/(?:不是|并非|并不是|不在)/u.test(scan)) {
    const correctionPattern = /(?:并不是|并非(?:是)?|不是|不在|而是|，是|,是|改在|改到|改为|改成|换到|搬到|移到|转到|回到|是在|\s是)\s*(?:在|去|到)?\s*([^\s，。；、,.;!?！？而]{0,12}?(?:区|县|市|镇|办公室|会议室|门店|总部|现场|车站|地铁站|火车站|机场|酒店|饭店|餐厅|咖啡馆|咖啡店|公园|商场|医院|学校|公司|大楼|广场|体育馆|健身房|图书馆|超市|工作室|宿舍|实验室))/gu;
    for (const match of scan.matchAll(correctionPattern)) {
      const start = match.index ?? 0;
      const end = start + (match[0]?.length ?? 0);
      const clauseStart = Math.max(...['。', '！', '？', '；', ';', '!', '?'].map((mark) => scan.lastIndexOf(mark, start - 1) + 1), 0);
      const prefix = scan.slice(clauseStart, start);
      const suffix = scan.slice(end, end + 36);
      if (/(?:如果|假如|假设|要是|倘若|万一|若是|设想|想象|希望|想去|打算去|计划去|准备去|可能会|也许会|做梦|梦到)/u.test(prefix) || /(?:他说|她说|他们说|朋友说|同事说|听说|据说|转述|别人说)/u.test(prefix) || PLACE_EN_HYPOTHETICAL_PREFIX.test(prefix) || PLACE_EN_REPORTED_PREFIX.test(prefix) || PLACE_EN_HYPOTHETICAL_SUFFIX.test(suffix)) continue;
      const place = (match[1]?.trim().replace(/[，。；、,.;:!?！？]+$/u, '') ?? '').replace(/^(?:在|去|到)/u, '');
      if (place.length < 2) continue;
      if (/(?:开了|開店|有一家|一家|叫做?|名为|经营|卖|制作)/u.test(place)) continue;
      if (/^(?:不是|并非|并不是|不在)/u.test(match[0])) removed.push(place);
      else added.push(place);
    }
  }
  const removedSet = new Set(removed);
  return { added: [...new Set(added)].filter((place) => !removedSet.has(place)), removed: [...removedSet] };
}
export class GraphCurator {
  private readonly titleGenerator: EpisodeTitleGenerator;
  private placeSuppressedAt = new Map<string, PlaceSuppressionRange[]>();
  private placeSuppressionCache = new Map<string, PlaceSuppressionCacheEntry>();
  private placeSuppressedEpisodes = new Map<string, Map<string, PlaceSuppressedEntry[]>>(); private freeRemoved = new Map<string, Set<string>>();
  private placeSuppressedThisRun = new Map<string, PlaceSuppressedEntry[]>();
  private structuredRecords: StructuredExtractionRecord[] = [];
  constructor(
    private readonly db: Database,
    private readonly eventStore: EventStore,
    private readonly atlasStore: MemoryAtlasStore,
    private readonly taxonomy: MemoryTaxonomy = DEFAULT_TAXONOMY,
  ) {
    this.titleGenerator = new EpisodeTitleGenerator(taxonomy);
  }
  rebuild(projectId: string, now = Date.now()): GraphCuratorResult {
    this.placeSuppressedAt = this.placeSuppressions(projectId, true); this.freeRemoved.set(projectId, this.freeRemovedFor(projectId));
    this.structuredRecords = readStructuredRecords(this.db, projectId).filter((record) => record.attached && (record.kind === 'entity' || record.kind === 'location'));
    this.placeSuppressedThisRun = new Map();
    const staleEdgeIds = this.deleteFacetEdges(projectId, now);
    const rows = this.db.prepare(`
      SELECT episode_id,project_id,session_id,conversation_thread_id,topic_path,episode_type,status,
        importance,summary,start_event_id,end_event_id,event_count,started_at,updated_at
      FROM memory_episodes
      WHERE project_id=?
        AND COALESCE(event_count,0)>0
        AND status NOT IN ('archived','rejected','merged','invalidated')
      ORDER BY started_at ASC, episode_id ASC
    `).all(projectId) as EpisodeRow[];
    const projections: EpisodeProjection[] = [];
    let facetNodeCount = 0;
    let facetEdgeCount = 0;
    let reviewNeeded = 0;
    for (const row of rows) {
      const eventIds = this.episodeEventIds(row.episode_id);
      const allEvents = eventIds.map((eventId) => this.eventStore.getEvent(eventId)).filter((event): event is MemoryEvent => Boolean(event)); const events = allEvents.filter((event) => !placeEventInactive(event));
      const privateEvents = events.filter((event) => eventHoldsSecretMark(event) || eventHoldsLifeSensitivityMark(event));
      if (privateEvents.length > 0) {
        this.dropEpisodeDocs(projectId, row.episode_id, privateEvents.map((event) => event.eventId));
        continue;
      }
      const title = this.titleGenerator.generate({
        episodeId: row.episode_id,
        summary: events.length === allEvents.length ? row.summary : '',
        topicPath: row.topic_path,
        episodeType: row.episode_type,
        startedAt: row.started_at,
        events,
      });
      const evidenceEventIds = Array.from(new Set([...title.sourceEventIds, ...events.map((event) => event.eventId)])).slice(0, 30);
      if (title.reviewNeeded) reviewNeeded += 1;
      this.atlasStore.upsertDocument({
        id: `episode:${row.episode_id}`,
        projectId,
        nodeType: 'episode',
        sourceId: row.episode_id,
        label: title.displayTitle,
        summary: title.oneLineSummary,
        topicPath: row.topic_path || undefined,
        confidence: Math.max(0.01, Math.min(1, Number(row.importance || 0.5))),
        supportCount: Math.max(1, Number(row.event_count || evidenceEventIds.length || 1)),
        status: row.status,
        occurredAt: row.started_at,
        evidenceEventIds,
        metadata: {
          originalSummary: events.length === allEvents.length ? (row.summary || undefined) : undefined,
          displayTitle: title.displayTitle,
          titleConfidence: title.confidence,
          topicHints: title.topicHints,
          issueHints: title.issueHints,
          eventKind: title.eventKind,
          userIntent: title.userIntent,
          localDate: title.localDate,
          reviewNeeded: title.reviewNeeded,
          generatorTrace: title.generatorTrace,
          episodeType: row.episode_type,
          sessionId: row.session_id || undefined,
          threadId: row.conversation_thread_id || undefined,
          canonicalId: `episode:${row.episode_id}`,
        },
        updatedAt: now,
      });
      for (const event of events.slice(0, 30)) {
        this.upsertRawEventNode(projectId, event, now);
      }
      const projection: EpisodeProjection = {
        row,
        eventIds: events.map((event) => event.eventId),
        events,
        issueHints: title.issueHints,
        topicHints: title.topicHints,
        localDate: title.localDate,
      };
      projections.push(projection);
      const targets = this.facetTargetsFor(projection);
      for (const target of targets) {
        this.upsertFacetNode(projectId, target, projection, now);
        facetNodeCount += 1;
        this.upsertEdge({
          projectId,
          sourceType: 'episode',
          sourceId: row.episode_id,
          relationType: target.relation,
          targetType: target.type,
          targetId: target.id,
          confidence: target.confidence,
          evidenceEventIds,
          status: 'active',
          sourceAuthority: 'atlas_curator',
          validFrom: row.started_at,
          now,
        });
        facetEdgeCount += 1;
      }
    }
    facetEdgeCount += this.projectEpisodeRelations(projectId, projections, now);
    this.placeSuppressedEpisodes.set(projectId, this.placeSuppressedThisRun);
    reduceMemoryEdges(this.db, staleEdgeIds, now);
    return { episodeCount: rows.length, facetNodeCount, facetEdgeCount, reviewNeeded };
  }
  rebuildEpisodes(projectId: string, episodeIds: string[], now = Date.now()): GraphCuratorResult {
    this.structuredRecords = readStructuredRecords(this.db, projectId).filter((record) => record.attached && (record.kind === 'entity' || record.kind === 'location'));
    this.placeSuppressedAt = this.placeSuppressions(projectId); this.freeRemoved.set(projectId, this.freeRemovedFor(projectId));
    const boundedSet = new Set(Array.from(new Set(episodeIds.filter(Boolean))));
    const freeRemoved = this.freeRemoved.get(projectId);
    if (freeRemoved?.size) {
      const rows = this.db.prepare(`
        SELECT DISTINCT e.source_id AS episode_id, e.target_type, e.target_id
        FROM memory_edges e
        WHERE e.project_id=? AND e.source_type='episode'
          AND e.relation_type IN ('INVOLVES_ENTITY','ABOUT_TOPIC')
          AND e.status IN ('active','weak')
      `).all(projectId) as Array<{ episode_id: string; target_type: string; target_id: string }>;
      const topicPrefix = `PROJECT/${projectId}/`;
      for (const row of rows) {
        const key = row.target_type === 'entity' && row.target_id.startsWith('facet:')
          ? normalizeEntityCueId(row.target_id.slice('facet:'.length))
          : row.target_type === 'topic' && row.target_id.startsWith(topicPrefix)
            ? normalizeEntityCueId(row.target_id.slice(topicPrefix.length))
            : '';
        if (key && freeRemoved.has(key)) boundedSet.add(row.episode_id);
      }
    }
    const carried: Map<string, PlaceSuppressedEntry[]> = new Map();
    const previous = this.placeSuppressedEpisodes.get(projectId);
    if (previous) {
      for (const [episodeId, entries] of previous) {
        const still = entries.filter((entry) => this.placeSuppressedAt.get(entry.key)?.some((range) => entry.at >= range.from && entry.at <= range.to));
        if (still.length === entries.length) carried.set(episodeId, still.map((entry) => ({ ...entry })));
        else boundedSet.add(episodeId);
      }
    }
    if (this.placeSuppressedAt.size > 0) {
      const affected = this.db.prepare(`
        SELECT e.source_id AS episode_id, e.target_id, ev.occurred_at AS occurred_at
        FROM memory_edges e
        JOIN memory_episode_events ee ON ee.episode_id = e.source_id
        JOIN memory_events ev ON ev.event_id = ee.event_id
        WHERE e.project_id=? AND e.source_type='episode' AND e.relation_type='LOCATED_AT'
          AND e.status IN ('active', 'weak')
      `).all(projectId) as Array<{ episode_id: string; target_id: string; occurred_at: number }>;
      for (const row of affected) {
        const key = String(row.target_id).startsWith(`${projectId}:`) ? String(row.target_id).slice(projectId.length + 1) : placeKey(String(row.target_id));
        const ranges = this.placeSuppressedAt.get(key);
        const at = Number(row.occurred_at);
        if (!ranges?.some((range) => at >= range.from && at <= range.to)) continue;
        boundedSet.add(row.episode_id);
        const entries = carried.get(row.episode_id) ?? [];
        if (!entries.some((entry) => entry.key === key && entry.at === at)) entries.push({ key, at });
        carried.set(row.episode_id, entries);
      }
    }
    this.placeSuppressedThisRun = carried;
    const bounded = Array.from(boundedSet);
    if (!bounded.length) {
      this.placeSuppressedEpisodes.set(projectId, carried);
      return { episodeCount: 0, facetNodeCount: 0, facetEdgeCount: 0, reviewNeeded: 0 };
    }
    const staleEdgeIds = this.deleteFacetEdgesForEpisodes(projectId, bounded, now);
    const rows: EpisodeRow[] = [];
    for (let start = 0; start < bounded.length; start += 100) {
      const chunk = bounded.slice(start, start + 100);
      rows.push(...this.db.prepare(`
        SELECT episode_id,project_id,session_id,conversation_thread_id,topic_path,episode_type,status,
          importance,summary,start_event_id,end_event_id,event_count,started_at,updated_at
        FROM memory_episodes
        WHERE project_id=? AND episode_id IN (${chunk.map(() => '?').join(',')})
          AND COALESCE(event_count,0)>0
          AND status NOT IN ('archived','rejected','merged','invalidated')
      `).all(projectId, ...chunk) as EpisodeRow[]);
    }
    rows.sort((left, right) => left.started_at - right.started_at || left.episode_id.localeCompare(right.episode_id));
    let facetNodeCount = 0;
    let facetEdgeCount = 0;
    let reviewNeeded = 0;
    for (const row of rows) {
      const projection = this.projectEpisode(row, projectId, now);
      facetNodeCount += projection.facetNodeCount;
      facetEdgeCount += projection.facetEdgeCount;
      reviewNeeded += projection.reviewNeeded;
    }
    this.placeSuppressedEpisodes.set(projectId, this.placeSuppressedThisRun);
    reduceMemoryEdges(this.db, staleEdgeIds, now);
    return { episodeCount: rows.length, facetNodeCount, facetEdgeCount, reviewNeeded };
  }
  private projectEpisode(row: EpisodeRow, projectId: string, now: number): { projection?: EpisodeProjection; facetNodeCount: number; facetEdgeCount: number; reviewNeeded: number } {
    const eventIds = this.episodeEventIds(row.episode_id);
    const allEvents = eventIds.map((eventId) => this.eventStore.getEvent(eventId)).filter((event): event is MemoryEvent => Boolean(event)); const events = allEvents.filter((event) => !placeEventInactive(event));
    const privateEvents = events.filter((event) => eventHoldsSecretMark(event) || eventHoldsLifeSensitivityMark(event));
    if (privateEvents.length > 0) {
      this.dropEpisodeDocs(projectId, row.episode_id, privateEvents.map((event) => event.eventId));
      return { facetNodeCount: 0, facetEdgeCount: 0, reviewNeeded: 0 };
    }
    const title = this.titleGenerator.generate({
      episodeId: row.episode_id,
      summary: events.length === allEvents.length ? row.summary : '',
      topicPath: row.topic_path,
      episodeType: row.episode_type,
      startedAt: row.started_at,
      events,
    });
    const evidenceEventIds = Array.from(new Set([...title.sourceEventIds, ...events.map((event) => event.eventId)])).slice(0, 30);
    this.atlasStore.upsertDocument({
      id: `episode:${row.episode_id}`,
      projectId,
      nodeType: 'episode',
      sourceId: row.episode_id,
      label: title.displayTitle,
      summary: title.oneLineSummary,
      topicPath: row.topic_path || undefined,
      confidence: Math.max(0.01, Math.min(1, Number(row.importance || 0.5))),
      supportCount: Math.max(1, Number(row.event_count || evidenceEventIds.length || 1)),
      status: row.status,
      occurredAt: row.started_at,
      evidenceEventIds,
      metadata: {
        originalSummary: events.length === allEvents.length ? (row.summary || undefined) : undefined,
        displayTitle: title.displayTitle,
        titleConfidence: title.confidence,
        topicHints: title.topicHints,
        issueHints: title.issueHints,
        eventKind: title.eventKind,
        userIntent: title.userIntent,
        localDate: title.localDate,
        reviewNeeded: title.reviewNeeded,
        generatorTrace: title.generatorTrace,
        episodeType: row.episode_type,
        sessionId: row.session_id || undefined,
        threadId: row.conversation_thread_id || undefined,
        canonicalId: `episode:${row.episode_id}`,
      },
      updatedAt: now,
    });
    for (const event of events.slice(0, 30)) this.upsertRawEventNode(projectId, event, now);
    const projection: EpisodeProjection = { row, eventIds: events.map((event) => event.eventId), events, issueHints: title.issueHints, topicHints: title.topicHints, localDate: title.localDate };
    let facetNodeCount = 0;
    let facetEdgeCount = 0;
    for (const target of this.facetTargetsFor(projection)) {
      this.upsertFacetNode(projectId, target, projection, now);
      facetNodeCount += 1;
      this.upsertEdge({
        projectId,
        sourceType: 'episode',
        sourceId: row.episode_id,
        relationType: target.relation,
        targetType: target.type,
        targetId: target.id,
        confidence: target.confidence,
        evidenceEventIds,
        status: 'active',
        sourceAuthority: 'atlas_curator',
        validFrom: row.started_at,
        now,
      });
      facetEdgeCount += 1;
    }
    return { projection, facetNodeCount, facetEdgeCount, reviewNeeded: title.reviewNeeded ? 1 : 0 };
  }
  private episodeEventIds(episodeId: string): string[] {
    const rows = this.db.prepare(`SELECT event_id FROM memory_episode_events WHERE episode_id=? ORDER BY position ASC`).all(episodeId) as Array<{ event_id: string }>;
    return rows.map((row) => row.event_id).filter(Boolean);
  }
  private facetTargetsFor(projection: EpisodeProjection): FacetTarget[] {
    const targets: FacetTarget[] = [];
    const date = projection.localDate ?? dateFromTimestamp(projection.row.started_at, this.eventStore.getProjectTimeZone());
    if (date) {
      const [year, month] = [date.slice(0, 4), date.slice(0, 7)];
      targets.push({ type: 'time', id: date, nodeId: `time:${projection.row.project_id}:${date}`, label: date, relation: 'OCCURRED_ON', confidence: 1 });
      targets.push({ type: 'time', id: month, nodeId: `time:${projection.row.project_id}:${month}`, label: month, relation: 'OCCURRED_IN', confidence: 1 });
      targets.push({ type: 'time', id: year, nodeId: `time:${projection.row.project_id}:${year}`, label: year, relation: 'OCCURRED_IN', confidence: 1 });
    }
    for (const topicHint of normalizedHints(projection.topicHints)) { if (this.freeRemoved.get(projection.row.project_id)?.has(normalizeEntityCueId(topicHint))) continue;
      const topicPath = `PROJECT/${projection.row.project_id}/${topicHint}`;
      targets.push({ type: 'topic', id: topicPath, nodeId: `topic:${projection.row.project_id}:${topicPath}`, label: topicLabel(topicHint), relation: 'ABOUT_TOPIC', confidence: 0.86 });
    }
    if (projection.row.topic_path) {
      targets.push({ type: 'topic', id: projection.row.topic_path, nodeId: `topic:${projection.row.project_id}:${projection.row.topic_path}`, label: projection.row.topic_path, relation: 'ABOUT_TOPIC', confidence: 0.72 });
    }
    if (this.structuredRecords.length > 0) {
      const evidence = new Set(projection.eventIds);
      for (const record of this.structuredRecords) {
        if (!record.evidenceEventIds.some((eventId) => evidence.has(eventId))) continue;
        if (record.kind === 'location') {
          const id = placeKey(record.value);
          if (!id) continue;
          const scopedId = `${projection.row.project_id}:${id}`;
          targets.push({ type: 'location', id: scopedId, nodeId: `location:${scopedId}`, label: record.value.trim(), relation: 'LOCATED_AT', confidence: record.confidence });
        } else {
          const entityId = normalizeEntityCueId(record.value);
          if (!entityId) continue;
          targets.push({ type: 'entity', id: `facet:${entityId}`, nodeId: `entity:${projection.row.project_id}:facet:${entityId}`, label: record.value.trim(), relation: 'INVOLVES_ENTITY', confidence: record.confidence });
        }
      }
    } else {
      for (const place of this.placeHintsFor(projection)) {
        const placeId = placeKey(place);
        if (!placeId) continue;
        const scopedId = `${projection.row.project_id}:${placeId}`;
        targets.push({ type: 'location', id: scopedId, nodeId: `location:${scopedId}`, label: place.trim(), relation: 'LOCATED_AT', confidence: 0.6 });
      }
    }
    for (const issueHint of normalizedHints(projection.issueHints)) {
      targets.push({ type: 'issue', id: issueHint, nodeId: `issue:${projection.row.project_id}:${issueHint}`, label: issueLabel(issueHint), relation: 'PART_OF_ISSUE', confidence: 0.9 });
    }
    if (this.structuredRecords.length === 0) {
      for (const entity of this.entityHintsFor(projection)) {
        const entityId = normalizeEntityCueId(entity);
        if (!entityId) continue;
        targets.push({ type: 'entity', id: `facet:${entityId}`, nodeId: `entity:${projection.row.project_id}:facet:${entityId}`, label: entity, relation: 'INVOLVES_ENTITY', confidence: 0.78 });
      }
    }
    if (projection.row.session_id) {
      targets.push({ type: 'session', id: projection.row.session_id, nodeId: `session:${projection.row.project_id}:${projection.row.session_id}`, label: `Session ${projection.row.session_id}`, relation: 'IN_SESSION', confidence: 1 });
    }
    if (projection.row.conversation_thread_id) {
      targets.push({ type: 'thread', id: projection.row.conversation_thread_id, nodeId: `thread:${projection.row.project_id}:${projection.row.conversation_thread_id}`, label: `Thread ${projection.row.conversation_thread_id}`, relation: 'IN_THREAD', confidence: 1 });
    }
    const memoryKind = normalizeKind(projection.issueHints[0] ? issueKind(projection.issueHints[0]) : projection.row.episode_type || 'discussion');
    targets.push({ type: 'memoryKind', id: memoryKind, nodeId: `memoryKind:${projection.row.project_id}:${memoryKind}`, label: memoryKind, relation: 'HAS_MEMORY_KIND', confidence: 0.75 });
    for (const actionKind of actionKindsFor(projection, this.taxonomy)) {
      targets.push({ type: 'actionKind', id: actionKind, nodeId: `actionKind:${projection.row.project_id}:${actionKind}`, label: actionKind, relation: 'HAS_ACTION_KIND', confidence: 0.7 });
    }
    for (const eventId of projection.eventIds.slice(0, 30)) {
      targets.push({ type: 'raw_event', id: eventId, nodeId: `raw_event:${eventId}`, label: eventId, relation: 'HAS_EVIDENCE', confidence: 1 });
    }
    return dedupeTargets(targets);
  }
  private upsertFacetNode(projectId: string, target: FacetTarget, projection: EpisodeProjection, now: number): void {
    if (target.type === 'raw_event') return;
    this.atlasStore.upsertDocument({
      id: target.nodeId,
      projectId,
      nodeType: target.type as any,
      sourceId: target.id,
      label: target.label,
      summary: facetSummary(target),
      topicPath: target.type === 'topic' ? target.id : undefined,
      confidence: target.confidence,
      supportCount: 1,
      status: 'active',
      occurredAt: target.type === 'time' ? projection.row.started_at : undefined,
      evidenceEventIds: projection.eventIds.slice(0, 20),
      metadata: {
        projection: 'memory_atlas.facets.v1',
        facetType: target.type,
        facetValue: target.id,
      },
      updatedAt: now,
    });
  }
  private dropEpisodeDocs(projectId: string, episodeId: string, eventIds: readonly string[]): void {
    for (const id of [`episode:${episodeId}`, ...eventIds.map((eventId) => `raw_event:${eventId}`)]) {
      this.db.prepare('DELETE FROM memory_atlas_fts WHERE node_id=?').run(id);
      this.db.prepare('DELETE FROM memory_atlas_documents WHERE project_id=? AND node_id=?').run(projectId, id);
    }
  }
  private upsertRawEventNode(projectId: string, event: MemoryEvent, now: number): void {
    const text = eventTextForMemory(event);
    this.atlasStore.upsertDocument({
      id: `raw_event:${event.eventId}`,
      projectId,
      nodeType: 'raw_event',
      sourceId: event.eventId,
      label: `${event.role || 'event'} ${event.localDate ?? localDateFor(event.occurredAt, this.eventStore.getProjectTimeZone())}`,
      summary: text.slice(0, 220),
      confidence: 1,
      supportCount: 1,
      status: 'active',
      occurredAt: event.occurredAt,
      evidenceEventIds: [event.eventId],
      metadata: { projection: 'memory_atlas.facets.v1', role: event.role, localDate: event.localDate },
      updatedAt: now,
    });
  }
  private projectEpisodeRelations(projectId: string, projections: EpisodeProjection[], now: number): number {
    let count = 0;
    const seen = new Set<string>();
    for (const bucket of bucketByHint(projections, (projection) => projection.issueHints)) {
      const sorted = bucket.slice().sort((left, right) => left.row.started_at - right.row.started_at);
      for (let index = 1; index < sorted.length; index += 1) {
        const older = sorted[index - 1]!;
        const newer = sorted[index]!;
        const sameIssueKey = relationKey(older, newer, 'SAME_ISSUE');
        if (!seen.has(sameIssueKey)) {
          this.upsertEpisodeRelation(projectId, older, newer, 'SAME_ISSUE', 0.8, now);
          seen.add(sameIssueKey);
          count += 1;
        }
        const followsKey = relationKey(newer, older, 'FOLLOWS_UP');
        if (!seen.has(followsKey)) {
          this.upsertEpisodeRelation(projectId, newer, older, 'FOLLOWS_UP', 0.76, now);
          seen.add(followsKey);
          count += 1;
        }
      }
    }
    for (const bucket of bucketByHint(projections, (projection) => projection.topicHints)) {
      const sorted = bucket.slice().sort((left, right) => left.row.started_at - right.row.started_at);
      for (let index = 1; index < sorted.length; index += 1) {
        const older = sorted[index - 1]!;
        const newer = sorted[index]!;
        if (intersection(older.issueHints, newer.issueHints).length) continue;
        const key = relationKey(older, newer, 'RELATED_TO');
        if (seen.has(key)) continue;
        this.upsertEpisodeRelation(projectId, older, newer, 'RELATED_TO', 0.45, now, 'weak');
        seen.add(key);
        count += 1;
      }
    }
    return count;
  }
  private upsertEpisodeRelation(projectId: string, left: EpisodeProjection, right: EpisodeProjection, relationType: string, confidence: number, now: number, status = 'active'): void {
    this.upsertEdge({
      projectId,
      sourceType: 'episode',
      sourceId: left.row.episode_id,
      relationType,
      targetType: 'episode',
      targetId: right.row.episode_id,
      confidence,
      evidenceEventIds: Array.from(new Set([...left.eventIds.slice(0, 3), ...right.eventIds.slice(0, 3)])),
      status,
      sourceAuthority: 'atlas_curator',
      validFrom: Math.min(left.row.started_at, right.row.started_at),
      now,
    });
  }
  placeSuppressed(projectId: string, place: string, at: number): boolean {
    const key = placeKey(place);
    if (!key) return false;
    return Boolean(this.placeSuppressions(projectId).get(key)?.some((range) => at >= range.from && at <= range.to));
  }
  placeSuppressionTrace(projectId: string): Array<{ sourceEventId: string; windowFrom: number; windowTo: number }> {
    const seen = new Set<string>(); const out: Array<{ sourceEventId: string; windowFrom: number; windowTo: number }> = [];
    const active = this.placeSuppressions(projectId);
    for (const ranges of active.values()) for (const range of ranges) if (range.sourceEventId) { const key = `${range.sourceEventId}:${range.from}:${range.to}`; if (!seen.has(key)) { seen.add(key); out.push({ sourceEventId: range.sourceEventId, windowFrom: range.from, windowTo: range.to }); } }
    return out.sort((left, right) => left.sourceEventId.localeCompare(right.sourceEventId) || left.windowFrom - right.windowFrom);
  }
  private placeSuppressions(projectId: string, refresh = false): Map<string, PlaceSuppressionRange[]> {
    const suppressions = new Map<string, PlaceSuppressionRange[]>();
    const apply = (event: MemoryEvent): void => {
      if (event.role !== 'user' || (event.rawEventType && event.rawEventType !== 'message')) return;
      if (placeEventInactive(event)) return;
      const text = eventTextForMemory(event);
      if (!text || /[？?]/u.test(text)) return;
      const { added, removed } = placeMentions(text);
      if (!removed.length || (!added.length && !PLACE_OTHER_LOCATION.test(text))) return;
      const at = Number(event.occurredAt ?? 0);
      if (!Number.isFinite(at)) return;
      const range = { ...placeCorrectionRange(text, at, this.eventStore.getProjectTimeZone() ?? 'UTC'), sourceEventId: event.eventId };
      for (const place of removed) {
        const key = placeKey(place);
        if (!key) continue;
        const ranges = suppressions.get(key) ?? [];
        if (!ranges.some((existing) => existing.from === range.from && existing.to === range.to)) ranges.push({ ...range });
        suppressions.set(key, ranges);
      }
    };
    const encrypted = this.db.prepare("SELECT 1 AS hit FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND payload_json LIKE 'enc:v1:%' LIMIT 1").get(projectId);
    if (encrypted) {
      const changes = (this.db.prepare('SELECT total_changes() AS value').get() as { value: number }).value;
      const stats = this.db.prepare("SELECT COUNT(*) AS count, COALESCE(MAX(global_seq),0) AS seq, COALESCE(SUM(LENGTH(payload_json)),0) AS size FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED'").get(projectId) as { count: number; seq: number; size: number };
      const fingerprint = `${changes}:${stats.count}:${stats.seq}:${stats.size}`;
      const cached = refresh ? undefined : this.placeSuppressionCache.get(projectId);
      if (cached?.fingerprint === fingerprint) {
        for (const [key, ranges] of cached.suppressions) suppressions.set(key, ranges.map((range) => ({ ...range })));
        return suppressions;
      }
      for (let page = 1; ; page += 1) {
        const result = this.eventStore.queryEvents(page, 500, { projectId: [projectId], eventType: ['RAW_EVENT_RECORDED'], order: 'asc' });
        if (!result.records.length) break;
        for (const event of result.records) apply(event);
        if ((page * 500) >= result.total && result.records.length < 500) break;
      }
      this.placeSuppressionCache.set(projectId, { candidatePayloads: new Map(), suppressions, fingerprint });
      return suppressions;
    }
    const textExpr = "COALESCE(json_extract(payload_json,'$.text'),json_extract(payload_json,'$.content'),json_extract(payload_json,'$.output'),json_extract(payload_json,'$.title'),json_extract(payload_json,'$.summary'),'')";
    const rows = this.db.prepare(`
      SELECT event_id, payload_json FROM memory_events
      WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND role='user'
        AND (raw_event_type IS NULL OR raw_event_type='message')
        AND (${textExpr} LIKE '%在%' OR ${textExpr} LIKE '%不是%' OR ${textExpr} LIKE '%并非%' OR ${textExpr} LIKE '%at%' OR ${textExpr} LIKE '%in%')
      ORDER BY global_seq ASC
    `).all(projectId) as Array<{ event_id: string; payload_json: string }>;
    const candidatePayloads = new Map(rows.map((row) => [row.event_id, row.payload_json]));
    const cached = refresh ? undefined : this.placeSuppressionCache.get(projectId);
    if (cached && cached.fingerprint === undefined && cached.candidatePayloads.size === candidatePayloads.size && [...candidatePayloads].every(([id, payload]) => cached.candidatePayloads.get(id) === payload)) {
      for (const [key, ranges] of cached.suppressions) suppressions.set(key, ranges.map((range) => ({ ...range })));
      return suppressions;
    }
    for (const event of this.eventStore.getEventsByIds(rows.map((row) => row.event_id))) apply(event);
    this.placeSuppressionCache.set(projectId, { candidatePayloads, suppressions });
    return suppressions;
  }
  private placeHintsFor(projection: EpisodeProjection): string[] {
    const places = new Set<string>();
    for (const event of projection.events) {
      if (event.role !== 'user') continue;
      if (event.rawEventType && event.rawEventType !== 'message') continue;
      if (placeEventInactive(event)) continue;
      const text = eventTextForMemory(event);
      const { added, removed } = placeMentions(text);
      const at = Number(event.occurredAt ?? 0);
      for (const place of removed) places.delete(place);
      for (const place of added) {
        const key = placeKey(place);
        const ranges = this.placeSuppressedAt.get(key);
        if (ranges?.some((range) => at >= range.from && at <= range.to)) {
          const entries = this.placeSuppressedThisRun.get(projection.row.episode_id) ?? [];
          if (!entries.some((entry) => entry.key === key && entry.at === at)) entries.push({ key, at });
          this.placeSuppressedThisRun.set(projection.row.episode_id, entries);
          continue;
        }
        places.add(place);
      }
    }
    return [...places].slice(0, 8);
  }
  private entityHintsFor(projection: EpisodeProjection): string[] {
    const hints = new Set(entityHints(projection.events));
    if (projection.eventIds.length) {
      const rows = this.db.prepare(`
        SELECT entity_name FROM memory_bindings
        WHERE project_id=? AND event_id IN (${projection.eventIds.map(() => '?').join(',')})
          AND COALESCE(entity_name,'')<>''
        ORDER BY confidence DESC, created_at DESC LIMIT 20
      `).all(projection.row.project_id, ...projection.eventIds) as Array<{ entity_name?: string | null }>;
      for (const row of rows) if (row.entity_name?.trim()) hints.add(row.entity_name.trim());
    }
    return Array.from(hints).filter((hint) => !(this.freeRemoved.get(projection.row.project_id)?.has(normalizeEntityCueId(hint)) ?? false));
  }
  private freeRemovedFor(projectId: string): Set<string> {
    const removed = new Set<string>();
    const collect = (text: string): void => {
      for (const label of freeCorrectionRemovedLabels(text)) removed.add(normalizeEntityCueId(label));
    };
    const encrypted = this.db.prepare("SELECT 1 AS hit FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND payload_json LIKE 'enc:v1:%' LIMIT 1").get(projectId);
    if (encrypted) {
      for (let page = 1; ; page += 1) {
        const result = this.eventStore.queryEvents(page, 500, { projectId: [projectId], eventType: ['RAW_EVENT_RECORDED'], order: 'asc' });
        if (!result.records.length) break;
        for (const event of result.records) {
          if (event.role !== 'user' || placeEventInactive(event)) continue;
          collect(eventTextForMemory(event));
        }
        if ((page * 500) >= result.total && result.records.length < 500) break;
      }
      return removed;
    }
    const rows = this.db.prepare("SELECT event_id FROM memory_events WHERE project_id=? AND event_type='RAW_EVENT_RECORDED' AND role='user' AND (payload_json LIKE '%不是%' OR payload_json LIKE '%并非%')").all(projectId) as Array<{ event_id: string }>;
    for (const row of rows) {
      const event = this.eventStore.getEvent(row.event_id);
      if (!event || placeEventInactive(event)) continue;
      collect(eventTextForMemory(event));
    }
    return removed;
  }
  private deleteFacetEdges(projectId: string, now: number): string[] {
    const relations = Array.from(FACET_EDGE_RELATIONS);
    const supportIds = (this.db.prepare(`
      SELECT support_id FROM memory_edge_supports
      WHERE project_id=? AND source_authority='atlas_curator' AND support_status='active'
        AND relation_type IN (${relations.map(() => '?').join(',')})
    `).all(projectId, ...relations) as Array<{ support_id: string }>).map((row) => row.support_id);
    return invalidateMemoryEdgeSupportIds(this.db, supportIds, now, false);
  }
  private deleteFacetEdgesForEpisodes(projectId: string, episodeIds: string[], now: number): string[] {
    const relations = Array.from(FACET_EDGE_RELATIONS);
    const supportIds: string[] = [];
    for (let start = 0; start < episodeIds.length; start += 100) {
      const chunk = episodeIds.slice(start, start + 100);
      supportIds.push(...(this.db.prepare(`
        SELECT support_id FROM memory_edge_supports
        WHERE project_id=? AND source_authority='atlas_curator'
          AND support_status='active'
          AND relation_type IN (${relations.map(() => '?').join(',')})
          AND (
            (source_type='episode' AND source_id IN (${chunk.map(() => '?').join(',')}))
            OR (target_type='episode' AND target_id IN (${chunk.map(() => '?').join(',')}))
          )
      `).all(projectId, ...relations, ...chunk, ...chunk) as Array<{ support_id: string }>).map((row) => row.support_id));
    }
    return invalidateMemoryEdgeSupportIds(this.db, supportIds, now, false);
  }
  private upsertEdge(input: {
    projectId: string;
    sourceType: string;
    sourceId: string;
    relationType: string;
    targetType: string;
    targetId: string;
    confidence: number;
    evidenceEventIds: string[];
    status: string;
    sourceAuthority: string;
    validFrom: number;
    now: number;
  }): void {
    mergeMemoryEdge(this.db, {
      ...input,
      stability: input.status === 'weak' ? 0.35 : 0.85,
      evidenceEventIds: input.evidenceEventIds.slice(0, 30),
      operation: 'replace',
      validFrom: input.validFrom,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }
}
function dateFromTimestamp(timestamp: number, timeZone?: string): string | undefined {
  if (!Number.isFinite(timestamp)) return undefined;
  return localDateFor(timestamp, timeZone);
}
function normalizedHints(values: string[]): string[] {
  return Array.from(new Set(values.map((value) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '')).filter(Boolean)));
}
function normalizeKind(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'general';
}
function topicLabel(value: string): string {
  if (value === 'memory-blackbox') return '记忆黑盒';
  if (value === 'source-drilldown') return '原文下钻';
  if (value === 'context-injection') return '上下文注入';
  if (value === 'atlas-readability') return 'Atlas 可读性';
  return value;
}
function issueLabel(value: string): string {
  if (value === 'memory-context-blackbox') return 'Memory Context 黑盒';
  if (value === 'graph-runtime-blackbox') return 'Graph Runtime 黑盒';
  if (value === 'atlas-readability') return 'Atlas 可读性黑盒';
  if (value === 'auto-injection-mismatch') return '自动注入不一致';
  return value;
}
function issueKind(value: string): string {
  if (value.includes('graph-runtime')) return 'bug';
  if (value.includes('atlas')) return 'plan';
  return 'diagnostic';
}
function actionKindsFor(projection: EpisodeProjection, taxonomy: MemoryTaxonomy): string[] {
  const text = projection.events.map(eventTextForMemory).join('\n');
  return inferActionKinds(text, taxonomy);
}
function entityHints(events: MemoryEvent[]): string[] {
  const text = events.filter((event) => !placeEventInactive(event) && event.role === 'user').map(eventTextForMemory).join('\n');
  return extractEntityCues(text).map((entity) => entity.label);
}
function facetSummary(target: FacetTarget): string {
  if (target.type === 'topic') return `Topic facet for ${target.label}.`;
  if (target.type === 'issue') return `Issue facet for ${target.label}.`;
  if (target.type === 'time') return `Time facet for ${target.label}.`;
  return `${target.type} facet for ${target.label}.`;
}
function dedupeTargets(targets: FacetTarget[]): FacetTarget[] {
  const seen = new Set<string>();
  return targets.filter((target) => {
    const key = `${target.type}:${target.id}:${target.relation}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function intersection(left: string[], right: string[]): string[] {
  const rightSet = new Set(right);
  return left.filter((value) => rightSet.has(value));
}
function bucketByHint(projections: EpisodeProjection[], hintsFor: (projection: EpisodeProjection) => string[]): EpisodeProjection[][] {
  const buckets = new Map<string, EpisodeProjection[]>();
  for (const projection of projections) {
    for (const hint of normalizedHints(hintsFor(projection))) {
      const bucket = buckets.get(hint) ?? [];
      bucket.push(projection);
      buckets.set(hint, bucket);
    }
  }
  return Array.from(buckets.values()).filter((bucket) => bucket.length > 1);
}
function relationKey(left: EpisodeProjection, right: EpisodeProjection, relationType: string): string {
  const pair = relationType === 'SAME_ISSUE' || relationType === 'RELATED_TO'
    ? [left.row.episode_id, right.row.episode_id].sort().join('\0')
    : `${left.row.episode_id}\0${right.row.episode_id}`;
  return `${relationType}\0${pair}`;
}
