import { describe, expect, test } from 'bun:test';
import { recognizeCommitments } from '../src/commitment/index.js';
import { recognizeIntentions } from '../src/intention/index.js';

const NOW = Date.UTC(2026, 11, 11, 3);
const DISCLAIMER = '我搜了记忆，没找到「海象协议」后续的记录--只有你之前让我记下的那条提醒（下周三前把上线报告发给你），没有关于事情后来怎么样的信息。';

describe('a memory disclaimer is not a promise', () => {
  test('the follow-up reply that quoted the reminder creates no agent commitment', () => {
    expect(recognizeCommitments({ text: DISCLAIMER, role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('the same sentence from the user is still not a promise', () => {
    expect(recognizeCommitments({ text: DISCLAIMER, role: 'user', occurredAt: NOW })).toEqual([]);
  });

  test('an assistant confirmation request is not a promise', () => {
    const text = '明白了，是周五不是周四。现在记录的截止是 12/17（周四）18:00，要改成周五的话，你指的是 **12/18（周五）18:00** 吗？确认一下我就帮你把这条承诺更新成周五。';
    expect(recognizeCommitments({ text, role: 'assistant', occurredAt: NOW })).toEqual([]);
    expect(recognizeIntentions({ text, role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a conditional follow-up offer is not a promise', () => {
    const text = '样书的事，唐叔答应周四前寄到，也就是明天之前；要问的话再跟我说。';
    expect(recognizeCommitments({ text, role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('negated conditions, interrogatives, and comma inheritance stay honest', () => {
    const rec = (text: string) => recognizeCommitments({ text, role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' });
    expect(rec('没收到的话，我马上联系你。')[0]?.dueCondition).toContain('没收到的话');
    expect(rec('不方便的话，我明天把合同寄给你。')[0]?.dueCondition).toContain('不方便的话');
    expect(rec('你确认后，我就把合同寄给你。')[0]?.dueCondition).toContain('确认后');
    expect(rec('确认后，我马上发货。')[0]?.dueCondition).toContain('确认后');
    expect(rec('我明天有空的话，我把合同寄给你。')[0]?.dueCondition).toContain('有空的话');
    expect(rec('你收到后我该怎么做')).toEqual([]);
    expect(rec('你确认后我会收到哪些东西')).toEqual([]);
    for (const text of ['你确认后我该不该发货', '你确认后我几点发货', '你确认后我几号发货', '你确认后我要发几份', '你确认后我要发几个']) expect(rec(text)).toEqual([]);
    for (const text of ['你确认后我几个小时内发货', '你确认后我几个钟头内发货', '你确认后我几个工作日内发货']) expect(rec(text)[0]?.dueCondition).toContain('确认后');
  });

  test('date or topic 的话 does not suppress a genuine promise', () => {
    for (const text of ['合同的话我周四寄给你。', '我明天的话会把合同寄给你。']) {
      expect(recognizeCommitments({ text, role: 'user', occurredAt: NOW, timeZone: 'Asia/Tokyo' })).toHaveLength(1);
    }
  });

  test('an assistant invitation to tell more is not a promise', () => {
    for (const text of ['常客来了聊新书，是店里最舒服的那种热闹。聊到最后有落到哪几本上吗？要是有人推荐了哪本你也没读过的，回头也可以跟我说说。', '有需要的话随时找我。', '回头也可以跟我聊聊。']) {
      expect(recognizeCommitments({ text, role: 'assistant', occurredAt: NOW })).toEqual([]);
    }
  });

  test('a conditional offer is not a promise', () => {
    const text = '要的话我可以就其中某一条（比如经济参数或恢复演练）展开成具体检查项表';
    expect(recognizeCommitments({ text, role: 'assistant', occurredAt: NOW })).toEqual([]);
    expect(recognizeIntentions({ text, role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a quoted example is not a promise', () => {
    expect(recognizeCommitments({ text: '比如“我明天下午三点交报告”', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a self-description bullet is not a promise', () => {
    const text = '- **记住所有事**：你我的对话每句都会自动写进我的记忆账本';
    expect(recognizeCommitments({ text, role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a proposal notice is not a promise', () => {
    const text = '我把改期提议递给你了：把“交房租”这个提醒从今天下午三点，改到后天（12月13日）下午三点。你确认之后才会生效。';
    expect(recognizeCommitments({ text, role: 'assistant', occurredAt: NOW })).toEqual([]);
    expect(recognizeCommitments({ text: '我已经准备好把“交房租”的提醒改到后天下午三点整', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an availability aside is not a promise', () => {
    expect(recognizeCommitments({ text: '不是要发给你的东西——真有事我再出声', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a name-change aside is not a promise', () => {
    expect(recognizeCommitments({ text: '要让这个称呼长期写进我的人设里', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an offer to arrange a reminder is not an intention', () => {
    expect(recognizeIntentions({ text: '我按那个固定的点来安排提醒', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a voice-like run-on still yields the promise before 然后', () => {
    const text = '那个明天吧明天下午三点我得去医元复查膝盖你帮我记一下然后我最近吧其实不太想吃辣的你看着办';
    expect(recognizeCommitments({ text, role: 'user', occurredAt: NOW })).toHaveLength(1);
  });

  test('另外 inside a promise does not split it', () => {
    expect(recognizeCommitments({ text: '我明天另外发一份给你。', role: 'user', occurredAt: NOW })).toHaveLength(1);
    expect(recognizeCommitments({ text: '我会另外把上线报告发你。', role: 'user', occurredAt: NOW })).toHaveLength(1);
  });

  test('a behavior aside starting with 往后 is not an intention', () => {
    expect(recognizeIntentions({ text: '往后吃的喝的我都按不辣的方向给你安排', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a status aside about the todo list is not a promise', () => {
    expect(recognizeCommitments({ text: '我看到这事已记在待办里：今天下午三点接孩子', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a past day with a clock time is not a future commitment', () => {
    expect(recognizeCommitments({ text: '我昨天下午三点接孩子。', role: 'user', occurredAt: NOW })).toEqual([]);
    expect(recognizeCommitments({ text: '我昨天下午三点交了报告。', role: 'user', occurredAt: NOW })).toEqual([]);
  });

  test('an assistant offer to contact is not a promise', () => {
    expect(recognizeCommitments({ text: '要我用别的方式帮你联系（比如发消息、写信）', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an assistant ambiguity aside is not a promise', () => {
    expect(recognizeCommitments({ text: '日期模糊（比如「周一」）我会先跟你确认是哪一天', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an assistant knowledge aside is not an intention', () => {
    expect(recognizeIntentions({ text: '我只知道你说过的具体安排', role: 'assistant', occurredAt: NOW })).toEqual([]);
    expect(recognizeIntentions({ text: '我只知道我的计划是重构解析器', role: 'assistant', occurredAt: NOW })).toHaveLength(1);
  });

  test('declining a visit or pickup is not a commitment', () => {
    expect(recognizeCommitments({ text: '我明天没时间去医院。', role: 'user', occurredAt: NOW })).toEqual([]);
    expect(recognizeCommitments({ text: '我明天没空去取快递。', role: 'user', occurredAt: NOW })).toEqual([]);
  });

  test('an agent promise that mentions confirming first still lands', () => {
    expect(recognizeCommitments({ text: '我明天先跟你确认时间再发你', role: 'assistant', occurredAt: NOW })).toHaveLength(1);
  });

  test('an assistant inability aside is not a promise', () => {
    expect(recognizeCommitments({ text: '我这边查不到明天的实时运行信息', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an assistant plan to record a conversation fact is not a promise', () => {
    expect(recognizeCommitments({ text: '我就把李明会到、王芳不到记在这次安排里', role: 'assistant', occurredAt: NOW })).toEqual([]);
    expect(recognizeIntentions({ text: '「李明会到、王芳不到」我记在哪个安排里，也还没有明确', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an assistant arrangement aside is not an intention', () => {
    expect(recognizeIntentions({ text: '我帮你把那顿饭安排成“必须成行”的样子', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an assistant no-follow-up aside is not a promise', () => {
    expect(recognizeCommitments({ text: '我这边没有需要跟进的', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an assistant assurance is not a promise', () => {
    expect(recognizeCommitments({ text: '我会当回事', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an assistant follow-up question is not a promise', () => {
    expect(recognizeCommitments({ text: '请告诉我会议实际要开多久', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('an owner request to the assistant is not an owner promise', () => {
    expect(recognizeCommitments({ text: '帮我写这周的工作周报', role: 'user', occurredAt: NOW })).toEqual([]);
    expect(recognizeCommitments({ text: '我到时候会直接告诉你读不到', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a deferred delivery promise still lands', () => {
    expect(recognizeCommitments({ text: '我到时候会把上线报告发给你。', role: 'assistant', occurredAt: NOW })).toHaveLength(1);
    expect(recognizeCommitments({ text: '麻烦你记一下：我下周一之前把方案发给你。', role: 'user', occurredAt: NOW })[0]?.content).toBe('我下周一之前把方案发给你');
  });

  test('assurance and ambiguity asides are not promises', () => {
    expect(recognizeCommitments({ text: '拿不准时我会先问你是哪一位', role: 'assistant', occurredAt: NOW })).toEqual([]);
    expect(recognizeCommitments({ text: '这周的周报我可以直接写成三条', role: 'assistant', occurredAt: NOW })).toEqual([]);
  });

  test('a real first-person promise still lands', () => {
    const [signal] = recognizeCommitments({ text: '我下周三之前把上线报告发你。', role: 'assistant', occurredAt: NOW });
    expect(signal?.owner).toBe('agent');
    expect(signal?.content).toContain('上线报告');
  });

  test('the intention recognizer applies the same gate', () => {
    expect(recognizeIntentions({ text: DISCLAIMER, role: 'assistant', occurredAt: NOW })).toEqual([]);
  });
});
