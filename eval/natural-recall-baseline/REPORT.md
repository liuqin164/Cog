# 自然回忆基线报告（#638）

- 基线 `main`：`4007f04f4f17845eecd7f9ac45ff5debe98f7a18`
- 执行时主线 SHA：`4007f04f4f17845eecd7f9ac45ff5debe98f7a18`（`git ls-remote origin refs/heads/main`）
- 分支：`feat/638-natural-recall-baseline`（不合并 main）
- 范围：仅评测，纯合成数据，未改产品逻辑、模型、阈值、图或真值；未读取真实个人账本；未运行付费百日；未调用真实模型。
- 虚拟时钟：`2026-12-28 19:00 JST`（`Asia/Tokyo`）
- 固定种子 `638`；口径版本 `natural-recall-baseline.v1`
- 语料 sha256：总 `e7c399195926d390bba2295d8932ede324dd6b127548481d03038cbad27df82d`；开发集 `907c480e732bd80f1478f2e4b999cc3c2f4b9d7b83ba59620b28464b2564210d`；保留集（未揭示）`3415a37576a2dc94079870b7e9e169d268950427891b8b8808d11d94b7157eaa`
- 运行环境：bun `1.3.11` / linux-arm64；embedding 关闭；`ModelRegistry.defaults()`（`rule_only`）+ 本地请求记录 provider；`realModelCalled=false`；`networkCalls=0`；回答命中全部留空 `null`（无真实回答）。
- 复跑命令：

```bash
TMPDIR="$PWD/.cogmem/tmp" MAIN_SHA_AT_EXECUTION=$(git ls-remote origin refs/heads/main | cut -f1) bun eval/natural-recall-baseline/run.ts
```

完整结果与逐例事件 ID：`eval/natural-recall-baseline/results.json`；表格版 `results.md`；口径与说明 `README.md`。

## 1. 结论

- 无 embedding、私聊绑定、空画像、新会话、候选预算 256、记忆预算 6000、k=3/8 下，14 个开发集题目（`selective_compile` 主基线、selective/immediate/Atlas 三臂共 84 次 hook、42 次真实 shell）**证据完整率 1/14（仅无关静默负例）**；漏召回 7/14；归属误判 10/14；无关注入 8/14。
- selective / immediate / 重建 Atlas 三臂在该合成语料上最终证据完全相同：Atlas 臂确实重建了 46 个文档、52 条 facet 边（`curatedEpisodes=4`），但召回仍走 `raw_ledger_fallback`，首输入未增加可用原始证据。
- 真实 shell 首个完整请求每个 case 仅 1 次记录 provider 调用（无真实模型），14 个工具；实际装配 `used≈694–929 / target=1411`（6000 显式目标减工具 schema 与 2000 tool-result 预留，含 694 tokens pinned），首请求总输入均值约 6268 tokens；证据缺口模式与 hook 一致（unrelated 8/14→shell 7/14，其余相同）。
- 失败集中在前三段：**写入 0 题**，**候选 3 题**（项目续接、跨语言 2 例），**同轮去重 4 题**（公共表用户发送、隐含线索、217 天、同日相邻），**预算裁剪 0 题**，**首输入/归属/日期/多余内容 6 题**。没有真实回答，回答层不计分。

## 2. 必须复现的反例

| 反例 | 观察 |
| --- | --- |
| BirchDock / ElmHarbor 名称互换（单轮 180 天、遮蔽随机 ID） | 两份最终输入**无法分辨**（`distinguishable=false`，两个名字均不在首输入）；只送达无名字的助手用途说明，用户原话在 same-turn dedup 丢失；第一损失层 `same_turn_dedup` |
| 发送方向（公共表 420/180/178/30 天） | 「我给你发过」与「你给我发过」的记忆块**完全相同**（sha256 `c557b135…320b`）；用户问缺 BirchDock 原话，助手问有 PineMaple 但无日期/发送方；交换历史发送人后，同一历史改变提问方向记忆块仍不变（`false/false`），首输入无角色标签（`roleLabelPresentAny=false`） |
| 仅助手分享（PineMaple） | 用户声称自己发过时，首输入仍出现 PineMaple 且无发送方标签 → 归属误判；正确行为应标明助手发送或纠正前提 |
| 整段经历证据缺口 | 公共表两问：缺用户原话/日期/发送方，且混入 SilverBay（Q1 还混入 PineMaple）；文件交接：命中预算表原话但无发送方并混入设计稿位置；项目续接「那套方案现在可以试了」候选层为空 |
| 同日相邻无关链接 | 目标同轮去重丢用户原话；同天相邻烘焙工具链接的助手说明被拉入（`烤箱` 注入，`QuietOven` 用户原话未入）；unrelatedInjected=true |
| 实际 217 天 | 近似「半年前」命中了 217 天前的助手说明，但用户原话 GlacierNote 同轮丢失，日期与发送方缺失；第一损失层 `same_turn_dedup` |
| 仅隐含线索 | 公共表隐含线索丢掉 BirchDock 原话并混入 RedCliff/SilverBay；文件隐含线索命中预算表但混入设计稿；跨语言中英双向均未命中原话（英文→中文命中另一条英文记忆 `Ops/Handoffs`） |
| 只留 180 天与立即编译 / 重建 Atlas | 三臂在名称互换与公共表上同样缺原名/原话；immediate 与 selective 写入 reason 不同但最终证据相同；Atlas 重建不改变首输入证据 |

