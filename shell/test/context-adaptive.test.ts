import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventBus } from '../src/bus.ts';
import { ModelRouter } from '../src/model/router.ts';
import { RouteStore } from '../src/model/routes.ts';
import {
  capabilitySourceLabel,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  parseModelsResponse,
  planContextBudget,
  probeModelMetadata,
  resolveModelCapability,
} from '../src/model/capability.ts';
import { RunCage } from '../src/plugins/cage.ts';
import { AgentRuntime, type AgentMessage, type ModelProvider, type ModelTurn, type ToolInvoker } from '../src/state/agent-loop.ts';
import { accountRequest, fitRequestToBudget } from '../src/state/context-budget.ts';
import { makeShell, makeTempDir, ScriptedProvider } from './helpers.ts';
const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };

describe('model capability profiles', () => {
  test('parses OpenAI-compatible /models metadata and ignores unknown models', () => {
    expect(parseModelsResponse({
      data: [{ id: 'auto/deepseek-v4.1-flash', context_length: 1_000_000, context_window: 1_000_000, max_output_tokens: 384_000 }],
    }, 'auto/deepseek-v4.1-flash')).toEqual({ contextWindow: 1_000_000, maxOutputTokens: 384_000 });
    expect(parseModelsResponse({
      data: [{ id: 'vendor/model', top_provider: { context_length: 200_000, max_completion_tokens: 16_000 } }],
    }, 'vendor/model')).toEqual({ contextWindow: 200_000, maxOutputTokens: 16_000 });
    expect(parseModelsResponse({ data: [{ id: 'deepseek-chat' }] }, 'auto/deepseek-chat')).toBeUndefined();
    expect(parseModelsResponse({ data: [{ id: 'other' }] }, 'vendor/model')).toBeUndefined();
  });

  test('declaration beats probe which beats conservative fallback', () => {
    const declared = resolveModelCapability({
      model: 'm',
      declared: { contextWindow: 72_000, maxOutputTokens: 4_096 },
      probed: { contextWindow: 200_000, maxOutputTokens: 8_192 },
    });
    expect(declared).toMatchObject({ contextWindow: 72_000, maxOutputTokens: 4_096, source: 'declared', maxOutputSource: 'declared' });
    const probed = resolveModelCapability({ model: 'm', probed: { contextWindow: 200_000, maxOutputTokens: 8_192 } });
    expect(probed).toMatchObject({ contextWindow: 200_000, maxOutputTokens: 8_192, source: 'probed', maxOutputSource: 'probed' });
    const fallback = resolveModelCapability({ model: 'm' });
    expect(fallback).toMatchObject({
      contextWindow: DEFAULT_CONTEXT_WINDOW,
      maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
      source: 'default',
      maxOutputSource: 'default',
    });
    expect(capabilitySourceLabel('declared')).toBe('声明');
    expect(capabilitySourceLabel('probed')).toBe('探测');
    expect(capabilitySourceLabel('default')).toContain('默认');
    expect(capabilitySourceLabel('default')).toContain('推测');
  });

  test('probeModelMetadata reads /models from a real local endpoint', async () => {
    const requested: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        requested.push(new URL(request.url).pathname);
        return Response.json({ data: [{ id: 'local/model', context_window: 36_000, max_output_tokens: 4_096 }] });
      },
    });
    try {
      const probe = await probeModelMetadata({
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'sk-test',
        model: 'local/model',
        timeoutMs: 1_000,
      });
      expect(probe).toEqual({ contextWindow: 36_000, maxOutputTokens: 4_096 });
      expect(requested).toEqual(['/v1/models']);
    } finally {
      server.stop(true);
    }
    const failed = await probeModelMetadata({
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
      model: 'none',
      timeoutMs: 100,
    });
    expect(failed).toBeUndefined();
  });

  test('a failed /models probe backs off exponentially, retries, and reports its state', async () => {
    const dir = makeTempDir('cap-retry-');
    const store = new RouteStore(join(dir, 'routes.json')).load();
    const builtin = { name: 'mg', baseUrl: 'http://127.0.0.1:1/v1', apiKey: '', model: 'model-a' };
    let clock = 1_000_000;
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls < 4) return new Response('unavailable', { status: 503 });
      return Response.json({ data: [{ id: 'model-a', context_window: 200_000, max_output_tokens: 8_192 }] });
    }) as unknown as typeof fetch;
    const router = new ModelRouter({
      store,
      builtin,
      timeoutMs: 500,
      probeTimeoutMs: 50,
      probeBackoffBaseMs: 1_000,
      probeCacheTtlMs: 10_000,
      now: () => clock,
      fetchImpl,
    });
    const first = await router.ensureCapability();
    expect(first).toMatchObject({ source: 'default', probe: { state: 'failed', attempts: 1, at: 1_000_000, nextRetryAt: 1_001_000, error: 'models_probe_failed' } });
    clock = 1_000_999;
    const cached = await router.ensureCapability();
    expect(calls).toBe(1);
    expect(cached.probe?.nextRetryAt).toBe(1_001_000);
    clock = 1_001_000;
    const second = await router.ensureCapability();
    expect(calls).toBe(2);
    expect(second.probe).toMatchObject({ state: 'failed', attempts: 2, nextRetryAt: 1_003_000 });
    clock = 1_002_999;
    await router.ensureCapability();
    expect(calls).toBe(2);
    clock = 1_003_000;
    const third = await router.ensureCapability();
    expect(calls).toBe(3);
    expect(third.probe).toMatchObject({ state: 'failed', attempts: 3, nextRetryAt: 1_007_000 });
    clock = 1_007_000;
    const recovered = await router.ensureCapability();
    expect(calls).toBe(4);
    expect(recovered).toMatchObject({ contextWindow: 200_000, maxOutputTokens: 8_192, source: 'probed', probe: { state: 'ok', attempts: 0 } });
  });

  test('a declared route profile and an unavailable probe both resolve in the router', async () => {
    const dir = makeTempDir('cap-router-');
    const store = new RouteStore(join(dir, 'routes.json')).load();
    store.add({ name: 'declared', baseUrl: 'http://127.0.0.1:1/v1', apiKey: '', model: 'model-a', contextWindow: 72_000, maxOutputTokens: 4_096 });
    store.setActive('declared');
    const builtin = { name: 'mg', baseUrl: 'http://127.0.0.1:1/v1', apiKey: '', model: 'builtin' };
    const router = new ModelRouter({ store, builtin, timeoutMs: 500, probeTimeoutMs: 50 });
    const capability = await router.ensureCapability();
    expect(capability).toMatchObject({ contextWindow: 72_000, maxOutputTokens: 4_096, source: 'declared' });
    router.switchTo('mg');
    const fallback = await router.ensureCapability();
    expect(fallback).toMatchObject({ contextWindow: DEFAULT_CONTEXT_WINDOW, maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS, source: 'default' });
    expect(fallback.probe).toMatchObject({ state: 'failed', attempts: 1 });
  });

  test('explicit contextSweetSpot status matches the explicit budget instead of an unused model plan', async () => {
    const dir = makeTempDir('cap-explicit-');
    const shell = makeShell(dir, undefined, {
      dream: NO_DREAM,
      contextSweetSpot: 12_345,
      model: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: '', model: 'model-a', timeoutMs: 500 },
    });
    await shell.start();
    try {
      const reply = await shell.runCommand('status');
      const context = shell.contextLanes.contextStatus();
      expect(context?.mode).toBe('explicit');
      expect(context?.explicitTarget).toBe(12_345);
      expect(context?.inputBudget).toBe(12_345);
      expect(Object.values(context?.allocation ?? {}).every((value) => value === 0)).toBe(true);
      expect(context?.probe?.state).toBe('failed');
      expect(shell.contextLanes.candidateBudget()).toBe(256);
      expect(reply.text).toContain('显式目标带宽 12345 token（已绕过模型自适应计划）');
      expect(reply.text).toContain('能力探测：失败');
      expect(reply.text).not.toContain('lane 预算：');
    } finally {
      await shell.stop();
    }
  });
});

