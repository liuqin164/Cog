import { describe, expect, test } from 'bun:test';
import { hatchSoul, HATCH_QUESTIONS } from '../src/install/hatch.ts';
import type { ModelCompletionInput, ModelProvider, ModelTurn } from '../src/state/agent-loop.ts';

function provider(text: string, seen: ModelCompletionInput[] = []): ModelProvider {
  return {
    name: 'hatch-test',
    model: 'auto/deepseek-v4.1-flash',
    async complete(input: ModelCompletionInput): Promise<ModelTurn> {
      seen.push(input);
      return { text, toolCalls: [] } as ModelTurn;
    },
  };
}

const ANSWERS = {
  name: '小满',
  relation: '住在一起的伙伴，不是客服',
  personality: '嘴硬心软，爱吐槽但会照顾人',
  style: '短句，偶尔用颜文字',
  boundary: '不替主人做重大决定',
};

describe('hatch persona', () => {
  test('five small answers reach the model and the cleaned soul comes back', async () => {
    expect(HATCH_QUESTIONS).toHaveLength(5);
    const seen: ModelCompletionInput[] = [];
    const soul = await hatchSoul(
      { provider: 'mg', baseUrl: 'http://127.0.0.1:3425/v1', apiKey: 'magpie', model: 'auto/deepseek-v4.1-flash' },
      ANSWERS,
      { provider: provider('```markdown\n你是小满，住在主人身边的伙伴。\n• 关系：恋人式的日常陪伴。\n• 说话：短句，偶尔颜文字。\n```', seen) },
    );
    expect(soul).toBe('你是小满，住在主人身边的伙伴。\n• 关系：恋人式的日常陪伴。\n• 说话：短句，偶尔颜文字。');
    expect(seen).toHaveLength(1);
    const prompt = seen[0]!.messages.map((message) => message.content).join('\n');
    for (const value of Object.values(ANSWERS)) expect(prompt).toContain(value);
    expect(prompt).toContain('soul');
  });

  test('an empty model reply is a failure, not an empty persona', async () => {
    await expect(hatchSoul(
      { provider: 'mg', baseUrl: 'http://127.0.0.1:3425/v1', apiKey: 'magpie', model: 'auto/deepseek-v4.1-flash' },
      ANSWERS,
      { provider: provider('  \n```\n```\n') },
    )).rejects.toThrow('hatch_empty');
  });
});
