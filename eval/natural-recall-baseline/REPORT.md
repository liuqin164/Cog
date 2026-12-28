# 自然回忆基线报告（#638，v1 原始指标 + v2 校正口径）

- 基线 `main`：`4007f04f4f17845eecd7f9ac45ff5debe98f7a18`
- 执行时主线 SHA：`4007f04f4f17845eecd7f9ac45ff5debe98f7a18`（`git ls-remote origin refs/heads/main`）
- 本轮校正运行 HEAD（工作树基线提交）：`ddc9feba342115285169fb58c74b97e1e08613c8`；分支 `feat/638-natural-recall-baseline`（不合并 main）；最终提交 HEAD 与精确 CI 见 issue #638 评论及 worker_done。
- 范围：仅评测，纯合成数据，未改产品逻辑、模型、阈值、图或真值；未读取真实个人账本；未运行付费百日；未调用真实模型；无新费用。
- 虚拟时钟：`2026-12-28 19:00 JST`（`Asia/Tokyo`）；固定 seed `638`。
- 语料口径仍为 `natural-recall-baseline.v1`（未改 ground truth）：总 sha256 `e7c399195926d390bba2295d8932ede324dd6b127548481d03038cbad27df82d`；开发集 `907c480e732bd80f1478f2e4b999cc3c2f4b9d7b83ba59620b28464b2564210d`；公共回归保留集 `3415a37576a2dc94079870b7e9e169d268950427891b8b8808d11d94b7157eaa`。
- 校正评分口径：`natural-recall-baseline.scoring.v2`（2026-12-28 冻结核对）。
- 资源预算（冻结）：全开发集恰好 84 次 hook（14 题×3 臂×k=3/8）+ 42 次真实 shell（14 题×3 臂）；`realModelCalls=0`、`networkCalls=0`、付费 0、embedding 关闭；实测 met=true。
- 运行环境：bun `1.3.11` / linux-arm64；`ModelRegistry.defaults()`（`rule_only`）+ 本地请求记录 provider；回答命中全部留空 `null`（无真实回答）。
- 复跑命令（不变）：

```bash
TMPDIR="$PWD/.cogmem/tmp" MAIN_SHA_AT_EXECUTION=$(git ls-remote origin refs/heads/main | cut -f1) bun eval/natural-recall-baseline/run.ts
```

完整结果与逐例证据 ID：`eval/natural-recall-baseline/results.json`；表格版 `results.md`；口径说明 `README.md`。原始 v1 结果保留在提交 `ddc9feba` 的 `eval/natural-recall-baseline/results.{json,md}` 与下方第 1 节。

## 1. 原始 v1 指标（保留，commit `ddc9feba`）

- 主基线（hook selective k=3，n=14）：`evidenceComplete=1/14`（唯一 1 例是无关静默负例被当作完整）、`missedRecall=7/14`、`attributionMisjudgment=10/14`、`unrelatedInjected=8/14`；selective/immediate/atlas 三臂及 k=3/8 最终证据相同（Atlas 重建 46 文档/52 facet 边，仍 `raw_ledger_fallback`）。
- v1 失败层：write 0、candidate 3、same_turn_dedup 4、budget 0、first_input 6（共 13 个失败题）。
- v1 shell（selective）：`evidenceComplete=1/14`、`missedRecall=7/14`、`attributionMisjudgment=10/14`、`unrelatedInjected=7/14`；首请求均值 6267.6 tokens，实际装配 used 694–929 / target 1411。
- v1 逐题型表与反例表见 `ddc9feba:eval/natural-recall-baseline/REPORT.md` / `results.md`。

## 2. v1 → v2 校正口径差异

