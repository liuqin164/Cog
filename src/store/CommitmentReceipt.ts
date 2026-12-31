import { recognizeCommitments } from '../commitment/index.js';
import { commitmentSignalWithIndependentDue } from '../commitment/CommitmentRecognition.js';
import { recognizeIntentions } from '../intention/index.js';
import type { MemoryEventRole } from '../types/index.js';
import type {
  AgentTurnMemoryResult,
  AgentTurnReceipt,
  AgentTurnReceiptAction,
} from '../agent/AgentMemoryTypes.js';

const AGENT_TURN_RECEIPT_ACTIONS: readonly AgentTurnReceiptAction[] = ['confirm', 'intention', 'forget'];

const RECEIPT_LABELS: Record<AgentTurnReceiptAction, string> = {
  confirm: '对',
  intention: '只是打算，不用提醒',
  forget: '别记',
};

const NAMED_RECEIPT_ZONES: ReadonlyArray<{ name: string; zone: string }> = [
  { name: '伦敦', zone: 'Europe/London' },
  { name: '纽约', zone: 'America/New_York' },
  { name: '北京', zone: 'Asia/Shanghai' },
  { name: '上海', zone: 'Asia/Shanghai' },
  { name: '台北', zone: 'Asia/Taipei' },
  { name: '首尔', zone: 'Asia/Seoul' },
  { name: '悉尼', zone: 'Australia/Sydney' },
];
const ZONE_LABELS: Record<string, string> = {
  'Asia/Tokyo': 'JST',
  'Asia/Shanghai': 'CST',
  'Asia/Seoul': 'KST',
  'Asia/Taipei': 'CST',
  'Europe/London': '伦敦',
  'America/New_York': '纽约',
  'Australia/Sydney': '悉尼',
  UTC: 'UTC',
};

function zoneLabel(timeZone: string): string {
  return ZONE_LABELS[timeZone] ?? timeZone;
}

function formatReceiptDue(dueAt: number, timeZone: string, japanese = false, english = false): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(dueAt);
  const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? '';
  const weekdays: Record<string, string> = japanese
    ? { Mon: '月曜日', Tue: '火曜日', Wed: '水曜日', Thu: '木曜日', Fri: '金曜日', Sat: '土曜日', Sun: '日曜日' }
    : english
      ? { Mon: 'Mon', Tue: 'Tue', Wed: 'Wed', Thu: 'Thu', Fri: 'Fri', Sat: 'Sat', Sun: 'Sun' }
      : { Mon: '周一', Tue: '周二', Wed: '周三', Thu: '周四', Fri: '周五', Sat: '周六', Sun: '周日' };
  const open = english ? ' (' : '（';
  const close = english ? ')' : '）';
  return `${weekdays[part('weekday')] ?? part('weekday')}${open}${part('month')}/${part('day')} ${part('hour')}:${part('minute')} ${zoneLabel(timeZone)}${close}`;
}

function bodyOf(receipt: AgentTurnReceipt): string {
  const content = receipt.content.replace(/^(好的|嗯|行|可以|那)[，,、\s]*/u, '').trim();
  if (receipt.kind !== 'commitment' || receipt.owner !== 'user') return content;
  const promise = content
    .replace(/^(?:帮我|替我)记(?:一下|下)?[：:，,\s]*/u, '')
    .replace(/^我(?:们)?(?:会|将|要|打算|准备)?\s*/u, '')
    .trim();
  return promise || content;
}

function formatAgentTurnReceipt(receipt: AgentTurnReceipt): string {
  const japanese = /[\u3040-\u30ff]/u.test(receipt.content);
  const english = !japanese && !/[\u4e00-\u9fff]/u.test(receipt.content) && /[A-Za-z]/u.test(receipt.content);
  const label = japanese
    ? (receipt.kind === 'commitment' ? '約束' : '予定')
    : english
      ? (receipt.kind === 'commitment' ? 'promise' : 'intention')
      : (receipt.kind === 'commitment' ? '承诺' : '打算');
  const named = receipt.dueAt !== undefined
    ? NAMED_RECEIPT_ZONES.find((item) => receipt.content.includes(`${item.name}时间`))
    : undefined;
  const due = receipt.dueAt !== undefined
    ? (named && named.zone !== receipt.timeZone
      ? `${formatReceiptDue(receipt.dueAt, named.zone, japanese, english)} / ${formatReceiptDue(receipt.dueAt, receipt.timeZone, japanese, english)}`
      : formatReceiptDue(receipt.dueAt, receipt.timeZone, japanese, english))
    : receipt.dueCondition ?? '';
  const prefix = japanese ? '承知しました' : english ? 'Noted' : '记下了';
  return `${prefix} · ${label}${english ? ': ' : '：'}${due}${bodyOf(receipt)}`;
}

function receiptOf(input: {
  kind: AgentTurnReceipt['kind'];
  content: string;
  dueAt?: number;
  dueCondition?: string;
  confidence: AgentTurnReceipt['confidence'];
  owner?: AgentTurnReceipt['owner'];
  sourceEventId: string;
  timeZone: string;
}): AgentTurnReceipt {
  const receipt: AgentTurnReceipt = {
    receiptId: `commitment-receipt:${input.sourceEventId}`,
    kind: input.kind,
    provenance: 'rule_extraction',
    content: input.content,
    dueAt: input.dueAt,
    dueCondition: input.dueCondition,
    confidence: input.confidence,
    owner: input.owner,
    sourceEventId: input.sourceEventId,
    timeZone: input.timeZone,
    text: '',
    actions: AGENT_TURN_RECEIPT_ACTIONS,
  };
  receipt.text = formatAgentTurnReceipt(receipt);
  return receipt;
}

export function buildAgentTurnReceipt(input: {
  text: string;
  role: MemoryEventRole;
  occurredAt: number;
  timeZone?: string;
  sourceEventId: string;
}): AgentTurnReceipt | undefined {
  const timeZone = input.timeZone ?? 'UTC';
  const recognized = recognizeCommitments({
    text: input.text,
    role: input.role,
    occurredAt: input.occurredAt,
    timeZone,
  })[0];
  const commitment = recognized ? commitmentSignalWithIndependentDue(recognized, input.occurredAt, timeZone) : undefined;
  if (commitment) {
    return receiptOf({
      kind: 'commitment',
      content: commitment.content,
      dueAt: commitment.dueAt,
      dueCondition: commitment.dueCondition,
      confidence: commitment.confidence,
      owner: commitment.owner,
      sourceEventId: input.sourceEventId,
      timeZone,
    });
  }
  const intention = recognizeIntentions({ text: input.text, role: input.role, occurredAt: input.occurredAt, timeZone })[0];
  if (!intention) return undefined;
  return receiptOf({
    kind: 'intention',
    content: intention.content,
    dueAt: intention.dueAt,
    confidence: 'explicit',
    owner: 'agent',
    sourceEventId: input.sourceEventId,
    timeZone,
  });
}

export function withAgentTurnReceipt(
  result: AgentTurnMemoryResult,
  receipt: AgentTurnReceipt | undefined,
): AgentTurnMemoryResult {
  return receipt ? { ...result, receipt } : result;
}

export function receiptTextReply(text: string): { redisplay: true } | undefined {
  const normalized = text.trim();
  if (!normalized) return undefined;
  return Object.values(RECEIPT_LABELS).includes(normalized) || normalized === '只是打算' ? { redisplay: true } : undefined;
}
