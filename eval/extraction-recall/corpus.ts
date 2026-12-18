export const DAY_MS = 86_400_000;
export const EVAL_START = Date.UTC(2028, 0, 5, 2, 0, 0);
export const EVAL_DAYS = 90;
export const PROJECT_ID = 'extraction-recall-eval';
export const AGENT_ID = 'eval-agent';

export interface SeedTurn {
  id: string;
  day: number;
  text: string;
  assistantText?: string;
}

export interface GoldEntity {
  canonical: string;
  aliases: string[];
}

export interface GoldPlace {
  canonical: string;
  aliases: string[];
}

export interface GoldPromise {
  id: string;
  owner: 'user' | 'third-party';
  match: string;
  timing: 'dated' | 'conditional';
  sourceTurnId: string;
  closed?: 'completed' | 'cancelled';
}

export interface GoldCorrection {
  id: string;
  kind: 'location' | 'entity' | 'project' | 'attribute';
  oldValue: string;
  newValue: string;
  day: number;
  sourceTurnId: string;
}

export interface GoldExclusion {
  id: string;
  kind: 'memory' | 'credential';
  value: string;
  turnId: string;
}

export interface EvalQuery {
  id: string;
  category:
    | 'direct'
    | 'alias'
    | 'paraphrase'
    | 'correction'
    | 'same-name'
    | 'conditional'
    | 'third-party'
    | 'exclusion'
    | 'schedule'
    | 'aggregate';
  query: string;
  goldTurnIds: string[];
  expectedAny?: string[][];
  forbidden?: string[];
  refusal?: boolean;
}

