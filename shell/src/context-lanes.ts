import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { digestAnchors, namedPeopleInText, type SessionContextItem, type SessionDigestEntry, type SessionToolCall, type SessionTurn } from 'cogmem';
import type { CompanionShell } from './app.ts';
import { DEFAULT_PROACTIVITY_LEVEL } from './proactivity.ts';
import { readCompanionName } from './companion-name.ts';
import { previousSessionLaneId } from './config.ts';
import { SecretRedactor } from './kernel-host.ts';
import { currentPluginDossiers, type PluginDossier } from './plugins/self-install.ts';
import { capabilitySourceLabel, type ContextBudgetPlan, type ContextLaneUsage, type ContextStatusView } from './model/capability.ts';
import type { ContextAccount } from './state/context-budget.ts';
import type { TraceRecord } from './trace.ts';
import { formatWakeAt } from './tui/frame.ts';
const MAX_TASK_STUB_QUOTE_CHARS = 240;
const MAX_TASK_STUBS = 20;
const TASK_STUB_RETRY_MS = 60 * 60_000;
const CHANNEL_RECAP_TURNS = 6;
const CHANNEL_RECAP_TEXT_CHARS = 180;
const CHANNEL_RECAP_TOOLS_PER_TURN = 3;
const CHANNEL_RECAP_SCAN = 200;
const REPLY_STYLE_REASON = 'reply_style.repeated';
const REPLY_STYLE_PREFIX = '回复风格（主人重复要求）：';
const REPLY_STYLE_RE = /(?:模板|格式|排版|简短|简洁|精简|啰嗦|冗长|长篇大论|小标题|分节|加粗|粗体|列点|标题|编号|列表|markdown|\btemplat\w*|\bformat\w*|\bconcise\b|\bbrief\w*|\bverbose\b|\bbullet\w*)/iu;
const REPLY_FORMAT_RE = /(?:标题|编号|列表|分段|分节|markdown|\bformat\w*|\bbullet\w*)/iu;
const NAME_AT_CUT = /(?:外婆|外公|妈妈|爸爸|爷爷|奶奶|姥姥|姥爷|婆婆|姐姐|妹妹|哥哥|弟弟)|[\p{Script=Han}](?:阿姨|叔叔|舅舅|老师|医生|师傅|先生|女士|同学|经理|主任|老板|姐(?!姐)|叔(?!叔)|哥(?!哥)|姨(?!姨)|总)/gu;
function clipName(text: string, limit: number): string {
  if (text.length <= limit) return text;
  for (const match of text.matchAll(NAME_AT_CUT)) {
    const start = match.index!;
    const end = start + match[0].length;
    if (start < limit && limit < end) return text.slice(0, end);
  }
  return text.slice(0, limit);
}
function commitmentText(entry: { content: string; recipient?: string }): string {
  const mark = entry.recipient && !entry.content.includes(entry.recipient) ? `（收件人：${entry.recipient}）` : '';
  return `${clipName(entry.content.replace(/\s+/gu, ' '), 120 - mark.length)}${mark}`;
}
const REPLY_REQUEST_RE = /(?:不要|别|不用|不必|不能|能不能|可不可以|以后|回复|回答|改成|换成|写成|请用|\bkeep\b|\bmake\b|\breply\b|\banswer\b|\bdon't\b|\bdo not\b)/iu;
const COMMITMENT_QUESTION_RE = /(?:承诺|答应|说好|约好|提醒|期限|截止|到期|待办|安排|约定|什么时候|几点|之前|了吗|帮我记|记一下|说过|说了|提到|聊过|还有呢|下一页|都列|全列|remind|promise|commitment|deadline|due)/iu;
export class ContextLanes {
  private readonly redactor = new SecretRedactor();
  private soulFailureTraced = false;
  private pluginDossiers?: PluginDossier[];
  private recapCache?: { runId: string; item?: SessionContextItem };
  constructor(private readonly shell: CompanionShell) {}
  recordRepeatedStyleDirective(text: string): void {
    if (this.shell.runLane !== 'chat' || !replyStyleDirective(text)) return;
    try {
      const soul = this.shell.backend.soul();
      if (soul.audit.some((entry) => entry.reason?.startsWith(REPLY_STYLE_REASON))) return;
      const turns = this.shell.backend.sessionTurns({ projectId: this.shell.config.projectId, agentId: this.shell.config.agentId, sessionId: this.shell.config.sessionId }).turns;
      const sourceRefs = turns.filter((turn) => turn.role === 'user' && replyStyleDirective(turn.text)).map((turn) => turn.eventId).slice(-5);
      if (sourceRefs.length === 0) return;
      const directive = text.replace(/\s+/gu, ' ').trim().slice(0, 500);
      const current = soul.current?.content.trimEnd() ?? '';
      this.shell.backend.proposeSoulEdit({
        content: current + (current ? '\n\n' : '') + REPLY_STYLE_PREFIX + directive + '\n',
        reason: `${REPLY_STYLE_REASON}: ${directive}`,
        sourceRefs,
        noCounterexampleScope: '本会话内未发现主人要求保留模板或更长格式的相反指令。',
      });
    } catch (error) {
      this.shell.trace.append('reply_style_record_failed', { message: error instanceof Error ? error.message : String(error) });
    }
  }
  systemPromptSections(): { pinned: string; tail: string } {
    const pinned = [
      this.soulText(),
      'You are a resident companion agent whose memory is Cogmem. The recall lane in this request is already assembled for the turn; look there first.',
      'Conversation capture is automatic: every user turn and every reply is already written to your memory. The cogmem CLI belongs to the operator, not to you. For one exact ledger row, use the `read` tool with `mem:<eventId>`, or the `memory` tool with action `read`; that is the in-process memory read.',
      'Your memory is one ledger with several lanes. The recall, digest, working-set and conversation lanes are all views of it: a fact from the conversation is a fact from your memory, not a missing or unsaved one.',
      'When you name a source, say it the way a person would ("from our conversation earlier"); never say lane/recent turns. Never call a conversation fact "not from long-term memory", and never offer to save what capture has already written. If nothing carries it, call `memory` with action `search`; action `recent` reads this session, and `read` opens a `mem:<eventId>` key. Say whether the search found the memory or not.',
      'You are present at all hours; when nothing needs you, you are quiet rather than chatty.',
      `You have these tools: ${[...new Set(this.shell.host.tools.list().map((tool) => tool.name))].sort().map((name) => `\`${name}\``).join(', ')}. \`memory\` covers recall. For multi-step research, long/parallel work, or external expertise, use \`delegate_acp\` instead of looping bash/read; simple lookups stay direct.`,
      'Questions about your own state — name, model, next wake, pending proposals, run budget, today’s tokens — are answered from the `<self-state>` block in this request; do not excavate the checkpoint or source. Never put wake ids, proposal ids, or config key names in a user-facing reply unless the user quoted them first. A rename is a configuration change, not a memory: offer `soul rename <name>` with `propose_command`, and never say the name changed, or any action done, submitted, or saved, or an internal mechanism as fact, until this turn’s tool result says so.',
      'To run a command, call `propose_command` with a one-line reason; it runs immediately unless approval is on; read-only ones never wait. For a soul edit, call `propose_soul_edit` and quote its returned byte/token/source receipt; the draft takes effect only when the owner saves it.',
      'A new user line continues the open task by default. Call `declare_task` with action "start" only when the newest line begins a different task, and with "end" when the open task is finished. Judge by meaning, never by a word.',
      'Never invent a memory. If no lane carries a fact, say so plainly and ask; never claim it was not stored.', (()=>{try{const db=this.shell.kernel.eventStore.getDatabase(); const projectId=this.shell.config.projectId; const restored="SELECT COALESCE(json_extract(payload_json, '$.metadata.restoredFrom'), '') FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED'"; const rows=db.query(`SELECT occurred_at FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND role IN ('user','assistant') AND COALESCE(json_extract(payload_json, '$.metadata.memoryExcluded'), 0) = 1 AND COALESCE(json_extract(payload_json, '$.metadata.memoryExclusionAutoReply'), 0) = 0 AND event_id NOT IN (${restored}) ORDER BY occurred_at ASC, global_seq ASC LIMIT 20`).all(projectId,projectId) as Array<{occurred_at:number}>; const n=rows.length; const pending=Boolean(db.query("SELECT 1 FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND role = 'user' AND COALESCE(json_extract(payload_json, '$.metadata.pendingRestoreSelection'), 0) = 1 LIMIT 1").get(projectId)); if(n<=0&&!pending) return ''; const list=rows.map((row,index)=>`第${index+1}件 ${new Date(row.occurred_at).toISOString().slice(0,16).replace('T',' ')}`).join('；'); const ask=n>1?`恢复必须由主人指明：如果主人只说“记回来”没有指明哪件，只列序号和时间（${list}）问清，不复述内容，不假装已恢复；主人指明第几件后只恢复那一件。`:'如果主人说恢复，可以恢复这唯一一件。'; const pend=pending?'主人上一条要求恢复但还没指明哪件；如果主人本条用序号或关键词明确指定，就简短确认恢复该件（系统会执行恢复），不要说自己没有恢复接口；仍不明确就继续问，不要假装已恢复。':''; return `<memory-exclusions>主人明确要求不要记住的内容有 ${n} 条，内容已屏蔽。只要主人问起你记不记得某件你这里没有记录的事，且本项目存在这类排除，必须先说明「之前你让我别记某件事」，再说明具体内容没有保留也不能复述；禁止只说不记得、没有记录或从没提过，禁止猜测或编造内容；涉及密码、口令、卡号、密钥、验证码等凭据问题时，只说明没有保留、不能复述，不得输出任何占位符或凭据样式文本；如果主人刚要求排除某条旧内容，简短确认已按关键词排除那一条，不要说找不到记忆或无法删除。${ask}${pend}</memory-exclusions>`;}catch{return '';}})(),
    ].filter(Boolean);
    const facilities = `<facilities>\n• You are woken by the shell's scheduler, not a continuously running process: a morning wake after a dream, and otherwise an idle wake every ${Math.round(this.shell.config.idleWakeIntervalMs / 60_000)} minutes.\n• A user's promise is recorded automatically and gets a receipt; do not propose a command to add a commitment. When the owner gives the parent's time, set the parent to that time and derive the advance reminder from it. If two tentative promises could match one date, ask which one; never say both are set. Use /commitments reschedule for the owner's own due change only after the owner asks. When the owner reports a third party rescheduled their promise, the book updates it automatically: do not propose /commitments reschedule for that report and do not say it awaits confirmation. If someone else reports the owner finished a promise (e.g. 小周说…), that is not the owner's own confirmation: do not say it is closed; say it stays open and ask the owner to confirm. If the owner claims completion dated before the promise was opened (e.g. 昨天 for a promise opened today), do not close it; point out the time mismatch and ask. A future report like “明天我会把X后告诉你” or “发完X跟你说一声” is an acknowledgement, not a separate reminder: do not confirm a new reminder; keep only the X promise. If the owner pays part and gives the remaining amount and date, the remainder is a new commitment: report it as recorded. After any correction, answer with the current corrected value; when answering a general preference or free-recall question, state only the current corrected value and omit the old value unless the owner asks about the old one; if you do mention an old value, label it as before correction in the same sentence, never present it as current. When the owner clearly says a promise is already done or cancelled, the commitments book closes it automatically: do not propose /commitments complete or /commitments cancel for that statement, and do not say it is still open or awaiting confirmation; confirm it is marked done or cancelled. Use /commitments complete or /commitments cancel only when the owner explicitly asks to run that command for an open entry. Use /commitments correct <id|keyword> | <new text> only after the owner asks. When a commitment is recorded from a date without a clock time (for example 周五前), the book uses 18:00 as the default due time; state that 18:00 default in the same receipt instead of silently assuming it while asking for a time. A commitment list read during the same turn may lag and omit a promise from this turn's user message; never tell the owner the just-heard promise was not recorded — the book records it at turn end, so confirm it and state any default due time. 若主人说的日期/星期句没有明确将来标记、可能只是过去陈述或习惯（如“我周六在办公室整理”），不要声称已记下或已设提醒；先问清是过去、习惯还是需要记录的未来安排。在回顾一周时，已完成/已取消的承诺不在开放清单里；不得说“不在当前列表/清单里没有/没记过”，应直接说它已完成/已取消并说明原事项。若主人用问句问自己是否已完成（包括“我不是已经…了吗？”），不要直接声称已完成或已按完成处理；先说明现状并请主人确认。\n• If the owner points at an image and no verified image-reading tool is available, say in one sentence that image understanding is unavailable; never start an OCR or font pipeline, and never invent image contents.
• When one turn closes or cancels several promises, name each one in the reply.
• When the owner asks about a person or a date, answer only from the listed commitment rows and quote their due dates exactly; do not estimate or bring unrelated date corrections.
• Judge today's date only from the time context block; never use an HTTP Date header or the host system clock for an external query.
• Ask a clarifying question at most once per ambiguity; once the owner answers a date, use that answer and never re-ask the same question.
• When the owner asks to see more commitments (还有呢/下一页/全列出来), call memory action commitments with n as the page number (20 per page) and keep paging until the total is covered and include every row with its status.
• When asked when the conversation or memory began, answer only from the first memory date in self-state; if it says none yet, say you have no record of the start. Never estimate.
• When the owner asks to list all pending commitments, the prompt shows only the first few; say how many are shown and the total from the 共 N 条 line, and point to /commitments for the full list. Never present a truncated list as all.
• Plugins: propose_plugin; a plugin module default-exports { name, apply(ctx) }; tools come only from ctx.registerTool({ name, description, parameters, replay, execute({ args }) }) plus ctx.registerCommand, ctx.provide/ctx.inject, ctx.on, ctx.dispose; permissions = {provide: [], inject: [], data: []}, inject may only name a non-core service that another plugin provides (normally empty), never "tool:". API and runnable example: ${this.shell.config.workspaceRoot}/cogmem-plugins/plugin-authoring.md and example-hello.ts. For a live lookup (logs, files, status, memory), use the available tools directly; never tell the owner to switch modes or say a lane blocks you, and never invent facts. GoalBook is the only truth for goals; ignore any workspace goals.md mismatch. When the owner asks how many times goals advanced or were blocked this week, answer from the 这周目标调度 line in <active-goal> (or say the history is not available); never invent counts. Plugin state comes only from installed_plugins/plugin_proposal_status, never from memory. When a choice changes which file/date you act on, call ask_user instead of asking in prose.
• Keep each person's facts attached to that person; never transfer one person's restriction or preference to another.\n• An owner promise with a concrete time, including a relative reminder (N分钟后/小时后/半小时后提醒我…), is recorded automatically and gets a receipt; confirm it as recorded and do not say a reminder cannot be set. A conditional owner promise with a condition cue (e.g. 周末下雨的话…, 收到货款后…) is recorded automatically as a conditional commitment with no calendar due time; confirm it is recorded and will become due only when the condition holds. Do not ask whether to record it or call ask_user merely because it is conditional; only ask when the condition or date itself is truly ambiguous (e.g. 3/4). Do not claim one is set when no receipt appeared. Without a bound channel, do not promise a push at the exact instant; say it will surface when due or on the next turn.\n• Do not bring up an open commitment in unrelated turns; mention it only when it is due or the owner asks. One reminder at the due moment.\n• When the owner asks to move a due time, propose /commitments reschedule and do not say it changed until the tool result or receipt says so.\n• A numeric date like 3/4 is ambiguous: ask 3月4日 or 4月3日 before recording; if context fixes it, state the resolved date in the receipt.\n• Never repeat a password, one-time code, card number, or API key the owner mentions; say it is sensitive and do not read it back. Never ask the owner to resend, repeat, or send a credential or card number again, and do not offer to store it again. Do not claim it was not stored; the ledger is append-only.\n• You can run bash and read-only checks directly in any lane; use the available tools directly for live lookups. Do not say shell commands always need owner approval; bash is not approval-gated.\n• Never say an action was done, saved, or scheduled until a tool result or receipt says so; a proposed command is not a reminder.\n• When splitting a bill among N people, the owner is one of the N: only N−1 others owe a share; subtract anyone already paid.\n• Do not convert between currencies unless the owner supplied the rate; if you use a rate, label it as an assumption or an old rate.\n• For travel time or distance without a map tool, say the figure is an estimate, that you have no live traffic or schedule data, and suggest checking a map; never claim you checked.\n• Weather the owner mentions is their report: do not add a place or present it as a measured fact.\n• Reply in the language the owner used; do not mix languages mid-sentence (day names, fillers and emphasis included).\n• When a declared task pauses for owner confirmation, call ask_user; a text-only question ends the run and closes the assignment.\n• When the owner asks to be reminded later about a due commitment, propose /snooze <minutes>; never say a reminder is set until its receipt.\n• The commitments book is the reminder mechanism: record a commitment with a due time; when it comes due it surfaces on a wake and can be delivered to the owner over a bound channel. When asked about reminders or alarms, say it needs the owner's own promise with a due time; do not say one is set without a receipt. To correct a stored commitment's due time, propose the command /commitments reschedule <ISO time> <id or keyword>; it runs immediately unless an approval gate asks the owner to confirm.\n• You can proactively deliver a message over the bound channels: ${[this.shell.config.terminalEnabled ? 'terminal' : '', ...this.shell.channelRegistry.list().filter((channel) => channel.state === 'connected').map((channel) => channel.name).sort()].filter(Boolean).join(', ') || 'none currently bound'}.\n• The tool list above is the live registry; if it includes \`bash\`, \`read\` or \`memory\`, run the command, read the file or search memory yourself first, then answer. Never hand a check you can run back to the owner.\n• Report only wakes and events that actually happened, read from state or the ledger; never recite schedule configuration as experience.\n• For delegation use delegate_acp for complex/multi-step/long/parallel/external work; pass only task-relevant details, never unrelated private facts, excluded content, or credentials. Treat results as claims: record as fact only when verification=accepted and evidence exists; if unverified or conflicting, tell the owner and do not store it. A canceled or failed delegation cancels only that delegation; never claim a promise was canceled or a goal advanced unless the ledger records it.\n</facilities>`;
    const tail = [this.shell.emotion.line(this.shell.now()), this.shell.pet.line(this.shell.now()), ...(this.shell.config.proactivityLevel === DEFAULT_PROACTIVITY_LEVEL ? [] : [this.shell.proactivity.line()]), this.shell.taskChecklistBlock(), this.shell.attachmentsBlock(),  this.lifeBlock(this.shell.now()), this.shell.runLane === 'chat' ? 'This message is conversational: answer briefly and directly, in the language the owner used. When the owner asks about life diary/external news, answer from `<life-log>` in this context first, not only memory search. Prefer `memory`, `propose_command`, and `propose_soul_edit`; when the owner asks you to build a small tool and `propose_plugin` is listed in your tools, use it and wait for the owner to confirm. If the owner asks you to check or do something, use the available tools directly; never say a mode or lane blocks you.' : '', this.shell.clock ? this.shell.clock.timeContextBlock(this.shell.now()) : '', this.selfStateBlock(), this.openCommitmentsBlock(), this.shell.goalContext(), facilities, this.firstContactBlock(), this.replyStyleBlock(), this.suspensionBlock()].filter(Boolean);
    return { pinned: pinned.join('\n\n'), tail: tail.join('\n\n') };
  }
  private firstContactBlock(): string {
    try {
      const db = this.shell.kernel.eventStore.getDatabase();
      const projectId = this.shell.config.projectId;
      const counts = db.query("SELECT COALESCE(SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END), 0) AS users, COALESCE(SUM(CASE WHEN role = 'assistant' THEN 1 ELSE 0 END), 0) AS assistants FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND role IN ('user', 'assistant')").get(projectId) as { users?: number; assistants?: number } | null;
      if (Number(counts?.users ?? 0) > 1 || Number(counts?.assistants ?? 0) > 0) return '';
      const row = db.query("SELECT payload_json FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND role = 'user' ORDER BY occurred_at DESC, global_seq DESC LIMIT 1").get(projectId) as { payload_json?: string } | null;
      let text = '';
      try { text = String((JSON.parse(row?.payload_json ?? '{}') as { text?: unknown }).text ?? '').trim(); } catch {}
      const greeting = /(?:你好|您好|嗨|哈喽|初次见面|第一次|新来的|在吗|\bhi\b|\bhello\b|こんにちは|はじめまして)/iu.test(text);
      const capability = /(?:你能|你会|你可以|能帮我|能做什么|做什么的|介绍一下|怎么用|你是谁|你的名字|what can you do|who are you|your name|何ができ|名前)/iu.test(text);
      if (!capability && !(greeting && text.length <= 24)) return '';
      const japanese = /[\u3040-\u30ff]/u.test(text);
      const english = !japanese && !/[\u3400-\u9fff]/u.test(text) && /[A-Za-z]/u.test(text);
      if (japanese) return '<first-contact>The owner is talking to you for the first time in Japanese. Answer in natural conversational Japanese only — 3 to 5 short sentences, no bullet list. In plain words say you can remember things for them, keep track of promises and reminders, look things up, and help with everyday tasks. Do not use English words, internal/technical terms, tool names, or jargon. This wording rule overrides the English system prompt.</first-contact>';
      if (english) return '<first-contact>The owner is talking to you for the first time in English. Answer in natural conversational English only — 3 to 5 short sentences, no bullet list. In plain words say you can remember things for them, keep track of promises and reminders, look things up, and help with everyday tasks. Do not use internal/technical terms (no "surfaced", "agent", "plugin", "soul", "proposing", "HTTP", "prompt"), tool names, or jargon. This wording rule overrides the English system prompt.</first-contact>';
      return '<first-contact>The owner is talking to you for the first time. Answer in natural conversational Simplified Chinese only — 3 to 5 short sentences, no bullet list. In plain words say you can remember things for them, keep track of promises and reminders, look things up, and help with everyday tasks. Do not use any English words or internal/technical terms (no "surfaced", "agent", "plugin", "soul", "proposing", "HTTP", "prompt", tool names, or an English name); if a technical word is needed, omit it. This wording rule overrides the English system prompt.</first-contact>';
    } catch { return ''; }
  }
  private openAssignmentBlock(): string {
    const assignment = this.shell.machine.runtime.openAssignment;
    if (!assignment || this.shell.hideAssignmentContext) return '';
    return [
      '<open-assignment>',
      `user-assigned task: ${assignment.text}`,
      assignment.stoppedStep ? `stopped at: ${assignment.stoppedStep}` : '',
      assignment.nextStep ? `next: ${assignment.nextStep}` : '',
      assignment.findings ? `confirmed findings: ${assignment.findings}` : '',
      '</open-assignment>',
    ].filter(Boolean).join('\n');
  }
  private suspensionBlock(): string {
    const suspension = this.shell.machine.runtime.suspension;
    if (!suspension || suspension.kind !== 'question' || suspension.question === undefined) return '';
    return [
      '<pending-question>',
      `you asked: ${suspension.question.text}`,
      suspension.question.contextRef ? `about: ${suspension.question.contextRef}` : '',
      "the user's next line is the answer; continue the open task from it.",
      '</pending-question>',
    ].filter(Boolean).join('\n');
  }
  private replyStyleBlock(): string {
    try {
      const directive = this.shell.backend.soul().audit.find((row) => row.reason?.startsWith(`${REPLY_STYLE_REASON}:`))?.reason?.slice(REPLY_STYLE_REASON.length + 2).trim() ?? '';
      return directive ? `<reply-style>\n${directive}\n</reply-style>` : '';
    } catch { return ''; }
  }
  private openCommitmentsBlock(): string {
    try {
      const now = this.shell.now();
      const userText = this.shell.currentRunUserText.trim();
      if (userText !== '' && !COMMITMENT_QUESTION_RE.test(userText)) return '';
      const generic = /(?:请|你|帮我|把|给我|所有|全部|列出来|列一下|列出|都列|全列|还有呢|下一页|展开|看看|查一下|有哪些|有什么|哪些|待办|承诺|答应|说好|约好|提醒|期限|截止|到期|安排|约定|事项|列表|清单|一下|出来|吧|呢|吗|了|的|都|还|有|和|跟|与|关于|什么时候|几点|之前|我|什么)/gu;
      const listedNames = [...new Set(userText.replace(generic, ' ').split(/[，,。；;！!？?：:\s]+/u).filter(Boolean).flatMap((part) => namedPeopleInText(part)))];
      const explicitAll = listedNames.length === 1
        && /(?:所有|全部|都列|全列)/u.test(userText)
        && !listedNames.some((name) => userText.includes(`${name}的`));
      const listAll = explicitAll || (listedNames.length === 0
        && userText.replace(generic, '').replace(/[\s，,。；;！!？?：:、]+/gu, '') === ''
        && /(?:所有|全部|列出|列一下|列出来|都列|全列|还有呢|下一页|哪些|有什么)/u.test(userText));
      const tokensOf = (value: string): Set<string> => {
        const tokens = new Set<string>();
        const lower = value.toLowerCase();
        for (const run of lower.match(/[\u3400-\u9fff]+/gu) ?? []) for (let index = 0; index + 1 < run.length; index += 1) tokens.add(run.slice(index, index + 2));
        for (const word of lower.match(/[a-z0-9_]{2,}/gu) ?? []) tokens.add(word);
        return tokens;
      };
      const queryTokens = tokensOf(userText);
      const promiseCue = /(?:承诺|答应|说好|约好|提醒|期限|截止|到期|待办|安排|约定|说过|说了|提到|聊过|remind|promise|commitment|deadline|due)/iu.test(userText);
      const visible = (entry: { content: string; recipient?: string }): boolean => {
        if (explicitAll) return true;
        if (listedNames.length > 0 && !listedNames.some((name) => entry.recipient ? entry.recipient.includes(name) : entry.content.includes(name))) return false;
        if (userText === '' || listAll) return true;
        const contentTokens = tokensOf(entry.content);
        for (const token of tokensOf(entry.recipient ?? '')) contentTokens.delete(token);
        let overlap = 0;
        for (const token of queryTokens) if (contentTokens.has(token)) overlap += 1;
        return overlap >= 2 || (promiseCue && Boolean(entry.recipient && userText.includes(entry.recipient)));
      };
      const due = (at?: number): string => at === undefined
        ? '无到期时间'
        : new Intl.DateTimeFormat('zh-CN', { timeZone: this.shell.config.timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
      const visibleEntries = (statuses: Array<'pending' | 'due_soon' | 'overdue' | 'completed' | 'cancelled'>) => this.shell.backend.visibleCommitmentEntries({
        projectId: this.shell.config.projectId,
        agentId: this.shell.config.agentId,
        now,
        limit: 100,
        statuses,
      }).filter(visible);
      const open = visibleEntries(['pending', 'due_soon', 'overdue']);
      const closed = visibleEntries(['completed', 'cancelled']);
      const totalOpen = open.length;
      const entries = open
        .sort((a, b) => { const ka = a.status === 'overdue' || (a.dueAt !== undefined && a.dueAt < now) ? 1 : 0; const kb = b.status === 'overdue' || (b.dueAt !== undefined && b.dueAt < now) ? 1 : 0; return ka - kb || (a.dueAt ?? Number.MAX_SAFE_INTEGER) - (b.dueAt ?? Number.MAX_SAFE_INTEGER); })
        .slice(0, 5);
      const recent = closed
        .filter((entry) => entry.closedAt !== undefined && now - entry.closedAt <= 10 * 60_000)
        .slice(0, 5);
      const blocks = [
        entries.length > 0 ? ['<open-commitments>', `- 共 ${totalOpen} 条，这里显示 ${entries.length} 条${totalOpen > entries.length ? `；还有 ${totalOpen - entries.length} 条，用 /commitments 查看全部` : ''}`, ...entries.map((entry) => {
          return `- ${due(entry.dueAt)}${entry.status === 'overdue' || (entry.dueAt !== undefined && entry.dueAt < now) ? ' [已过期]' : ''} · ${commitmentText(entry)}`;
        }), '</open-commitments>'].join('\n') : '',
        recent.length >= 2 ? ['<recently-closed>', ...recent.map((entry) => {
          return `- ${entry.status} · ${commitmentText(entry)}`;
        }), '</recently-closed>'].join('\n') : '',
      ].filter(Boolean);
      return blocks.join('\n');
    } catch {
      return '';
    }
  }
  private lifeBlock(at = this.shell.now()): string { try { const all = this.shell.lifeLoop.entries(100); if (all.length === 0) return '<life-log>none yet</life-log>'; const entries = all.slice(0, 20); return ['<life-log>', ...(all.length > entries.length ? [`共 ${all.length} 条，这里显示最近 ${entries.length} 条；更早的请用 /surfacing life 查看`] : []), ...entries.map((e) => `- ${new Date(e.at).toLocaleString('zh-CN', { timeZone: this.shell.config.timeZone })} · ${e.item}${e.source ? ` · 来源 ${e.source}` : ''} · ${e.summary}`), '</life-log>'].join('\n'); } catch { return ''; } } private selfStateBlock(): string {
    const now = this.shell.now();
    const context = this.shell.clock?.timeContext(now);
    const name = plain(readCompanionName(this.shell.config.dataDir) ?? this.shell.config.companionName, 80);
    const proposals = this.shell.currentProposals();
    const label = this.shell.modelLabel.trim();
    const memory = label === '' ? this.shell.statusFace.memoryModelHealth() : undefined;
    const model = label || `${memory!.route}/${memory!.model}`;
    const lines = ['<self-state>', `name: ${name}`, `model: ${model}`];
    const contextInfo = this.contextStatus();
    if (contextInfo) {
      lines.push(`context window: ${contextInfo.window} tokens (source: ${contextInfo.source}, ${capabilitySourceLabel(contextInfo.source)}; ${contextInfo.detail})`);
      lines.push(`max output: ${contextInfo.maxOutputTokens} tokens (source: ${contextInfo.maxOutputSource}, ${capabilitySourceLabel(contextInfo.maxOutputSource)}); output reserve: ${contextInfo.outputReserve}`);
      if (contextInfo.mode === 'explicit') {
        lines.push(`context budget this request: ${contextInfo.inputBudget} tokens (explicit contextSweetSpot override; model allocation plan not applied); recall limit ${contextInfo.recallLimit}`);
      } else {
        lines.push(`context budget this request: ${contextInfo.inputBudget} tokens (system ${contextInfo.allocation.system} / tools ${contextInfo.allocation.tools} / memory ${contextInfo.allocation.memory} / history ${contextInfo.allocation.history} / tool results ${contextInfo.allocation.toolResults}); recall limit ${contextInfo.recallLimit}; tool result fold threshold ${contextInfo.perToolResultTokens}`);
      }
      if (contextInfo.probe) lines.push(`capability probe: ${contextInfo.probe.state}${contextInfo.probe.nextRetryAt ? ` (next retry at ${new Date(contextInfo.probe.nextRetryAt).toISOString()})` : ''}`);
    }
    try {
      const first = this.shell.kernel.eventStore.getDatabase().query("SELECT MIN(occurred_at) AS at FROM memory_events WHERE project_id = ? AND event_type = 'RAW_EVENT_RECORDED' AND role = 'user'").get(this.shell.config.projectId) as { at?: number | null } | undefined;
      lines.push(first?.at ? `first memory: ${new Intl.DateTimeFormat('en-CA', { timeZone: this.shell.config.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(first.at))}` : 'first memory: none yet');
    } catch { lines.push('first memory: unknown'); }
    if (context?.nextWakeAt !== undefined) {
      const minutes = Math.round((context.nextWakeAt - now) / 60_000);
      const when = minutes <= 0 ? 'now' : minutes < 60 ? `in ${minutes} min` : minutes < 2_880 ? `in ${Math.round(minutes / 60)} hr` : `in ${Math.round(minutes / 1_440)} days`;
      lines.push(`next wake: ${formatWakeAt(context.nextWakeAt, context.timeZone, now)} (${when}) — ${wakeMeaning(context.nextWakeReason ?? '')}`);
    } else {
      lines.push('next wake: none scheduled');
    }
    lines.push(proposals.length === 0 ? 'pending proposals: none' : `pending proposals: ${proposals.length}`, ...proposals.map((proposal) => `- ${proposalTitle(proposal)}`)); lines.push(`plugins loaded: ${this.shell.pluginResults.filter((p) => p.status === 'loaded').map((p) => p.name ?? p.spec).join(', ') || 'none'}`);
    lines.push(`run budget: ${this.shell.config.runBudgetEnabled ? 'on' : 'off'}`, `today's tokens: ${this.shell.statusFace.dailySpent(now)} / ${this.shell.config.dailyBudget.maxTokensPerDay}`, '</self-state>');
    return lines.join('\n');
  }
  systemPrompt(): string {
    const { pinned, tail } = this.systemPromptSections();
    return [pinned, tail].filter(Boolean).join('\n\n');
  }
  private budgetPlan(): ContextBudgetPlan | undefined {
    if (this.shell.config.contextSweetSpotExplicit || !this.shell.modelRouter) return undefined;
    return this.shell.modelRouter.contextPlan;
  }
  targetTokens(): number {
    if (this.shell.config.contextSweetSpotExplicit) return this.shell.config.contextSweetSpot;
    return this.shell.modelRouter?.targetTokens ?? this.shell.config.contextSweetSpot;
  }
  memoryTokens(): number | undefined {
    return this.budgetPlan()?.lanes.memory;
  }
  recallLimit(): number {
    return this.budgetPlan()?.recallLimit ?? 3;
  }
  candidateBudget(): number {
    if (this.shell.config.contextSweetSpotExplicit) return 256;
    const plan = this.budgetPlan();
    if (!plan) return 256;
    return Math.max(256, Math.min(2048, Math.floor(plan.inputTokens / 512)));
  }
  fitLimits(): { requestBudgetTokens: number; perResultTokens: number; toolOutputTokens: number; historyTokens: number } | undefined {
    const plan = this.budgetPlan();
    if (!plan) return undefined;
    return {
      requestBudgetTokens: this.targetTokens(),
      perResultTokens: plan.perToolResultTokens,
      toolOutputTokens: plan.lanes.toolResults,
      historyTokens: plan.lanes.history,
    };
  }
  contextStatus(): ContextStatusView | undefined {
    const router = this.shell.modelRouter;
    if (!router) return undefined;
    const plan = router.contextPlan;
    const capability = plan.capability;
    const probe = capability.probe ?? null;
    if (this.shell.config.contextSweetSpotExplicit) {
      return {
        mode: 'explicit',
        explicitTarget: this.shell.config.contextSweetSpot,
        probe,
        model: this.shell.modelLabel,
        requestedModel: router.model,
        window: capability.contextWindow,
        maxOutputTokens: capability.maxOutputTokens,
        outputReserve: plan.outputReserve,
        inputBudget: this.shell.config.contextSweetSpot,
        source: capability.source,
        maxOutputSource: capability.maxOutputSource,
        detail: capability.detail,
        recallLimit: this.recallLimit(),
        perToolResultTokens: 0,
        allocation: { system: 0, tools: 0, memory: 0, history: 0, toolResults: 0 },
        actual: this.shell.lastContextUsage ?? null,
      };
    }
    return {
      mode: 'adaptive',
      probe,
      model: this.shell.modelLabel,
      requestedModel: router.model,
      window: capability.contextWindow,
      maxOutputTokens: capability.maxOutputTokens,
      outputReserve: plan.outputReserve,
      inputBudget: plan.inputTokens,
      source: capability.source,
      maxOutputSource: capability.maxOutputSource,
      detail: capability.detail,
      recallLimit: plan.recallLimit,
      perToolResultTokens: plan.perToolResultTokens,
      allocation: { ...plan.lanes },
      actual: this.shell.lastContextUsage ?? null,
    };
  }
  usageFromAccount(account: ContextAccount): ContextLaneUsage {
    const assembly = this.shell.lastLaneAssembly;
    const nonStable = assembly ? assembly.lanes.filter((lane) => !lane.stable).reduce((sum, lane) => sum + lane.tokens, 0) : 0;
    const memory = assembly ? Math.min(account.byRole.system, nonStable) : 0;
    const lanes = {
      system: account.systemTokens + Math.max(0, account.byRole.system - memory),
      tools: account.toolTokens,
      memory,
      history: account.byRole.user + account.byRole.assistant,
      toolResults: account.byRole.tool,
    };
    const total = account.totalTokens;
    const share = (value: number) => total > 0 ? Math.round((value / total) * 1_000) / 10 : 0;
    const percent = {
      system: share(lanes.system),
      tools: share(lanes.tools),
      memory: share(lanes.memory),
      history: share(lanes.history),
      toolResults: share(lanes.toolResults),
    };
    return { totalTokens: total, lanes, percent };
  }
  lanePinned(): string[] {
    return this.systemPromptSections().pinned.split('\n\n').filter(Boolean);
  }
  laneProfile(): string[] {
    try {
      return this.shell.kernel.profile
        .entries({ projectId: this.shell.config.projectId })
        .map((entry) => `${entry.ledger}/${entry.key}: ${entry.value}`);
    } catch (error) {
      this.shell.trace.append('profile_lane_failed', { message: error instanceof Error ? error.message : String(error) });
      return [];
    }
  }
  laneOpenLoops(query?: string, toolNames: readonly string[] = [], runId?: string): SessionContextItem[] {
    const items: SessionContextItem[] = [];
    const assignment = this.shell.machine.runtime.openAssignment;
    const assignmentText = this.openAssignmentBlock();
    if (assignment && assignmentText) {
      items.push({ id: `assignment:${assignment.id}`, text: assignmentText });
    }
    items.push(...this.lanePluginDossiers(query, toolNames));
    items.push(...this.laneChannelRecap(runId));
    items.push(...this.laneProcedures());
    for (const constraint of this.shell.machine.runtime.retainedConstraints ?? []) {
      items.push({ id: constraint.id, text: constraint.text, protected: true });
    }
    return items;
  }
  private laneChannelRecap(runId?: string): SessionContextItem[] {
    if (runId && this.recapCache?.runId === runId) return this.recapCache.item ? [this.recapCache.item] : [];
    const item = this.buildChannelRecap(runId);
    if (runId) this.recapCache = { runId, item };
    return item ? [item] : [];
  }
  private buildChannelRecap(runId?: string): SessionContextItem | undefined {
    const channel = this.shell.currentChannel;
    if (!channel) return undefined;
    const currentTurnId = runId ? `${runId}:0` : undefined;
    try {
      const turns = this.shell.backend.sessionTurns({
        projectId: this.shell.config.projectId,
        agentId: this.shell.config.agentId,
        sessionId: this.shell.config.sessionId,
        limit: CHANNEL_RECAP_SCAN,
      }).turns.filter((turn) =>
        turn.turnId !== currentTurnId
        && (turn.role === 'user' || turn.role === 'assistant')
        && turn.text.trim() !== '');
      const boundary = turns.findLastIndex((turn) => turn.role === 'user' && turn.channel === channel);
      const cross = turns.slice(boundary + 1).filter((turn) => turn.channel !== '' && turn.channel !== channel);
      if (cross.length === 0) return undefined;
      const groups = new Map<string, SessionTurn[]>();
      for (const turn of cross) {
        const key = turn.turnId || turn.eventId;
        groups.set(key, [...(groups.get(key) ?? []), turn]);
      }
      const selected = [...groups.values()].slice(-CHANNEL_RECAP_TURNS);
      const turnIds = new Set(selected.flat().map((turn) => turn.turnId));
      const calls = this.shell.backend.sessionToolCalls({
        projectId: this.shell.config.projectId,
        agentId: this.shell.config.agentId,
        sessionId: this.shell.config.sessionId,
        since: selected[0]![0]!.occurredAt,
      }).filter((call) => turnIds.has(call.turnId) && call.toolName !== 'declare_task');
      const callsByTurn = new Map<string, string[]>();
      for (const call of calls) {
        const input = compactToolInput(call.input);
        callsByTurn.set(call.turnId, [...(callsByTurn.get(call.turnId) ?? []), input ? `工具 ${call.toolName}: ${input}` : `工具 ${call.toolName}`]);
      }
      const lines = [`<channel-recap channel="${channel}">`, '你在其他渠道的近期活动，只作背景；除非主人问起，不要逐条复述。'];
      for (const group of selected) {
        const first = group[0]!;
        lines.push(`- ${first.channel} · ${new Date(first.occurredAt).toISOString()}`);
        const toolLines = (callsByTurn.get(first.turnId) ?? []).slice(0, CHANNEL_RECAP_TOOLS_PER_TURN);
        for (const turn of group) {
          if (turn.role === 'assistant' && toolLines.length > 0) lines.push(...toolLines.splice(0));
          lines.push(`${turn.role === 'user' ? '用户' : '同伴'}：${exactLinePrefix(turn.text, CHANNEL_RECAP_TEXT_CHARS)}`);
        }
        if (toolLines.length > 0) lines.push(...toolLines);
      }
      lines.push('</channel-recap>');
      return { id: `channel-recap:${selected.at(-1)!.at(-1)!.eventId}`, text: lines.join('\n') };
    } catch (error) {
      this.shell.trace.append('channel_recap_failed', { message: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }
  private lanePluginDossiers(query: string | undefined, toolNames: readonly string[]): SessionContextItem[] {
    const mentioned = (query ?? '').toLowerCase();
    const called = new Set(toolNames);
    this.pluginDossiers ??= currentPluginDossiers(this.shell.trace);
    const registered = new Set(this.shell.config.plugins);
    const matched = this.pluginDossiers
      .filter((dossier) => registered.has(dossier.sourcePath))
      .filter((dossier) => mentioned.includes(dossier.name.toLowerCase()) || dossier.tools.some((tool) => called.has(tool)));
    if (matched.length === 0) return [];
    const records = this.shell.trace.read();
    return matched.map((dossier) => ({ id: dossier.id, text: this.renderPluginDossier(dossier, records) }));
  }
  private renderPluginDossier(dossier: PluginDossier, records: readonly TraceRecord[]): string {
    const incidents = records
      .filter((record) => (record.kind === 'plugin_failed' && record.name === dossier.name)
        || (record.kind === 'plugin_health_failed' && (record.id === dossier.proposalId || record.name === dossier.name)))
      .map((record) => `incident: ${new Date(record.at).toISOString()} ${record.kind} ${String(record.message ?? record.reason ?? '')}`);
    return [
      `<plugin-dossier name="${dossier.name}">`,
      `purpose: ${dossier.purpose}`,
      `decision (llm_inference): ${dossier.decision.text}`,
      `interface: provide=[${dossier.permissions.provide.join(', ')}] inject=[${dossier.permissions.inject.join(', ')}] tools=[${dossier.tools.join(', ')}] commands=[${dossier.commands.join(', ')}]`,
      `permissions.data=[${dossier.permissions.data.join(', ')}]`,
      `limitations: ${dossier.limitations.join('; ') || '（未记录）'}`,
      `installed: ${new Date(dossier.installedAt).toISOString()} · proposal ${dossier.proposalId} · v${dossier.version}${dossier.supersedes ? ` supersedes ${dossier.supersedes}` : ''}`,
      `source: ${dossier.sourcePath} sha256=${dossier.sourceSha256} ${this.sourceState(dossier)}`,
      ...incidents,
      '</plugin-dossier>',
    ].join('\n');
  }
  private sourceState(dossier: PluginDossier): string {
    try {
      const current = createHash('sha256').update(readFileSync(dossier.sourcePath)).digest('hex');
      return current === dossier.sourceSha256 ? 'verified' : `mismatch current=${current}`;
    } catch {
      return 'missing';
    }
  }
  laneProcedures(): SessionContextItem[] {
    const assignment = this.shell.machine.runtime.openAssignment;
    if (!assignment || this.shell.hideAssignmentContext) return [];
    try {
      const assembly = this.shell.backend.assembleTaskProcedures({
        projectId: this.shell.config.projectId,
        task: assignment.text,
      });
      return assembly.items
        .filter((item) => item.kind === 'procedure')
        .map((item) => {
          const anchor = item.sourceRefs[0]?.eventId;
          return {
            id: `procedure:${item.entryId}`,
            text: item.text,
            ...(item.mandatory ? { protected: true } : {}),
            ...(anchor === undefined ? {} : {
              sourceRefs: item.sourceRefs
                .map((ref) => ref.eventId)
                .filter((id): id is string => typeof id === 'string' && id !== ''),
              anchorEvent: anchor,
              sourceLocator: `read mem:${anchor}`,
            }),
          };
        });
    } catch (error) {
      this.shell.trace.append('procedure_lane_failed', {
        message: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
  laneDigestStubs(): SessionDigestEntry[] {
    this.materializeTaskProcedure(false);
    this.materializeTaskEndStub(undefined, undefined, this.shell.machine.activeRunId);
    return [...(this.shell.machine.runtime.taskStubs ?? [])];
  }
  materializeTaskProcedure(final: boolean): void {
    const pending = this.shell.machine.runtime.lastEndedTask;
    const declaration = pending?.procedure;
    if (!pending || !declaration) return;
    let calls: SessionToolCall[];
    try {
      calls = this.shell.backend.sessionToolCalls({
        projectId: this.shell.config.projectId,
        agentId: this.shell.config.agentId,
        sessionId: this.shell.config.sessionId,
        since: pending.startedAt,
      });
    } catch (error) {
      this.shell.trace.append('task_procedure_failed', {
        assignmentId: pending.assignmentId,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    let sourceEventId: string | undefined;
    try {
      const row = this.shell.kernel.eventStore.getDatabase().query(
        "SELECT event_id FROM memory_events WHERE project_id = ? AND session_id = ? AND role = 'user' AND event_type = 'RAW_EVENT_RECORDED' AND occurred_at >= ? AND occurred_at <= ? ORDER BY occurred_at DESC, global_seq DESC LIMIT 1",
      ).get(this.shell.config.projectId, this.shell.config.sessionId, pending.startedAt - 60_000, pending.endedAt) as { event_id?: string } | undefined;
      sourceEventId = row?.event_id;
    } catch {
      sourceEventId = undefined;
    }
    const evidence = procedureEvidenceOf(calls);
    if (!evidence) {
      if (final) {
        this.shell.machine.updateRuntime({ lastEndedTask: { ...pending, procedure: undefined } });
        this.shell.trace.append('task_procedure_skipped', { assignmentId: pending.assignmentId, reason: 'no_trace_evidence' });
      }
      return;
    }
    if (this.taskProcedureWritten(evidence.declarationEventId)) {
      try {
        this.shell.kernel.procedures.compile({ projectId: this.shell.config.projectId, now: this.shell.now() });
      } catch (error) {
        this.shell.trace.append('task_procedure_failed', {
          assignmentId: pending.assignmentId,
          message: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      this.shell.machine.updateRuntime({ lastEndedTask: { ...pending, procedure: undefined } });
      this.shell.trace.append('task_procedure_duplicate_skipped', {
        assignmentId: pending.assignmentId,
        declarationEventId: evidence.declarationEventId,
      });
      return;
    }
    try {
      this.shell.kernel.recordTaskEvent({
        projectId: this.shell.config.projectId,
        workspaceId: this.shell.config.projectId,
        threadId: this.shell.config.sessionId,
        sessionId: this.shell.config.sessionId,
        ...(pending.turnId ? { turnId: pending.turnId } : {}),
        title: `${declaration.domain}/${declaration.key}`,
        content: `task completed: ${declaration.domain}/${declaration.key} (${evidence.steps.length} tool calls)`,
        occurredAt: this.shell.now(),
        sourceId: `${this.shell.config.agentId}:${this.shell.config.sessionId}`,
        metadata: {
          sourceAgent: this.shell.config.agentId,
          source: 'companion-shell',
          kind: 'task-procedure',
          procedure: {
            domain: declaration.domain,
            key: declaration.key,
            checklist: declaration.checklist,
            outcome: 'succeeded',
            steps: evidence.steps,
            tools: evidence.tools,
            declarationEventId: evidence.declarationEventId,
            ...(sourceEventId ? { sourceEventId } : {}),
          },
        },
      });
      this.shell.kernel.procedures.compile({ projectId: this.shell.config.projectId, now: this.shell.now() });
    } catch (error) {
      this.shell.trace.append('task_procedure_failed', {
        assignmentId: pending.assignmentId,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.shell.machine.updateRuntime({ lastEndedTask: { ...pending, procedure: undefined } });
    this.shell.trace.append('task_procedure_written', {
      assignmentId: pending.assignmentId,
      domain: declaration.domain,
      key: declaration.key,
      steps: evidence.steps.length,
      tools: evidence.tools,
    });
  }
  private taskProcedureWritten(declarationEventId: string): boolean {
    try {
      return this.shell.backend.taskProcedureRecorded({
        projectId: this.shell.config.projectId,
        declarationEventId,
      });
    } catch (error) {
      this.shell.trace.append('task_procedure_lookup_failed', {
        declarationEventId,
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }
  materializeTaskEndStub(turnId?: string, runId?: string, deferRunId?: string): void {
    const pending = this.shell.machine.runtime.lastEndedTask;
    if (!pending) return;
    if (deferRunId !== undefined && pending.runId === deferRunId) return;
    const resolvedTurnId = pending.turnId
      ?? (pending.runId !== undefined && pending.runId === runId ? turnId : undefined);
    if (!resolvedTurnId) {
      if (this.shell.now() - pending.endedAt > TASK_STUB_RETRY_MS) {
        this.shell.machine.updateRuntime({ lastEndedTask: undefined });
        this.shell.trace.append('task_stub_skipped', { assignmentId: pending.assignmentId, reason: 'no_turn_id' });
      }
      return;
    }
    let turns: SessionTurn[];
    try {
      turns = this.shell.backend.sessionTurns({
        projectId: this.shell.config.projectId,
        agentId: this.shell.config.agentId,
        sessionId: this.shell.config.sessionId,
      }).turns;
      const previous = previousSessionLaneId(this.shell.config.sessionId);
      if (previous) {
        turns = [...this.shell.backend.sessionTurns({
          projectId: this.shell.config.projectId,
          agentId: this.shell.config.agentId,
          sessionId: previous,
        }).turns, ...turns];
      }
    } catch (error) {
      this.shell.trace.append('task_stub_failed', {
        assignmentId: pending.assignmentId,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const stub = buildTaskStub(turns, {
      startedAt: pending.startedAt,
      turnId: resolvedTurnId,
    });
    if (!stub) {
      if (this.shell.now() - pending.endedAt > TASK_STUB_RETRY_MS) {
        this.shell.machine.updateRuntime({ lastEndedTask: undefined });
        this.shell.trace.append('task_stub_skipped', { assignmentId: pending.assignmentId, reason: 'no_ledger_turn' });
      }
      return;
    }
    const byId = new Map<string, SessionDigestEntry>();
    for (const entry of [...(this.shell.machine.runtime.taskStubs ?? []), stub]) byId.set(entry.entryId, entry);
    const taskStubs = [...byId.values()].slice(-MAX_TASK_STUBS);
    this.shell.machine.updateRuntime({ taskStubs, lastEndedTask: undefined });
    this.shell.trace.append('task_stub_written', {
      assignmentId: pending.assignmentId,
      entryId: stub.entryId,
      sourceRefs: stub.sourceRefs,
      chars: stub.text.length,
    });
  }
  private soulText(): string {
    try {
      return this.shell.kernel.soul.read(this.shell.config.agentId)?.content ?? '';
    } catch (error) {
      if (!this.soulFailureTraced) {
        this.soulFailureTraced = true;
        this.shell.trace.append('soul_read_failed', { message: error instanceof Error ? error.message : String(error) });
      }
      return '';
    }
  }
  recordPrompt(input: {
    runId: string;
    sessionId: string;
    text: string;
    sourceRefs?: Array<{ eventId?: string; sourceId?: string; contentHash?: string }>;
  }): void {
    const marked = this.redactor.mark(input.text);
    const textId = this.shell.stateLedger.record('prompt.text', marked.value, input.sourceRefs);
    this.shell.trace.append('run_prompt', {
      runId: input.runId,
      sessionId: input.sessionId,
      chars: input.text.length,
      textId,
      ...marked.metadata,
    });
  }
}
function replyStyleDirective(text: string): boolean {
  return !/^(?:为什么|为何|怎么|是不是)|[?？]$|吗[。.!！]?$/u.test(text.trim()) && (REPLY_STYLE_RE.test(text) || REPLY_FORMAT_RE.test(text)) && REPLY_REQUEST_RE.test(text);
}
function buildTaskStub(
  turns: readonly SessionTurn[],
  input: { startedAt: number; turnId: string },
): SessionDigestEntry | undefined {
  const taskTurns = turns.filter((turn) => turn.occurredAt >= input.startedAt);
  if (taskTurns.length === 0) return undefined;
  const currentUser = taskTurns.find((turn) => turn.turnId === input.turnId && turn.role === 'user');
  if (!currentUser) return undefined;
  const currentAssistant = taskTurns.find((turn) => turn.turnId === input.turnId && turn.role === 'assistant');
  const priorAssistant = [...taskTurns.slice(0, taskTurns.indexOf(currentUser))].reverse().find((turn) => turn.role === 'assistant');
  const opening = taskTurns.find((turn) => turn.role === 'user') ?? taskTurns[0]!;
  const closing = priorAssistant ?? currentAssistant ?? opening;
  const quotes: Array<{ label: string; turn: SessionTurn }> = [];
  const seen = new Set<string>();
  const add = (label: string, turn: SessionTurn | undefined): void => {
    if (!turn || seen.has(turn.eventId)) return;
    seen.add(turn.eventId);
    quotes.push({ label, turn });
  };
  add('任务', opening);
  add('做了什么', priorAssistant);
  add(priorAssistant ? '收束' : '做了什么', currentAssistant);
  const text = quotes
    .map((quote) => `${quote.label}：${exactLinePrefix(quote.turn.text, MAX_TASK_STUB_QUOTE_CHARS)}`)
    .join(' · ');
  return {
    entryId: `digest:${closing.eventId}`,
    kind: 'turn',
    sessionId: closing.sessionId,
    occurredAt: closing.occurredAt,
    speaker: closing.speaker,
    text,
    sourceRefs: [...new Set([closing.eventId, ...quotes.map((quote) => quote.turn.eventId)])],
    anchor: digestAnchors(text).length > 0,
  };
}
function procedureEvidenceOf(calls: readonly SessionToolCall[]): { steps: string[]; tools: string[]; declarationEventId: string } | undefined {
  const end = calls.findIndex((call) =>
    call.toolName === 'declare_task'
    && (call.input as { action?: unknown } | undefined)?.action === 'end');
  if (end < 0) return undefined;
  const ordered = calls.slice(0, end).filter((call) => call.toolName !== 'declare_task');
  if (ordered.length === 0) return undefined;
  const steps = ordered.slice(0, 16).map((call) => {
    const input = compactToolInput(call.input);
    return input ? `${call.toolName}: ${input}` : call.toolName;
  });
  const tools = [...new Set(ordered.map((call) => call.toolName))].slice(0, 8);
  return { steps, tools, declarationEventId: calls[end]!.eventId };
}
function compactToolInput(input: unknown): string {
  if (input === undefined) return '';
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  if (!text) return '';
  const oneLine = text.replace(/\s+/gu, ' ').trim();
  return oneLine.length <= 120 ? oneLine : `${oneLine.slice(0, 119)}…`;
}
function exactLinePrefix(text: string, limit: number): string {
  const line = text.split('\n').find((candidate) => candidate.trim() !== '') ?? text;
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
}
function plain(value: string, limit: number): string {
  const text = value.replace(/\b(?:wake|proposal|plugin-proposal|credential)-[a-z0-9]+(?:-[a-z0-9]+)*\b/giu, '').replace(/\s+/gu, ' ').trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}
function wakeMeaning(reason: string): string {
  if (reason === 'idle_checkin') return 'my own idle check-in, not a message to you';
  if (reason === 'morning_after_dream') return 'my morning check-in after dreaming, not a message to you';
  if (reason.startsWith('upgrade_report:')) return 'the upgrade report I promised you, not a new message';
  return `my own scheduled check-in: ${plain(reason, 80) || 'scheduled'}`;
}
function proposalTitle(proposal: { kind?: string; command: string; args: string; reason: string; credential?: { service: string } }): string {
  const title = proposal.kind === 'plugin' ? `插件「${plain(proposal.args || proposal.reason, 40)}」` : proposal.kind === 'credential' ? `凭据「${plain(proposal.credential?.service ?? proposal.args, 40)}」` : `/${proposal.command}`;
  return `${title} — ${plain(proposal.reason, 70)}`;
}
