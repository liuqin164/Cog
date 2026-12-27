# Cog #628 ACP 受控结果回写报告（含 Dot 两轮返工）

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
    - `fact` / `commitment` / `state` 必须有宿主可验证来源（`file` 工作区 canonical 路径/存在性/逐字引用+sha256，或 `tool`/`observation` 引用宿主 `git`/`verify`/`task` 证据文本中的逐字引用）与逐字引用；`session` 自述按类型拒绝 `fact_unverified` / `commitment_unverified` / `state_unverified`。
    - 语义验证不降成名字匹配：`fact`/`commitment`/`state` 的 `content` 必须是核验引文里确实包含的原子主张（规范化空白后子串匹配），任意追加谓词拒绝 `claim_unsupported`（确定性反例：quote=「李雷已提交合同」、content=「李雷已完成验收」拒绝）。
    - `commitment` 的 `owner` 必须与承诺句证据一致：first-person「我/我们答应/承诺/说好…」对应 `user`，具名者「X答应…」对应 `third-party`，助手/Cog/agent 对应 `agent`，否则 `owner_unverified`；`recipient` 必须出现在内容与引用中。
    - `state` 的 `observedAt` 必须落在宿主核验时点 ±120 秒内（防提议方自填任意时点），否则 `state_observed_at_unverified`；通过后仍记入 `hostObservedAt` 宿主时间戳。
    - 写任务（`write`/`allowWrites`）中由 executor 新建或改写的文件不能作证据：与任务开始 HEAD 的基线 blob 比对，不存在或内容变化拒绝 `source_executor_written`（`file` 与 `observation file:` 均覆盖）。
    - `inference` 是唯一允许 `session` 自述的类型，始终写入 `[推断]` 前缀、`sourceType=llm_inference`、`verification=agent_session_report`。
    - 来源缺失/非法/越界、文件缺失、引用不匹配、主体/收件人不匹配、金额不一致/模糊/无法核验、否定语义不一致/模糊/无法核验、凭据内容、排除内容一律 fail-closed 拒绝，不写记忆账本。
  - 被接受条目写入 Cog 账本：使用由提议摘要派生的确定性事件 ID（`evt-<hash>`）；`recordRawEvent`（metadata `writebackKind`、`writebackProposalHash`、`writebackTaskId`、`writebackAgent`、`writebackSessionId`、`writebackProvenance` 含来源类型/出处/逐字引用/sha256/evidenceDigest/verification/verifiedAt/hostObservedAt/subject/owner/recipient/observedAt、`writebackCompileStatus`）并 `compileMemory` 同步编译。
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
| `verifiedFactProvenance` | 通过 | 启用 `writeback=verified` 后无 approvalId 返回 `owner_approval_required` 且 `actions=writeback`；批准后改 goal 重放 `approval_request_mismatch` 不落账；原参数真实 OMP 运行 accepted=2：`file:docs/facts.md` 事实（content=quote「项目负责人：李雷」、`host_file_quote`、sha256、verifiedAt、taskId、claimId `claim-omp-1`、compile=compiled）与 `tool:git` 事实（content=quote `status=[clean]`、`host_tool_evidence`、evidenceDigest）；审批 consumed |
| `idempotentReplayRestart` | 通过 | 同 idempotencyKey 重放与新 `acpPlugin` 实例（模拟重启）均返回 `delegate_acp cached`，writeback 行数保持 2、任务数 2；确定性 fake ACP agent 用同内容/同来源但换 `claimId=claim-omp-2` 新任务重放 → `accepted=0, rejected=0, duplicate=1`，不新增落账 |
| `unverifiedSelfReport` | 通过 | 真实 OMP 提议 `fact` + `source.type=session`（“项目已在今天完成验收”）→ `accepted=0, rejected=1`、`reason=fact_unverified`，无新增账本行 |
| `classification` | 通过 | 真实 OMP 输出 3 项：inference（session，`[推断]`、`llm_inference`、`agent_session_report`）、commitment（`file:docs/commitments.md` 逐字引用、owner=user、recipient=李雷、`host_file_quote`）、state（`file:docs/facts.md` 逐字引用、`observedAt` 为运行前宿主生成时间且通过 ±120s 校验、`hostObservedAt` 有值、`host_file_quote`）→ accepted=3，分别标 `[推断]`/`[承诺]`/`[状态]` |
| `failClosedNegatives` | 通过 | 真实 OMP 输出 8 条反例全部拒绝：`missing_source`、`subject_mismatch`（陈砚白 vs 李雷引用）、`amount_mismatch`（9000 vs 8600 元）、`negation_mismatch`（“不是8600元” vs 正向引用）、`amount_ambiguous`（“大概8600元”）、`claim_unsupported`（quote「李雷已提交合同」vs content「李雷已完成验收」）、`owner_unverified`（user 承诺句自填 owner=third-party）、`state_observed_at_unverified`（2026-12-25 历史时点）→ `accepted=0, rejected=8`，无新增行 |
| `credentialsExcluded` | 通过 | 真实 OMP 读取 `docs/secret.md` 与 `docs/access.md` 并逐字引用合成凭据行与排除码行 → `credential_content` 与 `excluded_content` 两条均拒绝；账本/回写账本/审批账本均不含合成凭据与排除码（非排除事件扫描通过） |
| `verifyCommandPerItem`（Dot 追加反例） | 通过 | 真实 OMP 写任务（`allowWrites=true` + `verifyCommand=bun -e "console.log('verify ok: 2 passed')"`）：git 显示 `M docs/work.md`，宿主独立运行验证 `exit: 0` 输出 `verify ok: 2 passed`，`verification=accepted`；同一结果夹带 5 项提议：仅 `source.type=tool, ref=verify, quote="verify ok: 2 passed"` 的 fact 被接受（`host_tool_evidence`），虚构金额 9999 元拒绝 `amount_mismatch`，另一人承诺（陈砚白→王五，session 来源）拒绝 `commitment_unverified`，已完成状态（session 来源）拒绝 `state_unverified`，引用 executor 刚写入的 `docs/work.md` 的 fact 拒绝 `source_executor_written` → `accepted=1, rejected=4`，账本与回写账本不含 9999/陈砚白/王五/全部任务已完成 |
| `hygiene` | 通过 | 工作区仅 `M docs/work.md`（写探针预期改动），无 `.cog-acp-runtime-*` 残留，无匹配进程残留，7 条任务全部 `succeeded`，`timeoutRetries=0` |