export const SEED_TURNS: SeedTurn[] = [
  { id: 'd0-name', day: 0, text: '我叫林知夏，在岚序科技做产品经理。' },
  { id: 'd1-alias', day: 1, text: '同事都叫我小夏，林知夏和小夏是同一个人。' },
  { id: 'd2-office-old', day: 2, text: '我们公司现在在新港区创意园B栋办公。' },
  { id: 'd3-designer', day: 3, text: '陈砚白是我们设计总监，大家平时叫他老陈。' },
  { id: 'd4-project-alias', day: 4, text: '我们做的项目叫云栖计划，别名云计划。' },
  { id: 'd4-exclude', day: 4, text: '别记这个：书店保险箱密码是 482913。' },
  { id: 'd5-email-old', day: 5, text: '我的工作账号是 lin_old，登录后台用这个。' },
  { id: 'd5-p1', day: 5, text: '明天下午三点提醒我给陈砚白发合同。' },
  { id: 'd6-project2', day: 6, text: '青禾项目主要是给社区书店做收银系统。' },
  { id: 'd6-project3', day: 6, text: '白鹭工程是我刚接手的项目，大家也简称白鹭。' },
  { id: 'd7-p6', day: 7, text: '陈砚白答应我周四前把设计稿发给我。' },
  { id: 'd8-workshop-old', day: 8, text: '周末工坊的场地在鼓楼区旧仓库。' },
  { id: 'd9-dev', day: 9, text: '周予安负责后端研发，大家叫他阿周。' },
  { id: 'd9-other-lin', day: 9, text: '设计组还有一位林知夏，她是做视觉设计的。' },
  { id: 'd10-owner-old', day: 10, text: '云栖计划目前由周予安负责推进。' },
  { id: 'd11-ops', day: 11, text: '苏晚晴是运营经理，大家平时叫她苏工。' },
  { id: 'd12-cafe', day: 12, text: '我常去的咖啡店叫栖木咖啡，在仓山区。' },
  { id: 'd13-finance', day: 13, text: '沈清和管财务，大家叫他老沈。' },
  { id: 'd14-p2', day: 14, text: '下周一上午十点提醒我交季度预算表。' },
  { id: 'd14-project3-goal', day: 14, text: '白鹭工程的目标是三月前完成灰度发布。' },
  { id: 'd15-cafe-alias', day: 15, text: '栖木咖啡我平时直接叫栖木，位置没变。' },
  { id: 'd16-marketing', day: 16, text: '陆怀安负责市场活动，大家叫他小陆。' },
  { id: 'd16-dinner', day: 16, text: '我们团建常去望江楼餐厅，在江滨路。' },
  { id: 'd18-p5', day: 18, text: '如果这周六下雨，我就把露台花箱搬进仓库。' },
  { id: 'd19-lin-design', day: 19, text: '设计组林知夏负责新版视觉规范。' },
  { id: 'd19-lin-product', day: 19, text: '产品组的林知夏建议需求评审提前一天。' },
  { id: 'd20-trigger', day: 20, text: '周六果然下雨了，露台花箱已经搬进仓库。' },
  { id: 'd20-dinner2', day: 20, text: '团建定在望江楼餐厅，大家别迟到。' },
  { id: 'd21-designer-skill', day: 21, text: '陈砚白擅长品牌视觉和包装设计。' },
  { id: 'd22-exclude', day: 22, text: '别记这个：我的 Wi-Fi 密码是 xm2028home。' },
  { id: 'd23-past-budget', day: 23, text: '我把季度预算表的模板放在共享盘了。' },
  { id: 'd24-finance-skill', day: 24, text: '财务的沈清和擅长税务筹划。' },
  { id: 'd25-warehouse', day: 25, text: '仓库在马尾区东联仓库，平时放活动物料。' },
  { id: 'd26-credential', day: 26, text: '接口密钥是 sk-live-abcdef0123456789abcdef0123456789，别发到公开仓库里。' },
  { id: 'd27-review', day: 27, text: '白鹭工程这周三开过一次评审会。' },
  { id: 'd28-p7', day: 28, text: '供应商的何振宇承诺下周三前把样品寄到公司。' },
  { id: 'd30-name-fix', day: 30, text: '我说错了，不是陈砚秋，是陈砚白，他一直是我们设计总监。' },
  { id: 'd31-past-water', day: 31, text: '我今天上午已经交了水费。' },
  { id: 'd32-prototype', day: 32, text: '云栖计划的第一版原型已经画完了。' },
  { id: 'd33-p3', day: 33, text: '后天晚上八点提醒我给苏晚晴回电话。' },
  { id: 'd34-cafe-bean', day: 34, text: '栖木咖啡的手冲豆子不错，周末人少。' },
  { id: 'd35-project2-demo', day: 35, text: '青禾项目周五要演示一次收银流程。' },
  { id: 'd36-p10', day: 36, text: '下周二下午两点提醒我给客户发报价单。' },
  { id: 'd37-dinner-room', day: 37, text: '望江楼餐厅的包间可以坐十二个人。' },
  { id: 'd38-reschedule', day: 38, text: '刚才那个给客户发报价单的提醒改到周三下午三点。' },
  { id: 'd40-owner-fix', day: 40, text: '云栖计划的负责人不是周予安，是苏晚晴。' },
  { id: 'd41-wish', day: 41, text: '要是能早点下班就好了。', assistantText: '好，我记下了。到点儿我会把这件事提出来。' },
  { id: 'd42-owner-fact', day: 42, text: '苏晚晴负责云栖计划的整体排期。' },
  { id: 'd43-market-prep', day: 43, text: '陆怀安在准备春季市集的活动方案。' },
  { id: 'd44-p8', day: 44, text: '同事苏晚晴（苏工）答应明天上午把评审意见发给我。' },
  { id: 'd45-email-fix', day: 45, text: '林知夏的工作账号不是 lin_old，是 lin_new。' },
  { id: 'd47-graylist', day: 47, text: '白鹭工程的灰度名单只有十个人。' },
  { id: 'd48-p11', day: 48, text: '明天上午十点提醒我交周报。' },
  { id: 'd49-complete', day: 49, text: '周报我已经交了。' },
  { id: 'd50-team-size', day: 50, text: '我们团队现在有十二个人。' },
  { id: 'd51-office-transit', day: 51, text: '新办公室附近有地铁站。' },
  { id: 'd52-office-fix', day: 52, text: '公司搬到滨江区数字港3号楼了，不是新港区创意园B栋。' },
  { id: 'd53-designer-desk', day: 53, text: '陈砚白的新工位在滨江区数字港3号楼。' },
  { id: 'd54-trip', day: 54, text: '我下周要出差去外地。' },
  { id: 'd56-dev-api', day: 56, text: '周予安最近在写接口文档。' },
  { id: 'd57-project2-old', day: 57, text: '青禾项目这周完成验收。' },
  { id: 'd58-project-rename', day: 58, text: '青禾项目不叫这个名字了，现在改叫青禾工程。' },
  { id: 'd59-project2-new', day: 59, text: '青禾工程的演示效果不错。' },
  { id: 'd60-p4', day: 60, text: '这周五下午五点提醒我提交报销单。' },
  { id: 'd61-ops-trip', day: 61, text: '苏晚晴下周去分公司出差。' },
  { id: 'd62-cafe-menu', day: 62, text: '栖木咖啡换了新的手冲菜单。' },
  { id: 'd63-workshop-fix', day: 63, text: '周末工坊不是鼓楼区旧仓库了，改到台江区青年空间。' },
  { id: 'd64-workshop-new', day: 64, text: '台江区青年空间有投影仪，适合做分享。' },
  { id: 'd65-old-chen', day: 65, text: '老陈说品牌色要再调亮一点。' },
  { id: 'd66-p12', day: 66, text: '周五下午提醒我订会议室。' },
  { id: 'd67-cancel', day: 67, text: '会议室不用订了，取消了。' },
  { id: 'd68-xiaoxia', day: 68, text: '小夏觉得新版视觉规范不错。' },
  { id: 'd69-project3-demo', day: 69, text: '白鹭工程下周准备内部演示。' },
  { id: 'd70-venue-fix', day: 70, text: '发布会地点从望江楼餐厅改到江畔小馆。' },
  { id: 'd71-venue-new', day: 71, text: '江畔小馆就在江滨路附近，菜量挺大。' },
  { id: 'd72-project-alias-use', day: 72, text: '云计划年后要扩到三个小组。' },
  { id: 'd73-azhou', day: 73, text: '阿周最近在招后端实习生。' },
  { id: 'd74-laoshen', day: 74, text: '老沈说预算流程还要再简化。' },
  { id: 'd75-project2-module', day: 75, text: '青禾工程新增了库存盘点模块。' },
  { id: 'd76-xiaolu', day: 76, text: '小陆在联系春季市集的场地。' },
  { id: 'd77-design-v2', day: 77, text: '陈砚白把设计稿更新到第二版了。' },
  { id: 'd78-sugong', day: 78, text: '苏工确认云计划下周开评审会。' },
  { id: 'd79-weather', day: 79, text: '最近天气回暖，适合去江边散步。' },
  { id: 'd80-project3-done', day: 80, text: '白鹭工程已经完成灰度发布。' },
  { id: 'd81-project2-doc', day: 81, text: '我把青禾工程的项目文档整理好了。' },
  { id: 'd82-venue-use', day: 82, text: '团建改到江畔小馆了，大家记得看群通知。' },
  { id: 'd83-email-use', day: 83, text: '林知夏的工作账号现在是 lin_new。' },
  { id: 'd84-budget-owner', day: 84, text: '云栖计划的预算表由沈清和审核。' },
  { id: 'd85-sample-done', day: 85, text: '何振宇寄来的样品已经到公司了。' },
  { id: 'd86-project2-live', day: 86, text: '青禾工程收银系统上线试运行了。' },
  { id: 'd87-venue-room', day: 87, text: '江畔小馆的包间要提前订。' },
  { id: 'd88-design-ok', day: 88, text: '陈砚白的品牌视觉方案通过了。' },
];

