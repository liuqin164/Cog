# Cog #626 ACP 委托幂等与安全门收尾报告

日期：2026-12-26
分支：`feat/626-acp-idempotency`
基线：`feat/625-acp-owner-approval` @ `98395046`
代码提交：`80303c653aa328c605b63b3548fa6b9022839e1b`
返工代码提交：`a79d784aed5791dd54a2f98a59e5c4bd21081b70`
探针脚本：`eval/acp-idempotency/run.ts`
结果与日志：`eval/acp-idempotency/results.json`、`eval/acp-idempotency/logs/`

## 实现

- 新增 `shell/src/acp-tasks.ts`：持久化任务账本 `<dataDir>/acp-tasks.json`（0600、原子写）。
  - 每条任务保存持久任务 ID（`acp-task-<hex>`）、幂等 key 哈希与脱敏展示值、复用 #625 `normalizeAcpExecutionRequest` / `acpExecutionFingerprint` 的规范化请求摘要与完整 scope、状态（`running` / `succeeded` / `failed` / `needs_review` / `reviewed`）、工作区内运行缓存路径、写任务起始工作区快照（HEAD、status、ignored 存在性）、结果、原因、部分写标记与人工核对记录。
  - 账本 fail-closed：文件不存在视为空；JSON 解析失败、结构/任务记录不合法或读取异常明确报 `acp_task_ledger_corrupt` / `acp_task_ledger_unreadable`，拒绝新委托，不静默清空或覆盖原账本。
  - 容量：最多保留 200 条完整任务，`running` / `needs_review` 永不淘汰；被淘汰的终态任务若带幂等 key，保留低成本 tombstone（任务 ID、key 哈希、请求指纹、终态），同 key 重放返回 `acp_idempotency_expired`，换请求返回 `acp_idempotency_conflict`，绝不重新执行。
  - 启动/调用时 `reconcile()`：上一宿主遗留的 `running` 任务标 `needs_review`（`host_restarted_mid_task`），清理其工作区运行缓存，并按起始快照比较结束 HEAD/status/ignored 与是否 Git；无法证明无副作用时标 `partialWrite=true`，不自动重放。
  - `reviewed(id, owner)` 把 `needs_review` 标为 `reviewed` 并记录核对人与时间；其余状态拒绝。
- `shell/src/plugins/acp.ts`：
  - 同 `idempotencyKey` 先查任务账本与进程内 in-flight 表，再消费审批：并发同 key 只授权一次、只启动一次执行器，后到者等待同一 Promise 并拿到同一任务输出；顺序重试命中缓存结果（含任务 ID/状态）。
  - 同 key 不同规范化请求（含 task/goal/fences/agent/workdir/actions/verifyCommand/allowPermissions/resultFormat/deadlineAt）返回 `acp_idempotency_conflict`，不执行、不消费审批。
  - 写任务失败/崩溃/超时/取消后比较起始与结束 HEAD、dirty 状态与 ignored 状态：仅当 Git 有效、HEAD 不变、起始与结束均干净且无 ignored 条目时证明无副作用并标 `failed` + `partialWrite=false`；已 commit 后崩溃、非 Git、ignored 或状态未知一律标 `needs_review` + `partialWrite=true`，返回任务 ID、原因与 `/approvals acp reviewed <id>` 人工核对入口；重启遗留同口径。核对前/后同 key 重试均不会重放副作用。
  - 写任务成功验收同时识别已 commit 的 HEAD 变化（`git status` 为空但 HEAD 前进视为有改动）；非 Git 或 git 证据不可用标 `needs_review` + `partialWrite=true`。
  - 任务运行在宿主创建的工作区临时缓存 `.cog-acp-runtime-<taskId>`，提供隔离可写 `HOME`、`TMPDIR`、XDG 缓存/配置与 `PI_CODING_AGENT_DIR`（仍只允许工作区权限）；`acp.json` agent 可配 `runtimeFiles` 注入非敏感 provider 配置，路径越界拒绝；任务终态/失败后自动清理缓存目录。
  - `verifyCommand` 继续在禁网沙箱内独立运行；ACP 执行器宿主凭据环境白名单隔离，显式 `agentConfig.env` 仍为 owner 配置通道，`verifyCommand` 不继承它。
