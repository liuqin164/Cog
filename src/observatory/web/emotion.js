const root = document.querySelector('#view-emotion');
const lang = (navigator.language || 'zh').slice(0, 2);
const text = {
  zh: { title: '情绪', sub: '只读：当前心情、精力与变化历史', mood: '心情', energy: '精力', reason: '原因', since: '自', mono: '独白', history: '变化历史', none: '还没有情绪记录。' },
  en: { title: 'Emotion', sub: 'Read-only: current mood, energy and history', mood: 'Mood', energy: 'Energy', reason: 'Reason', since: 'Since', mono: 'Inner voice', history: 'History', none: 'No emotion record yet.' },
  ja: { title: '気分', sub: '読み取り専用：現在の気分・体力・変化の履歴', mood: '気分', energy: '体力', reason: '理由', since: '開始', mono: '独白', history: '履歴', none: 'まだ記録がありません。' },
}[lang] || null;
const t = text || { title: '情绪', sub: '只读：当前心情、精力与变化历史', mood: '心情', energy: '精力', reason: '原因', since: '自', mono: '独白', history: '变化历史', none: '还没有情绪记录。' };
if (root) {
  root.innerHTML = `<div class="view-head"><h2>${t.title}</h2><p>${t.sub}</p></div><div id="emotion-list">…</div>`;
  const load = async () => {
    try {
      const r = await fetch('/observatory/emotion', { cache: 'no-store' });
      const body = await r.json();
      const c = body.current;
      const list = root.querySelector('#emotion-list');
      if (!c) { list.textContent = t.none; return; }
      const esc = (v) => String(v ?? '').replace(/</g, '&lt;');
      const hist = Array.isArray(body.history) ? body.history.slice(-20).reverse() : [];
      list.innerHTML = `<article class="life-entry"><p><strong>${t.mood}</strong>: ${esc(c.mood)} · <strong>${t.energy}</strong>: ${esc(c.energy)}</p><p>${t.reason}: ${esc(c.reason)}</p><p>${t.since}: ${esc(new Date(c.since).toLocaleString())}</p><p>${t.mono}: ${esc(c.monologue)}</p></article><h3>${t.history}</h3>${hist.map((e) => `<article class="life-entry"><p>${esc(new Date(e.at).toLocaleString())} · ${esc(e.kind)} · ${esc(e.mood)}/${esc(e.energy)}</p><p>${esc(e.reason)}</p></article>`).join('') || `<p>${t.none}</p>`}`;
    } catch { root.querySelector('#emotion-list').textContent = 'load failed'; }
  };
  void load();
}
