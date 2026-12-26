# Issue #627 合并前隔离集成验证终态报告

## 合并顺序与提交

- main 基线：`a70e2007955cef6e56d127b156c465809c66dd52`
- #602 只读记忆：`625ede39f0bbf41a36aa2201c1cb7e5fb33cf8e8` → merge `18d635e3`
- #608 承诺召回：`345d68777828676558d6495dfc10f5d45ed672b3` → merge `f86745c9`
- #609 沉淀防堆积：`f014c7fc22ee1eff917674b6021af200aed1bb3d` → merge `24b791ac`、`0c135b90`、`5fbe4f01`
- 集成/复审修正：`f0b1b423`、`90ea9aa5`、`ce113c2c`、`e2bcc4c8`、`3a25177b`、`5221157d`、`7d26eb75`、`68f1e223`、`85483c17`、`7126f42a`、`879523f3`、`bceb2099`、`ebe6b3dd`、`ee59e61a`、`23dce588`、`ac419a31`、`334d767f`、`90d38245`、`5afeb127`、`d9a1adb0`、`4c4b2636`、`ce15f5e9`、`9b4902f3`（本轮代码）与证据提交。建议合并顺序：`#602 → #608 → #609` 后合入集成分支全部修正，或独立验证通过后直接合并 `feat/627-integration`；确认后才可关闭 #627。
- 本轮 `9b4902f3` 修复（`ce15f5e9` 占位符尾随 `x` 丢失问题）：
  - 恢复 `cmuuid<idx>x…` 时按本次 map 精确消费 36 字 token：计算 `expected = 36 - 6 - digits.length`，只替换前 `expected` 个 x，剩余尾随 `x` 原样保留；不再贪婪 `x+` 吞入输入尾随 x。`<UUID>x`、`<UUID>x0`、`<UUID>xx`、`<UUID>x<UUID>`、36 字字面占位符+`<UUID>x`、自定义 eventId/source `<UUID>x` 均无占位符残留并恢复 UUID；凭据+UUID+x 仍整段脱敏。
  - 生成占位符时把输入中同头且 x 数 ≥ 期望值（`actual >= expected`）的候选也纳入 used 避碰，恢复仅作用于本次 map 中 36 字 token；普通 UUID、UUID+卡号混合、连续/四段卡号、恶意/空白 fail-closed、自由文本、PUA/`__CMUUID0__`/`cmuuid` 字面与既有全部正负测试保持；线性扫描/替换，无 O(n²)/ReDoS/注入。
- 前轮 `ce15f5e9` 修复（修正 `4c4b2636` 的凭据脱敏绕过）：
  - `maskUuidSegments()` 改用 **保留长度 36 的字母数字占位符** `cmuuid${index}xxx...`（`cleanIdentifierText` 之前只有卡号检测豁免；现在凭据模式仍能在占位符上命中）：`api_key:<UUID>`、`password:<UUID>`、`token:<UUID>`、`secret_key:<UUID>`、`Bearer <UUID>` 经 `redactSecretText`/`redactCredentialText` 整体脱敏，UUID 不残留；普通 UUID 未被凭据匹配时由占位符恢复原 UUID；UUID+卡号混合仍只脱敏卡号、保留 UUID；连续/四段卡号、恶意/空白 fail-closed、自由文本卡号/凭据完整脱敏、session/thread 前缀 UUID 与全部既有正负测试保持。
  - 占位符碰撞通过扫描输入中已存在的等长候选编号并顺延分配避免（`used` 集合来自单次正则扫描；恢复仅限 36 字 token 与本次 map 内编号），字面 `__CMUUID0__`、`\uE0000\uE001`、`cmuuid0xxx…` 字面均不与注入 token 冲突；线性扫描/替换，无 O(n²)/ReDoS/注入。
  - 自查修正：上版 `4c4b2636` 的 PUA 占位符会令凭据关键字后的 UUID 值因非凭据字符类跳过匹配，本版已通过保留长度字母数字占位符消除该绕过；PUA 字面碰撞与 `__CMUUID0__` 正负测试保留通过。
  - 历史证据保留：`90d` 首跑 608 曾 **7/8**（负例模型波动），同 head 重试 **8/8**，首跑无独立归档日志；终态保留该行，不只剩 8/8 表述。
- 冲突策略：`src/store`、`src/sediment`、`shell/src`、`shell`、`scripts/build.mjs`、`freeze-budget.json` 为冲突点；语义独立取并集，互斥处按 main 行为对齐并补回归；仅重名索引/导出/预算帽按合并后真实源码重算。零新注释、向后兼容、默认 off、只读无回写、无执行器封装、不合 main/不部署/发版/npm、原分支未改。
- 预算帽：`budget-check` OK：**74 areas / 103388 lines / 14 tools / 28 commands / 6 states / 90 tables / 812 export symbols**（`shell/src 10015`、`src/sediment 537`、`src/agent 5194`）。

