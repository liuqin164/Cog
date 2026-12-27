# Cog #602 真实 OMP 闭环实测报告

日期：2026-12-28
分支：`feat/602-real-omp-loop`
基线：`main` @ `ddc2b4b931d073413513ca6104201d4027950e47`（开工前 `git fetch origin main && git ls-remote origin refs/heads/main` 核对一致；main CI run `52142426594` completed/success、headSha 一致）
探针脚本：`eval/acp-602-loop/run.ts`
结果与日志：`eval/acp-602-loop/results.json`、`eval/acp-602-loop/logs/`

## 本轮代码修复（ponytail 最小改动）

1. `shell/src/plugins/acp.ts`：只读记忆注入不再因仅含 `writeback` 审批动作而被关闭（`requestedActions.every((action) => action === 'writeback')`）。此前 `writeback: verified` 与 `memoryInjection: readonly` 同时开启时所有任务都带 `writeback` 动作，注入永不生效，也无法在同一隔离链路完成「读记忆 → 回写 → 新会话召回」。写/权限/验证任务仍不注入，默认 off 不变。
2. `shell/src/acp-writeback.ts`：金额匹配增加上限/下限方向一致性校验（`上限|最高|最多|封顶|不超过` vs `下限|最低|最少|不少于|不低于`，金额前后 12 字符窗口），方向冲突或缺省一律拒绝 `amount_bound_mismatch`，堵住「预算上限 15000 元」被改写成「预算下限是 15000 元」的反例。
3. 单测：`shell/test/acp-memory.unit.test.ts` 新增 writeback-only 任务获批后仍注入只读记忆；`shell/test/acp-writeback.unit.test.ts` 新增 cap/floor 双向翻转拒绝 + 同向接受（3 项提议 accepted=1 rejected=2）。
4. `README.md` 同步说明 `memoryInjection` 与 `writeback` 的组合行为；`freeze-budget.json` 同步 `shell/src` 行数 11195→11215。

## 审批模式绑定安全门（Dot 03:01:50 裁定，二次提交）

- `AcpExecutionRequest` 新增有效注入模式 `memoryInjection: 'off' | 'readonly'`；`normalizeAcpExecutionRequest` 始终输出显式模式并纳入 `acpExecutionFingerprint`，`formatAcpExecutionScope` 展示 `memoryInjection=...`，审批与任务面板视图/Web「任务」页均显示该字段；`prepareExecutionRequest` 拒绝非法模式。
- `authorize` 对旧审批记录缺模式明确拒绝 `approval_memory_injection_missing`，对当前有效模式与审批范围不一致拒绝 `approval_memory_injection_mismatch`（不消耗审批、不创建任务、不启动 OMP）；`app.ts` 的 `/approvals acp approve|deny` 同样拒绝缺模式旧记录；`acp-panel` 的 `approvalIntegrity`/`approvalHiddenFields` 将缺/非法模式判为 integrity mismatch 并禁止 Web 批准。
- 有效模式只在 `acp.json` `memoryInjection=readonly` 且动作仅为 `writeback`（已获审批）时为 `readonly`；任何 `write`/`permissions`/`verify` 动作路径绑定 `off` 且不注入；默认 `off` 不变。
- 定向单测新增覆盖：`off→readonly` 持旧 approvalId 拒绝且不创建任务/OMP、不注入，重新审批后才有注入；`readonly→off` 同 key 重放返回 `acp_idempotency_conflict`、不重放旧注入结果；pending `readonly` 审批切到 `off` 后旧 ID 拒绝；写/权限/验证路径绑定 `off`；旧账本缺 `memoryInjection` 在 `authorize`、面板与 Web 均 fail-closed；面板对 `memoryInjection` 篡改/缺失 mutation 均判 integrity mismatch。
- 真实 OMP 五步探针证据保留（`results.json`/`logs/` 生成于基线 `ddc2b4b9`，首次提交 `b2c52528` 前），按 Dot 03:01:50 指示未在安全门补丁后重跑付费真实模型探针；安全门由定向 + 全套确定性测试覆盖，五步探针脚本与审批流接口保持兼容。

## 实测口径与边界

