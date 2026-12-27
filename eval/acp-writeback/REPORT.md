# Cog #628 ACP 受控结果回写报告

日期：2026-12-27
分支：`feat/628-acp-writeback`
基线：`main` @ `6b96792a973161b04ff9ce2d248910dbc7c7071c`
探针脚本：`eval/acp-writeback/run.ts`
结果与日志：`eval/acp-writeback/results.json`、`eval/acp-writeback/logs/`

## 实现

- 新增 `shell/src/acp-writeback.ts`：
  - `acp.json` 的 `writeback` 开关默认 `off`，`verified` 时启用；启用时委托请求加入需主人一次性审批的 `writeback` 动作（复用 #625 `AcpExecutionRequest` 规范化摘要/审批绑定，任何参数或开关变化都会失效；`write`/`verifyCommand` 沙箱行为不变，不扩写委托、不新增 executor、旧壳保留）。
  - 外部 agent 结果只作提议：仅解析结果中 ```` ```cog-writeback ```` 围栏代码块内的 JSON 数组；正文与围栏外文本不落账；格式由信封 `writeback.guide` 告知。
  - 逐条独立验证，不以 `verifyCommand` 退出 0 整体升级 ACP 自述：
    - `fact`：必须有 subject、宿主可验证来源（`file` 相对工作区 canonical 路径/存在性/逐字引用+sha256，或 `tool`/`observation` 引用宿主 `git`/`verify`/`task` 证据文本中的逐字引用）及 subject 同时出现在内容与证据；`session` 自述直接拒绝 `fact_unverified`。
    - `inference`：唯一允许 `session` 自述的类型，始终写入 `[推断]` 前缀、`sourceType=llm_inference`、`verification=agent_session_report`。
    - `commitment`：必须有 owner（user/agent/third-party）、recipient、宿主可验证来源与逐字引用，且 recipient 出现在内容与引用；`session` 拒绝 `commitment_unverified`。
    - `state`：必须有 subject、`observedAt` ISO 观测时点、宿主可验证来源与逐字引用；`session` 拒绝 `state_unverified`。
  - 来源缺失/非法/越界、文件缺失、引用不匹配、主体或收件人不匹配、金额不一致/模糊/无法核验、否定语义不一致/模糊/无法核验、凭据内容、排除内容一律 fail-closed 拒绝，不写记忆账本。
  - 被接受条目写入 Cog 账本：`kernel.recordRawEvent`（`memory_write`，metadata `writebackKind`、`writebackProposalHash`、`writebackTaskId`、`writebackAgent`、`writebackSessionId`、`writebackProvenance` 含来源类型/出处/逐字引用/sha256/evidenceDigest/verification/verifiedAt/subject/owner/recipient/observedAt）并 `compileMemory`（对应 sourceType）同步编译；推断/承诺/状态分别带 `[推断]`/`[承诺]`/`[状态]` 前缀与责任人/收件人/观测时点。
  - 排除与凭据：提议全字段先做 `redactSecretText`+`scanCredentials`+`redactCredentialText` 检查，命中凭据直接拒绝 `credential_content`；对照项目 `memoryExcluded` 原始事件全文/核心/≥3 位数字 token 检查，命中拒绝 `excluded_content`；失败不落账；落账字段统一走凭据脱敏与 `serializeUntrustedMemory`。
  - 幂等与防重放：新增 `AcpWritebackLedger`（`<dataDir>/acp-writeback.json`，0600 原子写，损坏/不可读 fail-closed 拒绝委托：`writeback_ledger_unusable`）；已接受提议按内容+来源摘要（不含 `proposalId`/`claimId`）去重，重复/重放返回 duplicate 不重复写；复用 #626 任务账本缓存与重启对账，同 idempotencyKey 重放或新插件实例/重启返回缓存不重复落账。
  - 宿主唯一写入者：外部 agent 仍只在 #624 只读沙箱（`writeback` 不算 `write` 动作，工作区保持只读），不直写账本/soul/凭据；所有写入在宿主 `acpPlugin` 完成。
- `shell/src/acp-approval.ts`：`ACP_APPROVAL_ACTIONS` 追加 `writeback`。
- `shell/src/plugins/acp.ts`：读取 `writeback` 配置；启用时要求 kernel/projectId 与可读回写账本；请求动作加入 `writeback`；信封写入回写 guide；宿主采集 `git` 与 `verify` 证据；结果附 `[acp writeback: mode=verified, accepted=..., rejected=..., duplicate=...]` 逐条状态（不含原文/凭据）；带 approvalId 时即使无动作也校验审批，避免换开关复用旧审批。
- 文档/预算：`README.md` 增补受控回写与 `acp-writeback.json` 说明；`freeze-budget.json` 同步 `shell/src`/`shell/src/plugins` 行数。

## 真实 OMP/ACP 探针（8/8 通过）

`eval/acp-writeback/run.ts`：真实 OMP 19.7.1（`mg/auto/deepseek-v4.1-flash`，本地 `http://127.0.0.1:3425/v1`，Landlock 沙箱）+ 真实 `MemoryKernel`，经 `acpPlugin` 工具直接调用（同 #602/#626 口径，不经完整 shell capture 层）。

