export const LIFE_SENSITIVITY_CATEGORIES = ['health', 'finance', 'id', 'family'] as const;
export type LifeSensitivityCategory = (typeof LIFE_SENSITIVITY_CATEGORIES)[number];

const LIFE_SENSITIVITY_TIERS = ['private', 'high'] as const;
export type LifeSensitivityTier = 'daily' | (typeof LIFE_SENSITIVITY_TIERS)[number];

export interface LifeSensitivityPattern {
  category: LifeSensitivityCategory;
  kind: string;
  tier: Exclude<LifeSensitivityTier, 'daily'>;
  pattern: RegExp;
}

export const LIFE_SENSITIVITY_PATTERNS: LifeSensitivityPattern[] = [
  {
    category: 'health',
    kind: 'health_condition',
    tier: 'high',
    pattern: /病历|诊断|处方|手术|住院|疾病|癌症|肿瘤|高血压|糖尿病|心脏病|哮喘|抑郁症?|焦虑症|精神科|心理治疗|自杀|自残|艾滋病|医疗记录|medical records?|diagnos(?:is|ed|es)|prescriptions?|surgery|hospitali[sz]ed|cancer|tumou?rs?|hypertension|diabetes|heart disease|asthma|depression|anxiety disorder|psychiatric|psychotherapy|suicid(?:e|al)|self[- ]harm|\bhiv\b|\baids\b/gi,
  },
  {
    category: 'health',
    kind: 'health_visit',
    tier: 'private',
    pattern: /复查|体检|过敏|怀孕|体重|checkup|allergy|allergic|pregnant|my weight/gi,
  },
  {
    category: 'finance',
    kind: 'finance_account',
    tier: 'high',
    pattern: /银行卡号|信用卡号|银行账号|银行流水|信用卡账单|bank card number|credit card number|bank account number|\biban\b|\bswift\b/gi,
  },
  {
    category: 'finance',
    kind: 'finance_personal',
    tier: 'private',
    pattern: /(?:我的|我家的|我们家的|本人的)(?:工资|薪资|收入|存款|储蓄|债务|贷款|房贷|房租|信用卡|银行卡)|工资条|银行流水|\bmy (?:salary|income|savings?|debt|loan|mortgage|rent|credit card|bank (?:account|balance))\b/gi,
  },
  {
    category: 'id',
    kind: 'government_id',
    tier: 'high',
    pattern: /身份证号(?:码)?|护照号(?:码)?|驾照号|驾驶证号|社保号|social security number|\b\d{3}-\d{2}-\d{4}\b|\b\d{17}[\dXx]\b/gi,
  },
  {
    category: 'id',
    kind: 'government_id_personal',
    tier: 'private',
    pattern: /(?:我的|本人的)(?:身份证|护照|驾照|驾驶证|社保卡)/g,
  },
  {
    category: 'family',
    kind: 'family_abuse',
    tier: 'high',
    pattern: /家暴|家庭暴力|虐待|性侵|猥亵|domestic violence|sexual assault|child abuse|molest/gi,
  },
  {
    category: 'family',
    kind: 'family_conflict',
    tier: 'private',
    pattern: /(?:我们|我和|我爸妈|父母|家里|婆媳|夫妻)[^。！？\n]{0,10}(?:离婚|吵架|争吵|冷战|矛盾)|家庭矛盾|\bmy (?:wife|husband|partner|parents|family)[^.\n]{0,40}(?:argument|fight|conflict|divorce)\b|\b(?:my|our) (?:divorce|marriage|family)[^.\n]{0,30}(?:argument|fight|conflict|divorce)\b|\b(?:getting|filed for) (?:a )?divorce\b/gi,
  },
];

