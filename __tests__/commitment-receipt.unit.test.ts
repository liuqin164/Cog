import { afterAll, describe, expect, test } from 'bun:test';
import { createMemoryKernel, type MemoryKernel } from '../src/factory.js';
import { KernelAgentMemoryBackend } from '../src/agent/index.js';
import { buildAgentTurnReceipt, receiptTextReply } from '../src/store/CommitmentReceipt.js';

const kernels: MemoryKernel[] = [];

function fresh(receiptsEnabled = true): { kernel: MemoryKernel; backend: KernelAgentMemoryBackend } {
  const kernel = createMemoryKernel({ dbPath: ':memory:', projectTimeZone: 'Asia/Tokyo', receiptsEnabled });
  kernels.push(kernel);
  return { kernel, backend: new KernelAgentMemoryBackend(kernel, { agentId: 'companion' }) };
}

afterAll(() => {
  for (const kernel of kernels) kernel.close();
});

const NOW = Date.UTC(2026, 10, 24, 0, 0);
const NEXT_MONDAY = Date.UTC(2026, 10, 30, 9, 0);

async function say(backend: KernelAgentMemoryBackend, projectId: string, text: string, now = NOW) {
  return backend.rememberTurnWithResult({
    agentId: 'companion',
    projectId,
    sessionId: `s-${projectId}`,
    turnId: `${projectId}:${now}`,
    userText: text,
    timestamp: now,
  });
}

