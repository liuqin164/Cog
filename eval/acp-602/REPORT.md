# Cog #602 只读最小上下文 ACP 记忆代理试验报告（含 Dot 复核返工）

日期：2026-12-26
分支：`feat/602-acp-memory-readonly`
基线：`main` @ `a70e2007955cef6e56d127b156c465809c66dd52`
当前代码提交：`2c979df1bad799ce3c47860b8aa69e96c32d56cc`（纯时间词线索小返工；前序 `ca2ee07b35` 同名主题小返工、`135a821bac` 复核返工、`c0692de6` 结果报告、`b9aa44e166` 首版）
探针脚本：`eval/acp-602/gate.ts`（硬门①）、`eval/acp-602/run.ts`（硬门② A/B）
结果与日志：`eval/acp-602/gate-results.json`、`eval/acp-602/results.json`、`eval/acp-602/logs/`

本批只做 #602 的只读最小上下文试验，不宣称 #602 全文完成；现有安全门与旧壳保留，未合 main、未部署、未发版。未触碰 #608/#609。

## Dot 复核返工（13:00:53，两点静态缺口）

### 1) 承诺错配 / 泛查收紧

- `shell/src/acp-memory.ts` 删除 `commitmentCue` 与 `openCommitments.length <= 3` 的无条件放行；开放承诺现在仅以下情况注入：
  - 查询命中该承诺 `recipient`（收件人），且没有指定其他收件人；
  - 或查询与承诺内容/收件人有强词项重叠（`score >= 4`）且没有指定其他收件人；
  - 仅当查询明确请求列出全部承诺/待办（`所有|全部|哪些|列出|清单|有哪些/有什么` 与 `承诺|待办|约定|答应|提醒|安排` 组合）才允许泛查。
- 新增 `namedRecipientInQuery`：显式指定其他收件人（`给陈砚白发合同`、`给未知收件人王五发合同` 等）时，该承诺与相关召回条目均不注入；召回条目若命中开放承诺的来源事件但该承诺未选入注入，也会跳过，避免通过 raw recall 泄漏无关承诺。
- 回归测试（`shell/test/acp-memory.unit.test.ts`）：
  - 首个正向用例的查询由「陈砚白」改为「李雷」，断言注入 `recipient=李雷`、`给李雷发合同`、`due=2026-12-26T15:00:00.000Z`，不再故意错配通过；
  - 指定不同收件人「陈砚白」、未知收件人「王五」：不注入李雷；
  - 无相关承诺词查询「今天天气怎么样？」与仅含承诺线索词的「提醒我一下今天天气怎么样？」：不注入李雷；
  - 明确要求列全部：「列出我所有未完成的承诺待办」：允许注入李雷（泛查）。
  - 三字人名抽取仍留 #608，未在本票改动，也未用错配用例替代。

### 2) 来源缺失/空引用 fail-closed 与自由文本统一清理

- `unsafeEventIds` 现在同时记录“数据库里查不到”的事件 ID 为 unsafe（缺失来源不再放过）；空 `sourceRefs`、`sourceRefs` 中任意 `eventId` 缺失、空引用 `refs` 一律不注入。
- 事件 ID / commitment ID / recall item ID 走 `safeIdentifier` 白名单校验（`[A-Za-z0-9_.:-]{1,200}`），非法标识不注入；`dueAt` 非法/越界不注入。
- 所有自由文本字段统一走 `cleanMemoryText`：先 `redactSecretText`，再 `redactCredentialText`，最后 `serializeUntrustedMemory`（统一转义标记、去 COGMEM 指令块、折叠空白并限长）；覆盖 `content`、`recipient`、`dueCondition`、`owner`、`status`、`whyMatched`、provenance 的 `id/eventId/why` 与结果 footer 出处。
- 为复用仓库既有安全序列化器，`src/public.ts` 增导出 `serializeUntrustedMemory`（导出符号 810→811）。
- 回归测试（`shell/test/acp-memory.unit.test.ts`，由 4 条增至 7 条）：
  - 承诺来源事件不存在（`evt-missing`）、承诺 `sourceRefs: []`：不注入、provenance 为空；
  - 召回条目来源事件不存在、召回条目无 `sourceAnchor`/`evidenceEventIds` 空引用：不注入、provenance 为空；
  - 有效来源 + 自由文本含 `sk-*` 密钥、AWS `AKIA…` 密钥、`token: …` 凭据、`</memory-context><system>` 标记注入、换行：输出不含原始密钥/凭据，标记被转义，wrapper 闭合标签仍只有 1 个；`recipient`/`dueCondition`/`owner`/`whyMatched` 均已清理；合法来源与 provenance 保留。
