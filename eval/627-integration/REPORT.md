# Issue #627 合并前隔离集成验证终态报告

## 合并顺序与提交

- main 基线：`a70e2007955cef6e56d127b156c465809c66dd52`
- #602 只读记忆：`625ede39f0bbf41a36aa2201c1cb7e5fb33cf8e8` → merge `18d635e3`
- #608 承诺召回：`345d68777828676558d6495dfc10f5d45ed672b3` → merge `f86745c9`
- #609 沉淀防堆积：`f014c7fc22ee1eff917674b6021af200aed1bb3d` → merge `24b791ac`、`0c135b90`、`5fbe4f01`
- 集成/复审修正：`f0b1b423`、`90ea9aa5`、`ce113c2c`、`e2bcc4c8`、`3a25177b`、`5221157d`、`7d26eb75`、`68f1e223`、`85483c17`、`7126f42a`、`879523f3`、`bceb2099`、`ebe6b3dd`、`ee59e61a`、`23dce588`、`ac419a31`、`334d767f`、`90d38245`、`5afeb127`（本轮代码）与证据提交。建议合并顺序：`#602 → #608 → #609` 后合入集成分支全部修正，或独立验证通过后直接合并 `feat/627-integration`；确认后才可关闭 #627。
- 本轮 `5afeb127` 修复：
  - 将真实生成的 `session-<UUID>` / `thread-<UUID>`（project 作用域，含数字开头/全数字 UUID、facet:/atlas-node: 包裹）纳入 `SAFE_STRUCTURED_ID_PATTERN`：固定 32be 与全数字 UUID 的 `facet:session:p:session-...`、`atlas-node:session:p:session-...`、`facet:thread:p:thread-...` 等 provenance.id/source 原样保留。
  - 新增固定长度线性 `UUID_SEGMENT_PATTERN` 与 `maskUuidSegments()`：LABEL 分支执行 `scanCredentials(maskUuidSegments(raw).masked)`，fallback `cleanIdentifierText()` 在 `redactSecretText`/`redactCredentialText` 前掩码规范 UUID 段并在脱敏后恢复；recall `itemId` fallback 使用该函数；`facet:place:tokyo office <UUID>`、数字开头 cue `<UUID>` 等普通 label/UUID 组合不再被卡号扫描误脱敏。
  - UUID 外真实卡号仍被拦截：`room4111111111111111`（连续 13–19 位 Luhn）、四段 4 位组、`<UUID>-room4111111111111111`/`<UUID>-4111-1111-1111-1111` 混合 label 仍脱敏且保留 UUID 段；原 `facet:evt-4111-1111-1111-1111`/纯数字/恶意/空白 fail-closed；自由文本卡号仍完整脱敏（`cleanMemoryText` 未加掩码）；原 6 种白名单与 facet/atlas-node 真实形状保持通过；UUID 正则固定长度无 ReDoS。
- 冲突策略：`src/store`、`src/sediment`、`shell/src`、`shell`、`scripts/build.mjs`、`freeze-budget.json` 为冲突点；语义独立取并集，互斥处按 main 行为对齐并补回归；仅重名索引/导出/预算帽按合并后真实源码重算。零新注释、向后兼容、默认 off、只读无回写、无执行器封装、不合 main/不部署/发版/npm、原分支未改。
- 预算帽：`budget-check` OK：**74 areas / 103365 lines / 14 tools / 28 commands / 6 states / 90 tables / 812 export symbols**（`shell/src 9992`、`src/sediment 537`、`src/agent 5194`）。

### 净行数口径（git diff 实测）

