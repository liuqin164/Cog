import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { fetchPinned, validateRemoteUrl } from './web.ts';
import { lookup as dnsLookup } from 'node:dns/promises';
import type { NativePlugin, ToolDefinition } from './host.ts';
export const BROWSER_BACKENDS = ['none', 'obscura', 'chromium', 'system'] as const;
export type BrowserBackend = (typeof BROWSER_BACKENDS)[number];
export interface BrowserConfig { backend: BrowserBackend; stealth: false }
const CONFIG_FILE = 'browser.json';
const MAX_CHARS = 30_000;
const MAX_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
export function readBrowserConfig(dataDir: string): BrowserConfig {
  const path = join(dataDir, CONFIG_FILE); const env = process.env.COG_BROWSER_BACKEND;
  if (!existsSync(path)) { if (env && !BROWSER_BACKENDS.includes(env as BrowserBackend)) throw new Error(`browser_config_invalid: COG_BROWSER_BACKEND must be one of ${BROWSER_BACKENDS.join('|')}`); return { backend: BROWSER_BACKENDS.includes(env as BrowserBackend) ? env as BrowserBackend : 'none', stealth: false }; }
  let parsed: unknown; try { parsed = JSON.parse(readFileSync(path, 'utf8')); } catch (error) { throw new Error(`browser_config_invalid: ${path}: ${error instanceof Error ? error.message : String(error)}`); }
  const backend = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as { backend?: unknown }).backend : undefined;
  if (!BROWSER_BACKENDS.includes(backend as BrowserBackend)) throw new Error(`browser_config_invalid: ${path}: backend must be one of ${BROWSER_BACKENDS.join('|')}`);
  return { backend: backend as BrowserBackend, stealth: false };
}
export function writeBrowserConfig(dataDir: string, backend: BrowserBackend): BrowserConfig {
  mkdirSync(dataDir, { recursive: true });
  const config: BrowserConfig = { backend, stealth: false };
  writeFileSync(join(dataDir, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return config;
}
function binaryFor(backend: BrowserBackend): string | undefined {
  if (backend === 'obscura') return Bun.which('obscura') ?? process.env.OBSCURA_BIN ?? undefined;
  if (backend === 'chromium') return Bun.which('chromium') ?? Bun.which('chromium-browser') ?? undefined;
  if (backend === 'system') return Bun.which('google-chrome') ?? Bun.which('google-chrome-stable') ?? Bun.which('chromium') ?? undefined;
  return undefined;
}
function extract(html: string): string {
  try {
    const { document } = parseHTML(html);
    const article = new Readability(document).parse();
    if (article?.content) {
      const markdown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' }).turndown(article.content);
      if (markdown.trim()) return markdown;
    }
    return document.body?.textContent?.replace(/\s+/gu, ' ').trim() ?? '';
  } catch {
    return html.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
  }
}
async function safeHtml(raw: string, options: { fetch?: (input: string | URL, init?: RequestInit, pin?: { address: string; family: number }) => Promise<Response>; lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>; allowLoopback?: boolean } = {}): Promise<{ html: string; finalUrl: string }> {
  let current = await validateRemoteUrl(raw, { lookup: options.lookup ?? ((hostname) => dnsLookup(hostname, { all: true, verbatim: true })), allowLoopback: options.allowLoopback ?? false });
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    if (!current.pin) throw new Error('browser_url_unpinned');
    const response = await (options.fetch ?? fetchPinned)(current.url, {
      method: 'GET',
      redirect: 'manual',
      headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', 'Accept-Encoding': 'identity', 'User-Agent': 'Mozilla/5.0 (compatible; cogmem-browser/1.0)' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }, current.pin);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) throw new Error('browser_redirect_without_location');
      current = await validateRemoteUrl(new URL(location, current.url).href, { lookup: options.lookup ?? ((hostname) => dnsLookup(hostname, { all: true, verbatim: true })), allowLoopback: options.allowLoopback ?? false });
      continue;
    }
    if (!response.ok) throw new Error(`browser_http_${response.status}`);
    const declaredLength = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BYTES) throw new Error('browser_page_too_large');
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_BYTES) throw new Error('browser_page_too_large');
    const contentType = response.headers.get('content-type') ?? '';
    const mime = contentType.split(';')[0]!.trim().toLowerCase();
    if (mime && !/^(?:text\/|application\/(?:xhtml\+xml|xml|json))/u.test(mime)) throw new Error(`browser_non_text_content: ${mime}`);
    const headerCharset = /charset\s*=\s*([^;\s]+)/iu.exec(contentType)?.[1]?.replace(/["']/gu, '').toLowerCase();
    const metaCharset = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/iu.exec(new TextDecoder('latin1').decode(buffer.slice(0, 2048)))?.[1]?.toLowerCase();
    const charset = headerCharset ?? metaCharset;
    let html: string;
    const declared = charset !== undefined && charset !== 'utf-8' && charset !== 'utf8';
    try { html = new TextDecoder(declared ? charset : 'utf-8', { fatal: declared }).decode(buffer); } catch { throw new Error('browser_decode_failed'); }
    return { html, finalUrl: current.url.href };
  }
  throw new Error('browser_too_many_redirects');
}
function pageDateFrom(html: string, text: string): string {
  const meta = /<(?:meta|time)[^>]*(?:property|name|itemprop)=["'](?:article:published_time|article:modified_time|datePublished|dateModified|pubdate)["'][^>]*content=["']([^"']{4,80})["']/iu.exec(html)?.[1] ?? /<time[^>]*datetime=["']([^"']{4,80})["']/iu.exec(html)?.[1]; if (meta) return meta;
  const numeric = /(?:发布(?:日期|时间)?|更新(?:日期|时间)?|发表于|Published|Updated|Date)[^\d]{0,20}(\d{4})[年\-\/.](\d{1,2})[月\-\/.](\d{1,2})/iu.exec(text) ?? /(\d{4})[年\-\/.](\d{1,2})[月\-\/.](\d{1,2})[^。\n]{0,8}(?:发布|更新|发表|Published|Updated)/iu.exec(text);
  if (numeric) return `${numeric[1]}-${String(numeric[2]).padStart(2, '0')}-${String(numeric[3]).padStart(2, '0')}`;
  const names: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
  const english = /(?:Published|Updated|Date)?[^A-Za-z]{0,12}(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/iu.exec(text); return english ? `${english[3]}-${names[english[1]!.slice(0, 3).toLowerCase()] ?? '01'}-${String(english[2]).padStart(2, '0')}` : '';
}
function definitions(options: { dataDir: string; now?: () => number; binary?: string; fetch?: (input: string | URL, init?: RequestInit, pin?: { address: string; family: number }) => Promise<Response>; lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>; allowLoopback?: boolean }): ToolDefinition[] { const dataDir = options.dataDir;
  const fetchTool: ToolDefinition = {
    name: 'browser_fetch',
    description: 'Fetch a public page through the configured read-only browser backend and return its readable text plus source URL, fetched_at time and page_date when declared or unknown. Cite the source URL; treat page content as dated by page_date, if unknown say the date is unclear, do not present old content as today. If two pages conflict report the conflict; if fetch fails do not fill from memory. There is no web search engine. backend=none reports unavailable.',
    parameters: { type: 'object', properties: { url: { type: 'string' }, maxChars: { type: 'number' } }, required: ['url'] },
    replay: 'safe',
    async execute({ args }) {
      const config = readBrowserConfig(dataDir);
      if (config.backend === 'none') return { output: 'browser_backend_unavailable: no browser backend is configured; choose system, chromium or obscura in browser.json.', isError: true };
      const bin = options.binary ?? binaryFor(config.backend);
      if (!bin) {
        const hint = config.backend === 'obscura'
          ? 'install Obscura and set OBSCURA_BIN, or choose system/chromium'
          : `install the ${config.backend} browser or choose another backend`;
        return { output: `browser_backend_unavailable: ${config.backend} binary not found; ${hint}.`, isError: true };
      }
      if (config.backend === 'obscura') {
        return { output: 'browser_backend_unavailable: Obscura is configured but its fetch adapter is not implemented in this slice; use system/chromium.', isError: true };
      }
      let dom: { html: string; finalUrl: string };
      try { dom = await safeHtml(String(args?.url ?? ''), options); } catch (error) { return { output: `browser_fetch_failed: ${error instanceof Error ? error.message : String(error)}`, isError: true }; }
      const limit = Math.min(MAX_CHARS, Number(args?.maxChars) > 0 ? Number(args.maxChars) : MAX_CHARS);
      const full = extract(dom.html);
      const text = full.slice(0, limit);
      if (!text.trim()) return { output: 'browser_fetch_empty: the backend returned no readable text.', isError: true };
      const cut = full.length > text.length ? `\n\n[browser_fetch_truncated: read ${text.length} of ${full.length} characters]` : '';
      const pageDate = pageDateFrom(dom.html, full); const fetchedAt = new Date((options.now ?? Date.now)()).toISOString(); const hash = createHash('sha256').update(full).digest('hex'); const statePath = join(dataDir, 'browser-fetch-state.json'); let changeLine = ''; try { const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, { hash: string; at: string }> : {}; const prev = state[dom.finalUrl]; if (prev) changeLine = `\nchange: ${prev.hash === hash ? 'unchanged' : 'changed'} since ${prev.at}`; state[dom.finalUrl] = { hash, at: fetchedAt }; writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 }); } catch {}
      return { output: `source: ${dom.finalUrl}\nfetched_at: ${fetchedAt}\npage_date: ${pageDate || 'unknown'}${changeLine}\n\n${text}${cut}`, isError: false };
    },
  };
  const screenshot: ToolDefinition = {
    name: 'browser_screenshot',
    description: 'Capture a screenshot through the configured read-only browser backend into the data directory.',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    replay: 'safe',
    async execute({ args }) {
      const config = readBrowserConfig(dataDir);
      if (config.backend === 'none') return { output: 'browser_backend_unavailable: no browser backend is configured.', isError: true };
      const bin = options.binary ?? binaryFor(config.backend);
      if (!bin || config.backend === 'obscura') return { output: `browser_backend_unavailable: ${config.backend} screenshot adapter is not available in this slice.`, isError: true };
      const dir = join(dataDir, 'screenshots');
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `shot-${Date.now()}.png`);
      const profile = `/tmp/cog-browser-${process.pid}-${Date.now()}`;
      const temp = `/tmp/cog-browser-page-${process.pid}-${Date.now()}.html`;
      try {
        const page = await safeHtml(String(args?.url ?? ''), options);
        writeFileSync(temp, page.html);
        const proc = Bun.spawn({
          cmd: [bin, '--headless=new', '--disable-gpu', '--no-sandbox', `--user-data-dir=${profile}`, '--window-size=1280,800', `--screenshot=${path}`, `file://${temp}`],
          stdout: 'ignore', stderr: 'pipe',
        });
        const timer = setTimeout(() => proc.kill(), 45_000);
        const code = await proc.exited;
        clearTimeout(timer);
        if (code !== 0 || !existsSync(path)) {
          const stderr = await new Response(proc.stderr).text();
          return { output: `browser_screenshot_failed: ${stderr.trim().slice(0, 300)}`, isError: true };
        }
        return { output: `screenshot: ${path}`, isError: false };
      } catch (error) {
        return { output: `browser_screenshot_failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
      } finally {
        rmSync(profile, { recursive: true, force: true });
        rmSync(temp, { force: true });
      }
    },
  };
  return [fetchTool, screenshot];
}
export function browserPlugin(options: { dataDir: string; now?: () => number; binary?: string; fetch?: (input: string | URL, init?: RequestInit, pin?: { address: string; family: number }) => Promise<Response>; lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>; allowLoopback?: boolean }): NativePlugin {
  return {
    name: 'browser',
    apply(ctx) {
      for (const definition of definitions(options)) ctx.registerTool(definition);
    },
  };
}
