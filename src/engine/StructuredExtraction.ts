import { createHash } from 'node:crypto';
import { mergeMemoryEdge } from '../binding/MemoryEdgeMerge.js';
import { commitmentEvidenceKey, sourceBackedCommitments } from '../commitment/CommitmentRecognition.js';
import { eventMemoryExcluded } from '../agent/MemoryExclusion.js';
import { eventHoldsSecretMark } from '../security/SecretMarks.js';
import { eventHoldsLifeSensitivityMark } from '../security/LifeSensitivity.js';
import { eventTextForMemory } from '../episode/CogmemBlockStripper.js';
import { redactSecretText } from '../security/SecretPatterns.js';
import type { EntityStore } from '../store/EntityStore.js';
import type { EventStore } from '../store/EventStore.js';
import type { TextGenerateFn } from '../models/ModelRole.js';
import type { MemoryEvent } from '../types/index.js';
import { localDateFor } from '../utils/LocalDateContext.js';
import {
  ensureStructuredExtractionTable,
  readStructuredRecords,
  replaceStructuredRecords,
  type StructuredCorrectionKind,
  type StructuredExtractionRecord,
  type StructuredOwner,
  type StructuredRecordKind,
} from './StructuredExtractionStore.js';

export const STRUCTURED_EXTRACTION_ATTACH_CONFIDENCE = 0.65;
const SURNAMES = '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐骆高夏蔡田樊胡凌霍虞万支柯管卢莫房裘缪解应宗丁宣邓郁单杭洪包诸左石崔吉龚程邢裴陆荣翁荀羊惠甄曲家封芮储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯全郗班仰秋仲伊宫宁仇栾甘厉戎祖武符刘景詹束龙叶幸司韶黎白怀蒲鄂索咸赖';
const GENERIC_ENTITY = /^(?:我|我们|你们|他们|她们|大家|自己|这个|那个|这些|那些|什么|哪|项目|工程|计划|公司|同事|朋友|老师|领导|经理|名字|账号|邮箱|地点|场地|负责人|提醒|时间|今天|明天|后天|昨天|上午|下午|晚上|现在|以后|最近)$/u;
const GENERIC_PLACE = /^(?:(?:分|总|子|本|该)?(?:仓库|公司|办公室|现场|门店|酒店|饭店|餐厅|咖啡馆|咖啡店|公园|商场|医院|学校|大楼|广场|工作室|宿舍|实验室|空间|小馆)|路|街|巷|车站|地铁站|火车站|机场|区|县|镇|楼|栋|座|层)$/u;
const PLACE_SUFFIX = '号楼|栋|座|层|区|县|镇|办公室|会议室|门店|总部|现场|车站|地铁站|火车站|机场|酒店|饭店|餐厅|咖啡馆|咖啡店|咖啡|公园|商场|医院|学校|公司|大楼|广场|体育馆|健身房|图书馆|超市|工作室|宿舍|实验室|空间|小馆|仓库|路|街|巷';
const PLACE_TRIGGER = new RegExp(`(?:在|到|去|搬到|搬进|改到|换成|位于|就在|叫|叫做)(?![的了过着吗呢吧啊])([\\p{Script=Han}A-Za-z0-9]{1,12}?(?:${PLACE_SUFFIX}))`, 'gu');
const PLACE_TAIL_STOP = /(?:了|的|办公|工作|做|买|吃|开|说|是|有|和|与|把|被|让|给|要|会|来|看|准备|处理|改|搬|换|就在|在|到|就|也|都|还|不|没|已|将|但|而|因为|所以|平时|附近|门口|里面|旁边|旁|对|向|跟|从|负责|主要|可以|能|挺|很|最|更|第|这|那|我们|你们|他们|出差|上班|下班|加班|开会|逛|旅游)/u;
const PERSON_PATTERN = new RegExp(`(?:^|[，,。；;：:\\s（(]|我叫|叫|找|问|给|通知|提醒|告诉|联系|和|跟|与|让|的|由|同)([${SURNAMES}][\\p{Script=Han}]{1,2})(?=是|负责|管|擅长|答应|承诺|说|叫|建议|最近|在|把|的|由|（|\\(|$|[，,。；;：:])`, 'gu');
const ORG_PATTERN = /(?:在|加入|任职于)([\p{Script=Han}A-Za-z0-9]{1,8}?(?:科技|公司|集团|工作室|中心|书店|平台))(?:做|工作|任职|[，,。]|$)/gu;
const PROJECT_PATTERN = /([\p{Script=Han}A-Za-z0-9]{1,12}?)(项目|工程|计划)/gu;
const PROJECT_LEAD = /^.*(?:负责|推进|接手|主管|管理|叫|是|的|把|被|给|对|从|在|我们|你们|这个|那个|新增|完成|验收|演示|别名|别称|确认|准备|通知|提醒|提交|审核|更新)/u;
const MODEL_SYSTEM_PROMPT = [
  'You extract structured memory records from raw conversation events. Return strict JSON only, no markdown.',
  'Schema version: memory_extraction.v1.',
  'Output object keys: schemaVersion, entities, locations, aliases, corrections, promises.',
  'entities item: value (canonical person/project/organization name), kind (person|project|organization), aliases (string[]), confidence (0..1), evidenceEventIds (string[]).',
  'locations item: value (full canonical place/address/venue), aliases (string[]), confidence, evidenceEventIds.',
  'aliases item: canonical, alias, confidence, evidenceEventIds.',
  'corrections item: kind (location|entity|project|attribute), oldValue, newValue, confidence, evidenceEventIds.',
  'promises item: owner (user|agent|third-party), content (verbatim promise statement from the event), dueText (verbatim time phrase or empty), dueCondition (condition phrase or empty), confidence, evidenceEventIds.',
  'Rules: cite only supplied event IDs. Never extract from memoryExcluded or credential events. Never extract passwords, keys, tokens, or card numbers as values. Do not extract hypotheticals, wishes, past completed actions, habits, or assistant chat as promises. Use third-party when another person promises. Merge aliases into canonical names. Emit a correction whenever the speaker replaces an earlier value. Use full place names including building/unit. Confidence must reflect evidence strength; below 0.65 is ignored.',
].join('\n');

export interface StructuredExtractionRunInput {
  projectId: string;
  now?: number;
  eventIds?: string[];
  generateText?: TextGenerateFn;
  batchSize?: number;
}

export interface StructuredExtractionRunResult {
  projectId: string;
  processedEvents: number;
  records: number;
  entities: number;
  locations: number;
  aliases: number;
  promises: number;
  corrections: number;
  lowConfidenceDropped: number;
  modelBatches: number;
}

