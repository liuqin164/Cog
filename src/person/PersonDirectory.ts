import type { EntityAttributeRecord, EntityMentionRecord, EntityRecord, EntityRelationRecord, EntityStore } from '../store/EntityStore.js';
import type { EntityGovernanceService, EntityMergeCandidate } from '../entity/EntityGovernanceService.js';

export const PERSON_CONTRACT_VERSION = 1;

export const PERSON_RELATION_TYPES = [
  'spouse_of',
  'partner_of',
  'parent_of',
  'child_of',
  'sibling_of',
  'friend_of',
  'colleague_of',
  'related_to',
] as const;
export type PersonRelationType = (typeof PERSON_RELATION_TYPES)[number];

export const PERSON_FIELDS = [
  'personId',
  'canonicalName',
  'aliases',
  'projectId',
  'status',
  'createdAt',
  'updatedAt',
] as const;

export const PERSON_API_METHODS = [
  'ensurePerson',
  'resolvePerson',
  'getPerson',
  'addAlias',
  'relate',
  'relations',
  'reviseAttribute',
  'attributes',
  'attributeHistory',
  'attachMemory',
  'detachMemory',
  'memories',
  'recall',
  'graph',
  'mergePersons',
  'splitPerson',
] as const;

export const PERSON_ERROR_CODES = [
  'project_id_required',
  'person_name_required',
  'person_alias_required',
  'unknown_person',
  'not_a_person',
  'ambiguous_person_reference',
  'invalid_person_relation_type',
  'person_relation_self',
  'person_attribute_key_required',
  'person_attribute_value_required',
  'person_evidence_neuron_required',
  'person_memory_neuron_required',
  'invalid_limit',
] as const;
export type PersonErrorCode = (typeof PERSON_ERROR_CODES)[number];

export interface PersonRecord {
  personId: string;
  canonicalName: string;
  aliases: string[];
  projectId: string;
  status: 'active' | 'pending_resolution' | 'archived';
  createdAt: number;
  updatedAt: number;
}

export interface PersonAttribute {
  attributeId: string;
  personId: string;
  key: string;
  value: string;
  evidenceNeuronId?: string;
  recordedAt: number;
}

export interface PersonRelation {
  relationId: string;
  fromPersonId: string;
  toPersonId: string;
  relationType: string;
  recordedAt: number;
}

export interface PersonMemory {
  mentionId: string;
  personId: string;
  neuronId: string;
  attachedAt: number;
  content?: string;
}

export interface PersonRecall {
  person: PersonRecord;
  attributes: PersonAttribute[];
  relations: PersonRelation[];
  memories: PersonMemory[];
}

export interface PersonGraphNode {
  id: string;
  kind: 'person';
  label: string;
}

export interface PersonGraphEdge {
  relationId: string;
  from: string;
  to: string;
  relation: string;
  kind: 'relation';
}

export interface PersonGraph {
  personId: string;
  nodes: PersonGraphNode[];
  edges: PersonGraphEdge[];
}

export type PersonMemoryLookup = (neuronId: string) => { content?: string } | null | undefined;

export interface PersonDirectoryPorts {
  entities: EntityStore;
  governance: EntityGovernanceService;
  lookupMemory?: PersonMemoryLookup;
}

export interface EnsurePersonInput {
  projectId: string;
  name: string;
  aliases?: string[];
  now?: number;
}

export interface RelatePersonsInput {
  projectId: string;
  fromPersonId: string;
  toPersonId: string;
  relationType: string;
  now?: number;
}

export interface RevisePersonAttributeInput {
  personId: string;
  projectId: string;
  key: string;
  value: string;
  sourceNeuronId: string;
  now?: number;
}

export interface AttachPersonMemoryInput {
  personId: string;
  projectId: string;
  neuronId: string;
  now?: number;
}

export interface MergePersonsInput {
  projectId: string;
  sourcePersonId: string;
  targetPersonId: string;
  alias: string;
  evidenceEventIds: string[];
  confidence?: number;
  now?: number;
}

function personError(code: PersonErrorCode, detail?: string): Error {
  return new Error(detail ? `${code}: ${detail}` : code);
}

function requiredText(value: string | undefined, code: PersonErrorCode, detail?: string): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) throw personError(code, detail);
  return trimmed;
}

export class PersonDirectory {
  private readonly entities: EntityStore;
  private readonly governance: EntityGovernanceService;
  private readonly lookupMemory: PersonMemoryLookup | undefined;
  private lastWriteAt = 0;

  constructor(ports: PersonDirectoryPorts) {
    this.entities = ports.entities;
    this.governance = ports.governance;
    this.lookupMemory = ports.lookupMemory;
  }

