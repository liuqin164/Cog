# #609 沉淀层堆积探针与缺口收口

- 基线：`a70e2007`（main，含 #609 初版合并/覆盖/衰减机制）
- 修复分支：`feat/609-sediment-compaction`
- 探针：`bun eval/sediment-accumulation/run.ts`（确定性、隔离临时库、无模型/embedding 调用；入口为生产 `KernelAgentMemoryBackend.sediments`，`limit=3` 未调高）
- 探针场景：同实体 4 条换词重复、两个实体各自多事实、同名不同主题（青禾预算/青禾演示）、旧结论显式更正、40 天未召回沉淀、同事件重复编译、121 条 active 规模回归
- 结果文件：`eval/sediment-accumulation/results.json`（完整基线与修复后输出）

## 指标（基线 → 修复后）

| 指标 | 基线 `a70e2007` | 修复后 |
| --- | ---: | ---: |
| 沉淀池总行 | 31 | 22 |
| active / superseded / archived | 15 / 15 / 1 | 9 / 12 / 1 |
| active topic 行 / 重复 topic 行 | 14 / 5 | 8 / 0 |
| 同事件重复编译池增长 | +2 | 0 |
| 探针查询通过（正例召回、负例/过期不注入） | 0/8 | 8/8 |
| 注入重复事实数 | 0（全部事实合并为 1 条巨型 node） | 0 |
| 8 查询注入 token 合计 / 峰值 / 均值 | 736 / 92 / 92 | 57 / 14 / 7.13 |
| 单查询延迟 均值 / 峰值 | 0.923 ms / 1.043 ms | 0.884 ms / 1.164 ms |
| 121 active 规模回归：目标命中 / 延迟 | 未命中 / 2.662 ms | 命中 / 3.17 ms |
| 旧结论降级（superseded、confidence ≤0.3、锚点保留、链尾 active、不注入） | 通过 | 通过 |
| 归档不注入（账本原文完整） | 失败（归档文本仍在 active node 中被注入） | 通过 |
| 归档可恢复（restore 后 active、召回、次日衰减保持 active） | 不支持 | 通过 |
| 负例：不同实体不误合并 / 同名不同主题不去重 | 通过 / 通过 | 通过 / 通过 |
| 探针 checks / `--strict` | 3/9，失败 | 9/9，通过（rc=0） |

延迟为单次本机隔离运行观测值，受机器负载有波动；修复后同规模查询未变慢，规模回归因去掉 `LIMIT 100` 截断而扫描全部 active，121 行约 3 ms。

## 发现并修复的现存缺口

1. **规模回归**：`SedimentStore.findRelevant` 的 FTS 失败回退只扫前 100 条 active，池子变大后目标漏召回。改为按相关性评分排序、去重后截断，不再固定截 100；过滤单 bigram 噪声（阈值 ≥2）。
2. **重复堆叠**：重复编译同一事件每次新增版本；同实体换词 topic 记录跨 scope 堆积。改为同事实原地更新/合并锚点，topic 仅在 `scopeKey` 与文本都相关（规范化标点/填充词/包含关系）时合并，避免误合并“不同实体”“同名不同主题”；更正流程不新建无历史 topic scope。
3. **召回精度塌陷**：node 汇总文本包含全项目事实，任意查询经包含关系合并后注入整段。后端对多子句 node/topic 按查询相关性子句聚焦（≤2 子句及纯英文记录不切分），保留原 `limit=3`/20 条/300 token 上限。
4. **归档泄漏与可逆性**：`decay` 归档后未被 active node/global 副本清除，且缺恢复入口。`decay` 每次从 active node/global 剪掉 archived 文本（含更正编译重建的投影）；新增 `SedimentStore.restore(id, now)` 将归档记录恢复为 active/hot 并记一次召回时间；归档记录原文与账本事件均保留。
5. **旧结论降级**：复核现有 `supersede`/`supersedeChain` 机制已满足（置信度降到 ≤0.3、`superseded_by` 链尾 active、锚点保留），只补探针断言与回归保护。

## 改动文件

- `src/store/SedimentStore.ts`：规范化/相关性评分、`findRelevant` 去重与全量候选、归档剪枝、`restore`、`updateContent`
- `src/sediment/SedimentCompiler.ts`：原地合并/去重、重复已编译不增行、更正不新建 topic scope、句子级相关去重
- `src/agent/AgentMemoryBackend.ts`：查询聚焦、按 kind 的规范化合并
- `freeze-budget.json`：`src/agent` 5032→5048、`src/sediment` 482→521（其余不变）
- 测试：`__tests__/sediment-store.unit.test.ts`、`__tests__/sediment-compiler.unit.test.ts`、`__tests__/sediment-lane-backend.unit.test.ts`（新增 4 条 + 扩展 1 条断言）
- 探针与结果：`eval/sediment-accumulation/run.ts`、`results.json`、`results.md`

## 验证

- 探针：`~/bin/bot-test-run bun eval/sediment-accumulation/run.ts --strict` → 9/9 checks，rc=0
- 根测试：`~/bin/bot-test-run bun test __tests__` → 1925 pass / 0 fail（273 文件，10791 expect；基线 `a70e2007` 为 1921/0，本批新增 4 条）
- Shell 全套：`cd shell && ~/bin/bot-test-run bun test test` → 1061 pass / 10 skip / 4 fail（152 文件；4 fail 均为本机 bwrap 不可用既有环境失败，与基线一致）
- 根/shell typecheck：0；`budget-check`：OK（74 areas / 102768 lines，14 tools / 28 commands / 6 states / 90 tables / 810 export symbols）；`leak:check`、`reachability`、`lint:test-timing`：OK
- 最后一行产品代码改动（英文记录聚焦保护）后复跑受影响三测试文件：72 pass / 0 fail（512 expect）+ 根 typecheck 0 + budget OK + 探针 9/9
- CI：推送后由 GitHub Actions 跑同一套门禁（结果见线程报告）

## 残留

- 语义换序/同义改写（如“负责人是苏晚晴” vs “由苏晚晴负责”）未做合并；保守策略优先避免误合并不同实体/同名不同主题。
- 未识别“更正”措辞的隐式新事实仍可能与旧句共存（依赖既有显式更正机制，本批未重造）。
- `restore` 仅提供 store API，未加 CLI/观测台按钮。
- 归档剪枝每次 decay 扫描 active node/global 与 archived 行，超大归档表需关注夜间成本；探针规模 121 active 延迟约 3 ms。
- 无新增注释；未合 main、未部署、未发版。
