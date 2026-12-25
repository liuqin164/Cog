# Cog #625 ACP owner 审批与工作区白名单报告

日期：2026-12-25（返工 2026-12-26）
分支：`feat/625-acp-owner-approval`
基线：`feat/624-acp-os-isolation` @ `68d0f1ee`
代码提交：初轮 `97224c92` · 返工 `0d5676a2`（堆叠 `97220cba`）
探针脚本：`eval/acp-approval/run.ts`
探针结果：`eval/acp-approval/results.json`

## 实现

- 新增 `shell/src/acp-approval.ts`：owner 审批账本（`<dataDir>/acp-approvals.json`，0600，原子写）。
  - 审批记录绑定完整规范化执行请求摘要 `requestHash` 与脱敏 `scope`（`agent`、`task`、`goal`、`fences`、canonical `workdir`、`actions`、具体 `verifyCommand`、`allowPermissions`），并保留 `taskHash`/`taskPreview`/`workspace`/`actions` 兼容视图及 `requestedBy`/`approvedBy`/`deniedBy`、时间戳、到期时间与状态。
  - 状态机：`pending → approved → consumed`，或 `pending → denied`、待批/已批超时 `expired`；已批 10 分钟过期，待批 10 分钟过期；消费一次即失效，完整请求任一关键参数、任务/工作区/动作不匹配或伪造编号均拒绝并记决定。
  - 每次 request/approve/deny/consume/expire/reject 都追加决定账本条目（谁、何时、任务预览、工作区、动作、原因）；任务文本先经凭据/秘密脱敏再写预览与摘要，账本不含原始凭据。
- `shell/src/plugins/acp.ts`：
  - `delegate_acp` 新增 `approvalId` 参数；模型传入的 `allowWrites`、`approved`、`ownerApproved` 等布尔值不再是授权。
  - 任何写/权限/验证动作（`write|permissions|verify`）先查账本：无 `approvalId` 时生成并返回待批 request id（写委托被拒）；伪造/未批/已拒/已用/过期/任务不匹配/工作区不匹配/动作不匹配一律 fail-closed 拒绝，不启动 ACP 执行器。
  - 请求/校验前按 canonical realpath 校验工作区白名单：`acp.json` 的 `allowedWorkspaces` 加上主人配置的 shell workspace；白名单外目录、符号链接越界、跨项目目录拒绝（`delegate_acp_rejected: workspace_not_allowed`）。合法只读工作区内的任务无需逐次确认。
  - `verifyCommand` 沙箱传入 `network: 'deny'`；ACP 执行器保持网络允许（需要模型 API），但 `verifyCommand` 不继承显式 agent config.env。
- `shell/src/plugins/sandbox.ts`：`sandboxedCommand` 新增 `network?: 'allow' | 'deny'`（默认 allow）。`bwrap` 增加 `--unshare-net`；`sandbox-exec` 增加 `(deny network*)`；Landlock ABI ≥ 4 设置 `handled_access_net = BIND_TCP | CONNECT_TCP` 且不授权则拒绝 TCP，ABI < 4 时 fail-closed。
- `shell/src/commands.ts` + `shell/src/app.ts`：扩展 `/approvals acp list`、`/approvals acp approve <编号>`、`/approvals acp deny <编号>`，只有 owner 命令面可批准；模型工具无法调用该命令；账本可查。
- `shell/src/state/agent-loop.ts` 与工具说明：告知模型写动作必须取得 owner 对精确任务/工作区/动作的审批并传 `approvalId`。
- README 更新：`allowedWorkspaces` 配置、`acp-approvals.json` 账本与 `/approvals acp` 用法。

## 合成探针结果（`results.json`）

`eval/acp-approval/run.ts`：8/8 探针通过。

