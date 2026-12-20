import { readWriteToken, rejectWriteToken, saveWriteToken } from './token-store.js';
const slot = document.getElementById('view-channels');
const LANG_KEY = 'cog-observatory-lang';
const storedLang = localStorage.getItem(LANG_KEY);
let uiLang = ['zh', 'ja', 'en'].includes(storedLang || '') ? storedLang : 'zh';
if (storedLang !== null && storedLang !== uiLang) localStorage.setItem(LANG_KEY, uiLang);
const T = (zh, ja, en) => uiLang === 'ja' ? ja : uiLang === 'en' ? en : zh; function localizeServer(message) { const text = String(message ?? ''); if (text === '请在常驻星海操作') return T('请在常驻星海操作', '常駐の星海で操作してください', 'Open the resident Star Map to do this'); if (text === 'content-type must be application/json') return T('请求头必须是 application/json', 'Content-Type は application/json である必要があります', 'content-type must be application/json'); if (text === 'no observatory write token: rerun the installer (or create <dataDir>/observatory-token) to enable the soul editor') return T('还没有观测台写入令牌：请重新运行安装程序（或创建 <dataDir>/observatory-token）以启用灵魂编辑器。', '観測台の書き込みトークンがありません：インストーラーを再実行するか <dataDir>/observatory-token を作成してソウル編集を有効にしてください。', 'No observatory write token: rerun the installer (or create <dataDir>/observatory-token) to enable the soul editor.'); if (text === 'pairing code refused') return T('配对码被拒绝', 'ペアリングコードが拒否されました', 'Pairing code refused'); return text; }

let token = readWriteToken();
let cards = [];
let error = '';
let form = null;

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

function label(state) {
  if (state === 'connected') return T('已连接', '接続済み', 'Connected');
  if (state === 'pairing') return T('待配对', 'ペアリング待ち', 'Pairing');
  if (state === 'error') return T('异常', '異常', 'Error');
  return T('未连接', '未接続', 'Disconnected');
}

