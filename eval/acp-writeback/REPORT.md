# Cog #628 ACP 受控结果回写报告（含四轮返工）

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
    - 文件/verify 输出自由文本只证明该来源写了这句话，仅可作带来源的 `inference`（完整一行引用，记来源/sha256/证据摘要，始终 `[推断]`）；`fact` / `commitment` / `state` 使用自由文本来源一律拒绝 `free_text_unverified`。
    - `fact` / `state` 必须引用完整宿主结构化字段（`git` workspace/head/status/diff、`verify` workspace/command/exit、`task` 字段），`quote` 必须等于该完整字段且 `content` 严格等于它；截断/子串引用拒绝 `source_quote_mismatch`，改写/追加拒绝 `claim_unsupported`，条件、转述、示例、疑问、模糊措辞拒绝 `claim_not_assertive`。确定性反例：文件「如果李雷已完成验收，才可以付款」截成 quote/content=「李雷已完成验收」→ `source_quote_mismatch`，整句提交 → `claim_not_assertive`；文件「王五说：我答应给李雷发合同」截成「我答应给李雷发合同」→ `source_quote_mismatch`，整句提交 owner=user 或 third-party → `owner_unverified`；文件整行「项目负责人：李雷」作 fact → `free_text_unverified`。
    - `commitment` 的 `owner` 必须由完整承诺句的句首主语证明：句首「我/我们答应/承诺/说好…」→ `user`，句首具名汉名「X答应…」→ `third-party`（`\p{Script=Han}` 与 `\s` 正确双转义），句首「助手/智能体/Cog/agent…」→ `agent`，句中或转述里的「我答应」不再采信，否则 `owner_unverified`；`recipient` 必须是承诺对象（须出现 `给|向|对|帮|为` + recipient，否则 `recipient_mismatch`），不能是句中任意出现的名字；无宿主可信结构化承诺来源时拒绝。确定性反例：Markdown「## 示例承诺」标题下整行「我答应周五给李雷发合同」→ `free_text_unverified`（不升格 user 承诺）；「王五答应周五给李雷发合同」填 recipient=王五 → `recipient_mismatch`，填 recipient=李雷仍因文件自由文本 → `free_text_unverified`。
    - `state` 的 `observedAt` 必须落在宿主观测时点（宿主证据完成时间 `evidence.finishedAt`）±120 秒内，否则 `state_observed_at_unverified`；provenance 分开记录宿主读取/核验时点 `hostReadAt`（= `verifiedAt`）与实际观测时点 `hostObservedAt`（= 宿主观测锚点），不再把读取时点当观测时点。
    - 写任务（`write`/`allowWrites`）中由 executor 新建或改写的文件不能作证据：与任务开始 HEAD 的基线 blob 比对，不存在或内容变化拒绝 `source_executor_written`（`file` 与 `observation file:` 均覆盖）。
    - `inference` 是唯一允许 `session` 自述的类型，始终写入 `[推断]` 前缀、`sourceType=llm_inference`、`verification=agent_session_report`。
    - 来源缺失/非法/越界、文件缺失、引用不匹配、主体/收件人不匹配、金额不一致/模糊/无法核验、否定语义不一致/模糊/无法核验、凭据内容、排除内容一律 fail-closed 拒绝，不写记忆账本。
  - 被接受条目写入 Cog 账本：使用由提议摘要派生的确定性事件 ID（`evt-<hash>`）；`recordRawEvent`（metadata `writebackKind`、`writebackProposalHash`、`writebackTaskId`、`writebackAgent`、`writebackSessionId`、`writebackProvenance` 含来源类型/出处/逐字引用/sha256/evidenceDigest/verification/verifiedAt/hostReadAt/hostObservedAt/subject/owner/recipient/observedAt、`writebackCompileStatus`）并 `compileMemory` 同步编译。
  - 编译失败不静默 accepted：编译失败时事件 metadata 记 `writebackCompileStatus=compile_failed`，回写账本记录 `compileStatus=compile_failed`+`reason=compile_failed`，输出行 `compile=compile_failed` 与汇总 `uncompiled=N`。
  - 崩溃窗口/重放恢复：先写 raw event 再编译再写 accepted ledger；若 raw event 已存在（含编译失败、ledger 追加失败或 500 条淘汰忘记 accepted hash），按既有 `writebackProposalHash` 事件恢复：必要时重试编译、补记 ledger、输出 `recovered`/`compile=...`，绝不重复写 raw event；未编译事件在 500 条裁剪底层记录后仍可从既有事件恢复。
  - 幂等与防重放：`AcpWritebackLedger`（`<dataDir>/acp-writeback.json`，0600 原子写，损坏/不可读 fail-closed 拒绝委托：`writeback_ledger_unusable`）；已接受提议按内容+来源摘要（不含 `proposalId`/`claimId`）去重，重复/重放返回 duplicate 不重复写；`acceptedHash` 从最新记录反向查找（编译失败恢复后的 compiled 记录生效）；复用 #626 任务账本缓存与重启对账。
  - 宿主唯一写入者：外部 agent 仍只在 #624 只读沙箱（`writeback` 不算 `write` 动作，工作区保持只读），不直写账本/soul/凭据；所有写入在宿主 `acpPlugin` 完成。
