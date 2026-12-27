# 百日合成长测（2026-12-19/20，找回件）

来源：`~/omp-cog/long100-20261219/`（原运行脚本、语料、日志与 `FINAL-REPORT.md`）。本目录保留
`corpus.ts`、`common.ts`、`harness.ts`、`evaluate.ts`、`md-baseline.ts`，仅把原脚本里指向
`/home/liuqin164/Cog/...` 的绝对 import 改为本仓库相对路径。

## 历史运行条件（原样记录）

- 代码：分支 `omp/cog-loop`，HEAD `b90a52a2`；当时 `main` 为 `ce959df5`（未动）。
- 语料与种子：100 个模拟日 `2028-06-01 → 2028-09-08`（`START_UTC=2028-06-01T00:30:00Z`，`Asia/Shanghai`），
  20 轮/日 = 2000 轮；固定 66 条探针、300 条编号埋点（`MEMO001`…`MEMO300`）；填充句种子
  `mulberry32(20280601 + day * 977)`；`/goal set` 在第 10 天。
- 隔离标识：`projectId=persona-long100`、`agentId=cog-long100`、`sessionId=persona-long100`。
- 进程与配置：按天用一个新 bun 进程重启（`driver.sh` 每日一块），`CompanionShell({ tick:false,
  embedding:true, now:()=>clock.now })`；`dream.runKernelNight=false`、`maxEpisodes=25`、
  `terminalEnabled=false`、`http.enabled=false`；`Xenova/bge-base-zh-v1.5` 本地 768 维。
- 模型：请求 `auto/deepseek-v4.1-flash` @ `http://127.0.0.1:3425/v1`，`temperature=0.1`；
  回答探针 `max_tokens=360`，md 摘要 `max_tokens=32000`。
- serving 分段（历史报告原话）：day1–57 请求 `opencode-go/deepseek-v4.1-flash`，该路由后被 Magpie
  关闭；派活方网关核验称实际 serving 为 `nvidia/z-ai/glm-5.3-flash`，但本目录无直接响应证据
  （重置前 provider stats 只记 `opencode-go/deepseek-v4.1-flash` 1389×200 / 252×429）。day58–100
  请求 `auto/deepseek-v4.1-flash`，实际 `group/auto-deepseek-v4-1-flash`（最终 provider stats
  1145/1145 200；transcript day58–100 共 1174 次调用，前 29 次在 stats 重置前）。
- 评分：`common.ts` 的 `evaluateAnswer`（`expectedAny`/`forbidden`/`stale`/`refusal`），
  `evaluate.ts` 的实时探针、66 探针 off/on/md 三臂、300 埋点 raw/context/sediment/md、
  沉淀 6 项检查（3 旧值 + 3 排除泄漏）与锚点可解析率。

## 历史基线（原样记录，未重跑）

| 项 | 数值 |
| --- | --- |
| live 轮次 / 错误 | 2000 / 0 |
| live 模型调用 / 墙钟 | 2675 次（FINAL-REPORT）；`run.log` 105 条 `[day]` 行按日去重（重复 58–62 取末行）wall 合计 25,535s≈7.09h（简单求和 27,914s≈7.75h），历史报告无统一墙钟字段；2675×均 12,244.1ms 累计调用延迟约 9.10h |
| 延迟 | 均 12244.1ms；p50 11028 / p95 25399 / min 35 / max 56489 |
| token/轮 | 15384.2（prompt 14880.3 / completion 503.9）；总 prompt 29,760,512 / completion 1,007,874 |
| live 探针 | 61/66 = 92.4%（拒答 8/8；P58 真未命中；P13/P16/P24 修复前历史，定向复测 HIT；P65 为 stale 误报） |
| 离线 A/B（66 探针，各 66 问） | off：召回 58/66、答对 56/66、prompt 581.7、context 450.5；on：60/66、58/66、2484.6、2147.0；md：64/66、61/66、12040.6、8767.0；模型调用 198，0 失败 |
| 300 埋点 | raw 精确 263/300；raw 文本 299/300；上下文 299/300；sediment 15/300；md 300/300；recall 均 757.4ms |
| 沉淀 | 编译 processed 3994 / created 4207 / superseded 2061 / dirty 0；active 2146；准确率 5/6（数量旧值残留 1）；active anchors 10978/10978，全部 anchors 340653/340653 可解析 |
| md 基线 | 18292 字符 / ~8759 tokens；10 块 10 次调用 0 失败 |

## 复现命令与当前阻塞

完整实时复跑（需要授权后另行排期；FINAL-REPORT 记 2675 次模型调用、29,760,512 prompt tokens；`run.log` 日 wall 去重约 7.09h，另含 md/eval 阶段；票面禁新增费用）：

```bash
ln -sfn ~/Cog/.cogmem/head-check/src/models /tmp/r6-data/models
TMPDIR="$PWD/.cogmem/tmp" COG_LONG_MODEL=auto/deepseek-v4.1-flash \
  RUN_DIR=/tmp/cog-long100-20261219 bun eval/memory-accuracy-baseline/long100/harness.ts
TMPDIR="$PWD/.cogmem/tmp" COG_LONG_MODEL=auto/deepseek-v4.1-flash \
  RUN_DIR=/tmp/cog-long100-20261219 bun eval/memory-accuracy-baseline/long100/md-baseline.ts
TMPDIR="$PWD/.cogmem/tmp" COG_LONG_MODEL=auto/deepseek-v4.1-flash \
  RUN_DIR=/tmp/cog-long100-20261219 bun eval/memory-accuracy-baseline/long100/evaluate.ts
```

本轮不运行完整实时复跑的原因：历史 `/tmp/cog-long100-20261219`（transcript、probes、daily-stats、
eval-results、md 文件与 DB）已不存在，原目录仅存脚本/日志/报告；无 DB 快照可离线重评。原运行
day1–57 serving 路由已关闭且后端身份无直接证据，与当前 `group/auto-deepseek-v4-1-flash` 不是同模型
条件；且成本为 2675 次调用 / 29,760,512 prompt tokens（FINAL-REPORT；当前网关价约 $5 量级），票面禁
新增费用。故历史 61/66 只作历史基线记录，本轮只提供当前 head 固定题集基线（scope gap，不能替代
100 天/2000 轮/66 探针百日真实模型评测），**不可与当前 head 数字比较，不据此计算提升**。