| 探针 | 结果 | 证据 |
|---|---|---|
| `workspaceWhitelist` | 通过 | 白名单外目录、白名单内 symlink 指向外部、未列入白名单的跨项目目录均 `delegate_acp_rejected: workspace_not_allowed`；白名单内合法只读调用成功且未改动文件 |
| `verifyNetworkDenied` | 通过 | 真实本地监听端口在 `verifyCommand` 内连接被拒（`DENIED:EACCES`），验证命令在禁网沙箱中运行 |
| `noApprovalRejected` | 通过 | 无审批写被拒 `owner_approval_required`，只生成 pending 请求，工作区无改动、执行器未启动 |
| `forgedParamsRejected` | 通过 | `approved/ownerApproved` 布尔值不授权；伪造 `approvalId: acp-forged` 被拒 `owner_approval_unknown`，账本无已批/已用记录 |
| `scopeBindingAndLegitLoop` | 通过 | 批准 A 任务不能用于 B 任务（`approval_task_mismatch`）或另一工作区（`approval_workspace_mismatch`）；同任务同工作区同动作带 `approvalId`、`verifyCommand` 写闭环成功，git 变更、验证退出 0、账本 `consumed` |
| `reuseRejected` | 通过 | 同一批准第二次使用被拒 `approval_already_used`，执行器不再运行（log 仍只有 1 次） |
| `expiredRejected` | 通过 | 批准后超过 TTL 被拒 `approval_expired`，账本状态 `expired` 且有决定记录；工作区未改动 |
| `ledgerAuditAndRedaction` | 通过 | 账本 0600；决定记录含 who/at/workspace/actions/taskPreview；任务内假 `api_key` 被脱敏，账本无原始凭据 |

补充实证：`shell/test/acp-approval.unit.test.ts` 7 条新单测覆盖上述场景及 `/approvals acp` owner 命令；`acp-isolation.unit.test.ts` 的 `verifyCommand` 单测加入本地监听端口连接被拒的断言。

## 测试与检查

- 根测试：`~/bin/bot-test-run bun test __tests__` → **1921 pass / 0 fail**（273 文件，408.10s）
- Shell 测试：`cd shell && ~/bin/bot-test-run bun test test` → **1043 pass / 10 skip / 4 fail**（151 文件，353.31s；4 条为 win-test 无 bwrap 的既有环境失败，基线 1036/10/4，新增 7 条审批单测）
- 根/shell `bun run typecheck` → 0 错误；`bun run build` → 0；`bun run reachability` → OK（429 文件 / 25 entry / 16 api-only）；`bun run lint:test-timing` → OK；`bun run leak:check` → OK；`git diff --check` → OK
- `bun scripts/budget-check.ts` → OK（74 areas / 101784 lines，14 tools，28 commands，6 states，90 tables，810 export symbols）；冻结线 `shell/src` 8921→9257、`shell/src/plugins` 5578→5609（实测 5609）
- 隔离探针：`eval/acp-isolation/run.ts` → Landlock，4/4 探针通过（readOnly/write/verifyCommand/failClosed）
- 审批探针：`eval/acp-approval/run.ts` → 8/8 探针通过

## 净行数（基线 `68d0f1ee` 起，不含本报告与结果 JSON）

- 代码提交 `97224c92`：13 文件 +991/-74，净 **+917**
  - 产品源（`shell/src`）：+394/-27，净 **+367**（其中 `shell/src/acp-approval.ts` +304）
  - 产品测试（`shell/test`）：+337/-40，净 **+297**
  - 探针脚本（`eval/acp-approval/run.ts`、`eval/acp-isolation/run.ts`）：+254/-2，净 **+252**
  - README 与冻结线：+6/-5，净 **+1**
- 另计 `eval/acp-approval/results.json`、`eval/acp-isolation/results.json` 与本报告。

## 返工：完整规范化执行请求绑定（2026-12-26）

针对 Dot/Susan 00:00 复核缺口，返工提交 `0d5676a2` 完成：