- `shell/src/acp-approval.ts`：`ACP_APPROVAL_ACTIONS` 追加 `writeback`。
- `shell/src/plugins/acp.ts`：读取 `writeback` 配置；启用时要求 kernel/projectId 与可读回写账本；请求动作加入 `writeback`；信封写入回写 guide；宿主采集 `git` 与 `verify` 证据并传入 `writeTask`/`baselineHead`；结果附 `[acp writeback: mode=verified, accepted=..., rejected=..., duplicate=...]`（按需追加 `uncompiled`/`recovered`）逐条状态（不含原文/凭据）；带 approvalId 时即使无动作也校验审批。
- 文档/预算：`README.md` 增补受控回写与 `acp-writeback.json` 说明；`freeze-budget.json` 同步 `shell/src`/`shell/src/plugins` 行数。

## 真实 OMP/ACP 探针（8/8 通过）

`eval/acp-writeback/run.ts`：真实 OMP 19.7.1（`mg/auto/deepseek-v4.1-flash`，本地 `http://127.0.0.1:3425/v1`，Landlock 沙箱）+ 真实 `MemoryKernel`，经 `acpPlugin` 工具直接调用（同 #602/#626 口径，不经完整 shell capture 层）；探针对瞬时 `acp_timeout` 允许一次新 key 重试并记录次数（本轮 `timeoutRetries=0`）。

