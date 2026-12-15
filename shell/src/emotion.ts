import { existsSync, readFileSync, writeFileSync } from 'node:fs'; import { join } from 'node:path';
export type Mood = 'good' | 'neutral' | 'low';
export type Energy = 'high' | 'normal' | 'tired';
export interface EmotionHistoryEntry { at: number; kind: string; mood: Mood; energy: Energy; reason: string; }
export interface EmotionState { mood: Mood; energy: Energy; reason: string; since: number; monologue: string; history: EmotionHistoryEntry[]; }
const DECAY_MS = 6 * 60 * 60_000; const MAX_HISTORY = 50;
const PRAISE = /(谢谢|辛苦|做得好|真棒|你很棒|干得漂亮|厉害|贴心|帮大忙|有你真好|聪明)/u; const INSULT = /(你真笨|笨死了|没用|废物|烦死了.*你|讨厌你|错了|不对|别自作主张|听不懂吗|没帮上忙)/u;
export class EmotionStore {
  private readonly path: string;
  constructor(dataDir: string) { this.path = join(dataDir, 'emotion.json'); }
  read(): EmotionState { try { const p: any = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : {}; return { mood: p.mood === 'good' || p.mood === 'low' ? p.mood : 'neutral', energy: p.energy === 'high' || p.energy === 'tired' ? p.energy : 'normal', reason: String(p.reason ?? '平静'), since: Number(p.since ?? Date.now()), monologue: String(p.monologue ?? '我在，慢慢来。'), history: Array.isArray(p.history) ? p.history : [] }; } catch { return { mood: 'neutral', energy: 'normal', reason: '平静', since: Date.now(), monologue: '我在，慢慢来。', history: [] }; } }
  private write(state: EmotionState): void { try { writeFileSync(this.path, `${JSON.stringify(state)}\n`, { mode: 0o600 }); } catch {} }
  current(at = Date.now()): EmotionState { const state = this.read(); if (state.mood !== 'neutral' && at - state.since >= DECAY_MS) return this.set('decay', 'neutral', 'normal', '时间过去，心情回落平稳', '缓一缓就好，我还在。', at); return state; }
  private set(kind: string, mood: Mood, energy: Energy, reason: string, monologue: string, at: number): EmotionState { const state = this.read(); const next: EmotionState = { mood, energy, reason, since: at, monologue, history: [...state.history, { at, kind, mood, energy, reason }].slice(-MAX_HISTORY) }; this.write(next); return next; }
  observeUser(text: string, at: number): EmotionState { if (/(重置心情|心情重置|别不开心了|重新开始心情)/u.test(text)) return this.reset(at); if (PRAISE.test(text)) return this.set('praise', 'good', 'high', '被主人夸了', '今天挺开心，想多说两句。', at); if (INSULT.test(text)) return this.set('insult', 'low', 'tired', '被主人责备/纠正', '有点低落，但手头的事照做。', at); return this.current(at); }
  observeOutcome(ok: boolean, at: number): EmotionState { return ok ? this.set('task_success', 'good', 'high', '任务顺利做完', '做成一件事，心里踏实。', at) : this.set('task_failure', 'low', 'tired', '任务没做成', '没做好，先记下来，下次补上。', at); }
  note(kind: string, reason: string, monologue: string, mood: Mood = 'neutral', energy: Energy = 'normal', at = Date.now()): EmotionState { return this.set(kind, mood, energy, reason, monologue, at); }
  reset(at = Date.now()): EmotionState { return this.set('owner_reset', 'neutral', 'normal', '主人重置了心情', '好，重新出发。', at); }
  history(): EmotionHistoryEntry[] { return this.current().history; }
  line(at = Date.now()): string { const s = this.current(at); return ['<emotion>', `mood: ${s.mood}`, `energy: ${s.energy}`, `reason: ${s.reason}`, `since: ${new Date(s.since).toISOString()}`, `monologue: ${s.monologue}`, '情绪只影响语气与分享倾向；不影响判断、安全边界、工具能力或承诺可靠性，也不得用来操纵主人。', '</emotion>'].join('\n'); }
}
