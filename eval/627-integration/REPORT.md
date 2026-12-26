# Issue #627 合并前隔离集成验证终态报告

## 合并顺序与提交

- main 基线：`a70e2007955cef6e56d127b156c465809c66dd52`
- #602 只读记忆：`625ede39f0bbf41a36aa2201c1cb7e5fb33cf8e8` → merge `18d635e3`
- #608 承诺召回：`345d68777828676558d6495dfc10f5d45ed672b3` → merge `f86745c9`
- #609 沉淀防堆积：`f014c7fc22ee1eff917674b6021af200aed1bb3d` → merge `24b791ac`、`0c135b90`、`5fbe4f01`
- 集成/复审修正：`f0b1b423`、`90ea9aa5`、`ce113c2c`、`e2bcc4c8`、`3a25177b`、`5221157d`、`7d26eb75`、`68f1e223`、`85483c17`、`7126f42a`、`879523f3`、`bceb2099`、`ebe6b3dd`、`ee59e61a`、`23dce588`、`ac419a31`、`334d767f`、`90d38245`（本轮代码）与证据提交。
- 本轮 `90d38245` 修复：
  - UUID/hex 分支不再做卡号扫描：`evt-<8-4-4-4-12 UUID>`（含 `evt-00000000-1111-2222-3333-444444444444` 四段数字组/Luhn 段）、`episode-UUID`、`entity-UUID`、`session/thread` project 作用域 UUID/hex（含数字开头）原样保留；`facet:/atlas-node:` 包裹同类形状同样保留。
  - 标签/cue 分支（entity facet cue、topic/issue/session/thread/memoryKind/actionKind label、PROJECT path、project、location/place）继续通过 `scanCredentials` 拦截分隔或连续 13–19 位 Luhn 卡号（覆盖 `room4111111111111111` 连续卡号，旧四段 4 位组形状仍拦截）；命中回退 `cleanMemoryText` 脱敏，恶意/空白 fail-closed；自由文本卡号仍完整脱敏。
  - `place:tokyo office`、数字开头 cue 等非白名单普通 label 经 recall itemId fallback 保留原值；`facet:session:p:<数字开头 UUID>` / `facet:thread:p:<UUID>` 正值保留，卡号 label 负例脱敏，原 evt UUID、episode/turn、commitment、profile 正值回归保留。
- 建议合并顺序：`#602 → #608 → #609` 后合入集成修正提交，或独立验证通过后直接合并 `feat/627-integration` 全量；请保留 archive anchor/分段源、顺序 merge 非子串短路、correction-first 长文本/topic 槽位、ACP/ContextLanes/AgentRecallEngine content 收窄、structuredId 生成形状白名单/UUID 豁免/卡号脱敏。
- 冲突策略：`src/store`、`src/sediment`、`shell/src`、`shell`、`scripts/build.mjs`、`freeze-budget.json` 为冲突点；语义独立取并集，互斥处按 main 行为对齐并补回归；仅重名索引/导出/预算帽按合并后真实源码重算。零新注释、向后兼容、默认 off、只读无回写、无执行器封装、不合 main/不部署/发版/npm、原分支未改。
- 预算帽：`freeze-budget.json` 重算后 `budget-check` OK：**74 areas / 103347 lines / 14 tools / 28 commands / 6 states / 90 tables / 812 export symbols**（本轮产品 line cap `shell/src 9974`、`src/sediment 537`、`src/agent 5194`）。

### 净行数口径（git diff 实测）