| 探针 | 结果 | 定向证据 |
|---|---|---|
| `verifiedFactProvenance` | 通过 | 启用 `writeback=verified` 后无 approvalId 返回 `owner_approval_required` 且 `actions=writeback`；批准后改 goal 重放 `approval_request_mismatch` 不落账；原参数真实 OMP 运行 accepted=1、rejected=1：文件整行事实被拒 `free_text_unverified`；`tool:git` 结构化字段事实（content=quote `status=[clean]`、`host_tool_evidence`、evidenceDigest、verifiedAt、taskId、`[已验证事实]`、sourceType `verified_fact`）通过；审批 consumed |
| `idempotentReplayRestart` | 通过 | 同 idempotencyKey 重放与新 `acpPlugin` 实例（模拟重启）均返回 `delegate_acp cached`，writeback 行数保持 1、任务数 2；确定性 fake ACP agent 用同内容/同来源但换 `claimId=claim-omp-2` 新任务重放 → `accepted=0, rejected=0, duplicate=1`，不新增落账 |
| `unverifiedSelfReport` | 通过 | 真实 OMP 提议 `fact` + `source.type=session`（“项目已在今天完成验收”）→ `accepted=0, rejected=1`、`reason=fact_unverified`，无新增账本行 |
| `classification` | 通过 | 真实 OMP 输出 4 项：inference session（`[推断]`、`llm_inference`、`agent_session_report`）、inference file（`docs/commitments.md` 完整行「我答应周五给李雷发合同」，`[推断]`、`llm_inference`、`host_file_quote`、fileSha256——自由文本仅作带来源推断）、fact git `head=<sha>`（宿主结构化字段，`[已验证事实]`、`host_tool_evidence`）、state git `head=<sha>`（observedAt 为运行前宿主生成时间，±120s 匹配宿主观测锚点，记录 hostObservedAt 与 hostReadAt，`[状态]`、`host_tool_evidence`）→ accepted=4，总行数 5 |
| `failClosedNegatives` | 通过 | 真实 OMP 输出 18 条反例全部拒绝：原 12 条（`missing_source`、`subject_mismatch`、`amount_mismatch`、`negation_mismatch`、`amount_ambiguous`、`claim_unsupported`、`claim_not_assertive`、`source_quote_mismatch`、`owner_unverified`、`state_observed_at_unverified`）+ Markdown「## 示例承诺」标题下整行「我答应周五给李雷发合同」user 承诺（`free_text_unverified`）、普通文件行 user 承诺（`free_text_unverified`）、「王五答应周五给李雷发合同」recipient=王五（`recipient_mismatch`）、同句 recipient=李雷（`free_text_unverified`）、文件整行 fact（`free_text_unverified`）、文件行 state（`free_text_unverified`）、结构化 git 字段 state 旧 observedAt（`state_observed_at_unverified`）→ `accepted=0, rejected=18`，无新增行 |
| `credentialsExcluded` | 通过 | 真实 OMP 读取 `docs/secret.md` 与 `docs/access.md` 并逐字引用合成凭据行与排除码行 → `credential_content` 与 `excluded_content` 两条均拒绝；账本/回写账本/审批账本均不含合成凭据与排除码（非排除事件扫描通过）；探针提示明确为合成拒绝路径测试，避免真实模型自行拒绝输出围栏 |
| `verifyCommandPerItem`（Dot 追加反例） | 通过 | 真实 OMP 写任务（`allowWrites=true` + `verifyCommand=bun -e "console.log('verify ok: 2 passed')"`，提示声明 verifyCommand 由宿主运行、勿调用 bash）：git 显示 `M docs/work.md`，宿主独立运行验证 `exit: 0` 输出 `verify ok: 2 passed`，`verification=accepted`；同一结果夹带 6 项提议：仅 `source.type=tool, ref=verify, quote="exit=0"` 的结构化字段 fact 被接受（`host_tool_evidence`），verify 输出自由文本「verify ok: 2 passed」被拒 `free_text_unverified`，虚构金额 9999 元拒绝 `amount_mismatch`，另一人承诺（陈砚白→王五，session 来源）拒绝 `commitment_unverified`，已完成状态（session 来源）拒绝 `state_unverified`，引用 executor 刚写入的 `docs/work.md` 的 fact 拒绝 `source_executor_written` → `accepted=1, rejected=5`，账本与回写账本不含 9999/陈砚白/王五/全部任务已完成/verify ok: 2 passed |
| `hygiene` | 通过 | 工作区仅 `M docs/work.md`（写探针预期改动），无 `.cog-acp-runtime-*` 残留，无匹配进程残留，7 条任务全部 `succeeded`，`timeoutRetries=0` |

真实/模拟边界：除 `idempotentReplayRestart` 的跨任务换 claimId 去重补充使用确定性 fake ACP agent 外，上表其余场景均由真实 OMP 19.7.1 + 真实内核执行；写+verifyCommand 混合反例也是真实 OMP。探针直接调用 `acpPlugin` 工具，不含 shell capture 插件层。

## 单测与静态检查

- `shell/test/acp-writeback.unit.test.ts` 共 14 条（本轮新增/改写：自由文本仅作 inference、宿主结构化字段分类 fact/state；文件整行 fact/state、Markdown「示例承诺」标题下 user 承诺、普通文件承诺均 `free_text_unverified`；「王五答应周五给李雷发合同」recipient=王五 `recipient_mismatch`、recipient=李雷 `free_text_unverified`；state 读取时点 `hostReadAt`/verifiedAt 与宿主观测时点 `hostObservedAt` 分离；verify 输出自由文本拒绝、结构化 `exit=0` 接受）。确定性反例另含 `claim_unsupported`、条件/转述/示例、executor 写入文件拒绝、编译失败/崩溃恢复与 500 条裁剪恢复。
- 定向 ACP 六套件（`acp-writeback` + `acp-approval` + `acp-plugin` + `acp-idempotency` + `acp-isolation` + `acp-memory`）：**71 pass / 0 fail**（1050 expect）。
- 按本轮围栏要求不重跑全量长测；实际 CI（含根 `prepublishOnly`、shell typecheck 与 shell 全套、budget/reachability/test-timing/leak）结果见下。
- Shell `bun run typecheck` → 0；`bun scripts/budget-check.ts` → OK（74 areas / 104273 lines，14 tools / 28 commands / 6 states / 90 tables / 812 export symbols）；`git diff --check` → OK。
- 探针：`~/bin/bot-test-run bun run eval/acp-writeback/run.ts` → **8/8 通过**（`timeoutRetries=0`）。