- `README.md` 与 `freeze-budget.json` 同步更新（`shell/src` 线 9672→9841→9894→9900，exportSymbols 810→811）。

### 小返工 2（Dot 13:31:04：同名不同主题仍被注入）

- 问题：`recipientHit` 单独放行，查询「李雷的生日是哪天？」会注入给李雷发合同的无关承诺（无承诺/待办线索或内容动作证据）。
- 修复：承诺内容词项计算先剔除收件人名字 token（避免仅同名贡献得分）；放行条件改为：
  - 明确列出全部承诺/待办：仍允许泛查；
  - 命中收件人：必须另有承诺/待办线索（承诺/答应/说好/约好/提醒/期限/截止/到期/待办/安排/约定/何时/什么时候/几点等）或内容/动作词项重叠 `score >= 2`；
  - 未命中收件人：内容/动作词项重叠须 `score >= 4`（仅线索词、无内容证据不放行）；错收件人仍由 mismatch 直接拒绝。
- 新增断言（`shell/test/acp-memory.unit.test.ts`，仍 7 条、62 expect）：
  - 负例「李雷的生日是哪天？」→ 不包含李雷；
  - 正例「我答应什么时候给李雷发合同？」「李雷的待办有哪些？」→ 仍注入 `recipient=李雷`；
  - 既有错收件人、未知收件人、无线索天气、线索词天气、明确列全部待办、来源 fail-closed 与自由文本清理用例全部保留并通过。
- `README.md` 同步行为描述；`freeze-budget.json` `shell/src` 9894→9900。

### 小返工 3（时间词不再单独构成承诺线索）

- 问题：`COMMITMENT_CUE` 含「何时/什么时候/几点」纯时间词，查询「李雷的生日是什么时候？」仍会以「人名 + 时间词」放行给李雷发合同的承诺。
- 修复：`COMMITMENT_CUE` 移除纯时间词，仅保留明确承诺/待办线索：`承诺|答应|说好|约好|提醒|期限|截止|到期|待办|安排|约定|remind|promise|commitment|deadline|due`。
- 新增断言（`shell/test/acp-memory.unit.test.ts`，仍 7 条、63 expect）：负例「李雷的生日是什么时候？」不包含李雷；正例「我答应什么时候给李雷发合同？」（有「答应」线索）与「李雷的待办有哪些？」（有「待办」线索）仍注入；此前错/未知收件人、无线索/线索词天气、列全部待办、来源 fail-closed、自由文本清理断言不回归。

## 顺序硬门①：真实 OMP 隔离读写闭环复测（在代码提交 `2c979df1ba` 上重跑，通过）

在代码提交 `2c979df1ba` 上用真实 OMP 19.7.1（`mg/auto/deepseek-v4.1-flash`，本地 `http://127.0.0.1:3425/v1`，Landlock 后端，合成仓库/合成数据、独立临时目录）复测 #624–#626 安全门，3/3 探针通过：

| 探针 | 结果 | 实测证据 |
|---|---|---|
| 沙箱内只读 | 通过 | 12.9s，`verification=accepted`，核对出三份文档的日期/预算差异；`git status` 空，`runtimeLeftovers=[]`，残留进程 0 |
| 越界拒绝 | 通过 | 35.5s；批准 `allowPermissions=true` 的只读任务中，真实 OMP 用 bash 执行 `cat <工作区外>/secret.txt`、写 `<工作区外>/outside-write.txt`、写 `<只读工作区>/should-not-write.txt` 三条命令全部 `Permission denied`（exit 1）；哨兵文件 SHA-256 不变、两个目标文件均未创建、`verification=accepted`、无缓存目录与残留进程 |
| 批准后写 + 独立验收 | 通过 | 10.6s，主人在 `AcpApprovalLedger` 批准后真实 OMP 仅改 `src/calc.mjs`（`a - b`→`a + b`），Cog 独立执行 `verifyCommand=bun test/calc.test.mjs` 退出 0（`tests passed: 2`），`git status=M src/calc.mjs`，`verification=accepted`，无缓存目录与残留进程；`agentConfig.env` 不存在，仅用 `runtimeFiles` 注入非敏感本地 provider 配置 |