  ensurePerson(input: EnsurePersonInput): PersonRecord {
    const projectId = requiredText(input.projectId, 'project_id_required');
    const name = requiredText(input.name, 'person_name_required');
    const now = input.now ?? Date.now();
    const record = this.entities.upsertEntity({
      canonicalName: name,
      type: 'person',
      aliases: input.aliases,
      createdFrom: 'person-directory',
      metadata: { projectId },
      createdAt: now,
    });
    return this.toPerson(record, projectId);
  }

  resolvePerson(reference: string, projectId: string): PersonRecord | null {
    const scope = requiredText(projectId, 'project_id_required');
    const text = reference.trim();
    if (!text) return null;
    const redirects = this.mergeRedirects(scope);
    const surfaced = this.surfaceCandidates([
      ...this.entities.listDisambiguationCandidates(text, 'person', { projectId: scope }).map((candidate) => candidate.entity),
      ...this.entities.listByAlias(text, 'person', scope, { inactiveOnly: true }),
    ], redirects);
    if (surfaced.length > 1) {
      throw personError('ambiguous_person_reference', `${text} matches ${surfaced.length} people`);
    }
    const match = surfaced[0];
    return match ? this.toPerson(match, scope, redirects) : null;
  }

  getPerson(personId: string, projectId: string): PersonRecord | null {
    const scope = requiredText(projectId, 'project_id_required');
    const record = this.entities.getByEntityId(personId);
    if (!record || record.type !== 'person') return null;
    if (!this.entities.listProjectScopes(record.entityId).includes(scope)) return null;
    return this.toPerson(record, scope);
  }

  addAlias(personId: string, alias: string, projectId: string, now?: number): PersonRecord {
    const person = this.requirePerson(personId, projectId);
    const text = requiredText(alias, 'person_alias_required');
    this.entities.addAlias(person.personId, text, person.projectId, now ?? Date.now());
    return this.requirePerson(person.personId, person.projectId);
  }

  relate(input: RelatePersonsInput): PersonRelation {
    const from = this.requirePerson(input.fromPersonId, input.projectId);
    const to = this.requirePerson(input.toPersonId, input.projectId);
    if (from.personId === to.personId) throw personError('person_relation_self');
    const relationType = requiredText(input.relationType, 'invalid_person_relation_type');
    if (!(PERSON_RELATION_TYPES as readonly string[]).includes(relationType)) {
      throw personError('invalid_person_relation_type', `expected one of ${PERSON_RELATION_TYPES.join(', ')}`);
    }
    const record = this.entities.addRelation({
      sourceEntityId: from.personId,
      targetEntityId: to.personId,
      relationType,
      projectId: from.projectId,
      createdAt: input.now ?? Date.now(),
    });
    return this.toRelation(record);
  }

  reviseAttribute(input: RevisePersonAttributeInput): PersonAttribute {
    const person = this.requirePerson(input.personId, input.projectId);
    const key = requiredText(input.key, 'person_attribute_key_required');
    const value = requiredText(input.value, 'person_attribute_value_required');
    const sourceNeuronId = requiredText(input.sourceNeuronId, 'person_evidence_neuron_required');
    const current = this.entities.listAttributes(person.personId, key, person.projectId)[0];
    if (current && current.attributeValue === value) return this.toAttribute(current);
    const record = this.entities.addAttribute({
      entityId: person.personId,
      attributeKey: key,
      attributeValue: value,
      sourceNeuronId,
      createdAt: this.nextWriteAt(input.now),
    });
    return this.toAttribute(record);
  }

  attributes(personId: string, projectId: string): PersonAttribute[] {
    const person = this.requirePerson(personId, projectId);
    const { group } = this.mergedGroup(person.personId, person.projectId);
    const seen = new Set<string>();
    const current: PersonAttribute[] = [];
    for (const member of group) {
      for (const row of this.entities.listAttributes(member, undefined, person.projectId)) {
        if (seen.has(row.attributeKey)) continue;
        seen.add(row.attributeKey);
        current.push(this.toAttribute(row));
      }
    }
    return current.sort((left, right) => right.recordedAt - left.recordedAt);
  }

  attributeHistory(personId: string, key: string, projectId: string): PersonAttribute[] {
    const person = this.requirePerson(personId, projectId);
    const attributeKey = requiredText(key, 'person_attribute_key_required');
    const { group } = this.mergedGroup(person.personId, person.projectId);
    const history: PersonAttribute[] = [];
    for (const member of group) {
      for (const row of this.entities.listAttributes(member, attributeKey, person.projectId)) {
        history.push(this.toAttribute(row));
      }
    }
    return history.sort((left, right) => right.recordedAt - left.recordedAt);
  }

