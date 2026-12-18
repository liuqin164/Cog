import { readWriteToken, rejectWriteToken, saveWriteToken } from '/observatory/token-store.js';
const storedLang = localStorage.getItem('cog-observatory-lang');
let uiLang = ['zh', 'ja', 'en'].includes(storedLang || '') ? storedLang : 'zh';
if (storedLang !== null && storedLang !== uiLang) localStorage.setItem('cog-observatory-lang', uiLang);
const T = (zh, ja, en) => uiLang === 'ja' ? ja : uiLang === 'en' ? en : zh;
function localizeDynamic(message) {
  const text = String(message ?? '');
  if (text === '已确认。') return T('已确认。', '確認しました。', 'Confirmed.');
  if (text === '已作废。') return T('已作废。', '破棄しました。', 'Discarded.');
  if (text === '已执行。') return T('已执行。', '実行しました。', 'Executed.');
  if (text === '未执行。') return T('未执行。', '実行しませんでした。', 'Not executed.');
  if (text === '没有可重发的未送达消息。') return T('没有可重发的未送达消息。', '再送できる未送達メッセージはありません。', 'No undelivered message to resend.');
  if (text === '没有到期的承诺可以顺延。') return T('没有到期的承诺可以顺延。', '延期できる期限付きの約束はありません。', 'No due promise to snooze.');
  if (text === '已转为打算，不再提醒。') return T('已转为打算，不再提醒。', '予定として扱い、もう通知しません。', 'Moved to plans; no more reminders.');
  if (text === '已不记这条。') return T('已不记这条。', 'この内容は覚えません。', 'Not remembering this.');
  if (text === '已确认承诺') return T('已确认承诺', '約束を確認しました', 'Promise confirmed');
  if (text.startsWith('已确认承诺：')) { const rest = text.slice('已确认承诺：'.length); return T(`已确认承诺：${rest}`, `約束を確認しました：${rest}`, `Promise confirmed: ${rest}`); }
  if (text.startsWith('回复失败：')) { const rest = text.slice('回复失败：'.length); return T(`回复失败：${rest}`, `返信失敗：${rest}`, `Reply failed: ${rest}`); }
  if (text.startsWith('回执处理失败：')) { const rest = text.slice('回执处理失败：'.length); return T(`回执处理失败：${rest}`, `領収書処理失敗：${rest}`, `Receipt handling failed: ${rest}`); }
  if (text.startsWith('顺延失败：')) { const rest = text.slice('顺延失败：'.length); return T(`顺延失败：${rest}`, `延期失敗：${rest}`, `Snooze failed: ${rest}`); }
  if (text.startsWith('没找到到期的承诺：')) { const rest = text.slice('没找到到期的承诺：'.length); return T(`没找到到期的承诺：${rest}`, `期限付きの約束が見つかりません：${rest}`, `No due promise found: ${rest}`); }
  const snoozed = /^已顺延「(.*)」到 (.*)。$/u.exec(text);
  if (snoozed) return T(`已顺延「${snoozed[1]}」到 ${snoozed[2]}。`, `「${snoozed[1]}」を ${snoozed[2]} に順延しました。`, `Snoozed "${snoozed[1]}" until ${snoozed[2]}.`);
  const resent = /^已重发未送达消息（(.*)）。$/u.exec(text);
  if (resent) return T(`已重发未送达消息（${resent[1]}）。`, `未送達メッセージを再送しました（${resent[1]}）。`, `Resent undelivered message (${resent[1]}).`);
  return text;
}
function stateLabel(value) {
  switch (String(value ?? '').toUpperCase()) {
    case 'RUNNING': return T('思考中', '考え中', 'Thinking');
    case 'SUSPENDED': return T('已暂停', '一時停止', 'Suspended');
    case 'DORMANT': return T('休眠', '休止', 'Dormant');
    case 'WAKING': return T('唤醒中', '起動中', 'Waking');
    case 'DREAMING': return T('梦境中', '夢処理中', 'Dreaming');
    default: return T('在线', 'オンライン', 'Online');
  }
}
const langHooks = [];
function onLang(fn) { langHooks.push(fn); fn(); }
const slot = document.getElementById('view-chat');
if (slot && !document.getElementById('messages')) {
  slot.innerHTML = `
    <div class="chat-status"><span id="state">${T('未连接','未接続','Disconnected')}</span><span id="stage"></span><span id="turn-tokens"></span><span id="context-use"></span><span id="assignment"></span></div>
    <main id="messages" aria-live="polite"><div class="daymark" id="daymark"></div></main>
    <div id="token-bar" class="hidden">
      <input id="token" type="password" placeholder="${T('8 位配对码','8桁のペアリングコード','8-digit pairing code')}" autocomplete="off" spellcheck="false">
      <button id="token-save" type="button">${T('配对','ペアリング','Pair')}</button>
      <button id="token-mode" type="button">${T('改用令牌粘贴','トークン貼り付けに切替','Use token paste')}</button>
      <div id="token-help" class="token-help"></div>
    </div>
    <footer class="composer">
      <div class="composer-inner">
        <div class="composer-box">
          <textarea id="text" rows="1" placeholder="${T('跟同伴说话…（Enter 发送）','相棒と話す…（Enter で送信）','Talk to your companion… (Enter to send)')}" aria-label="${T('输入消息','メッセージを入力','Message input')}"></textarea>
          <button id="attach-btn" class="model-route" type="button" title="${T('添加图片','画像を追加','Add image')}">${T('图','図','Img')}</button><input id="image-file" type="file" accept="image/*" multiple hidden>
          <button id="model-route" class="model-route" type="button" aria-haspopup="listbox">${T('模型','モデル','Model')}</button>
          <div id="model-menu" class="model-menu" role="listbox" hidden></div>
          <button id="send" class="send-btn" type="button" aria-label="${T('发送','送信','Send')}">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>
          </button>
        </div>
        <div class="hint">${T('Enter 发送 · Shift+Enter 换行','Enter で送信 · Shift+Enter で改行','Enter to send · Shift+Enter for newline')}</div>
      </div>
    </footer>
    <div id="modal" class="hidden">
      <div class="sheet">
        <div class="bar"><button id="modal-close" type="button">${T('关闭','閉じる','Close')}</button></div>
        <iframe id="modal-frame" title="${T('保密输入面','秘匿入力面','Secret input')}"></iframe>
      </div>
    </div>`;
}

