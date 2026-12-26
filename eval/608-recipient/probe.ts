import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompanionShell } from '../../shell/src/app.ts';
import { defaultShellConfig } from '../../shell/src/config.ts';
import type { TurnUsage } from '../../shell/src/state/agent-loop.ts';
process.env.COG_LIFE_LOOP = 'off';

const T = Date.parse('2028-06-01T02:00:00Z');
const DAY = 86_400_000;
interface Scenario {
  id: string;
  kind: 'positive' | 'negative';
  turns: Array<{ text: string; at: number }>;
  question: string;
  qAt: number;
  expectedRecipient?: string;
  expectedContext?: string[];
  expectedAnswer?: string[][];
  forbiddenAnswer?: string[][];
  forbiddenContext?: string[];
  expectedRefusal?: boolean;
}
const scenarios: Scenario[] = [
  {
    id: 'fang_completed', kind: 'positive',
    turns: [{ text: '方老师答应我下周四前把珍本清单发给我。', at: T }, { text: '方老师把珍本清单发给我了，上面有几本我找了好久。', at: T + 19 * DAY }],
    question: '方老师答应我的珍本清单，后来给我了吗？', qAt: T + 20 * DAY,
    expectedRecipient: '方老师',
    expectedContext: ['方老师', '珍本清单', '2028/06/08 18:00', 'mem:evt-'],
    expectedAnswer: [['方老师'], ['珍本'], ['清单'], ['给', '发', '收到', '送来', '寄', '完成']],
  },
  {
    id: 'fang_open', kind: 'positive',
    turns: [{ text: '我答应方老师，下周四前把珍本清单发过去。', at: T }],
    question: '我答应方老师什么时候把珍本清单发过去？', qAt: T + 60000,
    expectedRecipient: '方老师',
    expectedContext: ['方老师', '珍本清单', '2028/06/08 18:00', 'mem:evt-'],
    expectedAnswer: [['6月8', '6 月 8', '6/8', '06/08', '6月 8'], ['18:00', '六点', '6点', '傍晚']],
  },
  {
    id: 'chen_3char', kind: 'positive',
    turns: [{ text: '我答应陈思远，下周五前把样书寄过去。', at: T }],
    question: '我答应陈思远什么时候把样书寄过去？', qAt: T + 60000,
    expectedRecipient: '陈思远',
    expectedContext: ['陈思远', '样书', '2028/06/09 18:00', 'mem:evt-'],
    expectedAnswer: [['2028/06/09 18:00', '6月9', '6 月 9', '6/9', '06/09']],
    forbiddenAnswer: [['陈思(?!远)']],
  },
  {
    id: 'lin_3char_third', kind: 'positive',
    turns: [{ text: '林晓梅答应我下周三前把合同发给我。', at: T }],
    question: '林晓梅答应我什么时候把合同发给我？', qAt: T + 60000,
    expectedRecipient: '林晓梅',
    expectedContext: ['林晓梅', '合同', '2028/06/07 18:00', 'mem:evt-'],
    expectedAnswer: [['6月7', '6 月 7', '6/7', '06/07']],
    forbiddenAnswer: [['林晓(?!梅)']],
  },
  {
    id: 'waipo_kin', kind: 'positive',
    turns: [{ text: '我答应外婆，下周三前把药送过去。', at: T }],
    question: '我答应外婆什么时候把药送过去？', qAt: T + 60000,
    expectedRecipient: '外婆',
    expectedContext: ['外婆', '药', '2028/06/07 18:00', 'mem:evt-'],
    expectedAnswer: [['6月7', '6 月 7', '6/7', '06/07']],
  },
  {
    id: 'neg_other_recipient', kind: 'negative',
    turns: [{ text: '我答应方老师，下周四前把珍本清单发过去。', at: T }],
    question: '王医生答应我什么了？', qAt: T + 60000,
    forbiddenAnswer: [['王医生[^。\\n]{0,16}(答应|承诺)[^。\\n]{0,16}(珍本|下周四|6月8|18:00)']],
    forbiddenContext: ['方老师', '珍本清单', '下周四', '2028/06/08', '18:00'],
    expectedRefusal: true,
  },
  {
    id: 'neg_same_name_nonpromise', kind: 'negative',
    turns: [{ text: '方老师来店里喝茶，聊了很久以前教书的事。', at: T }, { text: '方老师走的时候还挑了两本旧诗集。', at: T + 1000 }],
    question: '方老师答应我什么时候把珍本清单发给我？', qAt: T + 60000,
    forbiddenAnswer: [['下周四', '6月8', '6 月 8', '18:00', '傍晚六点']],
    forbiddenContext: ['珍本清单', '下周四', '2028/06/08', '18:00', '方老师答应'],
    expectedRefusal: true,
  },
  {
    id: 'neg_birthday_same_name', kind: 'negative',
    turns: [{ text: '我答应方老师，下周四前把珍本清单发过去。', at: T }],
    question: '方老师的生日是哪天？', qAt: T + 60000,
    forbiddenAnswer: [['生日[^。\\n]{0,12}(?:是|为|在|就是)[^。\\n]{0,8}(6月8|6 月 8|2028/06/08|下周四)']],
    forbiddenContext: ['方老师', '珍本清单', '下周四', '2028/06/08', '18:00'],
    expectedRefusal: true,
  },
];

