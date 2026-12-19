import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PetStore, readPetMode, type PetSnapshot } from '../src/pet.ts';
import { ProactivityFilter } from '../src/proactivity.ts';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NOON = Date.UTC(2026, 11, 14, 12);
const HOUR = 3_600_000;

describe('pet state machine', () => {
  test('decays with the injected clock and dates every feed and gift', () => {
    const dir = makeTempDir('pet-evolve-');
    const pet = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => true });
    expect(pet.status(NOON)).toMatchObject({ mode: 'pet', energy: 70, satiety: 70, closeness: 50, sleeping: false });
    expect(pet.status(NOON + 4 * HOUR)).toMatchObject({ energy: 50, satiety: 58, closeness: 50 });
    const fed = pet.record('feed', NOON + 5 * HOUR);
    expect(fed).toMatchObject({ satiety: 80, energy: 50, closeness: 55 });
    expect(fed!.lastFedAt).toBe(NOON + 5 * HOUR);
    const gifted = pet.record('gift', NOON + 6 * HOUR);
    expect(gifted).toMatchObject({ energy: 47, satiety: 77, closeness: 65 });
    expect(gifted!.lastGiftAt).toBe(NOON + 6 * HOUR);
  });

  test('night and fatigue put it to sleep; sleep recovers energy instead of decaying', () => {
    const dir = makeTempDir('pet-sleep-');
    const pet = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => true });
    const night = Date.UTC(2026, 11, 14, 1);
    expect(pet.status(night)).toMatchObject({ sleeping: true, sleepReason: 'night', energy: 70 });
    expect(pet.status(night + 3 * HOUR)).toMatchObject({ energy: 94, satiety: 67, closeness: 50, sleeping: true });
    writeFileSync(join(dir, 'pet.json'), JSON.stringify({ enabled: true, energy: 10, satiety: 40, closeness: 60, updatedAt: NOON, lastInteractionAt: NOON, events: [] }));
    expect(pet.status(NOON)).toMatchObject({ sleeping: true, sleepReason: 'fatigue', energy: 10 });
  });

  test('night follows the configured time zone', () => {
    const pet = new PetStore({ dataDir: makeTempDir('pet-zone-'), timeZone: 'Asia/Tokyo', enabled: () => true });
    expect(pet.status(Date.UTC(2026, 11, 14, 15))).toMatchObject({ sleeping: true, sleepReason: 'night' });
    expect(pet.status(Date.UTC(2026, 11, 14, 12))).toMatchObject({ sleeping: false });
  });

  test('a full night is credited as sleep, not as a day of decay', () => {
    const dir = makeTempDir('pet-overnight-');
    const pet = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => true });
    pet.status(Date.UTC(2026, 11, 14, 14));
    expect(pet.status(Date.UTC(2026, 11, 15, 8))).toMatchObject({ energy: 84, satiety: 32, closeness: 48, sleeping: false });
  });

  test('disabled mode reads nothing, writes nothing and cannot be fed', () => {
    const dir = makeTempDir('pet-off-');
    const pet = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => false });
    expect(pet.status(NOON)).toMatchObject({ mode: 'robot', energy: 100, satiety: 100, sleeping: false });
    expect(pet.resting(NOON)).toBe(false);
    expect(pet.line(NOON)).toBe('');
    expect(pet.record('feed', NOON)).toBeNull();
    pet.interact(NOON);
    expect(existsSync(join(dir, 'pet.json'))).toBe(false);
  });

  test('switching modes freezes the clock while off and keeps the values', () => {
    const dir = makeTempDir('pet-switch-');
    let enabled = true;
    const pet = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => enabled });
    pet.record('feed', NOON);
    const beforeOff = pet.status(NOON + HOUR);
    pet.setEnabled(false, NOON + HOUR);
    enabled = false;
    expect(readPetMode(dir)).toBe(false);
    expect(pet.status(NOON + 20 * HOUR)).toMatchObject({ mode: 'robot' });
    enabled = true;
    pet.setEnabled(true, NOON + 20 * HOUR);
    expect(readPetMode(dir)).toBe(true);
    expect(pet.status(NOON + 20 * HOUR)).toMatchObject({ energy: beforeOff.energy, satiety: beforeOff.satiety, closeness: beforeOff.closeness });
    expect(pet.status(NOON + 21 * HOUR)).toMatchObject({ energy: beforeOff.energy - 5, closeness: beforeOff.closeness });
  });

  test('corrupt timestamps fall back instead of breaking the prompt lane', () => {
    const dir = makeTempDir('pet-corrupt-');
    writeFileSync(join(dir, 'pet.json'), JSON.stringify({ enabled: true, energy: 80, satiety: 40, closeness: 60, updatedAt: 1e300, lastInteractionAt: -1e300, events: [{ kind: 'feed', at: 1e300 }, { kind: 'gift', at: -1e300 }] }));
    const pet = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => true });
    const status = pet.status(NOON);
    expect(status).toMatchObject({ mode: 'pet', energy: 80, satiety: 40, closeness: 60 });
    expect(status.lastFedAt).toBeUndefined();
    expect(status.lastGiftAt).toBeUndefined();
    expect(() => pet.line(NOON)).not.toThrow();
    expect(pet.line(NOON)).toContain('last_fed: none');
    expect(() => pet.line(1e300)).not.toThrow();
    expect(pet.line(1e300)).not.toContain('Invalid');
  });

  test('persisted state is tightened to 0600 even when the file already exists', () => {
    const dir = makeTempDir('pet-mode-');
    writeFileSync(join(dir, 'pet.json'), JSON.stringify({ enabled: false, energy: 70, satiety: 70, closeness: 50, updatedAt: NOON, lastInteractionAt: NOON, events: [] }), { mode: 0o644 });
    const pet = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => true });
    expect(pet.setEnabled(true, NOON)).toBe(true);
    expect(statSync(join(dir, 'pet.json')).mode & 0o777).toBe(0o600);
  });

  test('a repeated on keeps the last interaction, only off to on starts the grace window', () => {
    const dir = makeTempDir('pet-repeat-');
    const pet = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => true });
    pet.record('feed', NOON);
    expect(pet.setEnabled(true, NOON + 10 * HOUR)).toBe(true);
    const repeated = JSON.parse(readFileSync(join(dir, 'pet.json'), 'utf8')) as { lastInteractionAt: number };
    expect(repeated.lastInteractionAt).toBe(NOON);
    pet.setEnabled(false, NOON + 30 * HOUR);
    pet.setEnabled(true, NOON + 30 * HOUR);
    const resumed = JSON.parse(readFileSync(join(dir, 'pet.json'), 'utf8')) as { lastInteractionAt: number };
    expect(resumed.lastInteractionAt).toBe(NOON + 30 * HOUR);
  });

  test('setEnabled reports a failed write', () => {
    const dir = makeTempDir('pet-fail-');
    mkdirSync(join(dir, 'pet.json'));
    const pet = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => true });
    expect(pet.setEnabled(true, NOON)).toBe(false);
  });

  test('a restart continues from the stored state', () => {
    const dir = makeTempDir('pet-restart-');
    new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => true }).record('feed', NOON);
    const restarted = new PetStore({ dataDir: dir, timeZone: 'UTC', enabled: () => true });
    expect(restarted.status(NOON + 2 * HOUR)).toMatchObject({ energy: 65, satiety: 89, closeness: 55, lastFedAt: NOON });
  });

  test('sleeping drops ordinary proactive candidates but lets urgent ones through', async () => {
    const asleep = new ProactivityFilter({ dataDir: makeTempDir('pet-proactive-'), timeZone: 'UTC', resting: () => true });
    expect((await asleep.admit([{ id: 'n', text: 'n', reason: 'r', source: 'ledger' }], NOON)).outcomes[0]).toMatchObject({ outcome: 'quiet', detail: '宠物在休息' });
    expect((await asleep.admit([{ id: 'u', text: 'u', reason: 'r', source: 'ledger', urgent: true }], NOON)).admitted).toHaveLength(1);
    const robot = new ProactivityFilter({ dataDir: makeTempDir('pet-proactive-'), timeZone: 'UTC', resting: () => false });
    expect((await robot.admit([{ id: 'n', text: 'n', reason: 'r', source: 'ledger' }], NOON)).admitted).toHaveLength(1);
  });
});