describe('proportional lane allocation', () => {
  test('36K, 200K and 1M profiles reserve output, stay in bounds and scale usability', () => {
    const profiles = [
      { contextWindow: 36_000, maxOutputTokens: 4_096 },
      { contextWindow: 200_000, maxOutputTokens: 8_192 },
      { contextWindow: 1_000_000, maxOutputTokens: 16_384 },
    ];
    const plans = profiles.map((profile) => planContextBudget(resolveModelCapability({ model: 'synthetic/model', declared: profile })));
    for (const [index, plan] of plans.entries()) {
      const profile = profiles[index]!;
      expect(plan.outputReserve).toBe(profile.maxOutputTokens);
      expect(plan.inputTokens + plan.outputReserve).toBe(profile.contextWindow);
      const total = Object.values(plan.lanes).reduce((sum, value) => sum + value, 0);
      expect(total).toBeLessThanOrEqual(plan.inputTokens);
      expect(plan.lanes.system).toBeGreaterThanOrEqual(2_048);
      expect(plan.lanes.tools).toBeGreaterThanOrEqual(2_048);
      expect(plan.lanes.memory).toBeGreaterThanOrEqual(2_048);
      expect(plan.lanes.history).toBeGreaterThanOrEqual(2_048);
      expect(plan.lanes.toolResults).toBeGreaterThanOrEqual(1_024);
      expect(plan.lanes.system).toBeLessThanOrEqual(16_384);
      expect(plan.lanes.tools).toBeLessThanOrEqual(32_768);
      expect(plan.lanes.memory).toBeLessThanOrEqual(400_000);
      expect(plan.lanes.history).toBeLessThanOrEqual(400_000);
      expect(plan.lanes.toolResults).toBeLessThanOrEqual(250_000);
    }
    expect(plans[1]!.lanes.memory).toBeGreaterThan(plans[0]!.lanes.memory);
    expect(plans[2]!.lanes.memory).toBeGreaterThan(plans[1]!.lanes.memory);
    expect(plans[1]!.lanes.history).toBeGreaterThan(plans[0]!.lanes.history);
    expect(plans[2]!.lanes.toolResults).toBeGreaterThan(plans[1]!.lanes.toolResults);
    expect(plans[0]!.recallLimit).toBe(3);
    expect(plans[1]!.recallLimit).toBeGreaterThan(plans[0]!.recallLimit);
    expect(plans[2]!.recallLimit).toBeGreaterThan(plans[1]!.recallLimit);
    expect(plans[0]!.perToolResultTokens).toBe(2_000);
    expect(plans[1]!.perToolResultTokens).toBeGreaterThan(plans[0]!.perToolResultTokens);
    expect(plans[2]!.perToolResultTokens).toBeGreaterThan(plans[1]!.perToolResultTokens);
  });

  test('a huge declared output ceiling is clamped to 40% of the window and preserves input room', () => {
    const plan = planContextBudget(resolveModelCapability({ model: 'm', declared: { contextWindow: 36_000, maxOutputTokens: 30_000 } }));
    expect(plan.outputReserve).toBe(14_400);
    expect(plan.inputTokens).toBe(21_600);
    expect(Object.values(plan.lanes).reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(plan.inputTokens);
    expect(plan.lanes.toolResults).toBeGreaterThanOrEqual(1_024);
  });
});

describe('history and tool-result fitting', () => {
  test('history lane trims oldest turns while keeping the newest user message', () => {
    const fitted = fitRequestToBudget({
      messages: [
        { role: 'user', content: 'old question '.repeat(1_000) },
        { role: 'assistant', content: 'old answer '.repeat(1_000) },
        { role: 'user', content: 'newest question' },
      ],
      systemPrompt: 'SYS',
      tools: [],
      budgetTokens: 8_000,
      historyTokens: 500,
    });
    expect(fitted.historyTrimmed).toBeGreaterThan(0);
    expect(fitted.messages.some((message) => message.content === 'newest question')).toBe(true);
    expect(fitted.messages.some((message) => message.content.startsWith('old question'))).toBe(false);
    expect(fitted.toolOutput.totalTokens).toBeLessThanOrEqual(8_000);
  });

  test('forced folding shrinks every tool result to its addressable stub', () => {
    const fitted = fitRequestToBudget({
      messages: [
        { role: 'user', content: 'read' },
        { role: 'assistant', content: '', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'a.txt' } }] },
        { role: 'tool', content: 'BIGRAW'.repeat(1_000), toolCallId: 'c1', toolName: 'read' },
      ],
      systemPrompt: 'SYS',
      tools: [],
      forceFoldToolResults: true,
    });
    const tool = fitted.messages.find((message) => message.role === 'tool')!;
    expect(tool.content).toContain('tool output folded');
    expect(tool.content).toContain('a.txt');
    expect(tool.content.match(/BIGRAW/gu)).toHaveLength(13);
    expect(fitted.toolOutput.foldedResults).toBe(1);
  });
});