const companion = window.__COGMEM_COMPANION__ ?? { name: 'Cog', avatar: 'C' };
let token = readWriteToken();
let pairing = true;
let active = null;
let oldestCursor = 0;
let hasMore = false;
let loadingOlder = false;
let failedInbound = 0;

const messages = document.getElementById('messages');
const state = document.getElementById('state');
const stage = document.getElementById('stage');
const tokenBar = document.getElementById('token-bar');
const tokenInput = document.getElementById('token');
const tokenModeButton = document.getElementById('token-mode');
const tokenHelp = document.getElementById('token-help');
const text = document.getElementById('text');
const send = document.getElementById('send');
const attachBtn = document.getElementById('attach-btn');
const imageFile = document.getElementById('image-file');
let pendingAttachments = [];
function addAttachment(file) { if (!file || !file.type.startsWith('image/')) return; const reader = new FileReader(); reader.onload = () => { pendingAttachments.push({ kind: 'image', dataUrl: String(reader.result) }); addNotice(T(`已添加图片（${pendingAttachments.length}）`, `画像を追加しました（${pendingAttachments.length}）`, `Image added (${pendingAttachments.length})`)); }; reader.readAsDataURL(file); }
if (attachBtn && imageFile) { attachBtn.addEventListener('click', () => imageFile.click()); imageFile.addEventListener('change', () => { for (const file of imageFile.files || []) addAttachment(file); imageFile.value = ''; }); }
text.addEventListener('paste', (event) => { const items = event.clipboardData?.items || []; for (const item of items) { if (item.kind === 'file' && item.type.startsWith('image/')) { const file = item.getAsFile(); if (file) { event.preventDefault(); addAttachment(file); } } } });
const modal = document.getElementById('modal');
const modalFrame = document.getElementById('modal-frame');
const daymark = document.getElementById('daymark');

function updateDaymark() {
  const now = new Date();
  daymark.textContent = `${T('今天','今日','Today')} · ${now.getMonth() + 1} ${T('月','月','/')} ${now.getDate()} ${T('日','日','')} ${T('周','曜','')}${T('日一二三四五六','日月火水木金土','SMTWTFS')[now.getDay()]}`;
}
updateDaymark();

function el(tag, className, textContent) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined) node.textContent = textContent;
  return node;
}

function syncTokenBar() {
  tokenBar.classList.toggle('hidden', Boolean(token));
}

