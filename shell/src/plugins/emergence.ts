import type { KernelAgentMemoryBackend, SensitivityTier, SurfacingDecisionTrace, SurfacingFreshness, SurfacingSource } from 'cogmem';
import type { TraceLog } from '../trace.ts';
import type { NativePlugin } from './host.ts';
export interface EmergenceConfig {
  limit: number;
}
export const FIRST_CLASS_PROACTIVE_SOURCES: readonly SurfacingSource[] = [
  'commitment',
  'prospective-memory',
  'wake-intention',
];
export interface EmergenceCandidate {
  id: string;
  text: string;
  reason: string;
  source: SurfacingSource;
  sensitivity: SensitivityTier;
  confidence: number;
  freshness: SurfacingFreshness;
  observedAt: number;
  sourceRefs: Array<{ eventId?: string; sourceId?: string; contentHash?: string }>;
  decisionTrace: SurfacingDecisionTrace;
}
export interface EmergenceWithheld {
  id: string;
  source: SurfacingSource;
  sensitivity: SensitivityTier;
  reason: string;
  decisionTrace: SurfacingDecisionTrace;
}
export interface EmergenceDecision {
  mode: 'surfacing';
  channel: 'proactive';
  occasion: string;
  candidates: EmergenceCandidate[];
  suppressed: Array<{ id: string; reason: string }>;
  withheld: EmergenceWithheld[];
  excluded: Array<{ id: string; source: SurfacingSource; reason: string }>;
  decidedAt: number;
}
export class EmergenceService {
  constructor(
    private readonly backend: KernelAgentMemoryBackend,
    private readonly options: { agentId: string; projectId: string; trace?: TraceLog; config?: Partial<EmergenceConfig> },
  ) {}
  private get limit(): number {
    return this.options.config?.limit ?? 10;
  }
  hasDue(now = Date.now()): boolean {
    try {
      if (this.backend.nextWakeAt({ projectId: this.options.projectId, agentId: this.options.agentId, now }) === now) return true;
      return this.backend.listCommitments({
        projectId: this.options.projectId,
        now,
        statuses: ['due_soon', 'overdue'],
      }).length > 0;
    } catch {
      return true;
    }
  }
  decide(now = Date.now()): EmergenceDecision {
    const result = this.backend.surfacingCandidates({
      projectId: this.options.projectId,
      channel: 'proactive',
      now,
      limit: this.limit,
    });
    const candidates: EmergenceCandidate[] = [];
    const withheld: EmergenceWithheld[] = [];
    const excluded: EmergenceDecision['excluded'] = [];
    for (const item of result.candidates) {
      if (!FIRST_CLASS_PROACTIVE_SOURCES.includes(item.source)) {
        excluded.push({ id: item.candidateId, source: item.source, reason: 'no_due_instant' });
        continue;
      }
      let candidateText = item.content;
      if (item.source === 'commitment') { try { const commitmentId = item.candidateId.startsWith('surfacing:commitment:') ? item.candidateId.slice('surfacing:commitment:'.length) : ''; const entry = commitmentId ? this.backend.listCommitments({ projectId: this.options.projectId, now, limit: 100 }).find((row) => row.commitmentId === commitmentId) : undefined; if (entry?.owner === 'third-party') candidateText = `别人答应你的事（对方欠你，不是你的待办）：${item.content}`; else if (entry?.owner === 'user') candidateText = `你答应别人的事：${item.content}`; } catch {} }
      candidates.push({
        id: item.candidateId,
        text: candidateText,
        reason: item.reason,
        source: item.source,
        sensitivity: item.sensitivity,
        confidence: item.confidence,
        freshness: item.freshness,
        observedAt: item.freshness.observedAt,
        sourceRefs: item.sourceRefs,
        decisionTrace: item.decisionTrace,
      });
    }
    for (const item of result.withheld) {
      if (!FIRST_CLASS_PROACTIVE_SOURCES.includes(item.source)) {
        excluded.push({ id: item.candidateId, source: item.source, reason: 'no_due_instant' });
        continue;
      }
      withheld.push({
        id: item.candidateId,
        source: item.source,
        sensitivity: item.sensitivity,
        reason: item.reason,
        decisionTrace: item.decisionTrace,
      });
    }
    const decision: EmergenceDecision = {
      mode: 'surfacing',
      channel: 'proactive',
      occasion: result.occasion,
      candidates,
      suppressed: withheld.map((item) => ({ id: item.id, reason: item.reason })),
      withheld,
      excluded,
      decidedAt: now,
    };
    this.options.trace?.append('emergence_decision', {
      projectId: this.options.projectId,
      now,
      channel: decision.channel,
      occasion: decision.occasion,
      candidates: candidates.map((candidate) => ({
        id: candidate.id,
        source: candidate.source,
        text: candidate.text,
        sensitivity: candidate.sensitivity,
        steps: candidate.decisionTrace.steps,
      })),
      withheld: withheld.map((item) => ({
        id: item.id,
        source: item.source,
        sensitivity: item.sensitivity,
        reason: item.reason,
        steps: item.decisionTrace.steps,
      })),
      excluded,
    }, now);
    return decision;
  }
}
export function emergencePlugin(options: { agentId: string; projectId: string; config?: Partial<EmergenceConfig> }): NativePlugin {
  return {
    name: 'emergence',
    inject: ['memory', 'trace'],
    provide: ['emergence'],
    apply(ctx) {
      const service = new EmergenceService(ctx.getService<KernelAgentMemoryBackend>('memory'), {
        agentId: options.agentId,
        projectId: options.projectId,
        trace: ctx.getService<TraceLog>('trace'),
        config: options.config,
      });
      ctx.provide('emergence', service);
    },
  };
}