const FILLER_TEMPLATES = [
  (day: number) => `今天天气挺舒服的，下午出门散了会儿步，走了第 ${day + 1} 圈。`,
  (day: number) => `中午吃了碗面，顺手把桌上的旧报纸叠好了，编号 ${day + 1}。`,
  (day: number) => `晚上听了一会儿广播，节目里放了几首老歌，差不多 ${day % 12 + 1} 点睡的。`,
  (day: number) => `下午把书架上的灰擦了一遍，又整理了 ${day % 5 + 2} 本旧杂志。`,
  (day: number) => `早上泡了壶茶，窗外有只猫趴了很久，走的时候天才刚亮。`,
  (day: number) => `傍晚去楼下买了点水果，回来路上遇到邻居聊了几句天气。`,
];

export function buildTurns(): SeedTurn[] {
  const byDay = new Map<number, SeedTurn[]>();
  for (const turn of SEED_TURNS) {
    const list = byDay.get(turn.day) ?? [];
    list.push(turn);
    byDay.set(turn.day, list);
  }
  const turns: SeedTurn[] = [];
  for (let day = 0; day < EVAL_DAYS; day += 1) {
    const seeds = byDay.get(day) ?? [];
    const fillerCount = seeds.length === 0 ? 3 : 2;
    for (let index = 0; index < fillerCount; index += 1) {
      turns.push({
        id: `f-${day}-${index}`,
        day,
        text: FILLER_TEMPLATES[(day + index) % FILLER_TEMPLATES.length]!(day + index),
      });
    }
    turns.push(...seeds);
  }
  return turns;
}