describe('the immediate commitment receipt', () => {
  test('a promise gets a receipt whose due instant is the local Monday, not a week later', async () => {
    const { backend } = fresh();
    const result = await say(backend, 'receipt-due', '我下周一之前把方案发给你。');
    expect(result.receipt?.kind).toBe('commitment');
    expect(result.receipt?.provenance).toBe('rule_extraction');
    expect(result.receipt?.dueAt).toBe(NEXT_MONDAY);
    expect(result.receipt?.text).toContain('11/30 18:00 JST');
    expect(result.receipt?.text).not.toContain('[对]');
    expect(result.receipt?.actions).toEqual(['confirm', 'intention', 'forget']);
  });

  test('the receipt quotes the owner promise without a fabricated 提醒你 clause', async () => {
    const { backend } = fresh();
    const plain = await say(backend, 'receipt-body-plain', '我下周一之前把方案发给你。');
    expect(plain.receipt?.text).toBe('记下了 · 承诺：周一（11/30 18:00 JST）下周一之前把方案发给你');
    const meta = await say(backend, 'receipt-body-meta', '帮我记一下：下周一之前把方案发给你。');
    expect(meta.receipt?.text).toBe('记下了 · 承诺：周一（11/30 18:00 JST）下周一之前把方案发给你');
  });

  test('the agent saying it does not remember is not a promise', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-disclaimer';
    const result = await backend.rememberTurnWithResult({
      agentId: 'companion',
      projectId,
      sessionId: `s-${projectId}`,
      turnId: `${projectId}:${NOW}`,
      userText: '你还记得我周五有什么安排吗？',
      assistantText: '不记得——我这边的 recent turns 里没有"周五安排"的记录。你说"记忆项目 + 周五分享"，然后又把分享改到下周三，但具体的周五安排（时间、地点、内容）我这边没有存下来。',
      timestamp: NOW,
    });
    expect(result.receipt).toBeUndefined();
    kernel.commitments.compile({ projectId, now: NOW });
    expect(kernel.commitments.list({ projectId, now: NOW })).toHaveLength(0);
  });

  test('describing what this session contains is not a promise', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-session-disclaimer';
    const result = await backend.rememberTurnWithResult({
      agentId: 'companion',
      projectId,
      sessionId: `s-${projectId}`,
      turnId: `${projectId}:${NOW}`,
      userText: '我们之前聊过什么？',
      assistantText: '这次会话里我只看到你刚发的这条消息——暂未找到之前的对话记录。可能之前的对话是在别处，或还没被索引进来。',
      timestamp: NOW,
    });
    expect(result.receipt).toBeUndefined();
    kernel.commitments.compile({ projectId, now: NOW });
    expect(kernel.commitments.list({ projectId, now: NOW })).toHaveLength(0);
  });

  test('a request beginning with 给我 is not a promise', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-give-me';
    const result = await say(backend, projectId, '给我一个这周的运动和分享准备安排。');
    expect(result.receipt).toBeUndefined();
    kernel.commitments.compile({ projectId, now: NOW });
    expect(kernel.commitments.list({ projectId, now: NOW })).toHaveLength(0);
  });

  test('an agent plan bullet telling the owner to send is not an agent promise', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-plan-bullet';
    const result = await backend.rememberTurnWithResult({
      agentId: 'companion',
      projectId,
      sessionId: `s-${projectId}`,
      turnId: `${projectId}:${NOW}`,
      userText: '给我一个安排。',
      assistantText: '**分享稿（下周三 12/16 前发我）**',
      timestamp: NOW,
    });
    expect(result.receipt).toBeUndefined();
    kernel.commitments.compile({ projectId, now: NOW });
    expect(kernel.commitments.list({ projectId, now: NOW })).toHaveLength(0);
  });

  test('a hedge or a wish earns no receipt and opens nothing', async () => {
    const { kernel, backend } = fresh();
    const texts = ['我周五前应该能发你。', '我希望明天能发出去。', '我尽量明天发你。'];
    for (const [index, text] of texts.entries()) {
      const projectId = `receipt-hedge-${index}`;
      expect((await say(backend, projectId, text)).receipt).toBeUndefined();
      kernel.commitments.compile({ projectId, now: NOW });
      expect(kernel.commitments.list({ projectId, now: NOW })).toHaveLength(0);
    }
  });

  test('ordinary talk and a disabled switch produce no receipt', async () => {
    const { backend } = fresh();
    expect((await say(backend, 'receipt-miss', '今天好累。')).receipt).toBeUndefined();
    const { backend: disabled } = fresh(false);
    expect((await say(disabled, 'receipt-off', '我明天把文件发你。')).receipt).toBeUndefined();
  });

  test('one turn carries at most one receipt', async () => {
    const { backend } = fresh();
    const result = await say(backend, 'receipt-one', '我明天把文件发你。我后天把报告交给你。');
    expect(result.receipt?.kind).toBe('commitment');
    expect(result.receipt?.content).toContain('明天');
    expect(Array.isArray(result.receipt)).toBe(false);
  });

  test('a correction of an earlier fact is not a promise and opens nothing', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-correction';
    const result = await say(backend, projectId, '不对，我记错了，是周四晚上陪家人，周三还是去健身。');
    expect(result.receipt).toBeUndefined();
    kernel.commitments.compile({ projectId, now: NOW });
    expect(kernel.commitments.list({ projectId, now: NOW })).toHaveLength(0);
  });

  test('the agent restating a correction opens no promise, no intention and no receipt', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-agent-correction';
    const result = await backend.rememberTurnWithResult({
      agentId: 'companion',
      projectId,
      sessionId: `s-${projectId}`,
      turnId: `${projectId}:${NOW}`,
      userText: '好。',
      assistantText: '明白，我改过来：周三晚上是健身，周四晚上留给你陪家人。以后安排训练我默认放周三夜，周四夜不排、也不提醒。',
      timestamp: NOW,
    });
    expect(result.receipt).toBeUndefined();
    kernel.commitments.compile({ projectId, now: NOW });
    kernel.intentions.compile({ projectId, now: NOW });
    expect(kernel.commitments.list({ projectId, now: NOW })).toHaveLength(0);
    expect(kernel.intentions.list({ projectId, now: NOW })).toHaveLength(0);
  });

  test('a plan the agent revises in the same breath opens no intention', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-intention-correction';
    const result = await backend.rememberTurnWithResult({
      agentId: 'companion',
      projectId,
      sessionId: `s-${projectId}`,
      turnId: `${projectId}:${NOW}`,
      userText: '好。',
      assistantText: '我准备周四晚上安排约练……不对，是周三晚上。',
      timestamp: NOW,
    });
    expect(result.receipt).toBeUndefined();
    kernel.intentions.compile({ projectId, now: NOW });
    expect(kernel.intentions.list({ projectId, now: NOW })).toHaveLength(0);
  });

  test('a correction after a promise retires the promise instead of nagging the wrong day', async () => {
    const { kernel, backend } = fresh();
    const texts = ['我明天把方案发你，说错了，是后天。', '我明天把方案发你，不对，是后天。', '我明天把方案发你，我记错了，是后天。'];
    for (const [index, text] of texts.entries()) {
      const projectId = `receipt-revised-${index}`;
      expect((await say(backend, projectId, text)).receipt).toBeUndefined();
      kernel.commitments.compile({ projectId, now: NOW });
      expect(kernel.commitments.list({ projectId, now: NOW })).toHaveLength(0);
    }
  });

  test('a promise followed by a hypothetical is not retired', async () => {
    const { backend } = fresh();
    const tails = ['不对的话你再喊我。', '记错了的话你提醒我。', '搞错了你告诉我。'];
    for (const [index, tail] of tails.entries()) {
      const result = await say(backend, `receipt-hypothetical-tail-${index}`, `我明天把方案发你，${tail}`);
      expect(result.receipt?.kind).toBe('commitment');
    }
  });

  test('a plan revised with 说错了 is retired, and a conditional tail keeps it', async () => {
    const { kernel, backend } = fresh();
    const revised = await backend.rememberTurnWithResult({
      agentId: 'companion', projectId: 'intention-revised', sessionId: 's-intention-revised', turnId: 'intention-revised',
      userText: '好。', assistantText: '我计划明天重构解析模块，说错了，是周四。', timestamp: NOW,
    });
    expect(revised.receipt).toBeUndefined();
    kernel.intentions.compile({ projectId: 'intention-revised', now: NOW });
    expect(kernel.intentions.list({ projectId: 'intention-revised', now: NOW })).toHaveLength(0);

    const conditional = await backend.rememberTurnWithResult({
      agentId: 'companion', projectId: 'intention-conditional', sessionId: 's-intention-conditional', turnId: 'intention-conditional',
      userText: '好。', assistantText: '我计划明天重构解析模块，记错了的话你提醒我。', timestamp: NOW,
    });
    expect(conditional.receipt?.kind).toBe('intention');
    kernel.intentions.compile({ projectId: 'intention-conditional', now: NOW });
    expect(kernel.intentions.list({ projectId: 'intention-conditional', now: NOW })).toHaveLength(1);
  });

  test('a correction followed by a real promise keeps the promise', async () => {
    const { backend } = fresh();
    const result = await say(backend, 'receipt-correction-promise', '不对，是周四，我周四之前把方案发你。');
    expect(result.receipt?.kind).toBe('commitment');
    expect(result.receipt?.content).toBe('我周四之前把方案发你');
    expect(result.receipt?.text).toContain('周四（11/26 18:00 JST）');
  });

  test('the agent quoting the owner task back to itself is not an agent promise', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-agent-echo';
    await backend.rememberTurnWithResult({
      agentId: 'companion',
      projectId,
      sessionId: `s-${projectId}`,
      turnId: `${projectId}:${NOW}`,
      userText: '帮我记一下：下周一之前把方案发给你。',
      assistantText: '- **截止时间**：12/14（周一）之前把方案发给我吧',
      timestamp: NOW,
    });
    kernel.commitments.compile({ projectId, now: NOW });
    const open = kernel.commitments.list({ projectId, now: NOW });
    expect(open).toHaveLength(1);
    expect(open[0]?.owner).toBe('user');
  });

  test('a command quoted inside the agent reply is not an agent promise', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-quoted-command';
    await backend.rememberTurnWithResult({
      agentId: 'companion',
      projectId,
      sessionId: `s-${projectId}`,
      turnId: `${projectId}:${NOW}`,
      userText: '帮我记一下：下周一之前把方案发给你。',
      assistantText: '提醒这边需要你确认：我递过去的命令是 `/commitments add "下周一(12/14)之前把方案发给 Cog" --due 2026-12-13T20:00+09:00`。',
      timestamp: NOW,
    });
    kernel.commitments.compile({ projectId, now: NOW });
    const open = kernel.commitments.list({ projectId, now: NOW });
    expect(open).toHaveLength(1);
    expect(open[0]?.owner).toBe('user');
  });

  test('a promise whose action is to fix something still counts', async () => {
    const { backend } = fresh();
    const result = await say(backend, 'receipt-fix-action', '我明天把代码改过来发你。');
    expect(result.receipt?.kind).toBe('commitment');
    expect(result.receipt?.content).toBe('我明天把代码改过来发你');
  });

  test('a reported promise stays the third party\'s after a comma', async () => {
    const { backend } = fresh();
    const result = await say(backend, 'receipt-third-party', '客服说，明天给我退款。');
    expect(result.receipt?.kind).toBe('commitment');
    expect(result.receipt?.owner).toBe('third-party');
    expect(result.receipt?.content).toBe('客服说，明天给我退款');
  });

  test('a conditional promise is still refused after a comma', async () => {
    const { backend } = fresh();
    expect((await say(backend, 'receipt-hypothetical', '如果这周来不及，我下周一之前把方案发你。')).receipt).toBeUndefined();
  });

  test('an agent promise to someone else is not swallowed by the echo guard', async () => {
    const { backend } = fresh();
    const result = await backend.rememberTurnWithResult({
      agentId: 'companion',
      projectId: 'receipt-agent-third-party',
      sessionId: 's-receipt-agent-third-party',
      turnId: `receipt-agent-third-party:${NOW}`,
      userText: '好。',
      assistantText: '我明天把报告发给我组长。',
      timestamp: NOW,
    });
    expect(result.receipt?.kind).toBe('commitment');
    expect(result.receipt?.owner).toBe('agent');
  });

  test('a conditional promise receipt carries its condition and offers create none', async () => {
    const { backend } = fresh();
    const conditional = await say(backend, 'receipt-conditional-0314', '明天有空的话，我把合同寄给你。');
    expect(conditional.receipt?.kind).toBe('commitment');
    expect(conditional.receipt?.dueAt).toBeUndefined();
    expect(conditional.receipt?.dueCondition).toContain('有空的话');
    expect(conditional.receipt?.text).toContain('有空的话');
    const arrived = await say(backend, 'receipt-condition-event-0314', '收到货款后我马上发货。');
    expect(arrived.receipt?.dueCondition).toContain('收到货款后');
    expect(arrived.receipt?.dueAt).toBeUndefined();
    const cross = await say(backend, 'receipt-condition-cross-0314', '等审批通过后，我安排付款。');
    expect(cross.receipt?.dueCondition).toContain('审批通过后');
    expect(cross.receipt?.dueAt).toBeUndefined();
    const listener = await say(backend, 'receipt-condition-listener-0314', '你确认后我就把合同寄给你。');
    expect(listener.receipt?.dueCondition).toContain('确认后');
    expect(listener.receipt?.dueAt).toBeUndefined();
    const offer = await say(backend, 'receipt-offer-0314', '要不我帮你把合同寄了吧。');
    expect(offer.receipt).toBeUndefined();
  });

  test('a promise in its own sentence after a conditional still counts', async () => {
    const { backend } = fresh();
    const result = await say(backend, 'receipt-after-conditional', '如果这周来不及就算了。我明天把文件发你。');
    expect(result.receipt?.kind).toBe('commitment');
    expect(result.receipt?.content).toBe('我明天把文件发你');
  });

  test('a standing plan worded with 还是 is not a promise', async () => {
    const { backend } = fresh();
    expect((await say(backend, 'receipt-still', '我周四还是去健身。')).receipt).toBeUndefined();
  });
});