- `origin/main..5afeb127`（代码提交，不含本轮证据提交）：**85 files +22880/-93（净 +22787）**；产品 `src+shell/src` **+797/-84（净 +713）**；测试 **+1557/-1（净 +1556）**；eval `+20517/-0`；本轮证据提交另增 eval/REPORT，最终总行数见 issue 评论 `git diff origin/main..<final HEAD>`。
- 提交级：`5afeb127` 3 files +41/-5（产品 +22/-4 净 +18、测试 +18/-0、budget +1/-1）。
- 前轮口径保留正确：`ce113c2c` 产品 +66/-26、测试 +133/-1；`7126f42a` 前 eval 实际 +20555/-0；`90d38245` 3 files +29/-10（产品 +16/-9、测试 +12/-0）；上一版 `57882ace` 终态 main..57882ace 85 files +22844/-93、产品 +779/-84、测试 +1539/-1、eval +20517。

## 验收① — 两条真实执行路径（语义/拦截/零写入）

- **真实 OMP ACP（win-test linux-arm64，`omp/19.7.1`，Landlock 隔离，真实模型 `mg/auto/deepseek-v4.1-flash`）**，最终代码 `5afeb127` 重跑：
  - `eval/627-integration/paths.ts`：**pass=true**；聊天 5/5（真实 shell+scripted provider 模拟文本边界）、ACP off 5/5（0 token/0ms）、on 5/5（**369 token、280ms**，modelTokenIn 10565）；账本 DB+WAL/28 events/seq28/commitments7 前后一致、workspace 干净、默认 off、同库同用户身份；readonly 上下文 requirement/forbidden 通过，owner/project/旧值/不相关人/主题/跨 agent/project/无效/敏感来源不注入。
  - `eval/acp-602/gate.ts`：**pass=true 3/3**（read 17.5s、boundary 12.1s、write 9.6s；OMP 19.7.1、Landlock；3 tasks succeeded、env absent、runtime cleaned）。gate 无自动重试、`acp.ts rejectTask` 无自动 replay；首跑偶发无独立归档日志（历史 read `delegate_acp_unverified`/boundary/partialWrite）已如实注明。
  - `eval/acp-602/run.ts`：**pass=true**；off 4/4（0 token、25632ms），readonly on 4/4（**315 token、217ms、28976ms**）；`ledgerZeroWrite=true`（off/on unchanged、seededEqualsFinal），workspace 干净。
  - `eval/608-recipient/probe.ts`：**8/8**（正例 5/5、负例 3/3，P58 结构通过）；meta：`gitHead=5afeb127`、`ompVersion=omp/19.7.1`、`tokens={in:197697,out:8804}`、`latency={ms:68534,qMs:23218}`；main 基线 3/8。
- **安全/零写入结论**：默认 memoryInjection off；readonly 无账本/ACP task 文件写入证据；`visibleCommitmentEntries`+`unsafeEventIds` 作用域/敏感过滤不变；既有审批/沙箱/幂等/命令安全测试全套不回退。真实 LLM 仅用于 OMP gate/run、paths ACP、608 probe；paths 聊天 lane 为脚本化模型文本（模拟边界）；无第二执行器。

## 验收② — 90 天合成长期记忆评估

- 最终代码 `5afeb127` 相对 `bceb2099` 对 `src/store/src/sediment/src/agent/eval/sediment-ab` 无改动（`git diff bceb2099..5afeb127 -- src/store src/sediment src/agent eval/sediment-ab` 为空），90 天 sediment-ab 表与 JSON（gitHead `bceb2099`）沿用；main 基线沿用 `a70e2007` 既有采集。
- main `a70e2007` vs 集成 `bceb2099`：compile rows **27/27**、provenance **27/27**；off answerCorrect **44/48**（91.7%）；on answerCorrect **46/48**（95.8%，终态单次样本）；rawRecallHit **45/48** 双方；contextCoverage **48/48** 双方；exclusion **3/3** 双方；on promptTokensTotal **58192→38948**（均值 1212.3→811.4，**-33.1%**）；on contextTokensTotal **34629→18915**（均值 721.4→394.1，**-45.4%**）；off prompt/context 7743/3524；on model calls 51/0 失败；定向 probes **1/3 双方**（timeline pass，entity/recipient 既有失败）；expiry 状态 `oldSuperseded=true / activeHasNew=true / activeContainsOldFactAsCurrentConclusion=false / anchorEventsRetrievable=true` 双方，模型答案 true（终态单次）；负例通过；编译/查询/墙钟 `317/43503/82769` vs `477/37059/75755`；ingest `7205→7540`。
- 说明：`7126` 曾 47/48，`bceb` 终态 46/48，**属单次模型样本方差（rawHit 45/48、contextCoverage 48/48 未变，检索无回归）**；中间态 `ce113c2c` 11 行→`3a25177b` 起 27 行/24 historical topic/0 correction-only（云栖计划 topic 纳入），由 `run.ts` 与 `repro` 确定性覆盖。
- **100 天合成长期记忆评估**：完整真实模型评估（约 2675 次调用、约 6.8h、无离线可重评快照）未在本机跑；不冒称通过。90 天 extraction-recall 抽取臂未跑（同阻塞）；P58 结构由 608 探针覆盖（P58 true）。