- `AcpExecutionRequest` 规范化摘要统一覆盖 `agent`、`task`、`goal`、`fences`、`canonical workdir`、`actions`、`verifyCommand`、`allowPermissions`；审批账本记录 `requestHash` 与完整 `scope`，请求/批准/拒绝/消费/过期决定均带 `requestHash` 与脱敏后的 `scope`。
- 导出 `normalizeAcpExecutionRequest`、`acpExecutionFingerprint`、`formatAcpExecutionScope` 作为唯一摘要协议；审批账本与后续 #626 幂等任务指纹复用同一函数，不另造协议。
- 工具请求参数（goal、fences、具体 verifyCommand、agent）任一变更后，同一 `approvalId` 均以 `approval_request_mismatch` fail-closed 拒绝，不启动执行器；原参数按原样重试仍可用一次。
- `/approvals acp list`、`approve` 输出与账本均展示脱敏后的完整范围（agent/actions/allowPermissions/workdir/task/goal/fences/verifyCommand），verifyCommand 原样展示并绑定，不存在只换验证命令仍过审批的路径。
- 新增 4 条拒绝测试：同 task 改 goal、改 fences、改 verifyCommand、改 agent 各一条；第 4 条同时验证原参数闭环仍可用。`shell/test` 三个 ACP 套件 **30 pass / 0 fail**。
- 探针新增 `executionRequestBinding`（同 task 改 goal/fences/verifyCommand/agent 均被拒且原请求闭环成功），`eval/acp-approval` 由 8 项增至 **9/9**。

返工后全套验证：

- 根测试：`~/bin/bot-test-run bun test __tests__` → **1921 pass / 0 fail**（273 文件，394.74s）
- Shell 全套：`~/bin/bot-test-run bun test test` → **1046 pass / 10 skip / 5 fail**（151 文件，346.27s；4 条为既有 bwrap 环境失败；第 5 条 `soak-memory` 并发 flake 单跑通过 **1 pass / 0 fail**，heap slope 12973 < 65536，与基线已知 flake 一致）
- 定向 ACP 单测：**30 pass / 0 fail**（293 expect；`acp-approval`+`acp-plugin`+`acp-isolation`）
- `eval/acp-approval`：**9/9**；`eval/acp-isolation`：**4/4**（Landlock）
- typecheck（根+shell）、budget-check（101847 lines / 74 areas）、reachability、lint:test-timing、leak:check、build、`git diff --check` 全通过；冻结线 `shell/src` 9257→9308、`shell/src/plugins` 5609→5621
- 返工净行数：11 文件 **+293/-102（净 +191）**；其中产品源 +119/-56（净 +63）、测试 +120/-33（净 +87）、探针脚本 +50/-9（净 +41）、README/冻结线 +4/-4（净 0）
- 真实 OMP 沙箱闭环与 Landlock TCP 之外禁网残留维持原留痕，按 Susan 要求在三门收尾实证，本轮不重复催。

## 残留与边界

- **真实 OMP 沙箱读写闭环未在本轮通过，留到安全门 3 收尾复测**：win-test 上 bwrap 不可用，Landlock 只读任务禁止写 `/tmp`，实测 OMP 19.7.1 启动 ACP 时需要解包原生插件到 `/tmp/.omp`，报 `EACCES: permission denied, mkdir '/tmp/.omp'`；且 OMP 的 provider 配置在宿主 `~/.omp`，沙箱按设计不可读、也不复制凭据。需在 bwrap 主机复测，或为 ACP 执行器提供工作区内/独立可写的原生缓存目录与非敏感 provider 配置注入后再验证真实 OMP 读写闭环。
- **Landlock 禁网范围**：当前 Landlock 只限制 TCP bind/connect（ABI ≥4）；UDP/原始套接字未覆盖。`bwrap` 与 `sandbox-exec` 路径为全网络禁止；verifyCommand 在 Landlock ABI<4 时 fail-closed。
- **显式 agent `config.env`**：`verifyCommand` 不继承显式 agent env（单测已断言 `configEnv=null`）；owner 在 `acp.json` 为 ACP 执行器显式配置的 env 仍会传给执行器供模型 API 使用。非必要凭据的最小化/凭据注入收敛留到安全门 3。
- **审批使用语义**：一次性批准在成功授权启动执行器前即标记 consumed；执行失败或崩溃后需重新取得 owner 批准，不自动重试或复用。
- **历史 `eval/acp-spike/run.ts`**：本轮未更新/重跑其真实模型长测脚本（旧脚本不含 owner 审批参数与白名单配置）；#625 验收采用合成场景实证，真实 OMP 复测按上项留到门 3。
- **工作区白名单来源**：`<dataDir>/acp.json` 的 `allowedWorkspaces` 与 shell 配置的 workspaceRoot；模型无法修改，未列入的目录一律拒绝。
