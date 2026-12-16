
export interface SupersessionView {
  id: string;
  content: string;
  createdAt?: number;
  orderSeq?: number;
  topicPath?: string;
  tags?: string[];
  projectId?: string;
  hostId?: string;
}

const SUBJECT_TERMINATORS = new Set([
  'is', 'was', 'are', 'were', 'will', 'now', 'scheduled', 'schedules',
  'on', 'at', 'in', 'starts', 'start', 'begins', 'begin', 'moves', 'moved',
  'runs', 'ran', 'happens', 'happened', 'becomes', 'became',
]);

const CJK_VALUE_MARKER = /(?:定在|改到|改在|改成|调整到|调整为|挪到|推迟到|提前到|换到|换成)/u;

const SUBJECT_FILLER = new Set([
  'the', 'a', 'an', 'for', 'of', 'to', 'and', 'or', 'our', 'its', 'their', 'his', 'her',
]);

export function normalizeContentForTopicKey(content: string): string {
  return content
    .replace(/^(correction|update|updated)\s*[:：]\s*/i, '')
    .replace(/^(更正|纠正|已更新)\s*[:：]\s*/, '')
    .trim();
}

export function looksLikeCorrection(content: string): boolean {
  return normalizeContentForTopicKey(content) !== content.trim()
    || /now\s+(?:is|scheduled|on)|现在[:：]\s*(?:是|安排在|为)|supersede|取代|替换|改到|改在|改成|调整到|调整为|挪到|推迟到|提前到|换到|换成/iu.test(content);
}

export function extractTopicKey(view: SupersessionView): string | undefined {
  if (view.topicPath) return view.topicPath;
  for (const tag of view.tags ?? []) {
    if (tag.startsWith('topic:')) return tag.slice(6);
    if (tag.startsWith('canonicalKey:')) return tag.slice(13);
  }
  const normalized = normalizeContentForTopicKey(view.content);
  const marker = CJK_VALUE_MARKER.exec(normalized);
  if (marker && marker.index > 0) {
    const subject = normalized.slice(0, marker.index)
      .replace(/^(?:(?:用户|助手|告知|提到|表示|确认|回复)[，,：:\s]*)+/u, '')
      .replace(/[^\u3400-\u9fff]/gu, '');
    if (subject.length >= 2) return subject;
  }
  const words = normalized.toLowerCase().match(/[a-z0-9\u4e00-\u9fff]{2,}/g) ?? [];
  const subject: string[] = [];
  for (const word of words) {
    if (SUBJECT_TERMINATORS.has(word)) break;
    if (SUBJECT_FILLER.has(word)) continue;
    subject.push(word);
    if (subject.length >= 6) break;
  }
  return subject.length >= 2 ? subject.join(' ') : undefined;
}

export function extractSpeaker(view: SupersessionView): string {
  if (view.hostId) return view.hostId;
  for (const tag of view.tags ?? []) {
    if (tag.startsWith('agent:')) return tag.slice(6);
  }
  return '_';
}

export function filterSuperseded<T>(items: readonly T[], toView: (item: T) => SupersessionView | undefined): T[] {
  if (items.length <= 1) return [...items];
  const groups = new Map<string, Array<{ item: T; view: SupersessionView }>>();
  for (const item of items) {
    const view = toView(item);
    if (!view || view.createdAt === undefined) continue;
    const topicKey = extractTopicKey(view);
    if (!topicKey) continue;
    const key = `${view.projectId ?? ''}|${extractSpeaker(view)}|${topicKey}`;
    const group = groups.get(key) ?? [];
    group.push({ item, view });
    groups.set(key, group);
  }
  const removed = new Set<string>();
  for (const group of groups.values()) {
    if (group.length <= 1) continue;
    group.sort((a, b) => ((b.view.createdAt ?? 0) - (a.view.createdAt ?? 0))
      || ((b.view.orderSeq ?? 0) - (a.view.orderSeq ?? 0)));
    if (!looksLikeCorrection(group[0]!.view.content)) continue;
    for (const entry of group.slice(1)) removed.add(entry.view.id);
  }
  if (removed.size === 0) return [...items];
  return items.filter((item) => {
    const view = toView(item);
    return !view || !removed.has(view.id);
  });
}
