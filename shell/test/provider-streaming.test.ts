import { describe, expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { EventBus } from '../src/bus.ts';
import { AgentRuntime, type ToolInvoker } from '../src/state/agent-loop.ts';
import { RunCage } from '../src/plugins/cage.ts';
import { MgModelProvider } from '../src/plugins/mg-provider.ts';
import { TraceLog } from '../src/trace.ts';
import { makeShell, makeTempDir, recordEvents, waitUntil } from './helpers.ts';

interface FakeEndpoint {
  baseUrl: string;
  stop(): void;
}

function startSse(payloads: string[], delayMs = 20): FakeEndpoint {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch() {
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        async start(controller) {
          for (const payload of payloads) {
            controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
            await Bun.sleep(delayMs);
          }
          controller.close();
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) };
}

function startJson(body: unknown): FakeEndpoint {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) };
}

const delta = (content: string): string => JSON.stringify({ choices: [{ delta: { content } }] });

function providerAt(baseUrl: string): MgModelProvider {
  return new MgModelProvider({ baseUrl, apiKey: 'sk-test', model: 'test-model', timeoutMs: 5_000 }, 'test');
}

function runtime(bus: EventBus, provider: MgModelProvider, trace?: TraceLog): AgentRuntime {
  const tools: ToolInvoker = {
    list: () => [],
    invoke: async (name, call) => ({ toolCallId: call.toolCallId, toolName: name, output: '', isError: false }),
  };
  return new AgentRuntime({
    bus,
    tools,
    provider,
    budget: new RunCage({ maxTurnsPerRun: 4, maxTokensPerRun: 10_000, toolWhitelist: null }),
    systemPrompt: () => 'system',
    trace,
    clock: () => Date.now(),
  });
}

function complete(provider: MgModelProvider, onDelta?: (chunk: string) => void) {
  return provider.complete({
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    systemPrompt: 'system',
    model: provider.model,
    signal: AbortSignal.timeout(5_000),
    onDelta,
  });
}

