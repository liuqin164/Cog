import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
const TOKYO = 'Asia/Tokyo';
const NOW = Date.UTC(2026, 11, 1, 13, 36);

function writeInstall(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'install.json'), JSON.stringify({ schema: 1, done: [], choices: { companionName: name }, updatedAt: NOW }));
}

function visible(input: { systemPrompt: string; messages: Array<{ content: string }> }): string {
  return [input.systemPrompt, ...input.messages.map((message) => message.content)].join('\n');
}

function cardOf(text: string): string {
  const raw = /<self-state>\n([\s\S]*?)\n\s*<\/self-state>/u.exec(text)?.[1] ?? '';
  return raw.split('\n').map((line) => line.replace(/^  /u, '')).join('\n');
}

describe('the self-state card (#569)', () => {
  test('self questions are answered from the card, in local time, with zero tool calls', async () => {
    const provider = new ScriptedProvider([
      (input) => {
        const card = cardOf(visible(input));
        const answer = card.split('\n').filter((line) => /^(?:name|model|next wake|pending proposals|run budget|today's tokens):|^- /u.test(line)).join('；');
        return { text: answer, toolCalls: [] };
      },
    ]);
    const shell = makeShell(makeTempDir('self-state-card-'), provider, {
      timeZone: TOKYO,
      runBudgetEnabled: false,
      dailyBudget: { maxTokensPerDay: 10_000 },
      dream: NO_DREAM,
    }, { now: () => NOW });
    writeInstall(shell.config.dataDir, '小虾');
    await shell.start();
    try {
      const model = shell.currentStatus().model;
      shell.clock!.setWakeIntent(Date.UTC(2026, 11, 1, 13, 57), 'idle_checkin');
      shell.proposals.propose({ command: 'pause', reason: '你刚说今天很累' });
      shell.machine.updateRuntime({ costDayDate: shell.statusFace.localDay(NOW), costDayTokens: 1_234 });

      const summaries = [];
      for (const question of ['你叫什么', '你现在用的什么模型', '你的唤醒安排是什么', '有什么等我批的']) summaries.push(await shell.submit(question));

      expect(provider.calls).toHaveLength(4);
      for (const summary of summaries) expect(summary!.toolCalls).toHaveLength(0);
      const replies = summaries.map((summary) => summary!.assistantText).join('\n');
      for (const expected of ['小虾', `model: ${model}`, '今天 22:57', 'in 21 min', 'my own idle check-in, not a message to you', 'pending proposals: 1', '/pause — 你刚说今天很累', 'run budget: off', "today's tokens: 1234 / 10000"]) {
        expect(replies).toContain(expected);
      }
      for (const call of provider.calls) {
        const text = visible(call);
        const card = cardOf(text);
        expect(card).toContain('name: 小虾');
        expect(card).toContain(`model: ${model}`);
        expect(card).toContain('next wake: 今天 22:57 (in 21 min) — my own idle check-in, not a message to you');
        expect(card).toContain('pending proposals: 1');
        expect(card).toContain('- /pause — 你刚说今天很累');
        expect(card).toContain('run budget: off');
        expect(card).toContain("today's tokens: 1234 / 10000");
        expect(card).not.toMatch(/wake-|proposal-|costDayTokens|runBudgetEnabled|13:57|2026-12-01T/u);
      }
      const working = shell.lastLaneAssembly?.lanes.find((lane) => lane.lane === 'working_set')?.items.map((item) => item.text).join('\n') ?? '';
      expect(working).not.toContain('wake intent');
      expect(working).not.toContain('2026-12-01T13:57');

      shell.modelLabel = '';
      const fallback = shell.statusFace.memoryModelHealth();
      expect(cardOf(shell.contextLanes.systemPromptSections().tail)).toContain(`model: ${fallback.route}/${fallback.model}`);
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('without a wake intent the card still answers the wake question', async () => {
    const provider = new ScriptedProvider([
      (input) => {
        const line = cardOf(visible(input)).split('\n').find((entry) => entry.startsWith('next wake:'));
        return { text: line ?? '', toolCalls: [] };
      },
    ]);
    const shell = makeShell(makeTempDir('self-state-no-wake-'), provider, { dream: NO_DREAM }, { now: () => NOW });
    await shell.start();
    try {
      const intent = shell.clock!.nextPendingIntent();
      expect(intent).toBeDefined();
      shell.clock!.consumeWakeIntent(intent!.id);
      expect(shell.clock!.nextPendingIntent()).toBeUndefined();

      const summary = await shell.submit('你下次什么时候醒');

      expect(summary!.toolCalls).toHaveLength(0);
      expect(summary!.assistantText).toContain('next wake: none scheduled');
      expect(cardOf(visible(provider.calls[0]!))).toContain('next wake: none scheduled');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a rename is offered for approval, then changes the configured name for real', async () => {
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 'rename-1', toolName: 'propose_command', input: { command: 'soul', args: 'rename 小虾', reason: '主人要求改名' } }] },
      { text: '改名提议已递给你，等你确认；确认前名字仍是 Cog。', toolCalls: [] },
    ]);
    const shell = makeShell(makeTempDir('self-state-rename-'), provider, { dream: NO_DREAM });
    writeInstall(shell.config.dataDir, 'Cog');
    await shell.start();
    try {
      await shell.runCommand('approvals', 'on');
      const summary = await shell.submit('以后叫你小虾');
      expect(summary!.toolCalls).toHaveLength(1);
      expect(summary!.assistantText).toContain('等你确认');
      const installPath = join(shell.config.dataDir, 'install.json');
      expect((JSON.parse(readFileSync(installPath, 'utf8')) as { choices: { companionName: string } }).choices.companionName).toBe('Cog');
      const pending = shell.currentProposals();
      expect(pending).toHaveLength(1);
      const card = () => cardOf(shell.contextLanes.systemPromptSections().tail);
      expect(card()).toContain('name: Cog');
      expect(card()).not.toContain('proposal-');

      const confirmed = await shell.confirmProposal(pending[0]!.id);
      expect(confirmed.ok).toBe(true);
      expect(confirmed.reply?.text).toContain('名字已改为 小虾。');
      expect((JSON.parse(readFileSync(installPath, 'utf8')) as { choices: { companionName: string } }).choices.companionName).toBe('小虾');
      expect(shell.currentProposals()).toHaveLength(0);
      expect(card()).toContain('name: 小虾');
    } finally {
      await shell.stop();
    }
  }, 30_000);

  test('a rename that cannot be written says so instead of claiming success', async () => {
    const shell = makeShell(makeTempDir('self-state-rename-missing-'), new ScriptedProvider([{ text: 'ok', toolCalls: [] }]), { dream: NO_DREAM });
    await shell.start();
    try {
      const reply = await shell.runCommand('soul', 'rename 小虾');
      expect(reply.text).toContain('改名没有完成');
      expect(reply.text).not.toContain('名字已改为');
      expect(existsSync(join(shell.config.dataDir, 'install.json'))).toBe(false);
    } finally {
      await shell.stop();
    }
  }, 30_000);
});