function syncTokenMode() {
  tokenInput.placeholder = pairing ? T('8 位配对码', '8桁のペアリングコード', '8-digit pairing code') : 'observatory-token';
  document.getElementById('token-save').textContent = pairing ? T('配对', 'ペアリング', 'Pair') : T('保存令牌', 'トークンを保存', 'Save token');
  tokenModeButton.textContent = pairing ? T('改用令牌粘贴', 'トークン貼り付けに切替', 'Use token paste') : T('改用配对码', 'ペアリングコードに切替', 'Use pairing code');
  tokenHelp.textContent = T(`配对码在安装或启动输出里；也可以用 ${companion.tokenPath || '<dataDir>/observatory-token'} 的内容粘贴。`, `ペアリングコードはインストールまたは起動出力にあります；${companion.tokenPath || '<dataDir>/observatory-token'} の内容を貼り付けても使えます。`, `The pairing code is in the install or startup output; you can also paste the contents of ${companion.tokenPath || '<dataDir>/observatory-token'}.`);
}
function localizeStatic() {
  const textEl = document.getElementById('text'); if (!textEl) return;
  textEl.placeholder = T('跟同伴说话…（Enter 发送）', '相棒と話す…（Enter で送信）', 'Talk to your companion… (Enter to send)');
  textEl.setAttribute('aria-label', T('输入消息', 'メッセージを入力', 'Message input'));
  const attach = document.getElementById('attach-btn'); if (attach) { attach.title = T('添加图片', '画像を追加', 'Add image'); attach.textContent = T('图', '図', 'Img'); }
  document.getElementById('send')?.setAttribute('aria-label', T('发送', '送信', 'Send'));
  const hint = document.querySelector('.composer .hint'); if (hint) hint.textContent = T('Enter 发送 · Shift+Enter 换行', 'Enter で送信 · Shift+Enter で改行', 'Enter to send · Shift+Enter for newline');
  const close = document.getElementById('modal-close'); if (close) close.textContent = T('关闭', '閉じる', 'Close');
  const frame = document.getElementById('modal-frame'); if (frame) frame.title = T('保密输入面', '秘匿入力面', 'Secret input');
  const model = document.getElementById('model-route'); if (model && !modelActive) model.textContent = T('模型', 'モデル', 'Model');
  updateDaymark(); syncTokenMode();
}

function scroll() {
  messages.scrollTop = messages.scrollHeight;
}

function showState(label) {
  state.textContent = failedInbound > 0 ? `${label} · ${T('未送达', '未送達', 'Undelivered')} ${failedInbound}` : label;
}
function showStage(label) {
  if (stage) stage.textContent = label || '';
}

function clock(at) {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function addMessage(role, textContent, prepend, at) {
  const row = el('div', `msg ${role}`);
  const body = el('div', 'msg-body');
  const bubble = el('div', 'bubble', textContent);
  if (role === 'notice') {
    body.append(bubble);
    row.append(body);
  } else {
    const who = el('div', 'who', `${role === 'assistant' ? companion.name : T('你','あなた','You')}${at || !prepend ? ` · ${clock(at ?? Date.now())}` : ''}`);
    body.append(who, bubble);
    const avatar = el('span', 'avatar', role === 'assistant' ? companion.avatar : T('你','你','Y'));
    row.append(...(role === 'user' ? [body, avatar] : [avatar, body]));
  }
  if (prepend) messages.insertBefore(row, daymark.nextSibling);
  else {
    messages.append(row);
    scroll();
  }
  return row;
}

function addNotice(textContent) {
  addMessage('notice', localizeDynamic(textContent));
}

function addProvenance(row, provenance) {
  if (!Array.isArray(provenance) || provenance.length === 0) return;
  const chips = el('div', 'chips');
  for (const node of provenance) {
    const chip = el('a', 'chip');
    chip.href = `/observatory/#node=${encodeURIComponent(node.id)}`;
    chip.target = '_blank';
    chip.rel = 'noopener';
    const dot = el('span', 'dot');
    dot.style.color = node.color || node.role || 'var(--gold)';
    chip.append(dot, node.label || node.id);
    chips.append(chip);
  }
  (row.querySelector('.msg-body') || row).append(chips);
}

function addCard(title, body, actions) {
  const card = el('div', 'card');
  card.append(el('h2', '', title));
  card.append(el('p', '', body));
  if (actions) {
    const bar = el('div', 'actions');
    for (const action of actions) {
      const button = el('button', action.primary ? 'primary' : '', action.label);
      button.type = 'button';
      button.addEventListener('click', () => {
        for (const other of bar.querySelectorAll('button')) other.disabled = true;
        action.run(card);
      });
      bar.append(button);
    }
    card.append(bar);
  }
  messages.append(card);
  scroll();
  return card;
}

function showResult(card, textContent, ok) {
  let result = card.querySelector('.p-status') || card.querySelector('.result');
  if (!result) {
    result = el('div', 'result');
    card.append(result);
  }
  if (result.classList.contains('p-status')) {
    result.classList.add('show', ok ? 'ok' : 'no');
    result.classList.remove(ok ? 'no' : 'ok');
  }
  result.textContent = localizeDynamic(textContent);
  result.style.color = ok ? '' : 'var(--warn)';
}

async function post(path, body) {
  if (!token) throw new Error(T('先完成配对或填写 observatory-token', '先にペアリングを完了するか observatory-token を入力してください', 'Pair first or enter observatory-token'));
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-observatory-token': token },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (rejectWriteToken(response)) {
      token = '';
      pairing = true;
      tokenInput.value = '';
      syncTokenBar();
      syncTokenMode();
      throw new Error(T('写入令牌已失效：重新配对或粘贴 observatory-token 的内容。', '書き込みトークンが無効です：再ペアリングするか、observatory-token の内容を貼り付けてください。', 'Write token is invalid: pair again or paste the contents of observatory-token.'));
    }
    throw new Error(localizeDynamic(payload.message || payload.error || payload.text || `HTTP ${response.status}`));
  }
  return payload;
}

