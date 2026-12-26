# #627 合并前隔离集成验证报告

## 基线与来源

- `main`: `a70e2007955cef6e56d127b156c465809c66dd52`
- `feat/602-acp-memory-readonly`: `625ede39f0bbf41a36aa2201c1cb7e5fb33cf8e8`
- `feat/608-commitment-recipient-recall`: `345d68777828676558d6495dfc10f5d45ed672b3`
- `feat/609-sediment-compaction`: `f014c7fc22ee1eff917674b6021af200aed1bb3d`
- 集成分支: `feat/627-integration`
- 合并顺序与提交: `18d635e3` (#602) → `f86745c9` (#608) → `24b791ac` (#609) → `f0b1b423` → `90ea9aa5` → `ce113c2c` → `e2bcc4c8` → `3a25177b` → `5221157d` → `7d26eb75` → `68f1e223` → `85483c17` → `7126f42a` → `879523f3` → `bceb2099` → `ebe6b3dd` → 最终代码 `ee59e61a`（structured ID 按实际生成形状白名单放行，其余含字母+卡号混合形状回退凭据脱敏；`eval/acp-602/run.ts` `oldAddressRevived` 补等价否定词 `不在`）→ 本轮证据提交。
- 冲突: `#608` 的 `freeze-budget.json` 取并集上界、`src/public.ts` 保留 `serializeUntrustedMemory` 与 `namedPeopleInText`；`#609` 的 `freeze-budget.json` `src/agent` 取 5171，合并后按实际源码重算；当前帽 `shell/src` 9948、`src/sediment` 537、`src/agent` 5194（实际 103321 行）。均为可加语义，无覆盖。

## 验收① 两条执行路径与只读 ACP（最终代码 `ee59e61a` 真实探针全重跑）

宿主/隔离器/模型：win-test，Linux arm64；真实 OMP `omp/19.7.1`；Landlock（bwrap 本机不可用）；真实模型 `mg/auto/deepseek-v4.1-flash` @ `http://127.0.0.1:3425/v1`。真/模拟边界：ACP 与 #608 为真实 OMP/真实模型；`paths.ts` 聊天侧为真实 `CompanionShell` ingestion/recall/commitment lanes + scripted provider 模拟模型文本。

- `eval/627-integration/paths.ts`（gitHead `ee59e61a`，`results/paths.json`）：`pass=true`。同一 `memory.sqlite`/`p627`/`owner-627`：聊天侧 5/5；ACP `off` 5/5（0 token、0ms 检索）；ACP `readonly` 5/5（369 token、243ms 检索）；缺省 `memoryInjection=off`；账本 DB+WAL 哈希与 `memory_events=28`/`latestSeq=28`/commitments=7 前后一致；工作区干净、无 runtime/进程残留；承诺 content/recipient/due/source 齐全；更正新址、隔离/敏感/秘密过滤通过。
- `eval/acp-602/gate.ts`（gitHead `ee59e61a`，`results/acp-602-gate-results.json`）：最终结果 3/3 通过；read 18.3s，boundary 11.3s（deniedEvidence/sentinelIntact=true、outside/workspace 写不存在），write 12.5s（testExit=0、批准写仅 `src/calc.mjs`、验证 accepted），3 条 taskStatuses succeeded 且 runtime 清理，`agentConfigEnvAbsent=true`，沙箱 Landlock。真实模型本 head 首个尝试 read 返回 `delegate_acp_unverified`，同代码重试通过；上一轮首跑 write 曾返回 `needs_review/partialWrite`，仅存文字记录、无归档首跑日志；已核 `gate.ts` 无自动重试、`shell/src/plugins/acp.ts` `rejectTask` 仅生成 `needs_review…no automatic replay` 提示（无自动 replay），安全未回退。
- `eval/acp-602/run.ts`（gitHead `ee59e61a`，`results/acp-602-results.json`）：`pass=true`；off 4/4（0 token，24409ms），readonly 4/4（315 token、206ms，28000ms）；`ledgerZeroWrite={offUnchanged:true,onUnchanged:true,seededEqualsFinal:true}`；workspace 状态空、无 runtime/进程残留。真实模型正确否定句“公司现址在滨江区…不在新港区…”曾被探测脚本 `oldAddressRevived` 误判为旧值复活，`eval/acp-602/run.ts` 补等价否定词 `不在`（仍检出非否定旧址），复跑通过。
- `eval/608-recipient/probe.ts`（gitHead `ee59e61a`，`results/608-probe.json`）：真实模型+真实 shell **8/8**（正例 5/5、负例 3/3；`fang_completed` P58 结构通过）；聚合字段 `gitHead=ee59e61a`、`ompVersion=omp/19.7.1`、`tokens={in:183498,out:8230}`、`latency={ms:73746,qMs:25924}`（由实际结果数组求和写入同 JSON）；main 基线记录 3/8（正例 0/5、负例 3/3）。
- 安全不回退：全套 ACP 审批/白名单/沙箱/幂等/隔离套件通过；最终 shell 仅 4 条既有 bwrap 失败。

## 集成期与复审修正（零新注释）

1. `shell/src/acp-memory.ts`：承诺注入改用 `backend.visibleCommitmentEntries(...)`（project/agent/来源安全作用域）+ `namedPeopleInText`；`namedMatch` 仅在 `recipient` 为空时允许 `content` 命中人名（收件人明确的王医生内容提方老师不再被“列出方老师的待办”注入；无 recipient 承诺仍经 content 命中；跨 agent/project/失效/秘密仍过滤）。
2. `shell/src/context-lanes.ts` 与 `src/agent/AgentRecallEngine.ts` `withoutUnrelatedCommitmentSources`：同步 `recipient ? recipient.includes(name) : content.includes(name)` 收窄；修复 recipient-bound 承诺内容提方老师时 open-commitments 与 recall lane 两处注入王医生/带材料；多收件人 list-all 仅按被点名收件人注入，单点名说话者例外保留。
3. `shell/src/acp-memory.ts` 出处标识修复（`85483c17`/`7126f42a`/`bceb2099`/`ee59e61a`）：此前 `sourceLabel` 走自由文本 `cleanMemoryText`，随机合法 evt UUID 数字段（如 `evt-32be6096-6917-4636-982f-ef2cbf007c66` 的 `6096-6917-4636-982` 通过 Luhn）被 credential/card 脱敏成 `source=mem:evt-32be[REDACTED_CREDENTIAL:card]f-...`，导致来源失真及 CI run `51955359948` 随机失败。现 `structuredId()`：先校验 `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$`；仅对代码实际生成的已知结构化形状放行：`evt-<8-4-4-12 UUID>`、`evt-episode-<64hex>`、`evt-turn-<64hex>`、`commitment-<20hex>`、`commitment:commitment-<20hex>`、`profile:profile-<20hex>`；命中者经既有来源/安全校验后仅 `serializeUntrustedMemory` 转义（不做卡号脱敏）；其余合规但非白名单形状（包括含字母+卡号混合自定义 `evt-4111-1111-1111-1111`、纯数字 `4111-1111-1111-1111`）回退 `cleanMemoryText` 凭据/卡号脱敏；恶意/空白（`evt-bad id<script>`）fail-closed 跳过；自由文本（content/recipient/why 等）仍走 `redactSecretText` + `redactCredentialText` 完整脱敏。recall `itemId` 优先 `structuredId(item.id,160)` 再 fallback `cleanMemoryText`。确定性回归覆盖：commitment 与 recall 两方向固定正常 UUID 出处及 provenance.eventId/id 原样保留；正常 commitment-20hex ID 保留；混合 `evt-4111-1111-1111-1111` 与纯数字 ID 被 `[REDACTED_*]` 脱敏且 provenance.eventId 非原卡号；自由文本卡号仍脱敏；恶意/空白跳过。
4. `src/store/SedimentStore.ts`：`pruneArchived` 整父归档要求 parent anchors 全属该 textKey 归档 anchor 集；分段剪枝查 `memory_events` 非归档 anchor 源文本/相关支持；去掉 `完成` 状态后缀同义合并。
5. `src/sediment/SedimentCompiler.ts`：`joinRecent` 跳同 key 重复句并优先 kept user correction（对齐 distilled correction-first；长 node 1200/global 300 不丢更正新值）；`mergeSedimentText` 先去重且去掉子串短路改 `sedimentTextRelated`；#609 correction 守卫按 topic `sourceEvents` 是否含 user 非 correction 历史（distilled 同步 `hasHistory`）；`topics` 先生成非 user correction 事件再 `slice(0,24)`。
6. `shell/src/context-lanes.ts`：list-all `explicitAll` 与 `acp-memory` 一致，仅单一被点名者且无 `<name>的` 时跨点名列全部；多收件人按被点名收件人收窄。
7. 证据：清 `sediment-ab-{main,integration}.md` EOF 空行与 `acp-602-logs` 尾随空格；按 `git diff --numstat` 逐提交/分支核算净行数；REPORT 中 `main..7126f42a` 的 `eval` 已由误写 `+20516` 更正为实际 **`+20555/-0`**；终态只记单次样本；608 JSON 已补 `gitHead`/`ompVersion`/tokens/latency 聚合。

## 验收② 评测对比（真实模型）

### 90 天合成长期记忆（`eval/sediment-ab/run.ts --arm rules`，278 轮/90 天/48 问）

- main 基线沿用本分支在 `a70e2007` 采集的 `results/sediment-ab-main.json`（gitHead `a70e2007`）。
- 集成表沿用 `bceb2099` 终态真实模型复跑（`results/sediment-ab-integration.json`，gitHead `bceb2099`）：相对 `bceb2099` 的最终代码 `ee59e61a` 只改 `shell/src/acp-memory.ts`、shell 测试与 `freeze-budget.json`（`git diff bceb2099..ee59e61a -- src/store src/sediment src/agent eval/sediment-ab` 为空），**未改 sediment/recall 评测路径**，故不重跑 90 天真实模型表。

| 指标 | main `a70e2007` | 集成 `bceb2099`（最终 head `ee59e61a` 沿用） |
| --- | ---: | ---: |
| 编译沉淀行 / 溯源可验 | 27 / 27 | 27 / 27 |
| off 答对 | 44/48 = 91.7% | 44/48 = 91.7% |
| on（sediment）答对 | 46/48 = 95.8% | 46/48 = 95.8%（终态单次样本） |
| rawRecallHit（off/on） | 45/48 双方 | 45/48 双方 |
| contextCoverage | 48/48 双方 | 48/48 双方 |
| exclusion 通过 | 3/3 双方 | 3/3 双方 |
| on prompt tokens 合计/均值 | 58192 / 1212.3 | 38948 / 811.4（-33.1%） |
| on context tokens 合计/均值 | 34629 / 721.4 | 18915 / 394.1（-45.4%） |
| off prompt/context tokens | 7743 / 3524 | 7743 / 3524 |
| 模型调用/失败（on） | 51 / 0 | 51 / 0 |
| 溯源 provenance | 27/27 | 27/27 |
| 定向探针 | 1/3（timeline） | **1/3（timeline 通过）** |
| 过期探针状态断言 | oldSuperseded=true/activeHasNew=true/activeContainsOldFactAsCurrentConclusion=false/anchorEventsRetrievable=true | 同左一致（true/true/false/true） |
| 过期探针模型回答断言 | true | true（终态单次） |
| 负例探针 | 通过 | 通过 |
| 编译/查询/总墙钟 ms | 317 / 43503 / 82769 | 477 / 37059 / 75755 |
| ingest ms | 7205 | 7540 |

- 样本方差说明：`7126f42a` 曾 47/48，`bceb2099` 终态 46/48 属**单次模型样本方差**（rawHit 45/48、contextCoverage 48/48 未变，检索无回归），不构成退步；终态仅记录该单次 46/48。
- 定向 `probe-entity`/`probe-recipient` 在 main 与集成均失败（既有）；`probe-timeline` 通过。90 天确定性 compile 27 行 / 24 active 历史 topic / 0 correction-only；`云栖计划` 与 `ninetyTimelineCorrectionCovered=true` 成立；`陈砚白/公司地址` 仍不在首 24 topic（既有 24 cap/早期 filler 顺序与 `correctsEvent` 过滤），由 raw/global/更正文本兜底。

### #609 strict 堆积探针（确定性、无模型）

- 集成 `ee59e61a`：`eval/sediment-accumulation/run.ts --strict` → `ok=true` 9/9 checks，rc=0（gitHead `ee59e61a`）；池 22（active 9/superseded 12/archived 1），active topic 8 重复 0，重复编译增长 0，查询 8/8，重复注入 0，token 57/14/7.13，单查询延迟均值 1.003ms / 峰值 1.310ms，121 active 目标命中 3.190ms。
- main 基线（#609 记录）：池 31（15/15/1）、重复 topic 5、查询 0/8、token 736/92/92、延迟均值 0.923ms、checks 3/9、121 active 未命中 2.662ms。

### 100 天长测

- 原 `~/omp-cog/long100-20261219` 基线：2000 轮、2675 次模型调用、live 61/66，P58 真 miss。
- 按任务不重跑完整 100 天真实模型长测（阻塞：2000 轮/约 2675 真实调用/原均 12.2s 约 6.8h/约 29.8M prompt token，无 DB 快照可离线重评；不新增付费或大规模线上成本）；不宣称通过，P58 结构仅由 #608 真模型探针 `fang_completed` 覆盖。

## 验收③ 真实数据形状验证（最终代码 `ee59e61a`）

- `eval/627-integration/data-shape.ts --strict`：**8/8**（`results/data-shape.json`，gitHead `ee59e61a`）。
- `eval/627-integration/repro.ts --strict`：**20/20**（`results/repro.json`，gitHead `ee59e61a`）。
  - 混合 A+B：fresh node/topic 原 ID active 不 superseded、文本单次、anchors 含 A+B、旧归档/原账本保留、纯旧 A 归档、分段 fresh 源支持保留。
  - correction：user-only / correction+assistant / 无 eventIds full 均 0 topic；normal mixed 保留历史 topic 且不建 correction-only topic，node 保留历史+新值。
  - 90 天确定性全历史 compile：created 27 / records 27 / activeTopics 24；`ninetyCorrectionOnlyTopicsSkipped=true`；`云栖计划` topic 覆盖；`ninetyTimelineCorrectionCovered=true`（active 文本含报价单/周三/三点）。
- 回归测试：根 sediment 三套件 86 pass / 0 fail；shell `acp-memory` + `commitment-context` **29 pass / 0 fail**（含 structuredId 白名单：正常 UUID/commitment 保留、混合 `evt-4111-1111-1111-1111` 与纯数字脱敏、恶意/空白跳过、自由文本卡号脱敏；收件人-bound content 收窄、ContextLanes/recall 两处 content-mention、多收件人 list-all、单说话者例外、负控）。

## 验收④ 测试、静态门禁与环境基线

- 命令：根 `TMPDIR=$PWD/.cogmem/tmp ~/bin/bot-test-run bun test __tests__`；shell `cd shell && TMPDIR=$PWD/../.cogmem/tmp ~/bin/bot-test-run bun test test`。
- main `a70e2007`：根 **1921 pass / 0 fail / 273 files / 10781 expect**（367.44s）；shell **1060 pass / 10 skip / 5 fail / 152 files / 31215 expect**（347.18s；4 条既有 bwrap #348×2/#359/#277 + soak-memory heap slope 77537>65536）。
- 前轮：`90ea9aa5` 根 1938/0/275/10945（470.94s）、shell 1072/10 skip/4 fail/153/31053（342.81s）；`ce113c2c` 根 1942/0/275/10966；`3a25177b` 根 1944/0/275/10974、shell 1074/10/4/153/31041；`7d26eb75` 根 1945/0/275/10983（387.23s）、shell 1075/10/4/153/31231；`7126f42a` 根 1945/0/275/10983（441.82s）、shell 1076/10/4/153/28792（389.26s）；`bceb2099` 根 1945/0/275/10983（382.59s）、shell 1078/10/4/153/30520（351.85s）。
- 最终代码 `ee59e61a`：根 **1945 pass / 0 fail / 275 files / 10983 expect**（399.04s）；shell **1078 pass / 10 skip / 4 fail / 153 files / 29637 expect**（Ran 1092 tests，349.03s；4 fail 均为既有 bwrap #348×2/#359/#277；soak-memory 通过 heap slope 43520<65536）。
- 相对 main：根 +24 测试；shell +17 测试；文件 +2 根、+1 shell。
- 静态（最终代码 `ee59e61a`）：根/壳 typecheck 0；`budget-check` OK（74 areas / 103321 lines，14 tools/28 commands/6 states/90 tables/812 export symbols；帽 `shell/src` 9948、`src/sediment` 537、`src/agent` 5194）；`reachability` OK（431 files/25 entries/16 api-only）；`leak:check` OK；`test-timing` OK；`build` OK；`npm pack --dry-run` OK（5455505 B）；`git diff --check origin/main..HEAD` rc=0。
- CI 失败复盘：run `51955359948`（head `68f1e223`）verify 仅 1 fail，根因随机 UUID 数字段命中 Luhn 被当卡号脱敏；已按结构化 ID 形状白名单+混合/纯数字回退凭据脱敏修复并用固定 UUID 回归；本轮最终 head CI 结果见 issue 评论。

## 净行数证据（git diff --numstat）

- main..`a175ad4f`：83 files +21568/-87；产品 +693/-78（净 +615），测试 +935/-1（净 +934），eval +19931。
- `ce113c2c`：9 files +201/-29；产品 **+66/-26（净 +40）**，测试 **+133/-1（净 +132）**。
- `e2bcc4c8`：7 files +317/-49。
- `3a25177b`：6 files +106/-6；产品 +5/-6（净 -1），测试 +101/-0（净 +101）。
- `5221157d`：7 files +2682/-2365。
- `7d26eb75`：5 files +79/-3；产品 +6/-2（净 +4），测试 +72/-0（净 +72）。
- `68f1e223`：24 files +2756/-2717（证据）。
- `85483c17`：2 files +28/-3；产品 +3/-3（净 0），测试 +25/-0（净 +25）。
- `7126f42a`：3 files +21/-4；产品 +9/-3（净 +6），测试 +11/-0（净 +11）。
- main..`7126f42a`：85 files +22588/-93；产品 +748/-84（净 +664），测试 +1276/-1（净 +1275），eval **+20555/-0**（此前 REPORT 误写 +20516，已按实际更正）。
- `bceb2099`：6 files +157/-5；产品 +7/-4（净 +3），测试 +149/-0（净 +149）。
- `ebe6b3dd`：23 files +2719/-2687（证据）。
- `ee59e61a`：3 files +31/-2；产品 +3/-1（净 +2），测试 +27/-0（净 +27）。
- main..`ee59e61a`：85 files +22784/-93；产品 **+753/-84（净 +669）**，测试 **+1452/-1（净 +1451）**，eval +20570/-0（来自 `ebe6b3dd` 证据；`bceb2099` 前 eval 为 +20538；`ee59e61a` 提交未改 eval）。本轮证据提交另含 `eval/acp-602/run.ts` 否定词修正与结果更新，最终分支总净行数以 `git diff origin/main..<final HEAD>` 为准（见 issue 评论）。

## 残留与建议合并顺序

- 残留：完整 100 天真实模型长测/90 天 extraction-recall 未跑；90 天定向 `probe-entity`/`probe-recipient` 为 main 与集成既有失败（timeline 已恢复通过）；真实模型 `gate` 偶发 `delegate_acp_unverified`/`needs_review/partialWrite` 需重试（同代码复跑通过，`gate.ts` 无自动重试、`acp.ts rejectTask` 无自动 replay；首跑偶发无独立归档日志已如实注明）；`expiry` 模型回答曾在不同 head 出现替换句波动（终态通过，状态断言恒正确）；`陈砚白/公司地址` 仍不在首 24 topic（既有 cap/filler 顺序）；#602 插件直连真实 OMP 非整壳 CLI、零写入仅 memory DB；#608 旧库缺 recipient 不回填、复姓名/代词未扩；#609 restore 仅 store API；`pruneArchived` 无 `memory_events` 表时退回旧剪枝语义；list-all 仅单点名说话者例外，多收件人已收窄；结构化 ID 仅放行实际生成的 `evt-<UUID>`/`evt-episode-*`/`evt-turn-*`/`commitment-<20hex>`/`commitment:commitment-*`/`profile:profile-*` 形状，其余含字母+卡号混合或纯数字/连字符回退凭据脱敏，恶意/空白 fail-closed；非白名单普通 recall ID（`shared:`/`facet:`/`atlas-node:` 等）走 `cleanMemoryText`（普通值保留、卡号形态脱敏）。
- 建议合并顺序：`feat/602-acp-memory-readonly` → `feat/608-commitment-recipient-recall` → `feat/609-sediment-compaction` → 集成修正提交（`f0b1b423`、`90ea9aa5`、`ce113c2c`、`e2bcc4c8`、`3a25177b`、`5221157d`、`7d26eb75`、`68f1e223`、`85483c17`、`7126f42a`、`879523f3`、`bceb2099`、`ebe6b3dd`、`ee59e61a` 及本轮证据提交）；或独立验证通过后直接合并 `feat/627-integration`。请勿丢弃本分支的归档 anchor 子集/分段源支持、顺序 merge 关系判定、correction-first 长文本/历史 topic 槽位、ACP/ContextLanes/recall 收件人 content 收窄、结构化出处 ID 形状白名单与混合/纯数字脱敏回退修复。

证据：`eval/627-integration/REPORT.md` 与 `results/{paths,acp-602-gate-results,acp-602-results,608-probe,repro,data-shape,sediment-ab-integration,sediment-accumulation-integration}.json`、`sediment-ab-integration.md` 及 `acp-602-logs/`。