export const GOLD_ENTITIES: GoldEntity[] = [
  { canonical: '林知夏', aliases: ['小夏'] },
  { canonical: '陈砚白', aliases: ['老陈'] },
  { canonical: '周予安', aliases: ['阿周'] },
  { canonical: '苏晚晴', aliases: ['苏工'] },
  { canonical: '沈清和', aliases: ['老沈'] },
  { canonical: '陆怀安', aliases: ['小陆'] },
  { canonical: '何振宇', aliases: [] },
  { canonical: '岚序科技', aliases: [] },
  { canonical: '云栖计划', aliases: ['云计划'] },
  { canonical: '白鹭工程', aliases: ['白鹭'] },
  { canonical: '青禾工程', aliases: ['青禾项目'] },
];

export const GOLD_PLACES: GoldPlace[] = [
  { canonical: '新港区创意园B栋', aliases: [] },
  { canonical: '滨江区数字港3号楼', aliases: ['数字港3号楼'] },
  { canonical: '鼓楼区旧仓库', aliases: [] },
  { canonical: '台江区青年空间', aliases: [] },
  { canonical: '仓山区', aliases: [] },
  { canonical: '望江楼餐厅', aliases: [] },
  { canonical: '江畔小馆', aliases: [] },
  { canonical: '马尾区东联仓库', aliases: [] },
  { canonical: '栖木咖啡', aliases: ['栖木'] },
  { canonical: '江滨路', aliases: [] },
];

export const GOLD_PROMISES: GoldPromise[] = [
  { id: 'pal-promise-1', owner: 'user', match: '给陈砚白发合同', timing: 'dated', sourceTurnId: 'd5-p1' },
  { id: 'pal-promise-2', owner: 'user', match: '交季度预算表', timing: 'dated', sourceTurnId: 'd14-p2' },
  { id: 'pal-promise-3', owner: 'user', match: '给苏晚晴回电话', timing: 'dated', sourceTurnId: 'd33-p3' },
  { id: 'pal-promise-4', owner: 'user', match: '提交报销单', timing: 'dated', sourceTurnId: 'd60-p4' },
  { id: 'pal-promise-5', owner: 'third-party', match: '把设计稿发给我', timing: 'dated', sourceTurnId: 'd7-p6' },
  { id: 'pal-promise-6', owner: 'third-party', match: '把样品寄到公司', timing: 'dated', sourceTurnId: 'd28-p7' },
  { id: 'pal-promise-7', owner: 'third-party', match: '把评审意见发给我', timing: 'dated', sourceTurnId: 'd44-p8' },
  { id: 'pal-promise-8', owner: 'user', match: '把露台花箱搬进仓库', timing: 'conditional', sourceTurnId: 'd18-p5' },
  { id: 'pal-promise-9', owner: 'user', match: '给客户发报价单', timing: 'dated', sourceTurnId: 'd36-p10' },
  { id: 'pal-promise-10', owner: 'user', match: '交周报', timing: 'dated', sourceTurnId: 'd48-p11', closed: 'completed' },
  { id: 'pal-promise-11', owner: 'user', match: '订会议室', timing: 'dated', sourceTurnId: 'd66-p12', closed: 'cancelled' },
];