function commandProposalCard(proposal) {
  if (proposal.status && proposal.status !== 'pending') {
    addNotice(proposal.rejectedReason || proposal.resultText || T('提议已结束。', '提案は終了しました。', 'Proposal ended.'));
    return;
  }
  const run = (card, action, ok) => post('/channel/web/proposal', { id: proposal.id, action })
    .then((result) => showResult(card, result.text, ok(result)))
    .catch((error) => showResult(card, error.message, false));
  const card = addCard(`${T('提议', '提案', 'Proposal')} /${proposal.command || ''}${proposal.args ? ` ${proposal.args}` : ''}`, proposal.reason || '', [
    { label: T('确认执行', '実行を確認', 'Confirm execution'), primary: true, run: (target) => run(target, 'confirm', (result) => result.ok) },
    { label: T('作废', '破棄', 'Discard'), run: (target) => run(target, 'discard', () => true) },
  ]);
  card.dataset.proposal = proposal.id;
  onLang(() => { if (!card.isConnected) return; card.querySelector('h2').textContent = `${T('提议', '提案', 'Proposal')} /${proposal.command || ''}${proposal.args ? ` ${proposal.args}` : ''}`; const buttons = card.querySelectorAll('.actions button'); if (buttons[0]) buttons[0].textContent = T('确认执行', '実行を確認', 'Confirm execution'); if (buttons[1]) buttons[1].textContent = T('作废', '破棄', 'Discard'); });
}

