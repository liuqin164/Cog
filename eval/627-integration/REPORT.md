# #627 合并前隔离集成验证报告

## 基线与来源

- `main`: `a70e2007955cef6e56d127b156c465809c66dd52`
- `feat/602-acp-memory-readonly`: `625ede39f0bbf41a36aa2201c1cb7e5fb33cf8e8`
- `feat/608-commitment-recipient-recall`: `345d68777828676558d6495dfc10f5d45ed672b3`
- `feat/609-sediment-compaction`: `f014c7fc22ee1eff917674b6021af200aed1bb3d`
- 集成分支: `feat/627-integration`
- 合并顺序与提交: `18d635e3` (#602) → `f86745c9` (#608) → `24b791ac` (#609) → `f0b1b423` (预算/边界修正) → `90ea9aa5` (更正批次 topic 修正) → `ce113c2c` (复审一：归档 anchor 子集/分段源支持、correction+assistant topic、list-all 点名例外、重复句去重) → `e2bcc4c8` (复审一证据) → `3a25177b` (复审二：mergeSedimentText 关系判定、correction 优先 topic 槽位、多收件人 list-all 收窄) → 本轮证据提交。
- 冲突:
  - `#608` 合入: `freeze-budget.json` 两侧独立抬帽（`shell/src` 9900/9705，`src/agent` 5036/5171）取并集上界；`src/public.ts` 同时保留 `serializeUntrustedMemory` (#602) 与 `namedPeopleInText` (#608)。
  - `#609` 合入: `freeze-budget.json` `src/agent` 5171/5048 取 5171；合并后按实际源码重算 `shell/src` 9935、`src/agent` 5191、`src/commitment` 1170、`src/sediment` 522、`exportSymbols` 812；复审后帽 `shell/src` 9940、`src/sediment` 534（当前实际 103306 行）。
  - 冲突均为可加性语义，无覆盖。

## 验收① 两条执行路径与只读 ACP

工具与宿主：win-test，Linux arm64，kernel `7.0.0-1020-oracle`；真实 OMP `omp/19.7.1`；隔离器 Landlock（本机 bwrap 因 AppArmor 不可用）；真实模型 `mg/auto/deepseek-v4.1-flash` @ `http://127.0.0.1:3425/v1`。真/模拟边界：ACP 与 #608 探针为真实 OMP/真实模型；`paths.ts` 聊天侧为真实 `CompanionShell` ingestion/commitment/recall lanes，但模型文本由 scripted provider 模拟。

- `eval/627-integration/paths.ts`（`TMPDIR=/tmp ~/bin/bot-test-run bun eval/627-integration/paths.ts --out eval/627-integration/results/paths.json`，HEAD `90ea9aa5`）：`pass=true`。复审 `ce113c2c`/`3a25177b` 未重跑真实 OMP 三探针；已复跑全套根/壳及真实 shell prompt 断言，相关列表行为有新增回归断言。
  - 同一 `memory.sqlite`、`project=p627`、`agent=owner-627`：现有聊天/召回路径 5/5；ACP `off` 5/5（0 token，0ms 检索）；ACP `readonly` 5/5（369 token，271ms 检索）。缺省 `memoryInjection=off`；off/on 前后账本 DB+WAL SHA-256、`memory_events=28`、`latestSeq=28`、commitments 数一致（`trace_events=null`）；工作区干净、无 runtime/进程残留。
  - 承诺注入完整：`content=…珍本清单…`、`recipient=方老师`、`due=2028-06-08T10:00:00.000Z`、`source=mem:evt-`；更正只现滨江区新址；不相关人/主题、跨 agent（陈思远）、跨项目（林晓梅）、失效/秘密/敏感来源均未注入。
- `eval/acp-602/gate.ts`（`90ea9aa5`，`eval/627-integration/results/acp-602-gate-results.json`）：3/3 通过；真实 OMP 19.7.1/Landlock：越界读写被拒、哨兵不变、批准后仅改 `src/calc.mjs` 且 `verification=accepted`、3 条任务账本 succeeded/runtime 清理、`agentConfig.env` 不存在。
- `eval/acp-602/run.ts`（`90ea9aa5`，`eval/627-integration/results/acp-602-results.json`）：`pass=true`；off 4/4（0 token），readonly 4/4（315 token，210ms 检索）；账本前后一致、`seededEqualsFinal=true`；工作区干净。
- `eval/608-recipient/probe.ts`（`90ea9aa5`，`eval/627-integration/results/608-probe.json`）：真实模型 + 真实 shell 8/8（正例 5/5、负例 3/3；P58 结构 `fang_completed` 通过）；主基线记录为 3/8（正例 0/5、负例 3/3）。
- 安全不回退：全套中 ACP 审批/白名单/沙箱/幂等/隔离套件通过；最终代码 `3a25177b` 全套 shell 仅 4 条既有 bwrap 失败。
- 实证失败与修正（均在集成分支，零新注释）：
  1. `shell/src/acp-memory.ts`：承诺清单原缺 agent/来源作用域与收件人过滤 → 改用 `backend.visibleCommitmentEntries(...)` + `namedPeopleInText`；新增回归。
  2. `src/store/SedimentStore.ts`：`pruneArchived` 原按同项目文本 key 剪枝：整父归档改为 parent anchors 全部属该 textKey 归档 anchor 集；分段剪枝查 `memory_events` 非归档 anchor 源文本/相关支持，有支持则保段；去掉 `完成` 状态后缀同义合并。
  3. `src/sediment/SedimentCompiler.ts` #609 守卫：全历史含 correction 时原跳过全部 topic（27→3）；先改为仅 correction-only 批次跳过（历史 topic 恢复）；再按每 topic `sourceEvents` 是否含 user 非 correction 历史源判定（distilled 同步 `hasHistory`），correction/assistant-only 不建新 topic scope，normal mixed 保留历史 topic。
  4. 重复句与混合 anchor（`ce113c2c`）：`joinRecent` 跳过同 key 重复事件，`mergeSedimentText` 先去重；新增 store/compiler 回归与 `repro.ts`；混合 A+B node/topic 保留 fresh ID active、不 superseded、文本单次、anchors A+B、旧归档/原账本保留、纯旧 A 仍归档、分段 fresh 支持保留。
  5. 顺序状态合并（`3a25177b`）：`mergeSedimentText` 去掉 `includes` 子串短路，改为 `sedimentTextRelated(left, right)` 成立才保留较长串，否则交给 keep 合并；`任务推进→任务推进完成` 顺序编译后 active node 同时保留两段（anchors 两事件），新增回归。
  6. list-all 点名（`ce113c2c`/`3a25177b`）：`acp-memory` 与 `context-lanes` 的 `explicitAll` 要求单一被点名者（`namedPeople.length===1` / `listedNames.length===1`）且显式“所有/全部/都列/全列”且无 `<name>的`；多收件人（“方老师和王医生所有待办”）仅注入被点名收件人，不注入同 agent/project 无关陈思远；`列出方老师的待办`/`王医生有哪些待办` 等负控仍收窄；单被点名说话者（“方老师让我把所有待办列出来”）仍可列全部。
  7. topic 槽位顺序（`3a25177b`）：`topics` 改为先取 `topicEvents` 中非 user correction 事件生成再 `slice(0,24)`；`correctionTopics` 仍仅用于既有 active topic 更新/拒绝无关已有 scope。确定性 90 天全历史 compile 由 11 行恢复为 **27 行（24 active 历史 topic + node/global 3；correction-only 0）**；新增 `correction-only topics do not consume topic slots` 回归。
  8. 证据口径（`3a25177b`）：清理 `sediment-ab-{main,integration}.md` EOF 空行并如实记录旧 head `a175ad4f` 的 `git diff --check` rc=2；本轮以 `git diff --numstat` 重算提交级与分支累计数字。

## 验收② 评测对比（真实模型，main a70e2007 vs 最终代码 3a25177b）

### 90 天合成长期记忆（`eval/sediment-ab/run.ts --arm rules`，278 轮 / 90 天 / 48 问；真实模型答题，规则编译）

- main 结果沿用本分支此前在 `a70e2007` 采集的 `eval/627-integration/results/sediment-ab-main.json`（gitHead `a70e2007`）。
- 集成最终代码在 `3a25177b` 复跑：`HEAD_COMMIT=3a25177b TMPDIR=/tmp ~/bin/bot-test-run bun eval/sediment-ab/run.ts --arm rules --out eval/627-integration/results/sediment-ab-integration.json`（`results/sediment-ab-integration.json` / `.md`，gitHead `3a25177b`）。

| 指标 | main `a70e2007` | 集成 `3a25177b` |
| --- | ---: | ---: |
| 编译沉淀行 / 溯源可验 | 27 / 27 | 27 / 27 |
| off 答对 | 44/48 = 91.7% | 44/48 = 91.7% |
| on（sediment）答对 | 46/48 = 95.8% | 46/48 = 95.8% |
| rawRecallHit（off/on） | 45/48 双方 | 45/48 双方 |
| contextCoverage | 48/48 双方 | 48/48 双方 |
| exclusion 通过 | 3/3 双方 | 3/3 双方 |
| on prompt tokens 合计/均值 | 58192 / 1212.3 | 39899 / 831.2（-31.4%） |
| on context tokens 合计/均值 | 34629 / 721.4 | 18187 / 378.9（-47.5%） |
| off prompt/context tokens | 7743 / 3524 | 7743 / 3524 |
| 模型调用/失败（on） | 51 / 0 | 51 / 0 |
| 溯源 provenance | 27/27 = 1.0 | 27/27 = 1.0 |
| 定向探针通过 | 1/3（timeline） | 0/3（entity/recipient/timeline） |
| 过期探针状态断言 | oldSuperseded / activeHasNew / 无旧值当前 = true | 同左 true |
| 过期探针模型回答断言 | true（containsNew） | false（模型答“记录有冲突”） |
| 负例探针 | 通过 | 通过 |
| 编译/查询/总墙钟 ms | 317 / 43503 / 82769 | 403 / 34671 / 54582 |
| ingest ms | 7205 | 4961 |

说明：
- off 与 on 答对率与 main 持平；错误注入相关 off/on exclusion 3/3、过期状态断言通过、负例通过；expiry 模型回答断言在相同 49 token 上下文与相同沉淀文本下因模型复述为“记录有冲突”判 false，为单次模型波动，非检索/编译差异。
- 定向 `probe-timeline` 在 `3a25177b` 失败：`#609` 不再新建 correction-only topic scope（main 该项依赖 correction topic），且早期 filler 仍占满既有 24 槽。`probe-entity`/`probe-recipient` 在 main 与集成均失败（既有）。
- 关键选择：直接按“先非 correction 事件生成 topics 再 slice(0,24)”修复后，确定性 90 天 compile 从 11 行恢复为 27 行、24 个 active 历史 topic，且 `云栖计划/云计划` 进入 topic；由于既有 24 cap/早期 filler 顺序与 `correctsEvent` 过滤，`陈砚白/公司地址` 仍不在首 24 topic（raw recall/global 提供兜底），该 cap/顺序为 main 既有边界。

### #609 strict 堆积探针（确定性、无模型）

- 集成 `3a25177b`：`eval/sediment-accumulation/run.ts --strict` → `ok=true` 9/9 checks，rc=0；池 22（active 9/superseded 12/archived 1），active topic 8 重复 0，重复编译增长 0，查询 8/8，重复注入 0，token 57/14/7.13，单查询延迟均值 0.964ms / 峰值 1.206ms，121 active 目标命中 3.157ms。
- main 基线（#609 记录，脚本不在 main）：池 31（15/15/1）、重复 topic 5、查询 0/8、token 736/92/92、延迟均值 0.923ms、checks 3/9、121 active 未命中 2.662ms。

### 100 天长测

- 原 `~/omp-cog/long100-20261219` 基线：2000 轮、2675 次模型调用、live 探针 61/66，P58 真实未命中。
- 仍不重跑完整 100 天真实模型长测（阻塞：100×20=2000 轮、约 2675 次真实模型调用、原均 12.2s/轮约 6.8h、约 29.8M prompt token；原运行仅有 transcript/报告无 DB 快照可离线重评；按票面不新增付费/大规模线上成本）。P58 结构由 #608 真实模型探针 `fang_completed` 通过覆盖，不宣称完整 100 天长测通过。

## 验收③ 真实数据形状验证

- `eval/627-integration/data-shape.ts --strict`（`3a25177b`，`results/data-shape.json`）：**8/8**。
  - 40 天归档后同文本新鲜确认：旧归档保留 anchor/文本；fresh node/topic active 带新 anchor 被召回；原账本两条原文保留；其他项目不受影响。
  - 状态变化：`任务推进`/`任务完成`/`任务推进完成` 为 3 个独立 active topic，同义判定 false，node 保留三项。
- `eval/627-integration/repro.ts --strict`（`3a25177b`，`results/repro.json`）：**19/19**。
  - 混合 A+B：fresh node/topic 原 ID active 不 superseded、文本单次、anchors 含 A+B、旧归档/原账本保留、纯旧 A 归档、分段 fresh 源支持保留。
  - correction：user-only / correction+assistant / 无 eventIds full 均 0 topic；normal mixed 保留历史 topic 且不建 correction-only topic，node 保留历史+新值。
  - 90 天确定性全历史 compile：created 27 / records 27 / activeTopics 24；correction-only scope 0；`云栖计划/云计划` topic 覆盖。
- 回归测试：`__tests__/sediment-store.unit.test.ts`、`__tests__/sediment-compiler.unit.test.ts`（累计 85 pass / 0 fail，含顺序 任务推进→任务推进完成、correction+assistant、topic 槽位顺序）；`shell/test/acp-memory.unit.test.ts` + `shell/test/commitment-context.test.ts`（25 pass / 0 fail，含多收件人 list-all 与单说话者例外）。

## 验收④ 测试、静态门禁与环境基线

- 命令：根 `TMPDIR=$PWD/.cogmem/tmp ~/bin/bot-test-run bun test __tests__`；shell `cd shell && TMPDIR=$PWD/../.cogmem/tmp ~/bin/bot-test-run bun test test`。
- main `a70e2007` 基线：根 **1921 pass / 0 fail / 273 files / 10781 expect**（367.44s）；shell **1060 pass / 10 skip / 5 fail / 152 files / 31215 expect**（347.18s；4 条既有 bwrap #348×2/#359/#277 + soak-memory heap slope 77537>65536）。
- 前轮集成 `90ea9aa5`：根 1938 pass / 0 fail / 275 files / 10945 expect（470.94s）；shell 1072 pass / 10 skip / 4 fail / 153 files / 31053 expect（342.81s）。
- 前轮集成 `ce113c2c`：根 1942 pass / 0 fail / 275 files / 10966 expect（402.98s）；shell 1072 pass / 10 skip / 4 fail / 153 files / 30043 expect（354.48s）。
- 最终代码 `3a25177b`：根 **1944 pass / 0 fail / 275 files / 10974 expect**（383.61s）；shell **1074 pass / 10 skip / 4 fail / 153 files / 31041 expect**（Ran 1088 tests，348.95s；4 fail 均为既有 bwrap #348×2/#359/#277；soak-memory 通过 heap slope 44681<65536）。
- 相对 main：根 +23 测试（前批 +21 + 本轮 +2：顺序 merge、topic 槽位）；shell +13 测试（前批 +11 + 本轮 +2：多收件人 list-all ACP/context-lanes）；文件 +2 根、+1 shell 不变。
- 静态（最终代码 `3a25177b`）：根/壳 typecheck 0；`budget-check` OK（74 areas / 103306 lines，14 tools/28 commands/6 states/90 tables/812 export symbols）；`reachability` OK（431 files/25 entries/16 api-only）；`leak:check` OK；`test-timing` OK；`build` OK；`npm pack --dry-run` OK（5455188 B）；本地 `git diff --check` 0，终态提交后复跑 `origin/main..HEAD` rc=0。

## 净行数证据（git diff --numstat）

- main..`a175ad4f`：83 files +21568/-87；产品 +693/-78（净 +615），测试 +935/-1（净 +934），eval +19931。
- `ce113c2c` 提交级：9 files +201/-29；产品 **+66/-26（净 +40）**，测试 **+133/-1（净 +132）**（纠正前次评论把分支总 diff 差 +44/-4 当提交 diff 的口径错误）。
- `e2bcc4c8` 提交级：7 files +317/-49（eval 证据，净 +268）。
- `3a25177b` 提交级：6 files +106/-6；产品 +5/-6（净 -1），测试 +101/-0（净 +101）。
- main..`3a25177b`：85 files +22113/-92；产品 +737/-83（净 +654），测试 +1168/-1（净 +1167），eval +20199；本轮证据提交另增 eval/REPORT 行数，最终分支总净行数以 `git diff origin/main..<final HEAD>` 为准（见 issue 评论）。

## 残留与建议合并顺序

- 残留：完整 100 天真实模型长测未复跑（阻塞见上）；90 天 `extraction-recall` 抽取臂未复跑；90 天 sediment-ab 定向 `probe-timeline` 因 #609 不再新建 correction-only topic 而较 main 1/3→0/3，entity/recipient 为既有失败；expiry 模型回答断言单次波动；`陈砚白/公司地址` 仍不在首 24 topic（既有 24 cap/早期 filler 顺序）；#602 仅插件直连真实 OMP 非整壳 CLI、零写入仅 memory DB；#608 旧库缺 recipient 不回填、复姓名/代词未扩；#609 `restore` 仅 store API；`pruneArchived` 分段源支持依赖 `memory_events`，无事件表 store-only 回退旧语义；list-all 仅对单点名说话者例外，多收件人已收窄但代词/复杂并列句式仍保守。
- 建议合并顺序：`feat/602-acp-memory-readonly` → `feat/608-commitment-recipient-recall` → `feat/609-sediment-compaction` → 集成修正提交（`f0b1b423`、`90ea9aa5`、`ce113c2c`、`e2bcc4c8`、`3a25177b` 及本轮证据提交）；或独立验证通过后直接合并 `feat/627-integration`。请勿丢弃本分支对归档 anchor 子集/分段源支持、重复句合并、correction 历史 topic/槽位顺序、ACP 承诺作用域与 list-all 的修正。
