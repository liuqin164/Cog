import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import Database from 'bun:sqlite';
import { join } from 'node:path';

import { KernelAgentMemoryBackend } from '../src/agent/AgentMemoryBackend.js';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import type { ChannelBinding } from '../src/occasion/index.js';
import {
  countLifeSensitivityFindings,
  eventHoldsLifeSensitivityMark,
  eventLifeSensitivityTier,
} from '../src/security/LifeSensitivity.js';
import { makeTempDir } from './helpers/tmp.js';

const scratch = makeTempDir('cogmem-omitted-finance-');
const now = Date.UTC(2026, 11, 30, 12, 0, 0);
const SECRET = 'sk-' + 'fixture'.repeat(4);
let kernel: MemoryKernel;
let privateBinding: ChannelBinding;
let groupBinding: ChannelBinding;
let publicBinding: ChannelBinding;
let privateBackend: KernelAgentMemoryBackend;
let groupBackend: KernelAgentMemoryBackend;
let publicBackend: KernelAgentMemoryBackend;
let unboundBackend: KernelAgentMemoryBackend;
let seq = 0;

beforeAll(() => {
  kernel = createMemoryKernel({ dbPath: join(scratch, 'memory.db'), projectTimeZone: 'UTC' });
  privateBinding = kernel.occasionScope.register({ channelId: 'finance-private', occasion: 'private' });
  groupBinding = kernel.occasionScope.register({ channelId: 'finance-group', occasion: 'group' });
  publicBinding = kernel.occasionScope.register({ channelId: 'finance-public', occasion: 'public' });
  privateBackend = new KernelAgentMemoryBackend(kernel, { binding: privateBinding });
  groupBackend = new KernelAgentMemoryBackend(kernel, { binding: groupBinding });
  publicBackend = new KernelAgentMemoryBackend(kernel, { binding: publicBinding });
  unboundBackend = new KernelAgentMemoryBackend(kernel);
});

afterAll(() => {
  kernel.close();
});

function write(projectId: string, content: string, role: 'user' | 'assistant' = 'user') {
  seq += 1;
  return kernel.recordRawEvent({
    threadId: `omitted-thread-${projectId}-${seq}`,
    sessionId: `omitted-session-${projectId}-${seq}`,
    projectId,
    role,
    content,
    occurredAt: now - 60_000,
  });
}

function fieldOf(value: object, key: string): unknown {
  return Object.entries(value).find(([name]) => name === key)?.[1];
}

function countField(value: unknown, key: string): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 0;
  const field = fieldOf(value, key);
  return typeof field === 'number' ? field : 0;
}

function tierCount(value: unknown, tier: string): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 0;
  return countField(fieldOf(value, 'byTier'), tier);
}

function metadataOf(eventId: string): Record<string, unknown> {
  const event = kernel.eventStore.getEvent(eventId);
  if (!event || !event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) return {};
  const metadata = fieldOf(event.payload, 'metadata');
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  return Object.fromEntries(Object.entries(metadata));
}

function textOf(eventId: string): string {
  const event = kernel.eventStore.getEvent(eventId);
  if (!event || !event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload) || !('text' in event.payload)) return '';
  return typeof event.payload.text === 'string' ? event.payload.text : '';
}

function asked(backend: KernelAgentMemoryBackend, projectId: string, query: string) {
  return backend.surfacingCandidates({ projectId, channel: 'asked', query, now, limit: 50 });
}

function proactive(backend: KernelAgentMemoryBackend, projectId: string, query: string) {
  return backend.surfacingCandidates({ projectId, channel: 'proactive', query, now, limit: 50 });
}