describe('overflow recovery', () => {
  test('folds tool results first, retries once, and traces the reduction', async () => {
    const seen: AgentMessage[][] = [];
    const provider: ModelProvider = {
      name: 'overflow-tools',
      model: 'overflow/test',
      async complete(input): Promise<ModelTurn> {
        seen.push(input.messages);
        if (seen.length === 1) return { text: '', toolCalls: [{ toolCallId: 'c1', toolName: 'dump', input: {} }] };
        if (seen.length === 2 && input.messages.some((message) => message.role === 'tool' && message.content === 'BIGRAW')) {
          return { text: '', toolCalls: [], stopReason: 'error', error: 'Your input exceeds the context window of this model' };
        }
        return { text: 'recovered', toolCalls: [] };
      },
    };
    const tools: ToolInvoker = {
      list: () => [{ name: 'dump', description: 'dump', parameters: {}, source: 'test' }],
      invoke: async (name, call) => ({ toolCallId: call.toolCallId, toolName: name, output: 'BIGRAW', isError: false }),
    };
    const records: unknown[] = [];
    const trace = { append: (kind: string, record: Record<string, unknown>) => { records.push({ kind, ...record }); } };
    const runtime = new AgentRuntime({
      bus: new EventBus(),
      tools,
      provider,
      budget: new RunCage({ maxTurnsPerRun: 10, maxTokensPerRun: 10_000, toolWhitelist: null }),
      systemPrompt: () => 'SYS',
      trace: trace as never,
    });
    const summary = await runtime.run({ runId: 'r', sessionId: 's', userText: 'go' });
    expect(summary.stopReason).toBe('run_complete');
    expect(summary.assistantText).toContain('recovered');
    expect(seen).toHaveLength(3);
    const retryTool = seen[2]!.find((message) => message.role === 'tool')!;
    expect(retryTool.content).toContain('tool output folded');
    expect(retryTool.content).toContain('原文: BIGRAW');
    expect(retryTool.content.length).toBeLessThan(500);
    const recovery = records.find((entry: any) => entry.kind === 'overflow_recovery') as any;
    expect(recovery.action).toContain('fold_tool_results');
    expect(Array.isArray(recovery.trimmed)).toBe(true);
    expect(recovery.folded).toBe(1);
    const edits = records.filter((entry): entry is { kind: string; targetId: number } => {
      if (typeof entry !== 'object' || entry === null) return false;
      const record = entry as Record<string, unknown>;
      return record.kind === 'context_edit';
    });
    expect(edits).toHaveLength(1);
    expect(edits[0]!.targetId).toBeNumber();
  });

  test('without tool results, compresses oldest history and retries once', async () => {
    let runtime: AgentRuntime;
    let calls = 0;
    const seen: AgentMessage[][] = [];
    const provider: ModelProvider = {
      name: 'overflow-history',
      model: 'overflow/test',
      async complete(input): Promise<ModelTurn> {
        calls += 1;
        seen.push(input.messages);
        if (calls === 1) {
          runtime.steer('follow up');
          return { text: 'first', toolCalls: [] };
        }
        if (calls === 2) return { text: '', toolCalls: [], stopReason: 'error', error: 'prompt is too long: maximum context length exceeded' };
        return { text: 'recovered', toolCalls: [] };
      },
    };
    const records: unknown[] = [];
    const trace = { append: (kind: string, record: Record<string, unknown>) => { records.push({ kind, ...record }); } };
    runtime = new AgentRuntime({
      bus: new EventBus(),
      tools: { list: () => [], invoke: async () => ({ toolCallId: 'x', toolName: 'x', output: '', isError: false }) },
      provider,
      budget: new RunCage({ maxTurnsPerRun: 10, maxTokensPerRun: 10_000, toolWhitelist: null }),
      systemPrompt: () => 'SYS',
      trace: trace as never,
    });
    const summary = await runtime.run({ runId: 'r', sessionId: 's', userText: 'old user marker' });
    expect(summary.stopReason).toBe('run_complete');
    expect(summary.assistantText).toContain('recovered');
    expect(seen).toHaveLength(3);
    expect(seen[2]!.some((message) => message.content === 'old user marker')).toBe(false);
    const recovery = records.find((entry: any) => entry.kind === 'overflow_recovery') as any;
    expect(recovery.action).toBe('compress_history');
    expect(Array.isArray(recovery.trimmed)).toBe(true);
    expect(recovery.historyRemoved).toBeGreaterThan(0);
  });
});