- 全部真实调用由 Cog `acpPlugin` 的 `delegate_acp` 工具发起，经 ACP 调真实 `omp/19.8.14`（`omp acp`，非 stub、非直接调 OMP）；模型沿用本地网关 `http://127.0.0.1:3425/v1` 的 `mg/auto/deepseek-v4.1-flash`，未新增服务/费用。
- 隔离临时目录/隔离 SQLite 账本/隔离审批、任务、回写账本；所有仓库与数据为合成且运行后清理，不读真实 companion 数据或凭据文件。
- 沙箱：本机 `sandboxBackend()=bwrap`，Cog 以只读/读写工作区与独立 runtime 目录启动 OMP；不新增权限。
- 探针含 9 次真实 OMP 调用（其中 2 次被真实取消），7 次完成并记录 footer 用量合计输出：input 10849 / output 12062 tokens，本地网关累计 cost `0.009195 USD`；`retries=[0,0,0,0]`。
- 探针直接调用 `acpPlugin` 工具（与 #602/#628 一致），不含完整 `CompanionShell` CLI capture 层；步骤 3/4 的编译故障与账本故障为宿主故障注入（真实 OMP 输出结果 + 真实 `applyAcpWriteback`/kernel），未使用任何 stub ACP agent；安全门补丁后的审批流由确定性单测覆盖，未重跑真实 OMP。
- 默认配置核对：无 `acp.json` 时 `readAcpConfig()` 返回 `memoryInjection=off`、`writeback=off`。
- 五步真实探针结果生成于 `ddc2b4b9` 基线/首次提交 `b2c52528` 前；安全门补丁后未重跑真实 OMP（不重复付费调用），见上节。

## 五步闭环实测（`results.json`，`pass=true`）

### 步骤 1 — 真实 OMP 隔离实读/写（记忆注入 + 回写落账全链）

- 任务 `acp-task-3c8d1068ac0abc72`，只读 `actions=["writeback"]`，经 owner 一次性审批后执行真实 OMP。
- 记忆注入：`[acp memory: readonly, items=1, tokens=84, retrieval=183ms, sources=recall:evt-d100e43b-11aa-4bbc-9642-76e4f867bf27]`；OMP 回答「项目负责人是林知夏」；被排除门禁码未进入回答/上下文。
- 回写：`[acp writeback: mode=verified, accepted=3, rejected=0, duplicate=0]`，三条账本事件（均 `writebackCompileStatus=compiled`，回写账本 3 条 accepted/compiled，task succeeded）：
  - `evt-0a08f6ed-ff97-c376-7c8d-05eb1d92b425` `inference` `[推断] 文档负责人：李雷`，来源 file `docs/plan.md` 逐字引用，`verification=host_file_quote`，`fileSha256` 匹配，记录 `evidenceDigest`/`taskId`/`agent=omp`/`sessionId=01a2b88a-6143-75a1-8cdd-69cd3458068f`。
  - `evt-98391c00-9ddf-f3f7-949a-9b15032caa95` `fact` `[已验证事实] status=[clean]`，来源 tool `git` 宿主结构化字段，`verification=host_tool_evidence`。
  - `evt-99c63fa9-8a0f-13b5-f470-b37047dff1d7` `state` `[状态] status=[clean]（观测时点：2026-12-27T17:26:45.338Z）`，记录 `observedAt`/`hostObservedAt`/`hostReadAt`，宿主观测时点核对通过。
- 工作区树 SHA-256 前后一致 `9d86865b...20811c6`，无 `.cog-acp-runtime-*` 残留，无匹配进程。

### 步骤 2 — 拒绝 / 取消（字节级前后比对、无半写/保留部分写证据）

| 场景 | 结果 | 账本/工作区字节证据 |
|---|---|---|
| 执行前 owner 拒绝（`approvalId` 绑定 `write,permissions,verify,writeback`） | `delegate_acp_rejected: approval_denied`；任务账本 0 条；审批状态 `denied`；OMP 未启动 | memory `sha256=1a3bedf1...910ef57 bytes=1433600`、wal `sha256=ae257ba4...3178b1 bytes=98912`、回写账本 missing→missing bytes=0；工作区树 `59121143...9b0557` 前后一致 |
| 运行时权限拒绝（真实 OMP 尝试 bash 写文件，`allowPermissions=false`） | OMP 返回 `Tool call rejected by user (bash)`，文件未动；`writeback accepted=0 rejected=0` | memory `c08a65ba...b0a72 bytes=1433600`、wal `06a1f780...9fca2 bytes=98912`、回写账本 missing→missing；工作区树前后一致 |
| 只读取消（`cancelAfterMs=800`） | `delegate_acp_failed: acp_cancelled`，task `failed`/`acp_cancelled`；回写 0 行 | memory `1ddef8a9...05a5c7 bytes=1433600`、wal `adef4f3f...2841e8 bytes=98912`、回写账本 missing→missing；工作区树前后一致 |
| 真实写任务取消（已发生部分写） | 先观察到 `src/calc.mjs` 从 `a - b` 改为 `a + b` 后 `requestAcpTaskCancel`；结果 `delegate_acp_needs_review: ... status=needs_review partialWrite=true reason=acp_cancelled`；task 保留 `needs_review`/`partialWrite=true` 与 diff；同 key+approvalId 重放返回 `delegate_acp_needs_review` 缓存、task 仍 1 条、文件不再变化（不重放） | memory `6a158739...f27551d bytes=1433600`、wal `a46f4dc1...9425f617 bytes=98912`、回写账本 missing→missing（无自动写回可信事实）；工作区保留 `src/calc.mjs` 可观察 diff，不假称无半写 |

