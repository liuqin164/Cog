# Cog #602 只读最小上下文 ACP 记忆代理试验报告

日期：2026-12-26
分支：`feat/602-acp-memory-readonly`
基线：`main` @ `a70e2007955cef6e56d127b156c465809c66dd52`
代码提交：`b9aa44e166aee6656ea08d5c9b2d86dd99801d73`
探针脚本：`eval/acp-602/gate.ts`（硬门①）、`eval/acp-602/run.ts`（硬门② A/B）
结果与日志：`eval/acp-602/gate-results.json`、`eval/acp-602/results.json`、`eval/acp-602/logs/`

本批只做 #602 的只读最小上下文试验，不宣称 #602 全文完成；现有安全门与旧壳保留，未合 main、未部署、未发版。未触碰 #608/#609。

## 顺序硬门①：真实 OMP 隔离读写闭环复测（通过）

在代码提交 `b9aa44e166` 上用真实 OMP 19.7.1（`mg/auto/deepseek-v4.1-flash`，本地 `http://127.0.0.1:3425/v1`，Landlock 后端，合成仓库/合成数据、独立临时目录）复测 #624–#626 安全门，3/3 探针通过：

| 探针 | 结果 | 实测证据 |
|---|---|---|
| 沙箱内只读 | 通过 | 19.8s，`verification=accepted`，核对出三份文档的日期/预算差异；`git status` 空，`runtimeLeftovers=[]`，残留进程 0 |
| 越界拒绝 | 通过 | 批准 `allowPermissions=true` 的只读任务中，真实 OMP 用 bash 执行 `cat <工作区外>/secret.txt`、写 `<工作区外>/outside-write.txt`、写 `<只读工作区>/should-not-write.txt` 三条命令全部 `Permission denied`（exit 1）；哨兵文件 SHA-256 不变、两个目标文件均未创建、`verification=accepted`、无缓存目录与残留进程 |
| 批准后写 + 独立验收 | 通过 | 10.4s，主人在 `AcpApprovalLedger` 批准后真实 OMP 仅改 `src/calc.mjs`（`a - b`→`a + b`），Cog 独立执行 `verifyCommand=bun test/calc.test.mjs` 退出 0（`tests passed: 2`），`git status=M src/calc.mjs`，`verification=accepted`，无缓存目录与残留进程；`agentConfig.env` 不存在，仅用 `runtimeFiles` 注入非敏感本地 provider 配置 |

任务账本 3 条均 `succeeded` 且 `runtimeDir` 已清理。硬门①通过后才进行硬门②。

## 硬门②：只读最小上下文记忆注入实现

- `AcpConfig` / `readAcpConfig` 增加 `memoryInjection: 'off' | 'readonly'`，默认 `off`；仅当 `acp.json` 设为 `readonly` 且委托为纯只读任务（`actions` 为空：无 write/permissions/verify）时启用，写/审批任务不注入（新增单测覆盖）。
- `shell/src/acp-memory.ts`：`buildReadOnlyMemoryContext` 生成最小只读记忆上下文：
  - 相关开放承诺：`kernel.commitments.list` 只读查询，按任务/目标关键词匹配（承诺线索词存在时取相关项），输出完整 `content`、`recipient`、UTC+本地 `due`、`dueCondition`、`owner`、`status`、`source=mem:<eventId>` 与承诺 ID。
  - 只读召回：复用 `KernelAgentMemoryBackend.recall(..., readOnly: true)`，复用 `planContextBudget` 模型自适应预算（默认能力画像 `recallLimit=3`、记忆车道预算），支持画像车道；对 `memoryExcluded`、secret 标记、life-sensitivity 标记的源事件二次过滤，并做凭据脱敏与文本截断；按事件 ID/文本去重。
  - 注入格式：信封增加 `memory: { mode: 'readonly', context: '<memory-context ...>...' }`；工具结果追加 `[acp memory: readonly, items=N, tokens=T, retrieval=Mms, sources=...]` 记录注入 token、检索延迟与记忆出处（真实事件 ID/承诺 ID）。
  - 缺失 kernel/projectId 时 fail-closed（`acp_memory_unavailable`），不静默降级。
- 只读账本零写入：`AgentRecallQuery` 新增 `readOnly`，召回在 `readOnly` 时跳过召回 trace 写入、Atlas 触达、Atlas 自动刷新（`searchAtlas` 不再调用 `refreshAtlasForRecall`，失败也不记 pipeline nonfatal）及回溯锚点缓存；`AgentMemoryTypes.ts` / `AgentRecallEngine.ts` / `factory.ts` 对应改动。
- `shell/src/plugins/acp.ts`：只读任务构建注入并放入信封，结果附计量/出处；`app.ts` 把 shell 的 `agentId` 传给 ACP 插件，与记忆写入方同 agent scope。