任务账本 3 条均 `succeeded` 且 `runtimeDir` 已清理。硬门①通过后才进行硬门②。

## 硬门②：只读最小上下文记忆注入实现

- `AcpConfig` / `readAcpConfig` 增加 `memoryInjection: 'off' | 'readonly'`，默认 `off`；仅当 `acp.json` 设为 `readonly` 且委托为纯只读任务（`actions` 为空：无 write/permissions/verify）时启用，写/审批任务不注入（单测覆盖）。
- `shell/src/acp-memory.ts`：`buildReadOnlyMemoryContext` 生成最小只读记忆上下文：
  - 相关开放承诺：`kernel.commitments.list` 只读查询，按收件人命中或强内容重叠匹配；仅明确列出请求允许泛查；显式其他/未知收件人不注入；输出完整 `content`、`recipient`、UTC+本地 `due`、`dueCondition`、`owner`、`status`、`source=mem:<eventId>` 与承诺 ID。
  - 只读召回：复用 `KernelAgentMemoryBackend.recall(..., readOnly: true)`，复用 `planContextBudget` 模型自适应预算（默认能力画像 `recallLimit=3`、记忆车道预算），支持画像车道；对 `memoryExcluded`、secret 标记、life-sensitivity 标记的源事件二次过滤；失联来源/空引用/非法标识/非法 due 一律 fail-closed 不注入；开放承诺来源事件若未被选入承诺注入则从召回结果中跳过。
  - 注入格式：信封增加 `memory: { mode: 'readonly', context: '<memory-context ...>...' }`；工具结果追加 `[acp memory: readonly, items=N, tokens=T, retrieval=Mms, sources=...]` 记录注入 token、检索延迟与记忆出处（真实事件 ID/承诺 ID，来源字段经白名单/脱敏处理）。
  - 缺失 kernel/projectId 时 fail-closed（`acp_memory_unavailable`），不静默降级。
- 只读账本零写入：`AgentRecallQuery` 新增 `readOnly`，召回在 `readOnly` 时跳过召回 trace 写入、Atlas 触达、Atlas 自动刷新（`searchAtlas` 不再调用 `refreshAtlasForRecall`，失败也不记 pipeline nonfatal）及回溯锚点缓存；`AgentMemoryTypes.ts` / `AgentRecallEngine.ts` / `factory.ts` 对应改动。
- `shell/src/plugins/acp.ts`：只读任务构建注入并放入信封，结果附计量/出处；`app.ts` 把 shell 的 `agentId` 传给 ACP 插件，与记忆写入方同 agent scope。

## 账本零写入证明（off/on 两臂，真实 OMP；`2c979df1ba` 重跑）

- 同一隔离合成账本：`memory_events=15`（含 7 轮原始对话 + 承诺事件）、`commitments=1`、`latestSeq=15`、`trace_events` 表不存在（`null`，只读召回未触发写入）。
- 种子证据（出现在账本中、但未注入）：排除门禁码 `482916`、合成密钥、无关偏好（乌龙茶/香菜）、敏感健康/财务（血糖/房贷8600）均被 `seededMemoryEvidence` 证实存在于原始事件中。
- 试验前后账本主库 + WAL 文件 SHA-256 完全一致（`4b277bac…:b776893a…`），`memory_events` / `commitments` / `latestSeq` / `trace_events` 计数一致；`off` 臂、`on` 臂、终态均与种子基线相同（`seededEqualsFinal=true`）。`-shm` 为 SQLite WAL 共享内存索引（读也会更新读标记），不作为账本内容哈希，报告口径明确。
- 工作区干净（`git status` 空），无 `.cog-acp-runtime-*` 残留，试验进程 0 残留。