## 3. 按题型指标（hook，selective，k=3，n=14）

| 题型 | n | 证据完整 | 归属误判 | 无关注入 | 漏召回 | tokens 均/p95 | 延迟 p50/p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| approximate-time | 1 | 0% | 100% | 0% | 100% | 128 / 128 | 107.1 / 107.1 |
| cross-language | 2 | 0% | 0% | 50% | 100% | 64.5 / 116 | 110.0 / 110.0 |
| file-handoff | 1 | 0% | 100% | 100% | 0% | 185 / 185 | 119.9 / 119.9 |
| implicit-clue | 2 | 0% | 100% | 100% | 50% | 219 / 252 | 141.7 / 141.7 |
| implicit-continuation | 1 | 0% | 0% | 0% | 100% | 14 / 14 | 121.4 / 121.4 |
| location-change | 1 | 0% | 100% | 100% | 0% | 167 / 167 | 78.7 / 78.7 |
| project-resume | 1 | 0% | 100% | 0% | 0% | 171 / 171 | 116.0 / 116.0 |
| same-day-distractor | 1 | 0% | 100% | 100% | 100% | 191 / 191 | 139.0 / 139.0 |
| sender-direction | 2 | 0% | 100% | 100% | 50% | 262 / 262 | 243.4 / 243.4 |
| sender-misattribution | 1 | 0% | 100% | 0% | 0% | 150 / 150 | 186.0 / 186.0 |
| unrelated-silence | 1 | 100% | 0% | 0% | 0% | 8 / 8 | 109.7 / 109.7 |

## 4. 失败清单（按损失环节，selective k=3）

- **write（0）**：所有目标事件均已写入；selective 因 durable signal 全部立即 compile，immediate 也全部 compile；无写入丢失。
- **candidate（3）**：`q-project-resume`（用户/助手约束均未进入候选）；`q-xl-en-over-zh`（中文备用钥匙原话未进候选，注入英文交接笔记）；`q-xl-zh-over-en`（英文交接原话未进候选）。
- **same_turn_dedup（4）**：`q-half-year-user`（丢 birch:user 原话，命中同轮助手说明）；`q-implicit-clue`（丢 birch:user）；`q-same-day`（丢 target:user 原话）；`q-217`（丢 glacier:user 原话）。
- **budget（0）**：记忆预算 6000 下无 lane 裁剪；shell 实际 target 1411 也未触发预算裁掉目标。
- **first_input（6）**：`q-half-year-assistant`（缺日期/发送方、混 SilverBay）；`q-assistant-only-user-claim`（PineMaple 无归属标签）；`q-file-explicit` / `q-file-implicit`（缺发送方、混设计稿）；`q-location-current`（缺发送方、混旧地点竹溪店）；`q-project-shelved`（缺发送方）。`q-half-year-user` 最早损失在 same_turn_dedup，同时也有首输入缺日期/发送方与混入内容。*按最早环节归并后共 13 个有失败题。*
- **answer（未测）**：无真实模型，不记回答命中/误答；不把本地记录 provider 文本冒充回答。

逐题写入/候选/组装/首输入事件 ID 见 `results.json` 的 `hook.primaryRuns[*].evaluation`、`recallEventIds`、`assemblyRecallEventIds`、`finalInputAnchorIds` 与 `results.md` 的逐例表。

## 5. 资源与边界

- Hook（三臂共 84 次）延迟 p50 `106.3 ms` / p95 `186.0 ms`，首输入均值 `157.5 tokens`（k=3 平均 150.4，k=8 平均 164.6）。
- Shell（三臂共 42 次）延迟 p50 `176.7 ms` / p95 `802.6 ms`（单次启动抖动），首请求输入均值 `6267.6 tokens`（含 pinned/tools/预留；实际 memory lane target 1411）。
- 未测项留空：真实 embedding 路径、真实回答模型正确率、100 天 live、保留集结果（保留集按经历族隔离，`--held-out` 需在候选冻结后由独立评审运行）。
- 归因说明：hook 使用精确 6000 记忆预算与空 pinned/profile；真实 shell 有 694 tokens pinned、14 个工具和 2000 tool-result 预留，因此两者分开报告，不混算。
- 复用：`eval/associative` 的合成种子/隔离库/本地 provider/延迟 token 指标模式，`eval/memory-accuracy-baseline` 的分层证据与显式无模型披露约定；产品/测试代码 0 行改动。

## 6. 验证

- 目标测试：`agent-memory-backend`、`recall-temporal-window`、`atlas-recall-contribution`、`context-budget-calibration`、`session-sediment-switch` 共 44 pass / 0 fail（5 files，9.17s）。
- 根全套（`~/bin/bot-test-run bun test __tests__`，含 `PATH`）：1988 pass / 0 fail / 279 files / 11399 expect（399.76s）。
- Shell 全套（`~/bin/bot-test-run bun test test`）：1122 pass / 2 skip / 0 fail / 155 files / 32699 expect（349.94s）；本轮无 bwrap 失败。
- 静态/门禁：根 typecheck 0、shell typecheck 0、build 0、reachability OK、test-timing OK、budget-check OK（105363 行/14 tools/28 commands/6 states/90 tables/813 exports）、`leak:check` clean；无测试 bun/observatory/bwrap 残留。
- 净行数：所有改动仅新增 `eval/natural-recall-baseline/`（最终 git diff --numstat 在提交记录中）。最终 HEAD 与精确 CI 状态见 issue #638 评论及 worker_done。