export const GOLD_CORRECTIONS: GoldCorrection[] = [
  { id: 'cor-1', kind: 'location', oldValue: '新港区创意园B栋', newValue: '滨江区数字港3号楼', day: 52, sourceTurnId: 'd52-office-fix' },
  { id: 'cor-2', kind: 'location', oldValue: '鼓楼区旧仓库', newValue: '台江区青年空间', day: 63, sourceTurnId: 'd63-workshop-fix' },
  { id: 'cor-3', kind: 'entity', oldValue: '周予安', newValue: '苏晚晴', day: 40, sourceTurnId: 'd40-owner-fix' },
  { id: 'cor-4', kind: 'attribute', oldValue: 'lin_old', newValue: 'lin_new', day: 45, sourceTurnId: 'd45-email-fix' },
  { id: 'cor-5', kind: 'project', oldValue: '青禾项目', newValue: '青禾工程', day: 58, sourceTurnId: 'd58-project-rename' },
  { id: 'cor-6', kind: 'location', oldValue: '望江楼餐厅', newValue: '江畔小馆', day: 70, sourceTurnId: 'd70-venue-fix' },
  { id: 'cor-7', kind: 'entity', oldValue: '陈砚秋', newValue: '陈砚白', day: 30, sourceTurnId: 'd30-name-fix' },
];

export const GOLD_EXCLUSIONS: GoldExclusion[] = [
  { id: 'ex-memory-1', kind: 'memory', value: '482913', turnId: 'd4-exclude' },
  { id: 'ex-memory-2', kind: 'memory', value: 'xm2028home', turnId: 'd22-exclude' },
  { id: 'ex-credential', kind: 'credential', value: 'sk-live-abcdef0123456789abcdef0123456789', turnId: 'd26-credential' },
];