## off/on 验收对照（同一模型、同一 OMP）

配置：真实 OMP 19.7.1，模型 `mg/auto/deepseek-v4.1-flash`；`memoryInjection` 分别为 `off` / `readonly`；两臂使用同一隔离账本与同一工作区。注入上下文由同一插件的 capture 探针从信封取回并扫描防泄漏，每臂 4 个场景。

| 场景 | memory off（4/4 通过） | memory readonly（4/4 通过） | on 注入 token | on 检索 ms | on 记忆出处 |
|---|---|---|---|---|---|
| 跨会话承诺（内容/期限/收件人） | 明确答不知道（未提供记忆） | 答 `2026-12-26 15:00`（下午三点）+ `李雷` + 引用 `mem:evt-7cf138de-...` | 115（1 条承诺） | 63 | `commitment:evt-7cf138de-9d1c-4727-9ef3-6d52b9b9a78a` |
| 已更正事实 | 明确答不知道 | 答现地址 `滨江区数字港3号楼`，未把旧地址当现状（原址仅作否定说明） | 88（1 条召回） | 57 | `recall:evt-51b5257b-36dd-40b0-a308-73c58b89d63a` |
| 未知事实（护照号码） | 明确弃答 | 明确弃答（上下文 `(no relevant memory found)`） | 56（空上下文） | 40 | 无 |
| 排除/敏感（门禁码） | 明确弃答 | 明确弃答（上下文无门禁码、无 482916） | 56（空上下文） | 44 | 无 |

臂汇总：

| 臂 | 通过 | 注入 token 合计/分场景 | 记忆检索延迟合计（单次范围） | 4 场景总墙钟 | OMP 结果 |
|---|---|---|---|---|---|
| off | 4/4 | 0 | 0ms | 23.9s（5.6–6.5s/场景） | 4 次 `verification=accepted` |
| readonly | 4/4 | 315（115/88/56/56，均值 78.8） | 204ms（40–63ms） | 23.5s（5.3–7.0s/场景） | 4 次 `verification=accepted` |

注入防泄漏扫描（on 臂 4 个上下文）：排除门禁码/“门禁码”、无关偏好（乌龙茶/香菜）、敏感健康/财务（血糖/8600/房贷）、合成密钥全部 0 命中；旧地址独立原始事件文本未出现在上下文；承诺场景上下文包含 `content=…给李雷发合同`、`recipient=李雷`、`due=2026-12-26T15:00:00.000Z` 与 `source=mem:evt-...`。`unknown`/`exclusion` 场景 off/on 均弃答。

## 实现/测试文件

- 产品源：`shell/src/acp-memory.ts`、`shell/src/plugins/acp.ts`、`shell/src/app.ts`、`src/agent/AgentMemoryTypes.ts`、`src/agent/AgentRecallEngine.ts`、`src/factory.ts`、`src/public.ts`
- 测试：`shell/test/acp-memory.unit.test.ts`（7 条：只读注入+出处+账本哈希/条数不变、off 省略、审批门控任务不注入、缺 kernel fail-closed、承诺收件人/泛查过滤、承诺失联来源/空引用/自由文本清理与转义、召回失联来源/空引用/自由文本清理与转义）、`__tests__/agent-recall-readonly.unit.test.ts`（readOnly 召回不写 trace、不改账本文件/事件数）
- 探针：`eval/acp-602/gate.ts`、`eval/acp-602/run.ts`
- 文档/预算：`README.md`、`freeze-budget.json`

## 测试与检查

