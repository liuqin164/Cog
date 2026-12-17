const root = document.querySelector('#view-emotion');
const TEXT = {
  zh: { title: '情绪', sub: '只读：当前心情、精力与变化历史', mood: '心情', energy: '精力', reason: '原因', since: '自', mono: '独白', history: '变化历史', none: '还没有情绪记录。', loading: '加载中…', failed: '情绪记录读取失败。' },
  en: { title: 'Emotion', sub: 'Read-only: current mood, energy and history', mood: 'Mood', energy: 'Energy', reason: 'Reason', since: 'Since', mono: 'Inner voice', history: 'History', none: 'No emotion record yet.', loading: 'Loading…', failed: 'Failed to read emotion records.' },
  ja: { title: '気分', sub: '読み取り専用：現在の気分・体力・変化の履歴', mood: '気分', energy: '体力', reason: '理由', since: '開始', mono: '独白', history: '履歴', none: 'まだ記録がありません。', loading: '読み込み中…', failed: '気分の記録を読み込めません。' },
};
const stored = localStorage.getItem('cog-observatory-lang');
let lang = ['zh', 'ja', 'en'].includes(stored) ? stored : 'zh';
if (stored !== null && stored !== lang) localStorage.setItem('cog-observatory-lang', lang);
const t = () => TEXT[lang] || TEXT.zh;
const locale = () => lang === 'zh' ? 'zh-CN' : lang === 'ja' ? 'ja-JP' : 'en-US';
if (root) {
  root.innerHTML = '<div class="view-head"><h2 id="emotion-title"></h2><p id="emotion-sub"></p></div><div id="emotion-list"></div>';
  const load = async () => {
    const L = t(); root.querySelector('#emotion-title').textContent = L.title; root.querySelector('#emotion-sub').textContent = L.sub;
    const list = root.querySelector('#emotion-list'); list.textContent = L.loading;
    try {
      const r = await fetch('/observatory/emotion', { cache: 'no-store' }); const body = await r.json(); const c = body.current; const current = t();
      if (!c) { list.textContent = current.none; return; }
      const esc = (v) => String(v ?? '').replace(/</g, '&lt;'); const hist = Array.isArray(body.history) ? body.history.slice(-20).reverse() : [];
      list.innerHTML = `<article class="life-entry"><p><strong>${current.mood}</strong>: ${esc(c.mood)} · <strong>${current.energy}</strong>: ${esc(c.energy)}</p><p>${current.reason}: ${esc(c.reason)}</p><p>${current.since}: ${esc(new Date(c.since).toLocaleString(locale()))}</p><p>${current.mono}: ${esc(c.monologue)}</p></article><h3>${current.history}</h3>${hist.map((e) => `<article class="life-entry"><p>${esc(new Date(e.at).toLocaleString(locale()))} · ${esc(e.kind)} · ${esc(e.mood)}/${esc(e.energy)}</p><p>${esc(e.reason)}</p></article>`).join('') || `<p>${current.none}</p>`}`;
    } catch { list.textContent = t().failed; }
  };
  document.addEventListener('observatory-language', (event) => { lang = ['zh', 'ja', 'en'].includes(event.detail) ? event.detail : 'zh'; void load(); });
  void load();
}
