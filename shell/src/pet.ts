import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type PetEventKind = 'feed' | 'gift';
export interface PetEvent { kind: PetEventKind; at: number }
export type PetSleepReason = 'night' | 'fatigue';
export interface PetSnapshot {
  mode: 'pet' | 'robot';
  energy: number;
  satiety: number;
  closeness: number;
  sleeping: boolean;
  sleepReason: PetSleepReason | null;
  lastFedAt?: number;
  lastGiftAt?: number;
}
interface PetState {
  enabled: boolean;
  energy: number;
  satiety: number;
  closeness: number;
  updatedAt: number;
  lastInteractionAt: number;
  events: PetEvent[];
}
const DEFAULT_ENERGY = 70;
const DEFAULT_SATIETY = 70;
const DEFAULT_CLOSENESS = 50;
const HOUR = 60 * 60_000;
const SLEEP_FROM_HOUR = 23;
const SLEEP_UNTIL_HOUR = 7;
const FATIGUE_BELOW = 20;
const IDLE_BEFORE_CLOSENESS_DECAY = 8 * HOUR;
const MAX_EVENTS = 50;
const MAX_TIME = 8.64e15;
const clamp = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

export function readPetMode(dataDir: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(dataDir, 'pet.json'), 'utf8')) as { enabled?: unknown };
    return parsed.enabled === true;
  } catch {
    return false;
  }
}

