import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const observatory = readFileSync(join(root, 'src/observatory/web/index.html'), 'utf8');
const observatoryApp = readFileSync(join(root, 'src/observatory/web/app.js'), 'utf8');
const channelCss = readFileSync(join(root, 'shell/web-channel/view.css'), 'utf8');
const channelApp = readFileSync(join(root, 'shell/web-channel/app.js'), 'utf8');

const DARK = {
  '--bg': '#0a0f16',
  '--bg-soft': '#0e151f',
  '--panel': '#121b28',
  '--panel-2': '#16222f',
  '--line': '#223146',
  '--line-soft': '#1a2839',
  '--ink': '#e8e4d8',
  '--ink-2': '#b9c2cd',
  '--ink-3': '#7e8b9a',
  '--gold': '#e6c26e',
  '--teal': '#4fb286',
  '--coral': '#e0655f',
  '--sky': '#6aa8d8',
  '--lav': '#b08fd4',
  '--slate': '#8fa3b8',
  '--user-bubble': '#1d2c3f',
};

const LIGHT = {
  '--bg': '#f2efe7',
  '--bg-soft': '#eae6da',
  '--panel': '#fbf9f3',
  '--panel-2': '#f4f0e4',
  '--line': '#d9d2bf',
  '--line-soft': '#e4ddcb',
  '--ink': '#232a33',
  '--ink-2': '#4c5764',
  '--ink-3': '#85909c',
  '--gold': '#a97e22',
  '--teal': '#22795a',
  '--coral': '#b83a35',
  '--sky': '#2f6ea6',
  '--lav': '#7d5ba6',
  '--slate': '#5d7186',
  '--user-bubble': '#e7dfc9',
};

function blocks(page: string) {
  const dark = page.slice(page.indexOf(':root {'), page.indexOf('@media (prefers-color-scheme: light)'));
  const light = page.slice(page.indexOf('@media (prefers-color-scheme: light)'));
  return { dark, light };
}

describe('the approved concept values are the shell values', () => {
  test('the shell carries every dark and light token', () => {
    const { dark, light } = blocks(observatory);
    for (const [name, value] of Object.entries(DARK)) expect(dark).toContain(`${name}: ${value};`);
    for (const [name, value] of Object.entries(LIGHT)) expect(light).toContain(`${name}: ${value};`);
    expect(observatory).toContain('color-scheme: dark');
    expect(observatory).toContain('prefers-color-scheme: light');
    expect(observatory).toContain('--radius: 14px');
    expect(observatory).toContain('--radius-stage: 18px');
    expect(observatory).toContain('Noto Serif SC');
    expect(observatory).toContain('Noto Sans SC');
  });

  test('the three-column shell and its mobile breakpoints are present', () => {
    expect(observatory).toContain('grid-template-columns: 268px minmax(0, 1fr) 330px');
    expect(observatory).toContain('@media (max-width: 1180px)');
    expect(observatory).toContain('@media (max-width: 760px)');
    expect(observatory).not.toContain('class="tabbar"');
    expect(observatory).toContain('id="nav-toggle"');
    expect(observatory).toContain('.side.open');
    expect(observatory).toContain('.side-backdrop { display: none; }');
    expect(observatory).toContain('.side-backdrop:not([hidden]) { display: block; }');
    for (const group of ['chat', 'memory', 'settings']) {
      expect(observatory).toContain(`<!--ui:tabs:${group}-->`);
    }
    expect(observatory).toContain('>记忆</span>');
    expect(observatory).toContain('>设置</span>');
    expect(observatory).toContain('<!--ui:views-->');
    expect(observatory).toContain('id="view-classification"');
    expect(observatory).toContain('id="view-soul"');
  });

  test('the six role hexes and the added read-only views are present', () => {
    for (const color of ['#e0655f', '#e6c26e', '#4fb286', '#6aa8d8', '#8fa3b8', '#b08fd4']) {
      expect(observatoryApp).toContain(`color: '${color}'`);
    }
    expect(observatoryApp).toContain('function renderClassification');
    expect(observatoryApp).toContain('function renderRound');
  });
});