- `shell/src/acp-approval.ts`：
  - `AcpExecutionRequest` 增加 `resultFormat` 与 `deadlineAt`，纳入同一规范化摘要/指纹与审批范围展示。
  - `parseAcpDeadlineAt` 只接受合法 ISO 日期或 ISO 时间戳（含时区校验），拒绝任意文本/非法日期；`deadlineAt` 规范化成 UTC ISO 字符串或 `null`。
  - 审批界面/账本展示 `resultFormat`、`deadlineAt`；同审批换 `resultFormat` 或 `deadlineAt` 均 `approval_request_mismatch`，不启动执行器。
- `shell/src/plugins/sandbox.ts`：
  - Landlock 后端改为监督进程：执行器放入独立进程组，宿主退出（ppid 变化）时回收整组；宿主终态由 `runAcp` 按进程组 SIGKILL 回收，子进程退出也清理同组残留。
  - Landlock 禁网在 TCP bind/connect 规则之外加 seccomp 过滤器：拒绝非 `AF_UNIX` 的 `socket` / `socketpair`（覆盖 UDP、raw、AF_PACKET、AF_NETLINK、IPv6），保留本机 `AF_UNIX` 供可信本地 IPC；`bwrap` / `sandbox-exec` 继续整网拒绝。
  - `sandboxedCommand` 支持工作区内 `runtimeDir` 只写授权（ro 任务也可写缓存）；bwrap / sandbox-exec 同步支持。
- `shell/src/app.ts` + `shell/src/commands.ts`：新增 `/approvals acp tasks`（任务账本/待核对标记）与 `/approvals acp reviewed <编号>`；`/approvals acp list` 同时呈现最近任务与审批范围。
- README 更新 `acp.json`、`acp-approvals.json`、`acp-tasks.json`、审批/幂等/核对/缓存/禁网说明。

## 探针结果（初版 `80303c65`，8/8 通过）

`eval/acp-idempotency/run.ts`（真实 OMP 19.7.1 + 合成故障探针）：

