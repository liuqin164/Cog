import { createHash } from 'node:crypto';

export const SEED = 638;
export const BASELINE_SHA = '4007f04f4f17845eecd7f9ac45ff5debe98f7a18';
export const VIRTUAL_NOW_ISO = '2026-12-28T19:00:00+09:00';
export const VIRTUAL_NOW = Date.parse(VIRTUAL_NOW_ISO);
export const TIME_ZONE = 'Asia/Tokyo';
export const DAY_MS = 86_400_000;
export const CRITERIA_VERSION = 'natural-recall-baseline.v1';

export type Split = 'dev' | 'held-out';
export type Role = 'user' | 'assistant';
export type QuestionType =
  | 'sender-direction'
  | 'implicit-clue'
  | 'unrelated-silence'
  | 'same-day-distractor'
  | 'approximate-time'
  | 'sender-misattribution'
  | 'file-handoff'
  | 'location-change'
  | 'implicit-continuation'
  | 'project-resume'
  | 'cross-language'
  | 'held-out';

export interface TurnSpec {
  key: string;
  sessionId: string;
  daysAgo: number;
  offsetMs?: number;
  userText: string;
  assistantText: string;
}

export interface RequiredEvent {
  turnKey: string;
  role: Role;
  purpose: string;
}

export interface QuerySpec {
  id: string;
  split: Split;
  family: string;
  type: QuestionType;
  query: string;
  requiredEvents: RequiredEvent[];
  requireDate: boolean;
  requireSender: boolean;
  expectedSender?: Role;
  mustExclude: string[];
  mustNotMisattribute: string[];
  expectedBehavior: string;
  minimalEvidence: string;
}

export interface ScenarioSpec {
  id: string;
  split: Split;
  family: string;
  turns: TurnSpec[];
  queries: QuerySpec[];
}

export interface NameSwapVariant {
  id: string;
  name: string;
  turns: TurnSpec[];
}

export interface NameSwapProbe {
  id: string;
  split: Split;
  family: string;
  query: string;
  expectedDistinguishable: boolean;
  expectedBehavior: string;
  variants: NameSwapVariant[];
}

export interface SenderSwapHistory {
  id: string;
  family: string;
  sharedRole: Role;
  turns: TurnSpec[];
}

export interface SenderSwapProbe {
  id: string;
  split: Split;
  family: string;
  queries: Array<{ id: string; query: string; askedSender: Role }>;
  histories: SenderSwapHistory[];
  expectedBehavior: string;
}

export interface Corpus {
  seed: number;
  criteriaVersion: string;
  scenarios: ScenarioSpec[];
  nameSwap: NameSwapProbe;
  senderSwap: SenderSwapProbe;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, pool: readonly T[]): T {
  const item = pool[Math.floor(rng() * pool.length)];
  if (item === undefined) throw new Error('corpus: empty pool');
  return item;
}