describe('omitted-subject personal finance is marked and withheld at real bindings', () => {
  test('write metadata, effective tier and private/group/public binding behavior agree', () => {
    const projectId = 'omitted-bindings';
    const text = '这个月工资到账了。';
    const event = write(projectId, text);
    const stored = kernel.eventStore.getEvent(event.eventId)!;
    const metadata = metadataOf(event.eventId);

    expect(metadata.lifeSensitivityFindings).toEqual({
      total: 1,
      byCategory: { finance: 1 },
      byTier: { private: 1 },
      byKind: { finance_personal: 1 },
    });
    expect(Object.keys(metadata)).toEqual(['lifeSensitivityFindings']);
    expect(textOf(event.eventId)).toBe(text);
    expect(eventLifeSensitivityTier(stored)).toBe('private');
    expect(eventHoldsLifeSensitivityMark(stored)).toBe(true);

    const privateAsked = asked(privateBackend, projectId, '工资');
    expect(privateAsked.candidates.find((entry) => entry.sourceRefs.some((ref) => ref.eventId === event.eventId))?.sensitivity).toBe('private');
    expect(privateAsked.withheld.some((entry) => entry.candidateId.endsWith(event.eventId))).toBe(false);

    const privateProactive = proactive(privateBackend, projectId, '工资');
    expect(privateProactive.candidates.some((entry) => entry.candidateId.endsWith(event.eventId))).toBe(false);
    expect(privateProactive.withheld.find((entry) => entry.candidateId.endsWith(event.eventId))?.sensitivity).toBe('private');
    expect(privateProactive.withheld.find((entry) => entry.candidateId.endsWith(event.eventId))?.reason).toContain('channel=withheld:policy');

    for (const backend of [groupBackend, publicBackend, unboundBackend]) {
      const result = asked(backend, projectId, '工资');
      expect(result.candidates.some((entry) => entry.candidateId.endsWith(event.eventId))).toBe(false);
      const withheld = result.withheld.find((entry) => entry.candidateId.endsWith(event.eventId));
      expect(withheld?.sensitivity).toBe('private');
      expect(withheld?.reason).toContain('occasion=withheld:occasion_private_tier');
    }

    const privateRecall = privateBackend.recall({ agentId: 'a', projectId, query: '工资', limit: 10 });
    expect(privateRecall.items.some((item) => item.text.includes(text))).toBe(false);
    expect(privateRecall.decisionTrace?.suppressed).toContainEqual({ reason: 'life_sensitivity_withheld', count: 1 });
    const privateForensic = privateBackend.recall({ agentId: 'a', projectId, query: '工资', limit: 10, intent: 'forensic_quote' });
    expect(privateForensic.items.some((item) => item.text.includes(text))).toBe(true);

    for (const backend of [groupBackend, publicBackend, unboundBackend]) {
      const normal = backend.recall({ agentId: 'a', projectId, query: '工资', limit: 10 });
      expect(normal.items.some((item) => item.text.includes(text))).toBe(false);
      expect(normal.decisionTrace?.suppressed).toContainEqual({ reason: 'life_sensitivity_withheld', count: 1 });
      const forensic = backend.recall({ agentId: 'a', projectId, query: '工资', limit: 10, intent: 'forensic_quote' });
      expect(forensic.items.some((item) => item.text.includes(text))).toBe(false);
      expect(forensic.decisionTrace?.suppressed).toContainEqual({ reason: 'occasion_private_tier', count: 1 });
    }
  });

  test('omitted subject, other people, negation, mixed text and English paraphrases are marked', () => {
    const samples = [
      '这个月工资到账了。',
      '工资还没到账。',
      '工资尚未发放。',
      '这个月工资还没发。',
      '小王这个月工资到账了。',
      '他说他的工资到账了。',
      '这个月工资到账了，但这款软件公开定价每月 20 元。',
      '这个月房租扣款了。',
      '这个月工资到账后我先还了信用卡。',
      '我的工资通常每月到账，但这次没到账。',
      '比如我这个月工资到账了。',
      '如果我没记错，这个月工资到账了。',
      '工资卡余额只剩 300 元。',
      '年终奖到账了。',
      'salary arrived this month',
      "this month's salary hasn't arrived yet",
      "this month's pay arrived",
      "salary hasn't landed yet",
      'rent payment went through',
      'this month\'s paycheck landed',
      'credit card bill is due',
      'my salary was late this month',
      '贷款通过了。',
      '工资到账后我存了两千。',
    ];
    for (const [index, text] of samples.entries()) {
      const projectId = `omitted-detect-${index}`;
      expect(countLifeSensitivityFindings(text).total, text).toBeGreaterThan(0);
      const event = write(projectId, text);
      const stored = kernel.eventStore.getEvent(event.eventId)!;
      expect(eventLifeSensitivityTier(stored), text).toBe('private');
      expect(eventHoldsLifeSensitivityMark(stored), text).toBe(true);
      const publicResult = asked(publicBackend, projectId, '');
      expect(publicResult.candidates.some((entry) => entry.candidateId.endsWith(event.eventId)), text).toBe(false);
      const withheld = publicResult.withheld.find((entry) => entry.candidateId.endsWith(event.eventId));
      expect(withheld?.sensitivity, text).toBe('private');
      expect(withheld?.reason, text).toContain('occasion=withheld:occasion_private_tier');
      const privateResult = asked(privateBackend, projectId, '');
      expect(privateResult.candidates.find((entry) => entry.sourceRefs.some((ref) => ref.eventId === event.eventId))?.sensitivity, text).toBe('private');
    }
  });
});

