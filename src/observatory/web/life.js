const root = document.querySelector('#view-life');
const TEXT = {
  zh: { title: '生活清单', sub: '只读：日记、清单执行与候选去向。', loading: '加载中…', none: '还没有生活记录。', outcome: '去向', source: '来源', failed: '生活记录读取失败。', unit: '个令牌', petTitle: '宠物状态', robot: '机器人模式（精力拉满，状态冻结保留）', energy: '精力', satiety: '饱食', closeness: '亲近', rhythm: '作息', sleepingNight: '睡眠中（夜间）', sleepingTired: '睡眠中（疲惫）', awake: '清醒', lastFed: '最近喂食', lastGift: '最近送礼', noneDate: '无' },
  en: { title: 'Life log', sub: 'Read-only: diary, checklist runs and candidate outcomes.', loading: 'Loading…', none: 'No life records yet.', outcome: 'Outcome', source: 'Source', failed: 'Failed to read life records.', unit: 'tokens', petTitle: 'Pet state', robot: 'Robot mode (energy full, state frozen and kept)', energy: 'Energy', satiety: 'Satiety', closeness: 'Closeness', rhythm: 'Rhythm', sleepingNight: 'Sleeping (night)', sleepingTired: 'Sleeping (tired)', awake: 'Awake', lastFed: 'Last fed', lastGift: 'Last gift', noneDate: 'none' },
  ja: { title: '暮らし一覧', sub: '読み取り専用：日記、チェック実行、候補の行方。', loading: '読み込み中…', none: 'まだ暮らしの記録がありません。', outcome: '行方', source: '出典', failed: '暮らしの記録を読み込めません。', unit: 'トークン', petTitle: 'ペット状態', robot: 'ロボットモード（体力最大、状態は凍結保存）', energy: '体力', satiety: '満腹度', closeness: '親しさ', rhythm: '生活リズム', sleepingNight: '睡眠中（夜間）', sleepingTired: '睡眠中（疲れ）', awake: '起きている', lastFed: '最後の食事', lastGift: '最後の贈り物', noneDate: 'なし' },
};
const stored = localStorage.getItem('cog-observatory-lang');
let lang = ['zh', 'ja', 'en'].includes(stored) ? stored : 'zh';
if (stored !== null && stored !== lang) localStorage.setItem('cog-observatory-lang', lang);
const t = () => TEXT[lang] || TEXT.zh;
const locale = () => lang === 'zh' ? 'zh-CN' : lang === 'ja' ? 'ja-JP' : 'en-US';
if (root) {
  const shell = () => { const L = t(); root.innerHTML = `<div class="view-head"><h2>${L.title}</h2><p>${L.sub}</p></div><div id="pet-state"></div><div id="life-list" class="life-list">${L.loading}</div>`; };
  const load = async () => {
    const list = root.querySelector('#life-list'); if (!list) return;
    try {
      const response = await fetch('/observatory/life', { cache: 'no-store' }); const body = await response.json();
      const entries = Array.isArray(body.entries) ? body.entries : []; const L = t();
      const pet = body.pet; const petBox = root.querySelector('#pet-state');
      if (petBox) petBox.innerHTML = !pet ? '' : pet.mode === 'robot' ? `<article class="life-entry"><p><strong>${L.petTitle}</strong> · ${L.robot}</p></article>` : `<article class="life-entry"><p><strong>${L.petTitle}</strong> · ${L.energy} ${pet.energy}/100 · ${L.satiety} ${pet.satiety}/100 · ${L.closeness} ${pet.closeness}/100</p><p>${L.rhythm}: ${pet.sleeping ? (pet.sleepReason === 'night' ? L.sleepingNight : L.sleepingTired) : L.awake}</p><p>${L.lastFed}: ${pet.lastFedAt ? new Date(pet.lastFedAt).toLocaleDateString(locale()) : L.noneDate} · ${L.lastGift}: ${pet.lastGiftAt ? new Date(pet.lastGiftAt).toLocaleDateString(locale()) : L.noneDate}</p></article>`;
      list.innerHTML = entries.length === 0 ? `<p>${L.none}</p>` : entries.map((entry) => `<article class="life-entry"><p>${new Date(entry.at).toLocaleString(locale())}</p><p><strong>${entry.item}</strong> · ${entry.tokens ?? 0} ${L.unit}${entry.outcome ? ` · ${L.outcome}: ${String(entry.outcome)}` : ''}</p><p>${String(entry.summary ?? '').replace(/</g, '&lt;')}</p>${entry.source ? `<p>${L.source}: ${String(entry.source).replace(/</g, '&lt;')}</p>` : ''}</article>`).join('');
    } catch { const list = root.querySelector('#life-list'); if (list) list.textContent = t().failed; }
  };
  shell();
  document.addEventListener('observatory-language', (event) => { lang = ['zh', 'ja', 'en'].includes(event.detail) ? event.detail : 'zh'; shell(); void load(); });
  void load();
}