function syntheticServer(profile: { window: number; maxOutput: number }, bigFile: string) {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/models')) {
        return Response.json({ data: [{ id: 'synthetic/model', context_window: profile.window, max_output_tokens: profile.maxOutput }] });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        calls += 1;
        const body = await request.json() as { messages: Array<{ role: string; content?: string }> };
        const hasTool = body.messages.some((message) => message.role === 'tool');
        if (!hasTool) {
          return Response.json({
            choices: [{
              message: {
                content: '',
                tool_calls: [{
                  id: 'call-1',
                  type: 'function',
                  function: { name: 'read', arguments: JSON.stringify({ path: 'big.txt' }) },
                }],
              },
              finish_reason: 'tool_calls',
            }],
          });
        }
        return Response.json({
          choices: [{
            message: { content: `done ${String(bigFile.length)}` },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 1_000, completion_tokens: 2 },
        });
      }
      return new Response('not found', { status: 404 });
    },
  });
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, calls: () => calls, stop: () => server.stop(true) };
}

describe('three synthetic model windows, one conversation and tool scenario', () => {
  test('36K, 200K and 1M all fit without overflow and expose their profile and lane shares', async () => {
    const bigFile = '部署窗口是周二凌晨两点。'.repeat(1_500);
    const profiles = [
      { name: '36K', window: 36_000, maxOutput: 4_096 },
      { name: '200K', window: 200_000, maxOutput: 8_192 },
      { name: '1M', window: 1_000_000, maxOutput: 16_384 },
    ];
    const results: Array<{ profile: string; window: number; total: number; toolResultTokens: number; recallLimit: number; candidateBudget: number; folded: number; laneText: string }> = [];
    for (const profile of profiles) {
      const dir = makeTempDir(`adaptive-${profile.name}-`);
      mkdirSync(join(dir, 'ws'), { recursive: true });
      writeFileSync(join(dir, 'ws', 'big.txt'), bigFile);
      const endpoint = syntheticServer(profile, bigFile);
      const shell = makeShell(dir, undefined, {
        dream: NO_DREAM,
        model: { baseUrl: endpoint.baseUrl, apiKey: 'test-key', model: 'synthetic/model', timeoutMs: 5_000 },
      });
      await shell.start();
      try {
        const seeds = [
          '部署窗口是周二凌晨两点，周五绝对不能部署',
          '部署窗口前要通知值班同学',
          '部署窗口后要检查回滚脚本',
          '部署窗口由我确认后再开始',
        ];
        for (const [index, fact] of seeds.entries()) {
          await shell.backend.rememberTurnWithResult({
            agentId: shell.config.agentId,
            projectId: shell.config.projectId,
            sessionId: 'seeded-elsewhere',
            turnId: `seed-${profile.name}-${index}`,
            userText: fact,
            assistantText: '记下了。',
            ingestMode: 'immediate_compile',
          });
        }
        const summary = await shell.submit('部署窗口是什么时候？');
        expect(summary?.stopReason).toBe('run_complete');
        expect(summary?.assistantText).toContain('done');
        expect(endpoint.calls()).toBe(2);
        expect(shell.trace.read().some((record) => record.kind === 'provider_call_failed')).toBe(false);
        const status = shell.currentStatus().contextStatus!;
        expect(status.source).toBe('probed');
        expect(status.window).toBe(profile.window);
        expect(status.maxOutputTokens).toBe(profile.maxOutput);
        expect(status.actual).not.toBeNull();
        expect(status.actual!.totalTokens).toBeLessThanOrEqual(profile.window);
        const toolResultTokens = status.actual!.lanes.toolResults;
        expect(toolResultTokens).toBeGreaterThan(0);
        expect(status.actual!.lanes.memory).toBeGreaterThan(0);
        expect(shell.lastLaneAssembly?.text ?? '').toContain('周二凌晨两点');
        const traceAssembled = shell.trace.read().filter((record) => record.kind === 'context_assembled').at(-1)!;
        const folded = Number((traceAssembled.toolOutput as { foldedResults?: number })?.foldedResults ?? 0);
        const statusText = (await shell.runCommand('status')).text;
        expect(statusText).toContain(`上下文窗口 ${profile.window} token`);
        expect(statusText).toContain('来源：探测');
        expect(statusText).toContain('本轮组装');
        for (const label of ['系统', '工具声明', '记忆召回', '历史消息', '工具结果']) expect(statusText).toContain(label);
        expect(shell.contextLanes.systemPromptSections().tail).toContain(`context window: ${profile.window} tokens`);
        expect(shell.contextLanes.systemPromptSections().tail).toContain('source: probed');
        const web = shell.webStatus();
        expect(web.model).toContain('synthetic/model');
        expect(web.context?.window).toBe(profile.window);
        expect(web.context?.source).toBe('probed');
        expect(web.context?.actual?.lanes.toolResults).toBe(toolResultTokens);
        const laneText = JSON.stringify(status.actual!.percent);
        results.push({
          profile: profile.name,
          window: profile.window,
          total: status.actual!.totalTokens,
          toolResultTokens,
          recallLimit: status.recallLimit,
          candidateBudget: shell.contextLanes.candidateBudget(),
          folded,
          laneText,
        });
      } finally {
        await shell.stop();
        endpoint.stop();
      }
    }
    const byName = Object.fromEntries(results.map((entry) => [entry.profile, entry]));
    expect(byName['36K']!.toolResultTokens).toBeLessThan(byName['1M']!.toolResultTokens);
    expect(byName['36K']!.recallLimit).toBeLessThan(byName['200K']!.recallLimit);
    expect(byName['200K']!.recallLimit).toBeLessThan(byName['1M']!.recallLimit);
    expect(byName['36K']!.candidateBudget).toBeLessThan(byName['200K']!.candidateBudget);
    expect(byName['200K']!.candidateBudget).toBeLessThan(byName['1M']!.candidateBudget);
    console.log(JSON.stringify(results));
  }, 60_000);
});