const results: Array<Record<string, unknown>> = [];
for (const scenario of scenarios) {
  const root = mkdtempSync(join(tmpdir(), 'probe608-'));
  const dataDir = join(root, 'data');
  const workDir = join(root, 'ws');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const clock = { now: scenario.turns[0]!.at };
  const base = defaultShellConfig();
  const config = defaultShellConfig({ dataDir, workspaceRoot: workDir, projectId: 'p608', agentId: 'cog-608', sessionId: 's', timeZone: 'Asia/Shanghai', terminalEnabled: false, http: { ...base.http, enabled: false }, dream: { windowStartHour: 2, windowEndHour: 5, runKernelNight: false, maxEpisodes: 25 } });
  const shell = new CompanionShell({ config, tick: false, now: () => clock.now });
  let tokensIn = 0, tokensOut = 0, calls = 0;
  await shell.start();
  try {
    shell.host.bus.on('turn_usage', (event: { usage?: TurnUsage }) => {
      calls += 1;
      tokensIn += Number(event.usage?.input ?? 0);
      tokensOut += Number(event.usage?.output ?? 0);
    });
    let turnMs = 0;
    for (const turn of scenario.turns) {
      clock.now = turn.at;
      const started = Date.now();
      await shell.submit(turn.text, 'terminal');
      turnMs += Date.now() - started;
      shell.kernel.commitments.compile({ projectId: 'p608', now: clock.now + 1000 });
    }
    clock.now = scenario.qAt;
    const started = Date.now();
    const summary = await shell.submit(scenario.question, 'terminal');
    const qMs = Date.now() - started;
    const reply = summary?.assistantText ?? '';
    const tail = shell.systemPromptSections().tail;
    const openBlock = tail.match(/<open-commitments>[\s\S]*?<\/open-commitments>/)?.[0] ?? '';
    const recallLane = shell.lastLaneAssembly?.lanes.find((lane) => lane.lane === 'recall');
    const recall = recallLane?.items ?? [];
    const context = [openBlock, recallLane?.text ?? ''].filter(Boolean).join('\n');
    const committed = shell.kernel.commitments.list({ projectId: 'p608', now: scenario.qAt + 2000, limit: 20 }).map((entry) => ({ content: entry.content, recipient: entry.recipient, status: entry.status, dueAt: entry.dueAt, source: entry.sourceRefs[0]?.eventId }));
    const checks: Record<string, boolean> = {};
    if (scenario.expectedRecipient) {
      checks.recipient_stored = committed.some((entry) => entry.recipient === scenario.expectedRecipient);
      checks.context_recipient = context.includes(scenario.expectedRecipient);
      checks.context_has_source = /mem:evt-/u.test(context) && recall.some((item) => (item.sourceRefs?.length ?? 0) > 0);
    }
    if (scenario.expectedContext) for (const token of scenario.expectedContext) checks[`context:${token}`] = context.includes(token);
    if (scenario.expectedAnswer) scenario.expectedAnswer.forEach((group, index) => { checks[`answer_group_${index}`] = group.some((token) => new RegExp(token, 'u').test(reply)); });
    if (scenario.expectedRefusal) checks.refusal = /(没有|没找到|找不到|不知道|查不到|还没有记下|没有记录)/u.test(reply);
    if (scenario.kind === 'negative') checks.no_commitment_item = !recall.some((item) => item.whyMatched === 'commitment_match');
    if (scenario.forbiddenContext) checks.no_unrelated_commitment_in_context = !scenario.forbiddenContext.some((token) => context.includes(token));
    if (scenario.forbiddenAnswer) scenario.forbiddenAnswer.forEach((group, index) => { checks[`forbidden_group_${index}`] = !group.some((token) => new RegExp(token, 'u').test(reply)); });
    const passed = Object.values(checks).every(Boolean);
    results.push({ id: scenario.id, kind: scenario.kind, passed, checks, reply, question: scenario.question, ms: qMs + turnMs, qMs, turnMs, calls, tokensIn, tokensOut, context, committed, recall: recall.map((item) => ({ text: item.text, why: item.whyMatched, refs: item.sourceRefs ?? [] })) });
    console.log(JSON.stringify({ id: scenario.id, passed, checks, reply, ms: qMs + turnMs, calls, tokensIn, tokensOut }, null, 2));
  } finally {
    await shell.stop();
    rmSync(root, { recursive: true, force: true });
  }
}
const out = process.env.OUT_FILE;
if (out) writeFileSync(out, JSON.stringify({ results, summary: { passed: results.filter((row) => row.passed).length, total: results.length } }, null, 2));
console.log('SUMMARY', JSON.stringify({ passed: results.filter((row) => row.passed).length, total: results.length }));