| 探针 | 结果 | 实证 |
|---|---|---|
| `concurrentSameKey` | 通过 | 同 key+同一审批并发 4 次：仅 1 次 tick、1 条任务 `succeeded`、4 个输出完全一致、后到缓存带 `delegate_acp cached` 与任务 ID；审批仅消费 1 次；账本 0600 |
| `requestBinding` | 通过 | 同 key 改 `resultFormat` / `deadlineAt` 均 `acp_idempotency_conflict`；任意中文文本/非法日期 `invalid_deadline_at` 且不建任务/审批；写任务换 `resultFormat` / `deadlineAt` 均 `approval_request_mismatch` 且原参数闭环成功；请求与审批 scope 记录 `resultFormat=focused`、`deadlineAt=2026-12-30T00:00:00.000Z` |
| `partialWriteReview` | 通过 | 写代理追加 tick 后退出 7：任务 `needs_review` + `partialWrite=true`，输出含 `/approvals acp reviewed <id>`；重试不再执行（tick 仍 1）；人工核对后 `reviewed`，重试仍不重放 |
| `orphanCleanupNormalEnd` | 通过 | 代理及派生 `sleep 30` 两个 PID 在任务成功后均不存活，`ps` 仅表头；tick=1 |
| `restartNoReplayAndOrphans` | 通过 | 宿主 SIGKILL 前 `ps` 显示执行器+`sleep 30` 两个进程及账本 `running`；杀掉宿主后 `ps` 无残留、PID 均不存活；新进程核对为 `needs_review`/`host_restarted_mid_task`/`partialWrite=true`、缓存目录已删；同 key 重试返回待核对且 tick=1；核对后 `reviewed` 仍不重放（见 `logs/restart-orphans.txt`） |
| `landlockBeyondTcp` | 通过 | `verifyCommand` 内：TCP 连接失败、UDP bind `EACCES`、`AF_INET` raw / `AF_PACKET` / `AF_NETLINK` / `AF_INET6` socket 全被拒、`AF_UNIX` 本地 socket 可用；验证退出 0 且 `verification=accepted` |
| `agentEnvCredentialMinimization` | 通过 | 宿主注入的 `OPENAI_API_KEY` / `GH_TOKEN` / `MG_API_KEY` 在执行器内均为 `null`；仅显式 `CONFIG_ENV=explicit` 可见；`HOME` 为工作区内运行缓存；`verifyCommand` 不继承 `CONFIG_ENV`（既有单测） |
| `realOmpSandboxLoop` | 通过 | 真实 OMP 19.7.1 在 Landlock 沙箱内只读+写闭环成功：只读 29.5s 核对出日期/预算差异（`verification=accepted`，repo 干净，无缓存残留）；写 12.8s 仅改 `src/calc.mjs`（`a - b`→`a + b`），Cog 独立验证 `bun test/calc.test.mjs` 退出 0（`tests passed: 2`），任务均 `succeeded`，无 `.cog-acp-runtime-*` 残留；`agentConfig.env` 不存在，仅通过 `runtimeFiles` 注入非敏感的本地 `mg` provider 配置（`http://127.0.0.1:3425/v1`，合成 key `magpie`），不读取/复制宿主 `~/.omp` 凭据 |

补充单测：ACP 四个套件 `44 pass / 0 fail`（`acp-idempotency` 14 条，含返工新增的账本损坏/不可读 fail-closed、>200 条保留 running/needs_review 与旧写 key tombstone 拒绝重放、commit 后崩溃、非 Git、ignored、干净失败与 reconcile 同口径；另含 `acp-approval` 9 条、`acp-plugin` 14 条、`acp-isolation` 5 条；含命令面 `/approvals acp tasks|reviewed` 与 UDP 禁网断言）。

## 测试与检查

- 根测试：`~/bin/bot-test-run bun test __tests__` → **1921 pass / 0 fail**（273 文件，372.47s）
- Shell 全套：`cd shell && ~/bin/bot-test-run bun test test` → **1061 pass / 10 skip / 4 fail**（152 文件，340.36s；4 fail 均为本机 bwrap 不可用的既有环境失败）
- 定向 ACP：`acp-approval` + `acp-isolation` + `acp-plugin` + `acp-idempotency` → **44 pass / 0 fail**
- 初版 `80303c65` 的 `eval/acp-idempotency/run.ts` → **8/8 探针通过**（含真实 OMP；本轮返工未重跑，见残留）
- 根/shell `bun run typecheck` → 0 错误；`bun scripts/budget-check.ts` → OK（74 areas / 102652 lines，冻结线 `shell/src` 9563→9672、`shell/src/plugins` 6045→6062）
- `bun scripts/reachability-check.ts` → OK（430 files / 25 entries / 16 api-only）；`leak:check` → OK；`git diff --check` → OK

## 净行数（返工）
- 返工代码提交 `a79d784aed`（6 文件，不含本报告）：**+331 / -31 = 净 +300**
  - `shell/src/acp-tasks.ts` +118 / -9；`shell/src/plugins/acp.ts` +33 / -11；`shell/src/app.ts` +1 / -1
  - `shell/test/acp-idempotency.unit.test.ts` +175 / -6
  - README +2 / -2；`freeze-budget.json` +2 / -2

## 净行数（初版 80303c65）