### 净行数口径（git diff 实测）

- `origin/main..9b4902f3`（代码提交，不含本轮证据提交）：**85 files +22986/-93（净 +22893）**；产品 `src+shell/src` **+820/-84（净 +736）**；测试 **+1620/-1（净 +1619）**；eval `+20537/-0`；本轮证据提交另增 eval/REPORT，最终总行数见 issue 评论 `git diff origin/main..<final HEAD>`。
- 提交级：`9b4902f3` 3 files +31/-3（产品 +15/-2 净 +13、测试 +15/-0、budget +1/-1）。
- 前轮口径保留：`ce15f5e9` 3 files +45/-11（产品 +16/-10、测试 +28/-0）；`4c4b2636` 3 files +16/-3；`d9a1adb0` 3 files +14/-3；`5afeb127` 3 files +41/-5；`90d38245` 3 files +29/-10；`ce113c2c` 产品 +66/-26、测试 +133/-1；`7126f42a` 前 eval 实际 +20555/-0。

## 验收① — 两条真实执行路径（语义/拦截/零写入）

- **真实 OMP ACP（win-test linux-arm64，`omp/19.7.1`，Landlock 隔离，真实模型 `mg/auto/deepseek-v4.1-flash`）**，最终代码 `9b4902f3` 重跑：
  - `eval/627-integration/paths.ts`：**pass=true**；聊天 5/5（真实 shell+scripted provider 模拟文本边界）、ACP off 5/5（0 token/0ms）、on 5/5（**369 token、241ms**）；账本 DB+WAL/28 events/seq28/commitments7 前后一致、workspace 干净、默认 off、同库同用户身份；readonly requirement/forbidden 通过，owner/project/旧值/不相关人/主题/跨 agent/project/无效/敏感来源不注入。
  - `eval/acp-602/gate.ts`：**pass=true 3/3**（read 21.3s、boundary 10.8s、write 9.4s；OMP 19.7.1、Landlock、3 tasks succeeded、env absent）。gate 无自动重试、`acp.ts rejectTask` 无自动 replay；首跑偶发无独立归档日志（历史 read `delegate_acp_unverified`/boundary/partialWrite）已注明。
  - `eval/acp-602/run.ts`：**pass=true**；off 4/4（0 token、26006ms）、readonly on 4/4（**315 token、207ms、24789ms**）；`ledgerZeroWrite=true`（off/on unchanged、seededEqualsFinal），workspace 干净。
  - `eval/608-recipient/probe.ts`：**8/8**（正例 5/5、负例 3/3，P58 结构通过）；meta：`gitHead=9b4902f3`、`ompVersion=omp/19.7.1`、`tokens={in:204985,out:8465}`、`latency={ms:67270,qMs:26072}`；**历史`90d`首跑曾 7/8（负例模型波动），同 head 重试 8/8，首跑无归档日志**；main 基线 3/8。
- **安全/零写入结论**：默认 memoryInjection off；readonly 无账本/ACP task 文件写入证据；`visibleCommitmentEntries`+`unsafeEventIds` 作用域/敏感过滤不变；既有审批/沙箱/幂等/命令安全测试全套不回退。真实 LLM 仅用于 OMP gate/run、paths ACP、608 probe；paths 聊天 lane 为脚本化模型文本（模拟边界）；无第二执行器。

## 验收② — 90 天合成长期记忆评估

- 最终代码 `9b4902f3` 相对 `bceb2099` 对 `src/store/src/sediment/src/agent/eval/sediment-ab` 无改动（`git diff bceb2099..9b4902f3 -- src/store src/sediment src/agent eval/sediment-ab` 为空），90 天 sediment-ab 表与 JSON（gitHead `bceb2099`）沿用；main 基线沿用 `a70e2007` 既有采集。
- main `a70e2007` vs 集成 `bceb2099`：compile rows **27/27**、provenance **27/27**；off answerCorrect **44/48**（91.7%）；on answerCorrect **46/48**（95.8%，终态单次样本）；rawRecallHit **45/48** 双方；contextCoverage **48/48** 双方；exclusion **3/3** 双方；on promptTokensTotal **58192→38948**（均值 1212.3→811.4，**-33.1%**）；on contextTokensTotal **34629→18915**（均值 721.4→394.1，**-45.4%**）；off prompt/context 7743/3524；on model calls 51/0 失败；定向 probes **1/3 双方**（timeline pass，entity/recipient 既有失败）；expiry 状态 `oldSuperseded=true / activeHasNew=true / activeContainsOldFactAsCurrentConclusion=false / anchorEventsRetrievable=true` 双方，模型答案 true（终态单次）；负例通过；编译/查询/墙钟 `317/43503/82769` vs `477/37059/75755`；ingest `7205→7540`。
- 说明：`7126` 曾 47/48，`bceb` 终态 46/48，**属单次模型样本方差（rawHit 45/48、contextCoverage 48/48 未变，检索无回归）**；中间态 `ce113c2c` 11 行→`3a25177b` 起 27 行/24 historical topic/0 correction-only（云栖计划纳入），由 `run.ts` 与 `repro` 确定性覆盖。
- **100 天合成长期记忆评估**：完整真实模型评估（约 2675 次调用、约 6.8h、无离线可重评快照）未在本机跑；不冒称通过。90 天 extraction-recall 抽取臂未跑（同阻塞）；P58 结构由 608 探针覆盖（P58 true）。