describe('mg provider streaming', () => {
  test('three SSE deltas become three message_update events with the whole final text', async () => {
    const endpoint = startSse([
      delta('alpha '),
      delta('beta '),
      delta('gamma'),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      '[DONE]',
    ]);
    const bus = new EventBus();
    const updates = recordEvents(bus, ['message_update']);
    const trace = new TraceLog(makeTempDir());
    try {
      const summary = await runtime(bus, providerAt(endpoint.baseUrl), trace).run({ runId: 'r1', sessionId: 's1', userText: 'hi' });
      expect(updates).toHaveLength(3);
      expect(updates.map((event) => event.payload.delta)).toEqual(['alpha ', 'beta ', 'gamma']);
      expect(summary.assistantText).toBe('alpha beta gamma');
      const calls = trace.read().filter((record) => record.kind === 'provider_call');
      expect(calls).toHaveLength(1);
      expect(calls[0]!.provider_stream).toBe(true);
      expect(calls[0]!.ttftMs).toBeNumber();
      expect(calls[0]!.durationMs as number).toBeGreaterThanOrEqual(calls[0]!.ttftMs as number);
    } finally {
      endpoint.stop();
    }
  });

  test('tool markup never reaches streamed deltas or final assistant text', async () => {
    const endpoint = startSse([
      delta('记得，'),
      delta('<memory>{"action":"search","query":"x"}</memory>'),
      delta('<DSML calls>\n<DSML invoke name="memory">x</DSML invoke>\n</DSML calls>'),
      delta('我叫苏禾。'),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      '[DONE]',
    ]);
    const bus = new EventBus();
    const updates = recordEvents(bus, ['message_update']);
    const trace = new TraceLog(makeTempDir());
    try {
      const summary = await runtime(bus, providerAt(endpoint.baseUrl), trace).run({ runId: 'r1', sessionId: 's1', userText: 'hi' });
      const streamed = updates.map((event) => event.payload.delta).join('');
      expect(streamed).toBe('记得，我叫苏禾。');
      expect(streamed).not.toContain('DSML');
      expect(streamed).not.toContain('<memory>');
      expect(summary.assistantText).toBe('记得，我叫苏禾。');
      expect(trace.read().some((record) => record.kind === 'assistant_markup_filtered')).toBe(true);
    } finally {
      endpoint.stop();
    }
  });

  test('streamed deltas match sanitized final text for whitespace and trailing angle', async () => {
    const endpoint = startSse([
      delta('记得，'),
      delta('<memory>{"action":"search"}</memory>'),
      delta('\n\n\n我叫苏禾。\n '),
      delta('小于号<'),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      '[DONE]',
    ]);
    const bus = new EventBus();
    const updates = recordEvents(bus, ['message_update']);
    const trace = new TraceLog(makeTempDir());
    try {
      const summary = await runtime(bus, providerAt(endpoint.baseUrl), trace).run({ runId: 'r3', sessionId: 's3', userText: 'hi' });
      const streamed = updates.map((event) => event.payload.delta).join('');
      expect(streamed).toBe('记得，\n\n\n我叫苏禾。\n 小于号<');
      expect(summary.assistantText).toBe(streamed);
      expect(summary.assistantText).not.toContain('<memory>');
    } finally {
      endpoint.stop();
    }
  });

  test('truncated partial tool tags are stripped and stream matches final', async () => {
    for (const [index, payload] of ['前文<memory', '前文<memory ', '前文<memory foo', '前文<tool_call ', '前文<function ', '前文<｜​DSML｜ calls', '前文<|tool', '前文<tool_call'].entries()) {
      const endpoint = startSse([
        delta(payload),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] }),
        '[DONE]',
      ]);
      const bus = new EventBus();
      const updates = recordEvents(bus, ['message_update']);
      const trace = new TraceLog(makeTempDir());
      try {
        const summary = await runtime(bus, providerAt(endpoint.baseUrl), trace).run({ runId: `r5-${index}`, sessionId: `s5-${index}`, userText: 'hi' });
        expect(summary.assistantText).toBe('前文');
        expect(updates.map((event) => event.payload.delta).join('')).toBe('前文');
      } finally {
        endpoint.stop();
      }
    }
  });

  test('nested, spaced, code, prose, and split markup stay consistent', async () => {
    const cases: Array<{ name: string; chunks: string[]; expected: string }> = [
      { name: 'nested memory', chunks: ['<memory>{"action":"search","query":"<memory>{\\"action\\":\\"search\\"}</memory>"}</memory>后文'], expected: '后文' },
      { name: 'memory key order', chunks: ['<memory>{"query":"x","action":"search"}</memory>后文'], expected: '后文' },
      { name: 'memory close in string', chunks: ['<memory>{"action":"search","query":"a</memory>b"}</memory>后文'], expected: '后文' },
      { name: 'spaced memory', chunks: ['< memory >{"action":"search"}</ memory >后文'], expected: '后文' },
      { name: 'split memory', chunks: ['前文<mem', 'ory>', '{"action":"search"}', '</mem', 'ory>后文'], expected: '前文后文' },
      { name: 'prose tag', chunks: ['标签 <memory> 用来记东西'], expected: '标签 <memory> 用来记东西' },
      { name: 'quoted prose tag', chunks: ['他说“<memory> 这个词是标记”'], expected: '他说“<memory> 这个词是标记”' },
      { name: 'thinking block', chunks: ['前文<thinking>内部推理</thinking>后文'], expected: '前文后文' },
      { name: 'unclosed thinking', chunks: ['前文<thinking>还没想完'], expected: '前文' },
      { name: 'function calls', chunks: ['前文<function_calls><invoke name="x">body</invoke></function_calls>后文'], expected: '前文后文' },
      { name: 'invoke xml', chunks: ['前文<invoke name="x">body</invoke>后文'], expected: '前文后文' },
      { name: 'bare tool call json', chunks: ['前文\n{"tool_call":{"name":"memory","arguments":{"action":"search"}}}\n后文'], expected: '前文\n\n后文' },
      { name: 'multiline bare tool call json', chunks: ['前文\n{"tool_call":\n  {"name":"memory","arguments":{"action":"search"}}\n}\n后文'], expected: '前文\n\n后文' },
      { name: 'unclosed multiline tool json', chunks: ['前文\n{"tool_call":\n  {"name":"memory"'], expected: '前文\n' },
      { name: 'indented multiline tool json', chunks: ['前文\n  {"tool_call":\n    {"name":"memory"}\n  }\n后文'], expected: '前文\n  \n后文' },
      { name: 'inline multiline prose json', chunks: ['示例：{"tool_call":\n  {"name":"memory"}\n}'], expected: '示例：{"tool_call":\n  {"name":"memory"}\n}' },
      { name: 'inline json example stays', chunks: ['示例：{"tool_call":{"name":"memory"}} 保留'], expected: '示例：{"tool_call":{"name":"memory"}} 保留' },
      { name: 'start json scalar stays', chunks: ['前文\n{"tool_call":"示例"}\n后文'], expected: '前文\n{"tool_call":"示例"}\n后文' },
      { name: 'quoted and list json stays', chunks: ['> {"tool_call":{"name":"memory"}}\n- {"function_call":{"name":"memory"}}'], expected: '> {"tool_call":{"name":"memory"}}\n- {"function_call":{"name":"memory"}}' },
      { name: 'split thinking', chunks: ['前文<thin', 'king>内部</thin', 'king>后文'], expected: '前文后文' },
      { name: 'split function calls', chunks: ['前文<function_c', 'alls><invoke name="x">bo', 'dy</invoke></function_calls>后文'], expected: '前文后文' },
      { name: 'quoted tag request', chunks: ['你要求原样复述：<memory> 这个词'], expected: '你要求原样复述：<memory> 这个词' },
      { name: 'inline code', chunks: ['写法是 `<memory>{"action":"search"}</memory>` 这种'], expected: '写法是 `<memory>{"action":"search"}</memory>` 这种' },
      { name: 'code fence', chunks: ['```\n<memory>{"action":"search"}</memory>\n```'], expected: '```\n<memory>{"action":"search"}</memory>\n```' },
      { name: 'code fence function calls', chunks: ['```\n<function_calls><invoke name="x">body</invoke></function_calls>\n```'], expected: '```\n<function_calls><invoke name="x">body</invoke></function_calls>\n```' },
    ];
    for (const [index, item] of cases.entries()) {
      const endpoint = startSse([
        ...item.chunks.map((chunk) => delta(chunk)),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        '[DONE]',
      ]);
      const bus = new EventBus();
      const updates = recordEvents(bus, ['message_update']);
      const trace = new TraceLog(makeTempDir());
      try {
        const summary = await runtime(bus, providerAt(endpoint.baseUrl), trace).run({ runId: `r6-${index}`, sessionId: `s6-${index}`, userText: 'hi' });
        expect(summary.assistantText).toBe(item.expected);
        expect(updates.map((event) => event.payload.delta).join('')).toBe(item.expected);
      } finally {
        endpoint.stop();
      }
    }
  });

  test('unclosed tool markup is removed and a markup-only reply falls back honestly', async () => {
    for (const [index, payload] of ['<memory>{"action":"search","query":"x"}', '<DSML calls>\n<DSML invoke name="x">y'].entries()) {
      const endpoint = startSse([
        delta(payload),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] }),
        '[DONE]',
      ]);
      const bus = new EventBus();
      const updates = recordEvents(bus, ['message_update']);
      const trace = new TraceLog(makeTempDir());
      try {
        const summary = await runtime(bus, providerAt(endpoint.baseUrl), trace).run({ runId: `r4-${index}`, sessionId: `s4-${index}`, userText: 'hi' });
        expect(summary.assistantText).toBe('刚才的回复没有正常生成，请再说一遍。');
        expect(updates.map((event) => event.payload.delta).join('')).not.toContain('<');
        expect(trace.read().some((record) => record.kind === 'assistant_markup_filtered')).toBe(true);
      } finally {
        endpoint.stop();
      }
    }
  });

  test('a markup-only reply falls back honestly without leaking markers', async () => {
    const endpoint = startSse([
      delta('<memory>{"action":"search","query":"x"}</memory>'),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      '[DONE]',
    ]);
    const bus = new EventBus();
    const updates = recordEvents(bus, ['message_update']);
    const trace = new TraceLog(makeTempDir());
    try {
      const summary = await runtime(bus, providerAt(endpoint.baseUrl), trace).run({ runId: 'r2', sessionId: 's2', userText: 'hi' });
      expect(summary.assistantText).toBe('刚才的回复没有正常生成，请再说一遍。');
      expect(updates.map((event) => event.payload.delta).join('')).not.toContain('<memory>');
      expect(trace.read().some((record) => record.kind === 'assistant_markup_filtered')).toBe(true);
    } finally {
      endpoint.stop();
    }
  });

  test('a non-SSE body takes the whole-response path and the trace says so', async () => {
    const endpoint = startJson({ choices: [{ message: { content: 'alpha beta gamma' }, finish_reason: 'stop' }] });
    const bus = new EventBus();
    const updates = recordEvents(bus, ['message_update']);
    const trace = new TraceLog(makeTempDir());
    try {
      const summary = await runtime(bus, providerAt(endpoint.baseUrl), trace).run({ runId: 'r2', sessionId: 's2', userText: 'hi' });
      expect(updates).toHaveLength(1);
      expect(updates[0]!.payload.delta).toBe('alpha beta gamma');
      expect(summary.assistantText).toBe('alpha beta gamma');
      const calls = trace.read().filter((record) => record.kind === 'provider_call');
      expect(calls).toHaveLength(1);
      expect(calls[0]!.provider_stream).toBe(false);
    } finally {
      endpoint.stop();
    }
  });

  test('streamed tool-call arguments are accumulated and parsed after the stream ends', async () => {
    const endpoint = startSse([
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-1', function: { name: 'echo', arguments: '{"va' } }] } }] }),
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'lue":1}' } }] } }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      '[DONE]',
    ]);
    try {
      const turn = await complete(providerAt(endpoint.baseUrl));
      expect(turn.streamed).toBe(true);
      expect(turn.toolCalls).toEqual([{ toolCallId: 'call-1', toolName: 'echo', input: { value: 1 } }]);
    } finally {
      endpoint.stop();
    }
  });

  test('the terminal channel prints deltas and does not print the final message twice', async () => {
    const endpoint = startSse([delta('alpha '), delta('beta '), delta('gamma'), '[DONE]'], 40);
    const dir = makeTempDir();
    const input = new PassThrough();
    const writes: string[] = [];
    const output = {
      write(chunk: string | Uint8Array) {
        writes.push(chunk.toString());
        return true;
      },
    } as NodeJS.WritableStream;
    const shell = makeShell(dir, undefined, {
      model: { baseUrl: endpoint.baseUrl, apiKey: 'sk-test', model: 'test-model', timeoutMs: 5_000 },
      terminalEnabled: true,
    }, { terminalInput: input, terminalOutput: output });
    await shell.start();
    try {
      input.write('hi\n');
      await waitUntil(() => writes.join('').includes('alpha beta gamma\n'));
      const printed = writes.join('');
      expect(printed.split('alpha beta gamma').length - 1).toBe(1);
      expect(writes).toContain('alpha ');
      expect(writes).toContain('beta ');
      expect(writes).toContain('gamma');
    } finally {
      await shell.stop();
      endpoint.stop();
    }
  });
});