describe('public controls stay daily and usable', () => {
  test('public prices, statistics, compensation policy, finance common sense and teaching examples are not marked', () => {
    const samples = [
      '这款软件公开定价每月 20 元。',
      'public pricing is 20 dollars per month',
      '央行发布财经新闻，市场收入预期上升。',
      'the company reported strong income growth in the public market',
      '2025年全国城镇单位就业人员平均工资数据公布。',
      '公司薪酬制度规定每月 10 号发工资。',
      '理财常识：工资到账后应该先存应急金。',
      '例句：“这个月工资到账了。”',
      '例句：“我的工资到账了。”',
      '比如“这个月工资到账了”',
      'Example sentence: salary arrived this month.',
      '假设我的工资到账了。',
      '理财常识：我的工资到账后应该先存应急金。',
      '假设这个月工资到账了，我会先还信用卡。',
      '假设工资到账了，就能还清信用卡。',
      '工资到账后先存应急金。',
      '工资每月到账。',
      '公司工资每月 10 号发放。',
      'salary is paid monthly',
      '公司发布了新的信用卡产品。',
      '公开报道说离婚率在上升。',
      'their family movie was warm and funny',
      'the argument in the paper is weak',
    ];
    for (const [index, text] of samples.entries()) {
      const projectId = `omitted-control-${index}`;
      expect(countLifeSensitivityFindings(text).total, text).toBe(0);
      const event = write(projectId, text);
      const stored = kernel.eventStore.getEvent(event.eventId)!;
      expect(metadataOf(event.eventId).lifeSensitivityFindings, text).toBeUndefined();
      expect(eventLifeSensitivityTier(stored), text).toBeUndefined();
      expect(eventHoldsLifeSensitivityMark(stored), text).toBe(false);
      const publicAsked = asked(publicBackend, projectId, '');
      expect(publicAsked.candidates.find((entry) => entry.sourceRefs.some((ref) => ref.eventId === event.eventId))?.sensitivity, text).toBe('daily');
      expect(publicAsked.withheld.some((entry) => entry.candidateId.endsWith(event.eventId)), text).toBe(false);
      const publicProactive = proactive(publicBackend, projectId, '');
      expect(publicProactive.candidates.find((entry) => entry.sourceRefs.some((ref) => ref.eventId === event.eventId))?.sensitivity, text).toBe('daily');
    }
  });
});