- 代码提交 `80303c65`（13 文件，不含 results/logs/本报告）：**+1496 / -88 = 净 +1408**
  - 产品源 `shell/src`：+753 / -79 = 净 +674（`acp-tasks.ts` +196、`plugins/acp.ts` +342 净、`plugins/sandbox.ts` +77 净、`acp-approval.ts` +37 净、`app.ts` +22 净）
  - 测试 `shell/test`：+299 / -3 = 净 +296（新增 `acp-idempotency.unit.test.ts` 273 行；更新既有 ACP 断言）
  - 探针脚本 `eval/acp-idempotency/run.ts`：+436 / -0 = 净 +436
  - README + freeze 预算：+8 / -6 = 净 +2
- 另计结果提交：`eval/acp-idempotency/results.json`（201 行）、`logs/`（67 行）、本报告。

## 残留与边界

- **Landlock 禁网与 io_uring**：seccomp 已拒绝常规 `socket`/`socketpair` 非 `AF_UNIX` 域（UDP/raw/packet/netlink/IPv6），TCP 另由 Landlock 处理；未拒绝 `io_uring_setup`（在该环境对沙箱监督进程加此过滤会导致 Bun 运行时 SIGTRAP/无法启动验证命令，且 Node 依赖 io_uring 文件 IO），因此 `io_uring` 提权面未完全封闭；`bwrap` / `sandbox-exec` 后端仍为整网拒绝。win-test 上 bwrap 因既有 AppArmor/user namespace 限制不可用，bwrap 主机的真实 OMP 禁网闭环未在本机复跑。
- **真实 OMP 配置**：探针使用非敏感合成 provider 配置（本地 `mg` 端点 + 合成 key `magpie`）通过 `runtimeFiles` 注入，未读取或复制宿主 `~/.omp` 凭据；真实生产 provider 凭据注入仍须 owner 显式配置，本票只证明沙箱内读写+验证闭环与非敏感配置注入路径。
- **`agentConfig.env`**：宿主凭据环境已由白名单隔离且真实 OMP 探针 `config.env` 为空；`acp.json` 中 owner 显式配置的 `env` 仍会传给 ACP 执行器（供模型/运行器必要配置），`verifyCommand` 不继承；未对 owner 主动写入 `acp.json` 的敏感值做自动删除。
- **跨进程并发**：同宿主进程内同 key 并发已去重；两个进程共享同一 `dataDir` 的并发写不由任务账本仲裁（应用已有 ProcessLock 单主机假设）；若出现外部 hostId 的 `running` 任务，重启核对按 fail-closed 标 `needs_review`，不自动重放。
- **任务账本容量/内容**：最多保留 200 条完整任务（`running` / `needs_review` 永不淘汰），被淘汰终态任务的幂等 key 留 tombstone；0600 原子写；保存最终输出（与原 `acp-results` 缓存同级）与脱敏任务预览/规范化 scope，不加密，含工作区结果文本；凭据环境不进入账本 scope，但代理输出若包含工作区敏感内容仍会落在 0600 任务记录中。本轮返工未重跑真实 OMP 探针 `eval/acp-idempotency/run.ts`，沿用 `80303c65` 的 8/8 结果，返工行为由单测与全套回归覆盖；失败判定只比较 Git HEAD/status/ignored 存在性，不哈希工作区内容，存在 ignored 条目或非 Git 时一律保守标待核对。
- **`runtimeFiles` 信任边界**：仅允许写入工作区内任务运行目录的相对路径（越界拒绝）；owner 在 `acp.json` 内联的内容由 owner 负责，不自动从宿主配置目录复制文件。
- **Landlock 运行缓存目录**：每任务在工作区内创建 `.cog-acp-runtime-*` 并在成功/失败/异常后清理；宿主被强杀时由新进程 `reconcile()` 清理旧任务目录；若工作区被其他并发任务同时读取 git 状态，仍可能有跨任务工作区共享的既有干扰（超过本票同 key 幂等范围）。