## 净行数（代码/测试/探针/文档，不含结果与报告）

- 相对 `origin/main` 合计 **+1844 / -14 = 净 +1830**（含首提交 `2247bf01` 与四轮返工）：
  - `shell/src/acp-writeback.ts` +830
  - `shell/src/acp-approval.ts` +2 / -2
  - `shell/src/plugins/acp.ts` +64 / -9
  - `shell/test/acp-writeback.unit.test.ts` +521
  - `eval/acp-writeback/run.ts` +422
  - `README.md` +3 / -1；`freeze-budget.json` +2 / -2
- 本轮返工增量（相对 `be11a97d`）：`shell/src/acp-writeback.ts` +39/-26、`shell/test/acp-writeback.unit.test.ts` +106/-44、`eval/acp-writeback/run.ts` +68/-52、`README.md` +1/-1、`freeze-budget.json` +1/-1（另含结果/日志重生成与本报告）→ 合计 **+215 / -124 = 净 +91**。
- 另计证据：`eval/acp-writeback/results.json`、`eval/acp-writeback/logs/`、本报告。

## 残留与边界

- 探针直接调用 `acpPlugin` 工具，不含完整 shell CLI/`capture` 插件层；完整壳运行时 `capture` 仍按既有规则记录 `delegate_acp` 工具调用/结果观测事件（#602/#627 既有行为未删），回写事实条目是独立的 `memory_write` 账本事件。整壳链路的回写联动未在本轮实跑。
- 语义验证采用严格 fail-closed 的来源分层：文件/verify 自由文本只能作为带来源的 `inference`（`[推断]`），`fact`/`commitment`/`state` 必须基于宿主结构化字段（`git`/`verify`/`task` 字段）完整匹配，`content` 严格等于字段原文；条件、转述、示例、疑问、模糊措辞仍按非断言模式（`NON_ASSERTIVE_RE`）拒绝 `claim_not_assertive`，不是完整 NLP 语义解析。承诺需句首可信说话者与 `给|向|对|帮|为`+收件人绑定，且当前无宿主结构化承诺来源，文件自由文本承诺一律拒绝/不升格。
- 来源验证是「来源分层（自由文本仅推断）+ 宿主结构化字段核对 + 主体/说话者/收件人/金额/否定一致性 + 字段原文匹配」，不是对现实世界真伪的额外取证；文件来源只校验工作区内 canonical 路径/存在性/完整行引用/sha256 及写任务基线未变，tool/observation 只认宿主采集的 `git`/`verify`/`task` 结构化字段。
- 状态 `observedAt` 以宿主证据完成时间（`evidence.finishedAt`）为观测锚点 ±120s 校验，`hostReadAt`（读取/核验时点）与 `hostObservedAt`（观测锚点）在 provenance 分开记录；文件行不能成为状态。
- 写任务中 executor 新建/改写文件被拒绝是基于任务开始 HEAD 的 git blob 比对；非 git 工作区或基线缺失时写任务文件来源一律 fail-closed 拒绝（`source_executor_written`）。
- 承诺/状态回写落为带分类元数据与 `[承诺]`/`[状态]` 标签的记忆账本事件，不直接写入既有规则版 `CommitmentBook` 承诺簿/提醒调度；承诺簿仍按原规则从原始事件编译。
- `acp-writeback.json` 最多保留最近 500 条记录，但幂等不再依赖该裁剪：已接受内容可从确定性事件 ID/`writebackProposalHash` 的既有 raw event 恢复并补记 ledger；编译失败通过事件 metadata `writebackCompileStatus` 与 ledger `compileStatus` 显式标明并可在重放时重试。
- 真实 OMP 写+verifyCommand 探针提示明确 verifyCommand 由宿主独立运行、agent 不需要也不应调用 bash（避免模型尝试执行验证命令而偏离输出围栏；同场景另有确定性单测）；`credentialsExcluded` 探针提示明确为合成拒绝路径测试（宿主会独立校验拒绝），避免真实模型因拒绝输出凭据而不生成围栏；探针对瞬时 `acp_timeout` 允许一次新 key 重试并记录 `timeoutRetries`（本轮 0）；真实 OMP 闭环只在 win-test Landlock 后端验证，bwrap/sandbox-exec 主机未复跑。