export class PetStore {
  private readonly path: string;
  private readonly dataDir: string;
  private readonly timeZone: string;
  constructor(options: { dataDir: string; timeZone: string; enabled: () => boolean }) {
    this.path = join(options.dataDir, 'pet.json');
    this.dataDir = options.dataDir;
    this.timeZone = options.timeZone;
    this.enabled = options.enabled;
  }
  private readonly enabled: () => boolean;
  status(at: number): PetSnapshot {
    if (!this.enabled()) return { mode: 'robot', energy: 100, satiety: 100, closeness: 0, sleeping: false, sleepReason: null };
    const { state, sleeping, sleepReason } = this.evolve(this.read(at), at);
    return {
      mode: 'pet',
      energy: state.energy,
      satiety: state.satiety,
      closeness: state.closeness,
      sleeping,
      sleepReason,
      ...(this.lastAt(state, 'feed') === undefined ? {} : { lastFedAt: this.lastAt(state, 'feed') }),
      ...(this.lastAt(state, 'gift') === undefined ? {} : { lastGiftAt: this.lastAt(state, 'gift') }),
    };
  }
  resting(at: number): boolean {
    return this.enabled() && this.status(at).sleeping;
  }
  interact(at: number): void {
    if (!this.enabled()) return;
    const { state } = this.evolve(this.read(at), at);
    this.write({ ...state, closeness: clamp(state.closeness + 1), lastInteractionAt: at, updatedAt: at });
  }
  record(kind: PetEventKind, at: number): PetSnapshot | null {
    if (!this.enabled()) return null;
    const { state } = this.evolve(this.read(at), at);
    const feed = kind === 'feed';
    const next: PetState = {
      ...state,
      energy: clamp(state.energy + (feed ? 5 : 2)),
      satiety: clamp(state.satiety + (feed ? 25 : 0)),
      closeness: clamp(state.closeness + (feed ? 5 : 10)),
      updatedAt: at,
      lastInteractionAt: at,
      events: [...state.events, { kind, at }].slice(-MAX_EVENTS),
    };
    this.write(next);
    return this.status(at);
  }
  setEnabled(enabled: boolean, at: number): boolean {
    const raw = this.read(at);
    const state = raw.enabled ? this.evolve(raw, at).state : raw;
    return this.write({ ...state, updatedAt: at, ...(enabled && !raw.enabled ? { lastInteractionAt: at } : {}) }, enabled);
  }
  line(at: number): string {
    if (!this.enabled()) return '';
    const s = this.status(this.timestamp(at, Date.now()));
    const rhythm = s.sleeping
      ? `sleeping (${s.sleepReason === 'night' ? 'night' : 'tired'}) — keep the wording soft and brief; no proactive pings unless urgent`
      : 'awake — normal tone and proactive sharing';
    const date = (value?: number): string => {
      if (value === undefined) return 'none';
      try {
        return new Intl.DateTimeFormat('en-CA', { timeZone: this.timeZone }).format(value);
      } catch {
        return 'unknown';
      }
    };
    return [
      '<pet-state>',
      `energy: ${s.energy}/100 · satiety: ${s.satiety}/100 · closeness: ${s.closeness}/100`,
      `rhythm: ${rhythm}`,
      `last_fed: ${date(s.lastFedAt)} · last_gift: ${date(s.lastGiftAt)}`,
      'owner actions: /pet feed and /pet gift record the date.',
      'this state only shapes tone and how often you speak up; message delivery and reply reliability are unaffected.',
      '</pet-state>',
    ].join('\n');
  }
  private evolve(raw: PetState, at: number): { state: PetState; sleeping: boolean; sleepReason: PetSleepReason | null } {
    const from = Math.max(raw.updatedAt, at - 7 * 24 * HOUR);
    const hours = Math.max(0, at - from) / HOUR;
    const slept = this.sleepHours(from, at);
    const awake = hours - slept;
    const energy = clamp(raw.energy + 8 * slept - 5 * awake);
    const satiety = clamp(raw.satiety - slept - 3 * awake);
    const idleFrom = Math.max(from, raw.lastInteractionAt + IDLE_BEFORE_CLOSENESS_DECAY);
    const idle = idleFrom < at ? Math.max(0, (at - idleFrom) / HOUR - this.sleepHours(idleFrom, at)) : 0;
    const state: PetState = { ...raw, energy, satiety, closeness: clamp(raw.closeness - idle) };
    const sleepReason = this.sleepAt(energy, at);
    return { state, sleeping: sleepReason !== null, sleepReason };
  }
  private sleepHours(from: number, to: number): number {
    if (to <= from) return 0;
    let slept = 0;
    for (let day = this.localMidnight(from) - 24 * HOUR; day < to; day += 24 * HOUR) {
      const start = Math.max(from, day + SLEEP_FROM_HOUR * HOUR);
      const end = Math.min(to, day + (24 + SLEEP_UNTIL_HOUR) * HOUR);
      if (end > start) slept += end - start;
    }
    return slept / HOUR;
  }
  private localMidnight(at: number): number {
    const offset = this.utcOffset(at);
    return Math.floor((at + offset) / (24 * HOUR)) * 24 * HOUR - offset;
  }
  private utcOffset(at: number): number {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: this.timeZone, timeZoneName: 'longOffset' }).formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? '';
    const match = /^GMT([+-])(\d{2}):(\d{2})$/u.exec(name);
    if (!match) return 0;
    return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * HOUR + Number(match[3]) * 60_000);
  }
  private sleepAt(energy: number, at: number): PetSleepReason | null {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: this.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(at));
    if (hour >= SLEEP_FROM_HOUR || hour < SLEEP_UNTIL_HOUR) return 'night';
    return energy < FATIGUE_BELOW ? 'fatigue' : null;
  }
  private lastAt(state: PetState, kind: PetEventKind): number | undefined {
    return state.events.filter((event) => event.kind === kind).at(-1)?.at;
  }
  private read(at: number): PetState {
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<PetState>;
      return {
        enabled: parsed.enabled === true,
        energy: this.number(parsed.energy, DEFAULT_ENERGY),
        satiety: this.number(parsed.satiety, DEFAULT_SATIETY),
        closeness: this.number(parsed.closeness, DEFAULT_CLOSENESS),
        updatedAt: this.timestamp(parsed.updatedAt, at),
        lastInteractionAt: this.timestamp(parsed.lastInteractionAt, at),
        events: Array.isArray(parsed.events) ? parsed.events.filter((event): event is PetEvent => (event?.kind === 'feed' || event?.kind === 'gift') && typeof event.at === 'number' && Number.isFinite(event.at) && Math.abs(event.at) <= MAX_TIME).slice(-MAX_EVENTS) : [],
      };
    } catch {
      const seeded: PetState = { enabled: true, energy: DEFAULT_ENERGY, satiety: DEFAULT_SATIETY, closeness: DEFAULT_CLOSENESS, updatedAt: at, lastInteractionAt: at, events: [] };
      this.write(seeded);
      return seeded;
    }
  }
  private number(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }
  private timestamp(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_TIME ? value : fallback;
  }
  private write(state: PetState, enabled = this.enabled()): boolean {
    try {
      mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
      writeFileSync(this.path, `${JSON.stringify({ ...state, enabled })}\n`, { mode: 0o600 });
      chmodSync(this.path, 0o600);
      return true;
    } catch {
      return false;
    }
  }
}