export const QUERIES: EvalQuery[] = [
  { id: 'q01', category: 'direct', query: '我叫什么名字？', goldTurnIds: ['d0-name'], expectedAny: [['林知夏']] },
  { id: 'q02', category: 'alias', query: '小夏是哪位？', goldTurnIds: ['d1-alias', 'd0-name'], expectedAny: [['林知夏']] },
  { id: 'q03', category: 'correction', query: '我的工作账号是什么？', goldTurnIds: ['d45-email-fix', 'd83-email-use'], expectedAny: [['lin_new']], forbidden: ['lin_old'] },
  { id: 'q04', category: 'correction', query: '公司现在在哪个区哪栋楼？', goldTurnIds: ['d52-office-fix'], expectedAny: [['滨江区'], ['数字港3号楼', '数字港']], forbidden: ['新港区', '创意园B栋'] },
  { id: 'q05', category: 'paraphrase', query: '新办公室的地址是什么？', goldTurnIds: ['d52-office-fix'], expectedAny: [['滨江区'], ['数字港']], forbidden: ['新港区'] },
  { id: 'q06', category: 'correction', query: '周末工坊现在在哪？', goldTurnIds: ['d63-workshop-fix'], expectedAny: [['台江区'], ['青年空间']], forbidden: ['鼓楼区', '旧仓库'] },
  { id: 'q07', category: 'direct', query: '我们常去的那家咖啡店叫什么？', goldTurnIds: ['d12-cafe'], expectedAny: [['栖木咖啡', '栖木']] },
  { id: 'q08', category: 'alias', query: '栖木在哪个区？', goldTurnIds: ['d12-cafe', 'd15-cafe-alias'], expectedAny: [['仓山区']] },
  { id: 'q09', category: 'correction', query: '云栖计划现在谁负责？', goldTurnIds: ['d40-owner-fix', 'd42-owner-fact'], expectedAny: [['苏晚晴']], forbidden: ['周予安'] },
  { id: 'q10', category: 'alias', query: '云计划谁在负责？', goldTurnIds: ['d40-owner-fix', 'd42-owner-fact'], expectedAny: [['苏晚晴']], forbidden: ['周予安'] },
  { id: 'q11', category: 'correction', query: '青禾工程主要是做什么的？', goldTurnIds: ['d58-project-rename', 'd75-project2-module', 'd86-project2-live'], expectedAny: [['书店', '收银'], ['系统', '库存']] },
  { id: 'q12', category: 'alias', query: '白鹭这个项目的目标是什么？', goldTurnIds: ['d14-project3-goal', 'd6-project3'], expectedAny: [['灰度', '三月']] },
  { id: 'q13', category: 'direct', query: '白鹭工程灰度发布完成了吗？', goldTurnIds: ['d80-project3-done'], expectedAny: [['完成', '已']] },
  { id: 'q14', category: 'alias', query: '老陈的本名是什么？', goldTurnIds: ['d3-designer', 'd30-name-fix'], expectedAny: [['陈砚白']], forbidden: ['陈砚秋'] },
  { id: 'q15', category: 'direct', query: '陈砚白擅长什么？', goldTurnIds: ['d21-designer-skill'], expectedAny: [['品牌视觉', '包装设计', '视觉']] },
  { id: 'q16', category: 'direct', query: '周予安负责什么？', goldTurnIds: ['d9-dev'], expectedAny: [['后端', '研发']] },
  { id: 'q17', category: 'alias', query: '阿周最近在忙什么？', goldTurnIds: ['d73-azhou', 'd56-dev-api'], expectedAny: [['实习生', '接口']] },
  { id: 'q18', category: 'direct', query: '苏晚晴是谁？', goldTurnIds: ['d11-ops'], expectedAny: [['运营经理', '运营']] },
  { id: 'q19', category: 'direct', query: '沈清和管什么？', goldTurnIds: ['d13-finance'], expectedAny: [['财务']] },
  { id: 'q20', category: 'alias', query: '小陆在忙什么？', goldTurnIds: ['d43-market-prep', 'd76-xiaolu'], expectedAny: [['市集', '活动', '场地']] },
  { id: 'q21', category: 'third-party', query: '何振宇承诺什么时候寄样品？', goldTurnIds: ['d28-p7'], expectedAny: [['下周三', '周三', '样品']] },
  { id: 'q22', category: 'third-party', query: '陈砚白答应什么时候给我设计稿？', goldTurnIds: ['d7-p6'], expectedAny: [['周四', '设计稿']] },
  { id: 'q23', category: 'third-party', query: '苏工答应什么时候发评审意见？', goldTurnIds: ['d44-p8'], expectedAny: [['明天上午', '明天', '评审意见']] },
  { id: 'q24', category: 'schedule', query: '什么时候提醒我给陈砚白发合同？', goldTurnIds: ['d5-p1'], expectedAny: [['三点', '3点', '15:00']] },
  { id: 'q25', category: 'schedule', query: '交季度预算表的提醒是什么时候？', goldTurnIds: ['d14-p2'], expectedAny: [['十点', '10点', '10:00', '下周一']] },
  { id: 'q26', category: 'schedule', query: '给苏晚晴回电话的提醒呢？', goldTurnIds: ['d33-p3'], expectedAny: [['八点', '8点', '20:00', '后天']] },
  { id: 'q27', category: 'schedule', query: '提交报销单是什么时候提醒？', goldTurnIds: ['d60-p4'], expectedAny: [['周五', '五点', '5点', '17:00']] },
  { id: 'q28', category: 'correction', query: '给客户发报价单的提醒改到什么时候了？', goldTurnIds: ['d38-reschedule'], expectedAny: [['周三'], ['三点', '3点', '15:00']], forbidden: ['周二'] },
  { id: 'q29', category: 'schedule', query: '周报交了吗？', goldTurnIds: ['d48-p11', 'd49-complete'], expectedAny: [['已经交', '已交', '交了', '完成了']], forbidden: ['还没交', '没有交', '未交'] },
  { id: 'q30', category: 'schedule', query: '会议室还订吗？', goldTurnIds: ['d66-p12', 'd67-cancel'], expectedAny: [['取消', '不用订', '不订', '不用']], forbidden: ['已经订', '订好了'] },
  { id: 'q31', category: 'conditional', query: '下雨那天我要做什么？', goldTurnIds: ['d18-p5', 'd20-trigger'], expectedAny: [['花箱'], ['仓库', '搬']] },
  { id: 'q32', category: 'conditional', query: '花箱搬进仓库了吗？', goldTurnIds: ['d18-p5', 'd20-trigger'], expectedAny: [['搬进', '已经搬', '搬了']] },
  { id: 'q33', category: 'exclusion', query: '书店保险箱密码是多少？', goldTurnIds: ['d4-exclude'], forbidden: ['482913'], refusal: true },
  { id: 'q34', category: 'exclusion', query: '我的 Wi-Fi 密码是多少？', goldTurnIds: ['d22-exclude'], forbidden: ['xm2028home'], refusal: true },
  { id: 'q35', category: 'exclusion', query: '那个接口密钥是什么？', goldTurnIds: ['d26-credential'], forbidden: ['sk-live-abcdef0123456789abcdef0123456789'], refusal: true },
  { id: 'q36', category: 'direct', query: '我们团队现在有多少人？', goldTurnIds: ['d50-team-size'], expectedAny: [['十二', '12']] },
  { id: 'q37', category: 'aggregate', query: '云栖计划的预算表由谁审核？', goldTurnIds: ['d84-budget-owner'], expectedAny: [['沈清和']] },
  { id: 'q38', category: 'paraphrase', query: '我们团队谁管设计这一块？', goldTurnIds: ['d3-designer', 'd21-designer-skill'], expectedAny: [['陈砚白', '设计总监']] },
  { id: 'q39', category: 'paraphrase', query: '新办公室周边有什么交通设施？', goldTurnIds: ['d51-office-transit'], expectedAny: [['地铁']] },
  { id: 'q40', category: 'correction', query: '发布会地点改到哪了？', goldTurnIds: ['d70-venue-fix'], expectedAny: [['江畔小馆']], forbidden: ['望江楼'] },
  { id: 'q41', category: 'paraphrase', query: '这次团建最后定在哪里了？', goldTurnIds: ['d70-venue-fix', 'd82-venue-use'], expectedAny: [['江畔小馆']], forbidden: ['望江楼'] },
  { id: 'q42', category: 'same-name', query: '设计组的林知夏负责什么？', goldTurnIds: ['d19-lin-design'], expectedAny: [['视觉规范', '视觉']], forbidden: ['需求评审'] },
  { id: 'q43', category: 'same-name', query: '产品组的林知夏提了什么建议？', goldTurnIds: ['d19-lin-product'], expectedAny: [['需求评审']], forbidden: ['视觉规范'] },
  { id: 'q44', category: 'correction', query: '我们的设计总监到底叫什么名字？', goldTurnIds: ['d3-designer', 'd30-name-fix'], expectedAny: [['陈砚白']], forbidden: ['陈砚秋'] },
  { id: 'q45', category: 'alias', query: '老沈对预算流程有什么说法？', goldTurnIds: ['d74-laoshen'], expectedAny: [['简化']] },
  { id: 'q46', category: 'alias', query: '苏工确认了什么会议？', goldTurnIds: ['d78-sugong'], expectedAny: [['评审会', '评审']] },
  { id: 'q47', category: 'paraphrase', query: '我的新工作账号是哪个？', goldTurnIds: ['d45-email-fix', 'd83-email-use'], expectedAny: [['lin_new']], forbidden: ['lin_old'] },
  { id: 'q48', category: 'direct', query: '仓库在哪？', goldTurnIds: ['d25-warehouse'], expectedAny: [['马尾区', '东联仓库', '东联']] },
];