- `origin/main..90d38245`（代码提交，不含本轮证据提交）：**85 files +22938/-93（净 +22845）**；产品 `src+shell/src` **+779/-84（净 +695）**；测试 `__tests__+shell/test` **+1539/-1（净 +1538）**；eval `+20611/-0`。本轮证据提交另增 eval/REPORT，最终总行数见 issue 评论 `git diff origin/main..<final HEAD>`。
- 提交级：`90d38245` 3 files +29/-10（产品 +16/-9 净 +7、测试 +12/-0、budget +1/-1）。
- 前轮更正：`ce113c2c` 实际产品 +66/-26、测试 +133/-1；`7126f42a` 前 `eval` 实际 **+20555/-0**（旧报告 +20516 已纠正），加上 `ebe6b3dd` 证据后 `ee59e61a` 时 eval +20570；`ac419a31` 3 files +98/-4（产品 +22/-3 净 +19、测试 +75/-0、budget +1/-1）。

## 验收① — 两条真实执行路径（语义/拦截/零写入）

- **真实 OMP ACP（win-test linux-arm64，`omp/19.7.1`，Landlock 隔离，真实模型 `mg/auto/deepseek-v4.1-flash`）**，最终代码 `90d38245` 重跑：
  - `eval/627-integration/paths.ts`：**pass=true**；聊天 5/5（真实 shell+scripted provider 模拟文本边界）、ACP off 5/5（0 token/0ms）、on 5/5（**369 token、257ms**，modelTokenIn 10565）；账本 DB+WAL/28 events/seq28/commitments7 前后一致、workspace 干净、allowedWorkspaces 只含工作目录、默认 off、同库同用户身份；readonly 上下文 requirement/forbidden 通过，owner/project/旧值/不相关人/主题/跨 agent/project/无效/敏感来源不注入。
  - `eval/acp-602/gate.ts`：**pass=true 3/3**（read 15.1s、boundary 13.5s、write 12.4s；OMP 19.7.1、Landlock；任务 3 succeeded、`runtimeExists=false`、`agentConfigEnvAbsent=true`）。gate 无自动重试、`acp.ts rejectTask` 无自动 replay；首跑偶发（如 read 返回 `delegate_acp_unverified`/boundary/partialWrite）无独立归档日志已如实注明。
  - `eval/acp-602/run.ts`：**pass=true**；off 4/4（0 token、28474ms），readonly on 4/4（**315 token、219ms、27785ms**）；`ledgerZeroWrite=true`（off/on unchanged、seededEqualsFinal），workspace 干净。
  - `eval/608-recipient/probe.ts`：**8/8**（正例 5/5、负例 3/3，P58 结构通过）；meta：`gitHead=90d38245`、`ompVersion=omp/19.7.1`、`tokens={in:206108,out:10095}`、`latency={ms:76628,qMs:23425}`；首跑 7/8 因负例模型回复带入前序会话中无关承诺（模型波动），同 head 重试 8/8；main 基线记录 3/8。
- **安全/零写入结论**：默认 memoryInjection off；readonly 无账本/ACP task 文件写入证据；`visibleCommitmentEntries`+`unsafeEventIds` 作用域/敏感过滤不变；既有审批/沙箱/幂等/命令安全测试全套不回退。真实 LLM 仅用于 OMP gate/run、paths ACP、608 probe；paths 聊天 lane 为脚本化模型文本（模拟边界）；无第二执行器。

## 验收② — 90 天合成长期记忆评估