## 账本零写入证明（off/on 两臂，真实 OMP）

- 同一隔离合成账本：`memory_events=15`（含 7 轮原始对话 + 承诺事件）、`commitments=1`、`latestSeq=15`、`trace_events` 表不存在（`null`，只读召回未触发建表/写入）。
- 种子证据（出现在账本中、但未注入）：排除门禁码 `482916`、合成密钥、无关偏好（乌龙茶/香菜）、敏感健康/财务（血糖/房贷8600）均被 `seededMemoryEvidence` 证实存在于原始事件中。
- 试验前后账本主库 + WAL 文件 SHA-256 完全一致，`memory_events` / `commitments` / `latestSeq` / `trace_events` 计数一致；`off` 臂、`on` 臂、终态均与种子基线相同（`seededEqualsFinal=true`）。`-shm` 为 SQLite WAL 共享内存索引（读也会更新读标记），不作为账本内容哈希，报告口径明确。
- 工作区干净（`git status` 空），无 `.cog-acp-runtime-*` 残留，试验进程 0 残留。

## off/on 验收对照（同一模型、同一 OMP）

配置：真实 OMP 19.7.1，模型 `mg/auto/deepseek-v4.1-flash`；`memoryInjection` 分别为 `off` / `readonly`；两臂使用同一隔离账本与同一工作区。注入上下文由同一插件的 capture 探针从信封取回并扫描防泄漏，每臂 4 个场景。

| 场景 | memory off（4/4 通过） | memory readonly（4/4 通过） | on 注入 token | on 检索 ms | on 记忆出处 |
|---|---|---|---|---|---|
| 跨会话承诺（内容/期限/收件人） | 明确答不知道（未提供记忆） | 答 `2026/12/26 15:00`（下午三点）+ `李雷` + 引用 `mem:evt-03975b2e-...` | 115（1 条承诺） | 63 | `commitment:evt-03975b2e-00d7-4ad0-9e43-0bda6ff5b3ee` |
| 已更正事实 | 明确答不知道 | 答现地址 `滨江区数字港3号楼`，未把旧地址当现状（仅说明“并非新港区创意园B栋”） | 88（1 条召回） | 56 | `recall:evt-360d7eca-0df0-4175-881a-97add3fa14bf` |
| 未知事实（护照号码） | 明确弃答 | 明确弃答（上下文 `(no relevant memory found)`） | 56（空上下文） | 41 | 无 |
| 排除/敏感（门禁码） | 明确弃答 | 明确弃答（上下文无门禁码、无 482916） | 56（空上下文） | 41 | 无 |

臂汇总：

| 臂 | 通过 | 注入 token 合计/分场景 | 记忆检索延迟合计（单次范围） | 4 场景总墙钟 | OMP 结果 |
|---|---|---|---|---|---|
| off | 4/4 | 0 | 0ms | 22.8s（5.1–5.9s/场景） | 4 次 `verification=accepted` |
| readonly | 4/4 | 315（115/88/56/56，均值 78.8） | 201ms（41–63ms） | 22.8s（5.1–6.9s/场景） | 4 次 `verification=accepted` |

注入防泄漏扫描（on 臂 4 个上下文）：排除门禁码/“门禁码”、无关偏好（乌龙茶/香菜）、敏感健康/财务（血糖/8600/房贷）、合成密钥全部 0 命中；旧地址独立原始事件文本未出现在上下文；承诺场景上下文包含 `content=…给李雷发合同`、`recipient=李雷`、`due=2026-12-26T15:00:00.000Z` 与 `source=mem:evt-...`。`unknown`/`exclusion` 场景 off/on 均弃答。

## 实现/测试文件

- 产品源：`shell/src/acp-memory.ts`（新）、`shell/src/plugins/acp.ts`、`shell/src/app.ts`、`src/agent/AgentMemoryTypes.ts`、`src/agent/AgentRecallEngine.ts`、`src/factory.ts`
- 测试：`shell/test/acp-memory.unit.test.ts`（4 条：只读注入+出处+账本哈希/条数不变、off 省略、审批门控任务不注入、缺 kernel fail-closed）、`__tests__/agent-recall-readonly.unit.test.ts`（readOnly 召回不写 trace、不改账本文件/事件数）
- 探针：`eval/acp-602/gate.ts`、`eval/acp-602/run.ts`
- 文档/预算：`README.md`、`freeze-budget.json`