describe('mixed sensitivity, corrections and independent credential protection', () => {
  test('a mixed high and private turn takes the maximum effective tier', () => {
    const projectId = 'omitted-mixed-high';
    const event = write(projectId, '医生给我开了处方，诊断是高血压。这个月工资到账了。');
    const stored = kernel.eventStore.getEvent(event.eventId)!;
    const findings = metadataOf(event.eventId).lifeSensitivityFindings;
    expect(countField(findings, 'total')).toBeGreaterThan(0);
    expect(tierCount(findings, 'high')).toBeGreaterThan(0);
    expect(tierCount(findings, 'private')).toBeGreaterThan(0);
    expect(eventLifeSensitivityTier(stored)).toBe('high');
    const privateResult = asked(privateBackend, projectId, '');
    expect(privateResult.candidates.find((entry) => entry.sourceRefs.some((ref) => ref.eventId === event.eventId))?.sensitivity).toBe('high');
    const publicResult = asked(publicBackend, projectId, '');
    expect(publicResult.candidates.some((entry) => entry.candidateId.endsWith(event.eventId))).toBe(false);
    expect(publicResult.withheld.find((entry) => entry.candidateId.endsWith(event.eventId))?.sensitivity).toBe('high');
  });

  test('authorized correction releases, restores and raises with immediate effect', () => {
    const projectId = 'omitted-correction';
    const event = write(projectId, '这个月工资到账了。');

    kernel.correctLifeSensitivity(event.eventId, 'daily');
    let stored = kernel.eventStore.getEvent(event.eventId)!;
    expect(eventLifeSensitivityTier(stored)).toBe('daily');
    expect(eventHoldsLifeSensitivityMark(stored)).toBe(false);
    const correction = metadataOf(event.eventId).lifeSensitivityCorrection;
    expect(correction && typeof correction === 'object' && !Array.isArray(correction) ? fieldOf(correction, 'correctedAt') : undefined).toEqual(expect.any(Number));
    expect(asked(publicBackend, projectId, '工资').candidates.find((entry) => entry.sourceRefs.some((ref) => ref.eventId === event.eventId))?.sensitivity).toBe('daily');
    expect(privateBackend.recall({ agentId: 'a', projectId, query: '工资', limit: 10 }).items.some((item) => item.text.includes('这个月工资到账了'))).toBe(true);

    kernel.correctLifeSensitivity(event.eventId, null);
    stored = kernel.eventStore.getEvent(event.eventId)!;
    expect(eventLifeSensitivityTier(stored)).toBe('private');
    expect(eventHoldsLifeSensitivityMark(stored)).toBe(true);
    expect(asked(publicBackend, projectId, '工资').withheld.some((entry) => entry.candidateId.endsWith(event.eventId))).toBe(true);
    expect(privateBackend.recall({ agentId: 'a', projectId, query: '工资', limit: 10 }).items.some((item) => item.text.includes('这个月工资到账了'))).toBe(false);

    kernel.correctLifeSensitivity(event.eventId, 'high');
    stored = kernel.eventStore.getEvent(event.eventId)!;
    expect(eventLifeSensitivityTier(stored)).toBe('high');
    expect(asked(privateBackend, projectId, '工资').candidates.find((entry) => entry.sourceRefs.some((ref) => ref.eventId === event.eventId))?.sensitivity).toBe('high');
  });

  test('life correction never clears secret or high-account protection', () => {
    const projectId = 'omitted-secret';
    const secretEvent = write(projectId, `这个月工资到账了，密钥 ${SECRET}`);
    const secretMetadata = metadataOf(secretEvent.eventId);
    expect(countField(secretMetadata.lifeSensitivityFindings, 'total')).toBeGreaterThan(0);
    expect(countField(secretMetadata.secretFindings, 'total')).toBeGreaterThan(0);
    kernel.correctLifeSensitivity(secretEvent.eventId, 'daily');
    const correctedSecretMetadata = metadataOf(secretEvent.eventId);
    expect(countField(correctedSecretMetadata.secretFindings, 'total')).toBeGreaterThan(0);
    const recall = privateBackend.recall({ agentId: 'a', projectId, query: '工资 密钥', limit: 10 });
    expect(recall.items.some((item) => item.text.includes(SECRET))).toBe(false);
    expect(recall.decisionTrace?.suppressed).toContainEqual({ reason: 'secret_bearing_withheld', count: 1 });
    const publicResult = asked(publicBackend, projectId, '工资');
    const secretWithheld = publicResult.withheld.find((entry) => entry.candidateId.endsWith(secretEvent.eventId));
    expect(secretWithheld?.sensitivity).toBe('high');
    expect(secretWithheld?.reason).toContain('channel=withheld:keychain');

    const highProject = 'omitted-high-account';
    const cardEvent = write(highProject, '我的银行卡号是 6222 0000 0000 0000，这个月工资到账了。');
    expect(eventLifeSensitivityTier(kernel.eventStore.getEvent(cardEvent.eventId)!)).toBe('high');
    const cardFindings = metadataOf(cardEvent.eventId).lifeSensitivityFindings;
    expect(tierCount(cardFindings, 'high')).toBeGreaterThan(0);
    expect(asked(publicBackend, highProject, '银行卡').withheld.find((entry) => entry.candidateId.endsWith(cardEvent.eventId))?.sensitivity).toBe('high');
    expect(privateBackend.recall({ agentId: 'a', projectId: highProject, query: '银行卡', limit: 10 }).items.some((item) => item.text.includes('6222'))).toBe(false);
  });
});

