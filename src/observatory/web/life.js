const root = document.querySelector('#view-life');
const TEXT = {
  zh: { title: '生活清单', sub: '只读：日记、清单执行与候选去向。', loading: '加载中…', none: '还没有生活记录。', outcome: '去向', source: '来源', failed: '生活记录读取失败。', unit: '个令牌' },
  en: { title: 'Life log', sub: 'Read-only: diary, checklist runs and candidate outcomes.', loading: 'Loading…', none: 'No life records yet.', outcome: 'Outcome', source: 'Source', failed: 'Failed to read life records.', unit: 'tokens' },
  ja: { title: '暮らし一覧', sub: '読み取り専用：日記、チェック実行、候補の行方。', loading: '読み込み中…', none: 'まだ暮らしの記録がありません。', outcome: '行方', source: '出典', failed: '暮らしの記録を読み込めません。', unit: 'トークン' },
};
const stored = localStorage.getItem('cog-observatory-lang');
let lang = ['zh', 'ja', 'en'].includes(stored) ? stored : 'zh';
if (stored !== null && stored !== lang) localStorage.setItem('cog-observatory-lang', lang);
const t = () => TEXT[lang] || TEXT.zh;
const locale = () => lang === 'zh' ? 'zh-CN' : lang === 'ja' ? 'ja-JP' : 'en-US';
if (root) {
  const shell = () => { const L = t(); root.innerHTML = `<div class="view-head"><h2>${L.title}</h2><p>${L.sub}</p></div><div id="life-list" class="life-list">${L.loading}</div>`; };
  const load = async () => {
    const list = root.querySelector('#life-list'); if (!list) return;
    try {
      const response = await fetch('/observatory/life', { cache: 'no-store' }); const body = await response.json();
      const entries = Array.isArray(body.entries) ? body.entries : []; const L = t();
      list.innerHTML = entries.length === 0 ? `<p>${L.none}</p>` : entries.map((entry) => `<article class="life-entry"><p>${new Date(entry.at).toLocaleString(locale())}</p><p><strong>${entry.item}</strong> · ${entry.tokens ?? 0} ${L.unit}${entry.outcome ? ` · ${L.outcome}: ${String(entry.outcome)}` : ''}</p><p>${String(entry.summary ?? '').replace(/</g, '&lt;')}</p>${entry.source ? `<p>${L.source}: ${String(entry.source).replace(/</g, '&lt;')}</p>` : ''}</article>`).join('');
    } catch { const list = root.querySelector('#life-list'); if (list) list.textContent = t().failed; }
  };
  shell();
  document.addEventListener('observatory-language', (event) => { lang = ['zh', 'ja', 'en'].includes(event.detail) ? event.detail : 'zh'; shell(); void load(); });
  void load();
}