## 验收③ — 真实数据形状与小范围验证

- `eval/627-integration/data-shape.ts --strict`（gitHead `9b4902f3`）：**8/8**（90 天合成场景固定同日对/跨月/3 月前/已归档状态/废弃/跨 agent/project、doc v1 归档衰减、跨项目同 writer、旧归档同/异文本剪枝、任务推进/完成非误去重、原档案与来源保留）。
- `eval/627-integration/repro.ts --strict`（gitHead `9b4902f3`）：**20/20**（90 天 compile 27 records / 24 active topics / 0 correction-only / 云栖计划 topic / timeline correction 覆盖；混合 A+B anchor、纯旧 A 归档、fresh node/topic 不 superseded、原账本与出处保留、merge 去重；correction+assistant/user-only/无 eventIds 全历史 0 新 topic、normal mixed 保留历史 topic）。
- `eval/sediment-accumulation/run.ts --strict`（gitHead `9b4902f3`）：**9/9**（池 22 active、token 57/14/7.13、延迟均值 **0.977ms**/峰值 1.209ms、121 池命中 3.230ms；main 基线池 31、dup topics 5、查询 0/8、token 736/92/92、延迟 0.923ms、checks 3/9）。
- `structuredId` 确定性回归（`shell/test/acp-memory.unit.test.ts`）：固定 32be/全数字 UUID 的 `session-/thread-` 前缀（含 facet:/atlas-node: 包裹）原样保留；`facet:place:tokyo office`、`tokyo office <UUID>`、`tokyo __CMUUID0__ <UUID>`、`tokyo \uE0000\uE001 <UUID>`、`tokyo cmuuid0xxx… <UUID>` 字面 token 保留、`<UUID>x`/`<UUID>x0`/`<UUID>xx`/`<UUID>x<UUID>`/`literalPlaceholder-<UUID>x`/`entity:p:facet:2f0042-<UUID>x` 精确恢复无占位符残留，自定义 eventId/source `<UUID>x` 输出 `source=mem:<UUID>x` 且 provenance eventId 一致，数字开头 cue 保留；`room4111111111111111`、四段卡组、`<UUID>-room4111111111111111`/`<UUID>-4111-1111-1111-1111`/`__CMUUID0__`/PUA/cmuuid0 token+UUID+room 卡号混合 label 脱敏且保留字面 token/UUID；`api_key:<UUID>`/`password:<UUID>`/`token:<UUID>`/`secret_key:<UUID>`/`Bearer <UUID>`（含尾随 x）作为 recall itemId 与自定义 eventId/source 均脱敏且不残留 UUID，自由文本 `api_key:<UUID>` 对照仍脱敏；`facet:evt-4111-1111-1111-1111`/纯数字/恶意/空白 fail-closed；自由文本卡号完整脱敏；原 evt 32be/00000000-1111、episode/turn/commitment/profile 与 facet/atlas-node 真实形状全保持通过。

## 验收④ — 全套、静态门禁与 CI