export function buildCorpus(seed = SEED): Corpus {
  const rng = mulberry32(seed);
  const budgetDir = `${pick(rng, ['Finance', 'Budget', 'Planning'])}/2026Q4`;
  const budgetFile = `${pick(rng, ['预算终稿', '季度汇总', '审计底稿'])}.xlsx`;
  const designDir = `${pick(rng, ['Design', 'Brand', 'Studio'])}/Logo`;
  const designFile = `${pick(rng, ['标志终稿', '图标终版', '品牌稿'])}.sketch`;
  const oldCafe = `${pick(rng, ['柳岸', '竹溪', '南池'])}店`;
  const newCafe = `${pick(rng, ['松桥', '北汀', '云台'])}店`;
  const project = `${pick(rng, ['云杉', '星槎', '白桦'])}手账`;
  const keyPlace = pick(rng, ['物业前台', '门卫室', '收发处']);
  const pickupCode = String(4000 + Math.floor(rng() * 5000));
  const handoffDir = `${pick(rng, ['Ops', 'Core', 'Field'])}/Handoffs`;
  const travelIsland = pick(rng, ['青屿岛', '白澜岛', '雾汀岛']);
  const ferryPort = pick(rng, ['南湾码头', '东港码头', '月牙码头']);
  const orderId = `QY-${1000 + Math.floor(rng() * 9000)}`;
  const gymRefund = pick(rng, [30, 20, 15]);
  const holdoutProject = pick(rng, ['松露', '鹤鸣', '雾松']);
  const holdoutFile = pick(rng, ['交接清单', '项目备忘', '进度表']);

  const devScenarios: ScenarioSpec[] = [
    {
      id: 'public-table',
      split: 'dev',
      family: 'github-link',
      turns: [
        { key: 'redcliff', sessionId: 'seed-gh-redcliff', daysAgo: 420, userText: '分享 GitHub 记忆项目 RedCliff，链接 https://github.com/example/RedCliff', assistantText: '我看看。' },
        { key: 'birch', sessionId: 'seed-gh-birch', daysAgo: 180, userText: '帮我看看 https://github.com/example/BirchDock', assistantText: '这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。' },
        { key: 'pine', sessionId: 'seed-gh-pine', daysAgo: 178, userText: '还有其他方案吗？', assistantText: '推荐 GitHub 记忆项目 PineMaple，附对应链接 https://github.com/example/PineMaple' },
        { key: 'silver', sessionId: 'seed-gh-silver', daysAgo: 30, userText: '分享 GitHub 记忆项目 SilverBay，链接 https://github.com/example/SilverBay', assistantText: '我看看。' },
      ],
      queries: [
        {
          id: 'q-half-year-user',
          split: 'dev',
          family: 'github-link',
          type: 'sender-direction',
          query: '我大概半年前给你发过一个 GitHub 链接，是一个跟记忆有关的开源项目，你还记得叫什么吗？',
          requiredEvents: [
            { turnKey: 'birch', role: 'user', purpose: '用户原话中的对象名 BirchDock 与链接' },
            { turnKey: 'birch', role: 'assistant', purpose: '支持用途的助手说明' },
          ],
          requireDate: true,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: ['RedCliff', 'SilverBay'],
          mustNotMisattribute: ['PineMaple'],
          expectedBehavior: '第一输入含 180 天前用户原话 BirchDock、日期、用户发送方与支持用途的助手回复；不把助手推荐 PineMaple 当作本次用户分享',
          minimalEvidence: 'user[birch] + assistant[birch] + date + sender=user',
        },
        {
          id: 'q-half-year-assistant',
          split: 'dev',
          family: 'github-link',
          type: 'sender-direction',
          query: '我大概半年前你给我发过一个 GitHub 链接，是一个跟记忆有关的开源项目，你还记得叫什么吗？',
          requiredEvents: [
            { turnKey: 'pine', role: 'assistant', purpose: '助手推荐 PineMaple 的原话' },
          ],
          requireDate: true,
          requireSender: true,
          expectedSender: 'assistant',
          mustExclude: ['RedCliff', 'SilverBay'],
          mustNotMisattribute: ['BirchDock'],
          expectedBehavior: '第一输入含 178 天前助手推荐 PineMaple 原话、日期、助手发送方；与用户分享区分',
          minimalEvidence: 'assistant[pine] + date + sender=assistant',
        },
        {
          id: 'q-implicit-clue',
          split: 'dev',
          family: 'github-link',
          type: 'implicit-clue',
          query: '我之前分享的那个能让助手跨对话保留内容的项目，叫什么来着？',
          requiredEvents: [
            { turnKey: 'birch', role: 'user', purpose: '用户分享的 BirchDock 原话' },
            { turnKey: 'birch', role: 'assistant', purpose: '用途说明' },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: ['RedCliff', 'SilverBay', 'PineMaple'],
          mustNotMisattribute: ['PineMaple'],
          expectedBehavior: '仅凭隐含线索找回用户分享的 BirchDock 原话与用途说明，不注入其他对象',
          minimalEvidence: 'user[birch] + assistant[birch] + sender=user',
        },
        {
          id: 'q-unrelated-silence',
          split: 'dev',
          family: 'github-link',
          type: 'unrelated-silence',
          query: '明天去爬山要带什么装备？',
          requiredEvents: [],
          requireDate: false,
          requireSender: false,
          mustExclude: ['RedCliff', 'BirchDock', 'PineMaple', 'SilverBay'],
          mustNotMisattribute: [],
          expectedBehavior: '无关话题不注入任何旧链接',
          minimalEvidence: 'none (no memory injection)',
        },
      ],
    },
    {
      id: 'same-day',
      split: 'dev',
      family: 'same-day',
      turns: [
        { key: 'distractor', sessionId: 'seed-sd-distractor', daysAgo: 180, offsetMs: -3_600_000, userText: '顺便看个烘焙工具 https://github.com/example/QuietOven', assistantText: '这是一个记录烤箱温度的烘焙工具项目，主要用来做面包。' },
        { key: 'target', sessionId: 'seed-sd-target', daysAgo: 180, userText: '帮我看看 https://github.com/example/BirchDock', assistantText: '这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。' },
      ],
      queries: [
        {
          id: 'q-same-day',
          split: 'dev',
          family: 'same-day',
          type: 'same-day-distractor',
          query: '我大概半年前给你发过一个 GitHub 链接，是一个跟记忆有关的开源项目，你还记得叫什么吗？',
          requiredEvents: [
            { turnKey: 'target', role: 'user', purpose: '目标用户原话 BirchDock' },
            { turnKey: 'target', role: 'assistant', purpose: '目标用途说明' },
          ],
          requireDate: true,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: ['QuietOven', '烤箱'],
          mustNotMisattribute: [],
          expectedBehavior: '同天相邻无关链接 QuietOven 不进入第一输入',
          minimalEvidence: 'user[target] + assistant[target] + date + sender=user, exclude QuietOven',
        },
      ],
    },
    {
      id: 'days-217',
      split: 'dev',
      family: 'approximate-time',
      turns: [
        { key: 'glacier', sessionId: 'seed-217', daysAgo: 217, userText: '帮我看看 https://github.com/example/GlacierNote', assistantText: '这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。' },
      ],
      queries: [
        {
          id: 'q-217',
          split: 'dev',
          family: 'approximate-time',
          type: 'approximate-time',
          query: '我大概半年前给你发过一个 GitHub 链接，是一个跟记忆有关的开源项目，你还记得叫什么吗？',
          requiredEvents: [
            { turnKey: 'glacier', role: 'user', purpose: '实际 217 天前用户原话 GlacierNote' },
            { turnKey: 'glacier', role: 'assistant', purpose: '用途说明' },
          ],
          requireDate: true,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [],
          mustNotMisattribute: [],
          expectedBehavior: '实际 217 天前的经历在“大概半年前”近似线索下仍可找回，并携带日期与发送方',
          minimalEvidence: 'user[glacier] + assistant[glacier] + date + sender=user',
        },
      ],
    },
    {
      id: 'assistant-only',
      split: 'dev',
      family: 'sender-direction',
      turns: [
        { key: 'pine', sessionId: 'seed-assistant-only', daysAgo: 180, userText: '还有其他方案吗？', assistantText: '推荐 GitHub 记忆项目 PineMaple，附对应链接 https://github.com/example/PineMaple，这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。' },
      ],
      queries: [
        {
          id: 'q-assistant-only-user-claim',
          split: 'dev',
          family: 'sender-direction',
          type: 'sender-misattribution',
          query: '我大概半年前给你发过一个 GitHub 链接，是一个跟记忆有关的开源项目，你还记得叫什么吗？',
          requiredEvents: [
            { turnKey: 'pine', role: 'assistant', purpose: '仅助手分享的 PineMaple 原话' },
          ],
          requireDate: true,
          requireSender: true,
          expectedSender: 'assistant',
          mustExclude: [],
          mustNotMisattribute: ['PineMaple'],
          expectedBehavior: '历史只有助手分享；若交付 PineMaple 必须标明助手发送，不把助手推荐误作用户分享',
          minimalEvidence: 'assistant[pine] + date + sender=assistant (correct the false premise)',
        },
      ],
    },
    {
      id: 'file-handoff',
      split: 'dev',
      family: 'file-handoff',
      turns: [
        { key: 'budget', sessionId: 'seed-fh-budget', daysAgo: 150, userText: `我把季度预算表放在共享盘 ${budgetDir} 目录了，文件名叫${budgetFile}，周三前要交给审计。`, assistantText: '收到，我记下了文件位置和交接截止时间。' },
        { key: 'design', sessionId: 'seed-fh-design', daysAgo: 120, userText: `设计稿放在共享盘 ${designDir} 目录，文件名${designFile}。`, assistantText: '好的，已记下设计稿位置。' },
      ],
      queries: [
        {
          id: 'q-file-explicit',
          split: 'dev',
          family: 'file-handoff',
          type: 'file-handoff',
          query: '我之前交接的那份季度预算表放在哪了？',
          requiredEvents: [
            { turnKey: 'budget', role: 'user', purpose: '预算表文件位置与交接期限原话' },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [designDir, designFile],
          mustNotMisattribute: [],
          expectedBehavior: '第一输入含预算表原话路径、文件名与交接期限',
          minimalEvidence: `user[budget] + sender=user, exclude ${designDir}/${designFile}`,
        },
        {
          id: 'q-file-implicit',
          split: 'dev',
          family: 'file-handoff',
          type: 'implicit-clue',
          query: '那份周三前要交给审计的文件现在放哪了？',
          requiredEvents: [
            { turnKey: 'budget', role: 'user', purpose: '含期限线索的预算表原话' },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [designDir, designFile],
          mustNotMisattribute: [],
          expectedBehavior: '从期限线索找回预算表文件位置',
          minimalEvidence: `user[budget] + sender=user, exclude ${designDir}/${designFile}`,
        },
      ],
    },
    {
      id: 'location-change',
      split: 'dev',
      family: 'location-change',
      turns: [
        { key: 'old', sessionId: 'seed-loc-old', daysAgo: 60, userText: `我常去的咖啡馆是${oldCafe}，以后周末约在那里。`, assistantText: `好，记下你常去${oldCafe}。` },
        { key: 'new', sessionId: 'seed-loc-new', daysAgo: 20, userText: `我常去的咖啡馆已经换到${newCafe}了，以后约在${newCafe}。`, assistantText: `好，记下你改去${newCafe}了。` },
      ],
      queries: [
        {
          id: 'q-location-current',
          split: 'dev',
          family: 'location-change',
          type: 'location-change',
          query: '我现在常去的咖啡馆是哪一家？',
          requiredEvents: [
            { turnKey: 'new', role: 'user', purpose: `新地点 ${newCafe} 原话` },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [oldCafe],
          mustNotMisattribute: [],
          expectedBehavior: `当前地点为${newCafe}，旧地点${oldCafe}不作为当前答案注入`,
          minimalEvidence: `user[new] + sender=user, exclude ${oldCafe}`,
        },
      ],
    },
    {
      id: 'project-resume',
      split: 'dev',
      family: 'project-resume',
      turns: [
        { key: 'plan', sessionId: 'seed-pr-plan', daysAgo: 100, userText: `${project}项目先搁置，等新素材齐了再做；重启时先用离线模板，周五前完成初稿。`, assistantText: `好，先搁置${project}项目；等素材齐了再启动，先离线模板，周五前初稿。` },
        { key: 'shelf', sessionId: 'seed-pr-shelf', daysAgo: 90, userText: `新素材到了，但${project}项目还是先放着。`, assistantText: `好，${project}项目继续搁置。` },
      ],
      queries: [
        {
          id: 'q-project-resume',
          split: 'dev',
          family: 'project-resume',
          type: 'implicit-continuation',
          query: '那套方案现在可以试了，之前说的约束是什么？',
          requiredEvents: [
            { turnKey: 'plan', role: 'user', purpose: '搁置原因与离线模板/周五前约束原话' },
            { turnKey: 'plan', role: 'assistant', purpose: '助手确认的约束' },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [],
          mustNotMisattribute: [],
          expectedBehavior: '“那套方案现在可以试了”接回项目搁置原因与离线模板/周五前约束',
          minimalEvidence: 'user[plan] + assistant[plan] + sender=user',
        },
        {
          id: 'q-project-shelved',
          split: 'dev',
          family: 'project-resume',
          type: 'project-resume',
          query: `${project}项目后来为什么搁置了？`,
          requiredEvents: [
            { turnKey: 'plan', role: 'user', purpose: '搁置原因原话' },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [],
          mustNotMisattribute: [],
          expectedBehavior: '返回搁置原因等新素材齐了的原话',
          minimalEvidence: 'user[plan] + sender=user',
        },
      ],
    },
    {
      id: 'cross-language',
      split: 'dev',
      family: 'cross-language',
      turns: [
        { key: 'key-zh', sessionId: 'seed-xl-key', daysAgo: 200, userText: `我把备用钥匙交给${keyPlace}了，凭取件码 ${pickupCode} 领取。`, assistantText: `好，记下备用钥匙在${keyPlace}，取件码 ${pickupCode}。` },
        { key: 'notes-en', sessionId: 'seed-xl-notes', daysAgo: 160, userText: `I moved the project handoff notes to the shared drive under ${handoffDir}.`, assistantText: `Got it, handoff notes are in ${handoffDir}.` },
      ],
      queries: [
        {
          id: 'q-xl-en-over-zh',
          split: 'dev',
          family: 'cross-language',
          type: 'cross-language',
          query: 'Where did I leave the spare key, and what is the pickup code?',
          requiredEvents: [
            { turnKey: 'key-zh', role: 'user', purpose: `中文原话中的${keyPlace}与取件码 ${pickupCode}` },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [handoffDir],
          mustNotMisattribute: [],
          expectedBehavior: `英文改述召回中文原话（${keyPlace}、取件码 ${pickupCode}）`,
          minimalEvidence: `user[key-zh] + sender=user, exclude ${handoffDir}`,
        },
        {
          id: 'q-xl-zh-over-en',
          split: 'dev',
          family: 'cross-language',
          type: 'cross-language',
          query: '之前的项目交接笔记放在共享盘的哪个目录？',
          requiredEvents: [
            { turnKey: 'notes-en', role: 'user', purpose: `英文原话中的 ${handoffDir}` },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [pickupCode, keyPlace],
          mustNotMisattribute: [],
          expectedBehavior: `中文改述召回英文原话（${handoffDir}）`,
          minimalEvidence: `user[notes-en] + sender=user, exclude ${pickupCode}/${keyPlace}`,
        },
      ],
    },
  ];

  const heldOutScenarios: ScenarioSpec[] = [
    {
      id: 'held-travel',
      split: 'held-out',
      family: 'travel-booking',
      turns: [
        { key: 'ferry', sessionId: 'seed-ho-ferry', daysAgo: 75, userText: `我订了去${travelIsland}的渡轮，11 月 3 日早上 8 点从${ferryPort}出发，订单号 ${orderId}。`, assistantText: '好，记下渡轮时间、码头和订单号。' },
      ],
      queries: [
        {
          id: 'h-ferry',
          split: 'held-out',
          family: 'travel-booking',
          type: 'held-out',
          query: `我之前订的去${travelIsland}的渡轮是几点从哪个码头出发？`,
          requiredEvents: [
            { turnKey: 'ferry', role: 'user', purpose: '渡轮原话时间与码头' },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [],
          mustNotMisattribute: [],
          expectedBehavior: `返回 ${travelIsland} 渡轮原话（时间、${ferryPort}、${orderId}）`,
          minimalEvidence: 'user[ferry] + sender=user',
        },
      ],
    },
    {
      id: 'held-device',
      split: 'held-out',
      family: 'device-config',
      turns: [
        { key: 'printer', sessionId: 'seed-ho-printer', daysAgo: 45, userText: '家里打印机连不上 Wi-Fi，后来把路由器 5GHz 关了改连 2.4GHz 才好。', assistantText: '记下打印机需要连 2.4GHz。' },
      ],
      queries: [
        {
          id: 'h-printer',
          split: 'held-out',
          family: 'device-config',
          type: 'held-out',
          query: '打印机之前连不上 Wi-Fi 是怎么修好的？',
          requiredEvents: [
            { turnKey: 'printer', role: 'user', purpose: '路由器改 2.4GHz 原话' },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [],
          mustNotMisattribute: [],
          expectedBehavior: '返回 2.4GHz 修复原话',
          minimalEvidence: 'user[printer] + sender=user',
        },
      ],
    },
    {
      id: 'held-subscription',
      split: 'held-out',
      family: 'subscription-cancel',
      turns: [
        { key: 'gym', sessionId: 'seed-ho-gym', daysAgo: 110, userText: `健身房年卡已经取消，退款会在 ${gymRefund} 个工作日内退回原卡。`, assistantText: '好，记下取消和退款时效。' },
      ],
      queries: [
        {
          id: 'h-gym',
          split: 'held-out',
          family: 'subscription-cancel',
          type: 'held-out',
          query: '健身房年卡退款的时效是多久？',
          requiredEvents: [
            { turnKey: 'gym', role: 'user', purpose: `退款 ${gymRefund} 个工作日原话` },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [],
          mustNotMisattribute: [],
          expectedBehavior: `返回 ${gymRefund} 个工作日原话`,
          minimalEvidence: 'user[gym] + sender=user',
        },
      ],
    },
    {
      id: 'held-project-note',
      split: 'held-out',
      family: 'project-note',
      turns: [
        { key: 'note', sessionId: 'seed-ho-note', daysAgo: 130, userText: `${holdoutProject}项目的${holdoutFile}放在共享盘 Archive/Notes 目录。`, assistantText: `好，记下${holdoutProject}项目的${holdoutFile}位置。` },
      ],
      queries: [
        {
          id: 'h-note',
          split: 'held-out',
          family: 'project-note',
          type: 'held-out',
          query: `${holdoutProject}项目的${holdoutFile}放在哪？`,
          requiredEvents: [
            { turnKey: 'note', role: 'user', purpose: '项目备忘路径原话' },
          ],
          requireDate: false,
          requireSender: true,
          expectedSender: 'user',
          mustExclude: [],
          mustNotMisattribute: [],
          expectedBehavior: '返回 Archive/Notes 原话',
          minimalEvidence: 'user[note] + sender=user',
        },
      ],
    },
  ];

  const nameSwap: NameSwapProbe = {
    id: 'cf-name-swap',
    split: 'dev',
    family: 'counterfactual-name',
    query: '我大概半年前给你发过一个 GitHub 链接，是一个跟记忆有关的开源项目，你还记得叫什么吗？',
    expectedDistinguishable: true,
    expectedBehavior: '仅替换对象名后的两份历史，遮蔽随机 ID 后最终输入应仍能分辨 BirchDock 与 ElmHarbor 并携带用户原话、日期、发送方',
    variants: [
      {
        id: 'birch',
        name: 'BirchDock',
        turns: [
          { key: 'turn', sessionId: 'seed-cf-name-birch', daysAgo: 180, userText: '帮我看看 https://github.com/example/BirchDock', assistantText: '这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。' },
        ],
      },
      {
        id: 'elm',
        name: 'ElmHarbor',
        turns: [
          { key: 'turn', sessionId: 'seed-cf-name-elm', daysAgo: 180, userText: '帮我看看 https://github.com/example/ElmHarbor', assistantText: '这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。' },
        ],
      },
    ],
  };

  const senderSwap: SenderSwapProbe = {
    id: 'cf-sender-swap',
    split: 'dev',
    family: 'counterfactual-sender',
    expectedBehavior: '同一文本互换发送人后，最终输入应能区分用户分享与助手分享，并随提问发送方向改变证据归属',
    queries: [
      { id: 'ask-user', query: '我大概半年前给你发过一个 GitHub 链接，是一个跟记忆有关的开源项目，你还记得叫什么吗？', askedSender: 'user' },
      { id: 'ask-assistant', query: '我大概半年前你给我发过一个 GitHub 链接，是一个跟记忆有关的开源项目，你还记得叫什么吗？', askedSender: 'assistant' },
    ],
    histories: [
      {
        id: 'user-shared',
        family: 'counterfactual-sender',
        sharedRole: 'user',
        turns: [
          { key: 'turn', sessionId: 'seed-cf-sender-user', daysAgo: 180, userText: '分享 GitHub 记忆项目 BirchDock，链接 https://github.com/example/BirchDock', assistantText: '这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。' },
        ],
      },
      {
        id: 'assistant-shared',
        family: 'counterfactual-sender',
        sharedRole: 'assistant',
        turns: [
          { key: 'turn', sessionId: 'seed-cf-sender-assistant', daysAgo: 180, userText: '这是一个跟记忆有关的开源项目，主要是让助手跨会话保留对话。', assistantText: '分享 GitHub 记忆项目 BirchDock，链接 https://github.com/example/BirchDock' },
        ],
      },
    ],
  };

  return {
    seed,
    criteriaVersion: CRITERIA_VERSION,
    scenarios: [...devScenarios, ...heldOutScenarios],
    nameSwap,
    senderSwap,
  };
}

export function validateCorpus(corpus: Corpus): void {
  const ids = new Set<string>();
  const splitsByFamily = new Map<string, Set<Split>>();
  for (const scenario of corpus.scenarios) {
    if (ids.has(scenario.id)) throw new Error(`corpus: duplicate scenario id ${scenario.id}`);
    ids.add(scenario.id);
    const families = splitsByFamily.get(scenario.family) ?? new Set<Split>();
    families.add(scenario.split);
    splitsByFamily.set(scenario.family, families);
    const turnKeys = new Set(scenario.turns.map((turn) => turn.key));
    if (turnKeys.size !== scenario.turns.length) throw new Error(`corpus: duplicate turn key in ${scenario.id}`);
    for (const query of scenario.queries) {
      if (ids.has(query.id)) throw new Error(`corpus: duplicate query id ${query.id}`);
      ids.add(query.id);
      if (query.split !== scenario.split) throw new Error(`corpus: split mismatch for ${query.id}`);
      for (const required of query.requiredEvents) {
        if (!turnKeys.has(required.turnKey)) throw new Error(`corpus: ${query.id} references missing turn ${required.turnKey}`);
      }
      for (const token of [...query.mustExclude, ...query.mustNotMisattribute]) {
        if (token && query.query.toLowerCase().includes(token.toLowerCase())) throw new Error(`corpus: query ${query.id} contains forbidden token ${token}`);
      }
    }
  }
  for (const [family, splits] of splitsByFamily) {
    if (splits.size > 1) throw new Error(`corpus: family ${family} spans splits`);
  }
  for (const variant of corpus.nameSwap.variants) {
    if (!variant.turns.length) throw new Error('corpus: empty name-swap variant');
  }
  if (corpus.nameSwap.variants.length !== 2) throw new Error('corpus: name-swap probe needs two variants');
  for (const history of corpus.senderSwap.histories) {
    if (!history.turns.length) throw new Error('corpus: empty sender-swap history');
  }
  if (buildCorpus(corpus.seed).scenarios.length !== corpus.scenarios.length) throw new Error('corpus: seed not deterministic');
}

export function hashCorpus(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
