import { describe, expect, test } from 'bun:test';

import { assembleSessionContext, buildSessionDigest } from '../src/session/index.js';

function assemble(input: {
  targetTokens: number;
  recall?: Array<{ id: string; text: string; anchorEvent?: string }>;
  sediment?: Array<{ id: string; text: string; anchorEvent?: string; sourceLocator?: string; whyMatched?: string; sourceRefs?: string[] }>;
}) {
  const digest = buildSessionDigest([], { sessionId: 's' });
  return assembleSessionContext({
    projectId: 'p',
    agentId: 'a',
    sessionId: 's',
    ...input,
  }, digest);
}

describe('sediment lane rendering', () => {
  test('renders an independent lane with anchor time, sourceLocator, and raw recall kept apart', () => {
    const assembly = assemble({
      targetTokens: 2000,
      recall: [{ id: 'evt-1', text: '原文片段：云栖计划负责人', anchorEvent: 'evt-1' }],
      sediment: [{
        id: 'sed-1',
        text: '[沉淀结论（非原文）] 云栖计划由苏晚晴负责',
        anchorEvent: 'evt-1',
        sourceLocator: 'read mem:evt-1',
        whyMatched: 'anchors=evt-1@1700000000000',
        sourceRefs: ['evt-1'],
      }, {
        id: 'sed-2',
        text: '[沉淀决策（非原文）] 采用 PostgreSQL',
        anchorEvent: 'evt-2',
        sourceLocator: 'read mem:evt-2',
        sourceRefs: ['evt-2'],
      }, {
        id: 'sed-3',
        text: '[沉淀残留（非原文）] 待办跟进',
        anchorEvent: 'evt-3',
        sourceLocator: 'read mem:evt-3',
        sourceRefs: ['evt-3'],
      }],
    });
    const sediment = assembly.lanes.find((lane) => lane.lane === 'sediment')!;
    const recall = assembly.lanes.find((lane) => lane.lane === 'recall')!;
    expect(sediment.status).toBe('included');
    expect(sediment.text).toContain('[sediment: included conclusions/decisions/residuals are not raw transcript]');
    expect(sediment.text).toContain('- [沉淀结论（非原文）] 云栖计划由苏晚晴负责');
    expect(sediment.text).toContain('- [沉淀决策（非原文）] 采用 PostgreSQL');
    expect(sediment.text).toContain('- [沉淀残留（非原文）] 待办跟进');
    expect(sediment.text.split('[沉淀结论（非原文）]').length - 1).toBe(1);
    expect(sediment.text.split('[沉淀决策（非原文）]').length - 1).toBe(1);
    expect(sediment.text.split('[沉淀残留（非原文）]').length - 1).toBe(1);
    expect(sediment.text).toContain('anchorEvent=evt-1');
    expect(sediment.text).toContain('anchors=evt-1@1700000000000');
    expect(sediment.text).toContain('sourceLocator=read mem:evt-1');
    expect(sediment.text).not.toContain('原文片段');
    expect(recall.text).toContain('原文片段：云栖计划负责人');
    expect(recall.text).not.toContain('沉淀结论（非原文）');
    expect(assembly.text.indexOf('[recall]')).toBeLessThan(assembly.text.indexOf('[sediment: included conclusions/decisions/residuals are not raw transcript]'));
  });

  test('small budgets trim the sediment lane without exceeding the target', () => {
    const assembly = assemble({
      targetTokens: 40,
      recall: [{ id: 'evt-1', text: '原文片段内容'.repeat(30), anchorEvent: 'evt-1' }],
      sediment: [{
        id: 'sed-1',
        text: '[沉淀结论（非原文）] 沉淀结论内容'.repeat(20),
        anchorEvent: 'evt-2',
        sourceLocator: 'read mem:evt-2',
        whyMatched: 'anchors=evt-2@1700000000000',
        sourceRefs: ['evt-2'],
      }],
    });
    expect(assembly.usedTokens).toBeLessThanOrEqual(assembly.targetTokens);
    expect(assembly.decisionTrace.some((decision) => decision.lane === 'sediment')).toBe(true);
  });
});