- v1 把无关静默负例计入 `evidenceComplete`（1/14），且正例 `evidenceComplete` 忽略 `mustExclude` / `mustNotMisattribute`；v2 将 `evidenceComplete` 限定为正例最小证据完整（13 个正例），新增 `behaviourSatisfied` 表示“完整期望行为满足”（正例：证据完整且无无关注入、无误归属；负例：静默无注入）。
- v1 `wrongSenderTokens` 是全文本包含检查，会把正确标注来源的其他发送方共享证据误判为归属错误；v2 改为按 recall-context 证据块检查，绑定原始事件 anchor、发送方角色标签、事件日期（要求日期时）；正确标注来源的共享证据进入 `allowedSharedTokens`，不是误归属。
- v2 评分口径明确：只有原始存储事件文本 + 对应 anchorEvent + 发送方标签 + 要求时的日期同处一个证据块才算证据完整；仅 anchor ID 或相似词不算。基线中没有正确标注来源的共享证据（`allowedSharedTokens` 全为 0），所以归属误判数不变。
- v1 把 `same_turn_dedup` / `candidate` 当作既定原因；v2 明确标注确定性：`write`、`first_input` 为 observed；`candidate`、`same_turn_dedup` 因 recall trace 不暴露去重前候选池，标为 `inferred` 并给出依据；`budget` 使用 assembly decisionTrace（`budget_exceeded`/`browseIds`，browseIds 命中才 observed，否则 inferred）；无法观察的前装配损失标为 `assembly_stage_uncertain`。shell 路径复用现有 `recall.result` trace `selectedIds` 与装配 lane，42/42 次 trace state 均 `found`。
- 评分器正反例（`--scorer-check`，每次运行自动执行）：6/6 通过——完整证据+无关注入/误归属不算完整行为通过；正确标注来源的共享证据不被误罚；缺发送方/日期不算证据完整；负例静默行为与证据完整分开。

## 3. v2 校正后可比基线（同一环境、同一语料/seed、无产品改动）

- 主基线（hook selective k=3，n=14，正例 13）：`evidenceComplete=0/13`（0%）；`behaviourSatisfied=1/14`（7.1%，仅无关静默）；`missedRecall=7/14`；`attributionMisjudgment=10/14`；`unrelatedInjected=8/14`；`allowedSharedTokens=0`。
- 三臂/k 结果不变：selective / immediate / 重建 Atlas 以及 k=3/8 的上述比率与最终证据相同。
- 真实 shell（selective，n=14）：`evidenceComplete=0/13`、`behaviourSatisfied=1/14`、`missedRecall=7/14`、`attributionMisjudgment=10/14`、`unrelatedInjected=7/14`；42/42 次 `recall.result` trace 为 `found`；每个 case 首请求仅 1 次本地记录 provider 调用（无真实模型），14 工具，首请求均值 6267.6 tokens；实际装配 used 694–929 / target 1411（6000 减工具与 2000 预留，含 694 pinned）。
- 资源：hook（三臂共 84 次）延迟 p50 `95.2 ms` / p95 `153.2 ms`，首输入均值 `157.5 tokens`（k=3 平均 150.4，k=8 平均 164.6）；shell（三臂共 42 次）延迟 p50 `151.7 ms` / p95 `188.1 ms`；networkCalls=0、realModelCalls=0。

### v2 逐题型（hook，selective，k=3）

| 题型 | n | 正例数 | 证据完整（正例） | 行为满足 | 归属误判 | 无关注入 | 漏召回 | tokens 均 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| approximate-time | 1 | 1 | 0 | 0 | 1 | 0 | 1 | 128 |
| cross-language | 2 | 2 | 0 | 0 | 0 | 1 | 2 | 64.5 |
| file-handoff | 1 | 1 | 0 | 0 | 1 | 1 | 0 | 185 |
| implicit-clue | 2 | 2 | 0 | 0 | 2 | 2 | 1 | 219 |
| implicit-continuation | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 14 |
| location-change | 1 | 1 | 0 | 0 | 1 | 1 | 0 | 167 |
| project-resume | 1 | 1 | 0 | 0 | 1 | 0 | 0 | 171 |
| same-day-distractor | 1 | 1 | 0 | 0 | 1 | 1 | 1 | 191 |
| sender-direction | 2 | 2 | 0 | 0 | 2 | 2 | 1 | 262 |
| sender-misattribution | 1 | 1 | 0 | 0 | 1 | 0 | 0 | 150 |
| unrelated-silence | 1 | 0 | 不适用 | 1 | 0 | 0 | 0 | 8 |

## 4. 反例复现（v2 口径）

