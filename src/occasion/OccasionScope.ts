import { isImportedMaterial } from '../agent/AgentScopeRules.js';
import type { SensitivityTier } from '../surfacing/SurfacingCandidates.js';
import type { MemoryEvent } from '../types/index.js';

export const OCCASION_CONTRACT_VERSION = 1;

export const OCCASIONS = ['private', 'group', 'public'] as const;
export type Occasion = (typeof OCCASIONS)[number];

export const OCCASION_STRICTEST: Occasion = 'public';

export const OCCASION_MATERIAL_KINDS = ['personal', 'third-party', 'project-public'] as const;
export type OccasionMaterialKind = (typeof OCCASION_MATERIAL_KINDS)[number];

export const OCCASION_ERROR_CODES = ['invalid_channel_binding'] as const;
export type OccasionErrorCode = (typeof OCCASION_ERROR_CODES)[number];

export const CHANNEL_BINDING_FIELDS = ['channelId', 'occasion'] as const;

export const OCCASION_SCOPE_API_METHODS = ['register', 'resolve'] as const;

export interface ChannelBinding {
  readonly channelId: string;
  readonly occasion: Occasion;
}

export interface ResolvedOccasion {
  occasion: Occasion;
  bound: boolean;
  channelId?: string;
}

export interface OccasionMaterial {
  kind: OccasionMaterialKind;
}

export const OCCASION_WITHHOLD_REASONS = ['occasion_private_tier', 'occasion_third_party'] as const;
export type OccasionWithholdReason = (typeof OCCASION_WITHHOLD_REASONS)[number];

export const OCCASION_TRACE_OUTCOMES = ['bound', 'unbound', 'mismatch'] as const;

export interface OccasionDecision {
  allowed: boolean;
  reason?: OccasionWithholdReason;
}

function occasionError(code: OccasionErrorCode, detail?: string): Error {
  return new Error(detail ? `${code}: ${detail}` : code);
}

export class OccasionScope {
  private readonly issued = new WeakSet<ChannelBinding>();
  private readonly byChannel = new Map<string, ChannelBinding>();

  register(input: { channelId: string; occasion: Occasion }): ChannelBinding {
    const channelId = typeof input.channelId === 'string' ? input.channelId.trim() : '';
    if (!channelId) throw occasionError('invalid_channel_binding', 'channelId must be non-empty');
    if (!(OCCASIONS as readonly unknown[]).includes(input.occasion)) {
      throw occasionError('invalid_channel_binding', `occasion must be one of ${OCCASIONS.join(', ')}`);
    }
    const binding: ChannelBinding = Object.freeze({ channelId, occasion: input.occasion });
    this.issued.add(binding);
    this.byChannel.set(channelId, binding);
    return binding;
  }

  resolve(binding: ChannelBinding | undefined): ResolvedOccasion {
    if (!binding || !this.issued.has(binding)) return { occasion: OCCASION_STRICTEST, bound: false };
    const current = this.byChannel.get(binding.channelId);
    if (!current) return { occasion: OCCASION_STRICTEST, bound: false };
    return { occasion: current.occasion, bound: true, channelId: current.channelId };
  }
}

export function isThirdPartyEvent(event: MemoryEvent): boolean {
  if (event.role === 'other') return true;
  const metadata = (event.payload as { metadata?: Record<string, unknown> } | undefined)?.metadata;
  return metadata?.speaker === 'other';
}

export function occasionMaterialOf(events: readonly MemoryEvent[]): OccasionMaterial {
  if (events.length > 0 && events.every((event) => isImportedMaterial(event))) {
    return { kind: 'project-public' };
  }
  if (events.some(isThirdPartyEvent)) return { kind: 'third-party' };
  return { kind: 'personal' };
}

export function occasionVisibility(
  occasion: Occasion,
  tier: SensitivityTier,
  material: OccasionMaterial,
): OccasionDecision {
  if (material.kind === 'project-public') return { allowed: true };
  if (occasion === 'private') return { allowed: true };
  if (tier !== 'daily') return { allowed: false, reason: 'occasion_private_tier' };
  if (material.kind === 'third-party' && occasion === 'public') {
    return { allowed: false, reason: 'occasion_third_party' };
  }
  return { allowed: true };
}