describe('the star map keeps the concept night sky', () => {
  test('stage, fog, dust, clouds and links carry the concept constants', () => {
    expect(observatory).toContain('radial-gradient(120% 90% at 50% 38%, #0c1830 0%, #071224 46%, #04070f 100%)');
    expect(observatoryApp).toContain('new THREE.FogExp2(0x060b16, 0.0026)');
    expect(observatoryApp).toContain('state.mobile || state.reducedMotion ? 0 : 700');
    expect(observatoryApp).toContain('color: 0x9db8dd, size: 1.5, sizeAttenuation: false, transparent: true, opacity: 0.7');
    expect(observatoryApp).toContain('const colors = [0x31559f, 0x2a6f8f, 0x7a4a86, 0x27655c, 0x6b4a9e]');
    expect(observatoryApp).toContain('opacity: 0.13');
    expect(observatoryApp).toContain('blending: THREE.AdditiveBlending');
    expect(observatoryApp).toContain('vertexColors: true');
    expect(observatoryApp).toContain('color: 0xe6c26e');
    expect(observatory).toContain('rgba(10, 16, 26, .88)');
    expect(observatory).toContain('class="map-tools" id="legend"');
  });
});

describe('the chat view keeps the concept card and bubble shapes', () => {
  test('proposal, surfacing, chips, bubble, avatar and composer', () => {
    expect(channelCss).toContain('#view-chat .proposal');
    expect(channelCss).toContain('border: 1px solid var(--gold)');
    expect(channelCss).toContain('background: var(--gold-soft)');
    expect(channelCss).toContain('grid-template-columns: 74px 1fr');
    expect(channelCss).toContain('.surface-card');
    expect(channelCss).toContain('border: 1px solid var(--teal)');
    expect(channelCss).toContain('background: var(--teal-soft)');
    expect(channelCss).toContain('.chip .dot');
    expect(channelCss).toContain('border-radius: 16px 16px 4px 16px');
    expect(channelCss).toContain('background: var(--user-bubble)');
    expect(channelCss).toContain('width: 40px');
    expect(channelCss).toContain('max-width: 47.5rem');
    expect(channelApp).toContain("'批准安装'");
    expect(channelApp).toContain("'承诺浮现'");
    expect(channelApp).toContain("'插件提案'");
    expect(channelApp).toContain('__COGMEM_COMPANION__');
    expect(channelApp).not.toContain("'伴'");
  });
});