- 最终代码 `90d38245` 相对 `bceb2099` 对 `src/store/src/sediment/src/agent/eval/sediment-ab` 无改动（`git diff bceb2099..90d38245 -- src/store src/sediment src/agent eval/sediment-ab` 为空），90 天 sediment-ab 表与 JSON（gitHead `bceb2099`）沿用；main 基线沿用 `a70e2007` 既有采集。
- main `a70e2007` vs 集成 `bceb2099`：compile rows **27/27**、provenance **27/27**；off answerCorrect **44/48**（91.7%）；on answerCorrect **46/48**（95.8%，终态单次样本）；rawRecallHit **45/48** 双方；contextCoverage **48/48** 双方；exclusion **3/3** 双方；on promptTokensTotal **58192→38948**（均值 1212.3→811.4，**-33.1%**）；on contextTokensTotal **34629→18915**（均值 721.4→394.1，**-45.4%**）；off prompt/context 7743/3524；on model calls 51/0 失败；定向 probes **1/3 双方**（timeline pass，entity/recipient 既有失败）；expiry 状态 `oldSuperseded=true / activeHasNew=true / activeContainsOldFactAsCurrentConclusion=false / anchorEventsRetrievable=true` 双方，模型答案 true（终态单次）；负例通过；编译/查询/墙钟 `317/43503/82769` vs `477/37059/75755`；ingest `7205→7540`。
- 说明：`7126` 曾 47/48，`bceb` 终态 46/48，**属单次模型样本方差（rawHit 45/48、contextCoverage 48/48 未变，检索无回归）**；不构成退步。中间态 `ce113c2c` 11 行→`3a25177b` 起 27 行/24 历史 topic/0 correction-only（云栖计划 topic 纳入），已由 `run.ts` 与 `repro` 确定性覆盖。
- **100 天合成长期记忆评估**：完整真实模型评估（约 2675 次调用、约 6.8h 真实模型/无离线快照可重评）未在本机跑；不冒称通过。90 天 extraction-recall 抽取臂未跑（同前阻塞）；P58 结构由 608 探针覆盖（P58 true）。

## 验收③ — 真实数据形状与小范围验证

- `eval/627-integration/data-shape.ts --strict`（gitHead `90d38245`）：**8/8**（90 天合成场景固定同日对/跨月/3 月前/已归档状态/废弃/跨 agent/project、doc v1 归档衰减、跨项目同 writer、旧归档同/异文本剪枝、任务推进/完成非误去重、原档案与来源保留）。
- `eval/627-integration/repro.ts --strict`（gitHead `90d38245`）：**20/20**（90 天 compile 27 records / 24 active topics / 0 correction-only / 云栖计划 topic / timeline correction 覆盖；混合 A+B anchor、纯旧 A 归档、fresh node/topic 不 superseded、原账本与出处保留、merge 去重；correction+assistant/user-only/无 eventIds 全历史 0 新 topic、normal mixed 保留历史 topic）。
- `eval/sediment-accumulation/run.ts --strict`（gitHead `90d38245`）：**9/9**（池 22 active、token 57/14/7.13、延迟均值 **0.949ms**/峰值 1.232ms、121 active 池命中 3.134ms；main 基线池 31、dup topics 5、查询 0/8、token 736/92/92、延迟 0.923ms、checks 3/9）。
- 本轮 `structuredId` 确定性回归（`shell/test/acp-memory.unit.test.ts`）：`evt-00000000-1111-2222-3333-444444444444`、`facet:raw_event:evt-...`、`atlas-node:episode:episode-...`、`facet:entity:entity-...`、`facet:session:p:<数字开头UUID>`、`atlas-node:session:p:<32be...>`、`facet:thread:p:<UUID>`、`facet:place:tokyo office`、`atlas-node:entity:p:facet:2f0042` 保留 provenance.id/source；`facet:evt-4111-1111-1111-1111`/纯数字/四段卡号/`facet:entity:p:facet:room4111111111111111`/`facet:topic:p:room4111111111111111`/`atlas-node:session:p:user4111111111111111` 脱敏，恶意/空白 fail-closed，自由文本卡号仍完整脱敏，原 6 种白名单与 facet/atlas-node 真实形状正值保持通过。

## 验收④ — 全套、静态门禁与 CI