function proposalCard(proposal) {
  const existing = [...document.querySelectorAll('.card[data-proposal], .proposal[data-proposal]')]
    .find((card) => card.dataset.proposal === proposal.id);
  if (existing) {
    if (!proposal.status || proposal.status === 'pending') return;
    for (const button of existing.querySelectorAll('.actions button, .p-actions button')) button.disabled = true;
    if (proposal.status === 'discarded') showResult(existing, T('已作废。', '破棄しました。', 'Discarded.'), true);
    else if (proposal.status === 'rejected') showResult(existing, proposal.rejectedReason || proposal.resultText || T('已拒绝。', '拒否しました。', 'Rejected.'), false);
    else showResult(existing, proposal.resultText || T('已执行。', '実行しました。', 'Executed.'), true);
    return;
  }
  if (proposal.kind === 'credential') {
    const fields = (proposal.credential?.fields ?? []).map((field) => field.label || field.name);
    const card = addCard(
      `${T('凭据请求', '認証情報リクエスト', 'Credential request')}：${proposal.credential?.service ?? ''}`,
      `${proposal.reason || proposal.credential?.purpose || ''}\n${T('字段', 'フィールド', 'Fields')}：${fields.join(T('、', '、', ', ')) || T('（无）', '（なし）', '(none)')}`,
      [{
        label: T('打开保密输入面', '秘匿入力面を開く', 'Open secret input'),
        primary: true,
        run: () => openModal('/observatory/#credentials'),
      }],
    );
    card.dataset.proposal = proposal.id;
    onLang(() => { if (!card.isConnected) return; card.querySelector('h2').textContent = `${T('凭据请求', '認証情報リクエスト', 'Credential request')}：${proposal.credential?.service ?? ''}`; card.querySelector('p').textContent = `${proposal.reason || proposal.credential?.purpose || ''}\n${T('字段', 'フィールド', 'Fields')}：${fields.join(T('、', '、', ', ')) || T('（无）', '（なし）', '(none)')}`; const button = card.querySelector('.actions button'); if (button) button.textContent = T('打开保密输入面', '秘匿入力面を開く', 'Open secret input'); });
    return;
  }
  if (proposal.kind !== 'plugin') {
    commandProposalCard(proposal);
    return;
  }
  const detail = Array.isArray(proposal.detail) ? proposal.detail : [];
  const card = el('div', 'proposal');
  card.dataset.proposal = proposal.id;
  const head = el('div', 'p-head');
  const tag = el('span', 'tag', T('插件提案', 'プラグイン提案', 'Plugin proposal'));
  const from = el('span', 'from', T('同伴起草 · 待你批准', '相棒が起草 · 承認待ち', 'Drafted by companion · awaiting approval'));
  head.append(tag, el('b', '', proposal.name || proposal.args || ''), from);
  const list = el('dl');
  const whatLabel = el('dt', '', T('装什么', '何を入れるか', 'What'));
  const rowList = [[whatLabel, proposal.purpose || proposal.reason || '']];
  let detailLabel = null;
  let removalLabel = null;
  for (const line of detail) {
    const split = line.search(/[：:]/);
    if (split > 0) rowList.push([el('dt', '', line.slice(0, split)), line.slice(split + 1).trim()]);
    else { detailLabel = detailLabel || el('dt', '', T('明细', '詳細', 'Detail')); rowList.push([detailLabel, line]); }
  }
  if (proposal.removal && !detail.some((line) => line.includes(proposal.removal))) { removalLabel = el('dt', '', T('怎么摘', '外し方', 'Removal')); rowList.push([removalLabel, proposal.removal]); }
  for (const [label, value] of rowList) list.append(label, el('dd', '', value));
  const steps = el('div', 'steps');
  const stepLabels = [T('写入注册表', 'レジストリに書き込み', 'Write registry'), T('重启并加载插件', '再起動してプラグインを読み込む', 'Restart and load plugin'), T('健康检查', '健全性チェック', 'Health check'), T('连通性自检', '接続自己テスト', 'Connectivity self-test')];
  const stepSpans = [];
  for (const label of stepLabels) {
    const step = el('div', 'st');
    const span = el('span', '', label);
    step.append(el('i'), span);
    stepSpans.push(span);
    steps.append(step);
  }
  const status = el('p', 'p-status');
  const actions = el('div', 'p-actions');
  const settle = (ok, text) => {
    for (const step of steps.children) step.className = ok ? 'st done' : 'st';
    if (!ok) steps.lastElementChild.className = 'st fail';
    showResult(card, text, ok);
  };
  const run = async (action, okOnSuccess) => {
    for (const button of actions.querySelectorAll('button')) button.disabled = true;
    steps.classList.add('show');
    steps.firstElementChild.className = 'st doing';
    try {
      const result = await post('/channel/web/proposal', { id: proposal.id, action });
      settle(okOnSuccess(result), result.text);
    } catch (error) {
      settle(false, error.message);
    }
  };
  const approve = el('button', 'btn primary', T('批准安装', 'インストールを承認', 'Approve install'));
  approve.type = 'button';
  approve.addEventListener('click', () => run('confirm', (result) => result.ok));
  const reject = el('button', 'btn ghost', T('拒绝', '拒否', 'Reject'));
  reject.type = 'button';
  reject.addEventListener('click', () => run('discard', () => true));
  actions.append(approve, reject);
  card.append(head, list, steps, status, actions);
  messages.append(card);
  onLang(() => {
    if (!card.isConnected) return;
    tag.textContent = T('插件提案', 'プラグイン提案', 'Plugin proposal');
    from.textContent = T('同伴起草 · 待你批准', '相棒が起草 · 承認待ち', 'Drafted by companion · awaiting approval');
    whatLabel.textContent = T('装什么', '何を入れるか', 'What');
    if (detailLabel) detailLabel.textContent = T('明细', '詳細', 'Detail');
    if (removalLabel) removalLabel.textContent = T('怎么摘', '外し方', 'Removal');
    const labels = [T('写入注册表', 'レジストリに書き込み', 'Write registry'), T('重启并加载插件', '再起動してプラグインを読み込む', 'Restart and load plugin'), T('健康检查', '健全性チェック', 'Health check'), T('连通性自检', '接続自己テスト', 'Connectivity self-test')];
    stepSpans.forEach((span, index) => { span.textContent = labels[index]; });
    approve.textContent = T('批准安装', 'インストールを承認', 'Approve install');
    reject.textContent = T('拒绝', '拒否', 'Reject');
  });
  scroll();
}