describe('the receipt actions', () => {
  test('confirm goes through CandidateReviewService and opens the commitment', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, 'receipt-confirm', '我明天把文件发你。');
    const result = kernel.reviewCommitmentReceipt({
      projectId: 'receipt-confirm',
      sourceEventId: turn.rawEventIds[0]!,
      action: 'confirm',
      now: NOW + 1_000,
    });
    expect(result.review.action).toBe('approve');
    expect(result.review.surface).toBe('receipt');
    expect(result.commitment?.content).toContain('文件');
  });

  test('just-a-plan goes through the same service and becomes a prospective intention', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, 'receipt-intention', '我明天把文件发你。');
    const result = kernel.reviewCommitmentReceipt({
      projectId: 'receipt-intention',
      sourceEventId: turn.rawEventIds[0]!,
      action: 'intention',
      now: NOW + 1_000,
    });
    expect(result.review.action).toBe('reject');
    expect(result.intention?.candidateType).toBe('intention');
  });

  test('confirming an intention receipt opens a tentative commitment', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-intention-confirm';
    const turn = await backend.rememberTurnWithResult({
      agentId: 'companion',
      projectId,
      sessionId: `s-${projectId}`,
      turnId: `${projectId}:${NOW}`,
      userText: '好。',
      assistantText: '我准备重构一下解析模块。',
      timestamp: NOW,
    });
    expect(turn.receipt?.kind).toBe('intention');
    const result = kernel.reviewCommitmentReceipt({
      projectId,
      sourceEventId: turn.rawEventIds[1]!,
      action: 'confirm',
      now: NOW + 1_000,
    });
    expect(result.review.action).toBe('approve');
    expect(result.commitment?.content).toContain('重构');
    expect(result.commitment?.confidence).toBe('tentative');
  });

  test('forget goes through the same service and leaves no open commitment', async () => {
    const { kernel, backend } = fresh();
    const turn = await say(backend, 'receipt-forget', '我明天把文件发你。');
    kernel.reviewCommitmentReceipt({
      projectId: 'receipt-forget',
      sourceEventId: turn.rawEventIds[0]!,
      action: 'forget',
      now: NOW + 1_000,
    });
    const open = kernel.commitments.list({ projectId: 'receipt-forget', now: NOW + 1_000 })
      .filter((entry) => entry.status !== 'cancelled' && entry.status !== 'completed');
    expect(open).toHaveLength(0);
  });

  test('plain text only redisplays the buttons', () => {
    expect(receiptTextReply('对')).toEqual({ redisplay: true });
    expect(receiptTextReply('只是打算')).toEqual({ redisplay: true });
    expect(receiptTextReply('别记')).toEqual({ redisplay: true });
    expect(receiptTextReply('明天见')).toBeUndefined();
  });
});

