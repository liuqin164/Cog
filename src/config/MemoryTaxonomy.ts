import { ACTION_KIND_RULES, type ActionKindRule } from '../utils/ActionKindRegistry.js';
import { escapeRegExp } from '../utils/Values.js';
import { DEFAULT_EPISODE_TYPES } from '../episode/EpisodeTypes.js';
import { RELATION_ENDPOINTS_TEXT } from '../semantic/RelationConstraintRegistry.js';
import { MEMORY_FRAME_EPISODE_KINDS } from '../semantic/MemoryFrameTypes.js';

export interface TaxonomyKind {
  id: string;
  description: string;
}

export interface TaxonomyRule {
  id: string;
  pattern: RegExp;
}

export interface MemoryTaxonomy {
  episodeKinds: TaxonomyKind[];
  episodeTypes: string[];
  memoryKindRules: TaxonomyRule[];
  actionKinds: Array<ActionKindRule & { description: string }>;
  relationNames: string[];
  relationEndpointsText: string;
}

const EPISODE_KIND_DESCRIPTIONS: Record<string, string> = {
  discussion: 'A conversation about a subject, without a decision or an action.',
  operation: 'Something was done — installed, configured, restarted, run.',
  decision: 'A choice was made and settled.',
  correction: 'An earlier statement was corrected.',
  diagnostic: 'A problem was investigated, with findings.',
  planning: 'What will be done, as opposed to what was.',
  status_update: 'A progress report with no decision or action of its own.',
  preference: 'A stated like or dislike.',
  other: 'None of the above.',
};

const ACTION_KIND_DESCRIPTIONS: Record<string, string> = {
  started: 'Something was started.', installed: 'Something was installed.', configured: 'Something was configured.',
  restarted: 'Something was restarted.', stopped: 'Something was stopped.', operated: 'Something was run or handled.',
  implemented: 'Something was built, fixed, released or merged.', reviewed: 'Something was reviewed or checked.',
  decided: 'A decision was recorded as an action.', debugged: 'Something was debugged or investigated.',
};

const PRESENTATION_MEMORY_KIND_RULES: TaxonomyRule[] = [
  { id: 'bug', pattern: /(bug|问题|卡死|failure|故障|错误|报错)/i },
  { id: 'decision', pattern: /(decision|决定|方案|结论)/i },
  { id: 'plan', pattern: /(计划|下一步|策略|plan)/i },
];

const PRESENTATION_RELATION_NAMES = [
  'PARTICIPATED_IN', 'PERFORMED', 'INVOLVES', 'PART_OF_PROJECT', 'PART_OF_EVENT', 'ABOUT_TOPIC', 'ADDRESSES_ISSUE',
  'ADVANCES_TASK', 'DEPENDS_ON', 'BLOCKED_BY', 'OCCURRED_ON', 'OCCURRED_IN', 'LOCATED_AT', 'HAS_STATE',
  'CHANGED_FROM', 'CHANGED_TO', 'BROADER_THAN', 'NARROWER_THAN', 'SAME_EVENT', 'SAME_ISSUE', 'FOLLOWS_UP',
  'RELATED_TO', 'CORRECTS', 'CONTRADICTS', 'SUPERSEDES', 'SUPPORTED_BY', 'DERIVED_FROM', 'LIKES', 'FRIEND_OF',
  'FAMILY_OF',
];

function actionKindsFromRegistry(): Array<ActionKindRule & { description: string }> {
  return ACTION_KIND_RULES.map((rule) => ({ ...rule, description: ACTION_KIND_DESCRIPTIONS[rule.kind] ?? '' }));
}

function actionKindsFromConfig(entries: Array<Record<string, unknown>>): Array<ActionKindRule & { description: string }> {
  const known = new Map(ACTION_KIND_RULES.map((rule) => [rule.kind, rule] as const));
  return entries.map((entry) => {
    const kind = String(entry.kind);
    const base = known.get(kind);
    const label = typeof entry.label === 'string' && entry.label.trim() ? entry.label : base?.label ?? kind;
    const verb = typeof entry.verb === 'string' && entry.verb.trim() ? entry.verb : base?.verb ?? kind;
    const patternSource = typeof entry.pattern === 'string' && entry.pattern.trim() ? entry.pattern : base?.pattern.source ?? escapeRegExp(kind);
    return { kind, label, verb, pattern: new RegExp(patternSource, 'iu'), description: String(entry.description ?? '') };
  });
}

export const DEFAULT_TAXONOMY: MemoryTaxonomy = {
  episodeKinds: MEMORY_FRAME_EPISODE_KINDS.map((id) => ({ id, description: EPISODE_KIND_DESCRIPTIONS[id] ?? '' })),
  episodeTypes: [...DEFAULT_EPISODE_TYPES],
  memoryKindRules: PRESENTATION_MEMORY_KIND_RULES,
  actionKinds: actionKindsFromRegistry(),
  relationNames: PRESENTATION_RELATION_NAMES,
  relationEndpointsText: RELATION_ENDPOINTS_TEXT,
};