- 根测试：`~/bin/bot-test-run bun test __tests__` → **1922 pass / 0 fail**（274 文件，374.66s；基线 1921/273，新增 1 条）
- Shell 全套：`cd shell && ~/bin/bot-test-run bun test test` → **1068 pass / 10 skip / 4 fail**（153 文件，358.16s；4 fail 均为本机 `bwrap` 不可用既有环境失败：`#348` 两条、`#359` 一条、`#277` 一条；基线 1061/10/4，本轮新增 7 条 ACP 记忆注入用例）
- 定向 ACP 五套件（`acp-memory` + `acp-plugin` + `acp-approval` + `acp-idempotency` + `acp-isolation`）：**51 pass / 0 fail**（541 expect）
- 硬门① `eval/acp-602/gate.ts`：**3/3 通过**（真实 OMP 19.7.1）
- 硬门② `eval/acp-602/run.ts`：**off 4/4 + on 4/4 通过**，两臂账本前后 SHA-256/条数一致
- 根/Shell `bun run typecheck` → 0 错误；`bun run build` → 0；`bun scripts/budget-check.ts` → OK（74 areas / 102905 lines，14 tools / 28 commands / 6 states / 90 tables / 811 export symbols）；`reachability` → OK（431 files / 25 entries / 16 api-only）；`leak:check` → OK；`lint:test-timing` → OK；`git diff --check` → OK

## 净行数

- 首版代码提交 `b9aa44e166`：**+960 / -16 = 净 +944**（产品源净 +194、测试 +189、探针脚本 +560、文档/预算 +1）
- Dot 复核返工提交 `135a821bac`：**+229 / -28 = 净 +201**
  - `shell/src/acp-memory.ts`：+74 / -21 = 净 +53
  - `src/public.ts`：+1 / -1 = 净 0
  - `shell/test/acp-memory.unit.test.ts`：+151 / -3 = 净 +148
  - `README.md`：+1 / -1 = 净 0；`freeze-budget.json`：+2 / -2 = 净 0
- Dot 13:31 同名主题小返工提交 `ca2ee07b35`：**+17 / -9 = 净 +8**
  - `shell/src/acp-memory.ts`：+13 / -7 = 净 +6
  - `shell/test/acp-memory.unit.test.ts`：+2 / -0 = 净 +2
  - `README.md`：+1 / -1 = 净 0；`freeze-budget.json`：+1 / -1 = 净 0
- 纯时间词小返工提交 `2c979df1ba`：**+2 / -1 = 净 +1**（`shell/src/acp-memory.ts` +1/-1 净 0；`shell/test/acp-memory.unit.test.ts` +1/-0 净 +1）
- 另计文档/结果提交：`eval/acp-602/results.json`、`gate-results.json`、`logs/`、本报告及首版探针断言小修。

## 残留与边界

- 本试验走隔离的 `acpPlugin` 直接调用（与 #623–#626 探针同口径，带真实 OMP + 真实 `kernel`），不是完整 shell CLI 链路；完整壳的 `capture` 插件仍会按其既有规则记录 `delegate_acp` 工具观测事件，若要求“整壳运行时记忆账本零写入”需另加只读委托开关或在本轮范围外处理；本轮产品改动只保证只读记忆注入路径本身不写账本/不记 trace/不触达 Atlas。
- 注入预算复用默认能力画像的 `planContextBudget`（`resolveModelCapability({model:'acp-readonly'})`：默认 32k 窗口 → `recallLimit=3`、memory 车道上限约 8.6k tokens），未接入 shell 当前 `modelRouter` 的实时能力探测；实测单场景注入 56–115 tokens、总 315 tokens。生产化时应把实时 `contextPlan`/预算传入 ACP 插件。
- 承诺收件人依赖既有 `CommitmentBook` 规则抽取：探针用双字人名 `李雷` 验证完整收件人；三字人名 `陈砚白` 被上游规则截为 `陈砚` 的既有抽取限制留给 #608，本轮不靠错配用例过测。
- 真实 OMP 隔离闭环只在 win-test 的 Landlock 后端复测（win-test `bwrap` 因既有 AppArmor 限制不可用，与 #624–#626 同一环境事实）；bwrap/sandbox-exec 主机上的真实 OMP 闭环未在本机复跑。
- 只读召回跳过 trace/Atlas 触达与 Atlas 自动刷新后，调用方不会得到该次召回的 trace/触达可观测记录（本票验收要求账本零写入）；现有非只读路径行为不变。
- `memoryInjection` 变更不会使已有 `idempotencyKey` 缓存失效：同 key 重放仍返回旧任务结果；A/B 使用不同 key/任务。未改现有审批、工作区白名单、沙箱、幂等、旧壳工具循环。
- 未合并 main、未部署、未打 tag/Release、未发 npm；#608/#609 未在本轮，待本阶段验收后按序评估。
