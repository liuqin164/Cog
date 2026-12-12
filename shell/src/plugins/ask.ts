import type { NativePlugin, ToolOutcome } from './host.ts';
export interface AskUserHost {
  askUser(input: { question: string; context?: string }): { ok: boolean; text: string };
}
function field(args: unknown, key: string): string {
  const value = (args as Record<string, unknown> | undefined)?.[key];
  return typeof value === 'string' ? value : '';
}
export function askPlugin(): NativePlugin {
  return {
    name: 'ask-user',
    inject: ['shell'],
    apply(ctx) {
      const shell = ctx.getService<AskUserHost>('shell');
      ctx.registerTool({
        name: 'ask_user',
        description:
          'Ask the owner one question you cannot answer from memory or the workspace. Use it only when the answer changes what you do next: the run pauses here, the owner answers, and the same task continues. In an autonomous run there is nobody to answer, so the call is refused.',
        replay: 'never',
        parameters: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'The one question, in the owner\'s language' },
            context: { type: 'string', description: 'A short reference to what it is about (file, memory, task step)' },
          },
          required: ['question'],
        },
        execute({ args }): ToolOutcome {
          const question = field(args, 'question');
          if (question.trim() === '') throw new Error('invalid_arguments: "question" must be a non-empty string');
          const result = shell.askUser({ question, ...(field(args, 'context') ? { context: field(args, 'context') } : {}) });
          return { output: result.text, isError: !result.ok };
        },
      });
    },
  };
}