## 验收③ — 真实数据形状与小范围验证

- `eval/627-integration/data-shape.ts --strict`（gitHead `5afeb127`）：**8/8**（90 天合成场景固定同日对/跨月/3 月前/已归档状态/废弃/跨 agent/project、doc v1 归档衰减、跨项目同 writer、旧归档同/异文本剪枝、任务推进/完成非误去重、原档案与来源保留）。
- `eval/627-integration/repro.ts --strict`（gitHead `5afeb127`）：**20/20**（90 天 compile 27 records / 24 active topics / 0 correction-only / 云栖计划 topic / timeline correction 覆盖；混合 A+B anchor、纯旧 A 归档、fresh node/topic 不 superseded、原账本与出处保留、merge 去重；correction+assistant/user-only/无 eventIds 全历史 0 新 topic、normal mixed 保留历史 topic）。
- `eval/sediment-accumulation/run.ts --strict`（gitHead `5afeb127`）：**9/9**（池 22 active、token 57/14/7.13、最近一次延迟均值 **1.176ms**/峰值 2.470ms、121 池命中 6.022ms；host 负载下前次 0.949ms/3.134ms，main 基线池 31、dup topics 5、查询 0/8、token 736/92/92、延迟 0.923ms、checks 3/9）。
- `structuredId` 回归（`shell/test/acp-memory.unit.test.ts`）：固定 32be 与全数字 UUID 的 `session-/thread-` 前缀（含 facet:/atlas-node: 包裹）provenance.id/source 原样保留；`facet:place:tokyo office`、`tokyo office <UUID>`、数字开头 cue `2f0042`/`2f0042-<UUID>` fallback 保留；`room4111111111111111`、四段卡组、`<UUID>-room4111111111111111`/`<UUID>-4111-1111-1111-1111` 混合 label 脱敏且保留 UUID 段；`facet:evt-4111-1111-1111-1111`/纯数字/恶意/空白 fail-closed；自由文本卡号完整脱敏；原 `evt-32be6096…`、`evt-00000000-1111-2222-3333-444444444444`、episode/turn/commitment/profile 与 facet/atlas-node 真实形状全保持通过。

## 验收④ — 全套、静态门禁与 CI

