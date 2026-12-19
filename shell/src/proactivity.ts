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
export type ProactivityOutcome = 'delivered' | 'duplicate' | 'quiet' | 'cooldown' | 'degraded' | 'irrelevant' | 'budget' | 'judge_unavailable';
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
const QUIET_START_MINUTES = 6 * 60 + 30;
const QUIET_END_MINUTES = 21 * 60 + 30;
const COOLDOWN_MS = 6 * 60 * 60_000;
const DAILY_LIMIT = 3;
const LEDGER_MAX = 200;
export class ProactivityFilter {
  private readonly ledgerPath: string;
  constructor(private readonly options: { dataDir: string; timeZone?: string; resting?: (now: number) => boolean; judge?: (candidate: ProactivityCandidate) => Promise<{ related: boolean; reason: string } | undefined>; limit?: number }) {
    this.ledgerPath = join(options.dataDir, 'proactivity.json');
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
        if (ledger.count >= (this.options.limit ?? DAILY_LIMIT)) { outcomes.push({ candidate, outcome: 'budget', detail: 'daily proactive limit reached' }); continue; }
        ledger.said[key] = now;
        ledger.saidSources[candidate.source ?? 'unknown'] = now;
        ledger.count += 1;
        admitted.push(candidate);
      }
      outcomes.push({ candidate, outcome: outcome.outcome, ...(outcome.detail === undefined ? {} : { detail: outcome.detail }) });
      ledger.entries.push({ at: now, key, outcome: outcome.outcome, ...(outcome.detail === undefined ? {} : { detail: outcome.detail }) });
    }
    if (outcomes.some((entry) => entry.outcome === 'budget')) {
      const summaryCandidate = { id: `proactivity-summary:${day}`, text: `今天还有 ${outcomes.length} 条事项想告诉你。`, reason: '合并摘要', source: 'proactivity-summary' as const };
      if (!ledger.said[this.keyOf(summaryCandidate)]) { ledger.said[this.keyOf(summaryCandidate)] = now; admitted.push(summaryCandidate); ledger.entries.push({ at: now, key: this.keyOf(summaryCandidate), outcome: 'delivered', detail: 'merged summary' }); }
    }
    ledger.entries = ledger.entries.slice(-LEDGER_MAX);
    this.write(ledger);
    return { outcomes, admitted };
  }
  private async check(candidate: ProactivityCandidate, key: string, ledger: Ledger, now: number): Promise<{ outcome: ProactivityOutcome; detail?: string }> {
    if (candidate.source !== 'commitment' && ledger.said[key] !== undefined) return { outcome: 'duplicate' };
    if (candidate.source !== 'wake-intention' && ((ledger.ignored[candidate.id] ?? 0) >= 2 || (ledger.ignoredSources[candidate.source ?? 'unknown'] ?? 0) >= 2)) return { outcome: 'degraded', detail: '同一来源已忽略两次' };
    if (!candidate.urgent && !this.inWindow(now)) return { outcome: 'quiet' };
    if (!candidate.urgent && this.options.resting?.(now) === true) return { outcome: 'quiet', detail: '宠物在休息' };
    const last = ledger.saidSources[candidate.source ?? 'unknown'] ?? ledger.said[key];
    if (!candidate.urgent && candidate.source !== 'wake-intention' && candidate.source !== 'commitment' && last !== undefined && now - last < COOLDOWN_MS) return { outcome: 'cooldown', detail: '同一来源 6 小时内已送达' };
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
    return minutes >= QUIET_START_MINUTES && minutes < QUIET_END_MINUTES;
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
