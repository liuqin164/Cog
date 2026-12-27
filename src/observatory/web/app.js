import * as THREE from './three.bundle.js';
import { readWriteToken, rejectWriteToken, saveWriteToken } from './token-store.js';
const STAR_ROLES = [
  { id: 'rule', label: '规矩', color: '#e0655f' },
  { id: 'soul', label: '灵魂', color: '#e6c26e' },
  { id: 'promise', label: '承诺', color: '#4fb286' },
  { id: 'intent', label: '意图', color: '#6aa8d8' },
  { id: 'experience', label: '经历', color: '#8fa3b8' },
  { id: 'ordinary', label: '普通', color: '#b08fd4' },
];
const ROLE_COLOR = Object.fromEntries(STAR_ROLES.map((role) => [role.id, role.color]));
const ROLE_LABEL = Object.fromEntries(STAR_ROLES.map((role) => [role.id, role.label]));
const RULE_KINDS = new Set(['rule', 'constraint', 'prohibition', 'policy', 'boundary', 'workflow_rule']);
const SOUL_KINDS = new Set(['identity', 'persona', 'belief']);
const PROMISE_KINDS = new Set(['commitment', 'promise', 'commitments', 'promises']);
const INTENT_KINDS = new Set(['intention', 'intent', 'plan', 'planning', 'goal', 'goals', 'task']);
const EXPERIENCE_TYPES = new Set(['episode', 'action', 'raw_event', 'event', 'cluster', 'correction']);
function roleOf(node) {
  if (node.role && ROLE_COLOR[node.role]) return node.role;
  const kind = String(node.memoryKind || (node.type === 'memoryKind' ? node.label : '') || '').trim().toLowerCase();
  if (RULE_KINDS.has(kind)) return 'rule';
  if (node.type === 'belief' || SOUL_KINDS.has(kind)) return 'soul';
  if (PROMISE_KINDS.has(kind)) return 'promise';
  if (INTENT_KINDS.has(kind)) return 'intent';
  if (EXPERIENCE_TYPES.has(node.type)) return 'experience';
  return 'ordinary';
}
const colorFor = (node) => ROLE_COLOR[roleOf(node)];
const L = (zh, ja, en) => lang === 'ja' ? ja : lang === 'en' ? en : zh;
const locale = () => lang === 'ja' ? 'ja-JP' : lang === 'en' ? 'en-US' : 'zh-CN';
function localizeDynamic(message) {
  const text = String(message ?? '');
  if (text === '请在常驻星海操作') return L('请在常驻星海操作', '常駐の星海で操作してください', 'Open the resident Star Map to do this');
  if (text.startsWith('主人要求不要记住这条内容')) return L('主人要求不要记住这条内容，原内容已屏蔽；如需恢复请明确说“记回来”。', 'オーナーがこの内容を覚えないよう指示しました。原文は伏せられています。戻すには「記回来」と明示してください。', 'The owner asked not to remember this; the content is hidden. Say “記回来” explicitly to restore it.'); if (text === 'content-type must be application/json') return L('请求头必须是 application/json', 'Content-Type は application/json である必要があります', 'content-type must be application/json'); if (text === 'no observatory write token: rerun the installer (or create <dataDir>/observatory-token) to enable the soul editor') return L('还没有观测台写入令牌：请重新运行安装程序（或创建 <dataDir>/observatory-token）以启用灵魂编辑器。', '観測台の書き込みトークンがありません：インストーラーを再実行するか <dataDir>/observatory-token を作成してソウル編集を有効にしてください。', 'No observatory write token: rerun the installer (or create <dataDir>/observatory-token) to enable the soul editor.'); if (text === 'pairing code refused') return L('配对码被拒绝', 'ペアリングコードが拒否されました', 'Pairing code refused');
  return text;
}
const SERIES_COLORS = ['#e6c26e', '#4fb286', '#6aa8d8', '#e0655f', '#b08fd4', '#8fa3b8', '#d9a441', '#7fc7cf'];
const DEMO_SOURCE = 'demo';
const MOBILE_L1_LIMIT = 3000;
const state = {
  demo: false,
  nodeIndex: new Map(),
  view: document.getElementById('tab-chat') ? 'chat' : 'starmap',
  projectId: new URLSearchParams(location.search).get('project') || null,
  agent: new URLSearchParams(location.search).get('agent') || null,
  snapshot: null,
  timeline: null,
  recalls: null,
  soul: null,
  soulLoading: false,
  soulError: null,
  goals: null,
  goalActive: null,
  candidates: null,
  candidatesLoading: false,
  candidatesError: null,
  candidateNotice: null,
  selectedCandidates: new Set(),
  credentials: null,
  credentialsLoading: false,
  credentialsError: null,
  health: null,
  healthLoading: false,
  healthError: null,
  selectedNode: null,
  selectedNeighbors: new Set(),
  hiddenRoles: new Set(),
  selectedDay: null,
  range: null,
  lodCap: 2,
  mobile: matchMedia('(max-width: 900px)').matches,
  reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
};
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
};
const num = (value) => Number(value ?? 0).toLocaleString(locale());
function soulTokens(text) {
  let units = 0;
  for (const char of String(text ?? '')) units += /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/u.test(char) ? 1 : 0.25;
  return Math.ceil(units);
}
const stamp = (ms) => (ms ? new Date(ms).toLocaleString(locale(), { hour12: false }) : '—');
function api(path, params = {}) {
  const url = new URL(`./${path.replace(/^\//, '')}`, location.href);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== '') url.searchParams.set(key, value);
  }
  return fetch(url, { headers: { accept: 'application/json' } }).then(async (response) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(localizeDynamic(body.message || body.error || `HTTP ${response.status}`));
    return body;
  });
}
let writeToken = readWriteToken() || null;
document.addEventListener('observatory-token', () => { writeToken = readWriteToken() || null; });
const writeTokenHint = () => L(`配对码：在终端运行 cogmem pair 生成；也可粘贴 ${(window.__COGMEM_COMPANION__ || {}).tokenPath || '<dataDir>/observatory-token'} 的内容。`, `ペアリングコード：ターミナルで cogmem pair を実行して生成；${(window.__COGMEM_COMPANION__ || {}).tokenPath || '<dataDir>/observatory-token'} の内容も貼り付けできます。`, `Pairing code: run cogmem pair in a terminal; you can also paste the contents of ${(window.__COGMEM_COMPANION__ || {}).tokenPath || '<dataDir>/observatory-token'}.`);
async function postJson(path, body) {
  if (!writeToken) throw new Error(L('没有写入令牌：把数据目录下 observatory-token 的内容粘贴到凭据或 Soul 页的令牌框。', '書き込みトークンがありません：データディレクトリの observatory-token の内容を認証情報またはソウルページのトークン欄に貼り付けてください。', 'No write token: paste the contents of observatory-token from the data directory into the token field on the Credentials or Soul page.'));
  const url = new URL(`./${path.replace(/^\//, '')}`, location.href);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-observatory-token': writeToken,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (rejectWriteToken(response)) {
    writeToken = null;
    throw new Error(L('写入令牌已失效：重新配对或粘贴数据目录下 observatory-token 的内容。', '書き込みトークンが無効です：再ペアリングするか、データディレクトリの observatory-token の内容を貼り付けてください。', 'Write token is invalid: pair again or paste the contents of observatory-token from the data directory.'));
  }
  if (!response.ok) throw new Error(localizeDynamic(data.message || data.error || `HTTP ${response.status}`));
  return data;
}
const map = {
  ready: false,
  needsFrame: true,
  fallback: false,
  layers: {},
  groups: { 0: [], 1: [], 2: [] },
  adjacency: new Map(),
  edgeList: [],
  focus: null,
  interacting: false,
};
function webglAvailable() {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}
function spriteTexture(inner, outer) {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, `rgba(255,255,255,${inner})`);
  gradient.addColorStop(0.28, `rgba(255,255,255,${inner * 0.36})`);
  gradient.addColorStop(1, `rgba(255,255,255,${outer})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
function ringTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.strokeStyle = 'rgba(230,194,110,0.95)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 7, 0, Math.PI * 2);
  ctx.stroke();
  return new THREE.CanvasTexture(canvas);
}
const POINT_VERTEX = `
  attribute float size;
  attribute float weight;
  varying vec3 vColor;
  varying float vWeight;
  varying float vDepth;
  void main() {
    vColor = color;
    vWeight = weight;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDepth = -mv.z;
    gl_PointSize = clamp(size * (480.0 / -mv.z), 1.0, 48.0);
    gl_Position = projectionMatrix * mv;
  }`;
const POINT_FRAGMENT = `
  uniform sampler2D uSprite;
  uniform float uFade;
  uniform float uFogDensity;
  varying vec3 vColor;
  varying float vWeight;
  varying float vDepth;
  void main() {
    float alpha = texture2D(uSprite, gl_PointCoord).a;
    float fog = exp(-uFogDensity * uFogDensity * vDepth * vDepth);
    gl_FragColor = vec4(vColor, clamp(alpha * vWeight * uFade * fog * 2.4, 0.0, 1.0));
  }`;
function lodBands() {
  return state.mobile
    ? { 1: [430, 250], 2: [0, -1] }
    : { 1: [560, 300], 2: [170, 95] };
}
function lodFade(lod, distance) {
  if (lod > state.lodCap) return 0;
  if (lod === 0) return 1;
  const [starts, full] = lodBands()[lod];
  if (distance <= full) return 1;
  if (distance >= starts) return 0;
  const t = (starts - distance) / (starts - full);
  return t * t * (3 - 2 * t);
}
function initMap() {
  if (map.ready) return;
  const canvas = $('map');
  if (!webglAvailable()) {
    initMap2d(canvas);
    return;
  }
  try {
    map.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch {
    const replacement = canvas.cloneNode(false);
    canvas.replaceWith(replacement);
    initMap2d(replacement);
    return;
  }
  map.renderer.setClearAlpha(0);
  map.scene = new THREE.Scene();
  map.scene.fog = new THREE.FogExp2(0x060b16, 0.0026);
  map.camera = new THREE.PerspectiveCamera(55, 1, 1, 4000);
  map.camera.position.set(0, 132, 138);
  map.sprite = spriteTexture(0.9, 0);
  map.controls = new THREE.OrbitControls(map.camera, canvas);
  map.controls.enableDamping = true;
  map.controls.dampingFactor = 0.075;
  map.controls.rotateSpeed = 0.6;
  map.controls.zoomSpeed = 0.9;
  map.controls.minDistance = 10;
  map.controls.maxDistance = 900;
  map.controls.autoRotate = !state.reducedMotion && !state.mobile;
  map.controls.autoRotateSpeed = 0.28;
  map.controls.addEventListener('change', () => { map.needsFrame = true; });
  map.controls.addEventListener('start', () => { map.controls.autoRotate = false; map.interacting = true; });
  map.controls.addEventListener('end', () => { map.interacting = false; });
  map.dust = dustPoints();
  map.scene.add(map.dust);
  map.nebula = nebulaClouds();
  map.scene.add(map.nebula);
  map.marker = new THREE.Sprite(new THREE.SpriteMaterial({
    map: ringTexture(), depthTest: false, transparent: true, opacity: 0.95,
  }));
  map.marker.visible = false;
  map.scene.add(map.marker);
  map.edges = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3)),
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  map.edges.frustumCulled = false;
  map.scene.add(map.edges);
  map.edgeHighlight = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3)),
    new THREE.LineBasicMaterial({ color: 0xe6c26e, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  map.edgeHighlight.frustumCulled = false;
  map.scene.add(map.edgeHighlight);
  new ResizeObserver(() => { resizeMap(); applyWeights(); }).observe(canvas.parentElement);
  bindMapEvents(canvas);
  map.ready = true;
  window.__cogmemObservatory = map;
  resizeMap();
  requestAnimationFrame(frame);
}
function bindMapEvents(canvas) {
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', () => { $('hovercard').classList.remove('on'); });
  canvas.addEventListener('click', onCanvasClick);
  canvas.addEventListener('keydown', onKeyDown);
}
function nebulaClouds() {
  const group = new THREE.Group();
  const colors = [0x31559f, 0x2a6f8f, 0x7a4a86, 0x27655c, 0x6b4a9e];
  for (let index = 0; index < colors.length; index += 1) {
    const material = new THREE.SpriteMaterial({
      map: spriteTexture(0.12, 0),
      color: colors[index],
      transparent: true,
      opacity: 0.13,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const cloud = new THREE.Sprite(material);
    const angle = (index / colors.length) * Math.PI * 2;
    cloud.position.set(Math.cos(angle) * 58, (index - 1) * 11, Math.sin(angle) * 58);
    cloud.scale.setScalar(160 + index * 36);
    group.add(cloud);
  }
  return group;
}
function dustPoints() {
  const count = state.mobile || state.reducedMotion ? 0 : 700;
  const positions = new Float32Array(Math.max(count, 1) * 3);
  let seed = 0x2f6e2b1;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let index = 0; index < count; index += 1) {
    const r = 190 + rand() * 160;
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    positions[index * 3] = r * Math.sin(phi) * Math.cos(theta);
    positions[index * 3 + 1] = r * Math.cos(phi) * 0.7;
    positions[index * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return new THREE.Points(geometry, new THREE.PointsMaterial({
    color: 0x9db8dd, size: 1.5, sizeAttenuation: false, transparent: true, opacity: 0.7,
    depthWrite: false, fog: false,
  }));
}
function initMap2d(canvas) {
  map.fallback = true;
  const ctx = canvas.getContext('2d');
  const stars = [];
  let seed = 0x2f6e2b1;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const count = state.mobile || state.reducedMotion ? 90 : 220;
  for (let index = 0; index < count; index += 1) {
    stars.push({ x: rand(), y: rand(), size: 0.4 + rand() * 1.4, alpha: 0.15 + rand() * 0.5 });
  }
  map.map2d = {
    ctx,
    width: 1,
    height: 1,
    scale: 2.6,
    minScale: 0.6,
    maxScale: 24,
    centerX: 0,
    centerZ: 0,
    rotation: 0,
    stars,
    pointers: new Map(),
    panning: null,
    pinch: null,
    dragged: false,
  };
  canvas.addEventListener('pointerdown', (event) => {
    canvas.setPointerCapture(event.pointerId);
    map.map2d.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (map.map2d.pointers.size === 2) {
      const [left, right] = [...map.map2d.pointers.values()];
      map.map2d.pinch = { distance: Math.hypot(left.x - right.x, left.y - right.y), scale: map.map2d.scale };
    } else {
      map.map2d.panning = { x: event.clientX, y: event.clientY };
      map.map2d.dragged = false;
    }
  });
  canvas.addEventListener('pointermove', (event) => {
    if (map.map2d.pointers.has(event.pointerId)) map.map2d.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (map.map2d.pinch && map.map2d.pointers.size === 2) {
      const [left, right] = [...map.map2d.pointers.values()];
      const distance = Math.hypot(left.x - right.x, left.y - right.y);
      if (distance > 0) map.map2d.scale = Math.max(map.map2d.minScale, Math.min(map.map2d.maxScale, map.map2d.pinch.scale * distance / map.map2d.pinch.distance));
      map.needsFrame = true;
      return;
    }
    if (!map.map2d.panning) return;
    const dx = event.clientX - map.map2d.panning.x;
    const dy = event.clientY - map.map2d.panning.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) map.map2d.dragged = true;
    map.map2d.centerX -= dx / map.map2d.scale;
    map.map2d.centerZ -= dy / map.map2d.scale;
    map.map2d.panning = { x: event.clientX, y: event.clientY };
    map.needsFrame = true;
  });
  const release = (event) => {
    map.map2d.pointers.delete(event.pointerId);
    if (map.map2d.pointers.size < 2) map.map2d.pinch = null;
    map.map2d.panning = null;
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    map.map2d.scale = Math.max(map.map2d.minScale, Math.min(map.map2d.maxScale, map.map2d.scale * Math.exp(-event.deltaY * 0.0012)));
    map.needsFrame = true;
  }, { passive: false });
  map.ready = true;
  bindMapEvents(canvas);
  new ResizeObserver(() => resizeMap()).observe(canvas.parentElement);
  window.__cogmemObservatory = map;
  resizeMap();
  requestAnimationFrame(frame);
}
function resizeMap2d(width, height) {
  const canvas = $('map');
  const devicePixelRatio = Math.min(window.devicePixelRatio || 1, state.mobile ? 1.5 : 2);
  canvas.width = Math.max(1, Math.round(width * devicePixelRatio));
  canvas.height = Math.max(1, Math.round(height * devicePixelRatio));
  map.map2d.ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  map.map2d.width = width;
  map.map2d.height = height;
  map.map2d.minScale = Math.min(width, height) / 260;
  map.map2d.scale = Math.max(map.map2d.scale, map.map2d.minScale);
  map.needsFrame = true;
}
function frame2d() {
  if (!map.ready) return;
  const idle = state.mobile || state.reducedMotion || state.selectedNode;
  if (!idle || map.needsFrame) draw2d();
  if (!idle && !state.reducedMotion) {
    map.map2d.rotation += 0.0009;
    map.needsFrame = true;
  }
}
function project2d(x, y, z) {
  const view = map.map2d;
  const cosine = Math.cos(view.rotation);
  const sine = Math.sin(view.rotation);
  const dx = x - view.centerX;
  const dz = z - view.centerZ;
  return {
    x: view.width / 2 + (dx * cosine - dz * sine) * view.scale,
    y: view.height / 2 + (dx * sine + dz * cosine) * view.scale,
    depth: y,
  };
}
function nearestNode2d(clientX, clientY, limit = 14) {
  const rect = $('map').getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  let best = null;
  let bestDistance = limit * limit * 4;
  for (const lod of visibleGroups()) {
    for (const node of map.groups[lod]) {
      const screen = project2d(node.x, node.y, node.z);
      const dx = screen.x - x;
      const dy = screen.y - y;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) { bestDistance = distance; best = node; }
    }
  }
  return best;
}
function weightFor(node) {
  let weight = 1;
  if (state.hiddenRoles.has(roleOf(node))) weight *= 0.06;
  if (state.range && node.occurredAt) {
    const day = new Date(node.occurredAt).toISOString().slice(0, 10);
    if (day < state.range[0] || day > state.range[1]) weight *= 0.12;
  }
  if (state.selectedNode) {
    if (node.id === state.selectedNode.id) weight *= 1;
    else if (state.selectedNeighbors.has(node.id)) weight *= 0.85;
    else weight *= 0.05;
  }
  return weight;
}
function draw2d() {
  const view = map.map2d;
  const ctx = view.ctx;
  ctx.clearRect(0, 0, view.width, view.height);
  const glow = ctx.createRadialGradient(view.width * 0.55, view.height * 0.45, 10, view.width * 0.55, view.height * 0.45, Math.max(view.width, view.height) * 0.8);
  glow.addColorStop(0, 'rgba(37,58,92,0.28)');
  glow.addColorStop(0.45, 'rgba(28,34,66,0.16)');
  glow.addColorStop(1, 'rgba(5,7,13,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, view.width, view.height);
  for (const star of view.stars) {
    ctx.globalAlpha = star.alpha;
    ctx.fillStyle = '#8fa6c8';
    ctx.fillRect(star.x * view.width, star.y * view.height, star.size, star.size);
  }
  ctx.globalAlpha = 1;
  ctx.beginPath();
  for (const edge of map.edgeList) {
    const source = project2d(edge.sourceNode.x, edge.sourceNode.y, edge.sourceNode.z);
    const target = project2d(edge.targetNode.x, edge.targetNode.y, edge.targetNode.z);
    ctx.moveTo(source.x, source.y);
    ctx.lineTo(target.x, target.y);
  }
  ctx.strokeStyle = state.selectedNode ? 'rgba(96,122,155,0.05)' : 'rgba(96,122,155,0.18)';
  ctx.lineWidth = 1;
  ctx.stroke();
  if (state.selectedNode) {
    ctx.beginPath();
    for (const edge of map.edgeList) {
      if (edge.source !== state.selectedNode.id && edge.target !== state.selectedNode.id) continue;
      const source = project2d(edge.sourceNode.x, edge.sourceNode.y, edge.sourceNode.z);
      const target = project2d(edge.targetNode.x, edge.targetNode.y, edge.targetNode.z);
      ctx.moveTo(source.x, source.y);
      ctx.lineTo(target.x, target.y);
    }
    ctx.strokeStyle = 'rgba(230,194,110,0.9)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  const ordered = [];
  for (const lod of visibleGroups()) for (const node of map.groups[lod]) ordered.push(node);
  ordered.sort((left, right) => right.z - left.z);
  for (const node of ordered) {
    const weight = weightFor(node);
    if (weight < 0.02) continue;
    const screen = project2d(node.x, node.y, node.z);
    const radius = Math.max(1.2, Math.sqrt(pointSizeFor(node)) * (state.mobile ? 0.55 : 0.75));
    ctx.globalAlpha = Math.min(1, weight * 0.9);
    ctx.fillStyle = colorFor(node);
    ctx.beginPath();
    ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
    ctx.fill();
    if (state.selectedNode?.id === node.id) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#e6c26e';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(screen.x, screen.y, radius + 5, 0, Math.PI * 2);
      ctx.stroke();
    } else if (state.selectedNeighbors.has(node.id)) {
      ctx.globalAlpha = 0.8;
      ctx.strokeStyle = 'rgba(230,194,110,0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(screen.x, screen.y, radius + 2.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  map.needsFrame = false;
}
function pointSizeFor(node) {
  const support = Math.log10(1 + Math.max(0, node.support)) * 2.1;
  const degree = Math.log10(1 + Math.max(0, node.degree ?? 0)) * 2.4;
  const activation = Math.min(Math.max(node.activation ?? 0, 0), 1) * 2.4;
  const base = node.lod === 2 ? 1.5 : 3.2;
  const size = Math.min(Math.max(base + support + degree + activation, 1.5), 14);
  return state.mobile ? size * 0.5 : size;
}
function buildMap(snapshot) {
  initMap();
  map.groups = { 0: [], 1: [], 2: [] };
  for (const node of snapshot.nodes) map.groups[node.lod].push(node);
  state.mobileDropped = 0;
  if (state.mobile && map.groups[1].length > MOBILE_L1_LIMIT) {
    state.mobileDropped = map.groups[1].length - MOBILE_L1_LIMIT;
    map.groups[1] = map.groups[1].slice(0, MOBILE_L1_LIMIT);
  }
  const nodeIndex = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const visible = new Set([...map.groups[0], ...map.groups[1], ...map.groups[2]].map((node) => node.id));
  map.adjacency = new Map();
  map.edgeList = [];
  for (const edge of snapshot.edges ?? []) {
    if (!visible.has(edge.source) || !visible.has(edge.target)) continue;
    const source = nodeIndex.get(edge.source);
    const target = nodeIndex.get(edge.target);
    if (!source || !target) continue;
    map.edgeList.push({ ...edge, sourceNode: source, targetNode: target });
    const left = map.adjacency.get(edge.source) ?? new Set();
    left.add(edge.target);
    map.adjacency.set(edge.source, left);
    const right = map.adjacency.get(edge.target) ?? new Set();
    right.add(edge.source);
    map.adjacency.set(edge.target, right);
  }
  if (map.fallback) {
    map.map2d.snapshot = snapshot;
    map.map2d.nodes = snapshot.nodes.filter((node) => visible.has(node.id));
    map.needsFrame = true;
    updateMapStats();
    return;
  }
  for (const lod of [0, 1, 2]) {
    if (map.layers[lod]) { map.scene.remove(map.layers[lod]); map.layers[lod].geometry.dispose(); }
  }
  for (const lod of [0, 1, 2]) {
    const nodes = map.groups[lod];
    const count = Math.max(nodes.length, 1);
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const weights = new Float32Array(count);
    const tint = new THREE.Color();
    nodes.forEach((node, index) => {
      positions[index * 3] = node.x;
      positions[index * 3 + 1] = node.y;
      positions[index * 3 + 2] = node.z;
      tint.set(colorFor(node));
      colors[index * 3] = tint.r;
      colors[index * 3 + 1] = tint.g;
      colors[index * 3 + 2] = tint.b;
      sizes[index] = pointSizeFor(node);
      weights[index] = 1;
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('size', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('weight', new THREE.BufferAttribute(weights, 1));
    const material = new THREE.ShaderMaterial({
      uniforms: { uSprite: { value: map.sprite }, uFade: { value: 1 }, uFogDensity: { value: 0.0032 } },
      vertexShader: POINT_VERTEX,
      fragmentShader: POINT_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
    });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.visible = nodes.length > 0;
    map.scene.add(points);
    map.layers[lod] = points;
  }
  const allEdges = new Float32Array(map.edgeList.length * 6);
  const allEdgeColors = new Float32Array(map.edgeList.length * 6);
  map.edgeList.forEach((edge, index) => {
    allEdges.set([edge.sourceNode.x, edge.sourceNode.y, edge.sourceNode.z, edge.targetNode.x, edge.targetNode.y, edge.targetNode.z], index * 6);
    const sourceColor = new THREE.Color(colorFor(edge.sourceNode));
    const targetColor = new THREE.Color(colorFor(edge.targetNode));
    allEdgeColors.set([sourceColor.r, sourceColor.g, sourceColor.b, targetColor.r, targetColor.g, targetColor.b], index * 6);
  });
  map.edges.geometry.setAttribute('position', new THREE.BufferAttribute(allEdges, 3));
  map.edges.geometry.setAttribute('color', new THREE.BufferAttribute(allEdgeColors, 3));
  map.edges.geometry.computeBoundingSphere();
  applyWeights();
  map.needsFrame = true;
  updateMapStats();
}
function resizeMap() {
  const canvas = $('map');
  const width = canvas.clientWidth || canvas.parentElement.clientWidth;
  const height = canvas.clientHeight || canvas.parentElement.clientHeight;
  if (!width || !height) return;
  if (map.fallback) { resizeMap2d(width, height); return; }
  map.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, state.mobile ? 1.5 : 2));
  map.renderer.setSize(width, height, false);
  map.camera.aspect = width / height;
  map.camera.updateProjectionMatrix();
  updateProjection();
  map.needsFrame = true;
}
function frame() {
  requestAnimationFrame(frame);
  if (!map.ready) return;
  if (map.fallback) { frame2d(); return; }
  if (map.onDemandIdle === undefined) map.onDemandIdle = state.mobile || state.reducedMotion;
  const focusing = updateFocus();
  const damping = map.controls.update();
  if (map.onDemandIdle && !map.needsFrame && !damping && !focusing) return;
  applyLodBands();
  updateProjection();
  map.renderer.render(map.scene, map.camera);
  map.needsFrame = false;
}
function updateFocus() {
  if (!map.focus) return false;
  const progress = Math.min(1, (performance.now() - map.focus.started) / map.focus.duration);
  const ease = progress * progress * (3 - 2 * progress);
  map.controls.target.lerpVectors(map.focus.fromTarget, map.focus.toTarget, ease);
  map.camera.position.lerpVectors(map.focus.fromPosition, map.focus.toPosition, ease);
  map.needsFrame = true;
  if (progress >= 1) map.focus = null;
  return true;
}
function updateProjection() {
  map.camera.updateMatrixWorld();
  map.camera.matrixWorldInverse.copy(map.camera.matrixWorld).invert();
  map.projection = new THREE.Matrix4()
    .multiplyMatrices(map.camera.projectionMatrix, map.camera.matrixWorldInverse)
    .elements;
}
function applyLodBands() {
  const distance = map.camera.position.distanceTo(map.controls.target);
  let changed = false;
  for (const lod of [0, 1, 2]) {
    const layer = map.layers[lod];
    if (!layer) continue;
    const fade = map.groups[lod].length ? lodFade(lod, distance) : 0;
    if (layer.material.uniforms.uFade.value !== fade) {
      layer.material.uniforms.uFade.value = fade;
      changed = true;
    }
    const visible = fade > 0.02;
    if (layer.visible !== visible) {
      layer.visible = visible;
      changed = true;
    }
  }
  if (changed) updateMapStats();
}
function applyWeights() {
  for (const lod of [0, 1, 2]) {
    const layer = map.layers[lod];
    if (!layer) continue;
    const weights = layer.geometry.attributes.weight;
    map.groups[lod].forEach((node, index) => {
      weights.array[index] = weightFor(node);
    });
    weights.needsUpdate = true;
  }
  if (map.edges) map.edges.material.opacity = state.selectedNode ? 0.08 : 0.4;
  map.needsFrame = true;
}
function visibleGroups() {
  if (map.fallback) {
    return [0, 1, 2].filter((lod) => map.groups[lod].length > 0 && lod <= state.lodCap && !(state.mobile && lod === 2));
  }
  const distance = map.camera.position.distanceTo(map.controls.target);
  return [0, 1, 2].filter((lod) => map.groups[lod].length > 0 && lodFade(lod, distance) > 0.02);
}
function projectToScreen(x, y, z) {
  if (map.fallback) return project2d(x, y, z);
  const matrix = map.projection;
  const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
  if (w <= 0) return null;
  const ndcX = (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w;
  const ndcY = (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w;
  const canvas = $('map');
  return { x: (ndcX * 0.5 + 0.5) * canvas.clientWidth, y: (-ndcY * 0.5 + 0.5) * canvas.clientHeight };
}
function nearestNode(clientX, clientY, limit = 14) {
  if (map.fallback) return nearestNode2d(clientX, clientY, limit);
  if (!map.projection) return null;
  const rect = $('map').getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  let best = null;
  let bestDistance = limit * limit * 4;
  for (const lod of visibleGroups()) {
    const nodes = map.groups[lod];
    const positions = map.layers[lod].geometry.attributes.position.array;
    for (let index = 0; index < nodes.length; index += 1) {
      const screen = projectToScreen(positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]);
      if (!screen) continue;
      const dx = screen.x - x;
      const dy = screen.y - y;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) { bestDistance = distance; best = nodes[index]; }
    }
  }
  return best;
}
let hoverPending = 0;
function onPointerMove(event) {
  if (hoverPending) return;
  hoverPending = window.setTimeout(() => {
    hoverPending = 0;
    const node = nearestNode(event.clientX, event.clientY);
    const card = $('hovercard');
    if (!node) { card.classList.remove('on'); return; }
    const rect = $('map').getBoundingClientRect();
    card.innerHTML = '';
    card.append(el('span', { class: 't', text: node.label || node.id }));
    card.append(el('span', {
      class: 's',
      text: `${ROLE_LABEL[roleOf(node)]} · ${node.type}${node.status && node.status !== 'active' ? ` · ${node.status}` : ''} · ${num(node.degree ?? 0)} ${L('条连边', '本の辺', 'edges')} · ${L('证据', '根拠', 'evidence')} ${num(node.evidenceTotal)}`,
    }));
    card.classList.add('on');
    card.style.left = `${Math.min(event.clientX - rect.left + 14, rect.width - 240)}px`;
    card.style.top = `${Math.max(event.clientY - rect.top - 12, 8)}px`;
  }, 50);
}
function selectNode(node, options = {}) {
  state.selectedNode = node;
  renderMapCard(node);
  drawMiniMap();
  state.selectedNeighbors = new Set(node ? [node.id, ...(map.adjacency.get(node.id) ?? [])] : []);
  if (map.marker) {
    map.marker.visible = Boolean(node);
    if (node) map.marker.position.set(node.x, node.y, node.z);
  }
  if (!node) clearHighlight();
  else {
    drawHighlight(node, state.selectedNeighbors);
    focusNode(node);
  }
  applyWeights();
  map.needsFrame = true;
  if (!node) { renderMapCard(null); drawMiniMap(); renderPanel(); return; }
  if (options.fromSnapshot && state.demo) {
    const detail = demoDetail(node);
    renderMapCard(node, detail);
    renderPanel({ node, detail });
    return;
  }
  if (options.fromSnapshot) {
    renderPanel({ node, detail: 'loading' });
    api(`node/${encodeURIComponent(node.id)}`, { project: state.projectId, agent: state.agent })
      .then((detail) => {
        if (state.selectedNode !== node) return;
        const neighborIds = new Set(state.selectedNeighbors);
        for (const edge of detail.neighbors || []) {
          const other = edge.source === node.id ? edge.target : edge.source;
          if (state.nodeIndex.has(other)) neighborIds.add(other);
        }
        state.selectedNeighbors = neighborIds;
        drawHighlight(node, neighborIds);
        applyWeights();
        renderMapCard(node, detail);
        renderPanel({ node, detail });
      })
      .catch((error) => renderPanel({ node, error: error.message }));
  }
}
function demoDetail(node) {
  const neighbours = (state.snapshot.nodes ?? [])
    .filter((item) => item.id !== node.id && item.topicPath && item.topicPath === node.topicPath)
    .slice(0, 3);
  return {
    ...node,
    status: 'active',
    summary: `${L('（虚构演示条目，不对应任何真实记忆）', '（架空のデモ項目。実在の記憶には対応しません）', '(Fictional demo item; no real memory) ')}${node.label}`,
    evidenceTotal: 2,
    evidenceReturned: 1,
    evidence: [{
      eventId: `evt-demo-${node.id.replace(/[^\w]/g, '-')}`,
      drilldown: `cogmem memory show --event evt-demo --project ${state.projectId} --before 2 --after 2 --json`,
    }],
    neighbors: neighbours.map((item) => ({ source: node.id, relation: 'RELATED_TO', target: item.id, confidence: 0.5, evidenceEventIds: [] })),
  };
}
function focusNode(node) {
  if (map.fallback) {
    const target = map.map2d;
    target.centerX = node.x;
    target.centerZ = node.z;
    target.scale = Math.max(target.scale, target.minScale * 2.2);
    map.needsFrame = true;
    return;
  }
  map.controls.autoRotate = false;
  const toTarget = new THREE.Vector3(node.x, node.y, node.z);
  const offset = map.camera.position.clone().sub(map.controls.target);
  offset.setLength(Math.max(30, Math.min(offset.length(), 72)));
  map.focus = {
    fromTarget: map.controls.target.clone(),
    toTarget,
    fromPosition: map.camera.position.clone(),
    toPosition: toTarget.clone().add(offset),
    started: performance.now(),
    duration: 420,
  };
}
function drawHighlight(node, neighbors) {
  state.selectedNeighbors = new Set(neighbors);
  if (map.fallback) { map.needsFrame = true; return; }
  const points = [];
  for (const edge of map.edgeList) {
    if (edge.source !== node.id && edge.target !== node.id) continue;
    points.push(edge.sourceNode.x, edge.sourceNode.y, edge.sourceNode.z, edge.targetNode.x, edge.targetNode.y, edge.targetNode.z);
  }
  const geometry = map.edgeHighlight.geometry;
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(points), 3));
  geometry.computeBoundingSphere();
  map.needsFrame = true;
}
function clearHighlight() {
  state.selectedNeighbors = new Set();
  if (map.edgeHighlight) {
    map.edgeHighlight.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  }
  map.needsFrame = true;
}
function onCanvasClick(event) {
  if (map.fallback && map.map2d.dragged) { map.map2d.dragged = false; return; }
  const node = nearestNode(event.clientX, event.clientY);
  if (!node) { selectNode(null); return; }
  selectNode(node, { fromSnapshot: true });
}
function onKeyDown(event) {
  const canvas = $('map');
  if (map.fallback) {
    const pan = (dx, dy) => {
      map.map2d.centerX -= dx / map.map2d.scale;
      map.map2d.centerZ -= dy / map.map2d.scale;
      map.needsFrame = true;
    };
    if (event.key === 'ArrowLeft') { pan(24, 0); event.preventDefault(); }
    else if (event.key === 'ArrowRight') { pan(-24, 0); event.preventDefault(); }
    else if (event.key === 'ArrowUp') { pan(0, 24); event.preventDefault(); }
    else if (event.key === 'ArrowDown') { pan(0, -24); event.preventDefault(); }
    else if (event.key === '+' || event.key === '=') { map.map2d.scale *= 1.15; map.needsFrame = true; event.preventDefault(); }
    else if (event.key === '-' || event.key === '_') { map.map2d.scale /= 1.15; map.needsFrame = true; event.preventDefault(); }
    else if (event.key === 'Enter') {
      const rect = canvas.getBoundingClientRect();
      const node = nearestNode(rect.left + rect.width / 2, rect.top + rect.height / 2, 60);
      if (node) selectNode(node, { fromSnapshot: true });
      event.preventDefault();
    } else if (event.key === 'Escape') selectNode(null);
    return;
  }
  const rotate = (dx, dy) => {
    map.controls.autoRotate = false;
    const offset = map.camera.position.clone();
    const spherical = new THREE.Spherical().setFromVector3(offset);
    spherical.theta -= dx;
    spherical.phi = Math.min(Math.max(spherical.phi - dy, 0.12), Math.PI - 0.12);
    map.camera.position.setFromSpherical(spherical);
    map.camera.lookAt(map.controls.target);
    map.needsFrame = true;
  };
  if (event.key === 'ArrowLeft') { rotate(0.12, 0); event.preventDefault(); }
  else if (event.key === 'ArrowRight') { rotate(-0.12, 0); event.preventDefault(); }
  else if (event.key === 'ArrowUp') { rotate(0, 0.1); event.preventDefault(); }
  else if (event.key === 'ArrowDown') { rotate(0, -0.1); event.preventDefault(); }
  else if (event.key === '+' || event.key === '=') { map.camera.position.multiplyScalar(0.9); map.needsFrame = true; event.preventDefault(); }
  else if (event.key === '-' || event.key === '_') { map.camera.position.multiplyScalar(1.1); map.needsFrame = true; event.preventDefault(); }
  else if (event.key === 'Enter') {
    const rect = canvas.getBoundingClientRect();
    const node = nearestNode(rect.left + rect.width / 2, rect.top + rect.height / 2, 60);
    if (node) selectNode(node, { fromSnapshot: true });
    event.preventDefault();
  } else if (event.key === 'Escape') { selectNode(null); }
}
function updateMapStats() {
  const snapshot = state.snapshot;
  if (!snapshot) return;
  const bands = visibleGroups();
  const shown = bands.reduce((sum, lod) => sum + map.groups[lod].length, 0);
  const caps = [];
  if (state.mobileDropped) caps.push(t('mobileCap').replace('{limit}', num(MOBILE_L1_LIMIT)).replace('{omitted}', num(state.mobileDropped)));
  if (snapshot.truncation) caps.push(t('snapshotCap').replace('{limit}', num(snapshot.truncation.limit)));
  const mode = map.fallback ? t('mode2d') : '3D';
  $('map-stats').textContent = `${mode} · ${num(shown)} / ${num(snapshot.nodes.length)} ${t('nodes')} · ${num(map.edgeList.length)} / ${num(snapshot.counts.edgesTotal)} ${t('edges')} · LOD ${bands.map((lod) => `L${lod}`).join('+') || t('none')}`
    + (caps.length ? ` · ${caps.join(' · ')}` : '');
}
function renderTimeline() {
  const host = $('view-timeline');
  host.innerHTML = '';
  const timeline = state.timeline;
  if (!timeline || !timeline.histogram.days.length) {
    host.append(emptyState(t('timelineEmptyTitle'), t('timelineEmptyBody')));
    return;
  }
  const days = timeline.histogram.days;
  const series = timeline.histogram.series;
  const width = 1000;
  const height = 300;
  const pad = { top: 16, right: 16, bottom: 34, left: 46 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const max = Math.max(1, ...series.flatMap((item) => item.counts));
  const step = plotWidth / days.length;
  const barWidth = Math.max(1, step - 0.6);
  const yFor = (value) => pad.top + plotHeight - (value / max) * plotHeight;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'chart');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', L(`按天的事件分布，共 ${num(days.length)} 天`, `日ごとのイベント分布、全 ${num(days.length)} 日`, `Events by day, ${num(days.length)} days`));
  for (let tick = 0; tick <= 4; tick += 1) {
    const value = (max / 4) * tick;
    const y = yFor(value);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', pad.left); line.setAttribute('x2', width - pad.right);
    line.setAttribute('y1', y); line.setAttribute('y2', y);
    line.setAttribute('class', 'grid-line');
    svg.append(line);
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.setAttribute('x', pad.left - 6); label.setAttribute('y', y + 3);
    label.setAttribute('text-anchor', 'end'); label.setAttribute('class', 'axis');
    label.textContent = num(Math.round(value));
    svg.append(label);
  }
  const seriesColor = (index) => SERIES_COLORS[index % SERIES_COLORS.length];
  days.forEach((day, dayIndex) => {
    let cursor = pad.top + plotHeight;
    series.forEach((item, seriesIndex) => {
      const value = item.counts[dayIndex];
      if (!value) return;
      const barHeight = (value / max) * plotHeight;
      cursor -= barHeight;
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', pad.left + dayIndex * step);
      rect.setAttribute('y', cursor);
      rect.setAttribute('width', barWidth);
      rect.setAttribute('height', Math.max(barHeight, 0.8));
      rect.setAttribute('fill', seriesColor(seriesIndex));
      rect.setAttribute('class', 'bar');
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      title.textContent = `${day} · ${item.eventType} · ${num(value)}`;
      rect.append(title);
      svg.append(rect);
    });
  });
  const first = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  first.setAttribute('x', pad.left); first.setAttribute('y', height - 12);
  first.setAttribute('class', 'axis'); first.textContent = days[0];
  svg.append(first);
  const last = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  last.setAttribute('x', width - pad.right); last.setAttribute('y', height - 12);
  last.setAttribute('text-anchor', 'end'); last.setAttribute('class', 'axis');
  last.textContent = days[days.length - 1];
  svg.append(last);
  const brushRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  brushRect.setAttribute('class', 'brush');
  brushRect.setAttribute('y', pad.top);
  brushRect.setAttribute('height', plotHeight);
  brushRect.setAttribute('width', 0);
  brushRect.setAttribute('visibility', 'hidden');
  svg.append(brushRect);
  const wrapper = el('div', { class: 'chart-wrap' });
  wrapper.append(svg);
  host.append(wrapper);
  host.append(el('div', { class: 'tl-legend' }, series.map((item, index) => el('span', {}, [
    el('span', { class: 'swatch', style: `color:${seriesColor(index)}` }),
    `${item.eventType} · ${num(timeline.histogram.totals[item.eventType] ?? 0)}`,
  ]))));
  const dayPanel = el('div', { class: 'day-panel' });
  host.append(dayPanel);
  renderDayPanel(dayPanel);
  let startX = null;
  const dayAt = (event) => {
    const rect = svg.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    const index = Math.floor(((ratio * width) - pad.left) / step);
    return Math.max(0, Math.min(days.length - 1, index));
  };
  svg.addEventListener('pointerdown', (event) => {
    startX = dayAt(event);
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener('pointermove', (event) => {
    if (startX === null) return;
    const current = dayAt(event);
    const low = Math.min(startX, current);
    const high = Math.max(startX, current);
    brushRect.setAttribute('visibility', 'visible');
    brushRect.setAttribute('x', pad.left + low * step);
    brushRect.setAttribute('width', (high - low + 1) * step);
  });
  svg.addEventListener('pointerup', (event) => {
    if (startX === null) return;
    const current = dayAt(event);
    brushRect.setAttribute('visibility', 'hidden');
    const low = Math.min(startX, current);
    const high = Math.max(startX, current);
    startX = null;
    if (low === high) {
      state.range = null;
      state.selectedDay = days[low];
    } else {
      state.range = [days[low], days[high]];
      state.selectedDay = null;
    }
    applyWeights();
    renderDayPanel(dayPanel);
    renderPanel();
  });
}
function renderDayPanel(host) {
  host.innerHTML = '';
  const timeline = state.timeline;
  if (!timeline) return;
  if (state.range) {
    host.append(el('div', {}, [
      el('h3', { text: L(`范围 ${state.range[0]} → ${state.range[1]}`, `範囲 ${state.range[0]} → ${state.range[1]}`, `Range ${state.range[0]} → ${state.range[1]}`) }),
      el('p', { class: 'dim', text: L('星图里落在范围外的节点已变暗。', '星図で範囲外のノードは暗くなっています。', 'Nodes outside the range are dimmed in the starmap.') }),
      el('button', { class: 'chip', type: 'button', text: L('清除范围', '範囲をクリア', 'Clear range'), onclick: () => { state.range = null; applyWeights(); renderDayPanel(host); renderPanel(); } }),
    ]));
    return;
  }
  const day = state.selectedDay;
  if (!day) {
    host.append(el('div', {}, [
      el('h3', { text: L('选一天', '日を選択', 'Select a day') }),
      el('p', { class: 'dim', text: L('拖动刷选一段时间范围，或点一天看当天的构成与当天新建的 L1 节点。', 'ドラッグで期間を選択するか、日を押してその日の構成と新しく作られた L1 ノードを見ます。', 'Drag to select a range, or click a day to see its composition and newly created L1 nodes.') }),
    ]));
    return;
  }
  const index = timeline.histogram.days.indexOf(day);
  const composition = timeline.histogram.series
    .map((item) => ({ type: item.eventType, value: item.counts[index] ?? 0 }))
    .filter((item) => item.value > 0)
    .sort((left, right) => right.value - left.value);
  const created = (state.snapshot?.nodes ?? []).filter((node) => {
    if (node.lod !== 1 || !node.occurredAt) return false;
    return new Date(node.occurredAt).toISOString().slice(0, 10) === day;
  }).slice(0, 40);
  host.append(el('div', {}, [
    el('h3', { text: day }),
    composition.length
      ? el('ul', { class: 'plain' }, composition.map((item) => el('li', {}, [
        el('span', { text: item.type }), el('span', { class: 'num', text: num(item.value) }),
      ])))
      : el('p', { class: 'dim', text: L('这一天没有记录在案的事件。', 'この日は記録されたイベントがありません。', 'No events were recorded on this day.') }),
  ]));
  host.append(el('div', {}, [
    el('h3', { text: L(`当天新建的 L1 节点（${num(created.length)}）`, `その日に作られた L1 ノード（${num(created.length)}）`, `L1 nodes created that day (${num(created.length)})`) }),
    created.length
      ? el('ul', { class: 'plain' }, created.map((node) => el('li', {}, [
        el('button', { type: 'button', text: node.label || node.id, onclick: () => { showView('starmap'); selectNode(node, { fromSnapshot: true }); } }),
        el('span', { class: 'num dim', text: node.type }),
      ])))
      : el('p', { class: 'dim', text: L('当天没有新建的聚合节点。', 'その日に新しく作られた集約ノードはありません。', 'No aggregate nodes were created that day.') }),
  ]));
}
function renderRecalls() {
  const host = $('view-recalls');
  host.innerHTML = '';
  host.style.height = '100%';
  const recalls = state.recalls;
  const split = el('div', { class: 'split' });
  const list = el('div', { class: 'list' });
  const detail = el('div', { class: 'trace', id: 'recall-detail' });
  split.append(list, detail);
  host.append(split);
  if (!recalls || !recalls.available) {
    list.append(emptyState(L('这个库还没有存过召回决策', 'この庫にはまだ想起判断が保存されていません', 'No recall decisions stored yet'), L('召回检查页只读已经落库的 trace（trace_events），首版不在页面里现场跑 explain。这个数据库里还没有那张表，或者它还是空的。', '想起検査ページは保存済みの trace（trace_events）を読むだけで、ページ内で explain を実行しません。このデータベースにはまだその表がないか、空です。', 'Recall check only reads stored traces (trace_events); it does not run explain live in this page. This database has no trace table yet, or it is empty.')));
    detail.append(emptyState(L('没有可展开的决策', '展開できる判断がありません', 'No decision to expand'), L('等宿主侧把 recall.request / recall.result 落进 trace 之后，这里会按任务列出每一次决策。', 'ホスト側が recall.request / recall.result を trace に書き込むと、ここにタスクごとの判断が表示されます。', 'Once the host writes recall.request / recall.result into trace, each decision is listed here by task.')));
    return;
  }
  if (!recalls.recalls.length) {
    list.append(emptyState(L('当前范围内没有召回决策', 'この範囲に想起判断がありません', 'No recall decisions in this scope'), L('换一个项目或智能体范围再试。', '別のプロジェクトまたはエージェント範囲で試してください。', 'Try another project or agent scope.')));
    detail.append(emptyState(L('没有可展开的决策', '展開できる判断がありません', 'No decision to expand'), L('列表为空时没有详情可看。', '一覧が空のときは詳細がありません。', 'No details to show when the list is empty.')));
    return;
  }
  const items = [];
  for (const recall of recalls.recalls) {
    const button = el('button', { class: 'recall-item', type: 'button' }, [
      el('span', { class: 'q', text: recall.query || L('(无查询文本)', '（クエリなし）', '(no query text)') }),
      el('span', { class: 'm', text: `${stamp(recall.startedAt)} · ${recall.decision} · ${recall.taskId || recall.recallId}` }),
    ]);
    button.addEventListener('click', () => {
      for (const other of items) other.setAttribute('aria-current', 'false');
      button.setAttribute('aria-current', 'true');
      showRecallDetail(detail, recall.taskId || recall.recallId);
    });
    items.push(button);
    list.append(button);
  }
  items[0].setAttribute('aria-current', 'true');
  showRecallDetail(detail, recalls.recalls[0].taskId || recalls.recalls[0].recallId);
}
function showRecallDetail(host, recallId) {
  host.innerHTML = '';
  if (state.demo) {
    const recall = (state.recalls?.recalls ?? []).find((item) => (item.taskId || item.recallId) === recallId);
    if (recall) renderRecallDetail(host, { ...recall, chain: [] });
    else host.append(emptyState(L('这条 trace 打不开', 'この trace は開けません', 'Cannot open this trace'), L('演示数据里没有这一条。', 'デモデータにこの項目はありません。', 'Demo data has no such recall.')));
    return;
  }
  host.append(el('div', { class: 'skeleton w80' }), el('div', { class: 'skeleton w60' }), el('div', { class: 'skeleton w40' }));
  api(`recalls/${encodeURIComponent(recallId)}`, { project: state.projectId, agent: state.agent })
    .then((detail) => renderRecallDetail(host, detail))
    .catch((error) => {
      host.innerHTML = '';
      host.append(emptyState(L('这条 trace 打不开', 'この trace は開けません', 'Cannot open this trace'), error.message));
    });
}
function renderRecallDetail(host, detail) {
  host.innerHTML = '';
  const payload = detail.payload ?? {};
  host.append(el('h3', { text: detail.query || L('(无查询文本)', '（クエリなし）', '(no query text)') }));
  host.append(el('dl', { class: 'kv' }, [
    el('dt', { text: L('决策 id', '判断 ID', 'Decision id') }), el('dd', { text: detail.recallId }),
    el('dt', { text: L('时间', '時刻', 'Time') }), el('dd', { text: stamp(detail.startedAt) }),
    el('dt', { text: L('任务', 'タスク', 'Task') }), el('dd', { text: detail.taskId || '—' }),
  ]));
  const suppressed = Array.isArray(payload.suppressed) ? payload.suppressed : [];
  if (suppressed.length) {
    host.append(el('h2', { class: 'head', text: L('被门控 / 抑制', 'ゲート / 抑制', 'Gated / suppressed'), style: 'margin-top:0.875rem' }));
    host.append(el('div', { class: 'suppressed' }, suppressed.map((entry) =>
      el('span', { text: `${entry.reason ?? L('未知', '不明', 'unknown')} × ${num(entry.count ?? 0)}` }))));
  }
  if (detail.chain?.length > 1) {
    host.append(el('h2', { class: 'head', text: L('决策链', '判断チェーン', 'Decision chain'), style: 'margin-top:0.875rem' }));
    host.append(el('ul', { class: 'plain' }, detail.chain.map((step) =>
      el('li', {}, [el('span', { text: step.eventType }), el('span', { class: 'dim', text: stamp(step.timestamp) })]))));
    if (detail.chainTruncated) {
      host.append(el('div', { class: 'notice', text: L(`决策链已截断：仅显示最近 ${num(detail.chainLimit)} 跳。`, `判断チェーンは切り詰められました：直近 ${num(detail.chainLimit)} ステップのみ表示します。`, `Decision chain truncated: only the latest ${num(detail.chainLimit)} hops are shown.`) }));
    }
  }
  host.append(el('h2', { class: 'head', text: L('完整 payload', '完全な payload', 'Full payload'), style: 'margin-top:0.875rem' }));
  host.append(el('pre', { class: 'json', text: JSON.stringify(payload, null, 2) }));
}
function roleTotals() {
  const totals = Object.fromEntries(STAR_ROLES.map((role) => [role.id, 0]));
  for (const node of state.snapshot?.nodes ?? []) totals[roleOf(node)] += 1;
  return totals;
}
function roleTypes() {
  const result = Object.fromEntries(STAR_ROLES.map((role) => [role.id, new Map()]));
  for (const node of state.snapshot?.nodes ?? []) {
    const types = result[roleOf(node)];
    types.set(node.type, (types.get(node.type) ?? 0) + 1);
  }
  return result;
}
function filterRole(roleId) {
  state.hiddenRoles = new Set(STAR_ROLES.filter((role) => role.id !== roleId).map((role) => role.id));
  showView('starmap');
  applyWeights();
  renderLegend();
  map.needsFrame = true;
  updateMapStats();
}
function candidateActionLabel(action) {
  if (action === 'promote') return L('批准', '承認', 'Promote');
  if (action === 'reject') return L('拒绝', '拒否', 'Reject');
  return L('延期', '延期', 'Defer');
}
async function loadCandidates() {
  if (state.demo) {
    state.candidates = { candidates: [] };
    state.candidatesLoading = false;
    state.candidatesError = null;
    renderClassification();
    return;
  }
  state.candidatesLoading = true;
  state.candidatesError = null;
  try {
    state.candidates = await api('candidates', { project: state.projectId, limit: 200 });
  } catch (error) {
    state.candidates = null;
    state.candidatesError = error.message;
  } finally {
    state.candidatesLoading = false;
    state.selectedCandidates.clear();
    if (state.view === 'classification') renderClassification();
  }
}
function candidateContent(candidate) {
  return typeof candidate.content === 'string' ? candidate.content : JSON.stringify(candidate.content ?? {}, null, 2);
}
function candidatePreview(candidate) {
  const lines = candidateContent(candidate).split('\n');
  return lines.length > 3 ? `${lines.slice(0, 3).join('\n')}\n…` : lines.join('\n');
}
function candidateBatchConfirm(label, selected) {
  return L(`对 ${selected.length} 条候选执行「${label}」？\n\n${selected.map((candidate) => `${candidate.candidateId}\n${candidatePreview(candidate)}`).join('\n\n')}`, `${selected.length} 件の候補に「${label}」を実行しますか？\n\n${selected.map((candidate) => `${candidate.candidateId}\n${candidatePreview(candidate)}`).join('\n\n')}`, `Apply "${label}" to ${selected.length} candidates?\n\n${selected.map((candidate) => `${candidate.candidateId}\n${candidatePreview(candidate)}`).join('\n\n')}`);
}
function candidateExpiry(candidate) {
  const left = Math.ceil((candidate.expiresAt - Date.now()) / 86_400_000);
  return left <= 0 ? L('已逾期', '期限切れ', 'Expired') : left <= 7 ? L(`${left} 天内过期`, `${left} 日以内に期限切れ`, `Expires in ${left} days`) : L(`${stamp(candidate.expiresAt)} 过期`, `${stamp(candidate.expiresAt)} に期限切れ`, `Expires ${stamp(candidate.expiresAt)}`);
}
async function reviewCandidate(candidate, action) {
  let reviewAfter;
  if (action === 'defer') {
    const days = Number(prompt(L('延期天数', '延長日数', 'Defer days'), '7'));
    if (!Number.isFinite(days) || days <= 0) return;
    reviewAfter = Date.now() + Math.round(days * 86_400_000);
  }
  state.candidateNotice = null;
  try {
    await postJson(`candidates/${encodeURIComponent(candidate.candidateId)}/${action}`, {
      projectId: state.projectId,
      contentHash: candidate.contentHash,
      reason: 'star_sea_review',
      ...(reviewAfter ? { reviewAfter } : {}),
    });
    state.candidateNotice = L(`已${candidateActionLabel(action)} 1 条候选。`, `候補 1 件を「${candidateActionLabel(action)}」しました。`, `${candidateActionLabel(action)}: 1 candidate.`);
    await reload();
  } catch (error) {
    state.candidateNotice = error.message;
    renderClassification();
  }
}
async function reviewCandidateBatch(action) {
  const selected = (state.candidates?.candidates ?? []).filter((candidate) => state.selectedCandidates.has(candidate.candidateId));
  if (selected.length === 0) {
    state.candidateNotice = L('先勾选候选。', '先に候補を選択してください。', 'Select candidates first.');
    renderClassification();
    return;
  }
  if (selected.length > 20) {
    state.candidateNotice = L('一次最多处理 20 条候选。', '一度に処理できる候補は最大 20 件です。', 'At most 20 candidates can be reviewed at once.');
    renderClassification();
    return;
  }
  let reviewAfter;
  if (action === 'defer') {
    const days = Number(prompt(L('延期天数', '延長日数', 'Defer days'), '7'));
    if (!Number.isFinite(days) || days <= 0) return;
    reviewAfter = Date.now() + Math.round(days * 86_400_000);
  }
  const label = candidateActionLabel(action);
  if (!confirm(candidateBatchConfirm(label, selected))) return;
  state.candidateNotice = null;
  try {
    await postJson('candidates/batch', {
      projectId: state.projectId,
      action,
      confirm: true,
      reason: 'star_sea_batch_review',
      items: selected.map((candidate) => ({ candidateId: candidate.candidateId, contentHash: candidate.contentHash })),
      ...(reviewAfter ? { reviewAfter } : {}),
    });
    state.candidateNotice = L(`已${label} ${selected.length} 条候选。`, `候補 ${selected.length} 件を「${label}」しました。`, `${label}: ${selected.length} candidates.`);
    await reload();
  } catch (error) {
    state.candidateNotice = error.message;
    renderClassification();
  }
}
function candidateReviewSection() {
  const section = el('div', { class: 'section' });
  section.append(el('h2', { class: 'head', text: L('候选审核', '候補審査', 'Candidate review') }));
  section.append(el('p', { class: 'dim', text: L('待确认候选按过期时间从近到远排列；批准、拒绝、延期都写同一审核账本，审计行 surface=observatory。', '保留中の候補を期限の近い順に並べます。承認・却下・延期は同じ審査台帳に記録され、監査行の surface=observatory になります。', 'Pending candidates are ordered by nearest expiry; promote, reject and defer all write the same review ledger with audit row surface=observatory.') }));
  if (state.candidateNotice) section.append(el('p', { class: 'notice', text: state.candidateNotice }));
  section.append(el('p', { class: 'hint', text: writeTokenHint() }));
  section.append(credentialTokenInput());
  if (state.candidatesLoading && !state.candidates) {
    section.append(el('div', { class: 'skeleton w60' }), el('div', { class: 'skeleton' }));
    return section;
  }
  if (state.candidatesError) {
    section.append(el('p', { class: 'dim', text: state.candidatesError }));
    return section;
  }
  const candidates = state.candidates?.candidates ?? [];
  if (candidates.length === 0) {
    section.append(el('p', { class: 'dim', text: L('没有待确认候选。', '保留中の候補はありません。', 'No pending candidates.') }));
    return section;
  }
  const selected = el('span', { class: 'dim', text: L('已选 0 条', '0 件選択中', '0 selected') });
  const toolbar = el('div', { class: 'soul-toolbar' }, [
    selected,
    ...['promote', 'reject', 'defer'].map((action) => el('button', {
      class: 'chip',
      type: 'button',
      text: L(`批量${candidateActionLabel(action)}`, `一括${candidateActionLabel(action)}`, `Batch ${candidateActionLabel(action)}`),
      onclick: () => void reviewCandidateBatch(action),
    })),
  ]);
  section.append(toolbar);
  const table = el('table', { class: 'audit-table' }, [
    el('thead', {}, [el('tr', {}, [
      el('th', { text: L('选', '選択', 'Select') }),
      el('th', { text: L('候选', '候補', 'Candidate') }),
      el('th', { text: L('置信度', '信頼度', 'Confidence') }),
      el('th', { text: L('过期', '期限', 'Expiry') }),
      el('th', { text: L('操作', '操作', 'Actions') }),
    ])]),
  ]);
  const body = el('tbody');
  for (const candidate of candidates) {
    const checkbox = el('input', {
      type: 'checkbox',
      'aria-label': L(`选择 ${candidate.candidateId}`, `${candidate.candidateId} を選択`, `Select ${candidate.candidateId}`),
    });
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.selectedCandidates.add(candidate.candidateId);
      else state.selectedCandidates.delete(candidate.candidateId);
      selected.textContent = L(`已选 ${state.selectedCandidates.size} 条`, `${state.selectedCandidates.size} 件選択中`, `${state.selectedCandidates.size} selected`);
    });
    const text = candidateContent(candidate);
    const details = text.length > 260 ? el('details', { class: 'candidate-content', open: true }, [
      el('summary', { text: L('完整内容', '全文', 'Full content') }),
      el('pre', { class: 'json', text }),
    ]) : null;
    const promote = el('button', { class: 'primary', type: 'button', text: candidateActionLabel('promote'), onclick: () => void reviewCandidate(candidate, 'promote') });
    if (details) details.addEventListener('toggle', () => { promote.disabled = !details.open; });
    const actions = [promote, ...['reject', 'defer'].map((action) => el('button', {
      class: 'chip', type: 'button', text: candidateActionLabel(action), onclick: () => void reviewCandidate(candidate, action),
    }))];
    body.append(el('tr', {}, [
      el('td', {}, [checkbox]),
      el('td', {}, [
        el('div', { class: 'hint', text: `${candidate.candidateType} · ${candidate.candidateId}` }),
        details ?? el('pre', { class: 'json', text }),
        candidate.statusReason ? el('div', { class: 'hint', text: candidate.statusReason }) : null,
      ]),
      el('td', { class: 'num', text: Number(candidate.confidence ?? 0).toFixed(2) }),
      el('td', { text: candidateExpiry(candidate) }),
      el('td', {}, actions),
    ]));
  }
  table.append(body);
  section.append(table);
  return section;
}
function renderClassification() {
  const host = $('view-classification');
  host.innerHTML = '';
  if (!state.snapshot) {
    host.append(emptyState(L('还没有快照', 'スナップショットがありません', 'No snapshot yet'), L('等星图加载完再来看分类审计。', '星図の読み込み後に分類監査を見てください。', 'Open the classification audit after the starmap has loaded.')));
    return;
  }
  const totals = roleTotals();
  const types = roleTypes();
  const total = Math.max(1, state.snapshot.nodes.length);
  const audit = el('div', { class: 'audit' });
  audit.append(el('div', { class: 'audit-head' }, [
    el('h2', { text: L('分类审计', '分類監査', 'Classification audit') }),
    el('p', { class: 'dim', text: L(`六类角色与记忆类型的只读对照。本视图共 ${num(state.snapshot.nodes.length)} 个节点，数据截至事件 #${num(state.snapshot.watermark)}。`, `六類の役割と記憶型の読み取り専用対応表。この表示は全 ${num(state.snapshot.nodes.length)} ノード、イベント #${num(state.snapshot.watermark)} 時点。`, `Read-only map of six roles and memory types. This view has ${num(state.snapshot.nodes.length)} nodes, through event #${num(state.snapshot.watermark)}.`) }),
  ]));
  const grid = el('div', { class: 'role-grid' });
  for (const role of STAR_ROLES) {
    const roleCount = totals[role.id];
    const share = Math.round((roleCount / total) * 100);
    const topTypes = [...types[role.id].entries()].sort((left, right) => right[1] - left[1]).slice(0, 4);
    const card = el('div', { class: 'role-card' });
    card.append(el('header', {}, [
      el('span', { class: 'swatch', style: `color:${role.color}` }),
      el('span', { class: 'role-name', text: role.label }),
      el('span', { class: 'role-count', text: `${num(roleCount)} · ${share}%` }),
    ]));
    card.append(el('div', { class: 'role-bar', style: `color:${role.color}` }, [
      el('span', { style: `width:${share}%` }),
    ]));
    card.append(topTypes.length
      ? el('div', { class: 'role-types' }, topTypes.map(([type, count]) => el('span', { text: `${type} ${num(count)}` })))
      : el('p', { class: 'hint', text: L('本视图没有这一类的节点。', 'この表示にはこの分類のノードがありません。', 'This view has no nodes of this role.') }));
    if (roleCount > 0) {
      card.append(el('button', {
        class: 'chip', type: 'button', text: L('在星图中只看这类', '星図でこの分類だけ表示', 'Show only this role in starmap'), onclick: () => filterRole(role.id),
      }));
    }
    grid.append(card);
  }
  audit.append(grid);
  const byType = Object.entries(state.snapshot.counts.nodesByType).sort((left, right) => right[1] - left[1]);
  const table = el('table', { class: 'audit-table' }, [
    el('thead', {}, [el('tr', {}, [
      el('th', { text: L('类型', '種類', 'Type') }), el('th', { text: L('节点', 'ノード', 'Nodes') }), el('th', { text: L('主要角色', '主な役割', 'Top role') }),
    ])]),
    el('tbody', {}, byType.map(([type, count]) => {
      const roleCounts = STAR_ROLES.map((role) => ({
        role,
        count: (state.snapshot.nodes ?? []).filter((node) => node.type === type && roleOf(node) === role.id).length,
      })).sort((left, right) => right.count - left.count);
      const dominant = roleCounts[0];
      return el('tr', {}, [
        el('td', { text: type }),
        el('td', { class: 'num', text: num(count) }),
        el('td', {}, [el('span', { class: 'role-tag', style: `color:${dominant.role.color}` }, [
          el('i'), `${dominant.role.label} ${num(dominant.count)}`,
        ])]),
      ]);
    })),
  ]);
  audit.append(table);
  audit.append(candidateReviewSection());
  host.append(audit);
}
function roundDetail(node) {
  const block = el('div');
  block.append(el('h3', { text: node.label || node.id }));
  block.append(el('dl', { class: 'kv' }, [
    el('dt', { text: L('角色', '役割', 'Role') }), el('dd', {}, [el('span', { class: 'role-tag', style: `color:${colorFor(node)}` }, [el('i'), ROLE_LABEL[roleOf(node)]])]),
    el('dt', { text: L('类型', '種類', 'Type') }), el('dd', { text: node.type }),
    el('dt', { text: L('时间', '時刻', 'Time') }), el('dd', { text: stamp(node.occurredAt) }),
    el('dt', { text: t('support') }), el('dd', { text: num(node.support) }),
    el('dt', { text: t('activation') }), el('dd', { text: (node.activation ?? 0).toFixed(3) }),
    el('dt', { text: t('id') }), el('dd', { text: node.id }),
  ]));
  block.append(el('p', { class: 'hint', text: L('原文与证据在星图详情面读取，本页不新开写路径。', '原文と根拠は星図の詳細面で読めます。このページから書き込み経路は開きません。', 'Read full text and evidence in the starmap detail face; this page opens no write path.') }));
  block.append(el('button', {
    class: 'chip', type: 'button', text: L('在星图中打开', '星図で開く', 'Open in starmap'),
    onclick: () => { showView('starmap'); selectNode(node, { fromSnapshot: true }); },
  }));
  return block;
}
function renderRound() {
  const host = $('view-round');
  host.innerHTML = '';
  if (!state.snapshot) {
    host.append(emptyState(L('还没有快照', 'スナップショットがありません', 'No snapshot yet'), L('等星图加载完再来看本轮记忆。', '星図の読み込み後に今回の記憶を見てください。', 'Open this turn after the starmap has loaded.')));
    return;
  }
  const nodes = [...state.snapshot.nodes]
    .filter((node) => node.occurredAt)
    .sort((left, right) => right.occurredAt - left.occurredAt)
    .slice(0, 60);
  const grid = el('div', { class: 'round-grid' });
  const list = el('div', { class: 'round-list' });
  const side = el('div', { class: 'round-side' });
  list.append(el('h2', { class: 'head', text: L('本轮记忆 · inspector', '今回の記憶 · inspector', 'This turn · inspector') }));
  list.append(el('p', {
    class: 'dim',
    text: L('按 occurredAt 倒序的最近写入，来自当前只读快照；不推断对话轮次，也不新增写路径。', 'occurredAt の新しい順の最近の書き込みで、現在の読み取り専用スナップショットから取得します。会話ターンは推測せず、書き込み経路も増やしません。', 'Recent writes ordered by occurredAt from the current read-only snapshot; no turn inference and no new write path.'),
  }));
  if (!nodes.length) {
    list.append(el('p', { class: 'hint', text: L('快照里没有带时间的节点。', 'スナップショットに時刻付きノードがありません。', 'No timestamped nodes in the snapshot.') }));
    side.append(emptyState(L('没有可查看的节点', '表示できるノードがありません', 'No nodes to view'), L('这个项目的节点都没有 occurredAt。', 'このプロジェクトのノードには occurredAt がありません。', 'No node in this project has occurredAt.')));
    grid.append(list, side);
    host.append(grid);
    return;
  }
  let activeButton = null;
  const open = (node, button) => {
    if (activeButton) activeButton.removeAttribute('aria-current');
    button.setAttribute('aria-current', 'true');
    activeButton = button;
    side.innerHTML = '';
    side.append(roundDetail(node));
    const recalls = (state.recalls?.recalls ?? []).slice(0, 4);
    if (recalls.length) {
      side.append(el('h2', { class: 'head', text: L('最近召回', '最近の想起', 'Recent recalls'), style: 'margin-top:1.25rem' }));
      side.append(el('ul', { class: 'plain' }, recalls.map((recall) => el('li', {}, [
        el('span', { text: recall.query || L('(无查询文本)', '（クエリなし）', '(no query text)') }),
        el('span', { class: 'dim', text: stamp(recall.startedAt) }),
      ]))));
    }
  };
  for (const node of nodes) {
    const button = el('button', { class: 'round-item', type: 'button' }, [
      el('span', { class: 'r' }, [
        el('b', { text: node.label || node.id }),
        el('span', { class: 'role-tag', style: `color:${colorFor(node)}` }, [el('i'), ROLE_LABEL[roleOf(node)]]),
      ]),
      el('span', { class: 'm', text: `${stamp(node.occurredAt)} · ${node.type} · ${t('support')} ${num(node.support)}` }),
    ]);
    button.addEventListener('click', () => open(node, button));
    list.append(button);
  }
  grid.append(list, side);
  host.append(grid);
  open(nodes[0], list.querySelector('.round-item'));
}
function emptyState(title, body) {
  return el('div', { class: 'empty' }, [el('h3', { text: title }), el('p', { class: 'dim', text: body })]);
}
function panelHeader(title, sub) {
  return el('div', { class: 'section' }, [el('h3', { text: title }), sub ? el('p', { class: 'dim', text: sub }) : null]);
}
function renderPanel(options = {}) {
  const panel = $('panel');
  panel.innerHTML = '';
  if (state.view === 'recalls') { renderRecallsPanel(panel); return; }
  if (state.view === 'timeline') { renderTimelinePanel(panel); return; }
  if (state.view === 'classification') { renderClassificationPanel(panel); return; }
  if (state.view === 'round') { renderRoundPanel(panel); return; }
  if (state.view === 'soul') { renderSoulPanel(panel); return; }
  if (state.view === 'credentials') { renderCredentialsPanel(panel); return; }
  if (state.view === 'health') { renderHealthPanel(panel); return; }
  if (state.selectedNode) { renderNodePanel(panel, options); return; }
  renderOverviewPanel(panel);
}
function renderSoulPanel(panel) {
  panel.append(panelHeader(L('灵魂', '魂', 'Soul'), L('每个智能体各自保存；每次保存追加一个版本。', 'エージェントごとに保存され、保存のたびにバージョンが追加されます。', 'Saved per agent; each save appends a version.')));
  if (!state.agent) {
    panel.append(el('p', { class: 'dim', text: L('先在范围里选择一个智能体；「全部」只合并记忆，不合并灵魂。', '先に範囲でエージェントを選択してください。「すべて」は記憶だけを統合し、魂は統合しません。', 'Select an agent in the scope first; All merges memory only, not souls.') }));
    return;
  }
  panel.append(el('p', { class: 'dim', text: L(`当前智能体：${state.agent}`, `現在のエージェント：${state.agent}`, `Current agent: ${state.agent}`) }));
  if (state.soul?.current) {
    panel.append(el('dl', { class: 'kv' }, [
      el('dt', { text: L('版本', 'バージョン', 'Version') }), el('dd', { text: `v${state.soul.current.version}` }),
      el('dt', { text: t('tokens') }), el('dd', { text: `${state.soul.current.tokenCount} / ${state.soul.maxTokens}` }),
      el('dt', { text: L('字节', 'バイト', 'Bytes') }), el('dd', { text: String(new TextEncoder().encode(state.soul.current.content).length) }),
    ]));
  }
  panel.append(el('p', { class: 'hint', text: L('保存会追加版本；回滚也是追加，不删除旧版本。智能体只能起草建议，不能保存。', '保存はバージョンを追加し、ロールバックも追加です。旧バージョンは削除されません。エージェントは提案を起草できますが保存できません。', 'Saving appends a version; rollback also appends and never deletes old versions. The agent can draft proposals but cannot save.') }));
}
function renderSoul() {
  const root = $('view-soul');
  root.innerHTML = '';
  if (state.demo) {
    root.append(emptyState(L('演示模式没有 soul', 'デモモードには soul がありません', 'Demo mode has no soul'), L('演示数据只覆盖星图、时间线与召回；soul 编辑只对真实数据库开放。', 'デモデータは星図・タイムライン・想起のみを対象にしています。soul 編集は実データベースでのみ使えます。', 'Demo data covers only the starmap, timeline and recalls; soul editing is available only for a real database.')));
    return;
  }
  if (!state.agent) {
    const hasAgents = (state.snapshot?.agents ?? []).length > 0;
    root.append(hasAgents
      ? emptyState(L('先选择一个智能体', '先にエージェントを選択してください', 'Select an agent first'), L('灵魂按智能体分开保存；「全部」只合并记忆，不合并灵魂。', '魂はエージェントごとに分けて保存されます。「すべて」は記憶だけを統合します。', 'Souls are stored per agent; All merges memory, not souls.'))
      : emptyState(L('还没有灵魂记录', 'まだ魂の記録がありません', 'No soul records yet'), L('同伴第一次保存灵魂后，这里会出现按智能体分开的版本。', '相棒が最初に魂を保存すると、エージェントごとのバージョンがここに表示されます。', 'After the companion first saves its soul, versions appear here per agent.')));
    return;
  }
  if (state.soulLoading || !state.soul || state.soul.agentId !== state.agent) {
    root.append(el('div', { class: 'soul-editor' }, [
      el('div', { class: 'skeleton w60' }),
      el('div', { class: 'skeleton' }),
      el('div', { class: 'skeleton w80' }),
    ]));
    return;
  }
  const data = state.soul;
  const editor = el('div', { class: 'soul-editor' });
  editor.append(el('h2', { text: `${t('soul')} · ${data.agentId}` }));
  editor.append(el('p', { class: 'hint', text: L('当前版本逐字注入钉死车道的身份+规矩层；保存会落一个新版本，旧版本仍可回滚。', '現在のバージョンは固定レーンの身元+ルール層へ逐語注入されます。保存で新しいバージョンが作られ、旧バージョンはロールバック可能です。', 'The current version is injected verbatim into the pinned identity+rules layer; saving creates a new version and old versions remain rollbackable.') }));
  if (state.soulError) editor.append(el('p', { class: 'soul-error', text: state.soulError }));
  const textarea = el('textarea', { class: 'soul-text', rows: '18', spellcheck: 'false' });
  textarea.value = data.current?.content ?? '';
  const counter = el('span', { class: 'soul-count' });
  const save = el('button', { type: 'button', class: 'primary', text: L('保存新版本', '新バージョンを保存', 'Save new version') });
  const tokenInput = el('input', {
    class: 'soul-token',
    type: 'password',
    placeholder: L('写入令牌', '書き込みトークン', 'Write token'),
    autocomplete: 'off',
    spellcheck: 'false',
  });
  tokenInput.value = writeToken ?? '';
  tokenInput.addEventListener('input', () => {
    writeToken = tokenInput.value.trim() || null;
    saveWriteToken(writeToken);
  });
  const updateCount = () => {
    const tokens = soulTokens(textarea.value);
    counter.textContent = `${tokens} / ${data.maxTokens} tokens`;
    counter.classList.toggle('over', tokens > data.maxTokens);
    save.disabled = tokens > data.maxTokens || textarea.value.trim() === '';
  };
  textarea.addEventListener('input', updateCount);
  save.addEventListener('click', () => { void saveSoul(textarea.value); });
  if (data.proposal) {
    const proposal = el('div', { class: 'soul-proposal' });
    proposal.append(el('strong', { text: L('智能体的修改建议', 'エージェントの変更提案', 'Agent proposal') }));
    proposal.append(el('p', { class: 'hint', text: data.proposal.reason ? L(`理由：${data.proposal.reason}`, `理由：${data.proposal.reason}`, `Reason: ${data.proposal.reason}`) : L('它只能起草，不能保存。', '起草のみ可能で保存はできません。', 'It can draft only, not save.') }));
    if (data.proposal.diff) {
      proposal.append(el('p', { class: 'hint', text: L('相对当前版本的逐行差异：', '現在のバージョンとの行単位の差分：', 'Line diff against the current version:') }));
      proposal.append(el('pre', { class: 'json', text: data.proposal.diff }));
    }
    if (Array.isArray(data.proposal.sourceRefs) && data.proposal.sourceRefs.length > 0) {
      proposal.append(el('p', { class: 'hint', text: L(`依据：${data.proposal.sourceRefs.join('；')}`, `根拠：${data.proposal.sourceRefs.join('；')}`, `Evidence: ${data.proposal.sourceRefs.join('; ')}`) }));
    }
    if (data.proposal.counterexample) {
      proposal.append(el('p', { class: 'hint', text: L(`反例：${data.proposal.counterexample}`, `反例：${data.proposal.counterexample}`, `Counterexample: ${data.proposal.counterexample}`) }));
    } else if (data.proposal.noCounterexampleScope) {
      proposal.append(el('p', { class: 'hint', text: L(`无反例（检索范围：${data.proposal.noCounterexampleScope}）`, `反例なし（検索範囲：${data.proposal.noCounterexampleScope}）`, `No counterexample (search scope: ${data.proposal.noCounterexampleScope})`) }));
    }
    proposal.append(el('pre', { class: 'json', text: data.proposal.content }));
    const use = el('button', { type: 'button', class: 'primary', text: L('载入建议', '提案を読み込む', 'Load proposal') });
    use.addEventListener('click', () => {
      textarea.value = data.proposal.content;
      updateCount();
      textarea.focus();
    });
    proposal.append(use);
    editor.append(proposal);
  }
  editor.append(el('p', { class: 'hint', text: writeTokenHint() }));
  editor.append(tokenInput);
  editor.append(textarea);
  editor.append(el('div', { class: 'soul-toolbar' }, [
    counter,
    save,
    el('span', { class: 'hint', text: L('超过上限会被拒绝，不会截断。', '上限を超えると拒否され、切り詰められません。', 'Over-limit saves are refused, never truncated.') }),
  ]));
  updateCount();
  editor.append(el('h2', { text: L('版本史', 'バージョン履歴', 'Version history') }));
  const history = el('ul', { class: 'soul-history' });
  for (const row of data.versions) {
    const item = el('li', { class: 'soul-version' });
    item.append(el('span', { class: 'v', text: `v${row.version}` }));
    item.append(el('span', {
      class: 'meta',
      text: `${stamp(row.createdAt)} · ${row.createdBy} · ${row.tokenCount} ${t('tokenUnit')}${row.reason ? ` · ${row.reason}` : ''}`,
    }));
    const rollback = el('button', { type: 'button', text: L('回滚', 'ロールバック', 'Rollback') });
    rollback.disabled = row.version === data.current?.version;
    rollback.addEventListener('click', () => {
      if (confirm(L(`回滚到 v${row.version}？这会追加一个新版本。`, `v${row.version} にロールバックしますか？新しいバージョンが追加されます。`, `Roll back to v${row.version}? This appends a new version.`))) void rollbackSoul(row.version);
    });
    item.append(rollback);
    history.append(item);
  }
  editor.append(history);
  root.append(editor);
}
function renderCredentialsPanel(panel) {
  panel.append(panelHeader(L('凭据', '認証情報', 'Credentials'), L('请求在可信面输入；值直达 0600 保险库，不进对话、日志或模型上下文。', '入力は信頼できる画面で行い、値は 0600 の保管庫に直接入り、会話・ログ・モデル文脈には入りません。', 'Requests are entered on a trusted face; values go straight to the 0600 vault and never enter chat, logs or model context.')));
  const data = state.credentials;
  if (!data) {
    panel.append(el('p', { class: 'dim', text: state.credentialsLoading ? L('读取中…', '読み込み中…', 'Loading…') : (state.credentialsError || L('没有待处理的凭据请求。', '待機中の認証情報リクエストはありません。', 'No pending credential requests.')) }));
    return;
  }
  panel.append(el('dl', { class: 'kv' }, [
    el('dt', { text: L('待处理', '待機中', 'Pending') }), el('dd', { text: num(data.pending?.length ?? 0) }),
    el('dt', { text: L('已保存引用', '保存済み参照', 'Saved references') }), el('dd', { text: num(data.refs?.length ?? 0) }),
  ]));
}
function credentialTokenInput() {
  const input = el('input', {
    class: 'soul-token',
    type: 'password',
    placeholder: L('写入令牌', '書き込みトークン', 'Write token'),
    autocomplete: 'off',
    spellcheck: 'false',
  });
  input.value = writeToken ?? '';
  input.addEventListener('input', () => {
    writeToken = input.value.trim() || null;
    saveWriteToken(writeToken);
  });
  return input;
}
function renderCredentials() {
  const root = $('view-credentials');
  root.innerHTML = '';
  if (state.demo) {
    root.append(emptyState(L('演示模式没有凭据', 'デモモードには認証情報がありません', 'Demo mode has no credentials'), L('凭据只对真实数据目录开放。', '認証情報は実際のデータディレクトリでのみ使えます。', 'Credentials are available only for a real data directory.')));
    return;
  }
  const editor = el('div', { class: 'soul-editor' });
  editor.append(el('h2', { text: L('凭据请求', '認証情報リクエスト', 'Credential requests') }));
  editor.append(el('p', { class: 'hint', text: L('接下来的输入不会进入对话与账本，模型看不到。账号正常回显，密码完全不回显。', 'この後の入力は会話や台帳に入らず、モデルからも見えません。アカウントは通常通り表示され、パスワードは完全に非表示です。', 'Following input never enters chat or the ledger and is hidden from the model. Accounts echo normally; passwords never echo.') }));
  editor.append(el('p', { class: 'hint', text: writeTokenHint() }));
  editor.append(credentialTokenInput());
  if (state.credentialsError) editor.append(el('p', { class: 'soul-error', text: state.credentialsError }));
  if (state.credentialsLoading) {
    editor.append(el('div', { class: 'skeleton w60' }), el('div', { class: 'skeleton' }));
  }
  const data = state.credentials;
  const pending = data?.pending ?? [];
  if (data && pending.length === 0) editor.append(el('p', { class: 'dim', text: L('当前没有待处理的凭据请求。', '現在、待機中の認証情報リクエストはありません。', 'There are no pending credential requests.') }));
  for (const request of pending) {
    const form = el('div', { class: 'section' });
    form.append(el('h3', { text: `${request.service} · ${request.purpose}` }));
    form.append(el('p', { class: 'hint', text: L(`请求方 ${request.requestedBy} · ${stamp(request.createdAt)}`, `依頼元 ${request.requestedBy} · ${stamp(request.createdAt)}`, `Requested by ${request.requestedBy} · ${stamp(request.createdAt)}`) }));
    const fields = [];
    for (const field of request.fields) {
      const input = el('input', {
        class: 'soul-token',
        type: field.secret ? 'password' : 'text',
        placeholder: field.label || field.name,
        autocomplete: 'off',
        spellcheck: 'false',
      });
      fields.push({ name: field.name, input });
      form.append(el('label', { class: 'hint', text: field.label || field.name }));
      form.append(input);
    }
    const origins = el('input', {
      class: 'soul-token',
      type: 'text',
      placeholder: L('https://api.example.com（多个用逗号分隔）', 'https://api.example.com（複数はカンマ区切り）', 'https://api.example.com (comma-separated)'),
      autocomplete: 'off',
      spellcheck: 'false',
    });
    origins.value = (request.allowedOrigins ?? []).join(', ');
    form.append(el('label', { class: 'hint', text: L('允许请求的主机', '許可するリクエスト先ホスト', 'Allowed request hosts') }));
    form.append(origins);
    const save = el('button', { type: 'button', class: 'primary', text: L('保存到保险库', '保管庫に保存', 'Save to vault') });
    save.addEventListener('click', () => {
      const values = {};
      for (const field of fields) values[field.name] = field.input.value;
      const allowedOrigins = origins.value.split(',').map((entry) => entry.trim()).filter(Boolean);
      void saveCredential(request.id, values, allowedOrigins);
    });
    const cancel = el('button', { type: 'button', text: L('取消', 'キャンセル', 'Cancel') });
    cancel.addEventListener('click', () => { void cancelCredential(request.id); });
    form.append(el('div', { class: 'soul-toolbar' }, [save, cancel]));
    editor.append(form);
  }
  editor.append(el('h2', { text: L('已保存的引用', '保存済みの参照', 'Saved references') }));
  const refs = data?.refs ?? [];
  if (data && refs.length === 0) editor.append(el('p', { class: 'dim', text: L('还没有保存过凭据。', 'まだ認証情報は保存されていません。', 'No credentials saved yet.') }));
  const history = el('ul', { class: 'soul-history' });
  for (const entry of refs) {
    const item = el('li', { class: 'soul-version' });
    item.append(el('span', { class: 'v', text: entry.ref }));
    const origins = (entry.allowedOrigins ?? []).join(', ');
    item.append(el('span', { class: 'meta', text: `${entry.service}${origins ? ` · ${origins}` : ''} · ${stamp(entry.createdAt)}` }));
    const revoke = el('button', { type: 'button', text: L('撤销', '取り消す', 'Revoke') });
    revoke.addEventListener('click', () => {
      if (confirm(L(`撤销 ${entry.ref}？撤销后使用会立即失败。`, `${entry.ref} を取り消しますか？取り消すと使用は即座に失敗します。`, `Revoke ${entry.ref}? Use will fail immediately after revocation.`))) void revokeCredential(entry.ref);
    });
    item.append(revoke);
    history.append(item);
  }
  editor.append(history);
  root.append(editor);
}
async function loadCredentials() {
  state.credentialsLoading = true;
  state.credentialsError = null;
  renderCredentials();
  try {
    state.credentials = await api('credentials');
  } catch (error) {
    state.credentials = null;
    state.credentialsError = error.message;
  } finally {
    state.credentialsLoading = false;
    renderCredentials();
    renderPanel();
  }
}
async function saveCredential(id, values, allowedOrigins) {
  state.credentialsError = null;
  try {
    await postJson('credentials/submit', { id, values, allowedOrigins });
    await loadCredentials();
  } catch (error) {
    state.credentialsError = error.message;
    renderCredentials();
    renderPanel();
  }
}
async function cancelCredential(id) {
  state.credentialsError = null;
  try {
    await postJson('credentials/cancel', { id });
    await loadCredentials();
  } catch (error) {
    state.credentialsError = error.message;
    renderCredentials();
    renderPanel();
  }
}
async function revokeCredential(ref) {
  state.credentialsError = null;
  try {
    await postJson('credentials/revoke', { ref });
    await loadCredentials();
  } catch (error) {
    state.credentialsError = error.message;
    renderCredentials();
    renderPanel();
  }
}
async function loadSoul() {
  if (state.demo || !state.agent) {
    state.soul = null;
    state.soulLoading = false;
    state.soulError = null;
    renderSoul();
    renderPanel();
    return;
  }
  state.soulLoading = true;
  state.soulError = null;
  renderSoul();
  try {
    state.soul = await api('soul', { agent: state.agent });
  } catch (error) {
    state.soul = null;
    state.soulError = error.message;
  } finally {
    state.soulLoading = false;
    renderSoul();
    renderPanel();
  }
}
function renderHealthPanel(panel) {
  panel.append(panelHeader(L('健康', '健全性', 'Health'), L('内核自检、最近做梦与编译、预算与异常。', 'カーネル自己診断、最近の夢とコンパイル、予算と異常。', 'Kernel self-check, recent dreams and compiles, budget and anomalies.')));
  const health = state.health;
  if (!health) {
    panel.append(el('p', { class: 'dim', text: state.healthError ?? L('正在读取健康状态。', '健全性を読み込み中…', 'Reading health status…') }));
    return;
  }
  const report = health.report;
  panel.append(el('dl', { class: 'kv' }, [
    el('dt', { text: L('状态', '状態', 'Status') }), el('dd', { text: report ? (report.status === 'ok' ? L('正常', '正常', 'OK') : L('降级', '低下', 'Degraded')) : L('尚未自检', '未診断', 'Not checked yet') }),
    el('dt', { text: L('模式', 'モード', 'Mode') }), el('dd', { text: report?.mode === 'read_only' ? L('只读陪伴', '読み取り専用', 'Read-only companion') : L('正常', '正常', 'Normal') }),
    el('dt', { text: L('自检时间', '診断時刻', 'Checked at') }), el('dd', { text: stamp(report?.checkedAt) }),
  ]));
  panel.append(el('p', { class: 'hint', text: L('健康页只读；自检由 cogmem doctor 或常驻进程写入。', '健全性ページは読み取り専用です。診断は cogmem doctor または常駐プロセスが書き込みます。', 'The health page is read-only; self-checks are written by cogmem doctor or the resident.') }));
}
const SURFACING_GATE_LABELS = {
  keychain: ['密钥标记', 'キー印', 'Keychain mark'],
  policy: ['通道策略', 'チャネル方針', 'Channel policy'],
  expired: ['过期', '期限切れ', 'Expired'],
  modulation: ['反馈调制', 'フィードバック変調', 'Feedback modulation'],
  occasion_private_tier: ['私密场合', '私的な場面', 'Private occasion'],
  occasion_third_party: ['第三方场合', '第三者の場面', 'Third-party occasion'],
  no_due_instant: ['无到期时刻', '期限時刻なし', 'No due instant'],
};
function surfacingChannelPolicy(policy) {
  return Object.entries(policy ?? {})
    .map(([tier, channels]) => `${tier} ${[channels?.proactive ? 'proactive' : '', channels?.asked ? 'asked' : ''].filter(Boolean).join('+') || 'none'}`)
    .join(' · ');
}
function renderHealth() {
  const root = $('view-health');
  root.innerHTML = '';
  if (state.demo) {
    root.append(emptyState(L('演示模式没有健康页', 'デモモードには健全性ページがありません', 'Demo mode has no health page'), L('演示数据只覆盖星图、时间线与召回；健康只对真实数据库开放。', 'デモデータは星図・タイムライン・想起のみを対象にしています。健全性は実際のデータベースでのみ使えます。', 'Demo data covers only the starmap, timeline and recalls; health is available only for a real database.')));
    return;
  }
  if (state.healthLoading || !state.health) {
    root.append(emptyState(state.healthError ? L('读不到健康状态', '健全性を読めません', 'Cannot read health status') : L('正在读取健康状态', '健全性を読み込み中', 'Reading health status'),
      state.healthError ?? L('自检、最近做梦与编译、预算与异常会在这里显示。', '自己診断、最近の夢とコンパイル、予算と異常がここに表示されます。', 'Self-checks, recent dreams and compiles, budget and anomalies appear here.')));
    return;
  }
  const health = state.health;
  const report = health.report;
  const wrap = el('div', { class: 'section' });
  wrap.append(el('h2', { text: L('内核健康', 'カーネル健全性', 'Kernel health') }));
  if (!report) {
    wrap.append(el('p', { class: 'dim', text: L('还没有自检记录。运行 `cogmem doctor` 或让常驻进程跑一轮自检。', 'まだ自己診断の記録がありません。`cogmem doctor` を実行するか、常駐プロセスに一巡させてください。', 'No self-check yet. Run `cogmem doctor` or let the resident run a check.') }));
  } else {
    wrap.append(el('dl', { class: 'kv' }, [
      el('dt', { text: L('状态', '状態', 'Status') }), el('dd', { text: report.status === 'ok' ? L('正常', '正常', 'OK') : L('降级', '低下', 'Degraded') }),
      el('dt', { text: L('模式', 'モード', 'Mode') }), el('dd', { text: report.mode === 'read_only' ? L('只读陪伴', '読み取り専用', 'Read-only companion') : L('正常', '正常', 'Normal') }),
      el('dt', { text: L('自检时间', '診断時刻', 'Checked at') }), el('dd', { text: stamp(report.checkedAt) }),
      el('dt', { text: L('降级项', '低下項目', 'Degradations') }), el('dd', { text: report.degradations?.length ? report.degradations.join(L('、', '、', ', ')) : L('无', 'なし', 'None') }),
    ]));
    const checks = el('ul', { class: 'plain' });
    for (const check of report.checks ?? []) {
      checks.append(el('li', {}, [
        el('span', { text: `${check.id} · ${check.status}` }),
        el('span', { class: 'dim', text: check.degradation ? ` ${check.degradation}` : '' }),
      ]));
    }
    wrap.append(checks);
  }
  wrap.append(el('h2', { text: L('最近做梦', '最近の夢', 'Recent dream'), style: 'margin-top:0.875rem' }));
  if (!health.lastDream) {
    wrap.append(el('p', { class: 'dim', text: L('还没有做梦记录。', 'まだ夢の記録がありません。', 'No dream runs yet.') }));
  } else {
    wrap.append(el('dl', { class: 'kv' }, [
      el('dt', { text: L('时间', '時刻', 'Time') }), el('dd', { text: stamp(health.lastDream.createdAt) }),
      el('dt', { text: L('状态', '状態', 'Status') }), el('dd', { text: health.lastDream.status }),
      el('dt', { text: L('模式', 'モード', 'Mode') }), el('dd', { text: health.lastDream.selectedMode }),
      el('dt', { text: L('处理', '処理', 'Processed') }), el('dd', { text: L(`${num(health.lastDream.episodeCount)} 集 / ${num(health.lastDream.candidateCount)} 候选 / 失败 ${num(health.lastDream.failedEpisodeCount)}`, `${num(health.lastDream.episodeCount)} エピソード / ${num(health.lastDream.candidateCount)} 候補 / 失敗 ${num(health.lastDream.failedEpisodeCount)}`, `${num(health.lastDream.episodeCount)} episodes / ${num(health.lastDream.candidateCount)} candidates / ${num(health.lastDream.failedEpisodeCount)} failed`) }),
    ]));
  }
  wrap.append(el('h2', { text: L('最近编译', '最近のコンパイル', 'Recent compiles'), style: 'margin-top:0.875rem' }));
  wrap.append(el('dl', { class: 'kv' }, [
    el('dt', { text: L('记忆帧', '記憶フレーム', 'Memory frames') }), el('dd', { text: stamp(health.lastCompile?.framesUpdatedAt) }),
    el('dt', { text: L('图谱', 'グラフ', 'Graph') }), el('dd', { text: stamp(health.lastCompile?.atlasUpdatedAt) }),
  ]));
  wrap.append(el('h2', { text: L('预算消耗', '予算消費', 'Budget usage'), style: 'margin-top:0.875rem' }));
  if (!health.budget) {
    wrap.append(el('p', { class: 'dim', text: L('还没有上下文预算回执。', 'まだコンテキスト予算の領収書がありません。', 'No context budget receipt yet.') }));
  } else {
    wrap.append(el('dl', { class: 'kv' }, [
      el('dt', { text: L('意图', '意図', 'Intent') }), el('dd', { text: health.budget.intent }),
      el('dt', { text: L('用量', '使用量', 'Used') }), el('dd', { text: `${num(health.budget.usedTokens)} / ${num(health.budget.budgetTokens)} ${t('tokenUnit')}` }),
      el('dt', { text: L('时间', '時刻', 'Time') }), el('dd', { text: stamp(health.budget.createdAt) }),
    ]));
  }
  wrap.append(el('h2', { text: L('异常计数（7 天）', '異常件数（7 日）', 'Anomaly counts (7 days)'), style: 'margin-top:0.875rem' }));
  wrap.append(el('dl', { class: 'kv' }, [
    el('dt', { text: L('降级转换', '低下遷移', 'Degraded transitions') }), el('dd', { text: num(health.anomalies?.degradedTransitions) }),
    el('dt', { text: L('做梦部分失败', '夢の部分失敗', 'Partial dream failures') }), el('dd', { text: num(health.anomalies?.failedDreamRuns) }),
  ]));
  wrap.append(el('h2', { text: L('浮现反馈闸门', '浮上フィードバックゲート', 'Surfacing feedback gate'), style: 'margin-top:0.875rem' }));
  const surfacing = health.surfacing;
  if (!surfacing) {
    wrap.append(el('p', { class: 'dim', text: L('还没有浮现计数。', 'まだ浮上件数がありません。', 'No surfacing counts yet.') }));
  } else {
    const windowLabel = `${stamp(surfacing.window?.from)} – ${stamp(surfacing.window?.to)}`;
    const counts = surfacing.counts ?? {};
    const readable = (ok) => ok ? L('可读', '読める', 'readable') : L('不可读', '読めない', 'unreadable');
    wrap.append(el('p', { class: 'hint', text: L(`窗口 ${windowLabel} · ${num((surfacing.window?.windowMs ?? 0) / 86_400_000)} 天；反馈行${readable(surfacing.sources?.feedback?.readable)}，浮现轨迹${readable(surfacing.sources?.trace?.readable)}。`, `期間 ${windowLabel} · ${num((surfacing.window?.windowMs ?? 0) / 86_400_000)} 日；フィードバック行は${readable(surfacing.sources?.feedback?.readable)}、浮上トレースは${readable(surfacing.sources?.trace?.readable)}。`, `Window ${windowLabel} · ${num((surfacing.window?.windowMs ?? 0) / 86_400_000)} days; feedback rows ${readable(surfacing.sources?.feedback?.readable)}, surfacing traces ${readable(surfacing.sources?.trace?.readable)}.`) }));
    wrap.append(el('dl', { class: 'kv' }, [
      el('dt', { text: L('候选总数', '候補総数', 'Candidates total') }), el('dd', { text: num(counts.considered) }),
      el('dt', { text: L('可浮现候选', '浮上可能候補', 'Surfaced candidates') }), el('dd', { text: num(counts.candidates) }),
      el('dt', { text: L('闸门挡下', 'ゲート阻止', 'Gated') }), el('dd', { text: num(counts.withheld) }),
      el('dt', { text: L('无到期排除', '期限なし除外', 'Excluded no-due') }), el('dd', { text: num(counts.excluded) }),
      el('dt', { text: L('尝试浮现', '浮上試行', 'Attempted') }), el('dd', { text: num(counts.attempted) }),
      el('dt', { text: L('实际浮现', '実際に浮上', 'Surfaced') }), el('dd', { text: num(counts.surfaced) }),
      el('dt', { text: L('浮现失败', '浮上失敗', 'Surfacing failed') }), el('dd', { text: num(counts.runFailed) }),
      el('dt', { text: L('按住未发', '保留中', 'Held') }), el('dd', { text: num(counts.held) }),
      el('dt', { text: L('被忽略', '無視された', 'Ignored') }), el('dd', { text: num(counts.ignored) }),
      el('dt', { text: L('被接住', '受け止められた', 'Engaged') }), el('dd', { text: num(counts.engaged) }),
      el('dt', { text: L('被停止', '停止された', 'Stopped') }), el('dd', { text: num(counts.stopped) }),
      el('dt', { text: L('决策次数', '判断回数', 'Decisions') }), el('dd', { text: num(counts.decisions) }),
    ]));
    if (!surfacing.sources?.trace?.readable) {
      wrap.append(el('p', { class: 'hint', text: L('候选/闸门/浮现计数来自常驻进程的 shell-events.jsonl；轨迹不可读时只显示反馈计数。', '候補/ゲート/浮上件数は常駐プロセスの shell-events.jsonl から来ます。トレースが読めないときはフィードバック件数のみ表示します。', 'Candidate/gate/surfacing counts come from the resident shell-events.jsonl; when traces are unreadable only feedback counts are shown.') }));
    }
    const gates = surfacing.gates ?? [];
    if (gates.length > 0) {
      const list = el('ul', { class: 'plain' });
      for (const entry of gates) {
        list.append(el('li', {}, [
          el('span', { text: L(...(SURFACING_GATE_LABELS[entry.gate] ?? [entry.gate, entry.gate, entry.gate])) }),
          el('span', { class: 'dim', text: ` ${num(entry.count)}` }),
        ]));
      }
      wrap.append(el('p', { class: 'hint', text: L('按闸门分（同一候选可同时被通道与场合挡下）。', 'ゲート別（同じ候補がチャネルと場面の両方で止められることがあります）。', 'By gate (one candidate may be blocked by both channel and occasion).') }), list);
    }
    const priors = surfacing.priors ?? {};
    const feedback = priors.feedback ?? {};
    const policy = priors.channelPolicy ?? {};
    wrap.append(el('p', { class: 'hint', text: L('当前生效的先验（尚未从样本学习，按固定规则执行）：', '現在有効な事前値（サンプル学習前の固定ルール）：', 'Active priors (fixed rules before learning from samples):') }));
    wrap.append(el('dl', { class: 'kv' }, [
      el('dt', { text: L('连续忽略阈值', '連続無視しきい値', 'Ignore threshold') }), el('dd', { text: num(feedback.ignoredThreshold) }),
      el('dt', { text: L('最大等级', '最大レベル', 'Max level') }), el('dd', { text: num(feedback.maxLevel) }),
      el('dt', { text: L('基础冷却', '基本クールダウン', 'Base cooldown') }), el('dd', { text: L(`${num((feedback.baseCooldownMs ?? 0) / 3_600_000)} 小时`, `${num((feedback.baseCooldownMs ?? 0) / 3_600_000)} 時間`, `${num((feedback.baseCooldownMs ?? 0) / 3_600_000)} h`) }),
      el('dt', { text: L('通道策略', 'チャネル方針', 'Channel policy') }), el('dd', { text: surfacingChannelPolicy(policy) }),
      el('dt', { text: L('闸门', 'ゲート', 'Gates') }), el('dd', { text: (priors.gates ?? []).join(L('、', '、', ', ')) }),
    ]));
  }
  wrap.append(el('h2', { text: L('最近快照', '最近のスナップショット', 'Recent snapshot'), style: 'margin-top:0.875rem' }));
  if (!health.snapshot) {
    wrap.append(el('p', { class: 'dim', text: L('还没有整脑快照。', 'まだ全体スナップショットがありません。', 'No whole-brain snapshot yet.') }));
  } else {
    wrap.append(el('dl', { class: 'kv' }, [
      el('dt', { text: L('文件', 'ファイル', 'File') }), el('dd', { text: health.snapshot.file }),
      el('dt', { text: L('时间', '時刻', 'Time') }), el('dd', { text: health.snapshot.createdAt || '—' }),
      el('dt', { text: L('校验', '検証', 'Verification') }), el('dd', { text: health.snapshot.ok ? L('通过', '合格', 'Passed') : L('未通过', '不合格', 'Failed') }),
    ]));
  }
  root.append(wrap);
}
async function loadHealth() {
  if (state.demo) {
    state.health = null;
    state.healthLoading = false;
    state.healthError = null;
    renderHealth();
    renderPanel();
    return;
  }
  state.healthLoading = true;
  state.healthError = null;
  renderHealth();
  try {
    state.health = await api('health', { project: state.projectId });
  } catch (error) {
    state.health = null;
    state.healthError = error.message;
  } finally {
    state.healthLoading = false;
    renderHealth();
    renderPanel();
  }
}
async function saveSoul(content) {
  if (!state.agent) return;
  state.soulLoading = true;
  state.soulError = null;
  renderSoul();
  try {
    await postJson('soul', { agentId: state.agent, content, reason: L('星海编辑', '星海編集', 'Star Map edit') });
    state.soul = await api('soul', { agent: state.agent });
  } catch (error) {
    state.soulError = error.message;
  } finally {
    state.soulLoading = false;
    renderSoul();
    renderPanel();
  }
}
async function rollbackSoul(version) {
  if (!state.agent) return;
  state.soulLoading = true;
  state.soulError = null;
  renderSoul();
  try {
    await postJson('soul/rollback', { agentId: state.agent, version, reason: L('星海回滚', '星海ロールバック', 'Star Map rollback') });
    state.soul = await api('soul', { agent: state.agent });
  } catch (error) {
    state.soulError = error.message;
  } finally {
    state.soulLoading = false;
    renderSoul();
    renderPanel();
  }
}
function renderOverviewPanel(panel) {
  const snapshot = state.snapshot;
  if (!snapshot) { panel.append(loadingPanel()); return; }
  panel.append(panelHeader(t('snapshotTitle'), t('snapshotNote').replace('{n}', num(snapshot.watermark))));
  const counts = el('div', { class: 'section' });
  counts.append(el('h2', { class: 'head', text: t('scale') }));
  counts.append(el('dl', { class: 'kv' }, [
    el('dt', { text: t('nodes') }), el('dd', { text: num(snapshot.counts.nodesTotal) }),
    el('dt', { text: t('edges') }), el('dd', { text: num(snapshot.counts.edgesTotal) }),
    el('dt', { text: t('viewNodes') }), el('dd', { text: num(snapshot.nodes.length) + (state.agent ? ` / ${num(snapshot.counts.nodesTotal)}` : '') }),
    el('dt', { text: t('generatedAt') }), el('dd', { text: stamp(snapshot.generatedAt) }),
  ]));
  panel.append(counts);
  const types = Object.entries(snapshot.counts.nodesByType).sort((left, right) => right[1] - left[1]);
  const typeSection = el('div', { class: 'section' });
  typeSection.append(el('h2', { class: 'head', text: state.agent ? t('byTypeView') : t('byType') }));
  typeSection.append(el('ul', { class: 'plain' }, types.map(([type, count]) => el('li', {}, [
    el('span', {}, [el('span', { class: 'swatch', style: `color:${colorFor({ type })};margin-right:0.375rem` }), type]),
    el('span', { class: 'num', text: num(count) }),
  ]))));
  panel.append(typeSection);
  const layout = el('div', { class: 'section' });
  layout.append(el('h2', { class: 'head', text: t('encodingTitle') }));
  layout.append(el('p', {
    class: 'dim prose',
    text: snapshot.layout.armRule === 'topic_path'
      ? t('armEncoding').replace('{arms}', num(snapshot.layout.arms.length))
      : t('noTopicEncoding').replace('{project}', snapshot.projectId),
  }));
  layout.append(el('ul', { class: 'plain' }, snapshot.layout.arms.slice(0, 12).map((arm) =>
    el('li', {}, [el('span', { text: arm.id }), el('span', { class: 'num', text: num(arm.nodes) })]))));
  panel.append(layout);
  const edges = Object.entries(snapshot.counts.edgesByRelation).sort((left, right) => right[1] - left[1]);
  if (edges.length) {
    const edgeSection = el('div', { class: 'section' });
    edgeSection.append(el('h2', { class: 'head', text: t('relations') }));
    edgeSection.append(el('p', { class: 'dim', text: t('relationNote').replace('{shown}', num(snapshot.edges?.length ?? 0)).replace('{total}', num(snapshot.counts.edgesTotal)) }));
    edgeSection.append(el('ul', { class: 'plain' }, edges.slice(0, 12).map(([relation, count]) =>
      el('li', {}, [el('span', { text: relation }), el('span', { class: 'num', text: num(count) })]))));
    panel.append(edgeSection);
  }
  if (state.demo) {
    panel.append(el('div', { class: 'section' }, [
      el('p', { class: 'dim', text: t('demoNow') }),
      el('button', { class: 'chip', type: 'button', text: t('returnLive'), onclick: () => { location.search = ''; } }),
    ]));
  } else {
    panel.append(el('div', { class: 'section' }, [
      el('p', { class: 'hint', text: t('demoHint') }),
      el('button', { class: 'chip', type: 'button', text: t('openDemo'), onclick: () => { location.search = '?demo=1'; } }),
    ]));
  }
}
function renderNodePanel(panel, options) {
  const node = options.node ?? state.selectedNode;
  panel.append(panelHeader(node.label || node.id, `${ROLE_LABEL[roleOf(node)]} · ${node.type} · LOD ${node.lod}`));
  if (options.error) {
    panel.append(el('div', { class: 'section' }, [el('p', { class: 'dim', text: L(`详情读取失败：${options.error}`, `詳細の読み込みに失敗：${options.error}`, `Failed to load detail: ${options.error}`) })]));
    return;
  }
  if (options.detail === 'loading') { panel.append(loadingPanel()); return; }
  const detail = options.detail;
  const facts = el('div', { class: 'section' });
  facts.append(el('dl', { class: 'kv' }, [
    el('dt', { text: L('角色', '役割', 'Role') }), el('dd', { text: ROLE_LABEL[roleOf(node)] }),
    el('dt', { text: L('连边', '辺', 'Edges') }), el('dd', { text: num(node.degree ?? 0) }),
    el('dt', { text: t('support') }), el('dd', { text: num(node.support) }),
    el('dt', { text: t('activation') }), el('dd', { text: (node.activation ?? 0).toFixed(3) }),
    el('dt', { text: L('状态', '状態', 'Status') }), el('dd', { text: detail?.status ?? '—' }),
    el('dt', { text: L('时间', '時刻', 'Time') }), el('dd', { text: stamp(node.occurredAt) }),
    el('dt', { text: t('id') }), el('dd', { text: node.id }),
  ]));
  panel.append(facts);
  if (detail?.summary) {
    const summary = el('div', { class: 'section' });
    summary.append(el('h2', { class: 'head', text: L('原文', '原文', 'Text') }));
    summary.append(el('p', { class: 'prose', text: detail.summary }));
    panel.append(summary);
  }
  const evidence = detail?.evidence ?? [];
  const evidenceSection = el('div', { class: 'section' });
  evidenceSection.append(el('h2', { class: 'head', text: L(`证据（${num(detail?.evidenceTotal ?? evidence.length)}）`, `根拠（${num(detail?.evidenceTotal ?? evidence.length)}）`, `Evidence (${num(detail?.evidenceTotal ?? evidence.length)})`) }));
  if (!evidence.length) evidenceSection.append(el('p', { class: 'dim', text: L('这个节点没有直接的下钻证据。', 'このノードには直接の掘り下げ根拠がありません。', 'This node has no direct drilldown evidence.') }));
  evidenceSection.append(el('ul', { class: 'evidence' }, evidence.map((item) => {
    const locator = item.sourceLocator;
    return el('li', {}, [
      el('span', {
        class: 'dim',
        text: locator?.localDate ? `${locator.localDate} · ${item.eventId.slice(0, 18)}…` : item.eventId,
      }),
      item.excerpt ? el('p', { class: 'prose excerpt', text: item.excerpt }) : null,
      el('div', { class: 'cmd' }, [
        el('span', { text: locator?.command || item.drilldown }),
        el('button', { type: 'button', text: L('复制', 'コピー', 'Copy'), onclick: (event) => copyCommand(event, locator?.command || item.drilldown) }),
      ]),
    ]);
  })));
  panel.append(evidenceSection);
  const neighbors = detail?.neighbors ?? [];
  const edgeSection = el('div', { class: 'section' });
  edgeSection.append(el('h2', { class: 'head', text: L(`一跳邻域（${num(neighbors.length)}）`, `1 ホップ近傍（${num(neighbors.length)}）`, `One-hop neighborhood (${num(neighbors.length)})`) }));
  if (!neighbors.length) edgeSection.append(el('p', { class: 'dim', text: L('没有相邻节点。', '隣接ノードはありません。', 'No neighboring nodes.') }));
  edgeSection.append(el('ul', { class: 'edges' }, neighbors.map((edge) => {
    const otherId = edge.source === node.id ? edge.target : edge.source;
    const other = state.nodeIndex.get(otherId);
    return el('li', {}, [
      el('span', { class: 'rel', text: edge.relation }),
      other
        ? el('button', { type: 'button', text: other.label || otherId, onclick: () => selectNode(other, { fromSnapshot: true }) })
        : el('span', { class: 'dim', text: otherId }),
    ]);
  })));
  panel.append(edgeSection);
}
function copyCommand(event, text) {
  navigator.clipboard?.writeText(text).then(() => {
    event.target.textContent = L('已复制', 'コピーしました', 'Copied');
    setTimeout(() => { event.target.textContent = L('复制', 'コピー', 'Copy'); }, 1400);
  }).catch(() => {});
}
function renderTimelinePanel(panel) {
  panel.append(panelHeader(L('时间线', 'タイムライン', 'Timeline'), L('按天 × 事件类型统计，来自 memory_events。', '日ごと・イベント種別の集計で、memory_events から取得します。', 'Daily counts by event type from memory_events.')));
  if (state.range) {
    panel.append(el('div', { class: 'section' }, [el('p', { class: 'dim', text: L(`已选范围 ${state.range[0]} → ${state.range[1]}，星图同步高亮。`, `範囲 ${state.range[0]} → ${state.range[1]} を選択中、星図も同期して強調表示します。`, `Selected range ${state.range[0]} → ${state.range[1]}; the starmap highlights it too.`) })]));
  } else if (state.selectedDay) {
    panel.append(el('div', { class: 'section' }, [el('p', { class: 'dim', text: L(`已选 ${state.selectedDay}。`, `${state.selectedDay} を選択中。`, `${state.selectedDay} selected.`) })]));
  } else {
    panel.append(el('div', { class: 'section' }, [el('p', { class: 'dim', text: L('拖动刷选范围，或点一天看当天。', 'ドラッグで範囲を選択するか、日を押してその日を見ます。', 'Drag to select a range, or click a day to view it.') })]));
  }
}
function renderRecallsPanel(panel) {
  panel.append(panelHeader(L('召回检查', '想起検査', 'Recall check'), L('只读已经落库的决策 trace，不在页面里现场跑 explain。', '保存済みの判断 trace を読むだけで、ページ内で explain を実行しません。', 'Reads stored decision traces; it does not run explain live in this page.')));
  const recalls = state.recalls;
  const section = el('div', { class: 'section' });
  section.append(el('dl', { class: 'kv' }, [
    el('dt', { text: L('trace 表', 'trace 表', 'Trace table') }), el('dd', { text: recalls?.available ? L('存在', 'あり', 'Present') : L('不存在', 'なし', 'Absent') }),
    el('dt', { text: L('决策条数', '判断件数', 'Decisions') }), el('dd', { text: num(recalls?.recalls?.length ?? 0) }),
    el('dt', { text: L('范围', '範囲', 'Scope') }), el('dd', { text: state.agent ?? L('全部', 'すべて', 'All') }),
  ]));
  panel.append(section);
}
function renderClassificationPanel(panel) {
  panel.append(panelHeader(L('分类审计', '分類監査', 'Classification audit'), L('六类角色来自快照的只读映射；点击角色卡片可在星图中单独查看。', '六類の役割はスナップショットの読み取り専用対応表から来ます。役割カードを押すと星図で単独表示できます。', 'Six roles come from the read-only snapshot mapping; click a role card to isolate it in the starmap.')));
  if (!state.snapshot) { panel.append(loadingPanel()); return; }
  const totals = roleTotals();
  const section = el('div', { class: 'section' });
  section.append(el('h2', { class: 'head', text: L('角色计数', '役割の件数', 'Role counts') }));
  section.append(el('ul', { class: 'plain' }, STAR_ROLES.map((role) => el('li', {}, [
    el('span', {}, [el('span', { class: 'swatch', style: `color:${role.color};margin-right:0.375rem` }), role.label]),
    el('span', { class: 'num', text: num(totals[role.id]) }),
  ]))));
  panel.append(section);
  const types = Object.entries(state.snapshot.counts.nodesByType).sort((left, right) => right[1] - left[1]).slice(0, 12);
  const typeSection = el('div', { class: 'section' });
  typeSection.append(el('h2', { class: 'head', text: L('类型计数', '種類の件数', 'Type counts') }));
  typeSection.append(el('ul', { class: 'plain' }, types.map(([type, count]) => el('li', {}, [
    el('span', { text: type }), el('span', { class: 'num', text: num(count) }),
  ]))));
  panel.append(typeSection);
}
function renderRoundPanel(panel) {
  panel.append(panelHeader(L('本轮记忆', '今回の記憶', 'This turn'), L('最近写入的节点按时间倒序；点选后看右侧 inspector 或到星图读原文。', '最近の書き込みノードを新しい順に表示します。選択すると右の inspector または星図で原文を読めます。', 'Recent written nodes newest first; select one to read its text in the inspector or starmap.')));
  if (!state.snapshot) { panel.append(loadingPanel()); return; }
  const latest = [...state.snapshot.nodes]
    .filter((node) => node.occurredAt)
    .sort((left, right) => right.occurredAt - left.occurredAt)
    .slice(0, 5);
  const section = el('div', { class: 'section' });
  section.append(el('h2', { class: 'head', text: L('最近 5 条', '最近 5 件', 'Latest 5') }));
  section.append(latest.length
    ? el('ul', { class: 'plain' }, latest.map((node) => el('li', {}, [
      el('span', { text: node.label || node.id }),
      el('span', { class: 'dim', text: stamp(node.occurredAt) }),
    ])))
    : el('p', { class: 'dim', text: L('没有带时间的节点。', '時刻付きノードがありません。', 'No timestamped nodes.') }));
  panel.append(section);
  const scope = el('div', { class: 'section' });
  scope.append(el('dl', { class: 'kv' }, [
    el('dt', { text: L('视图节点', '表示ノード', 'View nodes') }), el('dd', { text: num(state.snapshot.nodes.length) }),
    el('dt', { text: t('dataThrough') }), el('dd', { text: `#${num(state.snapshot.watermark)}` }),
    el('dt', { text: L('范围', '範囲', 'Scope') }), el('dd', { text: state.agent ?? L('全部', 'すべて', 'All') }),
  ]));
  panel.append(scope);
}
function loadingPanel() {
  return el('div', { class: 'section' }, [
    el('div', { class: 'skeleton w60' }), el('div', { class: 'skeleton' }),
    el('div', { class: 'skeleton w80' }), el('div', { class: 'skeleton w40' }),
  ]);
}
const VIEW_META = {
  chat: ['view_chat', 'viewNote_chat', 'chat'],
  tasks: ['view_tasks', 'viewNote_tasks', 'chat'],
  starmap: ['view_starmap', 'viewNote_starmap', 'memory'],
  classification: ['view_classification', 'viewNote_classification', 'memory'],
  soul: ['view_soul', 'viewNote_soul', 'settings'],
  timeline: ['view_timeline', 'viewNote_timeline'],
  recalls: ['view_recalls', 'viewNote_recalls'],
  round: ['view_round', 'viewNote_round'],
  credentials: ['view_credentials', 'viewNote_credentials'],
  channels: ['view_channels', 'viewNote_channels', 'settings'],
  health: ['view_health', 'viewNote_health'],
  search: ['view_search', 'viewNote_search', 'memory'],
  life: ['view_life', 'viewNote_life', 'memory'],
  emotion: ['view_emotion', 'viewNote_emotion', 'memory'],
  profile: ['view_profile', 'viewNote_profile', 'memory'],
  sediments: ['view_sediments', 'viewNote_sediments', 'memory'],
};
function renderViewMeta(view) {
  const meta = VIEW_META[view];
  if (!meta) return;
  $('view-title').textContent = t(meta[0]);
  $('view-note').textContent = t(meta[1]);
}
function renderCompanion() {
  const companion = window.__COGMEM_COMPANION__ ?? { name: 'Cog', avatar: 'C' };
  for (const node of document.querySelectorAll('[data-companion-name]')) node.textContent = companion.name;
  for (const node of document.querySelectorAll('[data-companion-avatar]')) node.textContent = companion.avatar;
}
function renderSidebarBooks() {
  const host = $('sidebar-books');
  if (!host) return;
  host.innerHTML = '';
  const counts = state.snapshot?.counts.nodesByRole ?? {};
  for (const role of STAR_ROLES) {
    const count = counts[role.id] ?? (state.snapshot?.nodes ?? []).filter((node) => roleOf(node) === role.id).length;
    const button = el('button', { type: 'button', onclick: () => filterRole(role.id) }, [
      (() => { const dot = el('span', { class: 'chip-dot' }); dot.style.color = role.color; return dot; })(),
      t(`roleBook_${role.id}`),
      el('span', { class: 'n', text: num(count) }),
    ]);
    host.append(button);
  }
}
function drawMiniMap() {
  const canvas = $('mini-canvas');
  if (!canvas) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  ctx.clearRect(0, 0, width, height);
  const nodes = state.snapshot?.nodes ?? [];
  $('mini-tag').textContent = t('miniTag').replace('{n}', num(nodes.length));
  if (!nodes.length) return;
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  for (const node of nodes) {
    const x = node.x ?? 0; const y = node.y ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  for (const node of nodes) {
    const px = 8 + ((node.x ?? 0) - minX) / (maxX - minX || 1) * (width - 16);
    const py = 8 + ((node.y ?? 0) - minY) / (maxY - minY || 1) * (height - 22);
    ctx.fillStyle = colorFor(node);
    ctx.globalAlpha = state.selectedNeighbors.has(node.id) || !state.selectedNode ? 0.9 : 0.2;
    ctx.beginPath();
    ctx.arc(px, py, state.selectedNode?.id === node.id ? 3 : 1.4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}
function renderMapCard(node, detail) {
  const category = $('map-card-cat');
  if (!node) {
    category.textContent = t('starmapTitle');
    category.style.color = 'var(--gold)';
    $('map-card-title').textContent = t('mapCardHint');
    $('map-card-body').textContent = t('mapSummary').replace('{n}', num(state.snapshot?.nodes?.length ?? 0));
    $('map-card-meta').textContent = `${t('scopeLabel')} ${state.agent ?? t('scopeAllShort')}`;
    return;
  }
  category.textContent = ROLE_LABEL[roleOf(node)];
  category.style.color = colorFor(node);
  $('map-card-title').textContent = node.label || node.id;
  $('map-card-body').textContent = detail?.summary || `${node.type} · ${t('support')} ${num(node.support)}`;
  $('map-card-meta').textContent = `${stamp(node.occurredAt)} · ${node.type} · ${t('links')} ${num(node.degree ?? 0)} · ${t('evidence')} ${num(detail?.evidenceTotal ?? node.evidenceTotal ?? 0)}`;
}
function renderHeader() {
  const snapshot = state.snapshot;
  const demo = state.demo || snapshot?.source === DEMO_SOURCE;
  const badge = $('source-badge');
  badge.className = `badge ${demo ? 'badge-demo' : 'badge-live'}`;
  $('source-label').textContent = demo ? t('demoLabel') : 'live';
  $('waterline').innerHTML = demo
    ? t('demoNote')
    : `${t('dataThrough')} <b>#${num(snapshot?.watermark ?? 0)}</b> · ${t('generated')} <b>${stamp(snapshot?.generatedAt)}</b> · ${t('scopeLabel')} <b>${state.agent ? escapeHtml(state.agent) : t('scopeAllShort')}</b>`;
  const scope = $('legend-scope');
  if (scope) scope.textContent = state.agent ? `${t('scopeLabel')} ${state.agent}` : t('scopeAllShort');
}
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}
function renderScope() {
  const snapshot = state.snapshot;
  const roster = $('roster');
  roster.innerHTML = '';
  $('scope-all-count').textContent = snapshot ? ` ${num(snapshot.counts.nodesTotal)}` : '';
  $('scope-all').setAttribute('aria-pressed', String(state.agent === null));
  for (const agent of snapshot?.agents ?? []) {
    const chip = el('button', {
      class: `chip${agent.kind === 'host' ? ' host' : ''}`,
      type: 'button',
      'aria-pressed': String(state.agent === agent.id),
      title: `${agent.events} ${t('events')} · ${agent.nodes} ${t('nodes')}${agent.kind === 'host' ? ` · ${t('hostConnected')}` : ''}`,
      onclick: () => { state.agent = state.agent === agent.id ? null : agent.id; syncScopeUrl(); reload(); },
    }, [agent.id, el('span', { class: 'count', text: num(agent.events) })]);
    roster.append(chip);
  }
}
function renderLegend() {
  const snapshot = state.snapshot;
  const counts = snapshot?.counts.nodesByRole ?? STAR_ROLES.reduce((result, role) => {
    result[role.id] = (snapshot?.nodes ?? []).filter((node) => roleOf(node) === role.id).length;
    return result;
  }, {});
  $('legend-items').innerHTML = '';
  const all = el('button', {
    class: 'legend-role',
    type: 'button',
    'aria-pressed': String(state.hiddenRoles.size === 0),
    onclick: () => {
      state.hiddenRoles.clear();
      applyWeights();
      renderLegend();
      map.needsFrame = true;
    },
  }, [t('allRoles')]);
  $('legend-items').append(el('li', {}, [all]));
  for (const role of STAR_ROLES) {
    const hidden = state.hiddenRoles.has(role.id);
    const button = el('button', {
      class: 'legend-role',
      type: 'button',
      'aria-pressed': String(!hidden),
      title: hidden ? t('showRole').replace('{role}', role.label) : t('dimRole').replace('{role}', role.label),
      onclick: () => {
        if (hidden) state.hiddenRoles.delete(role.id);
        else state.hiddenRoles.add(role.id);
        applyWeights();
        renderLegend();
        map.needsFrame = true;
      },
    }, [
      el('span', { class: 'swatch', style: `color:${role.color}` }),
      role.label,
      el('span', { class: 'count', text: num(counts?.[role.id] ?? 0) }),
    ]);
    $('legend-items').append(el('li', {}, [button]));
  }
  const truncation = snapshot?.truncation;
  const notice = $('truncation-notice');
  if (truncation) {
    notice.classList.remove('hidden');
    const parts = Object.entries(truncation.byType).map(([type, entry]) => `${type} ${num(entry.returned)}/${num(entry.total)}`);
    notice.textContent = t('truncatedNotice').replace('{limit}', num(truncation.limit)).replace('{omitted}', num(truncation.omitted)).replace('{parts}', parts.join(', '));
  } else {
    notice.classList.add('hidden');
  }
}
function showView(view) {
  setSideOpen(false);
  state.view = view;
  writeToken = readWriteToken() || null;
  $('legend').classList.toggle('hidden', view !== 'starmap');
  if (view !== 'chat') $('inspector').classList.remove('open');
  for (const tab of document.querySelectorAll('.nav-item[id^="tab-"]')) {
    tab.setAttribute('aria-selected', String(tab.id === `tab-${view}`));
  }
  for (const panel of document.querySelectorAll('.view')) {
    panel.classList.toggle('on', panel.id === `view-${view}`);
  }
  document.dispatchEvent(new CustomEvent('observatory-view', { detail: view }));
  renderViewMeta(view);
  if (view === 'recalls') renderRecalls();
  if (view === 'timeline') renderTimeline();
  if (view === 'classification') { void loadCandidates(); renderClassification(); }
  if (view === 'round') renderRound();
  if (view === 'soul') void loadSoul();
  if (view === 'credentials') void loadCredentials();
  if (view === 'health') void loadHealth();
  if (view === 'starmap') map.needsFrame = true;
  if (view === 'starmap') drawMiniMap();
  renderPanel();
}
async function loadDemo() {
  state.demo = true;
  const response = await fetch('./demo.json');
  const demo = await response.json();
  state.projectId = demo.projectId;
  state.snapshot = { ...demo.snapshot, source: DEMO_SOURCE };
  state.timeline = { ...demo.timeline, source: DEMO_SOURCE };
  state.recalls = { ...demo.recalls, source: DEMO_SOURCE };
  applyLoaded();
}
function applyLoaded() {
  state.selectedNode = null;
  state.selectedNeighbors = new Set();
  state.selectedDay = null;
  state.range = null;
  map.marker && (map.marker.visible = false);
  if (map.edgeHighlight) map.edgeHighlight.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  $('project-select').innerHTML = '';
  for (const project of state.snapshot.projects ?? []) {
    $('project-select').append(el('option', { value: project.projectId, selected: project.projectId === state.projectId, text: `${project.projectId} · ${num(project.nodes)} ${t('nodes')} / ${num(project.events)} ${t('events')}` }));
  }
  if (!state.snapshot.projects?.length) {
    $('project-select').append(el('option', { text: state.projectId || t('noProject') }));
  }
  state.nodeIndex = new Map(state.snapshot.nodes.map((node) => [node.id, node]));
  renderCompanion();
  renderHeader();
  renderScope();
  renderLegend();
  renderSidebarBooks();
  renderMapCard(null);
  buildMap(state.snapshot);
  drawMiniMap();
  renderTimeline();
  renderRecalls();
  if (state.view === 'classification') { void loadCandidates(); renderClassification(); }
  if (state.view === 'round') renderRound();
  if (state.view === 'soul') void loadSoul();
  if (state.view === 'credentials') void loadCredentials();
  if (state.view === 'health') void loadHealth();
  renderPanel();
  void loadGoals();
  applyHashTarget();
}
function applyHashTarget() {
  const hash = decodeURIComponent(location.hash.replace(/^#/u, ''));
  if (hash === 'credentials') { showView('credentials'); return; }
  if (hash === 'classification') { showView('classification'); return; }
  if (!hash.startsWith('node=')) return;
  const node = state.nodeIndex.get(hash.slice('node='.length));
  if (node) selectNode(node, { fromSnapshot: true });
}
function syncScopeUrl() { if (!state.demo) { const params = new URLSearchParams(location.search); if (state.projectId) params.set('project', state.projectId); else params.delete('project'); if (state.agent) params.set('agent', state.agent); else params.delete('agent'); const query = params.toString(); history.replaceState(null, '', location.pathname + (query ? '?' + query : '') + location.hash); } document.dispatchEvent(new CustomEvent('observatory-project', { detail: state.projectId })); }
async function reload() {
  if (state.demo) { state.agent = null; return; }
  renderPanel();
  const params = { project: state.projectId, agent: state.agent };
  const [snapshot, timeline, recalls] = await Promise.all([
    api('snapshot', params),
    api('timeline', params),
    api('recalls', { ...params, limit: 50 }),
  ]);
  state.snapshot = snapshot;
  state.timeline = timeline;
  state.recalls = recalls;
  if (!state.projectId) state.projectId = snapshot.projectId || null;
  syncScopeUrl();
  applyLoaded();
}
const I18N = {
  zh: {
    title: 'Cog 记忆观测台', project: '项目', language: '语言', goal: '目标', memory: '记忆', settings: '设置',
    classification: '分类审计', soul: '灵魂', timeline: '时间线', recalls: '召回检查', round: '本轮记忆',
    credentials: '凭据', health: '健康', viewNote: '对话、星图、审计与灵魂，在一个外壳里切换',
    inspectorTitle: '记忆星图 · 缩略', inspectorNote: '点开进完整星图。亮起的星，是同伴此刻正用着的记忆。',
    goalNew: '设目标', goalProgress: '进展', goalDone: '完成', goalNone: '（无目标）', deadline: '截止', statusActive: '进行中', statusPaused: '已暂停', statusDone: '已完成', companionResident: '同伴 · 常驻', dataThrough: '数据截至', nodes: '节点', edges: '边', events: '事件', none: '无', noProject: '（无项目）', hostConnected: '已接入宿主', truncatedNotice: '已截断：快照上限 {limit} 个节点，省略 {omitted} 个（{parts}）。截断按激活度、support 与时间从高到低。', timelineEmptyTitle: '这段时间里没有事件', timelineEmptyBody: '账本里没有落在这个项目与范围内的记录。换一个项目或智能体范围，或者回到星图看已编译的记忆。', demoHint: '想看界面长什么样而没有语料？', openDemo: '打开虚构演示数据', demoNow: '当前是虚构演示数据，不来自任何真实数据库。', returnLive: '回到真实数据',
    starmapTitle: '记忆星图', books: '记忆册', scopeAll: '全部', scopeLabel: '范围', channelsTitle: '渠道', diagnostics: '诊断', localHost: '本机 · v5.0',
    roleBook_rule: '规矩册', roleBook_soul: '灵魂册', roleBook_promise: '承诺册', roleBook_intent: '意图册', roleBook_experience: '经历册', roleBook_ordinary: '普通册',
    slot_chat: '对话', slot_search: '搜索', slot_channels: '渠道', slot_life: '生活', slot_emotion: '情绪', slot_profile: '画像版本', slot_sediments: '沉淀', slot_tasks: '任务',
    sixRoles: '6 类', support: '支持度', activation: '激活度', id: 'ID', tokens: '令牌数', tokenUnit: '个令牌', roleLabel_rule: '规矩', roleLabel_soul: '灵魂', roleLabel_promise: '承诺', roleLabel_intent: '意图', roleLabel_experience: '经历', roleLabel_ordinary: '普通',
    view_chat: '对话', viewNote_chat: '聊天、批提案、看它用了哪些记忆，都在这一个面里', view_starmap: '记忆星图', viewNote_starmap: '六类记忆按关系聚成星团；点一颗星，看它的原文与出处',
    view_classification: '分类审计', viewNote_classification: '六类角色与类型映射的只读对照', view_soul: '灵魂', viewNote_soul: '同伴醒来时读到的自己；改动经你审阅后才生效',
    view_timeline: '时间线', viewNote_timeline: '按日看写入与记忆增长', view_recalls: '召回检查', viewNote_recalls: '每一次召回的决策链与证据',
    view_round: '本轮记忆', viewNote_round: '按时间倒序的最近写入，来自当前只读快照', view_credentials: '凭据', viewNote_credentials: '待处理的保密输入请求与引用',
    view_channels: '渠道', viewNote_channels: '连接、配对与断开同伴的对话渠道', view_health: '健康', viewNote_health: '自检、最近做梦、预算与异常',
    view_search: '记忆搜索', viewNote_search: '只读全文检索；使用现有账本搜索，不新建索引', view_life: '生活清单', viewNote_life: '只读：日记、清单执行与候选去向',
    view_emotion: '情绪', viewNote_emotion: '只读：当前情绪、体力与变化历史', view_profile: '画像版本', viewNote_profile: '梦境编译快照历史；手动回滚需写入令牌并确认',
    view_sediments: '沉淀', viewNote_sediments: '沉淀层的结论、决策与残留；可按层和状态筛选并查看来源锚点',
    view_tasks: '任务', viewNote_tasks: '任务进展、审批、取消、结果与历史',
    sed_loading: '加载中...', sed_layer: '层', sed_status: '状态', sed_refresh: '刷新', sed_all: '全部', sed_all_layers: '全部层', sed_all_statuses: '全部状态', sed_layer_global: '全局', sed_layer_node: '项目节点', sed_layer_topic: '主题', sed_kind_conclusion: '结论', sed_kind_decision: '决策', sed_kind_residual: '残留', sed_status_active: '生效', sed_status_dirty: '待确认', sed_status_superseded: '已取代', sed_status_rejected: '已拒绝', sed_dirty_reason: '脏原因', sed_superseded_by: '被取代于', sed_anchors: '锚点', sed_empty: '无沉淀数据',
    goalDefaultCriteria: '主人确认完成', mapCardHint: '点一颗星，看它的原文与出处', mapSummary: '{n} 个节点，按六类角色着色；拖拽旋转，滚轮缩放。',
    miniTag: '{n} 条 · 6 类', scopeAllShort: '全部', showRole: '显示{role}', dimRole: '只暗下{role}',
    brand: '星海', demoLabel: 'demo · 虚构', generated: '生成', mobileCap: '移动端 L1 只画最活跃的 {limit} 个（省略 {omitted}）', snapshotCap: '快照上限 {limit}', mode2d: '2D 降级',
    snapshotTitle: '快照', snapshotNote: '这份快照读的是事件 #{n} 那一刻的库。', scale: '规模', viewNodes: '本视图节点', generatedAt: '生成时刻',
    byType: '按类型', byTypeView: '按类型（本视图）', encodingTitle: '星图的编码', relations: '关系',
    relationNote: '本视图画 {shown} 条边，账本共 {total} 条。', demoNote: '当前是虚构演示数据，不来自任何真实数据库。', allRoles: '全部',
    noTopicEncoding: '这个项目没有主题节点，所以力导向从项目（{project}）起算。颜色 = 六类角色，点大小 = 连边数、support 与 activation。',
    armEncoding: '力导向团簇 = 帧/图谱关系，颜色 = 六类角色（{arms} 个顶层分组）。点大小 = 连边数、support 与 activation。',
    links: '连边', evidence: '证据', navMain: '主导航', navDiagnostics: '诊断', openInspector: '打开本轮记忆面板', mapAria: '三维记忆星图。方向键旋转，加号与减号缩放，回车选中屏幕中央最近的节点，Esc 取消选择。', openNav: '打开导航', closeNav: '关闭导航', inspectorAria: '本轮记忆面板', closeInspector: '关闭本轮记忆面板', openFullMap: '打开完整记忆星图',
  },
  ja: {
    title: 'Cog 記憶観測所', project: 'プロジェクト', language: '言語', goal: '目標', memory: '記憶', settings: '設定',
    classification: '分類監査', soul: '魂', timeline: 'タイムライン', recalls: '想起検査', round: '今回の記憶',
    credentials: '認証情報', health: '健全性', viewNote: '会話・星図・監査・魂を一つの画面で切り替えます',
    inspectorTitle: '記憶星図 · 縮図', inspectorNote: '開くと完全な星図です。光る星は、相棒が今使っている記憶です。',
    goalNew: '目標を設定', goalProgress: '進捗', goalDone: '完了', goalNone: '（目標なし）', deadline: '期限', statusActive: '進行中', statusPaused: '一時停止', statusDone: '完了', companionResident: '相棒 · 常駐', dataThrough: 'データ基準', nodes: 'ノード', edges: 'エッジ', events: 'イベント', none: 'なし', noProject: '（プロジェクトなし）', hostConnected: 'ホスト接続済み', truncatedNotice: '切り詰め：スナップショット上限 {limit} ノード、{omitted} 件省略（{parts}）。有効度・support・時刻の高い順で切り詰めます。', timelineEmptyTitle: 'この期間にイベントはありません', timelineEmptyBody: 'このプロジェクトと範囲に該当する記録が台帳にありません。別のプロジェクトや範囲を選ぶか、星図でコンパイル済みの記憶を見てください。', demoHint: 'データがない状態で画面を見てみますか？', openDemo: '架空のデモデータを開く', demoNow: '現在は架空のデモデータで、実データベースではありません。', returnLive: '実データに戻る',
    starmapTitle: '記憶星図', books: '記憶帳', scopeAll: 'すべて', scopeLabel: '範囲', channelsTitle: 'チャネル', diagnostics: '診断', localHost: 'ローカル · v5.0',
    roleBook_rule: '規則帳', roleBook_soul: '魂帳', roleBook_promise: '約束帳', roleBook_intent: '意図帳', roleBook_experience: '経験帳', roleBook_ordinary: '通常帳',
    slot_chat: '会話', slot_search: '検索', slot_channels: 'チャネル', slot_life: '暮らし', slot_emotion: '気分', slot_profile: 'プロフィール版', slot_sediments: '沈殿', slot_tasks: 'タスク',
    sixRoles: '6種', support: '支持度', activation: '活性度', id: 'ID', tokens: 'トークン数', tokenUnit: 'トークン', roleLabel_rule: '規則', roleLabel_soul: '魂', roleLabel_promise: '約束', roleLabel_intent: '意図', roleLabel_experience: '経験', roleLabel_ordinary: '通常',
    view_chat: '会話', viewNote_chat: '会話、提案の承認、使った記憶を一つの画面で', view_starmap: '記憶星図', viewNote_starmap: '六類の記憶を関係で星団に；星を押すと原文と出典',
    view_classification: '分類監査', viewNote_classification: '六類の役割と型の対応を見る', view_soul: '魂', viewNote_soul: '起きたときに読む自分；変更は確認後に有効',
    view_timeline: 'タイムライン', viewNote_timeline: '日ごとの書き込みと記憶の増え方', view_recalls: '想起検査', viewNote_recalls: '想起ごとの判断と根拠',
    view_round: '今回の記憶', viewNote_round: '最近の書き込みを新しい順に、読み取り専用のスナップショットから', view_credentials: '認証情報', viewNote_credentials: '待機中の秘密入力と参照',
    view_channels: 'チャネル', viewNote_channels: '相棒の会話チャネルの接続・ペアリング・切断', view_health: '健全性', viewNote_health: '自己診断、最近の夢、予算と異常',
    view_search: '記憶検索', viewNote_search: '読み取り専用の全文検索；既存の台帳検索を使い、新しい索引は作りません', view_life: '暮らし一覧', viewNote_life: '読み取り専用：日記、チェック実行、候補の行方',
    view_emotion: '気分', viewNote_emotion: '読み取り専用：現在の気分・体力・変化の履歴', view_profile: 'プロフィール版', viewNote_profile: '夢のコンパイル履歴；手動ロールバックは書き込みトークンと確認が必要',
    view_sediments: '沈殿', viewNote_sediments: '沈殿層の結論・決定・残留；層と状態で絞り込み、出典アンカーを確認できます',
    view_tasks: 'タスク', viewNote_tasks: 'タスクの進捗・承認・キャンセル・結果・履歴',
    sed_loading: '読み込み中...', sed_layer: '層', sed_status: '状態', sed_refresh: '更新', sed_all: 'すべて', sed_all_layers: 'すべての層', sed_all_statuses: 'すべての状態', sed_layer_global: 'グローバル', sed_layer_node: 'プロジェクトノード', sed_layer_topic: 'トピック', sed_kind_conclusion: '結論', sed_kind_decision: '決定', sed_kind_residual: '残留', sed_status_active: '有効', sed_status_dirty: '要確認', sed_status_superseded: '置換済み', sed_status_rejected: '拒否済み', sed_dirty_reason: 'ダーティ理由', sed_superseded_by: '置換先', sed_anchors: 'アンカー', sed_empty: '沈殿データはありません',
    goalDefaultCriteria: '本人の確認完了', mapCardHint: '星を押すと原文と出典を表示', mapSummary: '{n} ノード、六類の役割で色分け；ドラッグで回転、ホイールで拡大縮小。',
    miniTag: '{n} 件 · 6種', scopeAllShort: 'すべて', showRole: '{role}を表示', dimRole: '{role}だけ暗くする',
    brand: '星海', demoLabel: 'デモ · 架空', generated: '生成', mobileCap: 'モバイル L1 は最も活発な {limit} 件のみ（{omitted} 件省略）', snapshotCap: 'スナップショット上限 {limit}', mode2d: '2D フォールバック',
    snapshotTitle: 'スナップショット', snapshotNote: 'このスナップショットはイベント #{n} 時点のデータベースを読みます。', scale: '規模', viewNodes: 'この表示のノード', generatedAt: '生成時刻',
    byType: '種類別', byTypeView: '種類別（この表示）', encodingTitle: '星図のエンコーディング', relations: '関係',
    relationNote: 'この表示は {shown} 本の辺を描き、台帳全体は {total} 本です。', demoNote: '現在は架空のデモデータで、実データベースではありません。', allRoles: 'すべて',
    noTopicEncoding: 'このプロジェクトにはトピックノードがないため、力学配置はプロジェクト（{project}）から始まります。色 = 六類の役割、点の大きさ = 辺数、support、activation。',
    armEncoding: '力学クラスタ = フレーム/グラフ関係、色 = 六類の役割（{arms} 個の上位グループ）。点の大きさ = 辺数、support、activation。',
    links: '辺', evidence: '根拠', navMain: 'メインナビゲーション', navDiagnostics: '診断', openInspector: '今回の記憶パネルを開く', mapAria: '3D 記憶星図。矢印キーで回転、プラスとマイナスで拡大縮小、Enter で中央に最も近いノードを選択、Esc で選択解除。', openNav: 'ナビゲーションを開く', closeNav: 'ナビゲーションを閉じる', inspectorAria: '今回の記憶パネル', closeInspector: '今回の記憶パネルを閉じる', openFullMap: '完全な記憶星図を開く',
  },
  en: {
    title: 'Cog Memory Observatory', project: 'Project', language: 'Language', goal: 'Goal', memory: 'Memory', settings: 'Settings',
    classification: 'Classification audit', soul: 'Soul', timeline: 'Timeline', recalls: 'Recall check', round: 'This turn',
    credentials: 'Credentials', health: 'Health', viewNote: 'Chat, starmap, audit and soul in one shell',
    inspectorTitle: 'Memory starmap · mini', inspectorNote: 'Open the full starmap. Lit stars are the memories the companion is using now.',
    goalNew: 'Set goal', goalProgress: 'Progress', goalDone: 'Done', goalNone: '(no goal)', deadline: 'Deadline', statusActive: 'Active', statusPaused: 'Paused', statusDone: 'Done', companionResident: 'Companion · resident', dataThrough: 'Data through', nodes: 'nodes', edges: 'edges', events: 'events', none: 'none', noProject: '(no project)', hostConnected: 'host connected', truncatedNotice: 'Truncated: snapshot cap {limit} nodes, {omitted} omitted ({parts}). Highest activation, support and time kept.', timelineEmptyTitle: 'No events in this period', timelineEmptyBody: 'The ledger has no records for this project and scope. Choose another project or scope, or open the starmap for compiled memory.', demoHint: 'Want to see the interface without a corpus?', openDemo: 'Open fictional demo data', demoNow: 'This is fictional demo data, not a real database.', returnLive: 'Back to live data',
    starmapTitle: 'Memory starmap', books: 'Memory books', scopeAll: 'All', scopeLabel: 'Scope', channelsTitle: 'Channels', diagnostics: 'Diagnostics', localHost: 'Local · v5.0',
    roleBook_rule: 'Rules', roleBook_soul: 'Soul', roleBook_promise: 'Promises', roleBook_intent: 'Intentions', roleBook_experience: 'Experience', roleBook_ordinary: 'Ordinary',
    slot_chat: 'Chat', slot_search: 'Search', slot_channels: 'Channels', slot_life: 'Life', slot_emotion: 'Emotion', slot_profile: 'Profile versions', slot_sediments: 'Conclusions', slot_tasks: 'Tasks',
    sixRoles: '6 types', support: 'Support', activation: 'Activation', id: 'ID', tokens: 'Tokens', tokenUnit: 'tokens', roleLabel_rule: 'Rule', roleLabel_soul: 'Soul', roleLabel_promise: 'Promise', roleLabel_intent: 'Intent', roleLabel_experience: 'Experience', roleLabel_ordinary: 'Ordinary',
    view_chat: 'Chat', viewNote_chat: 'Chat, approve proposals, and see which memories it used, all in one face', view_starmap: 'Memory starmap', viewNote_starmap: 'Six memory kinds clustered by relation; select a star for its source and text',
    view_classification: 'Classification audit', viewNote_classification: 'Read-only map of roles and memory kinds', view_soul: 'Soul', viewNote_soul: 'What the companion reads on waking; changes take effect only after your review',
    view_timeline: 'Timeline', viewNote_timeline: 'Daily writes and memory growth', view_recalls: 'Recall check', viewNote_recalls: 'Decision chain and evidence for each recall',
    view_round: 'This turn', viewNote_round: 'Recent writes newest first, from the current read-only snapshot', view_credentials: 'Credentials', viewNote_credentials: 'Pending secret input requests and references',
    view_channels: 'Channels', viewNote_channels: 'Connect, pair and disconnect companion channels', view_health: 'Health', viewNote_health: 'Self-checks, recent dreams, budget and incidents',
    view_search: 'Memory search', viewNote_search: 'Read-only full-text search over the existing ledger; no new index', view_life: 'Life log', viewNote_life: 'Read-only: diary, checklist runs and candidate outcomes',
    view_emotion: 'Emotion', viewNote_emotion: 'Read-only: current mood, energy and change history', view_profile: 'Profile versions', viewNote_profile: 'Dream compile snapshots; manual rollback needs a write token and confirmation',
    view_sediments: 'Sediments', viewNote_sediments: 'Sediment conclusions, decisions and residuals, filterable by layer and status with source anchors',
    view_tasks: 'Tasks', viewNote_tasks: 'Task progress, approvals, cancellations, results and history',
    sed_loading: 'Loading...', sed_layer: 'Layer', sed_status: 'Status', sed_refresh: 'Refresh', sed_all: 'All', sed_all_layers: 'All layers', sed_all_statuses: 'All statuses', sed_layer_global: 'Global', sed_layer_node: 'Project node', sed_layer_topic: 'Topic', sed_kind_conclusion: 'Conclusion', sed_kind_decision: 'Decision', sed_kind_residual: 'Residual', sed_status_active: 'active', sed_status_dirty: 'dirty', sed_status_superseded: 'superseded', sed_status_rejected: 'rejected', sed_dirty_reason: 'dirtyReason', sed_superseded_by: 'supersededBy', sed_anchors: 'anchors', sed_empty: 'No sediments',
    goalDefaultCriteria: 'Owner confirmation', mapCardHint: 'Select a star to see its text and origin', mapSummary: '{n} nodes coloured by six roles; drag to rotate, scroll to zoom.',
    miniTag: '{n} nodes · 6 types', scopeAllShort: 'All', showRole: 'Show {role}', dimRole: 'Dim {role}',
    brand: 'Star Map', demoLabel: 'demo · fictional', generated: 'generated', mobileCap: 'Mobile L1 draws only the {limit} most active (omits {omitted})', snapshotCap: 'Snapshot cap {limit}', mode2d: '2D fallback',
    snapshotTitle: 'Snapshot', snapshotNote: 'This snapshot reads the database at event #{n}.', scale: 'Scale', viewNodes: 'Nodes in view', generatedAt: 'Generated at',
    byType: 'By type', byTypeView: 'By type (this view)', encodingTitle: 'Starmap encoding', relations: 'Relations',
    relationNote: 'This view draws {shown} edges; the ledger holds {total}.', demoNote: 'This is fictional demo data, not a real database.', allRoles: 'All',
    noTopicEncoding: 'This project has no topic nodes, so the force layout starts from the project ({project}). Colour = six roles; size = edges, support and activation.',
    armEncoding: 'Force clusters = frame/graph relations; colour = six roles ({arms} top groups). Size = edges, support and activation.',
    links: 'links', evidence: 'evidence', navMain: 'Main navigation', navDiagnostics: 'Diagnostics', openInspector: 'Open this-turn memory panel', mapAria: '3D memory starmap. Arrow keys rotate, plus and minus zoom, Enter selects the nearest node at screen center, Esc cancels selection.', openNav: 'Open navigation', closeNav: 'Close navigation', inspectorAria: 'This-turn memory panel', closeInspector: 'Close this-turn memory panel', openFullMap: 'Open full memory starmap',
  },
};
const LANG_KEY = 'cog-observatory-lang';
const storedLang = localStorage.getItem(LANG_KEY);
let lang = ['zh', 'ja', 'en'].includes(storedLang) ? storedLang : 'zh';
if (storedLang !== null && storedLang !== lang) localStorage.setItem(LANG_KEY, lang);
function t(key) { return (I18N[lang] || I18N.zh)[key] || I18N.zh[key] || key; }
window.__cogmemObservatoryI18n = { t, get lang() { return lang; } };
function applyLanguage() {
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;
  document.title = t('title');
  for (const node of document.querySelectorAll('[data-i18n]')) { const label = t(node.dataset.i18n); if (node.childElementCount > 0 && node.firstChild && node.firstChild.nodeType === Node.TEXT_NODE) node.firstChild.textContent = label; else node.textContent = label; }
  for (const node of document.querySelectorAll('[data-i18n-aria]')) node.setAttribute('aria-label', t(node.dataset.i18nAria));
  const select = $('language-select');
  if (select) select.value = lang;
  for (const role of STAR_ROLES) { role.label = t(`roleLabel_${role.id}`); ROLE_LABEL[role.id] = role.label; }
  renderViewMeta(state.view);
  if (state.snapshot) { renderSidebarBooks(); renderLegend(); renderMapCard(state.selectedNode ?? null); drawMiniMap(); }
  const goalSelect = $('goal-select');
  if (goalSelect && state.goalActive === null) goalSelect.innerHTML = '';
  document.dispatchEvent(new CustomEvent('observatory-language', { detail: lang }));
}
function renderGoals() {
  const select = $('goal-select');
  if (!select) return;
  select.innerHTML = '';
  if (!state.goals?.length) {
    select.append(el('option', { value: '', text: t('goalNone') }));
    state.goalActive = null;
    const status = $('goal-status');
    if (status) status.textContent = '';
    return;
  }
  const active = state.goals.find((goal) => goal.status !== 'done');
  state.goalActive = active?.goalId ?? null;
  for (const goal of state.goals) {
    select.append(el('option', {
      value: goal.goalId,
      selected: goal.goalId === state.goalActive,
      text: `${goal.status === 'done' ? '✓ ' : goal.status === 'paused' ? '❚❚ ' : ''}${goal.objective}`,
    }));
  }
  if (state.goalActive) select.value = state.goalActive;
  const status = $('goal-status');
  if (status) {
    const current = state.goals.find((goal) => goal.goalId === state.goalActive);
    status.textContent = current ? `${t('goal')}: ${current.status === 'active' ? t('statusActive') : current.status === 'paused' ? t('statusPaused') : t('statusDone')}${current.deadlineLocal ? ` · ${t('deadline')} ${current.deadlineLocal}` : ''}` : '';
  }
}
async function loadGoals() {
  try {
    const data = await api('goal', { project: state.projectId });
    state.goals = data.goals ?? [];
    state.goalActive = data.active?.goalId ?? null;
    renderGoals();
  } catch {
    state.goals = [];
    state.goalActive = null;
    renderGoals();
  }
}
async function goalAction(action, body = {}) {
  try {
    const data = await postJson('goal', { projectId: state.projectId, goalId: $('goal-select').value || undefined, action, ...body });
    await loadGoals();
    if (data.goal) renderPanel();
  } catch (error) {
    window.alert(error.message);
  }
}
async function boot() {
  if (new URLSearchParams(location.search).get('demo') === '1') {
    try { await loadDemo(); return; } catch (error) {  }
  }
  try {
    await reload();
  } catch (error) {
    $('panel').innerHTML = '';
    $('panel').append(emptyState(L('读不到记忆库', '記憶データベースを読めません', 'Cannot read the memory database'), L(`${error.message}。确认 cogmem observatory 正在运行，并且这个工作区里有记忆数据库。`, `${error.message}。cogmem observatory が動していることと、このワークスペースに記憶データベースがあることを確認してください。`, `${error.message}. Confirm cogmem observatory is running and this workspace has a memory database.`)));
  }
}
for (const button of document.querySelectorAll('.nav-item[id^="tab-"]')) {
  button.addEventListener('click', () => showView(button.id.slice('tab-'.length)));
}
const sidebar = $('sidebar');
const sideBackdrop = $('side-backdrop');
const navToggle = $('nav-toggle');
function setSideOpen(open) {
  sidebar.classList.toggle('open', open);
  sideBackdrop.hidden = !open;
  navToggle.setAttribute('aria-expanded', String(open));
}
navToggle.addEventListener('click', () => setSideOpen(!sidebar.classList.contains('open')));
$('side-close').addEventListener('click', () => setSideOpen(false));
sideBackdrop.addEventListener('click', () => setSideOpen(false));
$('insp-toggle')?.addEventListener('click', () => $('inspector').classList.toggle('open'));
$('insp-close')?.addEventListener('click', () => $('inspector').classList.remove('open'));
$('mini-map')?.addEventListener('click', () => { $('inspector').classList.remove('open'); showView('starmap'); });
new ResizeObserver(() => drawMiniMap()).observe($('mini-canvas'));
renderCompanion();
showView(state.view);
$('scope-all').addEventListener('click', () => { state.agent = null; syncScopeUrl(); reload(); });
$('project-select').addEventListener('change', (event) => { state.projectId = event.target.value; syncScopeUrl(); reload(); void loadGoals(); });
$('language-select').addEventListener('change', (event) => { lang = ['zh', 'ja', 'en'].includes(event.target.value) ? event.target.value : 'zh'; localStorage.setItem(LANG_KEY, lang); event.target.value = lang; applyLanguage(); renderGoals(); if (state.snapshot) applyLoaded(); });
$('goal-select').addEventListener('change', (event) => { state.goalActive = event.target.value || null; });
$('goal-new').addEventListener('click', () => {
  const objective = window.prompt(t('goalNew'));
  if (!objective) return;
  const criteria = window.prompt(t('goalDone')) || t('goalDefaultCriteria');
  void goalAction('set', { objective, criteria });
});
$('goal-progress').addEventListener('click', () => {
  const note = window.prompt(t('goalProgress'));
  if (note) void goalAction('progress', { note });
});
$('goal-done').addEventListener('click', () => {
  if (window.confirm(t('goalDone'))) void goalAction('done');
});
applyLanguage();
for (const button of document.querySelectorAll('.lod-row button')) {
  button.addEventListener('click', () => {
    state.lodCap = Number(button.dataset.lod);
    for (const other of document.querySelectorAll('.lod-row button')) {
      other.setAttribute('aria-pressed', String(Number(other.dataset.lod) === state.lodCap));
    }
    applyLodBands();
    map.needsFrame = true;
    updateMapStats();
  });
}
window.addEventListener('resize', () => { state.mobile = matchMedia('(max-width: 900px)').matches; });
initMap();
boot();
