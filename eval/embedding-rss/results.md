# Embedding worker RSS (#617)

Live: resident reached 1.79G in ~50 min, health endpoint dead. Reproduced: default ORT session options keep a grow-only CPU arena; a few batches of long texts grow it past 1.4G and it never returns.

Fix in `shell/src/embedding/worker.ts`: `session_options: { enableCpuMemArena: false, enableMemPattern: false }` on the pipeline, and each inference is capped at 4 texts.

## Measurement

From the repository root, against a data dir holding `Xenova/bge-base-zh-v1.5` (99MB, model files already present; no download):

```bash
bun eval/embedding-rss/run.ts <dataDir> 20 16
```

20 rounds × 16 texts × ~6000 chars each (tokenizer truncates to 512 tokens). Bun 1.3.11, aarch64.

| build | after warm | steady RSS | peak HWM |
|---|---|---|---|
| before (default session options, 30 rounds, same shape) | 299MB | 1429–1485MB (flat from round 3) | 1517MB |
| after | 297MB | 387–490MB | 608MB |

All embeddings valid in both runs (768 dims, non-zero).