describe('observatory deep views carry three-language chrome', () => {
  const viewScripts = ['emotion.js', 'life.js', 'profile.js', 'search.js'].map((file) => readFileSync(join(root, 'src/observatory/web', file), 'utf8'));
  test('every deep view script listens for the language event and holds ja/en strings', () => {
    for (const script of viewScripts) {
      expect(script).toContain('observatory-language');
      expect(script).toContain('ja');
      expect(script).toContain('en');
    }
    expect(observatoryApp).toContain('observatory-language');
    for (const marker of ['function renderSoulPanel', 'function renderCredentialsPanel', 'function renderHealthPanel', 'function renderRecalls', 'function renderClassification', 'function renderRound']) {
      expect(observatoryApp).toContain(marker);
    }
    for (const marker of ['const locale = () =>', "support: '支持度'", "tokens: 'トークン数'", "tokenUnit: 'tokens'", "t('support')", "t('activation')", "t('tokens')", "t('tokenUnit')"]) {
      expect(observatoryApp).toContain(marker);
    }
    expect(observatoryApp).not.toContain("toLocaleString('zh-CN')");
    for (const file of ['life.js', 'emotion.js', 'profile.js']) {
      const script = readFileSync(join(root, 'src/observatory/web', file), 'utf8');
      expect(script).toContain('toLocaleString(locale())');
    }
    expect(observatoryApp).not.toMatch(/text:\s*['"`][^'"`\n]*[\u4e00-\u9fff]/u);
    expect(observatoryApp).not.toMatch(/(?:emptyState|panelHeader|addNotice|showResult)\(\s*['"`][^'"`\n]*[\u4e00-\u9fff]/u);
  });
  test('static aria labels are driven by the three-language dictionary', () => {
    expect(observatory).not.toMatch(/aria-label="[^"]*[\u4e00-\u9fff]/u);
    for (const key of ['navMain', 'navDiagnostics', 'openInspector', 'mapAria', 'openNav', 'closeNav', 'inspectorAria', 'closeInspector', 'openFullMap']) {
      expect(observatory).toContain(`data-i18n-aria="${key}"`);
      expect(observatoryApp).toContain(`${key}:`);
    }
    expect(observatoryApp).toContain("querySelectorAll('[data-i18n-aria]')");
    expect(observatoryApp).toContain('setAttribute(\'aria-label\', t(node.dataset.i18nAria))');
  });
  test('dynamic errors, reasons and invalid persisted language values are localized and normalized', () => {
    for (const marker of ['localizeDynamic', '常駐の星海で操作してください', 'Open the resident Star Map to do this', 'Star Map edit', 'Star Map rollback']) {
      expect(observatoryApp).toContain(marker);
    }
    const profileScript = readFileSync(join(root, 'src/observatory/web/profile.js'), 'utf8');
    expect(profileScript).toContain('rollbackReason');
    expect(profileScript).toContain('星海ロールバック');
    expect(profileScript).toContain("if (stored !== null && stored !== lang) localStorage.setItem('cog-observatory-lang', lang)");
    for (const file of ['channels.js', 'emotion.js', 'life.js']) {
      const script = readFileSync(join(root, 'src/observatory/web', file), 'utf8');
      expect(script).toContain('localStorage.setItem');
    }
    expect(channelApp).toContain("if (storedLang !== null && storedLang !== uiLang) localStorage.setItem('cog-observatory-lang', uiLang)");
  });
  test('web chat long cards register language refresh hooks for proposal, receipt, emergence and resend labels', () => {
    for (const marker of ['const langHooks', 'function onLang', 'for (const hook of langHooks)', 'プラグイン提案', '認証情報リクエスト', 'ただの予定で、通知不要', '約束の浮上', 'Resend failed', 'Snooze 1 hour']) {
      expect(channelApp).toContain(marker);
    }
    expect(channelApp).toContain('data-receipt-action');
  });
  test('web channel and observatory dynamic chrome stays trilingual without touching stored enums', () => {
    const channelsScript = readFileSync(join(root, 'src/observatory/web/channels.js'), 'utf8');
    for (const marker of ['function localizeDynamic', 'function stateLabel', '再送できる未送達メッセージはありません。', 'Reply failed: ', 'stateLabel(status.state)', 'Snoozed "', 'stateLabel(payload.state)']) {
      expect(channelApp).toContain(marker);
    }
    expect(channelApp).not.toContain("IDLE: 'idle'");
    expect(channelApp).not.toContain('throw new Error(payload.error || payload.text');
    for (const marker of ['localizeServer', 'ペアリングコードが拒否されました', 'Pairing code refused']) {
      expect(channelsScript).toContain(marker);
    }
    for (const marker of ['content-type must be application/json', '配对码被拒绝', "t('support')"]) {
      expect(observatoryApp).toContain(marker);
    }
    expect(observatoryApp).not.toContain('· support ${num(node.support)}');
  });
  test('every server-side Chinese dynamic message is mapped by localizeDynamic while stored data stays raw', () => {
    const routes = readFileSync(join(root, 'src/observatory/routes.ts'), 'utf8');
    const serverMessages = [...new Set([...routes.matchAll(/message:\s*['"`]([^'"`\n]*[\u4e00-\u9fff][^'"`\n]*)['"`]/gu)].map((match) => match[1]!))].sort();
    expect(serverMessages).toEqual([
      '主人要求不要记住这条内容，原内容已屏蔽；如需恢复请明确说“记回来”。',
      '请在常驻星海操作',
    ]);
    const dynamicMap = observatoryApp.slice(observatoryApp.indexOf('function localizeDynamic'), observatoryApp.indexOf('const SERIES_COLORS'));
    for (const message of serverMessages) {
      expect(dynamicMap).toContain(message.slice(0, 10));
    }
    for (const marker of ['常駐の星海で操作してください', 'Open the resident Star Map to do this', 'オーナーがこの内容を覚えないよう指示しました。原文は伏せられています。戻すには「記回来」と明示してください。', 'The owner asked not to remember this; the content is hidden. Say “記回来” explicitly to restore it.']) {
      expect(dynamicMap).toContain(marker);
    }
    expect(routes).toContain("criteria: String(body.criteria ?? '主人确认完成')");
    expect(dynamicMap).not.toContain('主人确认完成');
  });
});