export interface TaxonomyValidation {
  ok: boolean;
  reasons: string[];
}

export function validateTaxonomy(input: unknown): TaxonomyValidation {
  const reasons: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, reasons: ['taxonomy_must_be_an_object'] };
  const allowed = new Set(['episode_kinds', 'action_kinds', 'relation_names']);
  for (const key of Object.keys(input as Record<string, unknown>)) {
    if (!allowed.has(key)) reasons.push(`unknown_field:${key}`);
  }
  const list = (value: unknown, field: string): Array<Record<string, unknown>> => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) { reasons.push(`${field}_must_be_an_array`); return []; }
    if (value.length === 0) reasons.push(`${field}_must_not_be_empty`);
    return value as Array<Record<string, unknown>>;
  };
  const checkIds = (entries: Array<Record<string, unknown>>, field: string, idKey: string) => {
    const seen = new Set<string>();
    for (const entry of entries) {
      const id = typeof entry?.[idKey] === 'string' ? String(entry[idKey]).trim() : '';
      if (!id) { reasons.push(`${field}_entry_without_${idKey}`); continue; }
      if (seen.has(id)) reasons.push(`duplicate_${idKey}:${id}`);
      seen.add(id);
      const description = entry?.description;
      if (description !== undefined && String(description).trim() === '') reasons.push(`empty_description:${id}`);
    }
  };
  const episodeKinds = list((input as Record<string, unknown>).episode_kinds, 'episode_kinds');
  const actionKinds = list((input as Record<string, unknown>).action_kinds, 'action_kinds');
  list((input as Record<string, unknown>).relation_names, 'relation_names');
  checkIds(episodeKinds, 'episode_kinds', 'id');
  checkIds(actionKinds, 'action_kinds', 'kind');
  for (const entry of episodeKinds) {
    if (entry?.description === undefined) reasons.push(`missing_description:${String(entry?.id ?? 'unknown')}`);
  }
  for (const entry of actionKinds) {
    const pattern = entry?.pattern;
    if (pattern === undefined) continue;
    const kind = String(entry?.kind ?? 'unknown');
    if (typeof pattern !== 'string') { reasons.push(`invalid_pattern:${kind}`); continue; }
    try { new RegExp(pattern, 'iu'); } catch { reasons.push(`invalid_pattern:${kind}`); }
  }
  return { ok: reasons.length === 0, reasons };
}

export interface TaxonomyResolution {
  taxonomy: MemoryTaxonomy;
  source: 'default' | 'custom' | 'invalid-fell-back';
  reasons: string[];
}

export function resolveTaxonomy(section: unknown): TaxonomyResolution {
  if (section === undefined || section === null) return { taxonomy: DEFAULT_TAXONOMY, source: 'default', reasons: [] };
  if (typeof section !== 'object' || Array.isArray(section)) {
    return { taxonomy: DEFAULT_TAXONOMY, source: 'invalid-fell-back', reasons: ['taxonomy_must_be_an_object'] };
  }
  if (Object.keys(section as Record<string, unknown>).length === 0) return { taxonomy: DEFAULT_TAXONOMY, source: 'default', reasons: [] };
  const validation = validateTaxonomy(section);
  if (!validation.ok) return { taxonomy: DEFAULT_TAXONOMY, source: 'invalid-fell-back', reasons: validation.reasons };
  const raw = section as Record<string, unknown>;
  const episodeKinds = Array.isArray(raw.episode_kinds) ? raw.episode_kinds as Array<Record<string, unknown>> : undefined;
  const actionKinds = Array.isArray(raw.action_kinds) ? raw.action_kinds as Array<Record<string, unknown>> : undefined;
  const declaredEpisodeKinds = episodeKinds
    ? episodeKinds.map((entry) => ({ id: String(entry.id), description: String(entry.description ?? '') }))
    : undefined;
  return {
    taxonomy: {
      ...DEFAULT_TAXONOMY,
      episodeKinds: declaredEpisodeKinds ?? DEFAULT_TAXONOMY.episodeKinds,
      episodeTypes: declaredEpisodeKinds ? declaredEpisodeKinds.map((kind) => kind.id) : [...DEFAULT_EPISODE_TYPES],
      actionKinds: actionKinds ? actionKindsFromConfig(actionKinds) : DEFAULT_TAXONOMY.actionKinds,
      relationNames: Array.isArray(raw.relation_names) ? raw.relation_names.map(String) : DEFAULT_TAXONOMY.relationNames,
    },
    source: 'custom',
    reasons: [],
  };
}
