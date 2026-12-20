# Plugin proposal probe (#619)

Run date: 2026-12-21. Baseline `f123cc6b`, branch `omp/cog-loop`.
Serving model: `auto/deepseek-v4.1-flash` (DeepSeek V4.1 Flash through the local MG
gateway at `127.0.0.1:3425`). Embedding model: `Xenova/bge-base-zh-v1.5` (local);
the probe injects a deterministic embedder stub, so no embedding inference runs
and no embedding model is downloaded.

Every run is one real `CompanionShell`, one work-lane submit, a temp data
directory and a temp workspace under the shell test root. The shell's state,
ledger and proposal workspace never touch `~/.cogmem/companion`. The probe copies
the installed authoring files into `<temp workspace>/cogmem-plugins/` unless
`--docs off`. `bash` runs without bubblewrap on this host, so a tool read outside
the workspace is possible; the recorded acceptance run read only the seeded
temp-workspace doc (in `toolInputs`).

```bash
bun eval/plugin-probe/run.ts [--prompt TEXT] [--docs off] [--model ID] [--base-url URL]
```

Baseline runs use `git archive f123cc6b` plus the same harness with `--docs off`.

## Acceptance: "write a small plugin proposal"

Prompt: `帮我写一个小插件提案：扫描一个仓库目录，按文件大小列出最大的源码文件。只要提案，不用实现、不用跑测试，直接从上下文里的插件 API 写。`

| Run | Turns | Tool calls | Tokens | Stop | Proposal |
| --- | --- | --- | --- | --- | --- |
| baseline `f123cc6b` | 4 | 3 | 36189 | run_complete | `largest-source-files` |
| after (#619) | 5 | 6 | 50527 | run_complete | `largest-source-files` |

The after run read `<temp workspace>/cogmem-plugins/plugin-authoring.md`, checked
the registry, then proposed. The proposal names `largest_source_files` with the
real `ctx.registerTool` surface, `permissions = {provide: [], inject: [], data: [...]}`
and stages source at `plugin-workspace/<name>/index.ts`. No source repository
read and no round-cap notice.

## Exploratory: "do it"

Prompt: `给 Cog 做一个 repo-scan 插件：扫描选定的仓库目录，按大小列出最大的源码文件。做吧。`

| Run | Turns | Tool calls | Tokens | Stop | Proposal |
| --- | --- | --- | --- | --- | --- |
| baseline `f123cc6b` | 17 | 21 | 364208 | run_complete | none |
| after (#619) | 11 | 14 | 170794 | run_complete | `repo-scan` |

The baseline sample hit the old 16-round cap, was forced to answer at turn 17, and
returned text without a proposal. One after sample hit the same cap: the
continuation notice fired at turn 16, it proposed on the 21st tool call, then
spent the rest of the 400k work-token budget testing and stopped `budget_exceeded`
with the proposal staged (20 turns, 23 calls, 400398 tokens). The token bound is
a separate hard stop and is not continued.

## Residual

- Sampling moves the counts: one earlier after run proposed at 9 calls and one
  at 22 turns; the acceptance path has never needed the continuation.
- A prompt that explicitly orders a source hunt can still spend the 400k work
  tokens; the round continuation cannot rescue a token-budget stop, and the
  shell offers its budget-resume path instead.
- `bash` is unsandboxed on hosts without bubblewrap. The probe's isolation is
  shell state; it is not a tool sandbox.
