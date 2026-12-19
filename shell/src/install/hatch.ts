import { soulTokens, SOUL_MAX_TOKENS } from 'cogmem';
import { MgModelProvider } from '../plugins/mg-provider.ts';
import type { ModelProvider } from '../state/agent-loop.ts';
import type { ModelChoice } from './model.ts';

export interface HatchAnswers {
  name: string;
  relation: string;
  personality: string;
  style: string;
  boundary: string;
}

export const HATCH_QUESTIONS: ReadonlyArray<{ key: keyof HatchAnswers; label: string }> = [
  { key: 'name', label: '同伴的名字' },
  { key: 'relation', label: '你们的关系定位（伙伴 / 助理 / 恋人式陪伴…）' },
  { key: 'personality', label: '她的性格，几个词' },
  { key: 'style', label: '说话方式（句子长短、称呼、口头禅）' },
  { key: 'boundary', label: '她的边界（不做什么、不碰什么）' },
];

const DEFAULT_TIMEOUT_MS = 180_000;

function stripFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[a-z]*\n([\s\S]*?)\n?```$/iu.exec(trimmed);
  return (fenced ? fenced[1]! : trimmed).trim();
}

export async function hatchSoul(
  choice: ModelChoice,
  answers: HatchAnswers,
  options: { provider?: ModelProvider; timeoutMs?: number } = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const provider = options.provider
    ?? new MgModelProvider({ baseUrl: choice.baseUrl, apiKey: choice.apiKey, model: choice.model, timeoutMs });
  const lines = HATCH_QUESTIONS.map(({ key, label }) => `${label}：${answers[key]}`).join('\n');
  const turn = await provider.complete({
    messages: [{
      role: 'user',
      content: `${lines}

请按这些答案写一份完整的人设（soul），直接可用：
第一行一句身份宣言；然后四段，每段以「• 」开头，依次是：关系与称呼、性格与偏好、说话方式、边界与底线；最后一行写「改了这个文件要告诉主人」。
中文；400 字以内；用第二人称「你」；具体可执行，不写空话；不编造上面没说的设定；只输出正文。`,
    }],
    tools: [],
    systemPrompt: '你在为一个中文陪伴智能体写 soul。soul 是她的人设文件，直接决定她怎么说话、怎么看主人。只输出人设正文，不要前言，不要代码块。',
    model: choice.model,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const content = stripFences(turn.text);
  if (content === '') throw new Error('hatch_empty');
  if (soulTokens(content) > SOUL_MAX_TOKENS) throw new Error('hatch_too_long');
  return content;
}
