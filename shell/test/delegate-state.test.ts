import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScriptedProvider, makeShell, makeTempDir } from './helpers.ts';

const NO_DREAM = { runKernelNight: false, maxEpisodes: 5, windowStartHour: 0, windowEndHour: 1 };
const mock = `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',(line)=>{const m=JSON.parse(line);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}}));else if(m.method==='session/new')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{sessionId:'s1'}}));else if(m.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'外部核对结果：日期和金额两处不一致，附三份文件对照证据。'}}}}));console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}));}});`;

describe('delegation state hooks', () => {
  test('verified delegation closes the matching owner promise and advances but does not finish the active goal', async () => {
    const dir = makeTempDir('delegate-state-');
    const data = join(dir, 'data');
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'acp.json'), JSON.stringify({ agents: { mock: { command: process.execPath, args: ['-e', mock] } } }));
    const provider = new ScriptedProvider([
      { text: '记下了。', toolCalls: [] },
      { text: '', toolCalls: [{ toolCallId: 'b1', toolName: 'bash', input: { command: 'ls' } }] },
      { text: '', toolCalls: [{ toolCallId: 'd1', toolName: 'delegate_acp', input: { agent: 'mock', task: 'Read-only audit of the three project documents for inconsistencies.' } }] },
      { text: '核对完了。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('周五前把三份项目文档的差异清单整理好。');
      await shell.runCommand('goal', 'set 整理并核对项目文档 | 产出一份带证据的差异清单');
      const summary = await shell.submit('这几个文档里的说法有点对不上，你帮我理一理，看看哪里有问题，列个清单给我。');
      expect(summary!.toolCalls.map((call) => call.toolName)).toEqual(expect.arrayContaining(['bash', 'delegate_acp']));
      expect(summary!.toolResults[0]!.isError).toBe(true);
      expect(summary!.toolResults[0]!.output).toContain('delegate_first');
      expect(provider.calls.some((call) => call.messages.some((message) => message.role === 'system' && message.content.includes('This request is complex or multi-step')))).toBe(true);
      const commitments = shell.kernel.commitments.list({ projectId: shell.config.projectId, now: Date.now(), limit: 100 });
      expect(commitments.find((entry) => entry.content.includes('差异清单'))!.status).toBe('completed');
      const goals = new (await import('cogmem')).GoalBook(shell.kernel.eventStore).list(shell.config.projectId);
      expect(goals[0]!.status).toBe('active');
      expect(goals[0]!.progress.some((entry) => entry.note.startsWith('委托外部完成：'))).toBe(true);
    } finally {
      await shell.stop();
    }
  });

  test('a same-turn owner promise is recognized before a verified delegation closes it', async () => {
    const dir = makeTempDir('delegate-same-turn-');
    const data = join(dir, 'data');
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'acp.json'), JSON.stringify({ agents: { mock: { command: process.execPath, args: ['-e', mock] } } }));
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [{ toolCallId: 'd1', toolName: 'delegate_acp', input: { agent: 'mock', task: 'Read-only audit of the three project documents for inconsistencies.' } }] },
      { text: '核对完了。', toolCalls: [] },
    ]);
    const shell = makeShell(dir, provider, { dream: NO_DREAM });
    await shell.start();
    try {
      await shell.submit('周五前把三份项目文档的差异清单整理好，这几个文档里的说法有点对不上，你帮我理一理，看看哪里有问题，列个清单给我。');
      const commitments = shell.kernel.commitments.list({ projectId: shell.config.projectId, now: Date.now(), limit: 100 });
      expect(commitments.find((entry) => entry.content.includes('差异清单'))!.status).toBe('completed');
    } finally {
      await shell.stop();
    }
  });
});