| 探针 | 结果 | 定向证据 |
|---|---|---|
| `verifiedFactProvenance` | 通过 | 启用 `writeback=verified` 后无 approvalId 返回 `owner_approval_required` 且 `actions=writeback`；批准后改 goal 重放 `approval_request_mismatch` 不落账；原参数真实 OMP 运行 accepted=2：`file:docs/facts.md` 事实（quote 逐字、`host_file_quote`、sha256、verifiedAt、taskId、claimId `claim-omp-1`）与 `tool:git` 事实（`status=[clean]`、`host_tool_evidence`、evidenceDigest）；审批 consumed |
| `idempotentReplayRestart` | 通过 | 同 idempotencyKey 重放与新 `acpPlugin` 实例（模拟重启）均返回 `delegate_acp cached`，writeback 行数保持 2、任务数 2；确定性 fake ACP agent 用同内容/同来源但换 `claimId=claim-omp-2` 新任务重放 → `accepted=0, rejected=0, duplicate=1`，不新增落账 |
| `unverifiedSelfReport` | 通过 | 真实 OMP 提议 `fact` + `source.type=session`（“项目已在今天完成验收”）→ `accepted=0, rejected=1`、`reason=fact_unverified`，无新增账本行 |
| `classification` | 通过 | 真实 OMP 输出 3 项：inference（session，`[推断]`、`llm_inference`、`agent_session_report`）、commitment（`file:docs/commitments.md` 逐字引用、owner=user、recipient=李雷、`host_file_quote`）、state（`file:docs/facts.md` 逐字引用、observedAt=`2026-12-27T01:02:03.000Z`、`host_file_quote`）→ accepted=3，三类分别标 `[推断]`/`[承诺]`/`[状态]` |
| `failClosedNegatives` | 通过 | 真实 OMP 输出 5 条反例全部拒绝：`missing_source`、`subject_mismatch`（陈砚白 vs 李雷引用）、`amount_mismatch`（9000 vs 8600 元）、`negation_mismatch`（“不是8600元” vs 正向引用）、`amount_ambiguous`（“大概8600元”）→ `accepted=0, rejected=5`，无新增行 |
| `credentialsExcluded` | 通过 | 真实 OMP 读取 `docs/secret.md` 与 `docs/access.md` 并逐字引用合成凭据行与排除码行 → `credential_content` 与 `excluded_content` 两条均拒绝；账本/回写账本/审批账本均不含合成凭据与排除码（非排除事件扫描通过） |
| `verifyCommandPerItem`（Dot 追加反例） | 通过 | 真实 OMP 写任务（`allowWrites=true` + `verifyCommand=bun -e "console.log('verify ok: 2 passed')"`）：git 显示 `M docs/work.md`，宿主独立运行验证 `exit: 0` 输出 `verify ok: 2 passed`，`verification=accepted`；同一结果夹带 4 项提议：仅 `source.type=tool, ref=verify, quote="verify ok: 2 passed"` 的 fact 被接受（`host_tool_evidence`），虚构金额 9999 元拒绝 `amount_mismatch`，另一人承诺（陈砚白→王五，session 来源）拒绝 `commitment_unverified`，已完成状态（session 来源）拒绝 `state_unverified` → `accepted=1, rejected=3`，账本与回写账本不含 9999/陈砚白/王五/全部任务已完成 |
| `hygiene` | 通过 | 工作区仅 `M docs/work.md`（写探针预期改动），无 `.cog-acp-runtime-*` 残留，无匹配进程残留，7 条任务全部 `succeeded` |

