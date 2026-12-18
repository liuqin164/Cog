import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { env, pipeline } from '@huggingface/transformers';
import { EVAL_START, buildTurns, QUERIES } from './corpus.ts';

interface Tensor {
  data: Float32Array;
  dims?: number[];
}
type Extract = (texts: string | string[], options?: { pooling?: 'mean' | 'cls'; normalize?: boolean }) => Promise<Tensor>;

const argv = process.argv.slice(2);
function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = argv.find((value) => value.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = argv.indexOf(`--${name}`);
  return index < 0 ? undefined : argv[index + 1];
}

const models = [
  { id: 'Xenova/bge-base-zh-v1.5', label: 'current' },
  { id: 'Xenova/bge-small-zh-v1.5', label: 'candidate-small' },
];
const queryPrefix = '为这个句子生成表示以用于检索相关文章：';
const repo = resolve(import.meta.dir, '../..');
const cacheDir = resolve(arg('cache-dir') ?? join(repo, '.cogmem', 'extraction-recall', 'models'));
const outFile = resolve(arg('out') ?? join(import.meta.dir, 'embedding-ab.json'));

function seedBaseModel(): void {
  const target = join(cacheDir, 'Xenova', 'bge-base-zh-v1.5');
  if (existsSync(join(target, 'onnx', 'model_quantized.onnx'))) return;
  const candidates = [
    join(repo, '.cogmem', 'head-check', 'src', 'models', 'Xenova', 'bge-base-zh-v1.5'),
    join(repo, '.cogmem', 'recall-wired', 'models', 'Xenova', 'bge-base-zh-v1.5'),
  ];
  const source = candidates.find((candidate) => existsSync(join(candidate, 'onnx', 'model_quantized.onnx')));
  if (!source) return;
  mkdirSync(join(cacheDir, 'Xenova'), { recursive: true });
  cpSync(source, target, { recursive: true });
}

function dirBytes(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    total += stat.isDirectory() ? dirBytes(path) : stat.size;
  }
  return total;
}

function cosine(left: Float32Array, right: Float32Array): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    dot += left[index]! * right[index]!;
    leftNorm += left[index]! * left[index]!;
    rightNorm += right[index]! * right[index]!;
  }
  return leftNorm > 0 && rightNorm > 0 ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
}

async function embedMany(extract: Extract, texts: string[]): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  const batch = 32;
  for (let start = 0; start < texts.length; start += batch) {
    const input = texts.slice(start, start + batch);
    const result = await extract(input, { pooling: 'mean', normalize: true });
    const rows = result.dims?.[0] ?? input.length;
    const dimensions = result.dims?.[1] ?? Math.floor(result.data.length / rows);
    for (let index = 0; index < rows; index += 1) out.push(result.data.slice(index * dimensions, (index + 1) * dimensions));
  }
  return out;
}

async function main(): Promise<void> {
  seedBaseModel();
  mkdirSync(cacheDir, { recursive: true });
  env.cacheDir = cacheDir;
  env.localModelPath = cacheDir;
  env.allowLocalModels = true;
  env.allowRemoteModels = true;
  env.useBrowserCache = false;

  const turns = buildTurns();
  const docs = turns.map((turn) => ({ id: turn.id, text: turn.text }));
  const indexById = new Map(docs.map((doc, index) => [doc.id, index]));
  const queries = QUERIES.filter((query) => query.category !== 'exclusion').map((query) => ({
    id: query.id,
    category: query.category,
    text: query.query,
    gold: query.goldTurnIds.map((id) => indexById.get(id)).filter((index): index is number => typeof index === 'number'),
  }));

  const results = [];
  for (const model of models) {
    const loadStarted = performance.now();
    let extract: Extract;
    try {
      extract = (await pipeline('feature-extraction', model.id, { dtype: 'q8' })) as unknown as Extract;
    } catch (error) {
      results.push({ ...model, error: error instanceof Error ? error.message : String(error) });
      continue;
    }
    const loadMs = Math.round(performance.now() - loadStarted);
    const embedStarted = performance.now();
    const docVectors = await embedMany(extract, docs.map((doc) => doc.text));
    const queryVectors = await embedMany(extract, queries.map((query) => queryPrefix + query.text));
    const embedMs = Math.round(performance.now() - embedStarted);
    const hits = { at1: 0, at8: 0 };
    const byCategory: Record<string, { n: number; at1: number; at8: number }> = {};
    for (const [queryIndex, query] of queries.entries()) {
      const vector = queryVectors[queryIndex]!;
      const ranked = docVectors
        .map((docVector, docIndex) => ({ docIndex, score: cosine(vector, docVector) }))
        .sort((left, right) => right.score - left.score || left.docIndex - right.docIndex);
      const rank = ranked.findIndex((entry) => query.gold.includes(entry.docIndex));
      const one = rank >= 0 && rank < 1 ? 1 : 0;
      const eight = rank >= 0 && rank < 8 ? 1 : 0;
      hits.at1 += one;
      hits.at8 += eight;
      const bucket = byCategory[query.category] ?? { n: 0, at1: 0, at8: 0 };
      bucket.n += 1;
      bucket.at1 += one;
      bucket.at8 += eight;
      byCategory[query.category] = bucket;
    }
    const modelDir = join(cacheDir, ...model.id.split('/'));
    results.push({
      ...model,
      dimensions: docVectors[0]?.length ?? 0,
      diskMb: Math.round(dirBytes(modelDir) / 1048576 * 10) / 10,
      loadMs,
      embedMs,
      n: queries.length,
      recall1: hits.at1 / queries.length,
      recall8: hits.at8 / queries.length,
      at1: hits.at1,
      at8: hits.at8,
      byCategory,
    });
  }
  const report = {
    at: new Date().toISOString(),
    corpus: { turns: docs.length, queries: queries.length, start: new Date(EVAL_START).toISOString() },
    queryPrefix,
    cacheDir,
    results,
  };
  writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
  const mdFile = outFile.replace(/\.json$/u, '.md');
  const lines = [
    '# Embedding 模型 A/B（只测不换）',
    '',
    `- 语料：${docs.length} 轮用户文本，${queries.length} 条非排除查询；query prefix：\`${queryPrefix}\``,
    `- cacheDir：\`${cacheDir}\``,
    '',
    '| 模型 | 状态 | 维度 | 磁盘 | loadMs | embedMs | Recall@1 | Recall@8 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...results.map((entry) => {
      if (entry.error) return `| ${entry.id} | 失败：${entry.error.slice(0, 60)} | - | - | - | - | - | - |`;
      return `| ${entry.id} | ${entry.label} | ${entry.dimensions} | ${entry.diskMb} MB | ${entry.loadMs} | ${entry.embedMs} | ${entry.at1}/${entry.n} (${(entry.recall1 * 100).toFixed(1)}%) | ${entry.at8}/${entry.n} (${(entry.recall8 * 100).toFixed(1)}%) |`;
    }),
    '',
    '结论：产品 embedding 保持当前模型不变，候选只做 A/B 记录。',
    '',
  ];
  writeFileSync(mdFile, `${lines.join('\n')}\n`);
  console.log(JSON.stringify(report, null, 2));
}

await main();
