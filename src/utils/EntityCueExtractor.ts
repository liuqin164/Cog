import { DEFAULT_TAXONOMY, type MemoryTaxonomy } from '../config/MemoryTaxonomy.js';
const FREE_CUE_STOP_WORDS: Record<string, true> = Object.fromEntries('我们 你们 他们 她们 咱们 大家 自己 什么 怎么 哪里 这里 那里 这个 那个 这些 那些 这样 那样 这次 那次 哪次 时候 时间 事情 问题 方案 计划 项目 预算 报告 采购 设计 测试 发布 验收 确认 核对 负责 需要 应该 可以 可能 已经 正在 准备 开始 结束 完成 修改 更新 处理 整理 安排 联系 告诉 提醒 记得 知道 觉得 希望 打算 决定 如果 因为 所以 但是 而且 然后 还是 或者 以及 关于 对于 通过 根据 按照 一个 一些 一下 一直 一起 一般 有效 高效 重要 主要 只要 必要 明天 今天 昨天 后天 上周 下周 本周 目前 现在 刚才 马上 随后 之后 之前 以前 以后 年度 季度 月度 公司 团队 部门 所有 整个 全部 部分 工作 任务 订单 客户 同事 朋友 家里 活动 会议 现场 高级 高兴 管理 安全 安排 安装 例外 例如 历史 费用 健康 记录 经济 经常 解决 解释 应用 程序 过程 空间 能力 申请 连接 容易 方向 国家 文件 利用 老师 简单 曾经 必须 丰富 相关 查询 后来 权限 覆盖 正常 严格 严重 谢谢 施工 花费 任何 责任 方式 水平 水果 花园 颜色 江南 森林 房间 单独 包括 左右 陆续 优惠 阶段 富裕 山谷 车站 班级 风景 幸福 白色 索引 依赖 劳动 边界 温度 关注 关系 关键 有限'.split(' ').map((word) => [word, true]));
const FREE_BRAND_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['星巴克', /星巴克/u],
  ['蔚来', /蔚来/u],
  ['华为', /(?<![才精中])华为/u],
  ['特斯拉', /特斯拉/u],
  ['瑞幸', /(?<!祥)瑞幸/u],
  ['盒马', /(?<![饭礼])盒马/u],
  ['无印良品', /无印良品/u],
];
const FREE_CONTEXT_BRAND_PATTERNS: readonly RegExp[] = [
  /(?:在|去|逛|从)\s*([\p{Script=Han}A-Za-z0-9]{2,8}?)(?:买的|买了个|买了|入手|下单|旗舰店)/gu, /(?:^|[，,。；;！？!?\s])([\p{Script=Han}A-Za-z0-9]{2,8}?)买的/gu,
  /([\p{Script=Han}A-Za-z0-9]{2,8}?)的?(?:新款|新品|新系列|新上市)/gu,
  /([\p{Script=Han}A-Za-z0-9]{2,8}?)(?:出了?|发布了?|上新了?|推出了?)(?:的)?(?:新款|新品|新系列|新上市)/gu,
];
const FREE_CONTEXT_BRAND_STOP = /^(?:平时|平常|一样|高速|高度|管道|和气|和好|和平|和面|安静|陈述|高大|现代|常常|于是|田里|牛奶|白菜|白色|公寓|公交|公告|办公|公民|公社|公里|公斤|平素|平安|平衡|平均|公司|公开|公平|公共|公园|公寓|公交|公告|办公|公民|公社|公里|公斤|平台|食堂|办公室|经理|老板|学生|老师|领导|邻居|客户|专家|主播|店员|医生|护士|孩子|小孩|男生|女生|星期[一二三四五六日天]|周[一二三四五六日天]|月底|月初|年底|春天|夏天|秋天|冬天|春季|夏季|秋季|冬季|白天|时间|时候|时代|时髦|方向|方法|方面|方式|季节|马路|玩具|花园|风景|金属|钟表|梅花|柳树|洪水|雷雨|江边|金牌|安静|舒服|祝贺|高大|方案|计划|项目|报告|这个|那个|这些|那些|哪个|我们|你们|他们|朋友|家人|家里|便利店|店里|店内|门店|医院|诊所|药店|学校|学院|门口|小区|老家|车站|机场|酒店|宾馆|饭店|餐厅|理发店|菜市场|银行|邮局|单位|工厂|仓库|同事|推荐|介绍|别人|大家|自己|公司|网上|楼下|附近|路边|超市|商场|商店|小店|市场|东西|产品|品牌|手机|电脑|相机|耳机|衣服|咖啡|牛奶|水果|普通|一般|本地|国产|进口|新|某|这|那|今年|去年|明年|前年|今天|明天|昨天|前天|现在|刚才|刚刚|最近|周末|这周|下周|上周|本月|这个月|下个月|看看|看了|想买|买了|去到|试试|听说|发现|北京|上海|天津|重庆|广州|深圳|杭州|南京|成都|武汉|西安|苏州|青岛|郑州|长沙|沈阳|大连|厦门|福州|济南|合肥|昆明|哈尔滨|长春|石家庄|太原|贵阳|南宁|海口|兰州|西宁|银川|乌鲁木齐|拉萨|香港|澳门|台北|中国|日本|美国|英国|法国|德国|韩国|泰国)/u;
const FREE_CONTEXT_BRAND_GENERIC = /(?:超市|商场|商店|小店|网店|市场|便利店|店里|店内|门店|医院|学校|诊所|药店|车站|机场|酒店|餐厅|饭店|菜市场|门口|小区|老家|东西|产品|品牌|手机|电脑|相机|耳机|衣服|咖啡|牛奶|水果|平台|公园|食堂|办公室|书店)$/u;
const FREE_PERSON_PREFIX_STOP = /^(?:牛奶|平时|平常|平素|平安|平衡|平均|平台|主要|高兴|方便|从未|未来|从来|从前|以后|以前|目前|公司|公开|公平|公共|公园|公寓|公交|公告|办公|公民|公社|公里|公斤|时间|时候|时代|时髦|方向|方法|方面|方式|白天|白菜|白色|金牌|金属|江边|洪水|马路|玩具|现代|常常|钟表|夏天|春天|秋天|冬天|雷雨|梅花|柳树|风景|花园|舒服|祝贺|陈述|高大|和气|和好|和平|和面|安静|高速|高度|管道|办公室|方案|计划|项目|报告)/u;
const FREE_SURNAMES = '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳酆鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴鬱胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍卻璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公';
const FREE_PERSON_PATTERN = new RegExp(`(?:^|[，,。；;：:\\s]|和|跟|与|让|叫|找|问|给|通知|提醒|告诉|联系)([${FREE_SURNAMES}][\\u3400-\\u9fff]{1,2})(?=负责|说|问|告诉|提到|答应|确认|汇报|牵头|对接|联系|跟|和|与|把|让|要|会|得|在|去|来|的|已经|正在|帮|给|找|叫|通知|提醒|[，,。；;：:\\s]|$)`, 'gu');
const FREE_COMPOUND_SURNAMES = '欧阳|太史|端木|上官|司马|东方|独孤|南宫|万俟|闻人|夏侯|诸葛|尉迟|公羊|赫连|澹台|皇甫|宗政|濮阳|公冶|太叔|申屠|公孙|慕容|仲孙|钟离|长孙|宇文|司徒|鲜于|司空|闾丘|子车|亓官|司寇|巫马|公西|颛孙|壤驷|公良|漆雕|乐正|宰父|谷梁|拓跋|夹谷|轩辕|令狐|段干|百里|呼延|东郭|南门|羊舌|微生|公户|公玉|公仪|梁丘|公仲|公上|公门|公山|公坚|左丘|公伯|西门|公祖|第五|公乘|贯丘|公皙|南荣|东里|东宫|仲长|子书|子桑|即墨|达奚|褚师';
const FREE_COMPOUND_PERSON_PATTERN = new RegExp(`(?:^|[，,。；;：:\\s]|和|跟|与|让|叫|找|问|给|通知|提醒|告诉|联系)((?:${FREE_COMPOUND_SURNAMES})[\\u3400-\\u9fff]{1,2})(?=负责|说|问|告诉|提到|答应|确认|汇报|牵头|对接|联系|跟|和|与|把|让|要|会|得|在|去|来|的|已经|正在|帮|给|找|叫|通知|提醒|[，,。；;：:\\s]|$)`, 'gu');
const FREE_TOPIC_SUFFIXES = '项目|计划|工程|方案|活动|产品|系统|平台|版本|合同|预算|报告|发布|验收|采购|设计|测试|相机|镜头|任务|订单|专题';
const FREE_TOPIC_PATTERN = new RegExp(`([\\u3400-\\u9fffA-Za-z0-9]{2,12}?)(${FREE_TOPIC_SUFFIXES.replace('工程', '工程(?!师)')})`, 'gu');
const FREE_CUE_SPLIT = /(?:负责|牵头|对接|联系|告诉|提到|说过?|讨论|确认|核对|安排|准备|完成|修改|更新|处理|采购|设计|测试|预算|发布|验收|我们|你们|他们|她们|明天|今天|昨天|后天|上周|下周|本周|这个|那个|这些|那些|一个|一些|一下|所有|整个|然后|后来|还是|或者|以及|但是|可是|不过|然而|而且|并且|关于|对于|通过|根据|按照|需要|应该|可以|可能|已经|正在|开始|结束|但|却|而|[的和与跟对给把被让在是有要会得说用做去来再后前先就也还都很最更不没无未别请帮了着过吧啊呢吗买])/u;
function freeCueExtractionEnabled(): boolean { const value = (process.env.COGMEM_FREE_CUE_EXTRACTION ?? '').trim().toLowerCase(); return value !== '0' && value !== 'false' && value !== 'off' && value !== 'no'; }
function correctionPairs(piece: string): Array<{ from: string; to: string }> {
  const pattern = /(?:并不是|并非|不是)([^。；;！!？?\n]{0,80}?)(?:而是|，是|,是|\s是)([^。；;！!？?\n]+?)(?=(?:[，,]\s*(?:并不是|并非|不是)|[。；;！!？?\n]|$))/gu;
  return [...piece.matchAll(pattern)].map((match) => ({ from: match[1] ?? '', to: match[2] ?? '' }));
}
function extractFreeCueLabels(text: string): string[] {
  if (/^(?:刚才|刚刚|之前|以前|上次|前面|那个|这个|那件|这件)/u.test(text.trim())) return [];
  const out: string[] = [];
  for (const piece of text.split(/(?<=[。；;！？!?\n])/u)) {
    if (piece.trim() === '') continue;
    const pairs = correctionPairs(piece);
    const sources = pairs.length > 0 ? pairs.map((pair) => pair.to) : [piece];
    for (const source of sources) {
      for (const [brand, pattern] of FREE_BRAND_PATTERNS) if (pattern.test(source)) out.push(brand);
      for (const [patternIndex, pattern] of FREE_CONTEXT_BRAND_PATTERNS.entries()) for (const match of source.matchAll(pattern)) { const raw = match[1] ?? ''; const trimPrivate = (value: string): string => value.replace(/(?:说|讲|提到|听说|觉得|发现|看到|看过|试了|买了|入了|去了|逛了|是从|是在|出了|发布了|上新了|的)$/u, '').trim(); let candidate = trimPrivate(patternIndex === 0 ? raw : raw.split(FREE_CUE_SPLIT).at(-1)!); if (candidate.length < 2 && patternIndex !== 0) candidate = trimPrivate(raw.replace(/^(?:在|去|逛|从)/u, '')); if (candidate.length < 2 || candidate.length > 8 || Object.hasOwn(FREE_CUE_STOP_WORDS, candidate) || FREE_CONTEXT_BRAND_STOP.test(candidate) || FREE_CONTEXT_BRAND_GENERIC.test(candidate)) continue; candidate = candidate.replace(/(?:那里|这里|家|店)$/u, '').trim(); if (candidate.length < 2 || candidate.length > 8 || Object.hasOwn(FREE_CUE_STOP_WORDS, candidate) || FREE_CONTEXT_BRAND_STOP.test(candidate) || FREE_CONTEXT_BRAND_GENERIC.test(candidate) || /(?:我|你|他|她|它|们|的|了|过|着|喜欢|推荐|觉得|发现|同事|朋友|刚刚|今年|去年|明年|今天|明天|昨天|周末|现在|最近)/u.test(candidate) || /^(?:看看|听听|想想|说说|试试|买买|搞搞)/u.test(candidate) || /(?:听到|想到|遇到|看到|买到|得到|用到|来到|回到|去到|拿来|出差|上网|网上|想起|听说|说起|谈到|说到|查到|找到|收到|卖到|做到|写完|看完|买完|吃完|上课|下课|下班|上班|出门|回来|出去|进来|进去)/u.test(candidate) || /(?:买|卖|出|看|听|说|想|要|用|穿|吃|喝|做|写|修|改|发布|上新)$/u.test(candidate)) continue; out.push(candidate); }
      for (const match of source.matchAll(FREE_PERSON_PATTERN)) {
        const candidate = match[1] ?? '';
        if (candidate.length < 2 || candidate.length > 3 || FREE_PERSON_PREFIX_STOP.test(candidate) || /^(?:周|星期|礼拜)[一二三四五六日天末]/u.test(candidate) || Object.hasOwn(FREE_CUE_STOP_WORDS, candidate) || /(?:的|了|在|是|有|说|问|去|来|把|让|给|和|跟|与)$/u.test(candidate) || /(?:买|卖|出|看|听|想|要|用|穿|吃|喝|做|写|修|改|发布|上新)$/u.test(candidate)) continue;
        out.push(candidate);
      }
      for (const match of source.matchAll(FREE_COMPOUND_PERSON_PATTERN)) {
        const candidate = match[1] ?? '';
        const given = candidate.slice(2);
        if (candidate.length < 3 || candidate.length > 4 || Object.hasOwn(FREE_CUE_STOP_WORDS, candidate) || /^(?:负责|牵头|对接|联系|告诉|提到|答应|确认|汇报|说|问|在|去|来|已经|正在|帮|找|叫|通知|提醒|跟|和|与|把|让|要|会|得)/u.test(given)) continue;
        out.push(candidate);
      }
      for (const match of source.matchAll(FREE_TOPIC_PATTERN)) {
        const prefix = (match[1] ?? '').split(FREE_CUE_SPLIT).at(-1) ?? '';
        const candidate = `${prefix}${match[2] ?? ''}`; if (/^(?:新款|新品|全新)/u.test(prefix) || (match[2] === '发布' && /(?:发布|推出|上新)(?:了|的)?(?:新款|新品)/u.test(source))) continue;
        if (prefix.length < 2 || prefix.length > 6 || Object.hasOwn(FREE_CUE_STOP_WORDS, prefix) || Object.hasOwn(FREE_CUE_STOP_WORDS, candidate) || /^(?:我们|你们|他们|这个|那个|这些|那些|所有|整个|公司|团队|部门|这里|那里|什么|怎么)/u.test(prefix)) continue;
        out.push(candidate);
      }
    }
  }
  return Array.from(new Set(out));
}
export function extractFreeTopicLabels(text: string, limit = 6): string[] {
  if (!freeCueExtractionEnabled()) return [];
  const suffixes = FREE_TOPIC_SUFFIXES.split('|');
  return extractFreeCueLabels(text).filter((label) => suffixes.some((suffix) => label.endsWith(suffix))).slice(0, limit);
}
export function freeCorrectionRemovedLabels(text: string): string[] {
  if (!freeCueExtractionEnabled()) return [];
  const removed: string[] = [];
  for (const piece of text.split(/(?<=[。；;！？!?\n])/u)) {
    for (const pair of correctionPairs(piece)) if (pair.from) removed.push(...extractFreeCueLabels(pair.from));
  }
  return Array.from(new Set(removed));
}
export interface EntityCue {
  label: string;
  id: string;
}
export interface OperationalActionCue {
  kind: string;
  label: string;
  verb: string;
}
const ENTITY_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'before',
  'bug',
  'context',
  'database',
  'debug',
  'exact',
  'graph',
  'install',
  'installed',
  'launch',
  'launched',
  'memory',
  'operation',
  'operations',
  'quote',
  'recall',
  'sourcecontext',
  'start',
  'started',
  'the',
  'what',
  'you',
]);
export function extractEntityCues(text: string, limit = 8): EntityCue[] {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  const labels: string[] = [];
  collectEntityMatches(normalized, /(?:对(?!不上|不了|了|过|吗|吧|啊|呀|嘛|不|着|的)|(?<![结交送转发寄代])给|关于|有关|围绕)\s*([\p{L}][\p{L}\p{N}_-]{1,48})\s*(?:做过|做了|做|启动|安装|配置|修改|重启|停止|操作|处理|执行|有关|的|什么|哪些|吗)?/giu, labels);
  collectEntityMatches(normalized, /(?:把|将)\s*([\p{L}][\p{L}\p{N}_-]{1,24}?)(?=定成|定为|设定为|设为|改成|改为|换成|写成|记为|登记为)/giu, labels);
  collectEntityMatches(normalized, /(?:聊过|讨论过|记得|还记得|提到过)\s*([\p{L}][\p{L}\p{N}_-]{1,48})\s*(?:什么|哪些|吗|的)?/giu, labels);
  collectEntityMatches(normalized, /(?:(?:启动|安装|配置|修改|重启|停止|执行|运行)|(?<![A-Za-z])(?:start|started|launch|launched|boot|install|installed|setup|configure|configured|restart|stop|run|ran)(?![A-Za-z]))\s*(?:本机安装的|本地的|the\s+)?([\p{L}][\p{L}\p{N}_-]{1,48})/giu, labels);
  collectEntityMatches(normalized, /\b([A-Z][A-Za-z0-9_-]{1,48})\b/g, labels);
  const seen = new Set<string>();
  const cues: EntityCue[] = [];
  for (const label of labels.map(cleanEntityLabel).filter(Boolean)) {
    const id = normalizeEntityCueId(label);
    if (!id || ENTITY_STOP_WORDS.has(id) || isLikelyConceptLabel(label) || seen.has(id)) continue;
    seen.add(id);
    cues.push({ label, id });
    if (cues.length >= limit) break;
  }
  if (freeCueExtractionEnabled()) {
    for (const label of extractFreeCueLabels(normalized)) {
      const id = normalizeEntityCueId(label);
      if (!id || ENTITY_STOP_WORDS.has(id) || seen.has(id)) continue;
      seen.add(id);
      cues.push({ label, id });
      if (cues.length >= limit) break;
    }
  }
  return cues;
}
export function inferOperationalActionCue(text: string, taxonomy: MemoryTaxonomy = DEFAULT_TAXONOMY): OperationalActionCue | undefined {
  const rule = taxonomy.actionKinds.find((candidate) => candidate.pattern.test(text));
  return rule ? { kind: rule.kind, label: rule.label, verb: rule.verb } : undefined;
}
export function inferActionKinds(text: string, taxonomy: MemoryTaxonomy = DEFAULT_TAXONOMY): string[] {
  return taxonomy.actionKinds.filter((rule) => rule.pattern.test(text)).map((rule) => rule.kind);
}
export function normalizeEntityCueId(label: string): string {
  return String(label || '')
    .normalize('NFKC')
    .trim()
    .toLocaleLowerCase()
    .replace(/['"“”‘’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
}
function collectEntityMatches(text: string, regex: RegExp, out: string[]): void {
  for (const match of text.matchAll(regex)) {
    if (match[1]) out.push(match[1]);
  }
}
function cleanEntityLabel(label: string): string {
  return String(label || '')
    .replace(/^(我|你|我们)?(?:之前)?让你(?:对|给|把)?/u, '')
    .replace(/^(我们|你|我)?(?:之前)?聊过的?/u, '')
    .replace(/(聊过|讨论过|记得|还记得|提到过).*$/u, '')
    .replace(/^(本机安装的|本地的|the\s+)/i, '')
    .replace(/(做过|做了|启动|安装|配置|修改|重启|停止|操作|处理|执行)(什么|哪些|吗|么|的)?$/u, '')
    .replace(/(什么|哪些|吗|么|的)$/u, '')
    .replace(/[，。？！、；：,.?!;:()[\]{}<>]/g, '')
    .trim();
}
function isLikelyConceptLabel(label: string): boolean {
  return /(黑盒|问题|方案|策略|计划|原话|上下文|记忆)$/u.test(label) || /^(?:新款|新品|全新)/u.test(label);
}