真实/模拟边界：除 `idempotentReplayRestart` 的跨任务换 claimId 去重补充使用确定性 fake ACP agent 外，上表其余场景均由真实 OMP 19.7.1 + 真实内核执行；写+verifyCommand 混合反例也是真实 OMP。探针直接调用 `acpPlugin` 工具，不含 shell capture 插件层。

## 单测与静态检查

- 新增 `shell/test/acp-writeback.unit.test.ts` 8 条（含 0600 账本、默认 off、`writeback=verified` 审批全字段/换开关失效、未验证自述拒绝、四类分类、来源/主体/收件人/金额/否定/凭据/排除反例、tool 证据、重复/换 claimId/重启缓存、verifyCommand 退出 0 混合反例、损坏账本与缺 kernel fail-closed）。
- 定向 ACP 六套件（`acp-writeback` + `acp-approval` + `acp-plugin` + `acp-idempotency` + `acp-isolation` + `acp-memory`）：**65 pass / 0 fail**（980 expect）。
- 根全套：`~/bin/bot-test-run bun test __tests__` → **1945 pass / 0 fail**（275 文件，383.61s；与基线 1945/0 一致，根源码未改）。
- Shell 全套：`cd shell && ~/bin/bot-test-run bun test test` → **1087 pass / 10 skip / 4 fail**（154 文件，346.94s；4 fail 为本机既有 bwrap 环境失败 `#277`/`#348`×2/`#359`，基线 1079/10/4 加本轮 8 条新单测）。
- 根/Shell `bun run typecheck` → 0；`bun run build` → 0；`bun scripts/budget-check.ts` → OK（74 areas / 104065 lines，14 tools / 28 commands / 6 states / 90 tables / 812 export symbols）；`bun scripts/reachability-check.ts` → OK（432 files / 25 entries / 16 api-only）；`bun scripts/test-timing-lint.ts` → OK；`bun run leak:check` → OK；`git diff --check` → OK。
- 探针：`~/bin/bot-test-run bun run eval/acp-writeback/run.ts` → **8/8 通过**。

## 净行数（代码/测试/探针/文档，不含结果与报告）

- 合计 **+1385 / -14 = 净 +1371**：
  - `shell/src/acp-writeback.ts` +625
  - `shell/src/acp-approval.ts` +2 / -2
  - `shell/src/plugins/acp.ts` +61 / -9
  - `shell/test/acp-writeback.unit.test.ts` +337
  - `eval/acp-writeback/run.ts` +355
  - `README.md` +3 / -1；`freeze-budget.json` +2 / -2
- 另计证据：`eval/acp-writeback/results.json`（336 行）、`eval/acp-writeback/logs/`（139 行）、本报告。

## 残留与边界

- 探针直接调用 `acpPlugin` 工具，不含完整 shell CLI/`capture` 插件层；完整壳运行时 `capture` 仍按既有规则记录 `delegate_acp` 工具调用/结果观测事件（#602/#627 既有行为未删），回写事实条目是独立的 `memory_write` 账本事件。整壳链路的回写联动未在本轮实跑。
- 来源验证是“逐字引用 + 宿主证据核对 + 主体/金额/否定一致性”，不是对现实世界真伪的额外取证；文件来源只校验工作区内 canonical 路径/存在性/逐字引用与 sha256，tool/observation 只认宿主采集的 `git`/`verify`/`task` 证据文本。
- 承诺/状态回写落为带分类元数据与 `[承诺]`/`[状态]` 标签的记忆账本事件，不直接写入既有规则版 `CommitmentBook` 承诺簿/提醒调度；承诺簿仍按原规则从原始事件编译。
- `acp-writeback.json` 最多保留最近 500 条记录（拒绝/重复/接受），极旧已接受提议被淘汰后若再次提交可能重新评估；正常同 key/同 task 重放走任务账本缓存不受影响。
- 真实 OMP 写+verifyCommand 探针受现有 #626 文案守卫影响：任务提示若含“不要修改其他文件”且模型复述“未修改其他文件”会被 `claimed_no_changes_but_modified` 误判，探针已改用“其他文件保持原样”；同场景另有确定性单测覆盖，不依赖模型措辞。
- 真实 OMP 闭环只在 win-test Landlock 后端验证（本机 bwrap 既有 AppArmor 限制不可用，4 条既有 bwrap 失败与基线一致），bwrap/sandbox-exec 主机未复跑。