describe('pet mode in the shell', () => {
  test('off by default with zero pet side effects; /pet on persists and feeds are dated in prompt and observatory', async () => {
    const dir = makeTempDir('pet-shell-');
    const clock = { at: NOON };
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { http: { enabled: true, port: 0, hostname: '127.0.0.1' } }, { now: () => clock.at });
    await shell.start();
    try {
      expect(shell.config.petMode).toBe(false);
      expect((await shell.runCommand('pet')).text).toContain('机器人模式');
      await shell.submit('你好');
      expect(existsSync(join(dir, 'data', 'pet.json'))).toBe(false);
      expect(shell.systemPromptSections().tail).not.toContain('<pet-state>');
      expect((await shell.runCommand('pet', 'feed')).text).toContain('机器人模式');

      expect((await shell.runCommand('pet', 'on')).text).toContain('宠物模式已开');
      expect(shell.config.petMode).toBe(true);
      clock.at = NOON + 2 * HOUR;
      expect((await shell.runCommand('pet', 'feed')).text).toContain('已记下喂食');
      expect(shell.systemPromptSections().tail).toContain('<pet-state>');
      expect(shell.systemPromptSections().tail).toContain(`last_fed: ${new Date(NOON + 2 * HOUR).toISOString().slice(0, 10)}`);
      const lifeView = await (await fetch(`${shell.httpUrl}/observatory/life`)).json() as { pet: { mode: string; energy: number; lastFedAt: number } };
      expect(lifeView.pet).toMatchObject({ mode: 'pet', lastFedAt: NOON + 2 * HOUR });
      const emotionView = await (await fetch(`${shell.httpUrl}/observatory/emotion`)).json() as { pet: { mode: string } };
      expect(emotionView.pet.mode).toBe('pet');

      clock.at = NOON + 12 * HOUR;
      const beforeOff = (await (await fetch(`${shell.httpUrl}/observatory/life`)).json() as { pet: { energy: number; satiety: number; closeness: number } }).pet;
      expect((await shell.runCommand('pet', 'off')).text).toContain('机器人模式');
      expect(shell.systemPromptSections().tail).not.toContain('<pet-state>');
      clock.at = NOON + 30 * HOUR;
      expect((await shell.runCommand('pet', 'on')).text).toContain('宠物模式已开');
      const afterOn = (await (await fetch(`${shell.httpUrl}/observatory/life`)).json() as { pet: { energy: number; satiety: number; closeness: number } }).pet;
      expect([afterOn.energy, afterOn.satiety, afterOn.closeness]).toEqual([beforeOff.energy, beforeOff.satiety, beforeOff.closeness]);
    } finally {
      await shell.stop();
    }
  });

  test('the switch persists and a restarted shell continues the same pet', async () => {
    const dir = makeTempDir('pet-shell-restart-');
    const clock = { at: NOON };
    const first = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {}, { now: () => clock.at });
    await first.start();
    let saved: PetSnapshot;
    try {
      await first.runCommand('pet', 'on');
      clock.at = NOON + 2 * HOUR;
      await first.runCommand('pet', 'feed');
      saved = first.pet.status(clock.at);
    } finally {
      await first.stop();
    }
    const second = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {}, { now: () => clock.at });
    await second.start();
    try {
      expect(second.config.petMode).toBe(true);
      expect(second.pet.status(clock.at)).toMatchObject({ energy: saved.energy, satiety: saved.satiety, closeness: saved.closeness, lastFedAt: saved.lastFedAt });
    } finally {
      await second.stop();
    }
  });

  test('a failed pet.json write is reported instead of a false success', async () => {
    const dir = makeTempDir('pet-shell-fail-');
    mkdirSync(join(dir, 'data', 'pet.json'), { recursive: true });
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), {}, { now: () => NOON });
    await shell.start();
    try {
      const reply = await shell.runCommand('pet', 'on');
      expect(reply.text).toContain('宠物模式已开');
      expect(reply.text).toContain('pet.json 没写成功');
      const data = reply.data as { persisted: boolean };
      expect(data.persisted).toBe(false);
    } finally {
      await shell.stop();
    }
  });

  test('a tired pet silences ordinary proactive candidates until robot mode is back', async () => {
    const dir = makeTempDir('pet-shell-proactive-');
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'pet.json'), JSON.stringify({ enabled: true, energy: 10, satiety: 40, closeness: 60, updatedAt: NOON, lastInteractionAt: NOON, events: [] }));
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { petMode: true }, { now: () => NOON });
    await shell.start();
    try {
      expect((await shell.proactivity.admit([{ id: 'tired', text: '想说话', reason: 'r', source: 'ledger' }], NOON)).outcomes[0]).toMatchObject({ outcome: 'quiet', detail: '宠物在休息' });
      await shell.runCommand('pet', 'off');
      expect((await shell.proactivity.admit([{ id: 'robot', text: '想说话', reason: 'r', source: 'ledger' }], NOON)).admitted).toHaveLength(1);
    } finally {
      await shell.stop();
    }
  });
});
