import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export interface ProactivityCandidate {
  id: string;
  text: string;
  reason: string;
  source?: string;
  urgent?: boolean;
  observedAt?: number;
}
export type ProactivityOutcome = 'delivered' | 'duplicate' | 'quiet' | 'cooldown' | 'degraded' | 'irrelevant' | 'budget' | 'judge_unavailable' | 'off';
export interface ProactivityDecision {
  outcomes: Array<{ candidate: ProactivityCandidate; outcome: ProactivityOutcome; detail?: string }>;
  admitted: ProactivityCandidate[];
  summary?: ProactivityCandidate;
}
interface Ledger {
  said: Record<string, number>;
  ignored: Record<string, number>;
  ignoredSources: Record<string, number>;
  saidSources: Record<string, number>;
  day: string;
  count: number;
  entries: Array<{ at: number; key: string; outcome: ProactivityOutcome; detail?: string }>;
}
const LEDGER_MAX = 200;
const HOUR_MS = 60 * 60_000;
const MINUTE_MS = 60_000;
export interface ProactivityProfile {
  name: string;
  dailyLimit: number;
  cooldownMs: number;
  cooldownLabel: string;
  windowStartMinutes: number;
  windowEndMinutes: number;
  line: string;
}
export const PROACTIVITY_LEVELS: readonly ProactivityProfile[] = [
  { name: '从不', dailyLimit: 0, cooldownMs: 6 * HOUR_MS, cooldownLabel: '6 小时', windowStartMinutes: 0, windowEndMinutes: 0, line: '主动性档位：从不——不主动开口，只在主人说话后回应。' },
  { name: '安静', dailyLimit: 1, cooldownMs: 12 * HOUR_MS, cooldownLabel: '12 小时', windowStartMinutes: 9 * 60, windowEndMinutes: 19 * 60, line: '主动性档位：安静——一天最多一句话，只在白天，说完就收。' },
  { name: '平衡', dailyLimit: 3, cooldownMs: 6 * HOUR_MS, cooldownLabel: '6 小时', windowStartMinutes: 6 * 60 + 30, windowEndMinutes: 21 * 60 + 30, line: '主动性档位：平衡——真有事情才开口，一天最多三次，一句说完。' },
  { name: '热络', dailyLimit: 5, cooldownMs: 3 * HOUR_MS, cooldownLabel: '3 小时', windowStartMinutes: 7 * 60 + 30, windowEndMinutes: 22 * 60 + 30, line: '主动性档位：热络——可以多说一句，别追问，也别解释自己在关心。' },
  { name: '粘人', dailyLimit: 8, cooldownMs: 30 * MINUTE_MS, cooldownLabel: '30 分钟', windowStartMinutes: 6 * 60, windowEndMinutes: 24 * 60, line: '主动性档位：粘人——想到就轻轻说一句，一天最多八次，短句。' },
];
export const DEFAULT_PROACTIVITY_LEVEL = 2;
export class ProactivityFilter {
  private readonly ledgerPath: string;
  private currentLevel: number;
  constructor(private readonly options: { dataDir: string; timeZone?: string; resting?: (now: number) => boolean; judge?: (candidate: ProactivityCandidate) => Promise<{ related: boolean; reason: string } | undefined>; limit?: number; level?: number }) {
    this.ledgerPath = join(options.dataDir, 'proactivity.json');
    this.currentLevel = options.level ?? DEFAULT_PROACTIVITY_LEVEL;
  }
  get level(): number { return this.currentLevel; }
  set level(value: number) { this.currentLevel = value; }
  line(): string { return this.profile.line; }
  private get profile(): ProactivityProfile {
    return PROACTIVITY_LEVELS[this.currentLevel] ?? PROACTIVITY_LEVELS[DEFAULT_PROACTIVITY_LEVEL]!;
  }
  markIgnored(candidateId: string): void { const ledger = this.read(); ledger.ignored[candidateId] = (ledger.ignored[candidateId] ?? 0) + 1; const source = ledger.entries.find((entry) => entry.key.includes(`:${candidateId}@`))?.key.split(':')[0]; if (source) ledger.ignoredSources[source] = (ledger.ignoredSources[source] ?? 0) + 1; this.write(ledger); }
  dailyCount(now: number): number { const ledger = this.read(); return ledger.day === this.localDay(now) ? ledger.count : 0; }
  entries(limit = 50): Ledger['entries'] {
    return this.read().entries.slice(-limit).reverse();
  }
  async admit(candidates: ProactivityCandidate[], now: number): Promise<ProactivityDecision> {
    const ledger = this.read();
    const day = this.localDay(now);
    if (ledger.day !== day) { ledger.day = day; ledger.count = 0; }
    const outcomes: ProactivityDecision['outcomes'] = [];
    const admitted: ProactivityCandidate[] = [];
    for (const candidate of candidates) {
      const key = this.keyOf(candidate);
      const outcome = await this.check(candidate, key, ledger, now);
      if (outcome.outcome === 'delivered') {
        if (ledger.count >= (this.options.limit ?? this.profile.dailyLimit)) { outcomes.push({ candidate, outcome: 'budget', detail: 'daily proactive limit reached' }); continue; }
        ledger.said[key] = now;
        ledger.saidSources[candidate.source ?? 'unknown'] = now;
        ledger.count += 1;
        admitted.push(candidate);
      }
      outcomes.push({ candidate, outcome: outcome.outcome, ...(outcome.detail === undefined ? {} : { detail: outcome.detail }) });
      ledger.entries.push({ at: now, key, outcome: outcome.outcome, ...(outcome.detail === undefined ? {} : { detail: outcome.detail }) });
    }
    if (outcomes.some((entry) => entry.outcome === 'budget')) {
      const summaryCandidate = { id: `surfacing:proactivity-summary:${day}`, text: `今天还有 ${outcomes.length} 条事项想告诉你。`, reason: '合并摘要', source: 'proactivity-summary' as const };
      if (!ledger.said[this.keyOf(summaryCandidate)]) { ledger.said[this.keyOf(summaryCandidate)] = now; admitted.push(summaryCandidate); ledger.entries.push({ at: now, key: this.keyOf(summaryCandidate), outcome: 'delivered', detail: 'merged summary' }); }
    }
    ledger.entries = ledger.entries.slice(-LEDGER_MAX);
    this.write(ledger);
    return { outcomes, admitted };
  }
  private async check(candidate: ProactivityCandidate, key: string, ledger: Ledger, now: number): Promise<{ outcome: ProactivityOutcome; detail?: string }> {
    if (this.profile.dailyLimit === 0) return { outcome: 'off' };
    if (candidate.source !== 'commitment' && ledger.said[key] !== undefined) return { outcome: 'duplicate' };
    if (candidate.source !== 'wake-intention' && ((ledger.ignored[candidate.id] ?? 0) >= 2 || (ledger.ignoredSources[candidate.source ?? 'unknown'] ?? 0) >= 2)) return { outcome: 'degraded', detail: '同一来源已忽略两次' };
    if (!candidate.urgent && !this.inWindow(now)) return { outcome: 'quiet' };
    if (!candidate.urgent && this.options.resting?.(now) === true) return { outcome: 'quiet', detail: '宠物在休息' };
    const last = ledger.saidSources[candidate.source ?? 'unknown'] ?? ledger.said[key];
    if (!candidate.urgent && candidate.source !== 'wake-intention' && candidate.source !== 'commitment' && last !== undefined && now - last < this.profile.cooldownMs) return { outcome: 'cooldown', detail: `同一来源 ${this.profile.cooldownLabel}内已送达` };
    if (this.options.judge) {
      let verdict: { related: boolean; reason: string } | undefined;
      try { verdict = await this.options.judge(candidate); } catch { verdict = undefined; }
      if (!verdict) return { outcome: 'judge_unavailable' };
      if (!verdict.related) return { outcome: 'irrelevant', detail: verdict.reason };
    }
    return { outcome: 'delivered' };
  }
  private inWindow(now: number): boolean {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: this.options.timeZone ?? 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
    const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
    const minutes = hour * 60 + minute;
    return minutes >= this.profile.windowStartMinutes && minutes < this.profile.windowEndMinutes;
  }
  private localDay(now: number): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.options.timeZone ?? 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
  }
  private keyOf(candidate: ProactivityCandidate): string {
    return `${candidate.source ?? 'unknown'}:${candidate.id || candidate.text.replace(/\s+/gu, ' ').slice(0, 120)}@${candidate.observedAt ?? ''}`;
  }
  private read(): Ledger {
    try {
      const parsed = existsSync(this.ledgerPath) ? JSON.parse(readFileSync(this.ledgerPath, 'utf8')) as Partial<Ledger> : {};
      return { said: parsed.said ?? {}, ignored: parsed.ignored ?? {}, ignoredSources: parsed.ignoredSources ?? {}, saidSources: parsed.saidSources ?? {}, day: parsed.day ?? '', count: Number(parsed.count ?? 0), entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
    } catch {
      return { said: {}, ignored: {}, ignoredSources: {}, saidSources: {}, day: '', count: 0, entries: [] };
    }
  }
  private write(ledger: Ledger): void {
    try { writeFileSync(this.ledgerPath, `${JSON.stringify(ledger)}\n`, { mode: 0o600 }); } catch {}
  }
}