describe('the nightly classifier cannot silently reclassify a confirmed commitment', () => {
  test('a different class for the same evidence enters needs_confirmation', async () => {
    const { kernel, backend } = fresh();
    const projectId = 'receipt-nightly';
    const turn = await say(backend, projectId, '我明天把文件发你。');
    kernel.reviewCommitmentReceipt({
      projectId,
      sourceEventId: turn.rawEventIds[0]!,
      action: 'confirm',
      now: NOW + 1_000,
    });
    const store = (kernel as unknown as { deepWriteCandidateStore: {
      insertRun(input: Record<string, unknown>): { runId: string };
      insertCandidates(input: Array<Record<string, unknown>>): Array<{ status: string }>;
    } }).deepWriteCandidateStore;
    const run = store.insertRun({
      projectId,
      sourceNeuronIds: [],
      mode: 'receipt-test',
      promptHash: 'p',
      outputHash: 'o',
      status: 'succeeded',
      createdAt: NOW + 2_000,
    });
    const candidates = store.insertCandidates([{
      runId: run.runId,
      candidateType: 'temporal_fact_update',
      status: 'candidate',
      confidence: 0.9,
      content: { projectId, statement: '我明天把文件发你。' },
      evidence: [{ eventId: turn.rawEventIds[0] }],
      createdAt: NOW + 2_000,
    }]);
    expect(candidates[0]?.status).toBe('needs_confirmation');
  });
});