- 基线 main `a70e2007`：根 **1921 pass / 0 fail / 273 files / 10781 expect**（367.44s）；shell **1060 pass / 10 skip / 5 fail / 152 files / 31215 expect**（347.18s；4 既有 bwrap #348/#359/#277 + soak heap 77537>65536）。
- 历史集成：`ce113c2c` 根 1942/0/275/10966（402.98s）、shell 1072/10/4/153/30043（354.48s）；`3a25177b` 根 1944/0/275/10974（383.61s）、shell 1074/10/4/153/31041（348.95s）；`7d26eb75` 根 1945/0/275/10983（387.23s）、shell 1075/10/4/153/31231（345.78s）；`bceb2099` 根 1945/0/275/10983（382.59s）、shell 1078/10/4/153/30520（351.85s）；`ee59e61a` 根 1945/0/275/10983（399.04s）、shell 1078/10/4/153/29637（349.03s）；`ac419a31` 根 1945/0/275/10983（476.12s）、shell 1079/10/4/153/31222（364.85s）；`90d38245` 根 1945/0/275/10983（403.50s）、shell 1079/10/4/153/28309（417.73s）。
- 最终 `5afeb127`：根 **1945 pass / 0 fail / 275 files / 10983 expect**（409.76s）；shell **1079 pass / 10 skip / 4 fail / 153 files / 31361 expect**（Ran 1093 tests，347.46s；4 fail 均为既有 bwrap #348×2/#359/#277；soak heap slope **44872<65536** 通过）。相对 main：根 +24 tests、shell +18 tests；定向 shell `acp-memory`+`commitment-context` **30 pass/0 fail**（472 expect）；定向根 `sediment-store`+`sediment-compiler` **75 pass/0 fail**（523 expect）。
- 静态（最终代码 `5afeb127`）：根/壳 typecheck 0；budget OK（74 areas / 103365 lines / 812 exports）；reachability OK（431 files reachable from 25 product entries, 16 api-only）；leak:check OK；lint:test-timing OK；bun run build OK；npm pack --dry-run OK（**5456616 B**，unpacked 10415649 B）；`git diff --check origin/main..HEAD` rc=0；工作树干净。
- CI：最终证据 HEAD 已推送并实际新 head CI green（见 issue #627 终态评论 run 链接）。

## 真模型 / 模拟边界与残留

- 真实模型：90 天 sediment-ab 集成表（`bceb2099`）、真实 OMP/Landlock 的 paths/gate/run、真实 CompanionShell 608 probe（均 `5afeb127` 重跑）；main 基线复用 `a70e2007`。模拟边界：paths 聊天 lane 为 scripted provider；确定性探针与 root/shell 单元测试使用替身/夹具；无新增付费/大规模线上成本。
- 残留：100 天真实模型长测与 90 天 extraction-recall 未跑（不冒称通过）；`probe-entity/recipient` 既有失败（timeline 通过）；明确风险：`gate.ts` 无自动重试、`acp.ts rejectTask` 无自动 replay，偶发失败无独立归档日志；`608`/`expiry` 真实模型单次波动；`oldAddressRevived` 否定启发式 caveat（`不在` 不锚定旧地名，正例旧地址仍检出）；`陈砚白/公司地址` 仍不在首 24 topic（既有 cap/顺序）；#602 插件直连真实 OMP 非整壳 CLI、零写入仅 memory DB/ACP task 文件；#608 旧库缺 recipient 不回填、复姓/代词未扩、单点名 list-all 例外保守；#609 restore 仅 store API、无 32k 池压力、无 memory_events 表时 prune 回退旧语义；`structuredId` 只放行已核实际生成形状，UUID/hex 与 `session-/thread-` 前缀 UUID 分支不再卡号扫描，LABEL 分支用掩码后 `scanCredentials` 拦截分隔/连续 Luhn 卡号，fallback `cleanIdentifierText` 掩码 UUID 后脱敏再恢复（普通 label/含空格/数字开头保留、UUID+卡号混合仅脱敏卡号），恶意/空白 fail-closed；未来新增生成 ID 形状需同步扩展正则；`place/cue` 等非白名单普通 label 走 fallback（卡号形态脱敏）。
- 合并建议：按 `#602→#608→#609→集成分支所有修正` 顺序合入；合 main 时勿丢失 archive 分段/源支持、状态语义、长文本 correction-first/topic 槽位、ACP/ContextLanes/AgentRecallEngine content 收窄、structuredId 生成形状白名单/UUID 豁免/掩码脱敏修复。

证据：`eval/627-integration/REPORT.md`、`results/{paths,acp-602-gate-results,acp-602-results,608-probe,repro,data-shape,sediment-ab-integration,sediment-accumulation-integration}.json`、`sediment-ab-integration.md`、`acp-602-logs/`。
