import { describe, expect, test } from 'bun:test';
import { ProposalsHandlers } from '../src/proposals-handlers.ts';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { windowStartHour: 0, windowEndHour: 1, runKernelNight: false, maxEpisodes: 5 };
function lastPrompt(provider: ScriptedProvider): string {
  const call = provider.calls.at(-1)!;
  return [call.systemPrompt, ...call.messages.map((message) => message.content)].join('\n');
}

describe('open commitments in the prompt', () => {
  test('a promise said in chat is in the book without waiting for a tick', async () => {
    const shell = makeShell(makeTempDir('commitment-turn-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('帮我记一下：下周三之前把分享稿发给你。');
      const now = Date.now();
      const rows = shell.kernel.commitments.list({ projectId: shell.config.projectId, now });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.content).toContain('分享稿');
      expect(shell.systemPromptSections().tail).toContain('<open-commitments>');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('sending something to a third party does not close their promise', async () => {
    const shell = makeShell(makeTempDir('commitment-third-party-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }, { text: '好。', toolCalls: [] }, { text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('周叔答应周四前把样品报价发给我。');
      await shell.submit('冬季新品清单已经发给周叔了。');
      await shell.submit('我已经把样品报价发给了周叔了。');
      const now = Date.now();
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now });
      const rows = shell.kernel.commitments.list({ projectId: shell.config.projectId, now });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.owner).toBe('third-party');
      expect(rows[0]?.status).not.toBe('completed');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a third-party reschedule updates the original without a duplicate and completion closes it', async () => {
    const at = Date.UTC(2027, 2, 1, 1);
    const shell = makeShell(makeTempDir('commitment-third-reschedule-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM, timeZone: 'UTC' }, { now: () => at });
    await shell.start();
    try {
      await shell.submit('林岚答应下周三前把样机清单发给我。');
      await shell.submit('我下周三前也要把样机清单发给客户。');
      await shell.submit('林岚说改到下周五前把样机清单发给我。');
      const projectId = shell.config.projectId;
      shell.kernel.commitments.compile({ projectId, now: at + 10_000 });
      let rows = shell.kernel.commitments.list({ projectId, now: at + 10_000, limit: 20 });
      expect(rows).toHaveLength(2);
      const owner = rows.find((row) => row.owner === 'user')!;
      const third = rows.find((row) => row.owner === 'third-party')!;
      expect(third.content).toContain('林岚答应');
      expect(third.content).toContain('下周五');
      expect(third.dueAt).toBeGreaterThan(owner.dueAt!);
      await shell.submit('林岚说样机清单已经发给我了，我刚收到。');
      shell.kernel.commitments.compile({ projectId, now: at + 20_000 });
      rows = shell.kernel.commitments.list({ projectId, now: at + 20_000, limit: 20 });
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.owner === 'user')!.status).toBe('pending');
      expect(rows.find((row) => row.owner === 'third-party')!.status).toBe('completed');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a recorded promise is visible, and disappears once cancelled', async () => {
    const shell = makeShell(makeTempDir('commitment-context-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      expect(shell.systemPromptSections().tail).not.toContain('<open-commitments>');
      const now = Date.now();
      const projectId = shell.config.projectId;
      const turn = await shell.backend.rememberTurnWithResult({
        agentId: shell.config.agentId,
        projectId,
        sessionId: shell.config.sessionId,
        turnId: 'commitment-context-seed',
        userText: '帮我记一下：下周三之前把分享稿发给你。',
        assistantText: '好。',
        timestamp: now,
      });
      shell.kernel.commitments.compile({ projectId, now });
      const tail = shell.systemPromptSections().tail;
      expect(tail).toContain('<open-commitments>');
      expect(tail).toContain('分享稿');

      const commitment = shell.kernel.commitments.list({ projectId, now })[0]!;
      shell.kernel.commitments.cancel({ projectId, commitmentId: commitment.commitmentId, evidenceEventId: turn.rawEventIds[0]!, now });
      expect(shell.systemPromptSections().tail).not.toContain('分享稿');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('open commitments stay out of unrelated person questions', async () => {
    const at = Date.parse('2028-06-01T02:00:00Z');
    const shell = makeShell(makeTempDir('commitment-isolation-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM, timeZone: 'Asia/Shanghai' }, { now: () => at });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: shell.config.sessionId, turnId: 'isolation-seed', userText: '我答应方老师，下周四前把珍本清单发过去。', assistantText: '好。', timestamp: at });
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: at + 1000 });
      shell.currentRunUserText = '王医生答应我什么了？';
      expect(shell.systemPromptSections().tail).not.toContain('<open-commitments>');
      expect(shell.systemPromptSections().tail).not.toContain('珍本清单');
      shell.currentRunUserText = '方老师的生日是哪天？';
      expect(shell.systemPromptSections().tail).not.toContain('<open-commitments>');
      expect(shell.systemPromptSections().tail).not.toContain('珍本清单');
      shell.currentRunUserText = '方老师的生日是什么时候？';
      expect(shell.systemPromptSections().tail).not.toContain('<open-commitments>');
      expect(shell.systemPromptSections().tail).not.toContain('珍本清单');
      shell.currentRunUserText = '我答应方老师什么时候把珍本清单发过去？';
      expect(shell.systemPromptSections().tail).toContain('<open-commitments>');
      expect(shell.systemPromptSections().tail).toContain('珍本清单');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('prompt commitment lists stay scoped to the named recipient and explicit all', async () => {
    const at = Date.parse('2028-06-01T02:00:00Z');
    const provider = new ScriptedProvider(Array.from({ length: 8 }, () => ({ text: '好。', toolCalls: [] })));
    const shell = makeShell(makeTempDir('commitment-prompt-scope-'), provider, { dream: NO_DREAM, timeZone: 'Asia/Shanghai' }, { now: () => at });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-fang', turnId: 'scope-fang', userText: '我答应方老师，下周四前把珍本清单发过去。', assistantText: '好。', timestamp: at });
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-chen', turnId: 'scope-chen', userText: '我答应陈思远，下周五前把样书寄过去。', assistantText: '好。', timestamp: at + 1000 });
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: at + 2000 });
      await shell.submit('王医生有哪些待办？');
      let prompt = lastPrompt(provider);
      expect(prompt).not.toContain('<open-commitments>');
      expect(prompt).not.toContain('珍本清单');
      expect(prompt).not.toContain('样书');
      await shell.submit('列出方老师的待办');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 1 条');
      expect(prompt).toContain('2028/06/08 18:00');
      expect(prompt).toContain('方老师');
      expect(prompt).toContain('珍本清单');
      expect(prompt).not.toContain('陈思远');
      expect(prompt).not.toContain('样书');
      await shell.submit('方老师让我把所有待办列出来');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 2 条');
      expect(prompt).toContain('方老师');
      expect(prompt).toContain('珍本清单');
      expect(prompt).toContain('陈思远');
      expect(prompt).toContain('样书');
      await shell.submit('把所有待办列出来');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('共 2 条');
      expect(prompt).toContain('方老师');
      expect(prompt).toContain('珍本清单');
      expect(prompt).toContain('陈思远');
      expect(prompt).toContain('样书');
      await shell.submit('我答应方老师什么时候把珍本清单发过去？');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('珍本清单');
      expect(prompt).toContain('2028/06/08 18:00');
      expect(prompt).toContain('方老师');
      expect(prompt).toMatch(/mem:evt-/u);
      expect(prompt).not.toContain('陈思远');
      expect(prompt).not.toContain('样书');
    } finally {
      await shell.stop();
    }
  }, 60_000);

  test('prompt list-all scopes multiple named recipients while a single named speaker lists all', async () => {
    const at = Date.parse('2028-06-01T02:00:00Z');
    const provider = new ScriptedProvider(Array.from({ length: 6 }, () => ({ text: '好。', toolCalls: [] })));
    const shell = makeShell(makeTempDir('commitment-multi-named-'), provider, { dream: NO_DREAM, timeZone: 'Asia/Shanghai' }, { now: () => at });
    await shell.start();
    try {
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-fang', turnId: 'multi-fang', userText: '我答应方老师，下周四前把珍本清单发过去。', assistantText: '好。', timestamp: at });
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-wang', turnId: 'multi-wang', userText: '我答应王医生，下周三前把报价单发过去。', assistantText: '好。', timestamp: at + 1000 });
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-chen', turnId: 'multi-chen', userText: '我答应陈思远，下周五前把样书寄过去。', assistantText: '好。', timestamp: at + 2000 });
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: at + 3000 });
      await shell.submit('列出方老师的待办');
      let prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 1 条');
      expect(prompt).toContain('方老师');
      expect(prompt).not.toContain('王医生');
      expect(prompt).not.toContain('陈思远');
      await shell.submit('方老师和王医生所有待办');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 2 条');
      expect(prompt).toContain('方老师');
      expect(prompt).toContain('王医生');
      expect(prompt).not.toContain('陈思远');
      expect(prompt).not.toContain('样书');
      await shell.submit('方老师让我把所有待办列出来');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 3 条');
      expect(prompt).toContain('方老师');
      expect(prompt).toContain('王医生');
      expect(prompt).toContain('陈思远');
      expect(prompt).toContain('样书');
    } finally {
      await shell.stop();
    }
  }, 30_000);
  test('prompt named-recipient scoping ignores content mentions for recipient-bound commitments', async () => {
    const at = Date.parse('2028-06-01T02:00:00Z');
    const provider = new ScriptedProvider(Array.from({ length: 8 }, () => ({ text: '好。', toolCalls: [] })));
    const shell = makeShell(makeTempDir('commitment-content-mention-'), provider, { dream: NO_DREAM, timeZone: 'Asia/Shanghai' }, { now: () => at });
    await shell.start();
    try {
      const own = await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-fang', turnId: 'mention-fang', userText: '我答应方老师，下周四前把珍本清单发过去并帮方老师整理资料。', assistantText: '好。', timestamp: at });
      const wang = await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: 'seeded-wang', turnId: 'mention-wang', userText: '我答应王医生，帮方老师带材料。', assistantText: '好。', timestamp: at + 1000 });
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: at + 2000 });
      shell.kernel.eventStore.append({
        streamId: 'commitment:wang-content-fang',
        streamType: 'system',
        eventType: 'COMMITMENT_OPENED',
        projectId: shell.config.projectId,
        sourceId: 'commitment',
        occurredAt: at + 1000,
        payload: { commitmentId: 'wang-content-fang', owner: 'user', content: '我答应王医生，帮方老师带材料。', recipient: '王医生', dueAt: at + 86_400_000, confidence: 'explicit', sourceRefs: [{ eventId: wang.rawEventIds[0]! }], openedAt: at + 1000, version: 1 },
      });
      shell.kernel.eventStore.append({
        streamId: 'commitment:no-recipient-fang',
        streamType: 'system',
        eventType: 'COMMITMENT_OPENED',
        projectId: shell.config.projectId,
        sourceId: 'commitment',
        occurredAt: at,
        payload: { commitmentId: 'no-recipient-fang', owner: 'user', content: '帮方老师整理资料。', dueAt: at + 86_400_000, confidence: 'explicit', sourceRefs: [{ eventId: own.rawEventIds[0]! }], openedAt: at, version: 1 },
      });
      await shell.submit('列出方老师的待办');
      let prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 2 条');
      expect(prompt).toContain('方老师');
      expect(prompt).toContain('珍本清单');
      expect(prompt).toContain('整理资料');
      expect(prompt).not.toContain('王医生');
      expect(prompt).not.toContain('带材料');
      await shell.submit('方老师有哪些待办');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 2 条');
      expect(prompt).toContain('珍本清单');
      expect(prompt).toContain('整理资料');
      expect(prompt).not.toContain('王医生');
      expect(prompt).not.toContain('带材料');
      await shell.submit('王医生有哪些待办');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 1 条');
      expect(prompt).toContain('王医生');
      expect(prompt).toContain('带材料');
      expect(prompt).not.toContain('珍本清单');
      expect(prompt).not.toContain('整理资料');
      await shell.submit('方老师让我把所有待办列出来');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 3 条');
      expect(prompt).toContain('珍本清单');
      expect(prompt).toContain('带材料');
      expect(prompt).toContain('整理资料');
    } finally {
      await shell.stop();
    }
  }, 30_000);
  test('prompt commitments fail closed on other agents and invalid sources', async () => {
    const at = Date.parse('2028-06-01T02:00:00Z');
    const provider = new ScriptedProvider(Array.from({ length: 8 }, () => ({ text: '好。', toolCalls: [] })));
    const shell = makeShell(makeTempDir('commitment-prompt-sources-'), provider, { dream: NO_DREAM, timeZone: 'Asia/Shanghai' }, { now: () => at });
    await shell.start();
    try {
      const projectId = shell.config.projectId;
      const agentId = shell.config.agentId;
      const valid = await shell.backend.rememberTurnWithResult({ agentId, projectId, sessionId: 'seeded-valid', turnId: 'sources-valid', userText: '我答应方老师，下周四前把珍本清单发过去。', assistantText: '好。', timestamp: at });
      const validEventId = valid.rawEventIds[0]!;
      await shell.backend.rememberTurnWithResult({ agentId: 'other-agent', projectId, sessionId: 'seeded-other', turnId: 'sources-other', userText: '我答应林晓梅，下周三前把合同发过去。', assistantText: '好。', timestamp: at + 1000 });
      shell.kernel.commitments.compile({ projectId, now: at + 2000 });
      const secretEventId = shell.kernel.eventStore.append({
        streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId, workspaceId: 'ws1', sourceId: agentId, role: 'user', occurredAt: at,
        payload: { text: '秘密记录', metadata: { secretFindings: { total: 1, byKind: {} } } },
      }).eventId;
      const excludedEventId = shell.kernel.eventStore.append({
        streamId: 's', streamType: 'thread', eventType: 'RAW_EVENT_RECORDED', rawEventType: 'message', projectId, workspaceId: 'ws1', sourceId: agentId, role: 'user', occurredAt: at,
        payload: { text: '别记这个', metadata: { memoryExcluded: true } },
      }).eventId;
      const open = (id: string, content: string, sourceRefs: Array<{ eventId: string }>, recipient?: string, extra: Record<string, unknown> = {}) => {
        shell.kernel.eventStore.append({
          streamId: `commitment:${id}`, streamType: 'system', eventType: 'COMMITMENT_OPENED', projectId, sourceId: 'commitment', occurredAt: at,
          payload: { commitmentId: id, owner: 'user', content, ...(recipient ? { recipient } : {}), dueAt: at + 7 * 86_400_000, confidence: 'explicit', sourceRefs, openedAt: at, version: 1, ...extra },
        });
      };
      const close = (id: string, content: string, sourceRefs: Array<{ eventId: string }>, recipient?: string) => {
        open(id, content, sourceRefs, recipient);
        shell.kernel.eventStore.append({
          streamId: `commitment:${id}`, streamType: 'system', eventType: 'COMMITMENT_CLOSED', projectId, sourceId: 'commitment', occurredAt: at - 1000,
          payload: { commitmentId: id, projectId, status: 'completed', closedAt: at - 1000, sourceRefs, version: 2 },
        });
      };
      open('missing-second', '幽灵任务', [{ eventId: validEventId }, { eventId: 'evt-missing' }], '王医生');
      open('empty-sources', '无出处任务', []);
      open('secret-second', '秘密任务', [{ eventId: validEventId }, { eventId: secretEventId }], '周医生');
      open('excluded-second', '排除任务', [{ eventId: validEventId }, { eventId: excludedEventId }], '赵医生');
      open('other-agent-entry', '别的 agent 承诺', [{ eventId: validEventId }], '钱老师', { owner: 'agent', agentId: 'other-agent' });
      await shell.submit('把所有待办列出来');
      let prompt = lastPrompt(provider);
      expect(prompt).toContain('<open-commitments>');
      expect(prompt).toContain('共 1 条');
      expect(prompt).toContain('方老师');
      expect(prompt).toContain('珍本清单');
      expect(prompt).toContain('06/08 18:00');
      for (const hidden of ['林晓梅', '合同', '幽灵任务', '无出处任务', '秘密任务', '排除任务', '别的 agent 承诺', '王医生', '周医生', '赵医生', '钱老师']) {
        expect(prompt).not.toContain(hidden);
      }
      close('closed-ok-1', '已完成清单甲', [{ eventId: validEventId }], '方老师');
      close('closed-ok-2', '已完成样书乙', [{ eventId: validEventId }], '陈思远');
      close('closed-missing', '已完成幽灵丙', [{ eventId: validEventId }, { eventId: 'evt-missing' }], '孙医生');
      close('closed-secret', '已完成秘密丁', [{ eventId: validEventId }, { eventId: secretEventId }], '李医生');
      await shell.submit('列出所有待办');
      prompt = lastPrompt(provider);
      expect(prompt).toContain('<recently-closed>');
      expect(prompt).toContain('已完成清单甲');
      expect(prompt).toContain('已完成样书乙');
      for (const hidden of ['已完成幽灵丙', '已完成秘密丁', '孙医生', '李医生']) {
        expect(prompt).not.toContain(hidden);
      }
    } finally {
      await shell.stop();
    }
  }, 60_000);

  test('seven open promises show the total and mark overdue rows', async () => {
    const shell = makeShell(makeTempDir('commitment-total-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const now = Date.now();
      const projectId = shell.config.projectId;
      for (let i = 1; i <= 7; i += 1) {
        await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId, sessionId: shell.config.sessionId, turnId: `commitment-total-${i}`, userText: `明天提醒我交第${i}份报告`, assistantText: '好。', timestamp: now - 48 * 3_600_000 + i });
      }
      shell.kernel.commitments.compile({ projectId, now });
      const tail = shell.systemPromptSections().tail;
      expect(tail).toContain('共 7 条，这里显示 5 条');
      expect(tail).toContain('[已过期]');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('the prompt states the date of the first user memory', async () => {
    const shell = makeShell(makeTempDir('commitment-first-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const at = Date.UTC(2026, 11, 15, 1);
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: shell.config.sessionId, turnId: 'first-memory', userText: '我们从今天开始聊', assistantText: '好。', timestamp: at });
      expect(shell.systemPromptSections().tail).toContain('first memory: 2026-12-15');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('natural completion lists candidates and accepts first or both', async () => {
    const shell = makeShell(makeTempDir('commitment-disambig-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const now = Date.now();
      const projectId = shell.config.projectId;
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId, sessionId: shell.config.sessionId, turnId: 'disambig-1', userText: '明天下午三点提醒我带年糕复查', assistantText: '好。', timestamp: now });
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId, sessionId: shell.config.sessionId, turnId: 'disambig-2', userText: '后天上午十点提醒我复查牙科', assistantText: '好。', timestamp: now });
      shell.kernel.commitments.compile({ projectId, now: now + 1 });
      const ask = await shell.submit('那个复查的做完了');
      expect(ask?.assistantText).toContain('1.');
      expect(ask?.assistantText).toContain('2.');
      expect(ask?.assistantText).toContain('第一条');
      expect(ask?.assistantText).not.toContain('用 id');
      const pick = await shell.submit('第一条');
      expect(pick?.assistantText).toContain('已完成承诺');
      const open = shell.kernel.commitments.list({ projectId, now: now + 2, statuses: ['pending', 'due_soon', 'overdue'] });
      expect(open).toHaveLength(1);
      expect(open[0]!.content).toContain('牙科');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('memory commitments pages through five at a time with totals and expiry', async () => {
    const shell = makeShell(makeTempDir('commitment-pages-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const now = Date.now();
      const projectId = shell.config.projectId;
      for (let i = 1; i <= 7; i += 1) {
        await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId, sessionId: shell.config.sessionId, turnId: `page-${i}`, userText: `明天提醒我交第${i}份报告`, assistantText: '好。', timestamp: now - 48 * 3_600_000 + i });
      }
      shell.kernel.commitments.compile({ projectId, now });
      const one = await shell.host.tools.invoke('memory', { toolCallId: 'p1', input: { action: 'commitments', n: 1 } }, { runId: 'test' });
      const two = await shell.host.tools.invoke('memory', { toolCallId: 'p2', input: { action: 'commitments', n: 2 } }, { runId: 'test' });
      expect(one.output).toContain('total 7, page 1, showing 7');
      expect(one.output).toContain('[已过期]');
      expect(two.output).toContain('total 7, page 2, showing 0');
      expect(two.output).toContain('only 1 page(s), omit n or use n=1');
      expect(two.output.split('\n')).toHaveLength(1);
      expect(one.output.split('\n')).toHaveLength(8);
      const tail = shell.systemPromptSections().tail;
      expect(tail).toContain('never use an HTTP Date header');
      expect(tail).toContain('at most once per ambiguity');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a repeated ask_user question is refused at runtime', () => {
    const fake = { trace: { append() {} }, runTier: 'work', machine: { state: 'RUNNING' }, askedQuestionKeys: new Set<string>() } as any;
    const handlers = new ProposalsHandlers(fake);
    expect(handlers.askUser({ question: '下周六还是这周六？' }).ok).toBe(true);
    const again = handlers.askUser({ question: '下周六还是这周六？' });
    expect(again.ok).toBe(false);
    expect(again.text).toContain('already_asked');
  });

  test('a lost pending choice after restart relists open promises', async () => {
    const dir = makeTempDir('choice-restart-');
    const provider = () => new ScriptedProvider([{ text: '好。', toolCalls: [] }]);
    const first = makeShell(dir, provider(), { dream: NO_DREAM });
    await first.start();
    try {
      const now = Date.now();
      await first.backend.rememberTurnWithResult({ agentId: first.config.agentId, projectId: first.config.projectId, sessionId: first.config.sessionId, turnId: 'r1', userText: '明天下午三点提醒我带年糕复查', assistantText: '好。', timestamp: now });
      await first.backend.rememberTurnWithResult({ agentId: first.config.agentId, projectId: first.config.projectId, sessionId: first.config.sessionId, turnId: 'r2', userText: '后天上午十点提醒我复查牙科', assistantText: '好。', timestamp: now });
      first.kernel.commitments.compile({ projectId: first.config.projectId, now: now + 1 });
      expect((await first.submit('那个复查的做完了'))?.assistantText).toContain('第一条');
    } finally {
      await first.stop();
    }
    const second = makeShell(dir, provider(), { dream: NO_DREAM });
    await second.start();
    try {
      const reply = await second.submit('第二条');
      expect(reply?.assistantText).toContain('重新列');
      expect(reply?.assistantText).toContain('牙科');
      expect(second.kernel.commitments.list({ projectId: second.config.projectId, now: Date.now(), statuses: ['pending', 'due_soon', 'overdue'] })).toHaveLength(2);
    } finally {
      await second.stop();
    }
  }, 30_000);

  test('a long promise line keeps a person name whole at the cut', async () => {
    const at = Date.parse('2028-06-01T02:00:00Z');
    const shell = makeShell(makeTempDir('commitment-clip-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM, timeZone: 'UTC' }, { now: () => at });
    await shell.start();
    try {
      const content = `我下周一前把${'海象报'.repeat(37)}发给方老师`;
      await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: shell.config.sessionId, turnId: 'clip', userText: `${content}。`, assistantText: '好。', timestamp: at });
      shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: at });
      const line = shell.systemPromptSections().tail.split('\n').find((row) => row.includes('海象报'));
      expect(line).toContain('发给方老师');
      expect(line).not.toMatch(/方老(?!师)/u);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a kinship term stays whole at the 120-character cut', async () => {
    const at = Date.parse('2028-06-01T02:00:00Z');
    for (const term of ['外婆', '姐姐', '哥哥']) {
      const shell = makeShell(makeTempDir('commitment-kin-'), new ScriptedProvider([{ text: '好。', toolCalls: [] }]), { dream: NO_DREAM, timeZone: 'UTC' }, { now: () => at });
      await shell.start();
      try {
        const content = `我下周一前把${'海象报'.repeat(37)}发给${term}`;
        await shell.backend.rememberTurnWithResult({ agentId: shell.config.agentId, projectId: shell.config.projectId, sessionId: shell.config.sessionId, turnId: `kin-${term}`, userText: `${content}。`, assistantText: '好。', timestamp: at });
        shell.kernel.commitments.compile({ projectId: shell.config.projectId, now: at });
        expect(shell.kernel.commitments.list({ projectId: shell.config.projectId, now: at })[0]!.recipient).toBe(term);
        const line = shell.systemPromptSections().tail.split('\n').find((row) => row.includes('海象报'));
        expect(line).toContain(`发给${term}`);
      } finally {
        await shell.stop();
      }
    }
  }, 60_000);
});