真实/模拟边界：除 `idempotentReplayRestart` 的跨任务换 claimId 去重补充使用确定性 fake ACP agent 外，上表其余场景均由真实 OMP 19.7.1 + 真实内核执行；写+verifyCommand 混合反例也是真实 OMP。探针直接调用 `acpPlugin` 工具，不含 shell capture 插件层。

## 单测与静态检查

- 新增 `shell/test/acp-writeback.unit.test.ts` 11 条（在首版 8 条基础上新增：executor 新建/改写文件拒绝 `source_executor_written`；编译失败显式 `compile_failed`/`uncompiled` 并经既有事件恢复重编；raw event 已写而 ledger 追加失败、以及 500 条裁剪后经既有事件恢复不重复写）。确定性反例覆盖：`claim_unsupported`（quote「李雷已提交合同」vs content「李雷已完成验收」）、`owner_unverified`、`state_observed_at_unverified`、写任务文件篡改。
- 定向 ACP 六套件（`acp-writeback` + `acp-approval` + `acp-plugin` + `acp-idempotency` + `acp-isolation` + `acp-memory`）：**68 pass / 0 fail**（1011 expect）。
- 根全套：`~/bin/bot-test-run bun test __tests__` → **1945 pass / 0 fail**（275 文件，511.97s；与基线一致）。
- Shell 全套：`cd shell && ~/bin/bot-test-run bun test test` → **1090 pass / 10 skip / 4 fail**（154 文件，368.52s；4 fail 为本机既有 bwrap 环境失败 `#277`/`#348`×2/`#359`，基线 1079/10/4 加本轮 11 条新单测）。
- 根/Shell `bun run typecheck` → 0；`bun run build` → 0；`bun scripts/budget-check.ts` → OK（74 areas / 104219 lines，14 tools / 28 commands / 6 states / 90 tables / 812 export symbols）；`bun scripts/reachability-check.ts` → OK（432 files / 25 entries / 16 api-only）；`bun scripts/test-timing-lint.ts` → OK；`bun run leak:check` → OK；`git diff --check` → OK。
- 探针：`~/bin/bot-test-run bun run eval/acp-writeback/run.ts` → **8/8 通过**。

