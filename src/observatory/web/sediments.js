const view = document.getElementById('view-sediments') || document.body;
const container = document.createElement('div');
container.id = 'sediments-root';
view.appendChild(container);

const LAYERS = [['', 'sed_all_layers'], ['global', 'sed_layer_global'], ['node', 'sed_layer_node'], ['topic', 'sed_layer_topic']];
const STATUSES = [['', 'sed_all_statuses'], ['active', 'sed_status_active'], ['dirty', 'sed_status_dirty'], ['superseded', 'sed_status_superseded'], ['rejected', 'sed_status_rejected']];
const KIND_KEYS = { conclusion: 'sed_kind_conclusion', decision: 'sed_kind_decision', residual: 'sed_kind_residual' };
const state = { items: [], loaded: false, layer: '', status: '', project: '' };
let toolbar;
let lsel;
let ssel;
let listBox;
let started = false;
let loadSeq = 0;

function tr(key) {
  const i18n = window.__cogmemObservatoryI18n;
  const text = i18n ? i18n.t(key) : '';
  return text && text !== key ? text : key;
}
function currentProject() {
  return new URLSearchParams(location.search).get('project') || document.getElementById('project-select')?.value || '';
}
function el(tag, text) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; return e; }
function translateChrome() {
  for (const node of container.querySelectorAll('[data-i18n-key]')) node.textContent = tr(node.dataset.i18nKey);
}
function buildToolbar() {
  if (toolbar) return;
  toolbar = document.createElement('div');
  const layerLabel = el('span', '');
  layerLabel.dataset.i18nKey = 'sed_layer';
  lsel = document.createElement('select');
  lsel.id = 'sed-layer';
  for (const [value, key] of LAYERS) {
    const option = document.createElement('option');
    option.value = value;
    option.dataset.i18nKey = key;
    lsel.appendChild(option);
  }
  lsel.value = state.layer;
  lsel.addEventListener('change', () => { state.layer = lsel.value; void load(); });
  const statusLabel = el('span', '');
  statusLabel.dataset.i18nKey = 'sed_status';
  ssel = document.createElement('select');
  ssel.id = 'sed-status';
  for (const [value, key] of STATUSES) {
    const option = document.createElement('option');
    option.value = value;
    option.dataset.i18nKey = key;
    ssel.appendChild(option);
  }
  ssel.value = state.status;
  ssel.addEventListener('change', () => { state.status = ssel.value; void load(); });
  const refreshBtn = el('button', '');
  refreshBtn.dataset.i18nKey = 'sed_refresh';
  refreshBtn.addEventListener('click', () => void load());
  listBox = document.createElement('div');
  toolbar.append(layerLabel, lsel, statusLabel, ssel, refreshBtn);
  container.append(toolbar, listBox);
  translateChrome();
}
function renderItems() {
  listBox.innerHTML = '';
  if (state.items.length === 0) {
    listBox.appendChild(el('p', tr('sed_empty')));
    return;
  }
  for (const item of state.items) {
    const card = document.createElement('div');
    card.style.border = '1px solid #ccc';
    card.style.margin = '8px 0';
    card.style.padding = '8px';
    const layerText = tr(`sed_layer_${item.layer}`);
    const kindText = KIND_KEYS[item.kind] ? tr(KIND_KEYS[item.kind]) : item.kind;
    card.appendChild(el('div', `${layerText} / ${kindText} / ${item.scopeKey || ''}`));
    const statusKey = `sed_status_${item.status}`;
    const statusText = tr(statusKey);
    const st = el('span', statusText !== statusKey ? statusText : item.status);
    if (item.status === 'dirty') st.style.color = 'red';
    card.appendChild(st);
    if (item.dirtyReason) card.appendChild(el('div', `${tr('sed_dirty_reason')}: ${item.dirtyReason}`));
    if (item.supersededBySedimentId) card.appendChild(el('div', `${tr('sed_superseded_by')}: ${item.supersededBySedimentId}`));
    card.appendChild(el('p', item.text));
    const anchors = document.createElement('div');
    anchors.textContent = `${tr('sed_anchors')}: `;
    for (const a of item.anchors || []) {
      const link = document.createElement('a');
      link.href = '#';
      link.textContent = `${a.eventId}@${a.at}`;
      link.addEventListener('click', async (e) => {
        e.preventDefault();
        const r = await fetch('/observatory/event-context?eventId=' + encodeURIComponent(a.eventId));
        const d = await r.json();
        const pre = document.createElement('pre');
        pre.textContent = JSON.stringify(d, null, 2);
        card.appendChild(pre);
      });
      anchors.appendChild(link);
      anchors.appendChild(document.createTextNode(' '));
    }
    card.appendChild(anchors);
    listBox.appendChild(card);
  }
}
async function load() {
  buildToolbar();
  state.project = state.project || currentProject();
  const qs = new URLSearchParams();
  if (state.layer) qs.set('layer', state.layer);
  if (state.status) qs.set('status', state.status);
  if (state.project) qs.set('projectId', state.project);
  const seq = ++loadSeq;
  listBox.innerHTML = '';
  listBox.appendChild(el('p', tr('sed_loading')));
  const res = await fetch('/observatory/sediments' + (qs.toString() ? `?${qs.toString()}` : ''));
  const data = await res.json();
  if (seq !== loadSeq) return;
  state.items = data.items || [];
  state.loaded = true;
  renderItems();
}
function start() {
  buildToolbar();
  translateChrome();
  const project = currentProject();
  if (!project) return;
  if (!started || project !== state.project) {
    state.project = project;
    started = true;
    void load();
  } else if (state.loaded) {
    renderItems();
  }
}
function onProject(event) {
  const project = (typeof event?.detail === 'string' && event.detail) || currentProject();
  if (!project) return;
  buildToolbar();
  translateChrome();
  const changed = project !== state.project;
  state.project = project;
  if (!started || changed) {
    started = true;
    void load();
  } else if (state.loaded) {
    renderItems();
  }
}
document.addEventListener('observatory-language', start);
document.addEventListener('observatory-project', onProject);
if (window.__cogmemObservatoryI18n) start();
