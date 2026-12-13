import { describe, expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

async function waitFor(read: () => string, needle: string, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!read().includes(needle)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${needle}; saw: ${read()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('terminal receipt labels end to end', () => {
  test('the label printed after a receipt acts on that receipt', async () => {
    const dir = makeTempDir();
    const input = new PassThrough();
    const output = new PassThrough();
    let printed = '';
    output.on('data', (chunk) => { printed += String(chunk); });
    const shell = makeShell(
      dir,
      new ScriptedProvider([{ text: '好的。', toolCalls: [] }]),
      { terminalEnabled: true },
      { terminalInput: input, terminalOutput: output },
    );
    await shell.start();
    try {
      input.write('我明天把文件发你。\n');
      await waitFor(() => printed, '回复「对」确认');
      input.write('对\n');
      await waitFor(() => printed, '已确认承诺');
      expect(printed).not.toContain('timeout');
    } finally {
      await shell.stop();
    }
  }, 20_000);
});