export const LIFE_TEXT_MARKERS: ReadonlySet<string> = new Set([
  '病历', '诊断', '处方', '手术', '住院', '疾病', '癌症', '肿瘤', '高血压', '糖尿病', '心脏病',
  '哮喘', '抑郁', '焦虑症', '精神科', '心理治疗', '自杀', '自残', '家暴', '性侵', '艾滋病',
  '身份证号', '银行卡号', '信用卡号', '医疗记录', 'medical record', 'diagnosis', 'prescription',
  'surgery', 'hospitalized', 'cancer', 'depression', 'therapy', 'suicide', 'self-harm',
  'domestic violence', 'sexual assault', 'social security', 'bank card', 'credit card', 'hiv', 'aids',
  '工资', '薪资', '收入', '存款', '债务', '贷款', '房贷', '房租', '离婚', '吵架', '家庭矛盾',
  '体重', '过敏', '怀孕', '医院', '体检', '复查', 'salary', 'income', 'debt', 'mortgage',
  'divorce', 'argument', 'weight', 'allergy', 'pregnant',
]);

const FINANCE_OBJECT_PATTERN = /(?:工资|薪资|薪水|薪金|薪酬|收入|存款|储蓄|余额(?!宝)|债务|欠款|贷款|房贷|房租|信用卡|银行卡|工资卡|账单|奖金|年终奖|绩效|报销款?|公积金|养老金|退休金|水费|电费|燃气费|物业费|话费|网费|学费|保费|保险费|津贴|补贴|加班费|花呗|借呗|\b(?:salary|salaries|wages?|pay|paycheck|pay check|earnings|income|savings?|debt|loans?|mortgage|rent|credit card|bank account|bank balance|account balance|payslip|bonus|refund|pension|utility bill|electric bill|phone bill|tuition|insurance premium|tax bill)\b)/iu;
const FINANCE_EVENT_PATTERN = /(?:到账|入账|进账|到卡|进卡|到手|收到|领到|领了|发了|发下来|发工资|发薪水|发薪资|发奖金|发年终奖|发绩效|发报销|发放|扣款|扣除|扣了|还款|还了|还清|还完|结清|交了|缴了|缴纳|缴费|支付|付了|支出|打进|打到|打款|转入|转进|转出|转账|批了|批下来|获批|通过了|下来了|晚发|迟发|没发|未发|没到|未到|还没|尚未|延迟|推迟|少发|多发|补发|到了|剩了|只剩|欠了|欠着|逾期|到期|涨了|降了|少了|多了|增加|减少|不足|不够|透支|清零|拖欠|打过来|转过来|汇入|汇到|\b(?:arrived|landed|hit|came in|come in|came through|come through|paid|deposited|credited|debited|deducted|received|got paid|get paid|went through|went out|processed|cleared|failed|bounced|due|overdue|late|missing|paid off|owe|owed|owing|remaining|balance|approved|rejected|declined|denied|accepted|posted|sent|transferred|charged|billed|refunded|reimbursed|overdrawn|increased|decreased|reduced|raised|cut)\b|\b(?:hasn't|has not|didn't|did not|not)\s+(?:yet\s+)?(?:arrive(?:d)?|land|come in|clear|post)\b)/iu;
const FINANCE_EXAMPLE_PATTERN = /(?:例句|造句|示例|举例|范文|模板|题目|考题|填空|翻译|单词|短语|释义|意思是|指的是|定义为|引用|引文|课文|教材|教学|\b(?:example|e\.g\.|vocabulary|definition|means|refers to|grammar|quote|sentence)\b)/iu;
const FINANCE_WEAK_EXAMPLE_PATTERN = /(?:比如|例如|譬如|比方|\b(?:for example|for instance|such as)\b)/iu;
const FINANCE_EXAMPLE_META_PATTERN = /(?:例句|造句|示例|举例|范文|模板|题目|考题|填空|引用|引文|课文|教材|教学|[“”「」『』]|句子|句话|这个词|表达|用法|翻译|意思|英文|英语|\b(?:phrase|word|sentence|translation|in english|quote|vocabulary|definition|grammar)\b)/iu;
const FINANCE_PERSONAL_FRAME_PATTERN = /(?:我|我们|本人|\b(?:i|we|my|our)\b)/iu;
const FINANCE_HYPOTHETICAL_PATTERN = /(?:如果(?!我?没(?:有)?记错)|假如|假设|要是|倘若|万一|\b(?:if(?!\s+(?:i|we)\s+(?:remember|recall)\s+correctly)|suppose|supposing|assuming|what if|whether)\b)/iu;
const FINANCE_NON_PERSONAL_PATTERN = /(?:统计|数据|报告|报道|调查|普查|平均|中位数|均值|同比|环比|增长|上升|下降|涨幅|指数|全国|居民|消费者|市场|行业|财经|新闻|预计|预测|制度|规定|政策|标准|法规|法律|条例|合同|条款|薪酬体系|薪酬制度|薪资结构|工资体系|工资标准|发薪日|理财|常识|建议|技巧|方法|原则|规划|预算|应急金|指南|教程|攻略|(?:到账|发了|发放|收到|入账|发工资|领到)(?:了)?(?:后|以后|之后)[^。！？\n]{0,24}(?:应该|应当|最好|建议|如何|怎么|怎样|应急金|理财|规划|预算|分配)|\b(?:statistics?|survey|average|median|market|industry|report(?:ed)?|data|inflation|growth|index|according to|published|forecast|projected|policy|compensation|salary band|pay scale|salary structure|minimum wage|law|regulation|contract|standard|tip|advice|guide|how to|should|budget|personal finance|rule of thumb|emergency fund)\b)/iu;
const FINANCE_WEAK_NON_PERSONAL_PATTERN = /(?:通常|一般|往往|惯例|普遍|大多数|大部分人|普通人|大家|人们|(?:每月|每个月|按月)[^。！？\n]{0,16}(?:发工资|发薪|发放|到账|号发|日发|到账日|固定)|\b(?:usually|typically|normally|every month|paid monthly|paid weekly|paid biweekly|paid annually)\b)/iu;
const FINANCE_PERSONAL_RECEIPT_PATTERN = /\b(?:got|get|been)\s+paid\b/iu;
const FINANCE_SENTENCE_SPLIT = /[。！？!?;\n]+|(?<=[a-z0-9])\.\s+/iu;
const FINANCE_CLAUSE_SPLIT = /[，,]|(?:但是|但|不过|然而|可是)|\bbut\b/iu;

