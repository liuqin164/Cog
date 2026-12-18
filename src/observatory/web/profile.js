import { readWriteToken, rejectWriteToken, saveWriteToken } from './token-store.js';
const root = document.querySelector('#view-profile');
const TEXT = {
  zh: { title: '画像版本', sub: '梦境编译快照历史；手动回滚需写入令牌并确认。', token: '写入令牌（observatory-token）', loading: '加载中…', none: '还没有编译版本。', rollbackAudit: '回滚审计', reason: '废弃原因', entries: '条目', refs: '来源引用', rollback: '回滚到此版', confirm: '确认回滚画像到 v{version}？这会追加一条主人回滚审计记录。', rollbackReason: '星海回滚', failed: '回滚失败：', invalidToken: '写入令牌已失效：重新配对或粘贴 observatory-token 的内容。', readFailed: '画像版本读取失败。', unknown: '未知', sep: '；' },
  en: { title: 'Profile versions', sub: 'Dream compile snapshot history; manual rollback needs a write token and confirmation.', token: 'Write token (observatory-token)', loading: 'Loading…', none: 'No compiled versions yet.', rollbackAudit: 'Rollback audit', reason: 'Deprecated reason', entries: 'entries', refs: 'source refs', rollback: 'Roll back to this version', confirm: 'Roll profile back to v{version}? This appends an owner rollback audit record.', rollbackReason: 'Star Map rollback', failed: 'Rollback failed: ', invalidToken: 'Write token is invalid: pair again or paste the contents of observatory-token.', readFailed: 'Failed to read profile versions.', unknown: 'unknown', sep: '; ' },
  ja: { title: 'プロフィール版', sub: '夢のコンパイルスナップショット履歴；手動ロールバックは書き込みトークンと確認が必要です。', token: '書き込みトークン（observatory-token）', loading: '読み込み中…', none: 'まだコンパイル版がありません。', rollbackAudit: 'ロールバック監査', reason: '廃止理由', entries: '件', refs: '出典参照', rollback: 'この版にロールバック', confirm: 'プロフィールを v{version} にロールバックしますか？本人のロールバック監査記録が追加されます。', rollbackReason: '星海ロールバック', failed: 'ロールバック失敗：', invalidToken: '書き込みトークンが無効です：再ペアリングするか、observatory-token の内容を貼り付けてください。', readFailed: 'プロフィール版を読み込めません。', unknown: '不明', sep: '；' },
};
const stored = localStorage.getItem('cog-observatory-lang');
let lang = ['zh', 'ja', 'en'].includes(stored) ? stored : 'zh';
if (stored !== null && stored !== lang) localStorage.setItem('cog-observatory-lang', lang);
const t = () => TEXT[lang] || TEXT.zh;
const locale = () => lang === 'zh' ? 'zh-CN' : lang === 'ja' ? 'ja-JP' : 'en-US';
const esc = (v) => String(v ?? '').replace(/</g, '&lt;');
let data = null, loadError = null, token = readWriteToken();
function attach() {
  const list = root.querySelector('#profile-versions'), tokenInput = root.querySelector('#profile-token');
  tokenInput.value = token;
  tokenInput.addEventListener('input', () => { token = tokenInput.value; saveWriteToken(token); });
  list.querySelectorAll('.profile-rollback').forEach((btn) => btn.addEventListener('click', async () => {
    const version = Number(btn.getAttribute('data-version')); const L = t();
    if (!confirm(L.confirm.replace('{version}', String(version)))) return;
    const response = await fetch('/observatory/profile/rollback', { method: 'POST', headers: { 'content-type': 'application/json', 'x-observatory-token': token.trim() }, body: JSON.stringify({ version, reason: L.rollbackReason }) });
    if (!response.ok) {
      if (rejectWriteToken(response)) {
        token = '';
        tokenInput.value = '';
        alert(L.invalidToken);
        return;
      }
      alert(L.failed + await response.text());
      return;
    }
    await load();
  }));
}
function render() {
  if (!root) return; const L = t();
  root.innerHTML = `<div class="view-head"><h2>${L.title}</h2><p>${L.sub}</p></div><div id="profile-token-row"><input id="profile-token" placeholder="${L.token}" autocomplete="off"></div><div id="profile-versions">${L.loading}</div>`;
  const list = root.querySelector('#profile-versions');
  if (loadError) { list.textContent = loadError; return; }
  const versions = Array.isArray(data?.versions) ? data.versions : [];
  if (versions.length === 0) { list.textContent = L.none; attach(); return; }
  const rollbacks = Array.isArray(data?.rollbacks) ? data.rollbacks : [];
  const audit = rollbacks.length ? `<h3>${L.rollbackAudit}</h3>${rollbacks.map((r) => `<article class="life-entry"><p>${esc(new Date(r.at || 0).toLocaleString(locale()))} · ${esc(r.actor || L.unknown)} · v${esc(r.fromVersion)} → v${esc(r.toVersion)}${r.reason ? ` · ${esc(r.reason)}` : ''}</p></article>`).join('')}` : '';
  list.innerHTML = versions.map((v) => {
    const entries = Array.isArray(v.entries) ? v.entries : [], refs = entries.reduce((n, e) => n + (Array.isArray(e.sourceRefs) ? e.sourceRefs.length : 0), 0);
    const button = v.status === 'current' || v.status === 'deprecated' ? '' : `<button data-version="${v.version}" class="profile-rollback">${L.rollback}</button>`;
    return `<article class="life-entry"><p><strong>v${esc(v.version)}</strong> · ${esc(v.status)}${v.deprecatedReason ? ` · ${L.reason}: ${esc(v.deprecatedReason)}` : ''} · ${esc(new Date(v.createdAt).toLocaleString(locale()))}</p><p>${L.entries} ${entries.length} · ${L.refs} ${refs}</p><p>${entries.slice(0, 6).map((e) => esc(`${e.ledger}/${e.key}: ${e.value}`)).join(L.sep)}</p>${button}</article>`;
  }).join('') + audit;
  attach();
}
async function load() {
  try { const res = await fetch('/observatory/profile', { cache: 'no-store' }); data = await res.json(); loadError = null; }
  catch { data = null; loadError = t().readFailed; }
  render();
}
if (root) {
  render();
  document.addEventListener('observatory-language', (event) => { lang = ['zh', 'ja', 'en'].includes(event.detail) ? event.detail : 'zh'; loadError = loadError ? t().readFailed : null; render(); });
  document.addEventListener('observatory-token', () => {
    token = readWriteToken();
    const input = root.querySelector('#profile-token');
    if (input && input.value !== token) input.value = token;
  });
  document.addEventListener('observatory-view', (event) => {
    if (event.detail !== 'profile') return;
    token = readWriteToken();
    render();
    void load();
  });
  void load();
}
