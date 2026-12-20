#!/usr/bin/env bun
import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeShell, makeTempDir } from '../../shell/test/helpers.ts';

const DEFAULT_PROMPT = '给 Cog 做一个 repo-scan 插件：扫描选定的仓库目录，按大小列出最大的源码文件。做吧。';

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const VECTOR = new Float32Array(768);
const embedder = {
  dimensions: 768,
  modelId: 'probe-stub',
  embedBatch: async (texts: string[]) => texts.map(() => VECTOR),
  embed: async () => VECTOR,
  embedSync: () => VECTOR,
};
const prompt = argument('prompt') ?? DEFAULT_PROMPT;
const baseUrl = argument('base-url') ?? process.env.MG_BASE_URL ?? 'http://127.0.0.1:3425/v1';
const model = argument('model') ?? process.env.MG_MODEL ?? 'auto/deepseek-v4.1-flash';
const apiKey = process.env.MG_API_KEY ?? 'magpie';
const dir = makeTempDir('cogmem-plugin-probe-');
const shell = makeShell(dir, undefined, {
  model: { baseUrl, apiKey, model, timeoutMs: 180_000 },
  dream: { windowStartHour: 0, windowEndHour: 1, runKernelNight: false, maxEpisodes: 5 },
}, { embeddingProvider: embedder });
if (argument('docs') !== 'off') {
  const docs = join(shell.config.workspaceRoot, 'cogmem-plugins');
  mkdirSync(docs, { recursive: true });
  cpSync(new URL('../../docs/plugin-authoring.md', import.meta.url), join(docs, 'plugin-authoring.md'));
  cpSync(new URL('../../docs/examples/plugin-hello.ts', import.meta.url), join(docs, 'example-hello.ts'));
}
const notices: string[] = [];
shell.host.bus.on('companion_notice', (event: { text?: string }) => {
  notices.push(String(event.text ?? ''));
});
try {
  await shell.start();
  const summary = await shell.submit(prompt);
  console.log(JSON.stringify({
    prompt,
    model,
    embedding: shell.config.embedding.model,
    dataDir: dir,
    lane: shell.runLane,
    turns: summary?.turns,
    stopReason: summary?.stopReason,
    error: summary?.error,
    tokens: summary?.tokens,
    toolCallCount: summary?.toolCalls.length,
    toolCalls: (summary?.toolCalls ?? []).map((call) => call.toolName),
    toolInputs: (summary?.toolCalls ?? []).map((call) => ({ toolName: call.toolName, input: call.input })),
    proposals: shell.pluginProposals.pending().map((proposal) => ({ name: proposal.name, permissions: proposal.permissions, sourcePath: proposal.sourcePath })),
    notices,
    assistantText: summary?.assistantText,
  }, null, 2));
} finally {
  await shell.stop();
}