function countFinancePersonalFindings(text: string, pattern: RegExp): number {
  let total = 0;
  for (const sentence of text.split(FINANCE_SENTENCE_SPLIT)) {
    if (!sentence.trim() || FINANCE_HYPOTHETICAL_PATTERN.test(sentence)) continue;
    const weakExample = FINANCE_WEAK_EXAMPLE_PATTERN.test(sentence);
    const personalWeakExample = weakExample && FINANCE_PERSONAL_FRAME_PATTERN.test(sentence) && !FINANCE_EXAMPLE_META_PATTERN.test(sentence);
    if (!personalWeakExample && (FINANCE_EXAMPLE_PATTERN.test(sentence) || weakExample)) continue;
    let carryObject = false;
    for (const clause of sentence.split(FINANCE_CLAUSE_SPLIT)) {
      if (!clause.trim()) {
        carryObject = false;
        continue;
      }
      if (FINANCE_NON_PERSONAL_PATTERN.test(clause)) {
        carryObject = false;
        continue;
      }
      pattern.lastIndex = 0;
      const matches = clause.match(pattern);
      if (matches && matches.length > 0) {
        total += matches.length;
        carryObject = false;
        continue;
      }
      if (FINANCE_WEAK_NON_PERSONAL_PATTERN.test(clause)) {
        carryObject = false;
        continue;
      }
      const hasObject = FINANCE_OBJECT_PATTERN.test(clause);
      const hasEvent = FINANCE_EVENT_PATTERN.test(clause);
      if (FINANCE_PERSONAL_RECEIPT_PATTERN.test(clause) || (hasObject && hasEvent)) {
        total += 1;
        carryObject = false;
      } else if (hasObject && !hasEvent) {
        carryObject = true;
      } else if (!hasObject && hasEvent && carryObject) {
        total += 1;
        carryObject = false;
      } else {
        carryObject = false;
      }
    }
  }
  return total;
}