### 步骤 3 — 独立宿主验证（结构化字段 / 仅 inference 自由文本 / 反例全拒）

真实 OMP 两轮共 20 项提议：19 项反例全部拒绝且 reason 计数精确匹配，唯一接受项是用于步骤 4 编译故障恢复的 `inference`（`accepted=1 rejected=9 uncompiled=1` + `accepted=0 rejected=10`）。

- reason 实测（与期望完全一致）：`missing_source=1`、`claim_unsupported=1`（仅名字匹配）、`amount_mismatch=1`、`negation_mismatch=1`、`negation_ambiguous=1`、`recipient_mismatch=1`（错收件人）、`free_text_unverified=3`（文件 fact/state/commitment 自由文本）、`fact_unverified=1`、`state_unverified=1`、`commitment_unverified=1`（session 自报）、`amount_bound_mismatch=1`（cap-vs-floor）、`claim_not_assertive=1`（条件句）、`owner_unverified=1`（转述说话者）、`source_outside_workspace=1`、`source_quote_mismatch=1`、`excluded_content=1`、`credential_content=1`。
- 宿主结构化字段正例：步骤 1 的 git `status=[clean]` fact/state 与步骤 4 的 verify `exit=0` fact 被接受并标注 `host_tool_evidence`；自由文本仅可作带来源 `[推断]`；外部 agent 自述（session source）未升格为事实/承诺/状态。
- 排除/凭据未落账：含门禁码与合成密钥的提议被 `excluded_content`/`credential_content` 拒绝；非排除事件与回写账本不含合成密钥/排除码，原始账本含门禁码的行仅 1 条种子排除事件（`excludedOccurrences=1`）。

### 步骤 4 — 可信原子写回（编译失败显式状态/恢复、来源排除不可绕过、损坏账本 fail-closed）

- 编译故障窗口：真实 OMP 提议 `inference` `发布窗口：周五晚上八点`（`evt-65b3bee5-1e90-96bb-ed9b-28eda85ac900`）在宿主 `compileMemory` 一次性抛错时，回写结果 `accepted=1, rejected=9, uncompiled=1`，事件 metadata `writebackCompileStatus=compile_failed`，回写账本记 `accepted` + `compileStatus=compile_failed` + `reason=compile_failed`；预设的残留 `acp-writeback.json.tmp` 被原子替换清除，账本 JSON 完整可解析，无半成品 JSON。
- 恢复/幂等：真实 OMP 新任务/新审批重提同一提议 → `[acp writeback: mode=verified, accepted=0, rejected=0, duplicate=0, recovered=1]`，输出 `inference recovered event=evt-65b3... compile=compiled`；事件 ID 不变、rows 保持 4 条、metadata 更新为 `compiled`，账本同 hash 由 compile_failed 记录更新为最新 compiled，无重复 raw event。
- 写任务来源/排除负例：真实 OMP 修改 `docs/work.md`（`start`→`start`+`done`，仅该文件变更），宿主独立 `verifyCommand` 退出 0；回写 `accepted=1 rejected=5`：verify 结构化字段 `exit=0` 接受（`host_tool_evidence`）；verify 输出自由文本 `free_text_unverified`；executor 修改后的 `docs/work.md` 作 fact `source_executor_written`；工作区外路径 `source_outside_workspace`；凭据 `credential_content`；排除码 `excluded_content`；被拒内容/凭据/排除码均未进入回写账本/记忆行。
- 损坏账本 fail-closed：`acp-writeback.json` 写入非法 JSON 后委托在执行前被拒 `writeback_ledger_unusable: acp_writeback_ledger_corrupt: invalid_json`，任务 0 条，memory `37750d16...bf00a8 bytes=1433600`、wal `f99926c2...8fb8a7 bytes=98912`、回写账本损坏 9 字节原样保留，工作区树前后一致。

### 步骤 5 — 另起会话召回（跨会话 + 重启持久化）

- 关闭并重新打开同一记忆库（模拟新宿主进程），新建 `acpPlugin`/工具；新任务 `acp-task-73bae031ec3aedd3`、新审批，真实 OMP 只读任务同时启用 `memoryInjection=readonly` + `writeback=verified`。
- 召回：`[acp memory: readonly, items=3, tokens=146, retrieval=122ms, sources=recall:evt-0a08f6ed-...,recall:evt-65b3bee5-...,recall:evt-d100e43b-...]`；OMP 回答「发布窗口：周五晚上八点（推断，出处 mem:evt-65b3...）；文档负责人：李雷（推断，出处 mem:evt-0a08...）」——即步骤 4 恢复的写回内容与步骤 1 写回内容均被新会话召回。
- 跨会话证据：步骤 1 写回 session `01a2b88a-6143-75a1-8cdd-69cd3458068f`，崩溃窗口写回 session `01a2b88a-80ee-7597-8f05-e87e3740ede6`，写任务/恢复 session 亦各自不同；新会话标记回写 `evt-2923598d-986b-81b3-9f6c-503176ca4b19` 的 session 为 `01a2b88b-53be-7087-be8d-14a7f29d4ce9`，与所有原 session 不同。`PRAGMA integrity_check=ok`，工作区树前后一致，回写 `accepted=1 rejected=0 duplicate=0`。

