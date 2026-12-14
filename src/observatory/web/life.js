const root = document.querySelector('#view-life');
if (root) {
  root.innerHTML = '<div class="view-head"><h2>生活清单</h2><p>只读：日记、清单执行与候选去向。</p></div><div id="life-list" class="life-list">加载中…</div>';
  const list = root.querySelector('#life-list');
  const load = async () => {
    try {
      const response = await fetch('/observatory/life', { cache: 'no-store' });
      const body = await response.json();
      const entries = Array.isArray(body.entries) ? body.entries : [];
      list.innerHTML = entries.length === 0 ? '<p>还没有生活记录。</p>' : entries.map((entry) => `<article class="life-entry"><p>${new Date(entry.at).toLocaleString()}</p><p><strong>${entry.item}</strong> · ${entry.tokens ?? 0} tokens${entry.outcome ? ` · 去向：${String(entry.outcome)}` : ''}</p><p>${String(entry.summary ?? '').replace(/</g, '&lt;')}</p>${entry.source ? `<p>来源：${String(entry.source).replace(/</g, '&lt;')}</p>` : ''}</article>`).join('');
    } catch {
      list.textContent = '生活记录读取失败。';
    }
  };
  void load();
}
