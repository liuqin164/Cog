const view = document.getElementById('view-sediments') || document.body;
const container = document.createElement('div');
container.id = 'sediments-root';
view.appendChild(container);

function el(tag, text) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; return e; }

async function load() {
  container.textContent = '加载中...';
  const layer = (document.getElementById('sed-layer')?.value) || '';
  const status = (document.getElementById('sed-status')?.value) || '';
  const qs = new URLSearchParams();
  if (layer) qs.set('layer', layer);
  if (status) qs.set('status', status);
  const res = await fetch('/observatory/sediments?' + qs.toString());
  const data = await res.json();
  container.innerHTML = '';
  const toolbar = document.createElement('div');
  const lsel = document.createElement('select'); lsel.id='sed-layer';
  ['','global','node','topic'].forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=v||'全部层';lsel.appendChild(o);});
  const ssel = document.createElement('select'); ssel.id='sed-status';
  ['','active','dirty','superseded'].forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=v||'全部状态';ssel.appendChild(o);});
  const btn=document.createElement('button'); btn.textContent='刷新';
  btn.addEventListener('click', load);
  toolbar.appendChild(lsel); toolbar.appendChild(ssel); toolbar.appendChild(btn);
  container.appendChild(toolbar);
  const items = data.items || [];
  if (items.length === 0) { container.appendChild(el('p','无沉淀数据')); return; }
  for (const item of items) {
    const card = document.createElement('div');
    card.style.border='1px solid #ccc'; card.style.margin='8px 0'; card.style.padding='8px';
    card.appendChild(el('div', `${item.layer} / ${item.kind} / ${item.scopeKey||''}`));
    const st = el('span', item.status); if (item.status==='dirty') st.style.color='red';
    card.appendChild(st);
    if (item.dirtyReason) card.appendChild(el('div', `dirtyReason: ${item.dirtyReason}`));
    if (item.supersededBySedimentId) card.appendChild(el('div', `supersededBy: ${item.supersededBySedimentId}`));
    card.appendChild(el('p', item.text));
    const anchors = document.createElement('div');
    anchors.textContent = 'anchors: ';
    for (const a of (item.anchors||[])) {
      const link = document.createElement('a');
      link.href = '#';
      link.textContent = `${a.eventId}@${a.at}`;
      link.addEventListener('click', async (e)=>{ e.preventDefault(); const r=await fetch('/observatory/event-context?eventId='+encodeURIComponent(a.eventId)); const d=await r.json(); const pre=document.createElement('pre'); pre.textContent=JSON.stringify(d,null,2); card.appendChild(pre); });
      anchors.appendChild(link);
      anchors.appendChild(document.createTextNode(' '));
    }
    card.appendChild(anchors);
    container.appendChild(card);
  }
}
load();
