import { profileCues } from '../profile/ProfileCompiler.js';
import type { MemoryEventRole } from '../types/index.js';
import { localDateFor, nextCivilDate, resolveTimeZone, zonedTime } from '../utils/LocalDateContext.js';
export const COMMITMENT_OWNERS = ['user', 'agent', 'third-party'] as const;
export type CommitmentOwner = (typeof COMMITMENT_OWNERS)[number];
export type CommitmentConfidence = 'explicit' | 'tentative';
interface ClauseSource { clause: string;
  sentence: string;
  sentenceIndex: number;
}
const signalSlots = new WeakMap<CommitmentSignal, number>();
const signalEligibility = new WeakMap<CommitmentSignal, boolean>();
const signalSources = new WeakMap<CommitmentSignal, ClauseSource[]>();
const signalCrossSentence = new WeakMap<CommitmentSignal, { due: boolean; condition: boolean }>();
export function commitmentSignalSlot(signal: CommitmentSignal): number | undefined { return signalSlots.get(signal); }
export interface CommitmentSignal { owner: CommitmentOwner;
  content: string;
  recipient?: string;
  dueAt?: number;
  dueCondition?: string;
  confidence: CommitmentConfidence;
  recurrenceDays?: number;
  recurrenceMonths?: number;
  recurrenceYears?: number;
  recurrenceMonth?: number;
  recurrenceDay?: number;
  leadFor?: number;
  leadMs?: number;
  relativeMinutes?: boolean;
}
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const FUTURE = /(明天|明早|明晚|后天|大后天|今晚|今天|每天|每日|每月|每个月|每年|这周|本周|下周|下个?月|月底|周[一二三四五六日天]|星期[一二三四五六日天]|稍后|晚点|回头|尽快|等会|一会儿|马上|会(?!话|议|计|儿|员|场|展|费|所)|要|将|[\d一二三四五六七八九十两]+\s*(天|日|小时|钟头|分钟|分|周|星期|个月)(后|之后|之内|以内)|明日|あした|明後日|今日|きょう|今晩|今夜|来週|来月|今週|週末|(?:上午|下午|晚上|今晚|今夜)\s*[\d一二三四五六七八九十两]+\s*点|(?:月|火|水|木|金|土|日)曜日|までに|まで|つもり|予定|します|する|後で|あとで|すぐ|tomorrow|tonight|today|need\s+to|have\s+to|must\b|going\s+to|next\s+week|next\s+month|soon|later|by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|on\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))/i;
const ACTION = /(发|回|回复|答复|交|提交|送|寄|转|给|做|弄|处理|安排|确认|联系|上传|准备|续|签|订|约|问|查|修|改|写|跑(?!步)|打|完成|结清|跟进|催|提醒|通知|告诉|更新|还(?!是|有|好|在|行|没)|收(?!到|款|货|费|据|入|藏)|贴|补|整理|搬|放|接(?:孩子|人|机|回来)|看(?:牙医|医生|病)|去(?:医院|诊所|公司|学校|机场|车站|役所|银行|超市|健身房)|取(?:货|快递|件|护照|票|钱|东西|文件)|拿(?:药|快递|件|东西)|见(?:供货商|客户|律师|医生|朋友|人|面|领导|老板|设计师)|复查|体检|陪|开(?:周会|会|工|庭)|请(?!问|假|教|示|求)|送る|送ります|提出|準備|連絡|返信|返事|確認|作成|作る|書く|書きます|読む|終わ|予約|キャンセル|手配|共有|報告|send|reply|finish|complete|follow\s+up|update|prepare|book|cancel|check)/i;
const FIRST_PERSON = /(?:我(?!们)|私|僕|俺|わたし|ぼく|おれ)/;
const FIRST_PERSON_PLURAL = /我们/;
const FIRST_PERSON_ENGLISH = /\bI(?:'ll| will| am going to|'m going to| need to| have to| must)\b/i;
const PAST = /(昨天|前天|上周|上个月|上次|之前|以前|刚才|刚刚|已经|早就|昨日|先週|先月|前に|もう|しました|した|used to|yesterday|last\s+week|last\s+month)/i;
const HYPOTHETICAL = /(如果|要是|假如|万一|倘若|一旦|若能|if\s+)/i;
const HEDGE = /(可能|也许|说不定|大概|估计|或许|应该|不确定|不一定|说不准|可能性|尽量|不记得|没记住|记不清|maybe|perhaps|たぶん|おそらく|かもしれ|でしょう|probably|might|may\b)/i;
const HABIT = /(一般|通常|每次|总是|平时|从不|默认|usually|always|every\s+time)/i;
const NEGATION = /(不会|不打算|不准备|没打算|没(?:时间|空|精力)|不用|不需要|没法|不能|不想|不去|没有(?:存|记|找到|查|看|印象)|won't|will\s+not|しません|しない|ません|ない|not\s+going\s+to)/i;
const EXPLICIT_UNDERTAKING = /(?:答应|承诺|保证|说好|讲好|约好)/u;
const META_DISCUSSION = /(?:讨论|商量|聊聊?|研究|考虑|评估|权衡)/u;
const NEGATED_ACTION = new RegExp(`(?:并?(?:不|没有|没|未)|别|勿|无|并非|尚未|未曾|不再|不会|不能|不要)(?:再|会|要|能|想|打算|准备|去|来|马上|先)?(?:(?!的话|之后|以后|[，,。；;！!？?\\n]).){0,6}(?:${ACTION.source})`, 'iu');
const NEGATED_PROMISE = /(?:并?(?:不|没有|没|未)|别|勿)(?:曾|再|有)?\s*(?:答应|承诺|保证|说好|讲好|约好)/u;
const WISH = /(希望|但愿|要是能|想(?:要|去|把)?|wish|hope)/i;
const CORRECTION = /(不对|说错|记错|弄错|搞错|我改过来|更正(?:一下|刚才)|纠正(?:一下|刚才))/u;
const REQUEST = /(需要你|要你|请你|麻烦你|求你|^给我(?!们))/u;
const RECALL_DISCLAIMER = /(搜了?记忆|查了?记忆|翻了?记忆|记忆里(?:没有|没找到)|没有关于.{0,20}的(?:记录|信息)|只有你之前让我记下的)/u;
const META_EXPLANATION = /(\*\*|^\s*[-•]\s|如实说明|说明一点|说明一下|补充说明|记忆账本|承诺簿|模型|工具|预算|限制|醒来|提议|回执|待确认|确认之后|提醒|改期|改到|准备好|记录|例行|出声|人设|待办|要我|查不到|取不到|记在.{0,8}安排|我记下了|记下了[:：]|我记着这件事|不过我?要?跟你确认一下|我这边记着|我没有动|那三件|这几件|我这边只跟着|只跟着|时间和你确认|我把时间|我这边只看到|我就知道|下一条递|改字命令|两条都改完|没有需要跟进|当回事|请告诉我|读不到|拿不准时|我可以直接|只要|承诺清单|我会再核对|你让我别记|具体内容没有保留|不能复述|不要保存|我得跟你确认|跟你确认一下|我这边还记着|提出来|主动推送|不把它当成到点)/u;
const AMBIGUITY_ASIDE = /(?:日期|时间|哪一天).{0,8}先跟你确认/u;
const OFFER_CUE = /(要的话|需要的话|想要的话|(?:要|想|需要)(?:问|看|说|聊|查|找|改|用)[^，。；;！？!?]{0,4}的话|有(?:什么|啥|问题|需要|事)[^，。；;！？!?]{0,4}的话|要不(?:我|还是我|我来)|不如(?:我|让我))/u;
const AGENT_LISTEN_OFFER = /(?:回头|以后|之后|随时|再|也可以|可以|有空|需要时)[^。！？!?]{0,12}(?:跟我说|跟我讲|告诉我|问我|找我|联系我|聊聊|说说)/u;
const CONFIRMATION_REQUEST = /^\s*(确认一下|确认下|你指的是|你是指|要改成|改成|如果需要|如果你要|要是你)/u;
const THIRD_PARTY = /(他|她|他们|她们|客服|对方|供应商|房东|同事|朋友|商家|银行|平台|卖家|买家)(说|答应|承诺|表示|称|会|将|said|promised)/i;
const AGENT_RECEIVES_ACTION = /(?:发|交|送|寄|转|回复|答复|告诉|通知|上传|更新|补|还)(?:给)?我(?=$|[，,。.!！?？\s）)]|吧|啊|呢|啦|呀|哈|嘛|哦|噢|哟)/u;
const THIRD_PARTY_RECIPIENT = /(给|向|对|回|答复|回复|发|联系|通知|告诉|还|退|付|赔|补|借|送|寄|转|交|send|reply|answer|contact)(我|你|me|you)/i;
const RELATIVE_DURATION = /(?:(?:[\d一二三四五六七八九十两]+\s*)?半\s*个?\s*(?:小时|钟头)|[\d一二三四五六七八九十两]+\s*(?:分钟|分)|[\d一二三四五六七八九十两]+\s*个?\s*半\s*(?:小时|钟头)|[\d一二三四五六七八九十两]+\s*个?\s*(?:小时|钟头))(?:后|之后|以后|之内|以内)/u;
const CONDITION = /((?:发货|到货|收到|收货|开(?:周会|会|工|庭)|开完会|会议结束|签约|审批通过|确认)(?:[^，。；;！？!?]{0,20}?)?(?:之?后|以后|后)|(?:没|未|不)?(?:有空|方便|来得及|下雨|不下雨|确认|完成|结束|收到|到货|发货|通过|签约|有时间|忙完|回来|到家|成功|批准|批下来)[^，。；;！？!?]{0,20}?的话)/u;
const SUBJECTLESS_TIME = /^\s*(?:大后天|后天|明天|明早|明晚|下周[一二三四五六日天]?|下个?月|这周[一二三四五六日天]?|本周|月底|周[一二三四五六日天]|星期[一二三四五六日天]|今晚|今早|上午|下午|晚上|每天|每日|每月|每个月|每年|\d{1,2}\s*点|\d+\s*分钟)/u;
const JA_FUTURE = /(明日|あした|明後日|今日|きょう|今晩|今夜|来週|来月|今週|週末|(?:月|火|水|木|金|土|日)曜日|までに|つもり|予定|します|する|後で|あとで|すぐ)/u;
const JA_ACTION = /(送る|送ります|提出|準備|連絡|返信|返事|確認|作成|作る|書く|書きます|読む|終わ|予約|キャンセル|手配|共有|報告)/u;
const QUESTION_START = /^(你|您|能否|是否|可不可以|能不能|要不要|would\s+you|could\s+you|can\s+you|do\s+you)/i;
function normalizeAsrText(text: string): string { return text
    .replace(/里拜/gu, '礼拜')
    .replace(/下个?礼拜([一二三四五六日天])/gu, '下周$1')
    .replace(/([0-9一二三四五六七八九十两])电(?![话视脑影梯池])/gu, '$1点')
    .replace(/跟新(?!同事|来|朋友|领导)/gu, '更新').replace(/(^|[^上下今明])([晚早])([一二三四五六七八九十两\d]+点)/gu, '$1$2上$3');
}
function clauseSourcesOf(text: string): ClauseSource[] { const merged: ClauseSource[] = [];
  let sentenceIndex = 0;
  for (const sentence of text.split(/[。！!；;\n]+|(?:然后|后来|另外)(?=[\s，,]*(?:吧|那个|其实|嗯)*\s*(?:我(?!们)|(?:明天|今天|后天|大后天|今晚|明早|明晚|这周|本周|下周|周末|下个月|月底|明年|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]|\d{1,2}号)))/u)) { const local: ClauseSource[] = [];
    const sentenceText = sentence.trim();
    for (const part of sentence.split(/[，]|,(?!\d{3}(?!\d))/u).map((clause) => clause.trim().replace(/^[，,、\s]+/u, '')).filter(Boolean)) { if (/^(?:我)?(?:不对|说错|记错|弄错|搞错)(?:了)?\s*(?:[：:]\s*.*)?$/u.test(part)) { local.length = 0;
        local.push({ clause: part, sentence: sentenceText, sentenceIndex });
        continue;
      }
      const previous = local[local.length - 1]?.clause;
      const joins = previous !== undefined
        && (/(说|答应|承诺|表示|称|回复|告诉)$/u.test(previous) || /^(如果|要是|假如|万一|倘若|一旦|若能)/u.test(previous));
      const responsibility = /^(?:上午|下午|中午|晚上|明早|明晚|今晚|明天|今天|后天|大后天|这周|本周|下周|下个月|月底|周[一二三四五六日天]|星期[一二三四五六日天])?\s*负责/u.test(part);
      const detail = previous !== undefined
        && !CORRECTION.test(part) && !isQuestion(part)
        && !FIRST_PERSON.test(part) && !FIRST_PERSON_PLURAL.test(part) && !FIRST_PERSON_ENGLISH.test(part)
        && !ACTION.test(part) && (!FUTURE.test(part) || responsibility);
      if (joins || detail) local[local.length - 1] = { clause: `${previous}，${part}`, sentence: sentenceText, sentenceIndex };
      else local.push({ clause: part, sentence: sentenceText, sentenceIndex });
    }
    merged.push(...local);
    sentenceIndex += 1;
  }
  return merged;
}
const RELATIVE_HEAD = /^\s*(?:半\s*个?\s*(?:小时|钟头)|[\d一二三四五六七八九十两]+\s*个?\s*半\s*个?\s*(?:小时|钟头)|[\d一二三四五六七八九十两]+\s*(?:分钟|分|个?\s*(?:小时|钟头)))(?:后|之后|以后|之内|以内)/u;
const TIME_HEAD = /^\s*(?:(?:大后天|后天|明天|明早|明晚|今天|今晚|今夜|下周[一二三四五六日天]?|下个?月|这周[一二三四五六日天]?|本周|月底|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|中午|晚上|凌晨|早上|明早|\d{1,2}[:：]\d{2}|[\d一二三四五六七八九十两]{1,3}\s*点)\s*)+/u;
const SURNAMES = /^[赵钱孙李周吴郑王冯陈卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜谢邹喻柏窦章云苏潘葛范彭郎鲁韦昌马苗凤花方俞任袁柳鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于傅皮卞齐康伍余顾孟平黄和穆萧尹姚邵汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯管卢莫房裘缪解应宗丁宣邓郁单杭洪包诸左石崔吉龚程邢裴陆荣翁荀羊惠甄曲家封芮储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯全郗班仰秋仲伊宫宁仇栾甘厉戎祖武符刘景詹束龙叶幸司韶黎白怀蒲鄂索咸赖卓蔺屠蒙池乔闻党翟谭贡劳姬申扶冉宰郦雍桑桂濮牛寿通边燕冀浦尚农温庄晏柴瞿阎慕连茹习艾鱼容向古易慎戈廖庾居衡步都耿满弘匡国文寇广禄阙东欧沃利蔚越隆师巩聂晁融冷辛简饶曾沙养鞠丰巢关蒯相查荆红游权盖益桓公]/u;
const ROLE_SUBJECT = /^(?:客户|同事|朋友|供应商|房东|快递员|医生|护士|老师|司机|客服|对方|商家|银行|平台|卖家|买家|领导|经理|邻居|家人|爸|妈|哥|姐|弟|妹)/u;
const COMMON_NOUN_TAIL = /[费件递告单票钱事物料款税险房水电气油卡码表业租药饭菜酒米面]/u;
const PRONOUN_SUBJECT = /^(?:他|她|他们|她们)(?!说|答应|承诺|表示|称)/u;
function remainderUserOwned(prose: string): boolean { const tail = prose.replace(/^(?:剩下的|剩余的|余下的|其余)/u, '').trim(); if (/(?:由|让|叫|请)\s*(?!我(?=$|[^们同事经理朋友家爸妈哥姐弟妹领导老板团队部门公司])|我们(?!经理|同事|团队|部门|公司)|咱们)/u.test(tail)) return false; const rest = tail.replace(/^(?:部分|钱|款|项|任务|工作)?\s*/u, '').replace(/^(?:今天|明天|后天|大后天|下周|这周|本周|月底|周末|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上|早上|\d{1,2}[:：]\d{2}|[一二三四五六七八九十两\d]+\s*点(?:半)?|下周五|下周一|下周二|下周三|下周四|下周六|下周日|下周天)\s*/u, ''); if (/^小[\p{Script=Han}]/u.test(rest) || /^(?:我(?:同事|经理|朋友|领导|老板|团队|部门|公司)|我们(?:经理|同事|团队|部门|公司)|他|她|他们|她们|别人|对方|有人|同事|经理|朋友|领导|老板|客户|供应商|房东)/u.test(rest)) return false; if (/(?:小[\p{Script=Han}]|我(?:同事|经理|朋友|领导|老板|团队|部门|公司)|我们(?:经理|同事|团队|部门|公司)|他|她|他们|她们|别人|对方|有人|同事|经理|朋友|领导|老板|客户|供应商|房东)(?=今天|明天|后天|大后天|下周|这周|本周|月底|周末|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上|早上|\d|要|会|去|来|交|发|寄|还|付|报|做|写|打|送|给|转|把|再)/u.test(tail)) return false; return true; }
const ACTION_AT_START = /^(?:送|来|去|取|拿|开|做|帮|负责|寄|发|交|带|接|准备|安排|复查|体检|处理|确认|联系|通知|告诉|更新|还|补|整理|放|陪|约|问|查|修|改|写|跑|打|完成|跟进|催|提醒)/u;
function explicitOtherSubject(prose: string): boolean { const lead = prose.replace(TIME_HEAD, '').replace(RELATIVE_HEAD, '').trim(); if (/^(?:我(?!们)|我们|咱们|我们俩|I\b)/u.test(lead)) return false;
  const rest = lead;
  for (let length = 2; length <= 4; length += 1) { const subject = rest.slice(0, length);
    if (subject.length < length) return false;
    if (FUTURE.test(subject) || ACTION.test(subject)) continue;
    if (COMMON_NOUN_TAIL.test(subject.slice(-1))) continue;
    if (!SURNAMES.test(subject) && !ROLE_SUBJECT.test(subject) && !/^[小老阿][\p{Script=Han}]$/u.test(subject)) continue;
    const after = rest.slice(length).replace(TIME_HEAD, '').trim();
    if (ACTION_AT_START.test(after) && !/^(?:去(?!医院|诊所|公司|学校|机场|车站|银行|超市|健身房)|准备|确认|开过)/u.test(after)) return true;
    const promised = after.replace(/^(?:答应|承诺|说好|讲好|表示|称|会|将)(?:我|你|我们|咱们)?/u, '').replace(TIME_HEAD, '').replace(/^(?:前|之前|以前|后|之后|以后)\s*/u, '').trim();
    if (promised !== after && (ACTION_AT_START.test(promised) || /^(?:把|借|还|退|付|赔|补|给|送|寄|转|交|帮|带|请|陪|修|做|开)/u.test(promised))) return true;
  } const verb = /(?:答应|承诺|说好|讲好|表示|称|会|将)/u.exec(rest);
  if (verb) { const beforeRaw = rest.slice(0, verb.index).replace(/[（(][^）)]*[）)]/gu, '').replace(/[，,\s]+$/u, ''); const before = beforeRaw.replace(/^(?:同事|朋友|供应商|客户|老师|领导|经理|邻居|家人|搭档|伙伴)/u, ''); const subject = before.split(/[的，,\s]/u).filter(Boolean).at(-1) ?? ''; if (subject.length >= 2 && subject.length <= 4 && !/^(?:我|我们|咱们|你|您)/u.test(subject) && (SURNAMES.test(subject) || ROLE_SUBJECT.test(subject) || /^[小老阿][\p{Script=Han}]$/u.test(subject))) { const after = rest.slice(verb.index + verb[0].length).replace(/^(?:我|你|我们|咱们)?/u, '').replace(TIME_HEAD, '').replace(/^(?:前|之前|以前|后|之后|以后)\s*/u, '').trim(); if (ACTION_AT_START.test(after) || /^(?:把|借|还|退|付|赔|补|给|送|寄|转|交|帮|带|请|陪|修|做|开)/u.test(after)) return true; } } return false;
}
const SURNAME_CHARS = SURNAMES.source.slice(2, -1);
const NAME_CHAR = '(?:(?![了的地得吧呢吗啊呀哦嘛啦么])[\\p{Script=Han}])';
const PERSON_NAME = new RegExp(`^(?:[${SURNAME_CHARS}](?:阿姨|叔叔|舅舅|老师|医生|师傅|先生|女士|同学|经理|主任|老板|姐|叔|哥|姨|总)|[${SURNAME_CHARS}](?!\\d|[一二三四五六七八九十百千万亿两几号点天日周月年])${NAME_CHAR}{1,2}(?=负责|说|问|告诉|提到|答应|确认|汇报|牵头|对接|联系|跟|和|与|把|让|要|会|得|在|去|来|的|已经|正在|帮|给|找|叫|通知|提醒|发|送|寄|交|打|写|做|买|拿|订|还|付|回|请|讲|承诺|说好|约好|回复|答复|邀请|参加|完成|处理|整理|准备|安排|带|取|接|搬|修|改|查|清|收|换|开|关|看|读|听|记|转|汇|存|缴|退|借|租|卖|洗|煮|热|烤|种|养|画|唱|拍|录|贴|挂|摆|装|拆|建|盖|挖|填|签|是|了|向|对|为|替|什么|哪|几|怎么|是否|也|就|才|都|再|先|不|没|或|[，,。；;：:！!？?\\s]|$)|[小老阿]${NAME_CHAR}|妈妈|爸爸|外婆|奶奶|爷爷|哥哥|姐姐|弟弟|妹妹)`, 'u');
const RECIPIENT_VERB = /(?:给|向|对|跟|和|与|替|帮|为|通知|告诉|联系|回复|答复|问|找|邀请|请|答应|承诺|说好|约好)\s*(.*)$/u;
const RECIPIENT_CUE = /(?:答应|承诺|说好|讲好|约好|那边|这里|交代|托我|让我|请我|要我)/u;
const BARE_ROLE = /^(?:老师|老板|师傅|房东|房客|司机|家人|管家|平台)$/u;
function personAt(value: string): string | undefined { const person = PERSON_NAME.exec(value.trim().replace(TIME_HEAD, '').trim())?.[0]; return person && !BARE_ROLE.test(person) ? person : undefined; }
const QUERY_NAME_PREFIX = `(?:^|[，,。；;：:\\s]|和|跟|与|让|叫|找|问|给|向|对|替|帮|为|请|把|关于|列出|看看|查一下|所有|全部|答应|承诺|说好|约好|讲好|告诉|通知|联系|回复|答复|邀请|(?:大后天|后天|明天|明早|明晚|今天|今晚|昨夜|昨晚|昨天|上午|下午|中午|晚上|凌晨|早上|刚才|刚刚|下周[一二三四五六日天]?|这周[一二三四五六日天]?|本周|月底|周[一二三四五六日天]|星期[一二三四五六日天])\\s*)`;
const QUERY_RECIPIENT_PREFIX = `(?:给|向|对|跟|和|与|替|帮|为|请|通知|告诉|联系|回复|答复|邀请|答应|承诺|说好|约好|讲好|找|问|叫)`;
const QUERY_NAME_MARKERS = '负责|管|擅长|答应|承诺|说好|约好|说|问|告诉|提到|确认|汇报|牵头|对接|联系|回复|答复|邀请|跟|和|与|向|对|把|让|得|的|地|吧|呢|吗|啊|呀|哦|嘛|啦|么|了|已经|正在|帮|给|找|叫|通知|提醒|最近|什么时候';
const QUERY_ACTION_MARKERS = '发|送|寄|交|回|打|写|做|买|拿|订|还|付|请|讲|参加|完成|处理|整理|准备|安排|带|取|接|修|改|查|清|收|换|开|关|看|读|听|记|转|汇|存|缴|退|借|租|卖|洗|煮|热|烤|种|养|画|唱|拍|录|贴|挂|摆|装|拆|建|盖|挖|填|签';
const QUERY_NAME_GUARD = `(?!${NAME_CHAR}(?:${QUERY_NAME_MARKERS}|是|在|${QUERY_ACTION_MARKERS})[了的地得吧呢吗啊呀哦嘛啦么])`;
const QUERY_ROLE_SUFFIX = '(?:阿姨|叔叔|舅舅|老师|医生|师傅|先生|女士|同学|经理|主任|老板|姐|叔|哥|姨|总)';
const QUERY_NAME_NOT_NUMBER = '(?!\\d|[一二三四五六七八九十百千万亿两几号点天日周月年])';
const QUERY_KIN_NAMES = '(?:妈妈|爸爸|外婆|奶奶|爷爷|哥哥|姐姐|弟弟|妹妹)';
const QUERY_NAME_END = '[，,。；;：:！!？?\\s]|$';
const QUERY_PERSON_NAME = new RegExp(`${QUERY_NAME_PREFIX}([${SURNAME_CHARS}]${QUERY_ROLE_SUFFIX}|[${SURNAME_CHARS}]${QUERY_NAME_NOT_NUMBER}${QUERY_NAME_GUARD}${NAME_CHAR}{2}(?=${QUERY_NAME_MARKERS}|是|在|${QUERY_ACTION_MARKERS}|${QUERY_NAME_END})|[${SURNAME_CHARS}]${QUERY_NAME_NOT_NUMBER}${NAME_CHAR}(?=${QUERY_NAME_MARKERS}|是|在|${QUERY_ACTION_MARKERS}|${QUERY_NAME_END})|[小老阿]${NAME_CHAR}(?=${QUERY_NAME_MARKERS}|是|在|${QUERY_ACTION_MARKERS}|${QUERY_NAME_END})|${QUERY_KIN_NAMES})`, 'gu');
const QUERY_RECIPIENT_NAME = new RegExp(`${QUERY_RECIPIENT_PREFIX}([${SURNAME_CHARS}]${QUERY_ROLE_SUFFIX}|[${SURNAME_CHARS}]${QUERY_NAME_NOT_NUMBER}(?:${QUERY_NAME_GUARD}${NAME_CHAR}{2}|${NAME_CHAR})(?=${QUERY_NAME_MARKERS}|是|在|${QUERY_ACTION_MARKERS}|${QUERY_NAME_END})|[小老阿]${NAME_CHAR}(?=${QUERY_NAME_MARKERS}|是|在|${QUERY_ACTION_MARKERS}|${QUERY_NAME_END})|${QUERY_KIN_NAMES})`, 'gu');
const QUERY_ROLE_NAME = new RegExp(`^[${SURNAME_CHARS}]${QUERY_ROLE_SUFFIX}$`, 'u');
const QUERY_WORD_SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' });
function isCommonWordName(person: string): boolean {
  if (/^(?:[小老阿]|妈妈|爸爸|外婆|奶奶|爷爷|哥哥|姐姐|弟弟|妹妹)/u.test(person) || QUERY_ROLE_NAME.test(person)) return false;
  if (/[什么哪几吗呢]/u.test(person)) return true;
  const head = person.slice(0, 2);
  const parts = [...QUERY_WORD_SEGMENTER.segment(head)];
  return parts.length === 1 && parts[0]!.segment === head;
}
export function namedPeopleInText(text: string): string[] {
  const out = new Set<string>();
  for (const pattern of [QUERY_PERSON_NAME, QUERY_RECIPIENT_NAME]) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const person = match[1];
      if (person && !isCommonWordName(person)) out.add(person);
    }
  }
  return [...out];
}
function recipientOf(content: string, lead: string, owner: CommitmentOwner): string | undefined { if (owner === 'third-party') { const verb = /(?:答应|承诺|说好|讲好|表示|称|说)/u.exec(content); if (verb) { const before = content.slice(0, verb.index).split(/[的，,。；;：:\s]/u).filter(Boolean).at(-1) ?? ''; const person = personAt(before); if (person) return person; } } for (let index = 0; index < content.length; index += 1) { const direct = RECIPIENT_VERB.exec(content.slice(index)); if (!direct) continue; const person = personAt(direct[1]!); if (person) return person; } const prefix = lead.trim(); if (!RECIPIENT_CUE.test(prefix)) return undefined; const verb = RECIPIENT_VERB.exec(prefix); if (verb) { const person = personAt(verb[1]!); if (person) { const rest = prefix.replace(RECIPIENT_CUE, '').replace(person, ''); if (!/(?:要|会|将|打算|准备|明天|今天|后天|下周|这周|本周|月底|下个月|周[一二三四五六日天])/u.test(rest) && !ACTION.test(rest)) return person; } } const person = personAt(prefix); if (person && /(?:那边|这里|说好|答应|承诺|约好|让我|叫我)/u.test(prefix)) { const rest = prefix.replace(RECIPIENT_CUE, '').replace(person, ''); if (!/(?:要|会|将|打算|准备|明天|今天|后天|下周|这周|本周|月底|下个月|周[一二三四五六日天])/u.test(rest) && !ACTION.test(rest)) return person; } return undefined;
}
function leadBefore(text: string, index: number): string { const lead = text.slice(0, index).replace(/[\s，,。；;！!？?]+$/u, ''); const boundary = Math.max(...['，', ',', '。', '！', '？', '；', ';', '!', '?', '\n'].map((mark) => lead.lastIndexOf(mark))); return lead.slice(boundary + 1).trim(); }
function hypotheticalCondition(prose: string): string | undefined { const text = prose.trim(); if (!/^(?:如果|要是|假如|万一|倘若|一旦|若能)/u.test(text)) return undefined; const body = text.replace(/^(?:如果|要是|假如|万一|倘若|一旦|若能)\s*/u, ''); const split = /^(.*?)(?:[，,]?\s*(?:那么|那|我|你|他|她)?\s*(?:就|便)|的话\s*[，,]?\s*(?:就|便)?)/u.exec(body); if (!split) return undefined; const raw = split[1].replace(/[，,。；;]+$/u, '').trim(); const cond = raw.replace(/^(?:(?:大后天|后天|明天|今天|今晚|明早|明晚|下周[一二三四五六日天]?|这周[一二三四五六日天]?|周末|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|中午|晚上|早上|凌晨|待会|稍后|明年|月底)\s*)+/u, '').trim(); if (cond.length < 2 || cond.length > 24 || /来不及/u.test(cond) || !/(?:没|未|不)?(?:有空|方便|来得及|下雨|不下雨|确认|完成|结束|收到|收货|到货|发货|通过|签约|有时间|忙完|回来|到家|成功|批准|批下来)/u.test(cond)) return undefined; return `${cond}的话`; } function habitualStatement(prose: string): boolean { return (/(?:每(?:天|日|周|星期|礼拜|月|年)).{0,10}(?:都|总是|经常|通常|平时|一般|向来|一向|每逢)|^(?:每逢|平时|通常|一般|向来|一向|经常)/u.test(prose) && !/(?:要|得|会|必须|需要|答应|提醒我|记着|记下|记住)/u.test(prose)) || (/(?:^|[，,])\s*(?:晚上|早上|中午|下午|平时|通常|一般|向来|一向|经常|总是|常常)[^。！？]{0,20}(?:都|总|总是|经常|常常|通常|一般|向来|一向)(?:会|要|得)/u.test(prose) && !/(?:明天|后天|大后天|下周|这周|本周|月底|下个月|今晚|明早|明晚|周[一二三四五六日天]|星期[一二三四五六日天]|待会|稍后|马上)/u.test(prose)); }
function proseOf(clause: string): string { return clause
    .replace(/`[^`]*`/gu, '')
    .replace(/「[^」]*」/gu, '')
    .replace(/『[^』]*』/gu, '')
    .replace(/“[^”]*”/gu, '')
    .replace(/"[^"]*"/gu, '');
}
function isQuestion(clause: string): boolean { const text = clause.replace(/https?:\/\/[!-~]+/giu, ''); if (/[？?]/.test(text) || /(吗|呢|么|か)\s*$/.test(text)) return true; if (QUESTION_START.test(text) && !/(?:怎|什么|哪|谁|为什么|几时|多少|如何|要不要|能不能|可不可以|是不是|好不好|该不该|有没有|行不行|对不对|几(?:点|号|份|时|次)|几个(?![^，。；;！？!?]{0,8}内)|几[天周月年](?!内))/u.test(text) && /(?:后|以后|之后|的话)\s*[，,]?\s*我/u.test(text)) return false; return QUESTION_START.test(text); }
function timeLeadingQuestion(prose: string): boolean {
  const trimmed = prose.trim();
  const withoutTime = trimmed.replace(TIME_HEAD, '').trim();
  if (withoutTime === trimmed) return false;
  return QUESTION_START.test(withoutTime) && !/(?:后|以后|之后|的话)\s*[，,]?\s*我/u.test(withoutTime);
}
function reportedOtherOwner(prose: string): boolean {
  const lead = prose.replace(TIME_HEAD, '').trim();
  return new RegExp(`^(?:${THIRD_PARTY.source})`, 'iu').test(lead);
}
function eligibilityFailure(prose: string, owner: CommitmentOwner, conditional?: string): boolean {
  const negated = NEGATED_ACTION.test(prose) && !(conditional && /(?:没|未|不)/u.test(conditional));
  return timeLeadingQuestion(prose)
    || /未知/u.test(prose)
    || negated
    || NEGATED_PROMISE.test(prose)
    || (META_DISCUSSION.test(prose) && !EXPLICIT_UNDERTAKING.test(prose))
    || (owner !== 'third-party' && reportedOtherOwner(prose));
}
function isRefused(clause: string): boolean { return isQuestion(clause)
    || REQUEST.test(clause)
    || RECALL_DISCLAIMER.test(clause)
    || CONFIRMATION_REQUEST.test(clause)
    || OFFER_CUE.test(clause)
    || HEDGE.test(clause)
    || HABIT.test(clause)
    || WISH.test(clause)
    || NEGATION.test(clause)
    || (PAST.test(clause) && !FUTURE.test(clause.replace(/(?:上午|下午|晚上|今晚|今夜)\s*[\d一二三四五六七八九十两]+\s*点/gu, '')));
}
function ownerFor(role: MemoryEventRole): CommitmentOwner { if (role === 'assistant' || role === 'agent') return 'agent';
  if (role === 'other') return 'third-party';
  return 'user';
}
export const COMMITMENT_SOFT_DUE_MS = DAY_MS;
function localDay(now: number, timeZone: string): { year: number; month: number; day: number; weekday: number } { const [year, month, day] = localDateFor(now, timeZone).split('-').map(Number) as [number, number, number];
  return { year, month, day, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}
function localClock(today: { year: number; month: number; day: number }, days: number, hour: number, timeZone: string, minute = 0): number { const [year, month, day] = nextCivilDate(today.year, today.month, today.day, days, timeZone);
  return zonedTime(year, month, day, hour, minute, timeZone);
}
function weekdayIndex(token: string): number { return { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 月: 1, 火: 2, 水: 3, 木: 4, 金: 5, 土: 6 }[token] ?? 1; }
function isoWeekday(weekday: number): number { return weekday === 0 ? 7 : weekday; }
function chineseNumber(token: string): number { const digits: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (/^\d+$/u.test(token)) return Number(token);
  if (token === '十') return 10;
  if (token.includes('十')) { const [tens, ones] = token.split('十');
    return (tens ? digits[tens] ?? 0 : 1) * 10 + (ones ? digits[ones] ?? 0 : 0);
  }
  return digits[token] ?? 1;
}
const NAMED_ZONES: ReadonlyArray<{ name: string; zone: string }> = [ { name: '伦敦', zone: 'Europe/London' }, { name: '纽约', zone: 'America/New_York' }, { name: '北京', zone: 'Asia/Shanghai' }, { name: '上海', zone: 'Asia/Shanghai' }, { name: '台北', zone: 'Asia/Taipei' }, { name: '首尔', zone: 'Asia/Seoul' }, { name: '悉尼', zone: 'Australia/Sydney' }, ];
export function parseCommitmentDue(text: string, now: number, timeZone?: string): { dueAt?: number; dueCondition?: string } { text = normalizeAsrText(text);
  const condition = CONDITION.exec(text);
  if (condition) return { dueCondition: condition[0] };
  const relative = /([\d一二三四五六七八九十两]+)\s*(?:分钟|分)(?:后|之后|以后|之内|以内)/u.exec(text);
  if (relative) return { dueAt: now + chineseNumber(relative[1]!) * 60_000 };
  const relativeHalf = /([\d一二三四五六七八九十两]+)\s*个?\s*半\s*(?:小时|钟头)(?:后|之后|以后|之内|以内)/u.exec(text);
  if (relativeHalf) return { dueAt: now + (chineseNumber(relativeHalf[1]!) * 60 + 30) * 60_000 };
  if (/半\s*个?\s*(?:小时|钟头)(?:后|之后|以后|之内|以内)/u.test(text)) return { dueAt: now + 30 * 60_000 };
  const zone = resolveTimeZone(timeZone);
  const named = NAMED_ZONES.find((item) => text.includes(`${item.name}时间`));
  if (named && named.zone !== zone) return parseCommitmentDue(text.split(`${named.name}时间`).join(' '), now, named.zone);
  const clock = (value: number): { dueAt: number } => ({ dueAt: value });
  const today = localDay(now, zone);
  const at = (days: number, hour = 18, minute = 0): { dueAt: number } => clock(localClock(today, days, hour, zone, minute)); if (/(?:周|星期)[一二三四五六日天]\s*(?:上午|下午|早上|晚上)?\s*[\d一二三四五六七八九十两]+\s*点/u.test(text) && !/(?:今天|明天|后天|下周|这周|本周|每天|每)/u.test(text)) { const wm = /(?:周|星期)([一二三四五六日天])\s*(上午|下午|早上|晚上)?\s*([\d一二三四五六七八九十两]+)\s*点/u.exec(text)!; let wh = chineseNumber(wm[3]!); if ((wm[2] === '下午' || wm[2] === '晚上') && wh < 12) wh += 12; else if (!wm[2] && wh >= 1 && wh <= 6 && !/上午|早上|凌晨/u.test(text)) wh += 12; const wd = (weekdayIndex(wm[1]!) - today.weekday + 7) % 7; let wdue = localClock(today, wd, wh, zone, 0); if (wdue <= now) wdue = localClock(today, wd + 7, wh, zone, 0); return clock(wdue); }
  if (/大晦日|元旦|(?<![\d一二三四五六七八九十百千万亿两几多数半])年内|年明け|仕事納め|来年早々/u.test(text)) { if (/大晦日/u.test(text)) { const year = /再来年の?大晦日/u.test(text) ? today.year + 2 : /来年の?大晦日/u.test(text) ? today.year + 1 : today.year; const due = zonedTime(year, 12, 31, 18, 0, zone); return { dueAt: due > now ? due : zonedTime(year + 1, 12, 31, 18, 0, zone) }; } if (/元旦/u.test(text)) { const year = /再来年の?元旦/u.test(text) ? today.year + 2 : /来年の?元旦/u.test(text) ? today.year + 1 : today.year; const due = zonedTime(year, 1, 1, 18, 0, zone); return { dueAt: due > now ? due : zonedTime(year + 1, 1, 1, 18, 0, zone) }; } if (/(?<![\d一二三四五六七八九十百千万亿两几多数半])年内/u.test(text)) return { dueCondition: '年内' }; if (/仕事納め/u.test(text)) return { dueCondition: '仕事納め' }; return { dueCondition: '年明け' }; }
  const yearly = /(?:每年)\s*([\d一二三四五六七八九十两]{1,2})\s*月\s*([\d一二三四五六七八九十两]{1,3})\s*[日号]/u.exec(text);
  if (yearly) { const month = chineseNumber(yearly[1]!);
    const day = chineseNumber(yearly[2]!);
    const clockTime = /(?:^|[^\d])([01]?\d|2[0-3])[:：]([0-5]\d)/u.exec(text);
    const spoken = /(?:上午|早上|下午|晚上|夜里|今晚|今夜)?\s*([\d一二三四五六七八九十两]+)\s*点/u.exec(text);
    let hour = clockTime ? Number(clockTime[1]) : spoken ? chineseNumber(spoken[1]!) : 18;
    const minute = clockTime ? Number(clockTime[2]) : 0;
    const period = /(上午|早上|下午|晚上|夜里|今晚|今夜)/u.exec(text)?.[1];
    if ((period === '下午' || period === '晚上' || period === '夜里' || period === '今晚' || period === '今夜') && hour < 12) hour += 12; if (period === undefined && hour >= 1 && hour <= 6 && !/上午|早上|凌晨/u.test(text)) hour += 12;
    else if ((period === '上午' || period === '早上') && hour === 12) hour = 0;
    for (let offset = 0; offset < 4; offset += 1) { const year = today.year + offset;
      const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const due = zonedTime(year, month, Math.min(day, last), hour, minute, zone);
      if (due > now) return clock(due);
    } }
  const monthly = /(?:每月|每个月)\s*([\d一二三四五六七八九十两]{1,3})\s*[日号]/u.exec(text);
  if (monthly) { const day = chineseNumber(monthly[1]!);
    const clockTime = /(?:^|[^\d])([01]?\d|2[0-3])[:：]([0-5]\d)/u.exec(text);
    const spoken = /(?:上午|早上|下午|晚上|夜里|今晚|今夜)?\s*([\d一二三四五六七八九十两]+)\s*点/u.exec(text);
    let hour = clockTime ? Number(clockTime[1]) : spoken ? chineseNumber(spoken[1]!) : 18;
    const minute = clockTime ? Number(clockTime[2]) : 0;
    const period = /(上午|早上|下午|晚上|夜里|今晚|今夜)/u.exec(text)?.[1];
    if ((period === '下午' || period === '晚上' || period === '夜里' || period === '今晚' || period === '今夜') && hour < 12) hour += 12; if (period === undefined && hour >= 1 && hour <= 6 && !/上午|早上|凌晨/u.test(text)) hour += 12;
    else if ((period === '上午' || period === '早上') && hour === 12) hour = 0;
    for (let offset = 0; offset < 4; offset += 1) { const monthIndex = today.month - 1 + offset;
      const year = today.year + Math.floor(monthIndex / 12);
      const month = (monthIndex % 12) + 1;
      const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const due = zonedTime(year, month, Math.min(day, last), hour, minute, zone);
      if (due > now) return clock(due);
    } }
  if (/下个?月(?:的)?今天|下个?月同日/u.test(text)) { const month = today.month === 12 ? 1 : today.month + 1;
    const year = today.month === 12 ? today.year + 1 : today.year;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const clockTime = /(?:^|[^\d])([01]?\d|2[0-3])[:：]([0-5]\d)/u.exec(text);
    const spoken = /(?:上午|早上|下午|晚上|夜里|今晚|今夜|明早|明晚)?\s*([\d一二三四五六七八九十两]+)\s*点/u.exec(text);
    let hour = clockTime ? Number(clockTime[1]) : spoken ? chineseNumber(spoken[1]!) : 18;
    const minute = clockTime ? Number(clockTime[2]) : 0;
    const period = /(明早|明晚|上午|早上|下午|晚上|夜里|今晚|今夜)/u.exec(text)?.[1];
    if ((period === '下午' || period === '晚上' || period === '夜里' || period === '今晚' || period === '今夜' || period === '明晚') && hour < 12) hour += 12;
    else if ((period === '上午' || period === '早上' || period === '明早') && hour === 12) hour = 0;
    return clock(zonedTime(year, month, Math.min(today.day, last), hour, minute, zone));
  }
  const clockTime = /(?:^|[^\d])([01]?\d|2[0-3])[:：]([0-5]\d)/u.exec(text);
  if (clockTime) { let hour = Number(clockTime[1]);
    const minute = Number(clockTime[2]);
    const period = /(明早|明晚|上午|早上|下午|晚上|夜里|今晚|今夜)/u.exec(text)?.[1];
    if (period === '下午' || period === '晚上' || period === '夜里' || period === '今晚' || period === '今夜' || period === '明晚') { if (hour < 12) hour += 12; } else if (period === undefined && hour >= 1 && hour <= 6 && !/上午|早上|凌晨/u.test(text)) { hour += 12;
    } else if ((period === '上午' || period === '早上' || period === '明早') && hour === 12) { hour = 0;
    }
    const monthDay = /(\d{1,2})月(\d{1,2})[日号]/u.exec(text);
    if (monthDay) { let due = zonedTime(today.year, Number(monthDay[1]), Number(monthDay[2]), hour, minute, zone);
      if (due <= now) due = zonedTime(today.year + 1, Number(monthDay[1]), Number(monthDay[2]), hour, minute, zone);
      return clock(due);
    }
    const anchoredDay = /大后天|后天|明天|明日|明晚|明早|あした|今天|今日|今晚|今夜/u.test(text); const doubleWeek = /下下(?:周|星期|礼拜)([一二三四五六日天])/u.exec(text); if (doubleWeek && !anchoredDay) return clock(localClock(today, 14 - isoWeekday(today.weekday) + isoWeekday(weekdayIndex(doubleWeek[1]!)), hour, zone, minute)); const zhWeek = /下周([一二三四五六日天])/u.exec(text) ?? /(?:周|星期)([一二三四五六日天])/u.exec(text);
    if (zhWeek && !anchoredDay) { const target = weekdayIndex(zhWeek[1]!);
      const days = /下周/u.test(text)
        ? 7 - isoWeekday(today.weekday) + isoWeekday(target)
        : (target - today.weekday + 7) % 7;
      let due = localClock(today, days, hour, zone, minute);
      if (!/这周|本周|下周/u.test(text) && due <= now) due = localClock(today, days + 7, hour, zone, minute);
      return clock(due);
    }
    const jaWeek = /来週.*?([月火水木金土日])曜日/u.exec(text);
    if (jaWeek) return clock(localClock(today, 8 - isoWeekday(today.weekday) + isoWeekday(weekdayIndex(jaWeek[1]!)), hour, zone, minute));
    const jaWeekday = /([月火水木金土日])曜日/u.exec(text);
    if (jaWeekday) { const days = (weekdayIndex(jaWeekday[1]!) - today.weekday + 7) % 7;
      let due = localClock(today, days, hour, zone, minute);
      if (!/今週/u.test(text) && due <= now) due = localClock(today, days + 7, hour, zone, minute);
      return clock(due);
    }
    if (/月底/u.test(text)) { const last = new Date(Date.UTC(today.year, today.month, 0)).getUTCDate();
      return clock(zonedTime(today.year, today.month, last, hour, minute, zone));
    }
    if (/下个?月/u.test(text)) return clock(localClock(today, 30, hour, zone, minute));
    if (/週末/u.test(text)) return clock(localClock(today, (6 - today.weekday + 7) % 7, hour, zone, minute));
    const days = /大后天/u.test(text) ? 3 : /明後日/u.test(text) ? 2 : /后天/u.test(text) ? 2 : /明天|明日|明晚|明早|あした/u.test(text) ? 1 : /今日/u.test(text) ? 0 : 0;
    const due = localClock(today, days, hour, zone, minute);
    if (!/今天|今日|今晚|今夜/u.test(text) && days === 0 && due <= now) return clock(localClock(today, 1, hour, zone, minute));
    return clock(due);
  }
  let match = /([\d一二三四五六七八九十两]+)\s*(天|日)(?:之?后|之内|以内)/u.exec(text);
  if (match) return clock(now + chineseNumber(match[1]!) * DAY_MS);
  match = /([\d一二三四五六七八九十两]+)\s*(小时|钟头)(?:之?后|之内|以内)/u.exec(text);
  if (match) return clock(now + chineseNumber(match[1]!) * HOUR_MS);
  match = /([\d一二三四五六七八九十两]+)\s*(周|星期)(?:之?后|之内|以内)/u.exec(text);
  if (match) return clock(now + chineseNumber(match[1]!) * 7 * DAY_MS);
  match = /([\d一二三四五六七八九十两]+)\s*个?月(?:之?后|之内|以内)/u.exec(text);
  if (match) return clock(now + chineseNumber(match[1]!) * 30 * DAY_MS);
  match = /(\d{4})-(\d{2})-(\d{2})/u.exec(text);
  if (match) return clock(zonedTime(Number(match[1]), Number(match[2]), Number(match[3]), 18, 0, zone));
  match = /来週.*?([月火水木金土日])曜日/u.exec(text);
  if (match) return at(8 - isoWeekday(today.weekday) + isoWeekday(weekdayIndex(match[1]!)) - 1);
  match = /([月火水木金土日])曜日/u.exec(text);
  if (match) { const days = (weekdayIndex(match[1]!) - today.weekday + 7) % 7;
    let due = at(days).dueAt;
    if (!/今週/u.test(text) && due <= now) due = at(days + 7).dueAt;
    return clock(due);
  }
  if (/明後日/u.test(text)) return at(2);
  if (/明日|あした/u.test(text)) return at(1);
  if (/今晩|今夜/u.test(text)) return at(0, 22);
  if (/今日|きょう/u.test(text)) return clock(now + 8 * HOUR_MS);
  if (/来週/u.test(text)) return clock(now + 7 * DAY_MS);
  if (/来月/u.test(text)) return clock(now + 30 * DAY_MS);
  if (/週末/u.test(text)) return at((6 - today.weekday + 7) % 7);
  match = /([\d一二三四五六七八九十]+)\s*日後/u.exec(text);
  if (match) return clock(now + chineseNumber(match[1]!) * DAY_MS);
  match = /([\d一二三四五六七八九十]+)\s*週間後/u.exec(text);
  if (match) return clock(now + chineseNumber(match[1]!) * 7 * DAY_MS);
  const timeOfDay = /(明早|明晚|上午|早上|下午|晚上|夜里|今晚|今夜)?\s*([\d一二三四五六七八九十两]+)\s*点/u.exec(text);
  if (timeOfDay) { let hour = chineseNumber(timeOfDay[2]!);
    const period = timeOfDay[1];
    if (period === '下午' || period === '晚上' || period === '夜里' || period === '今晚' || period === '今夜' || period === '明晚') { if (hour < 12) hour += 12; } else if (period === undefined && hour >= 1 && hour <= 6 && !/上午|早上|凌晨/u.test(text)) { hour += 12;
    } else if ((period === '上午' || period === '早上' || period === '明早') && hour === 12) { hour = 0;
    }
    const minute = /(?:点|時)\s*(?:半|30分)/u.test(text) ? 30 : 0;
    if (/(?:每天|每日|每早|每晚)/u.test(text)) { let due = at(0, hour, minute).dueAt;
      if (due <= now) due = at(1, hour, minute).dueAt;
      return clock(due);
    }
    const weekday = /(?:周|星期)([一二三四五六日天])/u.exec(text); const anchoredDay = /大后天|后天|明天|明日|明晚|明早|あした|今天|今日|今晚|今夜/u.test(text); const doubleWeek = /下下(?:周|星期|礼拜)([一二三四五六日天])/u.exec(text); if (doubleWeek && !anchoredDay) return clock(localClock(today, 14 - isoWeekday(today.weekday) + isoWeekday(weekdayIndex(doubleWeek[1]!)), hour, zone, minute));
    if (weekday && !anchoredDay) { const target = weekdayIndex(weekday[1]!);
      const days = /下周/u.test(text)
        ? 7 - isoWeekday(today.weekday) + isoWeekday(target)
        : (target - today.weekday + 7) % 7;
      let due = at(days, hour, minute).dueAt;
      if (!/这周|本周|下周/u.test(text) && due <= now) due = at(days + 7, hour, minute).dueAt;
      return clock(due);
    }
    const days = /大后天/u.test(text) ? 3 : /后天/u.test(text) ? 2 : /明天|明日|明晚|明早|あした/u.test(text) ? 1 : 0;
    let due = at(days, hour, minute).dueAt;
    const explicitToday = /今天|今日/u.test(text);
    if (!explicitToday && days === 0 && due <= now) due = at(1, hour, minute).dueAt;
    return clock(due);
  }
  if (/大后天/u.test(text)) return at(3); if (/后天/u.test(text)) return at(2);
  if (/明早|明晚/u.test(text)) return at(1, /明早/u.test(text) ? 8 : 20);
  if (/明天/u.test(text)) return at(1);
  if (/今晚/u.test(text)) return at(0, 22);
  if (/今天/u.test(text)) return clock(now + 8 * HOUR_MS); match = /下下(?:周|星期|礼拜)([一二三四五六日天])/u.exec(text); if (match) return at(14 - isoWeekday(today.weekday) + isoWeekday(weekdayIndex(match[1]!))); match = /下周([一二三四五六日天])/u.exec(text);
  if (match) return at(8 - isoWeekday(today.weekday) + isoWeekday(weekdayIndex(match[1]!)) - 1);
  match = /(?:周|星期)([一二三四五六日天])/u.exec(text);
  if (match) { const days = (weekdayIndex(match[1]!) - today.weekday + 7) % 7;
    let due = at(days).dueAt;
    if (!/这周|本周/u.test(text) && due <= now) due = at(days + 7).dueAt;
    return clock(due);
  }
  if (/下周/u.test(text)) return clock(now + 7 * DAY_MS);
  if (/这周|本周/u.test(text)) { const end = at(7 - isoWeekday(today.weekday)).dueAt;
    return clock(end > now ? end : now + DAY_MS);
  }
  if (/月底/u.test(text)) { const last = new Date(Date.UTC(today.year, today.month, 0)).getUTCDate();
    return clock(zonedTime(today.year, today.month, last, 18, 0, zone));
  }
  if (/下个?月/u.test(text)) return clock(now + 30 * DAY_MS);
  match = /(\d{1,2})月(\d{1,2})[日号]/u.exec(text);
  if (match) { let due = zonedTime(today.year, Number(match[1]), Number(match[2]), 18, 0, zone);
    if (due <= now) due = zonedTime(today.year + 1, Number(match[1]), Number(match[2]), 18, 0, zone);
    return clock(due);
  }
  if (/稍后|晚点|回头|等会|一会儿|马上|尽快|soon|later/u.test(text)) return clock(now + COMMITMENT_SOFT_DUE_MS);
  if (/tomorrow/u.test(text)) return at(1);
  if (/tonight|today/u.test(text)) return /tonight/u.test(text) ? at(0, 22) : clock(now + 8 * HOUR_MS);
  if (/next\s+week/u.test(text)) return clock(now + 7 * DAY_MS);
  if (/next\s+month/u.test(text)) return clock(now + 30 * DAY_MS);
  match = /\bnext\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(text);
  if (match) { const names = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const target = names.indexOf(match[1]!.toLowerCase());
    const days = (target - today.weekday + 7) % 7;
    let due = at(days).dueAt;
    if (due <= now) due = at(days + 7).dueAt;
    return clock(due);
  }
  match = /(?:by|before|on)\s+(?:next\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(text);
  if (match) { const names = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const target = names.indexOf(match[1]!.toLowerCase());
    const days = (target - today.weekday + 7) % 7;
    let due = at(days).dueAt;
    if (due <= now) due = at(days + 7).dueAt;
    return clock(due);
  }
  match = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(text);
  if (match) { const names = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const target = names.indexOf(match[1]!.toLowerCase());
    const days = (target - today.weekday + 7) % 7;
    let due = at(days).dueAt;
    if (due <= now) due = at(days + 7).dueAt;
    return clock(due);
  }
  return {};
}
function contentOf(clause: string): string { return clause
    .replace(/[，,]\s*另外\s*以后.*$/u, '')
    .replace(/[，,]\s*(?!(?:上午|下午|中午|晚上|周末|明早|明晚|今晚|明天|今天|后天|大后天|这周|本周|下周|下个月|月底|周[一二三四五六日天]|星期[一二三四五六日天]|稍后|马上|回头|以后|预算|合同|物料|会场|现场|财务|设计|文案|流程|细节|具体|执行))[\p{Script=Han}]{2,4}\s*负责.*$/u, '')
    .replace(/^\s*(?:(?:请|麻烦)?\s*(?:帮我|帮忙|请你|麻烦你)\s*)?(?:记得|记一下|记下|记着|记住|记录一下)\s*[：:，,]?\s*/u, '')
    .replace(/^(好的|嗯|行|可以|那)[，,、\s]*/u, '')
    .replace(/[，,、\s]+$/u, '')
    .trim();
}
export function recognizeCommitments(input: { text: string;
  role: MemoryEventRole;
  occurredAt: number;
  timeZone?: string;
}): CommitmentSignal[] { const out: CommitmentSignal[] = [];
  const text = normalizeAsrText(input.text);
  const roleOwner = ownerFor(input.role); if (/改到/u.test(text) && /(?:只这一次|就这一次|那一次)/u.test(text)) return out;
  if (roleOwner === 'user' && /(?:不用|不要|别|无需)(?:再)?提醒(?:我)?\s*[。！!]?$/u.test(text.trim()) && !/(?:太早|提前|早了)/u.test(input.text)) return out; if (roleOwner === 'user' && /(?:膝盖|腿|脚|身体|年糕|猫)[^。！？!?]*(?:没事|没问题|正常|还好|不错)/u.test(text) && !/(?:提醒我|帮我记|记一下|记下|记着|记住)/u.test(input.text)) return out;
  const clauseSources = clauseSourcesOf(text);
  const clauses = clauseSources.map((source) => source.clause);
  let inheritedDay: string | undefined;
  let inheritedDaySentenceIndex = -1;
  let inheritedCondition: string | undefined;
  let inheritedConditionSentenceIndex = -1;
  let lastSignalIndex = -1;
  let lastSignalClause = -1;
  for (let index = 0; index < clauses.length; index += 1) { const clause = clauses[index]!;
    const sentenceIndex = clauseSources[index]!.sentenceIndex;
    const priorCondition = inheritedCondition;
    const priorConditionSentenceIndex = inheritedConditionSentenceIndex;
    inheritedCondition = undefined;
    inheritedConditionSentenceIndex = -1;
    const prose = proseOf(clause);
    const previous = index > 0 ? clauses[index - 1]! : '';
    const merged = SUBJECTLESS_TIME.test(prose) && previous !== '' && !FUTURE.test(proseOf(previous)) && /\d/u.test(previous);
    const content = merged ? `${contentOf(previous)}，${contentOf(clause)}` : contentOf(clause);
    const ownDate = /(大后天|后天|明天|明早|明晚|今天|今晚|下周|这周|本周|周[一二三四五六日天]|星期[一二三四五六日天]|下个?月|月底|每天|每日|每周|每月|每年)/u.exec(prose)?.[1];
    const ownDay = /(大后天|后天|明天|明早|明晚|今天|今晚)/u.exec(prose)?.[1];
    if (ownDay && roleOwner !== 'agent') { inheritedDay = ownDay; inheritedDaySentenceIndex = sentenceIndex; }
    const dueText = roleOwner === 'agent' ? prose : inheritedDay && !ownDate ? `${inheritedDay}${prose}` : prose;
    if (CORRECTION.test(prose)) continue;
    if (completedStatement(prose)) continue;
    const recordRequest = roleOwner === 'user' && /^\s*(?:(?:请|麻烦)?\s*(?:帮我|帮忙|请你|麻烦你)\s*)?(?:记得|记一下|记下|记着|记住|记录一下)\s*[：:，,]?/u.test(prose);
    const screened = recordRequest
      ? prose.replace(/^\s*(?:(?:请|麻烦)?\s*(?:帮我|帮忙|请你|麻烦你)\s*)?(?:记得|记一下|记下|记着|记住|记录一下)\s*[：:，,]?\s*/u, '')
      : prose;
    const clauseCondition = CONDITION.exec(dueText)?.[0];
    const conditionRemainder = clauseCondition === undefined ? 'x' : prose.replace(CONDITION, '').replace(TIME_HEAD, '').replace(/[我你您咱\s，,、等到]|明天|今天|后天|大后天|今晚|明早|明晚|上午|下午|晚上|早上|本周|这周|下周|月底|下个月/gu, '');
    const conditionOnly = clauseCondition !== undefined && /(?:后|以后|之后|的话)\s*$/u.test(prose) && conditionRemainder === '';
    if (conditionOnly && !HYPOTHETICAL.test(prose) && index < clauses.length - 1) { inheritedCondition = clauseCondition; inheritedConditionSentenceIndex = sentenceIndex; continue; }
    if (isRefused(screened) || (HYPOTHETICAL.test(screened) && !(roleOwner === 'user' && hypotheticalCondition(prose)))) continue;
    const effectiveCondition = (roleOwner === 'user' ? hypotheticalCondition(prose) : undefined) ?? (priorCondition && !CONDITION.test(dueText) ? priorCondition : undefined);
    const explicitFuture = /(?:明天|后天|下周|这周|本月|月底|下个月|今晚|明早|稍后|马上|待会|(?:这|本|下)(?:周|星期|礼拜)|\d{1,2}[:：]\d{2}|[一二三四五六七八九十两\d]{1,3}\s*点|上午|下午|早上|晚上)/u.test(prose); const pastMatch = /(?:整理|列|盘|订|收|核|清|做|写|交|发|寄|送|买|查|打|回|处理|改|修|看|读)(?:了|过)(?:一|下|完|好)?/u.exec(prose); const futureBefore = /(?:明天|后天|大后天|下周|下个月|月底|明早|明晚|稍后|马上|待会)/u.exec(prose); const priorModal = pastMatch !== null && /(?:(?:要|会|得)\s*(?:把|被|尽快|马上|先|再|赶紧|及时|发|回|交|提交|送|寄|转|做|弄|处理|安排|确认|联系|上传|准备|签|订|约|问|查|修|改|写|跑|打|完成|跟进|催|提醒|通知|告诉|更新|还|补|整理|放|接|看|取|拿|见|复查|体检|陪|带|办|去|来|给)|打算|准备|计划|答应|承诺|记得|提醒我|记着)/u.test(prose.slice(0, pastMatch.index)); const modalAfter = /(?:(?:要|会|得)\s*(?:把|被|尽快|马上|先|再|赶紧|及时|发|回|交|提交|送|寄|转|做|弄|处理|安排|确认|联系|上传|准备|签|订|约|问|查|修|改|写|跑|打|完成|跟进|催|提醒|通知|告诉|更新|还|补|整理|放|接|看|取|拿|见|复查|体检|陪|带|办|去|来|给)|打算|准备|计划|答应|承诺|记得|提醒我|记着)/u.test(prose); const futureObjectModal = /(?:明天|后天|大后天|下周|下个月|月底|明早|明晚|稍后|马上|待会)[^。；;]{0,8}(?:(?:要|会|得)\s*(?:把|被|尽快|马上|先|再|赶紧|及时|发|回|交|提交|送|寄|转|做|弄|处理|安排|确认|联系|上传|准备|签|订|约|问|查|修|改|写|跑|打|完成|跟进|催|提醒|通知|告诉|更新|还|补|整理|放|接|看|取|拿|见|复查|体检|陪|带|办|去|来|给)|打算|准备|计划)/u.test(prose); const pastActionStatement = pastMatch !== null && !(futureBefore && futureBefore.index <= pastMatch.index) && !priorModal && (!modalAfter || futureObjectModal); const pastInvitationNarration = /(?:请|邀)了[^。；;，,]{1,24}?(?:来|去)?(?:做|分享|示范|讲|教|帮忙)/u.test(prose) && !/(?:明天|后天|大后天|下周|下个月|月底|明早|明晚|稍后|马上|待会|今天|今晚|这周|本周|周[一二三四五六日天]|星期[一二三四五六日天])/u.test(prose);
    const explicitPast = /(?:上周|上星期|上礼拜|先週|先々週|昨天|前天|一昨日|去年|昨年|刚才|刚刚|那天|那次|当时|小时候)/u.test(prose) && !/(?:明天|后天|下周|这周|本月|月底|下个月|今晚|明早|稍后|马上|待会|(?:这|本|下)(?:周|星期|礼拜))/u.test(prose) && !/(?:打算|准备|计划|决定|安排|需要|必须|应该|将会|将要|提醒我|记得|答应|约(?:好)?|负责|要去|要交|要做|要发|要写|要寄|要整理|要见|要开|得去|得交|得做|得发|得写|得寄|得整理|会去|会交|会做|会发|会写|会寄|会整理|会开)/u.test(prose);
    const ambiguousWeekday = !explicitFuture && /(?:(?:我|咱).{0,6}(?:周|星期)[一二三四五六日天].{0,10}在|(?:周|星期)[一二三四五六日天].{0,12}我在)/u.test(prose) && !/(?:(?:这|本|下)(?:周|星期|礼拜)|下周|月底|下个月|明天|后天|今晚|明早|打算|准备|计划|决定|安排|需要|必须|应该|提醒我|记得|答应|约|负责|要去|要在|要交|要做|要发|要写|要寄|要整理|要见|要开|得去|得在|得交|得做|得发|得写|得寄|得整理|会去|会在|会交|会做|会发|会写|会寄|会整理|会开|将在|去)/u.test(prose);
    if (roleOwner === 'user' && !recordRequest && (explicitPast || habitualStatement(prose) || ambiguousWeekday || pastActionStatement || pastInvitationNarration || (/(?:后来|最终|最后|结果|已经|刚才|刚刚)[^。！？]{0,30}(?:了|过)(?:[。！？]|$)/u.test(prose) && !/(?:明天|后天|大后天|下周|下个月|月底|明早|明晚|稍后|马上|待会)/u.test(prose)) || /(?:还是|仍然|照样|继续)(?:要|得|需要)?(?:做|进行|保留|执行)(?:的)?[。.!！]?$|(?:不是|并不是|并非).{0,8}(?:不用了|取消|不做了|算了)|(?:改到|改成|调到|改为|换到)[^。；;]{0,16}了[。.!！]?$/u.test(prose))) continue;
    const lead = /提前\s*(半|[\d一二三四五六七八九十两]+)\s*个?\s*(小时|分钟|分)(?:提醒|叫我|通知)/u.exec(prose);
    const emit = (signal: CommitmentSignal): void => { signalSources.set(signal, merged && index > 0 ? [clauseSources[index - 1]!, clauseSources[index]!] : [clauseSources[index]!]); signalEligibility.set(signal, !eligibilityFailure(prose, signal.owner, signal.dueCondition)); signalCrossSentence.set(signal, { due: roleOwner === 'user' && !ownDate && Boolean(inheritedDay) && inheritedDaySentenceIndex !== sentenceIndex, condition: Boolean(priorCondition && priorConditionSentenceIndex !== sentenceIndex && effectiveCondition === priorCondition) }); out.push(signal); lastSignalIndex = out.length - 1; lastSignalClause = index; }; if (roleOwner === 'user' && /^(?:剩下的|剩余的|余下的|其余)/u.test(prose) && (ACTION.test(prose) || /付|报/u.test(prose)) && remainderUserOwned(prose)) { const due = parseCommitmentDue(dueText, input.occurredAt, input.timeZone); emit({ owner: 'user', content, ...(due.dueAt !== undefined ? { dueAt: due.dueAt } : {}), ...(due.dueCondition ? { dueCondition: due.dueCondition } : {}), confidence: due.dueCondition ? 'tentative' : 'explicit' }); continue; } if (roleOwner === 'user' && /^(?:剩下的|剩余的|余下的|其余)/u.test(prose)) continue; if (recordRequest && roleOwner === 'user') { const rr = parseCommitmentDue(dueText, input.occurredAt, input.timeZone); if (rr.dueAt !== undefined && rr.dueAt > input.occurredAt) { emit({ owner: 'user', content, dueAt: rr.dueAt, confidence: 'explicit' }); continue; } }
    if (!(/(?:去年|昨年|一昨年|前年|行った|見た|観た|食べた|飲んだ|過ごした|手伝った|帰った|終わった|楽しかった)/u.test(prose) && !FUTURE.test(prose)) && roleOwner === 'user' && /大晦日|元旦|春节|(?<![\d一二三四五六七八九十百千万亿两几多数半])年内|年明け|仕事納め|来年早々/u.test(prose) && (ACTION.test(prose) || /大晦日|元旦|春节|仕事納め|年明け/u.test(prose))) { const due = parseCommitmentDue(dueText, input.occurredAt, input.timeZone); emit({ owner: 'user', content, dueAt: /(?:元旦|春节|新年|年[初中底])[^。；，,]*?(?:后|前)?(?:第一个|首个|头一个)?工作日|元旦后|春节前|年前弄完|年底前/u.test(prose) ? undefined : due.dueAt, dueCondition: /(?:元旦|春节|新年|年[初中底])[^。；，,]*?(?:后|前)?(?:第一个|首个|头一个)?工作日|元旦后|春节前|年前弄完|年底前/u.test(prose) ? 'holiday-relative' : due.dueCondition, confidence: /(?:元旦|春节|新年|年[初中底])[^。；，,]*?(?:后|前)?(?:第一个|首个|头一个)?工作日|元旦后|春节前|年前弄完|年底前/u.test(prose) || due.dueAt === undefined ? 'tentative' : 'explicit' }); continue; }
    if (roleOwner === 'user' && lead && previous) { const previousOwn = /(大后天|后天|明天|今天|下周|这周|本周|周[一二三四五六日天]|星期[一二三四五六日天]|下个?月|月底|每天|每日|每周|每月|每年)/u.exec(previous)?.[1];
      const previousDue = parseCommitmentDue(previousOwn === undefined && inheritedDay ? `${inheritedDay}${previous}` : previous, input.occurredAt, input.timeZone).dueAt;
      if (previousDue !== undefined || out[lastSignalIndex] !== undefined) { const amount = lead[1] === '半' ? 30 : chineseNumber(lead[1]!);
        const offset = lead[1] === '半' ? 30 * 60_000 : /小时/u.test(lead[2]!) ? amount * 3_600_000 : amount * 60_000;
        emit({ owner: 'user', content, ...(out[lastSignalIndex]?.dueAt === undefined ? {} : { dueAt: previousDue! - offset }), confidence: 'explicit', relativeMinutes: true, ...(lastSignalClause === index - 1 ? { leadFor: lastSignalIndex } : {}), leadMs: offset });
      }
      continue;
    }
    if (roleOwner === 'user' && !recordRequest && (/^\s*(?:请|麻烦)?\s*(?:帮我(?!妈|爸|哥|姐|弟|妹|朋友|同事|家|孩子|儿子|女儿|他|她|老婆|老公|爷爷|奶奶|外公|外婆|同学|老师|领导|亲戚|家人|媳妇|爱人|女友|男友|我的|我)|帮忙|请你|麻烦你)/u.test(prose) || /^(?:这周|本周|今天|明天|后天|下周|周[一二三四五六日天]).{0,12}(?:帮我(?!妈|爸|哥|姐|弟|妹|朋友|同事|家|孩子|儿子|女儿|他|她|老婆|老公|爷爷|奶奶|外公|外婆|同学|老师|领导|亲戚|家人|媳妇|爱人|女友|男友|我的|我)|帮忙|请你|麻烦你)/u.test(prose))) continue;
    if (roleOwner === 'user' && /^(?:[\p{Script=Han}]{1,4}费|快递|报告|账单|房租|水电费|煤气费)(?:已经|已|都|也)?(?:交了|付了|到了|送过来|送来了|收到|扣了)(?:[。！!]?$)/u.test(prose.replace(TIME_HEAD, '').trim())) continue;
    const subjectView = prose.replace(TIME_HEAD, '').replace(RELATIVE_HEAD, '').trim();
    if (roleOwner === 'user' && PRONOUN_SUBJECT.test(subjectView)) { const due = parseCommitmentDue(dueText, input.occurredAt, input.timeZone);
      if (ACTION.test(prose) && (due.dueAt !== undefined || due.dueCondition)) { emit({ owner: 'third-party', content, dueAt: due.dueAt, dueCondition: due.dueCondition, confidence: 'tentative', });
      }
      continue;
    }
    if (roleOwner === 'user' && explicitOtherSubject(prose)) { const due = parseCommitmentDue(dueText, input.occurredAt, input.timeZone);
      if (due.dueAt !== undefined || due.dueCondition) { emit({ owner: 'third-party', content, dueAt: due.dueAt, dueCondition: due.dueCondition, confidence: 'tentative', });
      }
      continue;
    }
    if (roleOwner === 'agent' && /(?:了|过)(?:一遍|一下|完了)?[：:。！？!?]?\s*$/u.test(prose) && !/(?:会|将|打算|准备|明天|下周|回头|稍后|今晚|今夜|明早|明晚|本周|这周|月底|下个月|周[一二三四五六日天]|星期[一二三四五六日天]|待会|一会儿|马上|(?:^|[，,\s])我要)/u.test(prose)) continue;
    if (roleOwner === 'agent' && (!/(?:大后天|后天|明天|今天|今晚|明早|明晚|下周|这周|本周|周[一二三四五六日天]|星期[一二三四五六日天]|月底|下个月|上午|下午|中午|晚上|早上|凌晨|\d{1,2}[:：]\d{2}|[一二三四五六七八九十两\d]{1,3}\s*点|到时候)/u.test(prose) || META_EXPLANATION.test(prose) || AMBIGUITY_ASIDE.test(prose) || AGENT_LISTEN_OFFER.test(prose) || /(?:到点了|下回说话|通知渠道|只会在[^。]{0,16}出现|^(?:比如|例如)|(?:你)?告诉我[^。]{0,12}就行|可(?:以)?告诉我|(?:还|都|一直)?记着(?:[（(]|$)|记得(?:这件事|这事)(?:[。！？!?]|$)|已(?:经)?记下(?:了)?(?:这件事|这个|该承诺)|记下了(?:这件事|这个)?|我记着)/u.test(prose))) continue;
    if (roleOwner === 'user' && THIRD_PARTY.test(prose) && THIRD_PARTY_RECIPIENT.test(prose) && (FUTURE.test(prose) || CONDITION.test(prose))) { const due = parseCommitmentDue(dueText, input.occurredAt, input.timeZone);
      emit({ owner: 'third-party', content, dueAt: due.dueAt, dueCondition: due.dueCondition, confidence: 'tentative', });
      continue;
    }
    const jointNoDate = /(?:^|[，,])\s*(?:我|我们)?\s*(?:和|跟|与)\s*[\p{Script=Han}]{1,4}(?:、[\p{Script=Han}]{1,4})*\s*(?:一起|共同)?\s*(?:交|做|参加|完成|去)/u.test(prose); if (roleOwner === 'user' && jointNoDate && ACTION.test(prose) && !THIRD_PARTY.test(prose)) { const due = parseCommitmentDue(dueText, input.occurredAt, input.timeZone); if (due.dueAt === undefined && due.dueCondition === undefined) { emit({ owner: 'user', content, dueAt: undefined, confidence: 'tentative' }); continue; } }
    const subjectDroppedJapanese = roleOwner === 'user' && JA_FUTURE.test(prose) && JA_ACTION.test(prose);
    const subjectDroppedChinese = roleOwner === 'user' && ((SUBJECTLESS_TIME.test(screened) && FUTURE.test(screened) && ACTION.test(screened)) || (/^(?:昨天|前天|上周|昨晚|刚才|刚刚)\s*(?:我)?(?:答应|说好|约好|承诺|讲好)/u.test(prose) && FUTURE.test(prose) && ACTION.test(prose)) || (/^(?:又|还|也|再)\s*(?:答应|承诺|说好|约好|讲好)/u.test(prose) && FUTURE.test(prose) && ACTION.test(prose)) || (RELATIVE_DURATION.test(prose) && ACTION.test(prose)) || (/^(?:每|每个)(?:周|星期|天|日|月|年)/u.test(prose) && ACTION.test(prose)));
    const firstPerson = FIRST_PERSON.test(prose) || FIRST_PERSON_PLURAL.test(prose) || FIRST_PERSON_ENGLISH.test(prose) || subjectDroppedJapanese || subjectDroppedChinese;
    if (roleOwner === 'agent' && AGENT_RECEIVES_ACTION.test(prose)) continue;
    if (firstPerson && (FUTURE.test(prose) || CONDITION.test(prose) || RELATIVE_DURATION.test(prose) || Boolean(effectiveCondition)) && ACTION.test(prose)) { const due = parseCommitmentDue(effectiveCondition ? `${effectiveCondition} ${dueText}` : dueText, input.occurredAt, input.timeZone);
      emit({ owner: roleOwner, content, dueAt: due.dueAt, dueCondition: due.dueCondition, confidence: due.dueCondition ? 'tentative' : 'explicit', ...(/(?:每周|每星期|每个星期|每礼拜)/u.test(prose) ? { recurrenceDays: 7 } : (/(?:每天|每日|每早|每晚)/u.test(prose) ? { recurrenceDays: 1 } : (/(?:每月|每个月)/u.test(prose) ? { recurrenceMonths: 1, recurrenceDay: chineseNumber(/(?:每月|每个月)\s*([\d一二三四五六七八九十两]{1,3})\s*[日号]/u.exec(prose)?.[1] ?? '1') } : (/(?:每年)/u.test(prose) ? { recurrenceYears: 1, recurrenceMonth: chineseNumber(/(?:每年)\s*([\d一二三四五六七八九十两]{1,2})\s*月/u.exec(prose)?.[1] ?? '1'), recurrenceDay: chineseNumber(/(?:每年)\s*[\d一二三四五六七八九十两]{1,2}\s*月\s*([\d一二三四五六七八九十两]{1,3})\s*[日号]/u.exec(prose)?.[1] ?? '1') } : {})))), ...(RELATIVE_DURATION.test(prose) ? { relativeMinutes: true } : {}), });
    } }
  let cursor = 0;
  for (const signal of out) { const at = text.indexOf(signal.content, cursor); if (at >= 0) cursor = at + signal.content.length; signal.recipient ??= recipientOf(signal.content, at < 0 ? '' : leadBefore(text, at), signal.owner); }
  const historicallyFiltered = out.filter((signal) => !/^(?:(?:明天|今天|后天|下周|这周|回头|以后|改天|待会|稍后|晚点|等会)\s*)?(?:继续|再说|再聊|再弄|再看|看看|处理|弄|做|写|说)\s*(?:吧|啊|了)?$/u.test(signal.content.trim()) && !(/(?:提醒我|记着|记一下|记下|记住|帮我记)/u.test(signal.content) && signal.owner === 'user' && signal.dueAt !== undefined && /(?:下周|这周|本周|周[一二三四五六日天]|星期[一二三四五六日天])/u.test(signal.content) && !/(?:\d{1,2}\s*[:：]\s*\d{2}|[一二三四五六七八九十两\d]+\s*点|分钟|小时|上午|下午|早上|中午|晚上|凌晨)/u.test(signal.content)) && !/(?:后|之后|完(?:了)?|完成|结束)(?:会)?\s*(?:告诉你|跟你说|和你说|同你说|通知你|说一声|讲一声|告诉你一声|跟你讲|汇报|回报)/u.test(signal.content));
  historicallyFiltered.forEach((signal, index) => signalSlots.set(signal, index));
  return historicallyFiltered.filter((signal) => signalEligibility.get(signal) !== false);
}
function compactCommitmentText(value: string): string { return value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); }
export function commitmentEvidenceKey(value: string): string { return compactCommitmentText(normalizeAsrText(value)); }
export function sourceExplicitUndertaking(input: { text: string; role: MemoryEventRole; owner: CommitmentOwner; content: string; }): boolean {
  const normalized = normalizeAsrText(input.text);
  const compactContent = compactCommitmentText(normalizeAsrText(input.content));
  if (!compactContent) return false;
  const containing = clauseSourcesOf(normalized).filter((source) => compactCommitmentText(source.clause).includes(compactContent));
  if (containing.length !== 1) return false;
  const prose = proseOf(containing[0]!.clause);
  const roleOwner = ownerFor(input.role);
  if (input.owner === 'user' && roleOwner !== 'user') return false;
  if (input.owner === 'agent' && roleOwner !== 'agent') return false;
  if (!EXPLICIT_UNDERTAKING.test(prose) || eligibilityFailure(prose, input.owner)) return false;
  if (input.owner === 'third-party') return new RegExp(`^(?:${THIRD_PARTY.source})`, 'iu').test(prose) || explicitOtherSubject(prose);
  return FIRST_PERSON.test(prose) || FIRST_PERSON_PLURAL.test(prose) || FIRST_PERSON_ENGLISH.test(prose);
}
export function commitmentSignalWithIndependentDue(signal: CommitmentSignal, occurredAt: number, timeZone?: string): CommitmentSignal {
  const cross = signalCrossSentence.get(signal);
  if (!cross || (!cross.due && !cross.condition)) return signal;
  const sources = signalSources.get(signal) ?? [];
  if (sources.length === 0) return signal;
  const factSentenceIndex = Math.max(...sources.map((source) => source.sentenceIndex));
  const ownText = sources.filter((source) => source.sentenceIndex === factSentenceIndex).map((source) => proseOf(source.clause)).join('，');
  const ownDue = parseCommitmentDue(ownText, occurredAt, timeZone);
  const clone: CommitmentSignal = { ...signal };
  if (cross.due) {
    if (ownDue.dueAt !== undefined) clone.dueAt = ownDue.dueAt; else delete clone.dueAt;
  }
  if (cross.condition) {
    if (ownDue.dueCondition) clone.dueCondition = ownDue.dueCondition; else delete clone.dueCondition;
  }
  signalSources.set(clone, sources);
  const slot = signalSlots.get(signal);
  if (slot !== undefined) signalSlots.set(clone, slot);
  const eligibility = signalEligibility.get(signal);
  if (eligibility !== undefined) signalEligibility.set(clone, eligibility);
  signalCrossSentence.set(clone, { due: false, condition: false });
  return clone;
}
export function sourceBackedCommitments(input: { text: string; role: MemoryEventRole; occurredAt: number; timeZone?: string; owner?: CommitmentOwner; content?: string; }): CommitmentSignal[] {
  const ownerFiltered = recognizeCommitments(input).filter((signal) => !input.owner || signal.owner === input.owner).map((signal) => commitmentSignalWithIndependentDue(signal, input.occurredAt, input.timeZone));
  if (input.content === undefined) return ownerFiltered;
  const content = compactCommitmentText(normalizeAsrText(input.content));
  if (!content) return [];
  const matched = ownerFiltered.filter((signal) => {
    const sources = signalSources.get(signal) ?? [];
    if (sources.length === 0) return false;
    const own = compactCommitmentText(normalizeAsrText(sources.map((source) => source.clause).join('，')));
    return own.includes(content);
  });
  if (matched.length === 1) return matched;
  if (matched.length > 1) return [];
  const fallbackOwner = input.owner ?? ownerFor(input.role);
  if (sourceExplicitUndertaking({ text: input.text, role: input.role, owner: fallbackOwner, content: input.content })) {
    const fallbackContent = input.content.trim();
    const contentIndex = input.text.indexOf(fallbackContent);
    const fallbackLead = contentIndex >= 0 ? leadBefore(input.text, contentIndex) : '';
    const fallbackRecipient = recipientOf(fallbackContent, fallbackLead, fallbackOwner) ?? (fallbackLead ? recipientOf(`${fallbackLead}，${fallbackContent}`, '', fallbackOwner) : undefined);
    return [{ owner: fallbackOwner, content: fallbackContent, ...(fallbackRecipient ? { recipient: fallbackRecipient } : {}), confidence: 'explicit' }];
  }
  return [];
}
export function recognizeCommitment(input: { text: string;
  role: MemoryEventRole;
  occurredAt: number;
}): CommitmentSignal | null { return recognizeCommitments(input)[0] ?? null;
}
export type CompletionEvidenceKind = 'completed' | 'ambiguous';
export function cancellationEvidence(text: string): boolean {
  if (isQuestion(text)) return false;
  const value = text.replace(/不得不\s*(?:放弃|取消|作废|算了)/gu, '取消').replace(/(?:不会|不能|不要|没有|不再|不|没|未|别|勿)(?:再|会|要|能|去)?\s*(?:放弃|取消|作废|算了)/gu, '');
  return /(?:取消|不做了|不用(?:[^，。；;！？!?]{1,6})?了|不进行了|停办|不开了|算了(?!算|半天|账)|作废|拉倒|放弃|不(?:去|弄|办|退|寄|发|写|买|查|打|交|送)了|キャンセルした|キャンセルします|やめた|やめます|取り消した|取り消します|不要になった|中止した|中止します|しなくていい|やっぱりやめ)/u.test(value);
}
export function completionEvidence(text: string): CompletionEvidenceKind | null { if (isQuestion(text)) return null; if (cancellationEvidence(text) && !/(?:已经|早就|刚刚|刚|终于)/u.test(text)) return null;
  const ambiguous = /(应该|好像|似乎|可能|大概|也许|不确定|记不清).{0,12}(发|回|交|提交|做完|弄完|搞定|完成|处理|办|整理(?:好|完|了)?|续|签|订|送|寄)|(发|回|交|提交|完成|处理|办|整理(?:好|完|了)?|续|签|订|送|寄)(过|了吧)|\b(should\s+have|might\s+have|probably)\b/iu;
  if (ambiguous.test(text)) return 'ambiguous';
  if (/(?:一半|一部分|几成)[^，。；;]{0,8}(?:交|发|做|写|弄|寄|处理|完成|整理)|(?:交|发|做|写|弄|寄|处理|完成|整理)(?:了)?[^，。；;]{0,4}(?:一半|一部分|几成)/u.test(text)) return 'ambiguous'; if (/整理(?:好|完)了[。.!！\s]*$/u.test(text) && !/(?:明天|后天|大后天|下周|下星期|下个月|回头|稍后|晚点|等会|等一下|待会|一会儿|过会儿|马上|如果|要是|假如|万一|倘若|一旦|等我|等你|等他|等她)/u.test(text)) return 'completed';
  const explicit = /(已经|早就|刚刚|刚|终于)\s*(把)?.{0,10}(发|回|回复|答复|交|提交|做完|弄完|搞定|完成|处理好|办好|整理(?:好|完|了)?|续|签|订|送到|更新|打|寄|转|开完|还(?:了|完|清)|接(?:回来|到家))|(发|回|回复|答复|交|提交|做完|弄完|搞定|完成|处理好|办好|续|签|订|送到|更新|寄|转|开完|还(?:了|完|清)|接(?:回来|到家))(?:给|到)[^。；;！？!?]{1,12}了|(发|回|回复|答复|交|提交|做完|弄完|搞定|完成|处理好|办好|续|签|订|送到|更新|寄|转|开完|还(?:了|完|清)|接(?:回来|到家))(了|好啦|好了|完了)|(?:送った|送りました|終わった|終わりました|完了した|完了しました|提出した|提出しました|連絡した|連絡しました|返信した|返信しました|確認した|確認しました|予約した|予約しました|キャンセルした|キャンセルしました|作った|作りました|書いた|書きました|読んだ|読みました|手配した|手配しました|共有した|共有しました|報告した|報告しました|済んだ|済みました|済ませた|済ませました)|\b(done|sent|finished|completed)\b/iu;
  if (explicit.test(text)) return 'completed';
  return null;
}
function completedStatement(text: string): boolean {
  if (completionEvidence(text) !== 'completed') return false;
  const match = /(?:已经|早就|刚刚|刚|终于)\s*(?:把)?.{0,10}?(?:发|回|回复|答复|交|提交|做完|弄完|搞定|完成|处理好|办好|整理(?:好|完|了)?|续|签|订|送到|更新|打|寄|转|开完|还(?:了|完|清)?|接(?:回来|到家)?)|(?:发|回|回复|答复|交|提交|做完|弄完|搞定|完成|处理好|办好|整理(?:好|完)?|续|签|订|送到|更新|寄|转|开完|还(?:了|完|清)?|接(?:回来|到家)?)(?:了|好啦|好了|完了)|(?:送った|送りました|終わった|終わりました|完了した|完了しました|提出した|提出しました|連絡した|連絡しました|返信した|返信しました|確認した|確認しました|予約した|予約しました|キャンセルした|キャンセルしました|作った|作りました|書いた|書きました|読んだ|読みました|手配した|手配しました|共有した|共有しました|報告した|報告しました|済んだ|済みました|済ませた|済ませました)|\b(?:done|sent|finished|completed)\b/iu.exec(text);
  if (!match) return false;
  const remainder = text.slice((match.index ?? 0) + (match[0]?.length ?? 0));
  const prefix = text.slice(0, match.index ?? 0);
  const hasPastMarker = /(?:已经|早就|刚刚|刚|终于)/u.test(text);
  const futureLeading = /(?:明天|后天|大后天|下周|下星期|下个月|回头|稍后|晚点|等会|等一下|待会|一会儿|过会儿|马上)/u;
  const futureSchedule = /(?:周[一二三四五六日天]|这周|本周|月底|周末|每天|每日|每月|每年|明年)/u;
  const futureFollow = /(?:明天|后天|大后天|下周|下星期|下个月|回头|稍后|晚点|等会|等一下|待会|一会儿|过会儿|马上|今天|今晚|明早|明晚|周[一二三四五六日天]|这周|本周|月底|周末|每天|每日|每月|每年|明年)(?!的)\s*(?:把|给|再|就|才|发|回|交|提交|送|做|弄|处理|联系|签|订|更新|还|接|休息)/u;
  const futureGoverns = futureLeading.test(prefix) || (!hasPastMarker && futureSchedule.test(prefix)) || futureFollow.test(remainder);
  if (futureGoverns && (/(?:发|回|回复|答复|交|提交|送|寄|转|做|弄|处理|安排|确认|联系|上传|准备|续|签|订|约|问|查|修|改|写|跑|打|完成|跟进|催|提醒|通知|告诉|更新|补|整理|还|接|开(?!完)|休息)/u.test(remainder) || /(?:再|就|才|然后|随后)/u.test(remainder))) return false;
  if (!hasPastMarker && /(?:今天|今晚|明早|明晚)/u.test(text) && /(?:发|回|回复|答复|交|提交|送|寄|转|做|弄|处理|安排|确认|联系|上传|准备|续|签|订|约|问|查|修|改|写|跑|打|完成|跟进|催|提醒|通知|告诉|更新|补|整理|还|接|开(?!完)|休息)/u.test(remainder)) return false;
  return true;
}
const CUE_STOP = new Set([ '明天', '后天', '今天', '今晚', '这周', '本周', '下周', '月底', '下周', '周一', '周二', '周三', '周四', '周五', '周六', '周日', '周天', '星期', '一会', '稍后', '晚点', '回头', '马上', '尽快', '我们', '你们', '他们', '她们', '这个', '那个', '时候', '已经', '然后', '并且', '还是', '就是', '可以', '应该', '可能', '自己', ]);
export function commitmentContentCues(text: string): string[] { return profileCues(text).filter((cue) => cue.length >= 2 && !CUE_STOP.has(cue));
}
export function sharesCommitmentContent(promise: string, evidence: string): boolean { const wanted = new Set(commitmentContentCues(promise));
  if (wanted.size === 0) return true;
  const evidenceCues = commitmentContentCues(evidence);
  if (evidenceCues.some((cue) => wanted.has(cue))) return true;
  const grams = (value: string) => { const out = new Set<string>(); for (const run of value.match(/[\u3040-\u30ff\u3400-\u9fff]+/gu) ?? []) for (let index = 0; index < run.length - 1; index += 1) out.add(run.slice(index, index + 2)); return out; };
  const evidenceGrams = grams(evidence);
  let hits = 0;
  for (const gram of grams(promise)) if (evidenceGrams.has(gram)) hits += 1;
  return hits >= 3;
}
