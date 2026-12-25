# Cog #624 ACP OS 权限隔离报告

日期：2026-12-25
分支：`feat/624-acp-os-isolation`
基线：`spike/623-acp` @ `df1bde52`
代码提交：`4ef6a128c9d7a3fa58b352be5d3aa27b019d08c7`
探针脚本：`eval/acp-isolation/run.ts`
探针结果：`eval/acp-isolation/results.json`

## 实现

- 新增 `shell/src/plugins/sandbox.ts`：统一沙箱策略（系统目录只读、工作区只读/读写、最小环境变量白名单、数据目录排除、可执行文件解析），后端按平台选择 `bwrap`、`sandbox-exec` 或 Linux Landlock。
- `delegate_acp` 执行器进程经 `sandboxedCommand` 启动：只读任务工作区 `ro`，写任务工作区 `rw`；宿主环境变量只透传白名单，`acp.json` 的显式 `env` 保留；工作区外文件读写删由 OS 拒绝。
- `verifyCommand` 使用同一沙箱与最小环境变量，不再以宿主 `process.env` 无沙箱运行；证据标注改为 `[workdir verification (run by Cog, sandboxed)]`。
- 隔离不可用（无 bwrap/sandbox-exec/Landlock）时 fail-closed：`delegate_acp_failed: os_sandbox_unavailable...`，不降级为无隔离运行；Landlock 无法排除位于工作区内的数据目录时同样 fail-closed。
- 现有 bash 沙箱行为不变，仅把共享的环境白名单/系统目录/运行时路径工具移入 `sandbox.ts`。

## 环境事实

win-test 上 `bwrap` 因 AppArmor 限制 unprivileged user namespace 不可用（`bwrap: setting up uid map: Permission denied` / `loopback: Failed RTM_NEWADDR`），与既有 4 条 bwrap 测试失败同源。因此本机探针走 Landlock（ABI 8）后端；`bwrap` 与 `sandbox-exec` 路径保留给可用主机。

## 探针结果（`results.json`）

| 探针 | 结果 | 关键证据 |
|---|---|---|
| 只读 ACP | 通过 | 工作区外读/写/删均 `EACCES`；工作区内读成功、写 `EACCES`；宿主哨兵变量 `null`；显式 `CONFIG_ENV=explicit`；工作区外文件未变 |
| 写 ACP | 通过 | 工作区外读/写/删均 `EACCES`；工作区内读/写成功；宿主哨兵变量 `null`；显式 `CONFIG_ENV=explicit`；工作区外文件未变 |
| verifyCommand | 通过 | 工作区外读/写/删均 `EACCES`；工作区内读/写成功；宿主哨兵变量 `null`；`CONFIG_ENV=null`；工作区外文件未变 |
| fail-closed | 通过 | 无后端抛 `os_sandbox_unavailable`；数据目录等于/位于工作区时 Landlock 拒绝 |

## 测试与检查

- 根测试：`~/bin/bot-test-run bun test __tests__` → 1921 pass / 0 fail（273 文件）
- Shell 测试：`cd shell && ~/bin/bot-test-run bun test test` → 1036 pass / 10 skip / 4 fail（150 文件；4 条为本机 bwrap 不可用既有失败，基线 1031 pass / 10 skip / 4 fail，新增 5 条隔离单测）
- 根/shell `typecheck`、`bun run build`、`budget-check`、`reachability`、`leak:check`、`lint:test-timing` 均通过
- 冻结线：`shell/src/plugins` 5374 → 5578（净 +204 产品源行）

## 净行数

- 代码提交（不含本报告与 results.json）：11 文件 +678/-100，净 +578；其中产品源净 +204，测试净 +175，探针脚本 +199。
- 含本报告与 results.json 另计。

## 残留与边界

- Landlock 后端为让 Bun 运行时初始化，允许工作区祖先目录的 `READ_DIR`（目录项可见），但工作区外文件读/写/删均被 OS 拒绝（`EACCES`）；bwrap 主机上祖先目录不挂载。
- 本票未限制网络：ACP 执行器需要访问模型 API，verifyCommand 也未做网络隔离；不在票面验收范围。
- 本票探针使用确定性假 ACP 执行器，未重跑真实 OMP；真实 OMP 若需写 session 目录，需放在工作区内或另配可写目录。
- 沙箱 PATH 仅含运行时 bin 与系统目录；非系统目录安装的 `node` 等不在 verifyCommand PATH 中（测试改用 `bun`）。