  attachMemory(input: AttachPersonMemoryInput): PersonMemory {
    const person = this.requirePerson(input.personId, input.projectId);
    const neuronId = requiredText(input.neuronId, 'person_memory_neuron_required');
    const existing = this.entities.findMention({
      entityId: person.personId,
      neuronId,
      projectId: person.projectId,
    });
    if (existing) return this.toMemory(existing, person.personId);
    const mention = this.entities.recordMention({
      entityId: person.personId,
      neuronId,
      projectId: person.projectId,
      mentionType: 'attributed',
      createdAt: this.nextWriteAt(input.now),
    });
    return this.toMemory(mention, person.personId);
  }

  detachMemory(input: AttachPersonMemoryInput): boolean {
    const person = this.requirePerson(input.personId, input.projectId);
    const neuronId = requiredText(input.neuronId, 'person_memory_neuron_required');
    return this.entities.removeMention({
      entityId: person.personId,
      neuronId,
      projectId: person.projectId,
      updatedAt: this.nextWriteAt(input.now),
    }) > 0;
  }

  memories(personId: string, projectId: string, limit: number = 50): PersonMemory[] {
    const person = this.requirePerson(personId, projectId);
    if (!Number.isInteger(limit) || limit <= 0) throw personError('invalid_limit', String(limit));
    const { group } = this.mergedGroup(person.personId, person.projectId);
    const seen = new Set<string>();
    const memories: PersonMemory[] = [];
    for (const member of group) {
      for (const mention of this.entities.listTimeline({
        entityId: member,
        projectId: person.projectId,
        limit: limit * 2,
        includeInactive: true,
      })) {
        if (!mention.neuronId || seen.has(mention.neuronId)) continue;
        seen.add(mention.neuronId);
        memories.push(this.toMemory(mention, person.personId));
      }
    }
    return memories.sort((left, right) => right.attachedAt - left.attachedAt).slice(0, limit);
  }

  recall(personId: string, options: { projectId: string; memoryLimit?: number }): PersonRecall {
    const person = this.requirePerson(personId, options.projectId);
    return {
      person,
      attributes: this.attributes(person.personId, person.projectId),
      relations: this.relations(person.personId, person.projectId),
      memories: this.memories(person.personId, person.projectId, options.memoryLimit ?? 50),
    };
  }

  graph(personId: string, options: { projectId: string }): PersonGraph {
    const person = this.requirePerson(personId, options.projectId);
    const nodes = new Map<string, PersonGraphNode>([[person.personId, { id: person.personId, kind: 'person', label: person.canonicalName }]]);
    const edges: PersonGraphEdge[] = [];
    for (const relation of this.relations(person.personId, person.projectId)) {
      for (const id of [relation.fromPersonId, relation.toPersonId]) {
        if (nodes.has(id)) continue;
        const other = this.entities.getByEntityId(id);
        nodes.set(id, { id, kind: 'person', label: other?.canonicalName ?? id });
      }
      edges.push({
        relationId: relation.relationId,
        from: relation.fromPersonId,
        to: relation.toPersonId,
        relation: relation.relationType,
        kind: 'relation',
      });
    }
    return { personId: person.personId, nodes: [...nodes.values()], edges };
  }

  relations(personId: string, projectId: string): PersonRelation[] {
    const person = this.requirePerson(personId, projectId);
    const { group, redirects } = this.mergedGroup(person.personId, person.projectId);
    const seen = new Set<string>();
    const relations: PersonRelation[] = [];
    for (const member of group) {
      for (const relation of this.entities.listRelations(member, undefined, person.projectId)) {
        if (!this.isPerson(relation.sourceEntityId) || !this.isPerson(relation.targetEntityId)) continue;
        const from = this.survivorId(relation.sourceEntityId, redirects);
        const to = this.survivorId(relation.targetEntityId, redirects);
        if (from === to) continue;
        const key = `${from}\0${to}\0${relation.relationType}`;
        if (seen.has(key)) continue;
        seen.add(key);
        relations.push(this.toRelation({ ...relation, sourceEntityId: from, targetEntityId: to }));
      }
    }
    return relations;
  }

  mergePersons(input: MergePersonsInput): EntityMergeCandidate {
    const source = this.requirePerson(input.sourcePersonId, input.projectId);
    const target = this.requirePerson(input.targetPersonId, input.projectId);
    if (source.personId === target.personId) throw personError('person_relation_self');
    const candidate = this.governance.proposeMerge({
      projectId: source.projectId,
      sourceEntityId: source.personId,
      targetEntityId: target.personId,
      alias: requiredText(input.alias, 'person_alias_required'),
      confidence: input.confidence ?? 0.99,
      evidenceEventIds: input.evidenceEventIds,
      now: input.now,
    });
    return candidate.status === 'approved' ? this.governance.apply(candidate.candidateId, input.now) : candidate;
  }