## 测试与门禁

- 探针：`~/bin/bot-test-run bun run eval/acp-602-loop/run.ts` → `pass=true`（5 步全 true，OMP `omp/19.8.14`，default off）。
- 定向 ACP 7 套件（`acp-writeback`、`acp-memory`、`acp-plugin`、`acp-approval`、`acp-idempotency`、`acp-isolation`、`acp-panel`）：**85 pass / 0 fail / 1386 expect**（18.84s；含本轮 4 条新增/扩展单测）。
- 全套根测试（`TMPDIR=.cogmem/tmp env -u MG_MODEL ~/bin/bot-test-run bun test __tests__`）：
  - pristine `ddc2b4b9`：**1951 pass / 0 fail / 277 files / 11129 expect**（396.37s）。
  - 本分支（安全门后）：**1951 pass / 0 fail / 277 files / 11129 expect**（389.38s）。与 pristine 一致，0 回归。
- 全套 shell 测试（`cd shell && TMPDIR=../.cogmem/tmp env -u MG_MODEL ~/bin/bot-test-run bun test test`）：
  - pristine `ddc2b4b9`：**1115 pass / 2 skip / 0 fail / 155 files / 31864 expect / 1117 tests**（352.10s）。
  - 本分支（安全门后）：**1119 pass / 2 skip / 0 fail / 155 files / 28448 expect / 1121 tests**（369.51s；+4 tests 为本轮新增单测）。本机 pristine 未复现 4 条 bwrap 失败（bwrap 可用），两边 0 fail；expect 计数随环境/测试路径有波动，pass/fail 无回归。
- 静态（安全门后）：根/shell `typecheck` 0；`build` OK；`reachability` OK（433 files / 25 product entries / 16 api-only）；`budget-check` OK（74 areas / 105159 lines / 813 export symbols）；`leak:check` OK；`lint:test-timing` OK；`npm pack --dry-run` OK（5485839 B / unpacked 10538025 B / 791 entries）；`git diff --check` 干净；测试/探针后无 `observatory`/`bwrap`/`bun test` 残留进程。

## 净行数

- 安全门增量子提交（相对 `b2c52528`）：**+133 / -20（净 +113）**（未含本报告二次修改）：产品/界面 +25/-8（`acp-approval.ts` +10/-1、`acp-panel.ts` +5/-1、`app.ts` +3/-2、`plugins/acp.ts` +4/-2、`tasks.js` +3/-2）；测试 +104/-8；README/freeze +4/-4。

- 首提交 `b2c52528` 产品/测试/文档：`+78 / -8`（净 `+70`）：`shell/src/acp-writeback.ts` +24/-4；`shell/src/plugins/acp.ts` +1/-1；`freeze-budget.json` +1/-1；`README.md` +2/-2；`shell/test/acp-memory.unit.test.ts` +29/-0；`shell/test/acp-writeback.unit.test.ts` +21/-0。
- 首提交证据：`eval/acp-602-loop/run.ts` +931、`results.json` +836、`logs/` +169、`REPORT.md` +90；加安全门提交（产品/测试/界面 +129/-16，测试增量含在 +104/-8 内，README/freeze +4/-4）与本报告更新后，最终 `origin/main..HEAD` 总行数见提交后 `git diff --numstat` / issue #602 评论。

## 残留与边界

- OMP 实测版本为本机 `omp/19.8.14`（派活基线写 19.7.1；以实际版本记录）；沙箱后端为 `bwrap`（非 Landlock），未改权限/部署/居民进程。
- 真实模型调用共 9 次 OMP（7 次完成、2 次取消），沿用既有本地网关，未新增付费服务；探针直接调用 `acpPlugin` 而非完整 shell CLI capture 层。
- 编译故障与损坏账本探针为宿主故障注入（真实 OMP 结果/真实 kernel/账本），未在真实进程里对账本写入瞬间做 SIGKILL；#626 的 SIGKILL 重启对账与 #628 的账本追加失败恢复单测保留。
- cap-vs-floor 采用金额邻域关键词方向识别（±12 字符），是结构性 fail-closed 规则而非完整 NLP；真实模型偶发输出偏差时需新的任务/审批重试（本轮 0 重试）。
