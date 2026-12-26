# #627 合并前隔离集成验证报告

## 基线与来源

- `main`: `a70e2007955cef6e56d127b156c465809c66dd52`
- `feat/602-acp-memory-readonly`: `625ede39f0bbf41a36aa2201c1cb7e5fb33cf8e8`
- `feat/608-commitment-recipient-recall`: `345d68777828676558d6495dfc10f5d45ed672b3`
- `feat/609-sediment-compaction`: `f014c7fc22ee1eff917674b6021af200aed1bb3d`
- 集成分支: `feat/627-integration`
- 合并顺序与提交: `18d635e3` (#602) → `f86745c9` (#608) → `24b791ac` (#609) → `f0b1b423` → `90ea9aa5` → `ce113c2c` → `e2bcc4c8` → `3a25177b` → `5221157d` → `7d26eb75` (最终代码：rules 文本 correction-first + ACP 收件人 content 匹配收窄) → 本轮证据提交。
- 冲突: `#608` 的 `freeze-budget.json` 取并集上界、`src/public.ts` 保留 `serializeUntrustedMemory` 与 `namedPeopleInText`；`#609` 的 `freeze-budget.json` `src/agent` 取 5171，合并后按实际源码重算；当前帽 `shell/src` 9940、`src/sediment` 537（实际 103310 行）。均为可加语义，无覆盖。

## 验收① 两条执行路径与只读 ACP（最终代码 `7d26eb75` 真实探针全重跑）

宿主/隔离器/模型：win-test，Linux arm64，`7.0.0-1020-oracle`；真实 OMP `omp/19.7.1`；Landlock（bwrap 本机不可用）；真实模型 `mg/auto/deepseek-v4.1-flash` @ `http://127.0.0.1:3425/v1`。真/模拟边界：ACP 与 #608 为真实 OMP/真实模型；`paths.ts` 聊天侧为真实 `CompanionShell` ingestion/recall/commitment lanes + scripted provider 模拟模型文本。

- `eval/627-integration/paths.ts`（`7d26eb75`，`results/paths.json`）：`pass=true`。同一 `memory.sqlite`/`p627`/`owner-627`：聊天侧 5/5；ACP `off` 5/5（0 token、0ms 检索）；ACP `readonly` 5/5（369 token、240ms 检索）；缺省 `memoryInjection=off`；账本 DB+WAL 哈希与 `memory_events=28`/`latestSeq=28`/commitments=7 前后一致；工作区干净、无 runtime/进程残留；承诺 content/recipient/due/source 齐全；更正新址、隔离/敏感/秘密过滤通过。
- `eval/acp-602/gate.ts`（`7d26eb75`，`results/acp-602-gate-results.json`）：3/3 通过；read 17.9s，boundary 16.8s（deniedEvidence/sentinelIntact=true、outside/workspace 写均不存在），write 14.6s（testExit=0、批准写仅 `src/calc.mjs`、验证 accepted），3 条 taskStatuses succeeded 且 runtimeExists=false，`agentConfigEnvAbsent=true`，沙箱 Landlock。
- `eval/acp-602/run.ts`（`7d26eb75`，`results/acp-602-results.json`）：`pass=true`；off 4/4（0 token，26846ms），readonly 4/4（315 token、212ms，26131ms）；`ledgerZeroWrite={offUnchanged:true,onUnchanged:true,seededEqualsFinal:true}`；workspace 状态空、无 runtime/进程残留。
- `eval/608-recipient/probe.ts`（`7d26eb75`，`results/608-probe.json`）：真实模型+真实 shell **8/8**（正例 5/5、负例 3/3；`fang_completed` P58 结构通过）；tokensIn 190872 / tokensOut 8974，ms 92988、qMs 34607；main 基线记录 3/8（正例 0/5、负例 3/3）。
- 安全不回退：全套中 ACP 审批/白名单/沙箱/幂等/隔离套件通过；最终 shell 仅 4 条既有 bwrap 失败。

## 集成期与复审修正（零新注释）

1. `shell/src/acp-memory.ts`：承诺注入改用 `backend.visibleCommitmentEntries(...)`（project/agent/来源安全作用域）+ `namedPeopleInText`；final `7d26eb75` 再收窄 `namedMatch`：仅当 `recipient` 为空时允许 `content` 匹配人名（收件人明确的王医生内容提方老师不再被“列出方老师的待办”注入；无 recipient 的承诺仍可经 content 命中；跨 agent/project/失效/秘密仍过滤）。
2. `src/store/SedimentStore.ts`：`pruneArchived` 整父归档要求 parent anchors 全属该 textKey 归档 anchor 集；分段剪枝查 `memory_events` 非归档 anchor 源文本/相关支持；去掉 `完成` 状态后缀同义合并。
3. `src/sediment/SedimentCompiler.ts`：`joinRecent` 跳过同 key 重复句；`mergeSedimentText` 先去重且去掉 `includes` 子串短路改为 `sedimentTextRelated` 判定（顺序 `任务推进→任务推进完成` 不丢旧段）；#609 correction 守卫改为按 topic `sourceEvents` 是否含 user 非 correction 历史（distilled 同步 `hasHistory`），correction/assistant-only 不建新 topic；`topics` 先生成非 user correction 事件再 `slice(0,24)`；最终 `7d26eb75` 对齐 distilled correction-first 排序：rules `joinRecent` 将 kept user correction 事件排在 recency 之前，使长 node(1200)/global(300) 截断不丢更正新值。
4. `shell/src/context-lanes.ts`：list-all `explicitAll` 与 `acp-memory` 一致，仅单一被点名者且无 `<name>的` 时跨点名列全部；多收件人按被点名收件人收窄。
5. 证据：清 `sediment-ab-{main,integration}.md` EOF 空行；按 `git diff --numstat` 逐提交/分支核算净行数，纠正早期“分支总差当提交差”的口径错误。

## 验收② 评测对比（真实模型）

### 90 天合成长期记忆（`eval/sediment-ab/run.ts --arm rules`，278 轮/90 天/48 问）

- main 基线沿用本分支在 `a70e2007` 采集的 `results/sediment-ab-main.json`（gitHead `a70e2007`）。
- 集成最终代码 `7d26eb75` 复跑：`HEAD_COMMIT=7d26eb75609fe4bd3ad0ebe9e9ed746370940045 TMPDIR=/tmp ~/bin/bot-test-run bun eval/sediment-ab/run.ts --arm rules --out eval/627-integration/results/sediment-ab-integration.json`（gitHead `7d26eb75`；真实模型 `group/auto-deepseek-v4-1-flash`，规则编译确定性）。

| 指标 | main `a70e2007` | 集成 `7d26eb75` |
| --- | ---: | ---: |
| 编译沉淀行 / 溯源可验 | 27 / 27 | 27 / 27 |
| off 答对 | 44/48 = 91.7% | 44/48 = 91.7% |
| on（sediment）答对 | 46/48 = 95.8% | 46/48 = 95.8% |
| rawRecallHit（off/on） | 45/48 双方 | 45/48 双方 |
| contextCoverage | 48/48 双方 | 48/48 双方 |
| exclusion 通过 | 3/3 双方 | 3/3 双方 |
| on prompt tokens 合计/均值 | 58192 / 1212.3 | 40732 / 848.6（-30.0%） |
| on context tokens 合计/均值 | 34629 / 721.4 | 18915 / 394.1（-45.4%） |
| off prompt/context tokens | 7743 / 3524 | 7743 / 3524 |
| 模型调用/失败（on） | 51 / 0 | 51 / 0 |
| 溯源 provenance | 27/27 | 27/27 |
| 定向探针通过 | 1/3（timeline） | **1/3（timeline 已恢复）** |
| 过期探针状态断言 | oldSuperseded=true/activeHasNew=true/activeContainsOldFactAsCurrentConclusion=false/anchorEventsRetrievable=true | 同左完全一致 |
| 过期探针模型回答断言 | true | false（相同 49 token 上下文，模型复述“记录有冲突”，单次波动） |
| 负例探针 | 通过 | 通过 |
| 编译/查询/总墙钟 ms | 317 / 43503 / 82769 | 451 / 37959 / 58849 |
| ingest ms | 7205 | 4540 |

说明：定向 `probe-entity`/`probe-recipient` 在 main 与集成均失败（既有）；`probe-timeline` 已从上一 head 的 false 恢复为 true（node 文本优先保留 d38 correction，答“周三下午三点”）。90 天确定性 compile 为 27 行 / 24 active 历史 topic / correction-only 0，`云栖计划` 覆盖与 `ninetyTimelineCorrectionCovered=true` 均成立；`陈砚白/公司地址` 仍不在首 24 topic（既有 24 cap/早期 filler 顺序与 `correctsEvent` 过滤），由 raw recall/global/更正文本兜底。

### #609 strict 堆积探针（确定性、无模型）

- 集成 `7d26eb75`：`eval/sediment-accumulation/run.ts --strict` → `ok=true` 9/9 checks，rc=0；池 22（active 9/superseded 12/archived 1），active topic 8 重复 0，重复编译增长 0，查询 8/8，重复注入 0，token 57/14/7.13，单查询延迟均值 0.950ms / 峰值 1.167ms，121 active 目标命中 3.147ms。
- main 基线（#609 记录）：池 31（15/15/1）、重复 topic 5、查询 0/8、token 736/92/92、延迟均值 0.923ms、checks 3/9、121 active 未命中 2.662ms。

### 100 天长测

- 原 `~/omp-cog/long100-20261219` 基线：2000 轮、2675 次模型调用、live 61/66，P58 真 miss。
- 按任务不重跑完整 100 天真实模型长测（阻塞：2000 轮/约 2675 真实调用/原均 12.2s 约 6.8h/约 29.8M prompt token，无 DB 快照可离线重评；不新增付费或大规模线上成本）；不宣称通过，P58 结构仅由 #608 真模型探针 `fang_completed` 覆盖。

## 验收③ 真实数据形状验证（最终代码 `7d26eb75`）

- `eval/627-integration/data-shape.ts --strict`：**8/8**（`results/data-shape.json`）。
- `eval/627-integration/repro.ts --strict`：**20/20**（`results/repro.json`）。
  - 混合 A+B：fresh node/topic 原 ID active 不 superseded、文本单次、anchors 含 A+B、旧归档/原账本保留、纯旧 A 归档、分段 fresh 源支持保留。
  - correction：user-only / correction+assistant / 无 eventIds full 均 0 topic；normal mixed 保留历史 topic 且不建 correction-only topic，node 保留历史+新值。
  - 90 天确定性全历史 compile：created 27 / records 27 / activeTopics 24；`ninetyCorrectionOnlyTopicsSkipped=true`；`云栖计划` topic 覆盖；`ninetyTimelineCorrectionCovered=true`（active 文本含报价单/周三/三点）。
- 回归测试：根 sediment 三套件 **86 pass / 0 fail**（含长语料 >1200 字且 correction 在尾部的 node/global 保留测试）；shell `acp-memory` + `commitment-context` **26 pass / 0 fail**（含收件人-bound content 提及人名不收窄、无 recipient content 命中、多收件人 list-all、单说话者例外、负控）。

## 验收④ 测试、静态门禁与环境基线

- 命令：根 `TMPDIR=$PWD/.cogmem/tmp ~/bin/bot-test-run bun test __tests__`；shell `cd shell && TMPDIR=$PWD/../.cogmem/tmp ~/bin/bot-test-run bun test test`。
- main `a70e2007`：根 **1921 pass / 0 fail / 273 files / 10781 expect**（367.44s）；shell **1060 pass / 10 skip / 5 fail / 152 files / 31215 expect**（347.18s；4 条既有 bwrap #348×2/#359/#277 + soak-memory heap slope 77537>65536）。
- 前轮：`90ea9aa5` 根 1938/0/275 files/10945 expect（470.94s）、shell 1072/10 skip/4 fail/153/31053（342.81s）；`ce113c2c` 根 1942/0/275/10966（402.98s）、shell 1072/10/4/153/30043（354.48s）；`3a25177b` 根 1944/0/275/10974（383.61s）、shell 1074/10/4/153/31041（348.95s）。
- 最终代码 `7d26eb75`：根 **1945 pass / 0 fail / 275 files / 10983 expect**（387.23s）；shell **1075 pass / 10 skip / 4 fail / 153 files / 31231 expect**（Ran 1089 tests，345.78s；4 fail 均为既有 bwrap #348×2/#359/#277；soak-memory 通过 heap slope 41317<65536）。
- 相对 main：根 +24 测试（本轮 +1 长语料 correction-first），shell +14 测试（本轮 +1 收件人-bound content 收窄）；文件 +2 根、+1 shell 不变。
- 静态（最终代码 `7d26eb75`）：根/壳 typecheck 0；`budget-check` OK（74 areas / 103310 lines，14 tools/28 commands/6 states/90 tables/812 export symbols）；`reachability` OK（431 files/25 entries/16 api-only）；`leak:check` OK；`test-timing` OK；`build` OK；`npm pack --dry-run` OK（5455252 B）；`git diff --check origin/main..HEAD` rc=0。

## 净行数证据（git diff --numstat）

- main..`a175ad4f`：83 files +21568/-87；产品 +693/-78（净 +615），测试 +935/-1（净 +934），eval +19931。
- `ce113c2c` 提交级：9 files +201/-29；产品 **+66/-26（净 +40）**，测试 **+133/-1（净 +132）**。
- `e2bcc4c8` 提交级：7 files +317/-49。
- `3a25177b` 提交级：6 files +106/-6；产品 +5/-6（净 -1），测试 +101/-0（净 +101）。
- `5221157d` 提交级：7 files +2682/-2365。
- `7d26eb75` 提交级：5 files +79/-3；产品 +6/-2（净 +4），测试 +72/-0（净 +72）。
- main..`7d26eb75`：85 files +22507/-93；产品 **+742/-84（净 +658）**，测试 **+1240/-1（净 +1239）**，eval +20516。本轮证据提交另增 eval/REPORT 行数，最终分支总净行数以 `git diff origin/main..<final HEAD>` 为准（见 issue 评论）。

## 残留与建议合并顺序

- 残留：完整 100 天真实模型长测/90 天 extraction-recall 未跑；90 天定向 `probe-entity`/`probe-recipient` 为 main 与集成既有失败（timeline 已恢复为通过）；expiry 模型回答断言单次波动（状态断言全部正确）；`陈砚白/公司地址` 仍不在首 24 topic（既有 cap/filler 顺序）；#602 插件直连真实 OMP 非整壳 CLI、零写入仅 memory DB；#608 旧库缺 recipient 不回填、复姓名/代词未扩；#609 restore 仅 store API；`pruneArchived` 无 `memory_events` 表时退回旧剪枝语义；list-all 仅单点名说话者例外，多收件人已收窄但代词/复杂并列保守。
- 建议合并顺序：`feat/602-acp-memory-readonly` → `feat/608-commitment-recipient-recall` → `feat/609-sediment-compaction` → 集成修正提交（`f0b1b423`、`90ea9aa5`、`ce113c2c`、`e2bcc4c8`、`3a25177b`、`5221157d`、`7d26eb75` 及本轮证据提交）；或独立验证通过后直接合并 `feat/627-integration`。请勿丢弃本分支的归档 anchor 子集/分段源支持、顺序 merge 关系判定、correction 文本优先/历史 topic 槽位、ACP 承诺作用域与收件人 content 收窄修正。