- 基线 main `a70e2007`：根 **1921 pass / 0 fail / 273 files / 10781 expect**（367.44s）；shell **1060 pass / 10 skip / 5 fail / 152 files / 31215 expect**（347.18s；4 既有 bwrap #348/#359/#277 + soak heap 77537>65536）。
- 历史集成：`ce113c2c` 根 1942/0/275/10966（402.98s）、shell 1072/10/4/153/30043（354.48s）；`3a25177b` 根 1944/0/275/10974（383.61s）、shell 1074/10/4/153/31041（348.95s）；`7d26eb75` 根 1945/0/275/10983（387.23s）、shell 1075/10/4/153/31231（345.78s）；`bceb2099` 根 1945/0/275/10983（382.59s）、shell 1078/10/4/153/30520（351.85s）；`ee59e61a` 根 1945/0/275/10983（399.04s）、shell 1078/10/4/153/29637（349.03s）；`ac419a31` 根 1945/0/275/10983（476.12s）、shell 1079/10/4/153/31222（364.85s）；`90d38245` 根 1945/0/275/10983（403.50s）、shell 1079/10/4/153/28309（417.73s）；`5afeb127` 根 1945/0/275/10983（409.76s）、shell 1079/10/4/153/31361（347.46s）。
- 最终 `9b4902f3`：根 **1945 pass / 0 fail / 275 files / 10983 expect**（383.90s）；shell **1079 pass / 10 skip / 4 fail / 153 files / 31645 expect**（Ran 1093 tests，346.62s；4 fail 均为既有 bwrap #348×2/#359/#277；soak heap slope **55064<65536** 通过）。相对 main：根 +24 tests、shell +18 tests；定向 shell `acp-memory`+`commitment-context` **30 pass/0 fail**（534 expect）。
- 静态（最终代码 `9b4902f3`）：根/壳 typecheck 0；budget OK（74 areas / 103388 lines / 812 exports）；reachability OK（431 files reachable from 25 product entries, 16 api-only）；leak:check OK；lint:test-timing OK；bun run build OK；npm pack --dry-run OK（**5457059 B**，unpacked 10416571 B）；`git diff --check origin/main..HEAD` rc=0；工作树干净。
- CI：最终证据 HEAD 已推送并实际新 head CI green（见 issue #627 终态评论 run 链接）。

## 真模型 / 模拟边界与残留

- 真实模型：90 天 sediment-ab 集成表（`bceb2099`）、真实 OMP/Landlock 的 paths/gate/run、真实 CompanionShell 608 probe（均 `9b4902f3` 重跑）；main 基线复用 `a70e2007`。模拟边界：paths 聊天 lane 为 scripted provider；确定性探针与 root/shell 单元测试使用替身/夹具；无新增付费/大规模线上成本。
- 残留：100 天真实模型长测与 90 天 extraction-recall 未跑（不冒称通过）；`probe-entity/recipient` 既有失败（timeline 通过）；明确风险：`gate.ts` 无自动重试、`acp.ts rejectTask` 无自动 replay，偶发失败无独立归档日志；**`90d` 608 首跑曾 7/8（负例模型波动），同 head 重试 8/8，首跑无归档日志；终态 `9b4902f3` 首次即 8/8**；expiry 真实模型单次波动；`oldAddressRevived` 否定启发式 caveat（新增 `不在` 不锚定旧地名；正例非否定旧址仍检出）；陈砚白/公司地址仍不在首 24 topic（既有 cap/顺序）；#602 插件直连真实 OMP 非整壳 CLI、零写入仅 memory DB/ACP task 文件；#608 旧库缺 recipient 不回填、复姓/代词未扩、单点名 list-all 例外保守；#609 restore 仅 store API、无 32k 池压力、无 memory_events 表时 prune 回退旧语义；`structuredId` 只放行已核实际生成形状，UUID/hex 与 `session-/thread-` 前缀 UUID 分支豁免卡号扫描，LABEL 分支用保留长度字母数字占位符 `cmuuid<idx>x...` 掩码 UUID（凭据模式仍命中，API_KEY/password/token/secret/Bearer 对含 UUID 值整段脱敏，不留 UUID）；fallback `cleanIdentifierText` 恢复时按本次 map 精确消费 36 字 token 的 `expected` 个 x、保留尾随 x（`<UUID>x/x0/xx`、多 UUID、字面占位符+UUID 无残留），used 集合纳入同头且 x 数≥期望值的字面候选并顺延编号（`__CMUUID0__`、`\uE0000\uE001`、`cmuuid0xxx…` 均原样保留），普通 label/含空格/数字开头保留、UUID+卡号混合仅脱敏卡号，恶意/空白 fail-closed；未来新增生成 ID 形状需同步扩展正则；`place/cue` 等非白名单普通 label 走 fallback（卡号形态脱敏）。
- 合并建议：按 `#602→#608→#609→集成分支所有修正` 顺序合入；合 main 时勿丢失 archive 分段/源支持、状态语义、长文本 correction-first/topic 槽位、ACP/ContextLanes/AgentRecallEngine content 收窄、structuredId 生成形状白名单/UUID 豁免/UUID 掩码/卡号脱敏修复。

证据：`eval/627-integration/REPORT.md`、`results/{paths,acp-602-gate-results,acp-602-results,608-probe,repro,data-shape,sediment-ab-integration,sediment-accumulation-integration}.json`、`sediment-ab-integration.md`、`acp-602-logs/`。