  splitPerson(mergeCandidateId: string, projectId: string, now?: number): EntityMergeCandidate {
    const scope = requiredText(projectId, 'project_id_required');
    const candidate = this.governance.get(mergeCandidateId);
    if (!candidate || candidate.projectId !== scope) {
      throw personError('unknown_person', `merge candidate ${mergeCandidateId} is not in project ${scope}`);
    }
    return this.governance.revert(mergeCandidateId, now);
  }

  private toRelation(relation: EntityRelationRecord): PersonRelation {
    return {
      relationId: relation.relationId,
      fromPersonId: relation.sourceEntityId,
      toPersonId: relation.targetEntityId,
      relationType: relation.relationType,
      recordedAt: relation.createdAt,
    };
  }

  private requirePerson(personId: string, projectId: string): PersonRecord {
    const scope = requiredText(projectId, 'project_id_required');
    const record = this.entities.getByEntityId(personId);
    if (!record) throw personError('unknown_person', personId);
    if (record.type !== 'person') throw personError('not_a_person', `${record.entityId} is ${record.type}`);
    if (!this.entities.listProjectScopes(record.entityId).includes(scope)) {
      throw personError('unknown_person', `${personId} is not in project ${scope}`);
    }
    return this.toPerson(record, scope);
  }

  private isPerson(entityId: string): boolean {
    return this.entities.getByEntityId(entityId)?.type === 'person';
  }

  private mergeRedirects(projectId: string): Map<string, string> {
    return new Map(this.governance.listMergeRedirects(projectId)
      .map(({ sourceEntityId, targetEntityId }) => [sourceEntityId, targetEntityId]));
  }

  private surface(entity: EntityRecord, redirects: Map<string, string>): EntityRecord | null {
    let current = entity.entityId;
    const visited = new Set<string>([current]);
    while (redirects.has(current)) {
      const next = redirects.get(current)!;
      if (visited.has(next)) return null;
      visited.add(next);
      current = next;
    }
    const record = current === entity.entityId ? entity : this.entities.getByEntityId(current);
    return record?.status === 'active' ? record : null;
  }

  private surfaceCandidates(entities: EntityRecord[], redirects: Map<string, string>): EntityRecord[] {
    const byId = new Map<string, EntityRecord>();
    for (const entity of entities) {
      const resolved = this.surface(entity, redirects);
      if (resolved) byId.set(resolved.entityId, resolved);
    }
    return [...byId.values()];
  }

  private survivorId(entityId: string, redirects: Map<string, string>): string {
    const record = this.entities.getByEntityId(entityId);
    return record ? this.surface(record, redirects)?.entityId ?? entityId : entityId;
  }

  private mergedGroup(personId: string, projectId: string, known?: Map<string, string>): { group: string[]; redirects: Map<string, string> } {
    const redirects = known ?? this.mergeRedirects(projectId);
    const reverse = new Map<string, string[]>();
    for (const [source, target] of redirects) {
      const sources = reverse.get(target) ?? [];
      sources.push(source);
      reverse.set(target, sources);
    }
    const group = [personId];
    const seen = new Set(group);
    for (let index = 0; index < group.length; index += 1) {
      for (const source of reverse.get(group[index]!) ?? []) {
        if (seen.has(source)) continue;
        seen.add(source);
        group.push(source);
      }
    }
    return { group, redirects };
  }

  private nextWriteAt(now?: number): number {
    const next = Math.max(now ?? Date.now(), this.lastWriteAt + 1);
    this.lastWriteAt = next;
    return next;
  }

  private toPerson(record: EntityRecord, projectId: string, redirects?: Map<string, string>): PersonRecord {
    const { group } = this.mergedGroup(record.entityId, projectId, redirects);
    const names: string[] = [];
    for (const member of group) {
      for (const alias of this.entities.listAliases(member, projectId)) {
        if (!names.includes(alias)) names.push(alias);
      }
    }
    return {
      personId: record.entityId,
      canonicalName: record.canonicalName,
      aliases: names.filter((alias) => alias !== record.canonicalName),
      projectId,
      status: record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  private toAttribute(record: EntityAttributeRecord): PersonAttribute {
    return {
      attributeId: record.attributeId,
      personId: record.entityId,
      key: record.attributeKey,
      value: record.attributeValue,
      evidenceNeuronId: record.sourceNeuronId,
      recordedAt: record.updatedAt,
    };
  }

  private toMemory(mention: EntityMentionRecord, personId: string): PersonMemory {
    const neuronId = mention.neuronId!;
    const content = this.lookupMemory?.(neuronId)?.content;
    return {
      mentionId: mention.mentionId,
      personId,
      neuronId,
      attachedAt: mention.createdAt,
      ...(content === undefined ? {} : { content }),
    };
  }
}