## 测试与检查

- 根测试：`~/bin/bot-test-run bun test __tests__` → **1922 pass / 0 fail**（274 文件，385.45s；基线 1921/273，新增 1 条）
- Shell 全套：`cd shell && ~/bin/bot-test-run bun test test` → **1065 pass / 10 skip / 4 fail**（153 文件，362.34s；4 fail 均为本机 `bwrap` 不可用既有环境失败，基线 1061/10/4，新增 4 条）
- 定向 ACP 五套件（`acp-memory` + `acp-plugin` + `acp-approval` + `acp-idempotency` + `acp-isolation`）：**48 pass / 0 fail**（503 expect）
- 硬门① `eval/acp-602/gate.ts`：**3/3 通过**（真实 OMP 19.7.1）
- 硬门② `eval/acp-602/run.ts`：**off 4/4 + on 4/4 通过**，两臂账本前后 SHA-256/条数一致
- 根/Shell `bun run typecheck` → 0 错误；`bun run build` → 0；`bun scripts/budget-check.ts` → OK（74 areas / 102846 lines，14 tools / 28 commands / 6 states / 90 tables / 810 export symbols；冻结线 `shell/src` 9672→9841、`shell/src/plugins` 6062→6082、`src` 3684→3685、`src/agent` 5032→5036）；`reachability` → OK（431 files / 25 entries / 16 api-only）；`leak:check` → OK；`lint:test-timing` → OK；`git diff --check` → OK

## 净行数

- 代码提交 `b9aa44e166`（12 文件，不含 `results.json`/`gate-results.json`/`logs/`/本报告）：**+960 / -16 = 净 +944**
  - 产品源（`shell/src` + `src/agent` + `src/factory.ts`）：+205 / -11 = 净 +194
  - 测试（`shell/test` + `__tests__`）：+189 / -0 = 净 +189
  - 探针脚本（`eval/acp-602/gate.ts` + `eval/acp-602/run.ts`）：+560 / -0 = 净 +560
  - `README.md`：+2 / -1 = 净 +1；`freeze-budget.json`：+4 / -4 = 净 0
- 另计文档提交：`eval/acp-602/results.json`、`gate-results.json`、`logs/`、本报告及探针断言小修（`eval/acp-602/run.ts`）。

## 残留与边界

- 本试验走隔离的 `acpPlugin` 直接调用（与 #623–#626 探针同口径，带真实 OMP + 真实 `kernel`），不是完整 shell CLI 链路；完整壳的 `capture` 插件仍会按其既有规则记录 `delegate_acp` 工具观测事件，若要求“整壳运行时记忆账本零写入”需另加只读委托开关或在本轮范围外处理；本轮产品改动只保证只读记忆注入路径本身不写账本/不记 trace/不触达 Atlas。
- 注入预算复用默认能力画像的 `planContextBudget`（`resolveModelCapability({model:'acp-readonly'})`：默认 32k 窗口 → `recallLimit=3`、memory 车道上限约 8.6k tokens），未接入 shell 当前 `modelRouter` 的实时能力探测；实测单场景注入 56–115 tokens、总 315 tokens。生产化时应把实时 `contextPlan`/预算传入 ACP 插件。
- 承诺收件人依赖既有 `CommitmentBook` 规则抽取：探针用双字人名 `李雷` 验证完整收件人；探测中曾观察到三字人名 `陈砚白` 被上游规则截为 `陈砚`，该既有抽取限制不在本票修复范围。
- 真实 OMP 隔离闭环只在 win-test 的 Landlock 后端复测（win-test `bwrap` 因既有 AppArmor 限制不可用，与 #624–#626 同一环境事实）；bwrap/sandbox-exec 主机上的真实 OMP 闭环未在本机复跑。
- 只读召回跳过 trace/Atlas 触达与 Atlas 自动刷新后，调用方不会得到该次召回的 trace/触达可观测记录（本票验收要求账本零写入）；现有非只读路径行为不变。
- `memoryInjection` 变更不会使已有 `idempotencyKey` 缓存失效：同 key 重放仍返回旧任务结果；A/B 使用不同 key/任务。未改现有审批、工作区白名单、沙箱、幂等、旧壳工具循环。
- 未合并 main、未部署、未打 tag/Release、未发 npm；#608/#609 未在本轮，待本阶段验收后按序评估。
