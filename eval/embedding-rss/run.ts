#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { XenovaEmbeddingProvider } from '../../shell/src/embedding/xenova.ts';

const dataDir = process.argv[2];
const rounds = Number(process.argv[3] ?? 20);
const batch = Number(process.argv[4] ?? 16);
if (!dataDir) {
  console.error('usage: bun eval/embedding-rss/run.ts <dataDir> [rounds] [batch]');
  process.exit(2);
}
const rss = (): string => {
  const status = readFileSync('/proc/self/status', 'utf8');
  const mb = (key: string): string => (Number(status.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm'))?.[1]) / 1024).toFixed(0);
  return `rss=${mb('VmRSS')}MB hwm=${mb('VmHWM')}MB`;
};
const provider = new XenovaEmbeddingProvider(resolve(dataDir), (status) => {
  if (status.state !== 'active') console.log(status.state, status.detail ?? '');
});
await provider.warm();
console.log(`warm ${rss()}`);
const text = (n: number): string => '我们讨论了项目计划、记忆检索和长期承诺的细节，'.repeat(150) + n;
for (let round = 1; round <= rounds; round += 1) {
  const vectors = await provider.embedBatch(Array.from({ length: batch }, (_, i) => text(round * 1000 + i)));
  const valid = vectors.length === batch && vectors.every((vector) => vector.length === provider.dimensions && vector.some((value) => value !== 0));
  console.log(`round ${round} valid=${valid} ${rss()}`);
}
provider.dispose();