function emergenceCard(event) {
  const commitment = typeof event.id === 'string' && event.id.startsWith('surfacing:commitment:');
  if (!commitment) {
    addNotice(T(`浮现：${event.text || event.reason || ''}`, `浮上：${event.text || event.reason || ''}`, `Surfacing: ${event.text || event.reason || ''}`));
    return;
  }
  const card = el('div', 'surface-card');
  const icon = el('div', 'sc-ic');
  icon.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/></svg>';
  const body = el('div');
  const title = el('b', '', T('承诺浮现', '約束の浮上', 'Promise surfaced'));
  body.append(title, el('p', '', event.text || ''));
  body.append(el('p', 'result'));
  const actions = el('div', 'sc-actions');
  const act = async (action, minutes, okOnSuccess) => {
    for (const button of actions.querySelectorAll('button')) button.disabled = true;
    try {
      const result = await post('/channel/web/commitment', { id: event.id, action, ...(minutes ? { minutes } : {}) });
      showResult(card, result.text, okOnSuccess);
    } catch (error) {
      showResult(card, error.message, false);
    }
  };
  const confirm = el('button', '', T('知道了', 'わかりました', 'Got it'));
  confirm.type = 'button';
  confirm.addEventListener('click', () => act('confirm', undefined, true));
  const snooze = el('button', '', T('顺延 1 小时', '1 時間延期', 'Snooze 1 hour'));
  snooze.type = 'button';
  snooze.addEventListener('click', () => act('snooze', 60, true));
  actions.append(snooze, confirm);
  body.append(actions);
  card.append(icon, body);
  messages.append(card);
  onLang(() => { if (!card.isConnected) return; title.textContent = T('承诺浮现', '約束の浮上', 'Promise surfaced'); confirm.textContent = T('知道了', 'わかりました', 'Got it'); snooze.textContent = T('顺延 1 小时', '1 時間延期', 'Snooze 1 hour'); });
  scroll();
}