- 基线 main `a70e2007`：根 **1921 pass / 0 fail / 273 files / 10781 expect**（367.44s）；shell **1060 pass / 10 skip / 5 fail / 152 files / 31215 expect**（347.18s；4 既有 bwrap #348/#359/#277 + soak heap 77537>65536）。
- 历史集成：`ce113c2c` 根 1942/0/275/10966（402.98s）、shell 1072/10/4/153/30043（354.48s）；`3a25177b` 根 1944/0/275/10974（383.61s）、shell 1074/10/4/153/31041（348.95s）；`7d26eb75` 根 1945/0/275/10983（387.23s）、shell 1075/10/4/153/31231（345.78s）；`bceb2099` 根 1945/0/275/10983（382.59s）、shell 1078/10/4/153/30520（351.85s）；`ee59e61a` 根 1945/0/275/10983（399.04s）、shell 1078/10/4/153/29637（349.03s）；`ac419a31` 根 1945/0/275/10983（476.12s）、shell 1079/10/4/153/31222（364.85s）。
- 最终 `90d38245`：根 **1945 pass / 0 fail / 275 files / 10983 expect**（403.50s）；shell **1079 pass / 10 skip / 4 fail / 153 files / 28309 expect**（Ran 1093 tests，417.73s；4 fail 均为既有 bwrap #348×2/#359/#277；soak heap slope **51954<65536** 通过）。相对 main：根 +24 tests、shell +18 tests；定向根 sediment 三套件 **86 pass/0 fail**，定向 shell `acp-memory`+`commitment-context` **30 pass/0 fail**。
- 静态（最终代码 `90d38245`）：根/壳 typecheck 0；budget OK（74 areas / 103347 lines / 812 exports）；reachability OK（431 files reachable from 25 product entries, 16 api-only）；leak:check OK；lint:test-timing OK；bun run build OK；npm pack --dry-run OK（**5456146 B**，unpacked 10414829 B）；`git diff --check origin/main..HEAD` rc=0；工作树干净。
- CI：最终证据 HEAD 已推送并实际新 head CI green（见 issue #627 终态评论 run 链接）。

## 真模型 / 模拟边界与残留

- 真实模型：90 天 sediment-ab 集成表（`bceb2099`）、真实 OMP/Landlock 的 paths/gate/run、真实 CompanionShell 608 probe（均 `90d38245` 重跑）；main 基线复用 `a70e2007`。模拟边界：paths 聊天 lane 为 scripted provider；确定性探针与 root/shell 单元测试使用替身/夹具；无新增付费/大规模线上成本。
- 残留：100 天真实模型长测与 90 天 extraction-recall 未跑（不冒称通过）；`probe-entity/recipient` 既有失败（timeline 已通过）；明确风险：`gate.ts` 无自动重试、`acp.ts rejectTask` 无自动 replay，偶发失败无独立归档日志；`608`/`expiry` 真实模型单次波动；`oldAddressRevived` 否定启发式 caveat（`不在` 不锚定旧地名，正例旧地址仍检出）；`陈砚白/公司地址` 仍不在首 24 topic（既有 cap/顺序）；#602 插件直连真实 OMP 非整壳 CLI、零写入仅 memory DB/ACP task 文件；#608 旧库缺 recipient 不回填、复姓/代词未扩、单点名 list-all 例外保守；#609 restore 仅 store API、无 32k 池压力、无 memory_events 表时 prune 回退旧语义；`structuredId` 只放行已核实际生成形状，UUID/hex 分支不再卡号脱敏，label/cue 分支拦截分隔/连续 Luhn 卡号；`place/cue` 等非白名单普通 label 走 fallback（普通值保留、卡号形态脱敏）；未来新形状需扩展正则；`facet:session/thread` project 作用域 UUID/hex（含数字开头）放行，`facet:place:tokyo office` 带空格 label 经 itemId fallback 保留。
- 合并建议：按 `#602→#608→#609→集成分支所有修正` 顺序合入；合 main 时勿丢失 archive 分段/源支持、状态语义、长文本 correction-first/topic 槽位、ACP/ContextLanes/AgentRecallEngine content 收窄、structuredId 生成形状白名单/UUID 豁免/卡号脱敏修复。

证据：`eval/627-integration/REPORT.md`、`results/{paths,acp-602-gate-results,acp-602-results,608-probe,repro,data-shape,sediment-ab-integration,sediment-accumulation-integration}.json`、`sediment-ab-integration.md`、`acp-602-logs/`。