async function api(path, body) {
  const response = await fetch(`/observatory/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      accept: 'application/json',
      'x-observatory-token': token,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (rejectWriteToken(response)) {
      token = '';
      cards = [];
      throw new Error(T('写入令牌已失效：重新配对或粘贴 observatory-token 的内容。', '書き込みトークンが無効です：再ペアリングするか、observatory-token の内容を貼り付けてください。', 'Write token is invalid: pair again or paste the contents of observatory-token.'));
    }
    throw new Error(localizeServer(payload.message || payload.error || `HTTP ${response.status}`));
  }
  return payload;
}

async function load() {
  syncToken();
  if (!token) return;
  try {
    cards = (await api('channels')).channels;
    error = '';
  } catch (cause) {
    error = cause.message;
  }
  render();
}

function syncToken() {
  const stored = readWriteToken();
  if (stored === token) return false;
  token = stored;
  if (!token) cards = [];
  return true;
}

async function act(path, body = {}) {
  try {
    return await api(path, body);
  } catch (cause) {
    error = cause.message;
    render();
    return undefined;
  }
}

function tokenRow() {
  if (token) return null;
  const input = el('input', {
    type: 'password',
    placeholder: T('8 位配对码或 observatory-token', '8桁のペアリングコードまたは observatory-token', '8-digit pairing code or observatory-token'),
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const submit = async () => {
    const value = input.value.trim();
    if (!value) return;
    if (/^[0-9a-f]{8}$/u.test(value)) {
      try {
        const response = await fetch('/observatory/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: value }) });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || typeof payload.token !== 'string') throw new Error(localizeServer(payload.message || payload.error || `HTTP ${response.status}`));
        token = payload.token;
        saveWriteToken(token);
        error = '';
      } catch (cause) {
        error = T(`配对失败：${cause.message}`, `ペアリング失敗：${cause.message}`, `Pairing failed: ${cause.message}`);
        render();
        return;
      }
    } else { token = value; saveWriteToken(token); }
    render();
    void load();
  };
  return el('div', { class: 'channel-token' }, [
    input,
    el('button', {
      type: 'button',
      text: T('配对或保存令牌', 'ペアリングまたはトークン保存', 'Pair or save token'),
      onclick: () => { void submit(); },
    }),
    el('p', {
      class: 'channel-token-help',
      text: T(`配对码：在终端运行 cogmem pair 生成（10 分钟内有效，一次性，旧码随即失效）；也可以粘贴 ${(window.__COGMEM_COMPANION__ || {}).tokenPath || '<dataDir>/observatory-token'} 的内容。`, `ペアリングコード：ターミナルで cogmem pair を実行して生成（10 分間有効、1 回限り、以前のコードは無効になります）；${(window.__COGMEM_COMPANION__ || {}).tokenPath || '<dataDir>/observatory-token'} の内容も貼り付けできます。`, `Pairing code: run cogmem pair in a terminal (valid 10 minutes, single use, the previous code stops working); you can also paste the contents of ${(window.__COGMEM_COMPANION__ || {}).tokenPath || '<dataDir>/observatory-token'}.`),
    }),
  ]);
}

function begin(card) {
  void act(`channels/${card.id}/begin`).then((reply) => {
    if (!reply?.ok) {
      if (reply?.error) error = localizeServer(reply.error);
      render();
      return;
    }
    form = { id: card.id, requestId: reply.requestId, fields: card.config, values: {}, allowedOrigins: reply.allowedOrigins ?? card.allowedOrigins ?? [] };
    render();
  });
}

function submitForm(card) {
  void act('credentials/submit', { id: form.requestId, values: form.values, allowedOrigins: form.allowedOrigins ?? [] }).then((saved) => {
    if (!saved?.ok) {
      if (saved?.error) error = localizeServer(saved.error);
      render();
      return;
    }
    void act(`channels/${card.id}/start`, { ref: saved.ref }).then((started) => {
      if (!started?.ok) {
        if (started?.error) error = localizeServer(started.error);
        render();
        return;
      }
      form = null;
      void load();
    });
  });
}

function credentialForm(card) {
  const row = el('div', { class: 'channel-form' });
  for (const field of form.fields) {
    const input = el('input', {
      type: field.secret ? 'password' : 'text',
      placeholder: field.label || field.name,
      autocomplete: 'off',
      spellcheck: 'false',
      oninput: (event) => { form.values[field.name] = event.target.value; },
    });
    row.append(el('label', { text: T(`${field.label || field.name}（宿主保密输入面）`, `${field.label || field.name}（ホストの秘匿入力面）`, `${field.label || field.name} (host secret input)`) }), input);
  }
  const origins = form.allowedOrigins ?? [];
  if (origins.length > 0) row.append(el('p', { class: 'channel-detail', text: T(`将授权请求主机：${origins.join(', ')}`, `許可するリクエスト先ホスト：${origins.join(', ')}`, `Request hosts to be allowed: ${origins.join(', ')}`) }));
  row.append(el('div', { class: 'channel-actions' }, [
    el('button', { type: 'button', class: 'primary', text: T('保存并连接', '保存して接続', 'Save and connect'), onclick: () => submitForm(card) }),
    el('button', { type: 'button', text: T('取消', 'キャンセル', 'Cancel'), onclick: () => { form = null; render(); } }),
  ]));
  return row;
}

function channelCard(card) {
  const body = [
    el('div', { class: 'channel-head' }, [
      el('strong', { text: card.name }),
      el('span', { class: `channel-state ${card.state}`, text: label(card.state) }),
    ]),
  ];
  if (card.detail) body.push(el('p', { class: 'channel-detail', text: card.detail === '本页由 Web 渠道提供' ? T('本页由 Web 渠道提供', 'このページは Web チャネルが提供します', 'Provided by the Web channel') : card.detail }));
  if (card.pairingCode) body.push(el('code', { class: 'channel-code', text: card.pairingCode }));
  if (form?.id === card.id) {
    body.push(credentialForm(card));
  } else {
    const actions = [];
    if (card.connectable && card.state !== 'connected' && card.state !== 'pairing') {
      actions.push(el('button', { type: 'button', class: 'primary', text: T(`连接 ${card.name}`, `${card.name} に接続`, `Connect ${card.name}`), onclick: () => begin(card) }));
    }
    if (card.connectable && card.state !== 'disconnected') {
      actions.push(el('button', {
        type: 'button',
        text: card.state === 'pairing' ? T('取消连接', '接続をキャンセル', 'Cancel connection') : T('断开', '切断', 'Disconnect'),
        onclick: () => { void act(`channels/${card.id}/disconnect`).then(() => load()); },
      }));
    }
    if (actions.length) body.push(el('div', { class: 'channel-actions' }, actions));
  }
  return el('article', { class: 'channel-card' }, body);
}

function render() {
  if (!slot) return;
  syncToken();
  slot.innerHTML = '';
  slot.append(el('header', { class: 'channel-header' }, [
    el('h2', { text: T('渠道', 'チャネル', 'Channels') }),
    el('p', { text: T('连接同伴说话的入口；配对与令牌都在这一个面里完成。', '相棒の会話チャネルを接続します。ペアリングとトークンはこの画面で完了します。', 'Connect channels for talking to your companion; pairing and tokens are handled on this page.') }),
  ]));
  const tokenBar = tokenRow();
  if (tokenBar) slot.append(tokenBar);
  if (error) slot.append(el('p', { class: 'channel-error', text: error }));
  if (token && cards.length === 0) slot.append(el('p', { class: 'channel-detail', text: T('还没有渠道插件提供连接。', '接続できるチャネルプラグインはまだありません。', 'No channel plugins are available to connect yet.') }));
  for (const card of cards) slot.append(channelCard(card));
}

document.addEventListener('observatory-language', (event) => { uiLang = ['zh', 'ja', 'en'].includes(event.detail) ? event.detail : 'zh'; render(); });
document.addEventListener('observatory-token', () => {
  if (!syncToken() || document.hidden) return;
  if (slot?.classList.contains('on')) {
    render();
    if (token) void load();
  }
});
document.addEventListener('observatory-view', (event) => {
  if (event.detail !== 'channels') return;
  syncToken();
  render();
  if (token) void load();
});
render();
void load();
setInterval(() => {
  if (document.hidden || form) return;
  if (syncToken()) render();
  if (token) void load();
}, 2_000);