function resendCard(event) {
  const card = el('div', 'notice');
  const label = el('div', '', T('模型线路故障，这句我没回答。', 'モデル経路の障害で、この文に答えられませんでした。', 'Model route failed; I did not answer this one.'));
  card.append(label);
  const actions = el('div', '');
  const button = el('button', '', T('重发', '再送', 'Resend'));
  button.type = 'button';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const result = await post('/channel/web/resend', { id: event.id });
      card.replaceChildren(el('div', '', localizeDynamic(result.text)));
      scroll();
    } catch (error) {
      addNotice(T(`重发失败：${error instanceof Error ? error.message : String(error)}`, `再送失敗：${error instanceof Error ? error.message : String(error)}`, `Resend failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
  actions.append(button);
  card.append(actions);
  messages.append(card);
  onLang(() => { if (!card.isConnected) return; label.textContent = T('模型线路故障，这句我没回答。', 'モデル経路の障害で、この文に答えられませんでした。', 'Model route failed; I did not answer this one.'); button.textContent = T('重发', '再送', 'Resend'); });
  scroll();
}

function openModal(url) {
  modalFrame.src = url;
  modal.classList.remove('hidden');
}

function closeModal() {
  modal.classList.add('hidden');
  modalFrame.src = 'about:blank';
}

function connect() {
  const stream = new EventSource('/channel/web/events');
  stream.addEventListener('open', () => {
    showState(T('在线','オンライン','Online'));
  });
  stream.addEventListener('error', () => {
    state.textContent = T('重连中','再接続中','Reconnecting');
  });
  stream.addEventListener('user', (event) => {
    const payload = JSON.parse(event.data);
    addMessage('user', payload.text);
  });
  stream.addEventListener('reply_delta', (event) => {
    const payload = JSON.parse(event.data);
    if (!active) active = addMessage('assistant', '');
    active.querySelector('.bubble').textContent += payload.delta;
    scroll();
  });
  stream.addEventListener('reply_end', (event) => {
    const payload = JSON.parse(event.data);
    const row = active || addMessage('assistant', '');
    row.querySelector('.bubble').textContent = payload.text;
    addProvenance(row, payload.provenance);
    active = null;
    scroll();
  });
  stream.addEventListener('notice', (event) => {
    addNotice(JSON.parse(event.data).text || '');
  });
  stream.addEventListener('proposal', (event) => {
    proposalCard(JSON.parse(event.data).proposal || {});
  });
  stream.addEventListener('receipt', (event) => {
    receiptCard(JSON.parse(event.data));
  });
  stream.addEventListener('emergence', (event) => {
    emergenceCard(JSON.parse(event.data));
  });
  stream.addEventListener('resend', (event) => {
    resendCard(JSON.parse(event.data));
  });
  stream.addEventListener('state', (event) => {
    const payload = JSON.parse(event.data);
    if (typeof payload.failed === 'number') failedInbound = payload.failed;
    if (String(payload.state ?? '').toUpperCase() !== 'RUNNING') showStage('');
    showState(stateLabel(payload.state));
  });
  stream.addEventListener('stage', (event) => {
    const payload = JSON.parse(event.data);
    showStage(typeof payload.label === 'string' ? payload.label : '');
  });
  stream.addEventListener('bye', () => {
    state.textContent = T('渠道已停止','チャネル停止','Channel stopped');
    stream.close();
  });
}

function receiptCard(receipt) {
  if (!receipt || typeof receipt.text !== 'string') return;
  const card = el('div', 'notice');
  const line = el('div', '', localizeDynamic(receipt.text));
  const actions = el('div', '');
  const labels = () => ({ confirm: T('对', 'はい', 'Right'), intention: T('只是打算，不用提醒', 'ただの予定で、通知不要', 'Just a plan, no reminder'), forget: T('别记', '覚えないで', 'Forget') });
  for (const action of receipt.actions || []) {
    const button = el('button', '', labels()[action] || action);
    button.dataset.receiptAction = action;
    button.type = 'button';
    button.addEventListener('click', async () => {
      try {
        const result = await post('/channel/web/receipt', {
          sourceEventId: receipt.sourceEventId,
          action,
          content: receipt.content,
          dueAt: receipt.dueAt,
        });
        card.replaceChildren(el('div', '', localizeDynamic(result.text)));
        scroll();
      } catch (error) {
        addNotice(T(`回执处理失败：${error instanceof Error ? error.message : String(error)}`, `領収書処理失敗：${error instanceof Error ? error.message : String(error)}`, `Receipt handling failed: ${error instanceof Error ? error.message : String(error)}`));
      }
    });
    actions.append(button);
  }
  card.append(line, actions);
  messages.append(card);
  onLang(() => { if (!card.isConnected) return; const map = labels(); for (const button of card.querySelectorAll('button[data-receipt-action]')) button.textContent = map[button.dataset.receiptAction] || button.dataset.receiptAction; });
  scroll();
}

async function loadHistory(before) {
  try {
    const response = await fetch(`/channel/web/history${before ? `?before=${before}` : ''}`);
    if (!response.ok) return;
    const page = await response.json();
    const items = page.messages || [];
    if (!before) {
      for (const message of items) addMessage(message.role, message.text, false, message.at);
    } else {
      const height = messages.scrollHeight;
      for (const message of [...items].reverse()) addMessage(message.role, message.text, true, message.at);
      messages.scrollTop += messages.scrollHeight - height;
    }
    oldestCursor = page.cursor || 0;
    hasMore = Boolean(page.hasMore) && items.length > 0;
  } catch {
    return;
  }
}

messages.addEventListener('scroll', () => {
  if (!hasMore || loadingOlder || messages.scrollTop > 80) return;
  loadingOlder = true;
  void loadHistory(oldestCursor).finally(() => {
    loadingOlder = false;
  });
});

async function submit() {
  const value = text.value.trim();
  if (!value && pendingAttachments.length === 0) return;
  send.disabled = true;
  try {
    const attachments = pendingAttachments;
    await post('/channel/web/send', { text: value, ...(attachments.length > 0 ? { attachments } : {}) });
    text.value = '';
    pendingAttachments = [];
  } catch (error) {
    addNotice(error.message);
  } finally {
    send.disabled = false;
    text.focus();
  }
}

async function saveToken() {
  const value = tokenInput.value.trim();
  if (!value) return;
  if (pairing) {
    try {
      const response = await fetch('/observatory/pair', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: value }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || typeof payload.token !== 'string') throw new Error(localizeDynamic(payload.message || payload.error || `HTTP ${response.status}`));
      token = payload.token;
      tokenInput.value = '';
    } catch (error) {
      addNotice(T(`配对失败：${error.message}`, `ペアリング失敗：${error.message}`, `Pairing failed: ${error.message}`));
      return;
    }
  } else {
    token = value;
  }
  saveWriteToken(token);
  syncTokenBar();
}

document.getElementById('token-save').addEventListener('click', () => { void saveToken(); });
tokenModeButton.addEventListener('click', () => {
  pairing = !pairing;
  tokenInput.value = '';
  syncTokenMode();
});
document.getElementById('modal-close').addEventListener('click', closeModal);
send.addEventListener('click', submit);
text.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void submit();
  }
});

function syncTokenFromStore() {
  const stored = readWriteToken();
  if (stored === token) return;
  token = stored;
  if (tokenInput.value !== token) tokenInput.value = token;
  syncTokenBar();
}
document.addEventListener('observatory-token', syncTokenFromStore);
document.addEventListener('observatory-view', (event) => {
  if (event.detail === 'chat') syncTokenFromStore();
});
syncTokenBar();
syncTokenMode();
tokenInput.value = token;
await loadHistory();
connect();
const modelButton = document.getElementById('model-route');
const modelMenu = document.getElementById('model-menu');
let modelRoutes = [];
let modelActive = '';
async function loadModels() {
  try {
    const response = await fetch('/channel/web/models', { headers: { accept: 'application/json' } });
    const body = await response.json();
    const data = body.data?.companion_model_routes;
    modelRoutes = data?.routes ?? [];
    modelActive = data?.active ?? '';
    modelButton.textContent = modelActive || T('模型', 'モデル', 'Model');
    modelMenu.innerHTML = '';
    for (const label of modelRoutes) {
      const name = label.split('/')[0];
      const item = document.createElement('button');
      item.type = 'button';
      item.textContent = name === modelActive ? `✓ ${label}` : label;
      item.onclick = async () => {
        const result = await fetch('/channel/web/models', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
        const out = await result.json();
        modelMenu.hidden = true;
        if (out.ok) { modelActive = out.data?.companion_model_routes?.active ?? name; modelButton.textContent = modelActive; }
      };
      modelMenu.append(item);
    }
  } catch { modelButton.textContent = T('模型', 'モデル', 'Model'); }
}
modelButton.addEventListener('click', () => {
  modelMenu.hidden = !modelMenu.hidden;
  if (!modelMenu.hidden) void loadModels();
});
void loadModels();

const turnTokens = document.getElementById('turn-tokens');
const contextUse = document.getElementById('context-use');
const assignmentLabel = document.getElementById('assignment');
async function refreshStatus() {
  try {
    const response = await fetch('/channel/web/status', { headers: { accept: 'application/json' } });
    const body = await response.json();
    const status = body.status;
    if (!status) return;
    document.getElementById('state').textContent = stateLabel(status.state);
    turnTokens.textContent = `${T('本回合','今回','This run')} ${status.runTokens} token · ${T('今日','今日','Today')} ${status.dayTokens}`;
    const ctx = status.context;
    const source = !ctx ? '' : ctx.source === 'declared' ? T('声明','宣言','declared') : ctx.source === 'probed' ? T('探测','プローブ','probed') : T('默认推测','既定の推定','default');
    if (ctx && ctx.actual) {
      const lanes = ctx.actual.percent;
      contextUse.textContent = `${T('模型','モデル','Model')} ${ctx.model} · ${T('窗口','ウィンドウ','Window')} ${ctx.window} (${source}) · ${T('上下文','コンテキスト','Context')} ${status.contextTokens}/${ctx.inputBudget} · ${T('系统','システム','system')} ${lanes.system}% · ${T('工具声明','ツール宣言','tools')} ${lanes.tools}% · ${T('记忆召回','記憶想起','memory')} ${lanes.memory}% · ${T('历史消息','履歴','history')} ${lanes.history}% · ${T('工具结果','ツール結果','tool results')} ${lanes.toolResults}%`;
    } else if (ctx) {
      contextUse.textContent = `${T('模型','モデル','Model')} ${ctx.model} · ${T('窗口','ウィンドウ','Window')} ${ctx.window} (${source}) · ${T('上下文','コンテキスト','Context')} ${status.contextTokens}/${ctx.inputBudget}`;
    } else {
      contextUse.textContent = `${T('上下文','コンテキスト','Context')} ${status.contextTokens}/${status.contextSweetSpot}`;
    }
    assignmentLabel.textContent = status.assignment ? `${T('任务','タスク','Task')}：${String(status.assignment.text).slice(0, 40)}${status.assignment.nextStep ? ` · ${String(status.assignment.nextStep).slice(0, 40)}` : ''}` : '';
  } catch {}
}
void refreshStatus();
setInterval(refreshStatus, 3000);
document.addEventListener('observatory-language', (event) => {
  uiLang = ['zh', 'ja', 'en'].includes(event.detail) ? event.detail : 'zh';
  localizeStatic();
  for (const hook of langHooks) hook();
  void refreshStatus();
});
