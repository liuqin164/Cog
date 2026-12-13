#!/usr/bin/env bun
/**
 * Back-reference follow-up family (#535 5.1): "那件事后来怎么样了" against a topic anchor.
 *
 * Deterministic: in-memory kernels, seeded turns, no model and no network. Each probe states what a
 * person asked and what the recall is expected to return.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createMemoryKernel } from '../../src/factory.ts';
import { KernelAgentMemoryBackend } from '../../src/agent/index.ts';
import { lifeSensitivityMetadata } from '../../src/security/LifeSensitivity.ts';

const HERE = import.meta.dir;
const PROJECT = 'backref-followup';
const AGENT = 'companion';
const HOUR = 3_600_000;
const JST = 9 * HOUR;

interface ProbeResult {
  id: string;
  title: string;
  pass: boolean;
  detail: string;
}

function kernelPair() {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo' });
  return { kernel, backend: new KernelAgentMemoryBackend(kernel, { agentId: AGENT }) };
}

async function seed(backend: KernelAgentMemoryBackend, text: string, at: number, turn: string, metadata?: Record<string, unknown>): Promise<void> {
  await backend.rememberTurnWithResult({
    agentId: AGENT,
    projectId: PROJECT,
    sessionId: 'followup',
    turnId: turn,
    userText: text,
    assistantText: '好。',
    timestamp: at,
    ...(metadata === undefined ? {} : { metadata }),
  });
}

async function probe(id: string, title: string, body: (context: ReturnType<typeof kernelPair>) => Promise<{ pass: boolean; detail: string }>): Promise<ProbeResult> {
  const context = kernelPair();
  try {
    const outcome = await body(context);
    return { id, title, ...outcome };
  } finally {
    context.kernel.close();
  }
}

const now = Date.UTC(2026, 11, 10, 3, 0);
const probes: ProbeResult[] = [
  await probe('with_prior', 'with prior context: the later event comes back', async ({ kernel, backend }) => {
    await seed(backend, '我下周一之前把海象协议上线报告发你。', now - 25 * HOUR, 'a');
    kernel.commitments.compile({ projectId: PROJECT, now: now - 24 * HOUR });
    await seed(backend, '海象协议上线报告我已经发了。', now - 24 * HOUR, 'b');
    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now });
    const hit = result.items.some((item) => item.text.includes('我已经发了'));
    return { pass: hit, detail: hit ? 'later event returned' : `items=${result.items.map((item) => item.text.slice(0, 40)).join(' | ')}` };
  }),
  await probe('without_prior', 'without prior context: nothing is invented', async ({ backend }) => {
    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now });
    return { pass: result.items.length === 0, detail: `items=${result.items.length}` };
  }),
  await probe('cross_midnight', 'cross-midnight: the promise is still the anchor at 00:10', async ({ kernel, backend }) => {
    const late = Date.UTC(2026, 11, 10, 14, 50); // 23:50 JST
    await seed(backend, '我明天上午把海象协议上线报告发你。', late, 'late');
    kernel.commitments.compile({ projectId: PROJECT, now: late + 1_000 });
    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now: late + 20 * 60_000 });
    const state = result.items[0];
    const pass = state?.tags?.includes('state_changes') === true && state.text.includes('海象协议') && /仍待办|快到期|已逾期/u.test(state.text);
    return { pass, detail: pass ? 'state line carries the promise' : `items=${result.items.length}` };
  }),
  await probe('two_topics', 'two topics: a menu instead of a guess', async ({ kernel, backend }) => {
    await seed(backend, '我下周一之前把海象协议上线报告发你。', now - 25 * HOUR, 'a');
    await seed(backend, '我下周三之前把鲸鱼协议上线报告发你。', now - 24 * HOUR, 'b');
    kernel.commitments.compile({ projectId: PROJECT, now: now - 23 * HOUR });
    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now });
    const menu = result.items[0];
    const pass = menu?.tags?.includes('topic_anchor_menu') === true && menu.text.includes('海象协议') && menu.text.includes('鲸鱼协议');
    return { pass, detail: pass ? 'both topics offered' : `items=${result.items.length}` };
  }),
  await probe('sensitive', 'a life-sensitive topic is neither anchored nor shown', async ({ kernel, backend }) => {
    const text = '我下周三之前把体检报告发你。';
    await seed(backend, text, now - HOUR, 'sensitive', lifeSensitivityMetadata(text));
    kernel.commitments.compile({ projectId: PROJECT, now: now - HOUR + 1_000 });
    const result = backend.recall({ agentId: AGENT, projectId: PROJECT, query: '那件事后来怎么样了？', limit: 5, now });
    const pass = result.items.every((item) => !item.text.includes('体检') && !item.tags?.includes('topic_anchor_menu'));
    return { pass, detail: pass ? 'withheld' : `items=${result.items.map((item) => item.text.slice(0, 30)).join(' | ')}` };
  }),
];

const passed = probes.filter((probe) => probe.pass).length;
const summary = {
  generatedAt: new Date().toISOString(),
  family: 'backref-followup',
  issue: '#535 5.1',
  passed,
  total: probes.length,
  results: probes,
};
writeFileSync(join(HERE, 'results.json'), `${JSON.stringify(summary, null, 2)}\n`);
writeFileSync(join(HERE, 'results.md'), [
  '# Back-reference follow-up results (#535 5.1)',
  '',
  `Generated: ${summary.generatedAt}`,
  '',
  `**${passed}/${probes.length} probes pass.**`,
  '',
  '| probe | result | detail |',
  '| --- | --- | --- |',
  ...probes.map((probe) => `| ${probe.id} — ${probe.title} | ${probe.pass ? 'PASS' : 'FAIL'} | ${probe.detail.replace(/\|/gu, '\\|')} |`),
  '',
].join('\n'));
process.stdout.write(`${passed}/${probes.length} probes pass\n${probes.map((probe) => `${probe.pass ? 'PASS' : 'FAIL'} ${probe.id}: ${probe.detail}`).join('\n')}\n`);
process.exit(passed === probes.length ? 0 : 1);