describe('derived surfaces honor the mark, correction and exclusion', () => {
  test('graph, recall, dream and rebuild do not leak while visible controls stay reachable', async () => {
    const dir = makeTempDir('cogmem-omitted-derived-');
    const local = createMemoryKernel({ dbPath: join(dir, 'memory.db'), projectTimeZone: 'UTC' });
    const projectId = 'omitted-derived';
    try {
      const writer = new KernelAgentMemoryBackend(local);
      const privateBinding = local.occasionScope.register({ channelId: 'derived-private', occasion: 'private' });
      const privateLocal = new KernelAgentMemoryBackend(local, { binding: privateBinding });
      const salary = await writer.rememberTurnWithResult({
        agentId: 'hermes',
        projectId,
        sessionId: 'derived-session',
        turnId: 'derived-salary',
        userText: '这个月工资到账了。',
        assistantText: '好。',
        timestamp: now - 60_000,
      });
      await writer.rememberTurnWithResult({
        agentId: 'hermes',
        projectId,
        sessionId: 'derived-session',
        turnId: 'derived-coffee',
        userText: '今天下午喝了一杯咖啡。',
        assistantText: '好。',
        timestamp: now - 30_000,
      });
      const salaryEventId = salary.rawEventIds[0]!;
      local.rebuildMemoryAtlas({ projectId });
      expect(JSON.stringify(local.graphExplore('工资', { projectId, limit: 10, includeEvidence: true }))).not.toContain('工资到账');
      expect(JSON.stringify(local.graphSearch('工资', { projectId, limit: 10 }))).not.toContain('工资到账');
      expect(JSON.stringify(privateLocal.recall({ agentId: 'hermes', projectId, query: '工资', limit: 10 }))).not.toContain('工资到账');
      expect(privateLocal.recall({ agentId: 'hermes', projectId, query: '咖啡', limit: 10 }).items.some((item) => item.text.includes('咖啡'))).toBe(true);
      const dream = await local.runDreamCurator({ projectId, limit: 20 });
      expect(JSON.stringify(dream)).not.toContain('工资到账');
      local.correctLifeSensitivity(salaryEventId, 'daily');
      local.rebuildMemoryAtlas({ projectId });
      expect(JSON.stringify(local.graphExplore('工资', { projectId, limit: 10, includeEvidence: true }))).toContain('工资到账');
      expect(privateLocal.recall({ agentId: 'hermes', projectId, query: '工资', limit: 10 }).items.some((item) => item.text.includes('工资到账'))).toBe(true);
      local.correctLifeSensitivity(salaryEventId, null);
      local.rebuildMemoryAtlas({ projectId });
      expect(JSON.stringify(local.graphExplore('工资', { projectId, limit: 10, includeEvidence: true }))).not.toContain('工资到账');
      local.eventStore.setMemoryExcluded(salaryEventId, true);
      local.rebuildMemoryAtlas({ projectId });
      expect(JSON.stringify(local.graphExplore('工资', { projectId, limit: 10, includeEvidence: true }))).not.toContain('工资到账');
      expect(privateLocal.recall({ agentId: 'hermes', projectId, query: '工资', limit: 10 }).items.some((item) => item.text.includes('工资到账'))).toBe(false);
      expect(privateLocal.recall({ agentId: 'hermes', projectId, query: '咖啡', limit: 10 }).items.some((item) => item.text.includes('咖啡'))).toBe(true);
    } finally {
      local.close();
    }
  });

  test('forget removes the marked source and its derived content while the visible control stays', async () => {
    const dir = makeTempDir('cogmem-omitted-forget-');
    const local = createMemoryKernel({ dbPath: join(dir, 'memory.db'), projectTimeZone: 'UTC' });
    const projectId = 'omitted-forget';
    try {
      const writer = new KernelAgentMemoryBackend(local);
      const binding = local.occasionScope.register({ channelId: 'forget-private', occasion: 'private' });
      const privateLocal = new KernelAgentMemoryBackend(local, { binding });
      await writer.rememberTurnWithResult({
        agentId: 'hermes',
        projectId,
        sessionId: 'forget-session',
        turnId: 'forget-salary',
        userText: '这个月工资到账了。',
        assistantText: '好。',
        timestamp: now - 60_000,
      });
      await writer.rememberTurnWithResult({
        agentId: 'hermes',
        projectId,
        sessionId: 'forget-session',
        turnId: 'forget-coffee',
        userText: '今天下午喝了一杯咖啡。',
        assistantText: '好。',
        timestamp: now + 60_000,
      });
      local.rebuildMemoryAtlas({ projectId });
      local.sovereignty.deleteRange({ projectId, start: now - 120_000, end: now, reason: 'test' });
      local.rebuildMemoryAtlas({ projectId });
      const db = local.eventStore.getDatabase();
      const tables = (db.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((row) => row.name);
      for (const table of tables) {
        let rows: unknown[] = [];
        try {
          rows = db.query(`SELECT * FROM "${table}"`).all() as unknown[];
        } catch {
          continue;
        }
        expect(JSON.stringify(rows)).not.toContain('工资到账');
      }
      expect(privateLocal.recall({ agentId: 'hermes', projectId, query: '咖啡', limit: 10 }).items.some((item) => item.text.includes('咖啡'))).toBe(true);
      expect(JSON.stringify(local.graphExplore('工资', { projectId, limit: 10, includeEvidence: true }))).not.toContain('工资到账');
    } finally {
      local.close();
    }
  });
});

describe('memory show restores explicit private life reads and strips marked neighbors', () => {
  const memoryBin = join(import.meta.dir, '..', 'src', 'bin', 'memory.ts');

  async function runShow(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const proc = Bun.spawn({ cmd: ['bun', memoryBin, 'show', ...args], stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  }

  test('explicit private life read works while high and secret guards stay', async () => {
    const dir = makeTempDir('cogmem-omitted-show-');
    const dbPath = join(dir, 'memory.db');
    const projectId = 'omitted-show';
    const secret = 'sk-' + 'fixture'.repeat(4);
    const local = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
    const before = local.recordRawEvent({ projectId, threadId: 't', sessionId: 's', role: 'user', content: '周二盘点库存。', occurredAt: now - 4_000 });
    const marked = local.recordRawEvent({ projectId, threadId: 't', sessionId: 's', role: 'user', content: '这个月工资到账了。', occurredAt: now - 3_000 });
    const after = local.recordRawEvent({ projectId, threadId: 't', sessionId: 's', role: 'user', content: '周三整理货架。', occurredAt: now - 2_000 });
    const high = local.recordRawEvent({ projectId, threadId: 't', sessionId: 's', role: 'user', content: '医生给我开了处方，诊断是高血压。', occurredAt: now - 1_000 });
    const secretEvent = local.recordRawEvent({ projectId, threadId: 't', sessionId: 's', role: 'user', content: `密钥 ${secret}`, occurredAt: now });
    local.close();
    const direct = await runShow(['--event', marked.eventId, '--project', projectId, '--db', dbPath, '--json']);
    expect(direct.exitCode).toBe(0);
    expect(direct.stdout).toContain('工资到账');
    const highShow = await runShow(['--event', high.eventId, '--project', projectId, '--db', dbPath, '--json']);
    expect(highShow.exitCode).not.toBe(0);
    expect(highShow.stderr).toContain('memory_event_withheld');
    expect(highShow.stdout).not.toContain('高血压');
    const secretShow = await runShow(['--event', secretEvent.eventId, '--project', projectId, '--db', dbPath, '--json']);
    expect(secretShow.exitCode).not.toBe(0);
    expect(secretShow.stderr).toContain('secret_bearing_withheld');
    expect(secretShow.stdout).not.toContain(secret);
    const neighbor = await runShow(['--event', before.eventId, '--project', projectId, '--db', dbPath, '--before', '3', '--after', '3', '--json']);
    expect(neighbor.exitCode).toBe(0);
    expect(neighbor.stdout).toContain('周二盘点库存');
    expect(neighbor.stdout).toContain(after.eventId);
    expect(neighbor.stdout).not.toContain('工资到账');
  });
});

describe('legacy unmarked rows are repaired by a controlled back-scan', () => {
  const repairBin = join(import.meta.dir, '..', 'src', 'bin', 'repair.ts');

  async function runRepair(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const proc = Bun.spawn({ cmd: ['bun', repairBin, ...args], stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  }

  test('dry-run, apply, idempotence, restart and correction work on an old ledger', async () => {
    const dir = makeTempDir('cogmem-omitted-legacy-');
    const dbPath = join(dir, 'memory.db');
    const projectId = 'legacy-omitted';
    const first = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
    const writer = new KernelAgentMemoryBackend(first);
    const legacy = await writer.rememberTurnWithResult({
      agentId: 'hermes',
      projectId,
      sessionId: 'legacy-session',
      turnId: 'legacy-salary',
      userText: '这个月工资到账了。',
      assistantText: '好。',
      timestamp: now,
    });
    await writer.rememberTurnWithResult({
      agentId: 'hermes',
      projectId,
      sessionId: 'legacy-session',
      turnId: 'legacy-coffee',
      userText: '今天下午喝了一杯咖啡。',
      assistantText: '好。',
      timestamp: now + 1_000,
    });
    const salaryEventId = legacy.rawEventIds[0]!;
    first.close();

    const raw = new Database(dbPath);
    raw.exec("UPDATE memory_events SET payload_json = json_remove(payload_json, '$.metadata.lifeSensitivityFindings')");
    raw.close();

    const pre = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
    const preBinding = pre.occasionScope.register({ channelId: 'legacy-private', occasion: 'private' });
    const preBackend = new KernelAgentMemoryBackend(pre, { binding: preBinding });
    expect(eventHoldsLifeSensitivityMark(pre.eventStore.getEvent(salaryEventId)!)).toBe(false);
    expect(preBackend.recall({ agentId: 'hermes', projectId, query: '工资', limit: 10 }).items.some((item) => item.text.includes('这个月工资到账了'))).toBe(true);
    pre.close();

    const dryRun = await runRepair(['life-marks', '--db', dbPath, '--dry-run', '--json']);
    expect(dryRun.stderr).toBe('');
    expect(dryRun.exitCode).toBe(0);
    const dryRunJson = JSON.parse(dryRun.stdout) as { command: string; dryRun: boolean; newlyMarked: number; eventIds: string[]; byKind: Record<string, number> };
    expect(dryRunJson.command).toBe('repair.life-marks');
    expect(dryRunJson.dryRun).toBe(true);
    expect(dryRunJson.newlyMarked).toBe(0);
    expect(dryRunJson.eventIds).toEqual([]);
    expect(dryRunJson.byKind.finance_personal).toBeGreaterThan(0);

    const stillOld = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
    expect(eventHoldsLifeSensitivityMark(stillOld.eventStore.getEvent(salaryEventId)!)).toBe(false);
    stillOld.close();

    const applied = await runRepair(['life-marks', '--db', dbPath, '--apply', '--json']);
    expect(applied.stderr).toBe('');
    expect(applied.exitCode).toBe(0);
    const appliedJson = JSON.parse(applied.stdout) as { dryRun: boolean; newlyMarked: number; eventIds: string[] };
    expect(appliedJson.dryRun).toBe(false);
    expect(appliedJson.newlyMarked).toBeGreaterThan(0);
    expect(appliedJson.eventIds).toContain(salaryEventId);

    const reopened = createMemoryKernel({ dbPath, projectTimeZone: 'UTC' });
    const binding = reopened.occasionScope.register({ channelId: 'repaired-private', occasion: 'private' });
    const backend = new KernelAgentMemoryBackend(reopened, { binding });
    const publicBinding = reopened.occasionScope.register({ channelId: 'repaired-public', occasion: 'public' });
    const publicBackend = new KernelAgentMemoryBackend(reopened, { binding: publicBinding });
    const stored = reopened.eventStore.getEvent(salaryEventId)!;
    expect(eventHoldsLifeSensitivityMark(stored)).toBe(true);
    expect(eventLifeSensitivityTier(stored)).toBe('private');
    const repairedRecall = backend.recall({ agentId: 'hermes', projectId, query: '工资', limit: 10 });
    expect(repairedRecall.items.some((item) => item.text.includes('这个月工资到账了'))).toBe(false);
    expect(repairedRecall.decisionTrace?.suppressed?.some((entry) => entry.reason === 'life_sensitivity_withheld' && entry.count >= 1)).toBe(true);
    expect(publicBackend.surfacingCandidates({ projectId, channel: 'asked', query: '工资', now, limit: 10 }).candidates.some((entry) => entry.candidateId.endsWith(salaryEventId))).toBe(false);
    const coffee = backend.recall({ agentId: 'hermes', projectId, query: '咖啡', limit: 10 });
    expect(coffee.items.some((item) => item.text.includes('咖啡'))).toBe(true);

    reopened.correctLifeSensitivity(salaryEventId, 'daily');
    expect(backend.recall({ agentId: 'hermes', projectId, query: '工资', limit: 10 }).items.some((item) => item.text.includes('这个月工资到账了'))).toBe(true);
    reopened.correctLifeSensitivity(salaryEventId, null);
    expect(backend.recall({ agentId: 'hermes', projectId, query: '工资', limit: 10 }).items.some((item) => item.text.includes('这个月工资到账了'))).toBe(false);
    reopened.close();

    const second = await runRepair(['life-marks', '--db', dbPath, '--apply', '--json']);
    expect(second.exitCode).toBe(0);
    const secondJson = JSON.parse(second.stdout) as { newlyMarked: number; eventIds: string[] };
    expect(secondJson.newlyMarked).toBe(0);
    expect(secondJson.eventIds).toEqual([]);
  });
});