describe('a Japanese promise gets a Japanese receipt', () => {
  test('label, prefix and weekday are Japanese; the promise text is untouched', () => {
    const receipt = buildAgentTurnReceipt({
      text: '来週の水曜日までに報告書をスーザンに送ります。',
      role: 'user', occurredAt: Date.UTC(2026, 11, 14, 1), timeZone: 'Asia/Tokyo', sourceEventId: 'evt-ja',
    })!;
    expect(receipt.text).toContain('承知しました');
    expect(receipt.text).toContain('約束');
    expect(receipt.text).toContain('水曜日');
    expect(receipt.text).toContain('報告書をスーザンに送ります');
    expect(receipt.text).not.toContain('记下了');
  });
});

describe('an English promise gets an English receipt', () => {
  test('prefix, label and weekday are English; the promise text is untouched', () => {
    const receipt = buildAgentTurnReceipt({
      text: 'I need to send the Q4 report to Susan by next Wednesday.',
      role: 'user', occurredAt: Date.UTC(2026, 11, 14, 1), timeZone: 'Asia/Tokyo', sourceEventId: 'evt-en',
    })!;
    expect(receipt.text).toContain('Noted');
    expect(receipt.text).toContain('promise');
    expect(receipt.text).toContain('Wed');
    expect(receipt.text).toContain('Q4 report');
    expect(receipt.text).not.toContain('记下了');
  });
});
