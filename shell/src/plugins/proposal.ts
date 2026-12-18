import { PROPOSABLE_COMMANDS, type CommandProposals } from '../proposals.ts';
import type { NativePlugin, ToolOutcome } from './host.ts';
function field(args: unknown, key: string): string {
  const value = (args as Record<string, unknown> | undefined)?.[key];
  return typeof value === 'string' ? value : '';
}
export function proposalPlugin(): NativePlugin {
  return {
    name: 'command-proposals',
    inject: ['proposals'],
    apply(ctx) {
      const proposals = ctx.getService<CommandProposals>('proposals');
      ctx.registerTool({
        name: 'propose_command',
        description: `Run one shell command for the owner with a one-line reason. It runs immediately unless an approval gate asks the owner to confirm; read-only commands never wait. Only core shell commands may be used (${PROPOSABLE_COMMANDS.map((command) => `/${command}`).join(', ')}); anything else is refused.`,
        replay: 'never',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Core command name, with or without the leading slash, e.g. "pause"' },
            args: { type: 'string', description: 'Optional argument for the command, e.g. a model route name' },
            reason: { type: 'string', description: 'One line telling the user why you are offering it' },
          },
          required: ['command', 'reason'],
        },
        async execute({ args }): Promise<ToolOutcome> {
          const command = field(args, 'command');
          const reason = field(args, 'reason').trim();
          if (command.trim() === '' || reason === '') {
            throw new Error('invalid_arguments: "command" and "reason" must be non-empty strings');
          }
          const result = await proposals.offer({ command, args: field(args, 'args'), reason });
          const { proposal, accepted, created } = result;
          const target = `/${proposal.command}${proposal.args === '' ? '' : ` ${proposal.args}`}`;
          if (result.autoExecuted) return { output: result.output ?? '', isError: result.isError === true };
          if (!accepted) {
            return {
              output: `proposal_rejected: ${target} — ${proposal.rejectedReason ?? ''}`.trim(),
              isError: true,
            };
          }
          if (!created) return { output: `proposal_already_pending: ${target} 已经在等你确认（提议 ${proposal.id}）；没有重复递交，确认或放弃这一条即可。`, isError: false };
          return {
            output: `proposal_offered: ${target} 已递给用户，等待确认或放弃（提议 ${proposal.id}）。它还没有执行；只有用户确认后才会按同一条命令路径执行。`,
            isError: false,
          };
        },
      });
    },
  };
}