interface ModelItem {
  value?: unknown;
  kind?: unknown;
  aliases?: unknown;
  canonical?: unknown;
  alias?: unknown;
  oldValue?: unknown;
  newValue?: unknown;
  owner?: unknown;
  content?: unknown;
  dueText?: unknown;
  dueCondition?: unknown;
  confidence?: unknown;
  evidenceEventIds?: unknown;
}

function normalizeText(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function cleanValue(value: string): string {
  return value.trim().replace(/^[「『"'“”‘’]+|[」』"'“”‘’]+$/gu, '').replace(/[，,。；;：:！!？?]+$/gu, '').replace(/^(?:现在|目前|已经|了)/u, '').replace(/了$/u, '').trim();
}

function isSensitiveValue(value: string): boolean {
  if (!value) return true;
  if (redactSecretText(value).count > 0) return true;
  return /[A-Za-z0-9_]{16,}/u.test(value) && /[0-9]/u.test(value) && /[A-Za-z]/u.test(value);
}

function validModelEntity(value: string, kind: string | undefined): boolean {
  if (!value || value.length > 24) return false;
  if (/[，,。；;：:！!？?\n]/u.test(value)) return false;
  if (/(?:规范|方案|系统|文档|清单|流程|模块|任务|会议|市集|活动|评审|演示|进度|进度表)$/u.test(value)) return false;
  if (/(?:组|队|部门)$/u.test(value)) return false;
  if (/(?:未|已|不|没|把|被|将).*$/u.test(value)) return false;
  if (kind === 'person') return /^[\p{Script=Han}]{2,4}$/u.test(value) || /^[A-Za-z][A-Za-z0-9'-]*(?:\s+[A-Za-z][A-Za-z0-9'-]*){1,3}$/u.test(value);
  if (kind === 'project') return /(?:项目|工程|计划|project|program)$/iu.test(value) || value.length <= 12;
  return value.length >= 2;
}

function validModelLocation(value: string): boolean {
  if (!value || value.length > 40) return false;
  if (/[，,。；;：:！!？?\n（）()]/u.test(value)) return false;
  if (GENERIC_PLACE.test(value) || /^(?:分|总|子)?公司$/u.test(value)) return false;
  return value.length >= 2;
}

function validModelAlias(canonical: string, alias: string): boolean {
  for (const value of [canonical, alias]) {
    if (!value || value.length > 24 || value.length < 2) return false;
    if (/[，,。；;：:！!？?\n（）()]/u.test(value)) return false;
    if (GENERIC_ENTITY.test(value) || GENERIC_PLACE.test(value)) return false;
    if (/(?:规范|方案|系统|文档|清单|流程|模块|任务|会议|市集|活动|评审|演示|进度)$/u.test(value)) return false;
  }
  return canonical !== alias;
}

function validModelPromise(content: string): boolean {
  if (!content || content.length > 120) return false;
  if (/(?:如果|要是|假如|万一|倘若|只要|一旦)/u.test(content) && /(?:就|便|那么)/u.test(content)) return true;
  if (/(?:答应|承诺|保证|说好|讲好|提醒|约定|一定|必须|务必|记得)/u.test(content)) return true;
  return /(?:明天|后天|下周|这周|本周|月底|下个?月|周[一二三四五六日天]|[\d一二三四五六七八九十两]+\s*点|\d{1,2}[:：]\d{2})/u.test(content)
    && /(?:发|回|交|提交|送|寄|转|做|弄|处理|完成|整理|订|买|写|检查|确认|联系|通知|告诉|更新|还|补|取|拿|复习|体检|陪|带)/u.test(content);
}

function isSkippedEvent(event: MemoryEvent): boolean {
  return eventMemoryExcluded(event) || eventHoldsSecretMark(event) || eventHoldsLifeSensitivityMark(event);
}

function expandPlaceName(text: string, label: string): string {
  const index = text.indexOf(label);
  if (index < 0) return label;
  const after = text.slice(index + label.length, index + label.length + 20);
  const match = /^[\p{Script=Han}A-Za-z0-9]+/u.exec(after);
  if (!match) return label;
  const stopIndex = PLACE_TAIL_STOP.exec(match[0])?.index ?? match[0].length;
  const full = `${label}${match[0].slice(0, stopIndex)}`.replace(/[，,。；;：:！!？?]+$/gu, '').replace(/(?:了|的)$/u, '');
  return full.length <= 32 ? full : label;
}

function extractAliasPairs(text: string): Array<{ canonical: string; alias: string }> {
  const pairs: Array<{ canonical: string; alias: string }> = [];
  const add = (canonicalRaw: string, aliasRaw: string): void => {
    let canonical = cleanValue(canonicalRaw);
    const alias = cleanValue(aliasRaw);
    canonical = canonical.replace(PROJECT_LEAD, '');
    if (canonical.length < 2 || alias.length < 1 || alias.length > 8 || canonical === alias) return;
    if (GENERIC_ENTITY.test(canonical) || GENERIC_ENTITY.test(alias) || GENERIC_PLACE.test(canonical)) return;
    pairs.push({ canonical, alias });
  };
  for (const match of text.matchAll(/([\p{Script=Han}]{2,4})和([\p{Script=Han}]{1,3})是同一个人/gu)) add(match[1] ?? '', match[2] ?? '');
  for (const match of text.matchAll(/^([\p{Script=Han}]{2,4})(?:是|负责|管|做)[^，,。]*[，,]\s*(?:大家|同事|我们)?(?:平时|都)?(?:叫|称呼)(?:他|她|它)?([\p{Script=Han}]{1,3})/gu)) add(match[1] ?? '', match[2] ?? '');
  for (const match of text.matchAll(/([\p{Script=Han}A-Za-z0-9]{2,12})[，,]?\s*(?:别名|别称|又名)([\p{Script=Han}A-Za-z0-9]{1,12})/gu)) add(match[1] ?? '', match[2] ?? '');
  for (const match of text.matchAll(/^([\p{Script=Han}A-Za-z0-9]{2,12}?)(?:我(?:平时|一般)?(?:直接)?(?:叫|简称)|(?:平时|一般|直接)(?:叫|简称)|简称)([\p{Script=Han}]{1,4})(?=[，,。]|$)/gu)) add(match[1] ?? '', match[2] ?? '');
  for (const match of text.matchAll(/^([\p{Script=Han}A-Za-z0-9]{2,12}?)(?:是|叫|负责|做|我|这)[^，,。]*[，,]\s*(?:大家|同事|我们)?(?:平时)?(?:也)?(?:简称|又叫|也叫|叫)(?:它|他|她)?([\p{Script=Han}]{1,4})/gu)) add(match[1] ?? '', match[2] ?? '');
  for (const match of text.matchAll(new RegExp(`([${SURNAMES}][\\p{Script=Han}]{1,2})[（(]([\\p{Script=Han}]{1,4})[）)]`, 'gu'))) add(match[1] ?? '', match[2] ?? '');
  return pairs;
}

function inferCorrectionKind(oldValue: string, newValue: string, text: string): StructuredCorrectionKind | undefined {
  const placeLike = (value: string): boolean => new RegExp(`(?:${PLACE_SUFFIX})$`, 'u').test(value) || /(?:区|县|镇|号楼|号|栋|座|仓库|餐厅|小馆|空间|咖啡|路|街|巷)/u.test(value);
  if (placeLike(oldValue) && placeLike(newValue)) return 'location';
  if (/(?:邮箱|账号|电话|手机|工号|地址|署名)/u.test(text)) return 'attribute';
  if (/(?:负责人|负责|名字|叫|是).*?(?:不是|并非)/u.test(text) && /(?:负责人|负责)/u.test(text)) return 'entity';
  if (/(?:项目|工程|计划).*?(?:改叫|改名|不叫|现在叫)/u.test(text) || /(?:项目|工程|计划)$/u.test(newValue)) return 'project';
  if (/(?:名字|叫|是)/u.test(text)) return 'entity';
  return undefined;
}

function extractCorrections(text: string, eventId: string, occurredAt: number, source: 'rule' | 'model', confidence = 0.9): StructuredExtractionRecord[] {
  const out: StructuredExtractionRecord[] = [];
  const seen = new Set<string>();
  const push = (oldRaw: string, newRaw: string, kindRaw?: StructuredCorrectionKind): void => {
    const oldValue = cleanValue(oldRaw);
    const newValue = cleanValue(newRaw);
    if (oldValue.length < 2 || newValue.length < 2 || oldValue === newValue) return;
    if (GENERIC_ENTITY.test(oldValue) || GENERIC_ENTITY.test(newValue) || isSensitiveValue(oldValue) || isSensitiveValue(newValue)) return;
    if (!kindRaw && /^(?:周|星期)[一二三四五六日天]|^\d{1,2}点|^(?:明天|今天|后天|上午|下午|晚上)/u.test(newValue)) return;
    const kind = kindRaw ?? inferCorrectionKind(oldValue, newValue, text);
    if (!kind) return;
    const key = `${kind}:${normalizeText(oldValue)}:${normalizeText(newValue)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      id: `correction-${hashId(eventId, key)}`,
      projectId: '',
      kind: 'correction',
      value: newValue,
      aliases: [],
      oldValue,
      newValue,
      correctionKind: kind,
      confidence,
      evidenceEventIds: [eventId],
      occurredAt,
      validFrom: occurredAt,
      attached: true,
      source,
    });
  };
  for (const match of text.matchAll(/([\p{Script=Han}A-Za-z0-9]{2,12})不叫这个名字了[，,]\s*(?:现在)?改叫([\p{Script=Han}A-Za-z0-9]{2,12})/gu)) push(match[1] ?? '', match[2] ?? '', 'project');
  for (const match of text.matchAll(/(?:搬到|改到|换到)([^，,。；;！？!?\n]{2,30}?)(?:了)?[，,]\s*(?:不是|并非)([^，,。；;！？!?\n]{2,30})/gu)) push(match[2] ?? '', match[1] ?? '');
  for (const match of text.matchAll(/(?:从|自)([^，,。；;！？!?\n]{2,30}?)(?:改到|改成|改为|搬到|换到|换成|移到)([^，,。；;！？!?\n]{2,30})/gu)) push(match[1] ?? '', match[2] ?? '');
  for (const match of text.matchAll(/(?:并不是|不是|不叫)([^，,。；;！？!?\n]{1,40}?)(?:了)?[，,]\s*(?:而是|是|改到|改成|改叫|现在叫|换成)([^，,。；;！？!?\n]{1,40})/gu)) push(match[1] ?? '', match[2] ?? '');
  for (const match of text.matchAll(/([\p{Script=Han}A-Za-z0-9]{2,12})[：:]?\s*(?:改成|改为|换成)([\p{Script=Han}A-Za-z0-9]{2,12})/gu)) {
    if (/(?:时间|日期|提醒)/u.test(text)) continue;
    push(match[1] ?? '', match[2] ?? '');
  }
  for (const match of text.matchAll(/(?:刚才那个|刚才|那个)?\s*([^，,。；;！？!?\n]{2,24}?)(?:的)?提醒\s*(?:改到|改成|改为|推迟到|延后到|挪到)([^，,。；;！？!?\n]{2,30})/gu)) {
    push(match[1] ?? '', match[2] ?? '', 'attribute');
  }
  return out;
}

function extractEntitiesFromText(text: string, excluded: Set<string>): string[] {
  const out: string[] = [];
  const push = (raw: string): void => {
    const value = cleanValue(raw);
    if (value.length < 2 || value.length > 20) return;
    if (GENERIC_ENTITY.test(value) || isSensitiveValue(value)) return;
    if (excluded.has(normalizeText(value))) return;
    out.push(value);
  };
  for (const match of text.matchAll(PERSON_PATTERN)) push(match[1] ?? '');
  for (const match of text.matchAll(ORG_PATTERN)) push(match[1] ?? '');
  for (const match of text.matchAll(PROJECT_PATTERN)) {
    const prefix = (match[1] ?? '').replace(PROJECT_LEAD, '').replace(/^(?:我|你|他|她|我们|你们|这个|那个|所有|整个|新增|新|旧|本|该|各|一|两|三|几)/u, '');
    const suffix = match[2] ?? '';
    const name = `${prefix}${suffix}`;
    if (prefix.length < 1 || /[的叫做把个这那我你他]/u.test(prefix)) continue;
    push(name);
  }
  return out;
}

function extractPlacesFromText(text: string, excluded: Set<string>): string[] {
  const out: string[] = [];
  const push = (raw: string): void => {
    const value = cleanValue(raw);
    if (value.length < 2 || value.length > 32 || GENERIC_PLACE.test(value) || isSensitiveValue(value)) return;
    if (/^(?:的|了|着|过|里|这|那|个|每|各|一|两|三|几|什么|哪)/u.test(value)) return;
    if (excluded.has(normalizeText(value))) return;
    out.push(value);
  };
  const scan = text.replace(/现在/gu, '  ');
  for (const match of scan.matchAll(PLACE_TRIGGER)) {
    const raw = match[1] ?? '';
    const expanded = expandPlaceName(text, raw);
    if (expanded.includes('出差')) continue;
    push(expanded);
  }
  return out;
}

function parseModelJson(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, '');
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== 0 || end !== trimmed.length - 1 || end <= start) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const object = parsed as Record<string, unknown>;
    if (object.schemaVersion !== 'memory_extraction.v1') return undefined;
    return ['entities', 'locations', 'aliases', 'corrections', 'promises'].every((key) => Array.isArray(object[key])) ? object : undefined;
  } catch {
    return undefined;
  }
}
function uniqueSortedEvidence(evidence: readonly string[]): string[] {
  return [...new Set(evidence.filter((eventId) => eventId.trim().length > 0))].sort();
}
function eventMetadata(event: MemoryEvent): Record<string, unknown> {
  if (!event.payload || typeof event.payload !== 'object' || !('metadata' in event.payload)) return {};
  const metadata = event.payload.metadata;
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {};
}
function eventAgentIdentity(event: MemoryEvent): string | undefined {
  const named = eventMetadata(event).sourceAgent;
  if (typeof named === 'string' && named.trim()) return named.trim();
  const match = /^([A-Za-z][\w-]*):/.exec(event.sourceId ?? '');
  return match?.[1];
}
function promiseMergeKey(record: StructuredExtractionRecord, meta?: { recipient: string; agentId: string }): string {
  return JSON.stringify([
    record.owner ?? '',
    commitmentEvidenceKey(record.value),
    record.dueAt ?? null,
    record.dueCondition?.trim() ?? '',
    meta?.recipient.trim() ?? '',
    meta?.agentId ?? '',
  ]);
}

function asItems(value: unknown): ModelItem[] {
  return Array.isArray(value)
    ? value.filter((item): item is ModelItem => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : [];
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asConfidence(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : undefined;
}

function asEvidence(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0) : [];
}
function evidenceOverlaps(left: readonly string[], right: readonly string[]): boolean {
  if (left.length === 0 || right.length === 0) return false;
  const set = new Set(left);
  return right.some((eventId) => set.has(eventId));
}
function validPromiseElement(raw: unknown, allowedIds: Set<string>): raw is ModelItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const item = raw as ModelItem;
  if (item.owner !== 'user' && item.owner !== 'agent' && item.owner !== 'third-party') return false;
  if (typeof item.content !== 'string' || !item.content.trim()) return false;
  if (typeof item.dueText !== 'string' || typeof item.dueCondition !== 'string') return false;
  if (typeof item.confidence !== 'number' || !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1) return false;
  if (!Array.isArray(item.evidenceEventIds) || item.evidenceEventIds.length === 0) return false;
  return item.evidenceEventIds.every((eventId) => typeof eventId === 'string' && allowedIds.has(eventId));
}

function hashId(eventId: string, key: string): string {
  return createHash('sha256').update(`${eventId}\u0000${key}`).digest('hex').slice(0, 24);
}

function recordId(kind: string, projectId: string, value: string, evidence: string[]): string {
  return `${kind}-${createHash('sha256').update(`${projectId}\u0000${normalizeText(value)}\u0000${evidence.slice().sort().join(',')}`).digest('hex').slice(0, 24)}`;
}

export class StructuredExtractionService {
  constructor(private readonly eventStore: EventStore, private readonly entityStore: EntityStore) {
    ensureStructuredExtractionTable(this.eventStore.getDatabase());
  }

  private targetEvents(projectId: string, eventIds?: string[]): MemoryEvent[] {
    const events = eventIds
      ? this.eventStore.getEventsByIds(eventIds)
      : this.eventStore.listRawEventsAfterGlobalSeq({ projectId, afterGlobalSeq: -1, limit: 5000 });
    return events
      .filter((event) => event.projectId === projectId)
      .filter((event) => !event.rawEventType || event.rawEventType === 'message')
      .filter((event) => event.role === 'user' || event.role === 'assistant')
      .sort((left, right) => left.occurredAt - right.occurredAt || (left.globalSeq ?? 0) - (right.globalSeq ?? 0));
  }

  async run(options: StructuredExtractionRunInput): Promise<StructuredExtractionRunResult> {
    const projectId = options.projectId;
    const now = options.now ?? Date.now();
    const database = this.eventStore.getDatabase();
    const events = this.targetEvents(projectId, options.eventIds);
    const existing = readStructuredRecords(database, projectId);
    const records: StructuredExtractionRecord[] = [];
    const processedPromiseEvents = new Set<string>();
    const promiseMeta = new WeakMap<StructuredExtractionRecord, { recipient: string; agentId: string }>();
    let lowConfidenceDropped = 0;
    const aliasPairs: Array<{ canonical: string; alias: string; evidence: string[]; occurredAt: number; confidence: number; source: 'rule' | 'model' }> = [];
    const eventById = new Map(events.map((event) => [event.eventId, event]));

    for (const event of events) {
      if (isSkippedEvent(event) || !event.rawEventType || event.rawEventType !== 'message') continue;
      const text = eventTextForMemory(event).trim();
      if (!text || text.length > 2000) continue;
      const corrections = extractCorrections(text, event.eventId, event.occurredAt, 'rule');
      records.push(...corrections.map((record) => ({ ...record, projectId })));
      const excluded = new Set(corrections.flatMap((record) => [record.oldValue ?? '', normalizeText(record.oldValue ?? '')]).map(normalizeText).filter(Boolean));
      aliasPairs.push(...extractAliasPairs(text).map((pair) => ({ ...pair, evidence: [event.eventId], occurredAt: event.occurredAt, confidence: 0.9, source: 'rule' as const })));
      for (const entity of extractEntitiesFromText(text, excluded)) {
        records.push({
          id: recordId('entity', projectId, entity, [event.eventId]),
          projectId,
          kind: 'entity',
          value: entity,
          aliases: [],
          confidence: 0.85,
          evidenceEventIds: [event.eventId],
          occurredAt: event.occurredAt,
          validFrom: event.occurredAt,
          attached: true,
          source: 'rule',
        });
      }
      for (const place of extractPlacesFromText(text, excluded)) {
        records.push({
          id: recordId('location', projectId, place, [event.eventId]),
          projectId,
          kind: 'location',
          value: place,
          aliases: [],
          confidence: 0.85,
          evidenceEventIds: [event.eventId],
          occurredAt: event.occurredAt,
          validFrom: event.occurredAt,
          attached: true,
          source: 'rule',
        });
      }
      for (const correction of corrections) {
        if (correction.correctionKind === 'location' && correction.newValue) {
          records.push({
            id: recordId('location', projectId, correction.newValue, correction.evidenceEventIds),
            projectId,
            kind: 'location',
            value: correction.newValue,
            aliases: [],
            confidence: correction.confidence,
            evidenceEventIds: correction.evidenceEventIds,
            occurredAt: event.occurredAt,
            validFrom: event.occurredAt,
            attached: true,
            source: 'rule',
          });
        }
      }
    }

    let modelBatches = 0;
    if (options.generateText) {
      const eligible = events.filter((event) => {
        if (isSkippedEvent(event) || (event.rawEventType && event.rawEventType !== 'message')) return false;
        const text = eventTextForMemory(event).trim();
        return text.length >= 2 && (event.role === 'user' || text.length >= 8);
      });
      const batchSize = Math.max(4, Math.min(options.batchSize ?? 20, 60));
      const batches: Array<{ batch: MemoryEvent[]; promptRows: Array<{ eventId: string; role: MemoryEvent['role']; occurredAt: number; localDate: string; text: string }> }> = [];
      for (let start = 0; start < eligible.length; start += batchSize) {
        const batch = eligible.slice(start, start + batchSize);
        batches.push({
          batch,
          promptRows: batch.map((event) => ({
            eventId: event.eventId,
            role: event.role,
            occurredAt: event.occurredAt,
            localDate: localDateFor(event.occurredAt, this.eventStore.getProjectTimeZone()),
            text: eventTextForMemory(event).slice(0, 800),
          })),
        });
      }
      const rawResults = new Array<string>(batches.length).fill('');
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(4, batches.length) }, async () => {
        for (;;) {
          const index = cursor;
          cursor += 1;
          if (index >= batches.length) return;
          const entry = batches[index]!;
          rawResults[index] = await options.generateText!(MODEL_SYSTEM_PROMPT, JSON.stringify({ schemaVersion: 'memory_extraction.v1', projectId, rawLedgerEvents: entry.promptRows })).catch(() => '');
          modelBatches += 1;
        }
      }));
      for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
        const batch = batches[batchIndex]!.batch;
        const modelRaw = rawResults[batchIndex] ?? '';
        const parsed = parseModelJson(modelRaw);
        if (!parsed) continue;
        const allowed = new Map(batch.map((event) => [event.eventId, event]));
        const allowedIds = new Set(allowed.keys());
        const rawPromises = Array.isArray(parsed.promises) ? parsed.promises : [];
        const batchTrusted = rawPromises.every((item) => validPromiseElement(item, allowedIds));
        if (batchTrusted && rawPromises.length === 0) for (const event of batch) processedPromiseEvents.add(event.eventId);
        const validEvidence = (item: ModelItem): string[] => asEvidence(item.evidenceEventIds).filter((eventId) => allowed.has(eventId));
        const addModelRecord = (item: ModelItem, kind: StructuredRecordKind, valueRaw: string, extra: Partial<StructuredExtractionRecord> = {}): void => {
          const value = cleanValue(valueRaw);
          const evidence = validEvidence(item);
          const confidence = asConfidence(item.confidence);
          if (!value || value.length > 120 || evidence.length === 0 || confidence === undefined) return;
          if (isSensitiveValue(value) || GENERIC_ENTITY.test(value)) return;
          if (confidence < STRUCTURED_EXTRACTION_ATTACH_CONFIDENCE) {
            lowConfidenceDropped += 1;
            return;
          }
          const occurredAt = Math.min(...evidence.map((eventId) => allowed.get(eventId)!.occurredAt));
          records.push({
            id: recordId(kind, projectId, value, evidence),
            projectId,
            kind,
            value,
            aliases: [],
            confidence,
            evidenceEventIds: evidence,
            occurredAt,
            validFrom: occurredAt,
            attached: true,
            source: 'model',
            ...extra,
          });
        };
        for (const item of asItems(parsed.entities)) {
          const value = asString(item.value);
          if (!value) continue;
          if (GENERIC_ENTITY.test(cleanValue(value))) continue;
          const aliases = Array.isArray(item.aliases) ? item.aliases.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).slice(0, 8) : [];
          const kindRaw = asString(item.kind);
          const entityKind = kindRaw === 'person' || kindRaw === 'project' || kindRaw === 'organization' ? kindRaw : undefined;
          if (!validModelEntity(cleanValue(value), entityKind)) continue;
          addModelRecord(item, 'entity', value, { aliases, ...(entityKind ? { entityKind } : {}) });
        }
        for (const item of asItems(parsed.locations)) {
          const value = asString(item.value);
          if (!value) continue;
          if (GENERIC_PLACE.test(cleanValue(value)) || !validModelLocation(cleanValue(value))) continue;
          const aliases = Array.isArray(item.aliases) ? item.aliases.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).slice(0, 8) : [];
          addModelRecord(item, 'location', value, { aliases });
        }
        for (const item of asItems(parsed.aliases)) {
          const canonical = asString(item.canonical);
          const alias = asString(item.alias);
          const confidence = asConfidence(item.confidence) ?? 0;
          const evidence = validEvidence(item);
          if (!canonical || !alias || evidence.length === 0 || confidence < STRUCTURED_EXTRACTION_ATTACH_CONFIDENCE) {
            if (canonical && alias && evidence.length > 0 && confidence < STRUCTURED_EXTRACTION_ATTACH_CONFIDENCE) lowConfidenceDropped += 1;
            continue;
          }
          if (isSensitiveValue(alias) || isSensitiveValue(canonical)) continue;
          if (!validModelAlias(cleanValue(canonical), cleanValue(alias))) continue;
          const occurredAt = Math.min(...evidence.map((eventId) => allowed.get(eventId)!.occurredAt));
          aliasPairs.push({ canonical: cleanValue(canonical), alias: cleanValue(alias), evidence, occurredAt, confidence, source: 'model' });
        }
        for (const item of asItems(parsed.corrections)) {
          const oldValue = asString(item.oldValue);
          const newValue = asString(item.newValue);
          if (!oldValue || !newValue) continue;
          const kindRaw = asString(item.kind);
          const kind = kindRaw === 'location' || kindRaw === 'entity' || kindRaw === 'project' || kindRaw === 'attribute'
            ? kindRaw as StructuredCorrectionKind
            : inferCorrectionKind(oldValue, newValue, '');
          if (!kind) continue;
          const evidence = validEvidence(item);
          const confidence = asConfidence(item.confidence);
          if (evidence.length === 0 || confidence === undefined) continue;
          if (confidence < STRUCTURED_EXTRACTION_ATTACH_CONFIDENCE) {
            lowConfidenceDropped += 1;
            continue;
          }
          if (isSensitiveValue(oldValue) || isSensitiveValue(newValue)) continue;
          if (/[，,。；;：:！!？?\n（）()]/u.test(cleanValue(oldValue)) || /[，,。；;：:！!？?\n（）()]/u.test(cleanValue(newValue))) continue;
          const occurredAt = Math.min(...evidence.map((eventId) => allowed.get(eventId)!.occurredAt));
          records.push({
            id: recordId('correction', projectId, `${oldValue}->${newValue}`, evidence),
            projectId,
            kind: 'correction',
            value: cleanValue(newValue),
            aliases: [],
            oldValue: cleanValue(oldValue),
            newValue: cleanValue(newValue),
            correctionKind: kind,
            confidence,
            evidenceEventIds: evidence,
            occurredAt,
            validFrom: occurredAt,
            attached: true,
            source: 'model',
          });
        }
        for (const rawItem of rawPromises) {
          if (!validPromiseElement(rawItem, allowedIds)) continue;
          const item = rawItem;
          const ownerRaw = asString(item.owner);
          const content = asString(item.content);
          const evidence = validEvidence(item);
          const confidence = asConfidence(item.confidence);
          if (!content || evidence.length === 0 || confidence === undefined) continue;
          if (ownerRaw !== 'user' && ownerRaw !== 'agent' && ownerRaw !== 'third-party') continue;
          if (!validModelPromise(content)) continue;
          if (confidence < STRUCTURED_EXTRACTION_ATTACH_CONFIDENCE) {
            lowConfidenceDropped += 1;
            continue;
          }
          if (isSensitiveValue(content)) continue;
          const owner = ownerRaw as StructuredOwner;
          const timeZone = this.eventStore.getProjectTimeZone();
          const evidenceIds = uniqueSortedEvidence(evidence);
          const eventAgents = new Set(evidenceIds.map((eventId) => eventAgentIdentity(allowed.get(eventId)!)));
          if (owner === 'agent' && eventAgents.size !== 1) continue;
          const agentId = owner === 'agent' ? [...eventAgents][0] ?? '' : '';
          const occurredAt = Math.min(...evidenceIds.map((eventId) => allowed.get(eventId)!.occurredAt));
          const backed = evidenceIds.map((eventId) => {
            const event = allowed.get(eventId)!;
            const signals = sourceBackedCommitments({ text: eventTextForMemory(event), role: event.role ?? 'user', occurredAt: event.occurredAt, timeZone, owner, content });
            return signals.length === 1 ? { event, signal: signals[0]! } : null;
          });
          const signatures = new Set(backed.map((entry) => entry ? JSON.stringify({ owner: entry.signal.owner, dueAt: entry.signal.dueAt ?? null, dueCondition: entry.signal.dueCondition ?? null, recipient: entry.signal.recipient ?? null, confidence: entry.signal.confidence, agentId }) : ''));
          if (backed.some((entry) => entry === null) || signatures.size !== 1) continue;
          const backing = backed[0]!;
          const backingSource = backing.signal;
          const record: StructuredExtractionRecord = {
            id: recordId('promise', projectId, `${owner}:${content}`, evidenceIds),
            projectId,
            kind: 'promise',
            value: content,
            aliases: [],
            owner,
            ...(backingSource.dueAt !== undefined ? { dueAt: backingSource.dueAt } : {}),
            ...(backingSource.dueCondition ? { dueCondition: backingSource.dueCondition } : {}),
            confidence,
            evidenceEventIds: evidenceIds,
            occurredAt,
            validFrom: occurredAt,
            attached: true,
            source: 'model',
          };
          promiseMeta.set(record, { recipient: backingSource.recipient ?? '', agentId });
          records.push(record);
        }
      }
    }

    const deterministicValues = new Set<string>();
    for (const record of records) {
      if (record.source === 'model' || (record.kind !== 'entity' && record.kind !== 'location')) continue;
      deterministicValues.add(normalizeText(record.value));
    }
    for (const pair of aliasPairs) {
      const canonicalNorm = normalizeText(pair.canonical);
      const aliasNorm = normalizeText(pair.alias);
      if (!canonicalNorm || !aliasNorm || canonicalNorm === aliasNorm) continue;
      if (pair.source === 'model' && (deterministicValues.has(canonicalNorm) || deterministicValues.has(aliasNorm))) continue;
      const existingRecord = records.find((record) => (record.kind === 'entity' || record.kind === 'location') && (normalizeText(record.value) === canonicalNorm || record.aliases.some((alias) => normalizeText(alias) === canonicalNorm)));
      if (existingRecord) {
        if (!existingRecord.aliases.some((alias) => normalizeText(alias) === aliasNorm)) existingRecord.aliases.push(pair.alias);
        if (!existingRecord.evidenceEventIds.includes(pair.evidence[0]!)) existingRecord.evidenceEventIds.push(pair.evidence[0]!);
        continue;
      }
      const kind: StructuredRecordKind = new RegExp(`(?:${PLACE_SUFFIX})$`, 'u').test(pair.canonical) ? 'location' : 'entity';
      records.push({
        id: recordId(kind, projectId, pair.canonical, pair.evidence),
        projectId,
        kind,
        value: pair.canonical,
        aliases: [pair.alias],
        confidence: pair.confidence,
        evidenceEventIds: pair.evidence,
        occurredAt: pair.occurredAt,
        validFrom: pair.occurredAt,
        attached: true,
        source: pair.source,
      });
    }

    const knownValues = new Set<string>();
    for (const record of records) {
      if (record.source !== 'model' && (record.kind === 'entity' || record.kind === 'location')) knownValues.add(normalizeText(record.value));
    }
    const aliasMap = new Map<string, string>();
    for (const pair of aliasPairs) aliasMap.set(normalizeText(pair.alias), pair.canonical);
    for (const record of records) {
      for (const alias of record.aliases) {
        if (record.source === 'model' && knownValues.has(normalizeText(alias))) continue;
        aliasMap.set(normalizeText(alias), record.value);
      }
    }
    for (const record of records) {
      if (record.kind !== 'correction' || record.correctionKind !== 'project' || !record.oldValue || !record.newValue) continue;
      aliasMap.set(normalizeText(record.oldValue), record.newValue);
      const target = records.find((entry) => (entry.kind === 'entity' || entry.kind === 'location') && normalizeText(entry.value) === normalizeText(record.newValue!));
      if (target && !target.aliases.includes(record.oldValue)) target.aliases.push(record.oldValue);
    }
    const merged = new Map<string, StructuredExtractionRecord>();
    const promiseRecords: StructuredExtractionRecord[] = [];
    for (const record of records) {
      let value = record.value;
      if (record.kind === 'entity' || record.kind === 'location' || record.kind === 'correction') {
        const mapped = aliasMap.get(normalizeText(value));
        if (mapped && record.kind !== 'correction') value = mapped;
      }
      if (record.source === 'model' && (record.kind === 'entity' || record.kind === 'location')) {
        const valueNorm = normalizeText(value);
        for (const other of records) {
          if (other.source === 'model' || other.kind !== record.kind) continue;
          const otherNorm = normalizeText(other.value);
          if (otherNorm.length < 2 || otherNorm === valueNorm) continue;
          if (valueNorm.includes(otherNorm) || otherNorm.includes(valueNorm)) {
            value = other.value;
            break;
          }
        }
      }
      if (record.kind === 'entity' || record.kind === 'location') {
        if (GENERIC_ENTITY.test(value) || GENERIC_PLACE.test(value) || isSensitiveValue(value)) continue;
      }
      if (record.kind === 'promise') {
        const key = promiseMergeKey(record, promiseMeta.get(record));
        const current = promiseRecords.find((entry) => promiseMergeKey(entry, promiseMeta.get(entry)) === key && evidenceOverlaps(entry.evidenceEventIds, record.evidenceEventIds));
        if (!current) {
          const stored = { ...record, value, aliases: [...record.aliases], evidenceEventIds: uniqueSortedEvidence(record.evidenceEventIds) };
          const meta = promiseMeta.get(record);
          if (meta) promiseMeta.set(stored, { ...meta });
          promiseRecords.push(stored);
          continue;
        }
        current.confidence = Math.max(current.confidence, record.confidence);
        current.source = current.source === 'model' || record.source === 'model' ? 'model' : 'rule';
        current.evidenceEventIds = uniqueSortedEvidence([...current.evidenceEventIds, ...record.evidenceEventIds]);
        current.aliases = Array.from(new Set([...current.aliases, ...record.aliases]));
        current.occurredAt = Math.min(current.occurredAt, record.occurredAt);
        current.validFrom = Math.min(current.validFrom, record.validFrom);
        continue;
      }
      const key = record.kind === 'correction'
        ? `correction:${normalizeText(record.oldValue ?? '')}:${normalizeText(record.newValue ?? value)}`
        : `${record.kind}:${normalizeText(value)}`;
      const current = merged.get(key);
      if (!current) {
        merged.set(key, { ...record, value, aliases: [...record.aliases], evidenceEventIds: uniqueSortedEvidence(record.evidenceEventIds) });
        continue;
      }
      current.confidence = Math.max(current.confidence, record.confidence);
      current.source = current.source === 'model' || record.source === 'model' ? 'model' : 'rule';
      current.evidenceEventIds = Array.from(new Set([...current.evidenceEventIds, ...record.evidenceEventIds]));
      current.aliases = Array.from(new Set([...current.aliases, ...record.aliases]));
      if (!current.entityKind && record.entityKind) current.entityKind = record.entityKind;
      current.occurredAt = Math.min(current.occurredAt, record.occurredAt);
      current.validFrom = Math.min(current.validFrom, record.validFrom);
    }
    for (const pair of aliasPairs) {
      const canonical = aliasMap.get(normalizeText(pair.alias)) ?? pair.canonical;
      const target = [...merged.values()].find((record) => (record.kind === 'entity' || record.kind === 'location') && normalizeText(record.value) === normalizeText(canonical));
      if (target && !target.aliases.some((alias) => normalizeText(alias) === normalizeText(pair.alias))) target.aliases.push(pair.alias);
      const mapped = merged.get(`entity:${normalizeText(pair.canonical)}`) ?? merged.get(`location:${normalizeText(canonical)}`);
      if (mapped && !mapped.aliases.some((alias) => normalizeText(alias) === normalizeText(pair.alias))) mapped.aliases.push(pair.alias);
    }
    for (const record of merged.values()) {
      if (record.kind !== 'correction') continue;
      if (record.correctionKind === 'project' && record.oldValue && record.newValue) {
        aliasMap.set(normalizeText(record.oldValue), record.newValue);
        const target = merged.get(`entity:${normalizeText(record.newValue)}`);
        if (target && !target.aliases.includes(record.oldValue)) target.aliases.push(record.oldValue);
      }
      const eventText = eventById.get(record.evidenceEventIds[0] ?? '') ? eventTextForMemory(eventById.get(record.evidenceEventIds[0]!)!) : '';
      const hints = new Set<string>();
      for (const other of merged.values()) {
        if (other.kind !== 'entity' && other.kind !== 'location') continue;
        for (const key of [other.value, ...other.aliases]) {
          if (!key || key === record.oldValue || key === record.newValue) continue;
          if (key.length >= 2 && eventText.includes(key)) hints.add(key);
        }
      }
      record.subjectHints = [...hints].slice(0, 4);
    }

    for (const record of promiseRecords) {
      record.evidenceEventIds = uniqueSortedEvidence(record.evidenceEventIds);
      record.id = recordId('promise', projectId, `${record.owner ?? ''}:${record.value}`, record.evidenceEventIds);
    }
    const kept = [...merged.values(), ...promiseRecords].filter((record) => record.attached && record.confidence >= STRUCTURED_EXTRACTION_ATTACH_CONFIDENCE);
    for (const correction of kept) {
      if (correction.kind !== 'correction' || !correction.oldValue || !correction.newValue) continue;
      if (correction.correctionKind !== 'location' && correction.correctionKind !== 'project' && correction.correctionKind !== 'attribute') continue;
      for (const record of kept) {
        if (record.kind === 'correction') continue;
        if (correction.correctionKind === 'location' && record.kind !== 'location') continue;
        if (correction.correctionKind !== 'location' && record.kind !== 'entity') continue;
        if (normalizeText(record.value) === normalizeText(correction.oldValue)) record.validTo = correction.validFrom;
      }
    }
    const recordKey = (record: StructuredExtractionRecord): string => record.kind === 'correction'
      ? `correction:${normalizeText(record.oldValue ?? '')}:${normalizeText(record.newValue ?? '')}`
      : `${record.kind}:${record.owner ? `${record.owner}:` : ''}${normalizeText(record.value)}`;
    const promiseMetaFor = (record: StructuredExtractionRecord): { recipient: string; agentId: string } => {
      const cached = promiseMeta.get(record);
      if (cached) return cached;
      const ids = uniqueSortedEvidence(record.evidenceEventIds);
      const evidenceEvents = ids.map((eventId) => this.eventStore.getEvent(eventId));
      if (!record.owner || evidenceEvents.some((event) => !event || (event.projectId ?? '') !== projectId || eventMemoryExcluded(event))) {
        return { recipient: '', agentId: '' };
      }
      const timeZone = this.eventStore.getProjectTimeZone();
      const signals = evidenceEvents.map((event) => {
        if (!event) return null;
        const matches = sourceBackedCommitments({ text: eventTextForMemory(event), role: event.role ?? 'user', occurredAt: event.occurredAt, timeZone, owner: record.owner, content: record.value });
        return matches.length === 1 ? matches[0]! : null;
      });
      const recipient = signals.every((signal) => signal && signal.recipient === signals[0]?.recipient) ? signals[0]?.recipient ?? '' : '';
      let agentId = '';
      if (record.owner === 'agent') {
        const identities = new Set(evidenceEvents.map((event) => event ? eventAgentIdentity(event) : undefined));
        if (identities.size === 1) agentId = [...identities][0] ?? '';
      }
      return { recipient, agentId };
    };
    const keptEvidence = new Set(kept.flatMap((record) => record.evidenceEventIds));
    const preservedNonPromises = options.eventIds
      ? existing.filter((record) => record.kind !== 'promise' && !record.evidenceEventIds.some((eventId) => keptEvidence.has(eventId)))
      : [];
    const preservedPromises = existing.filter((record) => {
      if (record.kind !== 'promise' || !record.attached) return false;
      const ids = uniqueSortedEvidence(record.evidenceEventIds);
      return ids.length > 0 && !ids.every((eventId) => processedPromiseEvents.has(eventId));
    });
    const preservedKeys = new Set(preservedNonPromises.map(recordKey));
    const finalNonPromises = [
      ...preservedNonPromises,
      ...kept.filter((record) => record.kind !== 'promise' && !preservedKeys.has(recordKey(record))),
    ];
    const finalPromiseBuckets = new Map<string, Array<{ record: StructuredExtractionRecord; changed: boolean }>>();
    const newPromiseRecords = new Set(kept.filter((entry) => entry.kind === 'promise'));
    for (const record of [...preservedPromises, ...newPromiseRecords]) {
      const meta = promiseMetaFor(record);
      const key = promiseMergeKey(record, meta);
      const bucket = finalPromiseBuckets.get(key) ?? [];
      finalPromiseBuckets.set(key, bucket);
      const current = bucket.find((entry) => evidenceOverlaps(entry.record.evidenceEventIds, record.evidenceEventIds));
      if (!current) {
        const needsRewrite = newPromiseRecords.has(record);
        const stored = needsRewrite ? { ...record, aliases: [...record.aliases], evidenceEventIds: uniqueSortedEvidence(record.evidenceEventIds) } : record;
        if (needsRewrite) promiseMeta.set(stored, { ...meta });
        bucket.push({ record: stored, changed: needsRewrite });
        continue;
      }
      current.record.confidence = Math.max(current.record.confidence, record.confidence);
      current.record.source = current.record.source === 'model' || record.source === 'model' ? 'model' : 'rule';
      current.record.evidenceEventIds = uniqueSortedEvidence([...current.record.evidenceEventIds, ...record.evidenceEventIds]);
      current.record.aliases = Array.from(new Set([...current.record.aliases, ...record.aliases]));
      current.record.occurredAt = Math.min(current.record.occurredAt, record.occurredAt);
      current.record.validFrom = Math.min(current.record.validFrom, record.validFrom);
      current.changed = true;
    }
    const finalPromiseEntries = [...finalPromiseBuckets.values()].flat();
    const finalPromises = finalPromiseEntries.map((entry) => entry.record);
    for (const entry of finalPromiseEntries) {
      if (!entry.changed) continue;
      entry.record.id = recordId('promise', projectId, `${entry.record.owner ?? ''}:${entry.record.value}`, entry.record.evidenceEventIds);
    }
    const finalRecords = [...finalNonPromises, ...finalPromises];
    replaceStructuredRecords(database, projectId, finalRecords, now, !options.eventIds);
    this.apply(projectId, finalRecords, now);
    return {
      projectId,
      processedEvents: events.length,
      records: kept.length,
      entities: kept.filter((record) => record.kind === 'entity').length,
      locations: kept.filter((record) => record.kind === 'location').length,
      aliases: aliasPairs.length,
      promises: kept.filter((record) => record.kind === 'promise').length,
      corrections: kept.filter((record) => record.kind === 'correction').length,
      lowConfidenceDropped,
      modelBatches,
    };
  }

  private apply(projectId: string, records: readonly StructuredExtractionRecord[], now: number): void {
    const db = this.eventStore.getDatabase();
    const aliasesByCanonical = new Map<string, Set<string>>();
    for (const record of records) {
      if (record.kind !== 'entity' && record.kind !== 'location') continue;
      const key = normalizeText(record.value);
      const aliases = aliasesByCanonical.get(key) ?? new Set<string>();
      for (const alias of record.aliases) aliases.add(alias);
      aliasesByCanonical.set(key, aliases);
    }
    for (const record of records) {
      if (record.kind !== 'correction' || record.correctionKind !== 'project' || !record.oldValue || !record.newValue) continue;
      const aliases = aliasesByCanonical.get(normalizeText(record.newValue));
      if (aliases) aliases.add(record.oldValue);
    }
    for (const record of records) {
      if (record.kind !== 'entity' && record.kind !== 'location') continue;
      const aliases = [...(aliasesByCanonical.get(normalizeText(record.value)) ?? [])].filter((alias) => normalizeText(alias) !== normalizeText(record.value));
      const hintedType = record.entityKind === 'person' || record.entityKind === 'project' || record.entityKind === 'organization'
        ? record.entityKind
        : record.entityKind === 'company'
          ? 'organization'
          : undefined;
      const type = record.kind === 'location'
        ? 'place'
        : hintedType ?? (/(?:科技|公司|集团|工作室|中心|书店|平台|供应商)$/u.test(record.value)
          ? 'organization'
          : /(?:项目|工程|计划)$/u.test(record.value)
            ? 'project'
            : new RegExp(`^[${SURNAMES}][\\p{Script=Han}]{1,2}$`, 'u').test(record.value) || aliases.length > 0
              ? 'person'
              : 'entity');
      this.entityStore.upsertEntity({
        canonicalName: record.value,
        type,
        aliases,
        metadata: {
          projectId,
          extractionSource: record.source,
          confidence: record.confidence,
          evidenceEventIds: record.evidenceEventIds,
        },
        createdFrom: 'structured_extraction',
        createdAt: now,
      });
    }
    for (const record of records) {
      if (record.kind !== 'correction' || !record.oldValue || !record.newValue) continue;
      mergeMemoryEdge(db, {
        projectId,
        sourceType: 'value',
        sourceId: normalizeText(record.oldValue),
        relationType: 'SUPERSEDES',
        targetType: 'value',
        targetId: normalizeText(record.newValue),
        confidence: record.confidence,
        evidenceEventIds: record.evidenceEventIds,
        status: 'active',
        sourceAuthority: 'structured_extraction',
        supportSourceType: 'structured_correction',
        supportSourceId: record.id,
        validFrom: record.validFrom,
        validTo: null,
        operation: 'replace',
        createdAt: now,
        updatedAt: now,
      });
    }
  }
}
