import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DAY_COUNT, dateForDay } from './corpus.ts';

const RUN_DIR = process.env.RUN_DIR || '/tmp/cog-long100-20261219';
const OUT_DIR = join(RUN_DIR, 'md');
const TRANSCRIPT = join(RUN_DIR, 'transcript.jsonl');
const BLOCK_DAYS = 10;
const baseUrl = (process.env.MG_BASE_URL ?? 'http://127.0.0.1:3425/v1').replace(/\/+$/u, '');
const modelName = process.env.COG_LONG_MODEL || 'auto/deepseek-v4.1-flash';
const apiKey = process.env.MG_API_KEY ?? 'magpie';

mkdirSync(OUT_DIR, { recursive: true });

interface TranscriptRow { day: number; date?: string; i: number; kind?: string; text: string; reply?: string }
interface CallStats { calls: number; failures: number; promptTokens: number; completionTokens: number; totalMs: number; responseModels: Record<string, number>; errors: string[] }

const stats: CallStats = { calls: 0, failures: 0, promptTokens: 0, completionTokens: 0, totalMs: 0, responseModels: {}, errors: [] };

async function callModel(system: string, user: string, maxTokens = 32000): Promise<string> {
  const started = performance.now();
  stats.calls += 1;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: modelName,
          temperature: 0.1,
          max_tokens: maxTokens,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        }),
      });
      if (!response.ok) throw new Error(`http_${response.status}: ${(await response.text()).slice(0, 160)}`);
      const body = await response.json() as {
        model?: string;
        choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const msg = body.choices?.[0]?.message;
      const text = (msg?.content ?? '').trim();
      if (body.model) stats.responseModels[body.model] = (stats.responseModels[body.model] ?? 0) + 1;
      stats.promptTokens += body.usage?.prompt_tokens ?? 0;
      stats.completionTokens += body.usage?.completion_tokens ?? 0;
      stats.totalMs += Math.round(performance.now() - started);
      if (!text) throw new Error(`empty_summary_content finish=${String(body.choices?.[0]?.message ?? '')}`);
      return text;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (stats.errors.length < 10) stats.errors.push(message.slice(0, 300));
      if (attempt === 2) { stats.failures += 1; return ''; }
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
  return '';
}

const SYSTEM = [
  '你用 Markdown 文件保存对主人程雨桐的长期记忆。',
  '输入是某 10 天里主人说过的话。请把这段时间值得长期记住的结论整理成简洁的 Markdown 要点：身份、偏好、人物、地点、承诺及完成/取消、更正（只保留最新值，并写明旧值被更正）、决定、重要事件。',
  '必须逐条保留所有带编号 MEMOxxx 的事实，连同编号、对象和对应的值（地点/颜色/价格/人物/日期/本子页码/主题/收礼人/夹着的东西），不得合并或省略编号。',
  '严格遵守主人说的“别记这个/不要记/别记”：绝不把被要求别记的内容写进文件，也不要复述其具体值。',
  '不要编造输入里没有的内容。只输出 Markdown 正文。',
].join('\n');

async function main() {
  const rows = existsSync(TRANSCRIPT)
    ? readFileSync(TRANSCRIPT, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as TranscriptRow)
    : [];
  const userRows = rows.filter((row) => row.kind !== 'command' && typeof row.text === 'string');
  const blocks = Math.ceil(DAY_COUNT / BLOCK_DAYS);
  const files: Array<{ block: number; fromDay: number; toDay: number; file: string; chars: number; promptTokens: number; completionTokens: number; ms: number; turns: number }> = [];
  let previousChars = 0;
  let previousPromptTokens = 0;
  let previousCompletionTokens = 0;
  let previousMs = 0;
  for (let block = 1; block <= blocks; block += 1) {
    const fromDay = (block - 1) * BLOCK_DAYS + 1;
    const toDay = Math.min(DAY_COUNT, block * BLOCK_DAYS);
    const turns = userRows.filter((row) => row.day >= fromDay && row.day <= toDay);
    if (turns.length === 0) continue;
    const input = [
      `时间：${dateForDay(fromDay)} 至 ${dateForDay(toDay)}（第 ${fromDay} 天到第 ${toDay} 天）`,
      `主人共说了 ${turns.length} 句话：`,
      ...turns.map((row) => `[第${row.day}天] ${row.text}`),
    ].join('\n');
    const started = performance.now();
    const before = { p: stats.promptTokens, c: stats.completionTokens };
    const text = await callModel(SYSTEM, input, 32000);
    const file = join(OUT_DIR, `memory-${String(fromDay).padStart(3, '0')}-${String(toDay).padStart(3, '0')}.md`);
    writeFileSync(file, `${text.trim()}\n`);
    const ms = Math.round(performance.now() - started);
    const promptTokens = stats.promptTokens - before.p;
    const completionTokens = stats.completionTokens - before.c;
    files.push({ block, fromDay, toDay, file, chars: text.length, promptTokens, completionTokens, ms, turns: turns.length });
    previousChars += text.length;
    previousPromptTokens += promptTokens;
    previousCompletionTokens += completionTokens;
    previousMs += ms;
    console.log(`[md] block=${block} days=${fromDay}-${toDay} turns=${turns.length} chars=${text.length} prompt=${promptTokens} completion=${completionTokens} ${ms}ms`);
  }
  const full = files.map((entry) => `# 记忆文件 ${String(entry.block).padStart(2, '0')}（第 ${entry.fromDay}-${entry.toDay} 天）\n\n${readFileSync(entry.file, 'utf8').trim()}`).join('\n\n');
  writeFileSync(join(OUT_DIR, 'MEMORY.md'), `${full}\n`);
  const maintenance = {
    model: modelName,
    baseUrl,
    blocks,
    blockDays: BLOCK_DAYS,
    files,
    totalChars: full.length,
    turnCount: userRows.length,
    stats: { ...stats, avgMs: stats.calls ? Math.round(stats.totalMs / stats.calls) : 0 },
  };
  writeFileSync(join(OUT_DIR, 'maintenance.json'), `${JSON.stringify(maintenance, null, 2)}\n`);
  if (files.length !== blocks || stats.failures > 0 || full.length === 0 || files.some((entry) => entry.chars === 0)) {
    console.error(`[md failed] files=${files.length}/${blocks} chars=${full.length} failures=${stats.failures} empty=${files.filter((entry) => entry.chars === 0).length}`);
    process.exitCode = 1;
  } else {
    console.log(`[md done] files=${files.length} chars=${full.length} tokens=${stats.promptTokens}/${stats.completionTokens} calls=${stats.calls} failures=${stats.failures}`);
  }
}

await main();