| 反例 | 观察 |
| --- | --- |
| BirchDock / ElmHarbor 名称互换（单轮 180 天、遮蔽随机 ID） | 三臂 k=3/8 均 `distinguishable=false`，两个名字均不在首输入；只送达无名字的助手用途说明；第一损失层 `same_turn_dedup`（inferred） |
| 发送方向（公共表 420/180/178/30 天） | 「我给你发过」与「你给我发过」记忆块完全相同（sha256 `c557b135…320b`）；用户问缺 BirchDock 原话且 PineMaple 无来源标注 → 误归属；助手问有 PineMaple 原话但缺发送方/日期；交换历史发送人后改变提问方向记忆块仍不变（`false/false`），首输入无角色标签 |
| 仅助手分享（PineMaple） | 用户声称自己发过时，首输入出现 PineMaple 且无发送方标签 → 误归属；正确行为应标明助手发送或纠正前提 |
| 整段经历证据缺口 | 公共表两问缺用户原话/日期/发送方并混入 SilverBay（Q1 还混入未标注 PineMaple）；文件交接命中预算表原话但缺发送方并混入设计稿位置；项目续接「那套方案现在可以试了」trace selectedIds 为空（candidate inferred） |
| 同日相邻无关链接 | 目标同轮去重丢用户原话（inferred）；同天相邻烘焙工具链接的助手说明被注入（`烤箱`）；unrelatedInjected=true |
| 实际 217 天 | 近似「半年前」命中无名字的助手说明，用户原话 GlacierNote 缺失，日期/发送方缺失；第一损失层 `same_turn_dedup`（inferred） |
| 仅隐含线索 | 公共表丢 BirchDock 原话并混入 RedCliff/SilverBay；文件隐含线索命中预算表但混入设计稿；跨语言中英双向均未命中原话（英文→中文命中另一条英文记忆 `Ops/Handoffs`） |
| 三臂（selective/immediate/Atlas） | 最终证据完全一致；Atlas 重建 46 文档/52 facet 边但仍是 `raw_ledger_fallback` |

## 5. 失败清单（按损失环节，v2，hook selective k=3）

- **write（0，observed）**：所有目标事件均已写入；selective 与 immediate 均 compile。
- **candidate（3，inferred）**：`q-project-resume`、`q-xl-en-over-zh`、`q-xl-zh-over-en`（recall 输出缺失目标，去重前候选池未暴露，故标 inferred）。
- **same_turn_dedup（4，inferred）**：`q-half-year-user`、`q-implicit-clue`、`q-same-day`、`q-217`（目标缺失且同轮 sibling 在 recall 输出，去重前候选池未暴露，故标 inferred）。
- **budget（0）**：assembly decisionTrace 无 recall lane 预算裁剪；shell 也未触发。
- **assembly_stage_uncertain（0）**：无。
- **first_input（6，observed）**：`q-half-year-assistant`（缺 sender/date、混 SilverBay）；`q-assistant-only-user-claim`（PineMaple 无来源标注）；`q-file-explicit` / `q-file-implicit`（缺 sender、混设计稿）；`q-location-current`（缺 sender、混旧地点竹溪店）；`q-project-shelved`（缺 sender）。
- **answer（未测）**：无真实模型，不记回答命中/误答。

逐题事件 ID、每项 lossLayer/certainty/basis 与 recall trace 见 `results.json`（`hook.primaryRuns`、`hook.failures`、`shell.runs[*].recallTrace`）与 `results.md`。

## 6. 保留集表述（校正）

- 现有 held-out families（`travel-booking`、`device-config`、`subscription-cancel`、`project-note`）的 ground truth 与固定 seed 都在公开 `corpus.ts` 中，因此它们是**未运行的公共回归集，不是独立盲测**；本次未运行（`evaluated=false`），未改分数，未删除语料。
- 最终候选冻结前，由独立评审另行持有真正未公开的经历族与 ground truth（不在本仓库、实现 worker 不可提前看到），那才是独立盲保留集。
- 现有 `--held-out` 仅用于运行上述公共回归集。

## 7. 验证

- 评分器正反例（`--scorer-check`）：6/6 通过（full evidence + interference 不算 full behavior、correct provenance 不被误罚、missing sender/date 不算 evidence complete、silence behavior 分离、silence leak 失败）。
- 根全套（`~/bin/bot-test-run bun test __tests__`，PATH 含 `~/.bun/bin`）：1988 pass / 0 fail / 279 files / 11399 expect（402.94s）。
- Shell 全套（`~/bin/bot-test-run bun test test`）：1122 pass / 2 skip / 0 fail / 155 files / 31547 expect（362.51s）；本轮无失败，bwrap 已知基线问题未触发。
- 静态/门禁：根 typecheck 0、shell typecheck 0、build 0、reachability OK、test-timing OK、budget-check OK（105363 行/14 tools/28 commands/6 states/90 tables/813 exports）、`leak:check` clean；无 bun/observatory/bwrap/transient unit 残留。
- 净行数：见提交记录（仅 `eval/natural-recall-baseline/`，产品/测试代码 0 行改动）。