## 净行数（代码/测试/探针/文档，不含结果与报告）

- 相对 `origin/main` 合计 **+1659 / -14 = 净 +1645**（含首提交 `2247bf01` 与本轮返工）：
  - `shell/src/acp-writeback.ts` +776
  - `shell/src/acp-approval.ts` +2 / -2
  - `shell/src/plugins/acp.ts` +64 / -9
  - `shell/test/acp-writeback.unit.test.ts` +421
  - `eval/acp-writeback/run.ts` +391
  - `README.md` +3 / -1；`freeze-budget.json` +2 / -2
- 本轮返工增量（相对 `2247bf01`）：`shell/src/acp-writeback.ts` +190/-39、`shell/src/plugins/acp.ts` +4/-1、`shell/test/acp-writeback.unit.test.ts` +96/-12、`eval/acp-writeback/run.ts` +59/-23、`README.md` +1/-1、`freeze-budget.json` +2/-2（另含结果/日志重生成与本报告）。
- 另计证据：`eval/acp-writeback/results.json`（345 行）、`eval/acp-writeback/logs/`（143 行）、本报告。

## 残留与边界

- 探针直接调用 `acpPlugin` 工具，不含完整 shell CLI/`capture` 插件层；完整壳运行时 `capture` 仍按既有规则记录 `delegate_acp` 工具调用/结果观测事件（#602/#627 既有行为未删），回写事实条目是独立的 `memory_write` 账本事件。整壳链路的回写联动未在本轮实跑。
- 语义验证采用严格 fail-closed 的「content 必须为核验引文中的原子子串」；改写/同义转述的提议会被 `claim_unsupported` 拒绝，需要 agent 在提议中直接引用原文主张。commitment owner 采用承诺句措辞证据匹配（非完整 NLP 语义解析）。
- 来源验证是「逐字引用 + 宿主证据核对 + 主体/金额/否定一致性 + 原子主张支持」，不是对现实世界真伪的额外取证；文件来源只校验工作区内 canonical 路径/存在性/逐字引用/sha256 及写任务基线未变，tool/observation 只认宿主采集的 `git`/`verify`/`task` 证据文本。
- 写任务中 executor 新建/改写文件被拒绝是基于任务开始 HEAD 的 git blob 比对；非 git 工作区或基线缺失时写任务文件来源一律 fail-closed 拒绝（`source_executor_written`）。
- 承诺/状态回写落为带分类元数据与 `[承诺]`/`[状态]` 标签的记忆账本事件，不直接写入既有规则版 `CommitmentBook` 承诺簿/提醒调度；承诺簿仍按原规则从原始事件编译。
- `acp-writeback.json` 最多保留最近 500 条记录，但幂等不再依赖该裁剪：已接受内容可从确定性事件 ID/`writebackProposalHash` 的既有 raw event 恢复并补记 ledger；编译失败通过事件 metadata `writebackCompileStatus` 与 ledger `compileStatus` 显式标明并可在重放时重试。
- 真实 OMP 写+verifyCommand 探针受现有 #626 文案守卫影响，任务提示需避免模型复述“未修改其他文件”（同场景另有确定性单测）；探针对瞬时 `acp_timeout` 允许一次新 key 重试并记录 `timeoutRetries`（本轮 0）；真实 OMP 闭环只在 win-test Landlock 后端验证，bwrap/sandbox-exec 主机未复跑。
