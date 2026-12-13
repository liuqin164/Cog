import { describe, expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { TerminalChannel } from '../src/channels/terminal.ts';

function harness() {
  const calls: Array<[string, string]> = [];
  const output = new PassThrough();
  let printed = '';
  output.on('data', (chunk) => { printed += String(chunk); });
  const channel = new TerminalChannel({
    shell: {
      state: 'IDLE',
      submit: async (text: string) => { calls.push(['submit', text]); },
      runCommand: async (name: string, args?: string) => ({ text: `${name} ${args ?? ''}`.trim() }),
      reviewCommitmentReceipt: ({ action }) => { calls.push(['review', action]); return { text: `acted:${action}` }; },
    },
    input: new PassThrough(),
    output,
  });
  return { channel, calls, printed: () => printed };
}

describe('typed receipt labels', () => {
  test('the exact label immediately after a receipt acts on that receipt', async () => {
    const { channel, calls, printed } = harness();
    channel.rememberReceipt({ sourceEventId: 'evt-1', actions: ['confirm', 'intention', 'forget'] });
    await channel.handleLine('对');
    expect(calls).toEqual([['review', 'confirm']]);
    expect(printed()).toContain('acted:confirm');
  });

  test('the long label is matched exactly', async () => {
    const { channel, calls } = harness();
    channel.rememberReceipt({ sourceEventId: 'evt-2', actions: ['confirm', 'intention', 'forget'] });
    await channel.handleLine('只是打算，不用提醒');
    expect(calls).toEqual([['review', 'intention']]);
  });

  test('the same word with no receipt pending is ordinary chat', async () => {
    const { channel, calls } = harness();
    await channel.handleLine('对');
    expect(calls).toEqual([['submit', '对']]);
  });

  test('only the immediately following line acts; a later label is chat', async () => {
    const { channel, calls } = harness();
    channel.rememberReceipt({ sourceEventId: 'evt-3', actions: ['confirm'] });
    await channel.handleLine('先说别的');
    expect(calls).toEqual([['submit', '先说别的']]);
    await channel.handleLine('对');
    expect(calls.at(-1)).toEqual(['submit', '对']);
  });

  test('a non-label line after a receipt clears the pending action', async () => {
    const { channel, calls } = harness();
    channel.rememberReceipt({ sourceEventId: 'evt-4', actions: ['forget'] });
    await channel.handleLine('别记这条');
    expect(calls).toEqual([['submit', '别记这条']]);
  });
});
