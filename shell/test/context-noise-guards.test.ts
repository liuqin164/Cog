import { expect, test } from 'bun:test';

import { EventBus } from '../src/bus.ts';
import { RunCage } from '../src/plugins/cage.ts';
import { AgentRuntime, type ToolInvoker } from '../src/state/agent-loop.ts';
import { ScriptedProvider } from './helpers.ts';

test('a repeated tool result points at the first result instead of entering context twice', async () => {
  const bus = new EventBus();
  let executions = 0;
  const tools: ToolInvoker = {
    list: () => [{ name: 'read', description: 'read', parameters: { type: 'object' }, source: 'test' }],
    invoke: async (name, call) => {
      executions += 1;
      return { toolCallId: call.toolCallId, toolName: name, output: 'TAILKEY-8842 校验码：白露六号', isError: false };
    },
  };
  const provider = new ScriptedProvider([
    { text: '', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'logs/dup.log' } }] },
    { text: '', toolCalls: [{ toolCallId: 'c2', toolName: 'read', input: { path: 'logs/dup.log' } }] },
    { text: 'done', toolCalls: [] },
  ]);
  const runtime = new AgentRuntime({
    bus,
    tools,
    provider,
    budget: new RunCage({ maxTurnsPerRun: 10, maxTokensPerRun: 10_000, toolWhitelist: null }),
    systemPrompt: () => 'system',
  });
  const summary = await runtime.run({ runId: 'r', sessionId: 's', userText: 'read it twice' });

  expect(executions).toBe(1);
  expect(summary.toolResults).toHaveLength(2);
  const toolMessages = provider.calls[2]!.messages.filter((message) => message.role === 'tool');
  expect(toolMessages).toHaveLength(2);
  expect(toolMessages[0]!.content).toContain('TAILKEY-8842');
  expect(toolMessages[1]!.content).not.toContain('TAILKEY-8842');
  expect(toolMessages[1]!.content).toContain('same output as tool_call:c1');
});
