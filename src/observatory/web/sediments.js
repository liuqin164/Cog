const root = document.createElement('div');
root.innerHTML = '<h2>沉淀</h2><div id="sed-list">加载中...</div>';
document.body.appendChild(root);
fetch('/observatory/sediments').then(r=>r.json()).then(d=>{
  const el=document.getElementById('sed-list');
  el.innerHTML=(d.items||[]).map(i=>`<div><b>${i.layer}</b> ${i.kind||''} <span style="color:${i.status==='dirty'?'red':'inherit'}">${i.status}</span><br/>${i.text}<br/>anchors:${(i.anchors||[]).map(a=>`<a href="#" data-eid="${a.eventId}">${a.eventId}@${a.at}</a>`).join(', ')}</div>`).join('<hr/>')||'无数据';
}).catch(e=>{document.getElementById('sed-list').textContent=String(e);});