export interface LifeSensitivityFindings {
  total: number;
  byCategory: Partial<Record<LifeSensitivityCategory, number>>;
  byTier: Partial<Record<Exclude<LifeSensitivityTier, 'daily'>, number>>;
  byKind: Record<string, number>;
}

export interface LifeSensitivityCorrection {
  tier: LifeSensitivityTier;
  correctedAt: number;
}

function emptyFindings(): LifeSensitivityFindings {
  return { total: 0, byCategory: {}, byTier: {}, byKind: {} };
}

export function countLifeSensitivityFindings(text: string): LifeSensitivityFindings {
  const findings = emptyFindings();
  if (!text) return findings;
  for (const { category, kind, tier, pattern } of LIFE_SENSITIVITY_PATTERNS) {
    const count = kind === 'finance_personal'
      ? countFinancePersonalFindings(text, pattern)
      : (() => { pattern.lastIndex = 0; return text.match(pattern)?.length ?? 0; })();
    if (count === 0) continue;
    findings.total += count;
    findings.byCategory[category] = (findings.byCategory[category] ?? 0) + count;
    findings.byTier[tier] = (findings.byTier[tier] ?? 0) + count;
    findings.byKind[kind] = (findings.byKind[kind] ?? 0) + count;
  }
  return findings;
}

export function lifeSensitivityMetadata(text: string): Record<string, unknown> {
  const findings = countLifeSensitivityFindings(String(text ?? ''));
  return findings.total > 0 ? { lifeSensitivityFindings: findings } : {};
}

export function containsLifeTextMarker(text: string): boolean {
  if (!text) return false;
  if (countLifeSensitivityFindings(text).total > 0) return true;
  for (const marker of LIFE_TEXT_MARKERS) {
    if (text.includes(marker)) return true;
  }
  for (const { pattern } of LIFE_SENSITIVITY_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) return true;
  }
  return false;
}

interface LifeMarkedEvent {
  payload?: unknown;
}

function metadataOf(event: LifeMarkedEvent): Record<string, unknown> {
  const payload = event.payload as { metadata?: unknown } | undefined;
  return payload && typeof payload.metadata === 'object' && payload.metadata !== null
    ? payload.metadata as Record<string, unknown>
    : {};
}

export function eventLifeSensitivityFindings(event: LifeMarkedEvent): LifeSensitivityFindings | undefined {
  const findings = metadataOf(event).lifeSensitivityFindings as LifeSensitivityFindings | undefined;
  return findings && Number(findings.total ?? 0) > 0 ? findings : undefined;
}

function eventLifeSensitivityCorrection(event: LifeMarkedEvent): LifeSensitivityCorrection | undefined {
  const correction = metadataOf(event).lifeSensitivityCorrection as LifeSensitivityCorrection | undefined;
  return correction && (correction.tier === 'daily' || correction.tier === 'private' || correction.tier === 'high')
    ? correction
    : undefined;
}

export function eventLifeSensitivityTier(event: LifeMarkedEvent): LifeSensitivityTier | undefined {
  const correction = eventLifeSensitivityCorrection(event);
  if (correction) return correction.tier;
  const findings = eventLifeSensitivityFindings(event);
  if (!findings) return undefined;
  return Number(findings.byTier.high ?? 0) > 0 ? 'high' : 'private';
}

export function eventHoldsLifeSensitivityMark(event: LifeMarkedEvent): boolean {
  const tier = eventLifeSensitivityTier(event);
  return tier === 'private' || tier === 'high';
}
