import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { RouteStore } from '../src/model/routes.ts';
import { ScriptedProvider, makeShell, makeTempDir, startModelServer } from './helpers.ts';

const DREAM_ALL_DAY = { runKernelNight: true, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 24 };
/** Seed the episode two hours before the Night so the boundary sees the idle gap and seals it. */
const BASE = new Date('2026-01-01T12:00:00Z').getTime();
const NIGHT = BASE + 2 * 60 * 60_000;


describe('Dream route A in the shell', () => {
  test('the memory role follows the active custom route and calls its provider', async () => {
    const model = startModelServer();
    const dir = makeTempDir();
    const store = new RouteStore(join(dir, 'data', 'routes.json')).load();
    store.add({ name: 'owner-model', baseUrl: model.url, apiKey: 'test-key', model: 'test-model' });
    store.setActive('owner-model');
    const shell = makeShell(dir, undefined, {
      dream: DREAM_ALL_DAY,
      http: { enabled: true, port: 0, hostname: '127.0.0.1' },
    });
    await shell.start();
    try {
      const clock = shell.host.getService<{ dreamTargetDate(at?: number): string }>('clock');
      const dayThread = `companion-day:${clock.dreamTargetDate(NIGHT)}`;
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: shell.config.sessionId,
        threadId: dayThread,
        turnId: 'custom-route-seed',
        userText: '请以后始终记住：不要碰事实同伴库。',
        assistantText: '记下了。',
        timestamp: BASE,
        ingestMode: 'raw_then_dream',
      });

      const health = await (await fetch(`${shell.httpUrl}/health`)).json() as {
        memoryModel: { route: string; baseUrl: string; state: string };
      };
      expect(health.memoryModel.route).toBe('owner-model');
      expect(health.memoryModel.baseUrl).toBe(new URL(model.url).toString());
      expect(health.memoryModel.state).toBe('reachable');

      await shell.runDream(NIGHT);
      expect(model.calls()).toBeGreaterThan(0);
      expect(shell.trace.read().some((record) => record.kind === 'dream_model_usage')).toBe(true);
    } finally {
      await shell.stop();
      model.stop();
    }
  });

  test('an unreachable memory model is visible, traced, and counts as a failed night', async () => {
    const dir = makeTempDir();
    const store = new RouteStore(join(dir, 'data', 'routes.json')).load();
    store.add({ name: 'dead-model', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-key', model: 'test-model' });
    store.setActive('dead-model');
    const shell = makeShell(dir, undefined, {
      dream: DREAM_ALL_DAY,
      http: { enabled: true, port: 0, hostname: '127.0.0.1' },
    });
    await shell.start();
    try {
      const clock = shell.host.getService<{ dreamTargetDate(at?: number): string }>('clock');
      for (let day = 0; day < 3; day += 1) {
        const at = BASE + day * 24 * 60 * 60_000;
        await shell.backend.rememberTurnWithResult({
          agentId: shell.config.agentId,
          projectId: shell.config.projectId,
          sessionId: shell.config.sessionId,
          threadId: `companion-day:${clock.dreamTargetDate(at + 2 * 60 * 60_000)}`,
          turnId: `dead-model-seed-${day}`,
          userText: `第 ${day + 1} 天：请以后始终记住不要碰事实同伴库。`,
          assistantText: '记下了。',
          timestamp: at,
          ingestMode: 'raw_then_dream',
        });
        await shell.runDream(at + 2 * 60 * 60_000);
      }

      const trace = shell.trace.read();
      expect(trace.some((record) => record.kind === 'memory_model_unavailable')).toBe(true);
      expect(shell.currentStatus().memoryModel).toMatchObject({
        route: 'dead-model',
        state: 'unreachable',
      });
      expect(shell.currentStatus().memoryModel?.line).toContain('夜间整合不会用模型');

      const health = await (await fetch(`${shell.httpUrl}/health`)).json() as {
        memoryModel: { state: string; line: string };
      };
      expect(health.memoryModel.state).toBe('unreachable');
      expect(health.memoryModel.line).toContain('夜间整合不会用模型');

      const streak = shell.kernel.health.check({ record: false }).checks.find((check) => check.id === 'dream_streak');
      expect(streak?.status).toBe('degraded');
      expect((streak?.detail as { streak: number }).streak).toBe(3);
      const runs = shell.kernel.factStore.getDatabase()
        .prepare(`SELECT status FROM episode_dream_runs`)
        .all() as Array<{ status: string }>;
      expect(runs.filter((run) => run.status === 'partial')).toHaveLength(3);
      expect(runs.filter((run) => run.status === 'failed')).toHaveLength(3);
    } finally {
      await shell.stop();
    }
  });

  test('the memory model proposes a review candidate with llm_inference provenance', async () => {
    const model = startModelServer();
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'unused', toolCalls: [] }]), {
      dream: DREAM_ALL_DAY,
      model: { baseUrl: model.url, apiKey: 'test-key', model: 'test-model', timeoutMs: 5_000 },
    });
    await shell.start();
    try {
      const clock = shell.host.getService<{ dreamTargetDate(at?: number): string }>('clock');
      const date = clock.dreamTargetDate(NIGHT);
      const dayThread = `companion-day:${date}`;
      const seed = await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: shell.config.sessionId,
        threadId: dayThread,
        turnId: 'route-a-seed',
        userText: '请以后始终记住：不要碰事实同伴库。',
        assistantText: '记下了。',
        timestamp: BASE,
        ingestMode: 'raw_then_dream',
      });

      await shell.runDream(NIGHT);
      expect(model.calls()).toBeGreaterThan(0);

      const candidates = shell.kernel.listDreamCandidates({
        projectId: shell.config.projectId,
        candidateTypes: ['user_preference'],
        limit: 20,
      });
      expect(candidates).toHaveLength(1);
      expect(candidates[0]!.status).toBe('needs_confirmation');
      expect(candidates[0]!.statusReason).toBe('llm_inference_requires_user_review');
      expect((candidates[0]!.content as Record<string, unknown>).sourceType).toBe('llm_inference');
      const evidence = candidates[0]!.evidence as Array<{ eventId?: string }>;
      expect(evidence.map((item) => item.eventId)).toEqual([seed.rawEventIds[0]!]);

      // Nothing was promoted: the candidate is waiting for `memory review`.
      expect(shell.kernel.factStore.getDatabase()
        .prepare(`SELECT COUNT(*) AS count FROM beliefs WHERE source_type='llm_inference'`)
        .get()).toEqual({ count: 0 });

      // The model role alone must not claim a semantic index while embedding is deterministic.
      expect(shell.kernel.semanticIndexEnabled()).toBe(false);
      expect(shell.backend.recall({
        query: '事实同伴库', projectId: shell.config.projectId, agentId: shell.config.agentId, limit: 3,
      }).semanticIndex).toBe(false);

      const usage = shell.trace.read().filter((record) => record.kind === 'dream_model_usage');
      expect(usage.length).toBeGreaterThan(0);
      expect(usage.every((record) => record.estimated === false)).toBe(true);
    } finally {
      await shell.stop();
      model.stop();
    }
  });

  test('the nightly cap is reported as a budget degradation and leaves the episode retryable', async () => {
    const model = startModelServer({ prompt_tokens: 100, completion_tokens: 50 });
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'unused', toolCalls: [] }]), {
      dream: DREAM_ALL_DAY,
      nightBudget: { maxTokensPerNight: 10 },
      model: { baseUrl: model.url, apiKey: 'test-key', model: 'test-model', timeoutMs: 5_000 },
    });
    await shell.start();
    try {
      const clock = shell.host.getService<{ dreamTargetDate(at?: number): string }>('clock');
      const dayThread = `companion-day:${clock.dreamTargetDate(NIGHT)}`;
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: shell.config.sessionId,
        threadId: dayThread,
        turnId: 'route-a-budget',
        userText: '请以后始终记住：不要碰事实同伴库。',
        assistantText: '记下了。',
        timestamp: BASE,
        ingestMode: 'raw_then_dream',
      });

      await shell.runDream(NIGHT);
      const modelCandidates = shell.kernel.listDreamCandidates({ projectId: shell.config.projectId, limit: 200 })
        .filter((candidate) => JSON.stringify(candidate.content).includes('llm_dream_curator_candidate'));
      expect(modelCandidates).toHaveLength(0);
      expect(shell.trace.read().some((record) => record.kind === 'dream_model_budget_exceeded' && record.reason === 'night_token_budget')).toBe(true);
      expect(shell.trace.read().some((record) => record.kind === 'dream_model_degraded' && record.reason === 'semantic_processor_budget')).toBe(true);
      expect(shell.machine.runtime.memoryModel).toMatchObject({
        state: 'degraded',
        reason: 'semantic_processor_budget',
        pendingBackfill: true,
      });
      expect(shell.currentStatus().memoryModel?.state).toBe('degraded');
      expect(shell.kernel.factStore.getDatabase()
        .prepare(`SELECT failure_category, state FROM episode_dream_jobs LIMIT 1`).get())
        .toMatchObject({ failure_category: 'semantic_processor_budget', state: 'failed_retryable' });
      expect(shell.machine.runtime.costDayTokens ?? 0).toBeGreaterThanOrEqual(150);
    } finally {
      await shell.stop();
      model.stop();
    }
  });

  test('one poison episode stops at its own share and leaves budget for the rest of the queue', async () => {
    let calls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_input, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
      const userText = body.messages.find((message) => message.role === 'user')!.content;
      const prompt = JSON.parse(userText) as {
        schemaVersion?: string;
        projectId?: string;
        episodeId?: string;
        events?: Array<{ eventId: string; role?: string }>;
        rawLedgerEvents?: Array<{ eventId: string; role?: string }>;
      };
      const usage = { prompt_tokens: userText.includes('POISON') ? 120 : 50, completion_tokens: 0 };
      if (prompt.schemaVersion === 'memory_frame.v1') {
        const ids = (prompt.events ?? []).map((event) => event.eventId);
        return Response.json({ choices: [{ message: { content: JSON.stringify({
          schemaVersion: 'memory_frame.v1',
          frameId: 'frame-budget',
          projectId: prompt.projectId,
          episodeId: prompt.episodeId,
          title: 'budget',
          summary: 'budget',
          episodeKind: 'discussion',
          nodes: [
            { frameNodeId: 'episode', dimension: 'episode', label: 'episode', confidence: 0.9, evidenceEventIds: ids },
            { frameNodeId: 'project', dimension: 'project', label: prompt.projectId, confidence: 0.9, evidenceEventIds: ids },
          ],
          relations: [],
          temporalReferences: [],
          stateTransitions: [],
          confidence: 0.9,
          evidenceEventIds: ids,
          processor: { promptVersion: 'test', generatedAt: Date.now() },
        }) } }], usage });
      }
      const events = prompt.rawLedgerEvents ?? prompt.events ?? [];
      const userIds = events.filter((event) => event.role === 'user').map((event) => event.eventId);
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        userPreferenceCandidates: [{
          statement: '用户要求继续保留这部分记忆。',
          confidence: 0.9,
          evidenceEventIds: userIds,
        }],
      }) } }], usage });
    }) as typeof fetch;
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'unused', toolCalls: [] }]), {
      dream: DREAM_ALL_DAY,
      nightBudget: { maxTokensPerNight: 200 },
      model: { baseUrl: 'http://replay.test/v1', apiKey: 'test-key', model: 'test-model', timeoutMs: 5_000 },
    });
    await shell.start();
    try {
      const clock = shell.host.getService<{ dreamTargetDate(at?: number): string }>('clock');
      const dayThread = `companion-day:${clock.dreamTargetDate(NIGHT)}`;
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'poison-session',
        threadId: dayThread,
        turnId: 'poison-turn',
        userText: 'POISON 请以后始终记住：不要碰事实同伴库。',
        assistantText: '记下了。',
        timestamp: BASE,
        ingestMode: 'raw_then_dream',
      });
      await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId: shell.config.projectId,
        sessionId: 'normal-session',
        threadId: dayThread,
        turnId: 'normal-turn',
        userText: '请以后始终记住：保留这部分记忆。',
        assistantText: '记下了。',
        timestamp: BASE + 60_000,
        ingestMode: 'raw_then_dream',
      });
      const episodes = shell.kernel.listEpisodes({ projectId: shell.config.projectId, limit: 10 });
      const poison = episodes.find((episode) => episode.sessionId === 'poison-session')!;
      const normal = episodes.find((episode) => episode.sessionId === 'normal-session')!;
      shell.kernel.sealEpisode(poison.episodeId, { mode: 'hard', reason: 'test', now: NIGHT - 60_000 });
      shell.kernel.sealEpisode(normal.episodeId, { mode: 'hard', reason: 'test', now: NIGHT - 30_000 });
      shell.kernel.factStore.getDatabase().prepare(`UPDATE episode_dream_jobs SET created_at=? WHERE episode_id=?`).run(1, poison.episodeId);
      shell.kernel.factStore.getDatabase().prepare(`UPDATE episode_dream_jobs SET created_at=? WHERE episode_id=?`).run(2, normal.episodeId);

      await shell.runDream(NIGHT);
      const jobs = shell.kernel.factStore.getDatabase()
        .prepare(`SELECT state, failure_category FROM episode_dream_jobs ORDER BY created_at`)
        .all() as Array<{ state: string; failure_category: string | null }>;
      expect(jobs.filter((job) => job.state === 'processed')).toHaveLength(1);
      expect(jobs.filter((job) => job.failure_category === 'semantic_processor_budget')).toHaveLength(1);
      expect(calls).toBe(3);
      const trace = shell.trace.read();
      expect(trace.filter((record) => record.kind === 'dream_episode_budget')).toHaveLength(2);
      expect(trace.some((record) => record.kind === 'dream_model_budget_exceeded' && record.reason === 'episode_token_budget')).toBe(true);
      expect(trace.some((record) => record.kind === 'dream_complete')).toBe(true);
    } finally {
      await shell.stop();
      globalThis.fetch = originalFetch;
    }
  });

  test('a degraded memory model survives a restart instead of reading reachable', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, undefined);
    await shell.start();
    shell.noteMemoryModel('degraded', 'semantic_processor_budget', Date.now());
    await shell.stop();

    const restarted = makeShell(dir, undefined);
    await restarted.start();
    try {
      expect(restarted.currentStatus().memoryModel).toMatchObject({
        state: 'degraded',
        line: expect.stringContaining('预算'),
      });
      expect(restarted.machine.runtime.memoryModel?.reason).toBe('semantic_processor_budget');
    } finally {
      await restarted.stop();
    }
  });

  test('pending backfill survives model recovery until the dream backlog drains, and both faces report it', async () => {
    const dir = makeTempDir();
    const shell = makeShell(dir, new ScriptedProvider([{ text: 'unused', toolCalls: [] }]), {
      http: { enabled: true, port: 0, hostname: '127.0.0.1' },
    });
    await shell.start();
    try {
      for (let index = 0; index < 2; index += 1) {
        const eventId = `evt-backfill-${index}`;
        const sessionId = `backfill-${index}`;
        const event = shell.kernel.eventStore.append({
          eventId,
          streamId: sessionId,
          streamType: 'thread',
          eventType: 'RAW_EVENT_RECORDED',
          rawEventType: 'message',
          projectId: shell.config.projectId,
          sessionId,
          threadId: `companion-day:${index}`,
          role: 'user',
          occurredAt: BASE,
          localDate: '2026-01-01',
          payload: { text: `第 ${index} 条：部署负责人是青栎组。` },
        });
        shell.kernel.appendRawEventToEpisode(event, {
          projectId: shell.config.projectId, sessionId, sourceAgent: shell.config.agentId, now: BASE,
        });
        const episode = shell.kernel.listEpisodes({ projectId: shell.config.projectId, sessionId, statuses: ['open'] })[0]!;
        shell.kernel.episodeStore.sealEpisode(episode.episodeId, { mode: 'hard', reason: 'test', now: BASE + 1 });
      }

      expect(shell.currentStatus().memoryModel).toMatchObject({
        pendingBackfill: false, since: null, backlogEpisodes: 2,
      });

      const degradedAt = BASE + 1000;
      shell.noteMemoryModel('unreachable', 'semantic_processor_failed', degradedAt);
      expect(shell.currentStatus().memoryModel).toMatchObject({
        state: 'unreachable', pendingBackfill: true, since: degradedAt, backlogEpisodes: 2,
      });
      const health = await (await fetch(`${shell.httpUrl}/health`)).json() as {
        memoryModel: { pendingBackfill: boolean; since: number; backlogEpisodes: number };
      };
      expect(health.memoryModel).toMatchObject({ pendingBackfill: true, since: degradedAt, backlogEpisodes: 2 });

      shell.noteMemoryModel('reachable', undefined, degradedAt + 1000);
      expect(shell.currentStatus().memoryModel).toMatchObject({
        state: 'reachable', pendingBackfill: true, since: degradedAt, backlogEpisodes: 2,
      });

      shell.kernel.factStore.getDatabase().prepare(`DELETE FROM episode_dream_jobs`).run();
      shell.noteMemoryModel('reachable', undefined, degradedAt + 2000);
      expect(shell.currentStatus().memoryModel).toMatchObject({
        state: 'reachable', pendingBackfill: false, since: degradedAt + 2000, backlogEpisodes: 0,
      });
      const drained = await (await fetch(`${shell.httpUrl}/health`)).json() as {
        memoryModel: { pendingBackfill: boolean; since: number; backlogEpisodes: number };
      };
      expect(drained.memoryModel).toMatchObject({ pendingBackfill: false, since: degradedAt + 2000, backlogEpisodes: 0 });
    } finally {
      await shell.stop();
    }
  });
});
