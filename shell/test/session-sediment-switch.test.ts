import { describe, expect, test } from 'bun:test';
import type { SessionContextItem } from 'cogmem';

import { sessionContextPlugin } from '../src/plugins/session-context.ts';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };

function runPlugin(sedimentEnabled: boolean | (() => boolean), item: SessionContextItem) {
  const sedimentCalls: Array<{ projectId: string; query?: string; limit?: number }> = [];
  const assemblyInputs: Array<{ sediment?: SessionContextItem[] }> = [];
  const backend = {
    recall: () => ({ items: [] }),
    sediments: (input: { projectId: string; query?: string; limit?: number }) => {
      sedimentCalls.push(input);
      return [item];
    },
    assembleSessionContext: (input: { sediment?: SessionContextItem[] }) => {
      assemblyInputs.push(input);
      return {
        projectId: 'p',
        agentId: 'a',
        sessionId: 's',
        targetTokens: 1000,
        usedTokens: 0,
        lanes: [],
        decisionTrace: [],
        stablePrefix: '',
        text: '',
        digest: { sessionId: 's', entries: [], tail: [], truncated: false },
        autoExpanded: [],
      };
    },
  };
  const handlers = new Map<string, (value: unknown, context?: { runId?: string }) => unknown>();
  sessionContextPlugin({
    agentId: 'a',
    projectId: 'p',
    sessionId: 's',
    targetTokens: () => 1000,
    clock: () => ({ now: Date.now() }),
    tailTurns: 4,
    pinned: () => [],
    profile: () => [],
    variablePrompt: () => '',
    ledgerSeq: () => 0,
    sedimentEnabled,
  }).apply({
    getService: () => backend,
    on: (name: string, handler: (value: unknown, context?: { runId?: string }) => unknown) => {
      handlers.set(name, handler);
    },
    logger: { error: () => {} },
  } as never, {});
  handlers.get('prepareRequest')!({ messages: [{ role: 'user', content: '云栖计划谁负责' }], systemPrompt: 'SYS', tools: [] }, {});
  return { sedimentCalls, assemblyInputs };
}

describe('sessionContextPlugin sediment switch', () => {
  test('off skips backend.sediments and passes an empty sediment lane', () => {
    const item: SessionContextItem = { id: 'sed-1', text: '[沉淀结论（非原文）] 测试结论', anchorEvent: 'evt-1', sourceLocator: 'read mem:evt-1', whyMatched: 'anchors=evt-1@1', sourceRefs: ['evt-1'] };
    const { sedimentCalls, assemblyInputs } = runPlugin(() => false, item);
    expect(sedimentCalls).toHaveLength(0);
    expect(assemblyInputs[0]?.sediment).toEqual([]);
  });

  test('on fetches sediment for the current query and passes it to assembly', () => {
    const item: SessionContextItem = { id: 'sed-1', text: '[沉淀结论（非原文）] 测试结论', anchorEvent: 'evt-1', sourceLocator: 'read mem:evt-1', whyMatched: 'anchors=evt-1@1', sourceRefs: ['evt-1'] };
    const { sedimentCalls, assemblyInputs } = runPlugin(() => true, item);
    expect(sedimentCalls).toHaveLength(1);
    expect(sedimentCalls[0]).toMatchObject({ projectId: 'p', query: '云栖计划谁负责', limit: 3 });
    expect(assemblyInputs[0]?.sediment).toEqual([item]);
  });
});

describe('shell app COG_SEDIMENT_ENABLED wiring', () => {
  test('env off keeps the sediment lane empty and env on renders it', async () => {
    const previous = process.env.COG_SEDIMENT_ENABLED;
    const provider = new ScriptedProvider([{ text: '收到一。', toolCalls: [] }, { text: '收到二。', toolCalls: [] }]);
    const shell = makeShell(makeTempDir('sediment-switch-'), provider, { dream: NO_DREAM });
    await shell.start();
    try {
      shell.kernel.sedimentStore.insert({
        layer: 'global',
        kind: 'conclusion',
        scopeKey: 'global',
        projectId: shell.config.projectId,
        text: '云栖计划由苏晚晴负责',
        confidence: 0.9,
        anchors: [{ eventId: 'evt-sed', at: 1000 }],
      });
      process.env.COG_SEDIMENT_ENABLED = '0';
      await shell.submit('云栖计划谁负责');
      const off = shell.lastLaneAssembly!.lanes.find((lane) => lane.lane === 'sediment')!;
      expect(off.status).toBe('empty');
      expect(off.items).toHaveLength(0);
      process.env.COG_SEDIMENT_ENABLED = '1';
      await shell.submit('云栖计划谁负责');
      const on = shell.lastLaneAssembly!.lanes.find((lane) => lane.lane === 'sediment')!;
      expect(on.status).toBe('included');
      expect(on.text).toContain('沉淀结论（非原文）');
      expect(on.text).toContain('云栖计划由苏晚晴负责');
      expect(on.text).toContain('anchors=evt-sed@1000');
      expect(on.text).toContain('sourceLocator=read mem:evt-sed');
    } finally {
      if (previous === undefined) delete process.env.COG_SEDIMENT_ENABLED;
      else process.env.COG_SEDIMENT_ENABLED = previous;
      await shell.stop();
    }
  }, 30_000);
});
