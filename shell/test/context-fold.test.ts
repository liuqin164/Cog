import { describe, expect, test } from 'bun:test';
import { fitRequestToBudget } from '../src/state/context-budget.ts';
import { ContextProjection, type MessageEntry } from '../src/state/projection.ts';

describe('the context_edit folding path (#257)', () => {
  test('a Chinese tool result folds into an addressable stub and the original stays in the log', () => {
    const context = new ContextProjection();
    context.append({ role: 'user', content: '编号 MEMO301 的茉莉花茶放在哪里？' });
    context.append({ role: 'assistant', content: '', toolCalls: [{ toolCallId: 'c1', toolName: 'read', input: { path: 'mem:evt-301' } }] });
    const raw = `MEMO301 的茉莉花茶放在浅蓝铁盒里，铁盒在书架第二层。${'补充记录。'.repeat(400)}`;
    context.append({ role: 'tool', content: raw, toolCallId: 'c1', toolName: 'read' });

    const fitted = fitRequestToBudget({
      messages: context.project(),
      systemPrompt: 'SYS',
      tools: [],
      forceFoldToolResults: true,
    });
    const edited = context.foldToolResults(fitted.folds);
    expect(edited).toHaveLength(1);

    const tool = context.project().find((message) => message.role === 'tool')!;
    expect(tool.content).toContain('tool output folded');
    expect(tool.content).toContain('MEMO301 的茉莉花茶放在浅蓝铁盒里');
    expect(tool.content).toContain('mem:evt-301');
    expect(tool.content.length).toBeLessThan(raw.length);

    const again = fitRequestToBudget({ messages: context.project(), systemPrompt: 'SYS', tools: [], forceFoldToolResults: true });
    expect(context.foldToolResults(again.folds)).toHaveLength(0);
    expect(context.project().find((message) => message.role === 'tool')!.content).toBe(tool.content);

    const sources = context.log.filter((entry): entry is MessageEntry => entry.type === 'message' && entry.message.role === 'tool');
    expect(sources[0]!.message.content).toBe(raw);
    expect(context.log.filter((entry) => entry.type === 'context_edit')).toHaveLength(1);
  });

  test('a Chinese constraint is never folded', () => {
    const context = new ContextProjection();
    const constraint = context.append({ role: 'user', content: '别记阿糯的密码，也永远不要复述。' });
    context.append({ role: 'assistant', content: '', toolCalls: [{ toolCallId: 'c2', toolName: 'read', input: { path: 'a.txt' } }] });
    context.append({ role: 'tool', content: '浅蓝铁盒'.repeat(1_000), toolCallId: 'c2', toolName: 'read' });

    const fitted = fitRequestToBudget({
      messages: context.project(),
      systemPrompt: 'SYS',
      tools: [],
      forceFoldToolResults: true,
    });
    context.foldToolResults(fitted.folds);

    expect(context.project().find((message) => message.role === 'user')!.content).toBe('别记阿糯的密码，也永远不要复述。');
    const targets = context.log.flatMap((entry) => entry.type === 'context_edit' ? [entry.targetId] : []);
    expect(targets).not.toContain(constraint.id);
  });
});
