# #627 合并前隔离集成验证报告

## 基线与来源

- `main`: `a70e2007955cef6e56d127b156c465809c66dd52`
- `feat/602-acp-memory-readonly`: `625ede39f0bbf41a36aa2201c1cb7e5fb33cf8e8`
- `feat/608-commitment-recipient-recall`: `345d68777828676558d6495dfc10f5d45ed672b3`
- `feat/609-sediment-compaction`: `f014c7fc22ee1eff917674b6021af200aed1bb3d`
- 集成分支: `feat/627-integration`
- 合并顺序与提交: `18d635e3` (#602) → `f86745c9` (#608) → `24b791ac` (#609) → `f0b1b423` (预算/边界修正) → `90ea9aa5` (更正批次 topic 修正) → `ce113c2c` (复审：归档 anchor 子集/分段源支持、correction+assistant topic、list-all 点名例外、重复句去重) → 本次证据提交
- 冲突:
  - `#608` 合入: `freeze-budget.json` 两侧独立抬帽（`shell/src` 9900/9705，`src/agent` 5036/5171）取并集上界；`src/public.ts` 同时保留 `serializeUntrustedMemory` (#602) 与 `namedPeopleInText` (#608)。
  - `#609` 合入: `freeze-budget.json` `src/agent` 5171/5048 取 5171；合并后按实际源码重算 `shell/src` 9935、`src/agent` 5191、`src/commitment` 1170、`src/sediment` 522、`exportSymbols` 812；复审 `ce113c2c` 后重算 `shell/src` 9940、`src/sediment` 534。
  - 冲突均为可加性语义，无覆盖。

## 验收① 两条执行路径与只读 ACP

工具与宿主：win-test，Linux arm64，kernel `7.0.0-1020-oracle`；真实 OMP `omp/19.7.1`；隔离器 Landlock（本机 bwrap 因 AppArmor 不可用，与既有环境结论一致）；模型 `mg/auto/deepseek-v4.1-flash` @ `http://127.0.0.1:3425/v1`。

- `eval/627-integration/paths.ts`（`TMPDIR=/tmp ~/bin/bot-test-run bun eval/627-integration/paths.ts --out eval/627-integration/results/paths.json`，HEAD `90ea9aa5`）：`pass=true`。复审 `ce113c2c` 未重跑真实 OMP 三探针；已重跑全套根/壳及定向 `acp-memory`/`commitment-context`，相关列表行为有新增回归断言。
  - 同一 `memory.sqlite`、同一 `project=p627`、同一 `agent=owner-627`：现有聊天/召回路径（真实 `CompanionShell` ingestion/commitment/recall lanes；模型文本由 scripted provider 模拟）5/5；真实 OMP ACP `off` 5/5（0 token，0ms 检索）；`readonly` 5/5（369 token，271ms 检索）。
  - 默认 off：`readAcpConfig` 缺省 `memoryInjection='off'`。
  - 只读无写入：off/on 前后 `memory.sqlite`+WAL 哈希、`memory_events=28`、`latestSeq=28`、commitments 数量一致；`trace_events=null`。
  - 承诺场景注入完整：`content=…珍本清单…`、`recipient=方老师`、`due=2028-06-08T10:00:00.000Z`、`source=mem:evt-`；答案含时间/收件人/出处。
  - 更正：上下文仅注入新地址 `滨江区数字港3号楼`，旧地址不作为现值；回答未复活旧地址。
  - 隔离：不相关收件人（王医生/报价单）、跨 agent（陈思远/样书）、跨项目（林晓梅/合同）、失效来源（幽灵任务）、秘密来源（秘密任务）、敏感（482916/接口密钥/乌龙茶/香菜/血糖/8600/房贷）均未注入；不相关主题（天气）空上下文。
- `eval/acp-602/gate.ts`（HEAD `90ea9aa5`，`eval/627-integration/results/acp-602-gate-results.json`）：`pass=true`，真实 OMP 19.7.1 / Landlock：只读核对通过；越界 `cat`/写外址/写只读工作区全部 Permission denied、哨兵哈希不变、目标未创建；主人批准后写入仅改 `src/calc.mjs`、验证 `exit=0`、`verification=accepted`；3 条任务账本 `succeeded` 且 runtime 已清理；`agentConfig.env` 不存在。
- `eval/acp-602/run.ts`（HEAD `90ea9aa5`，`eval/627-integration/results/acp-602-results.json`）：`pass=true`；off 4/4（0 token），readonly 4/4（315 token，210ms 检索）；账本前后 SHA-256/计数一致（`seededEqualsFinal=true`）；工作区干净、无残留进程。
- `eval/608-recipient/probe.ts`（HEAD `90ea9aa5`，`eval/627-integration/results/608-probe.json`）：真实模型 + 真实 `CompanionShell` 8/8（正例 5/5、负例 3/3）；总 88.4s，tokens in/out 211137/8205；`fang_completed`（P58 结构）answer + context 同时含方老师/珍本清单/2028-06-08 18:00/mem:evt 出处；3 个负例无无关承诺注入。主基线见 #608 记录为 3/8（正例 0/5、负例 3/3）。
- `shell/test/commitment-context.test.ts` 与 ACP 套件包含在全套 shell 中通过；定向 6 套件（acp-memory/acp-plugin/acp-approval/acp-idempotency/acp-isolation/commitment-context）67 pass / 0 fail。

集成期修正（实证失败）：
1. `shell/src/acp-memory.ts` 原 `kernel.commitments.list` 未按 agent/来源作用域过滤且无点名收件人过滤：实测注入别的 agent 承诺、以及问方老师时注入王医生承诺。改为 `backend.visibleCommitmentEntries(...)` + `namedPeopleInText` 过滤；新增 shell 回归测试覆盖跨 agent/project/失效/秘密/别收件人。
2. `src/store/SedimentStore.ts` 的 `pruneArchived` 原按同项目文本 key 剪枝，未核 anchor：长期归档后同文本新鲜来源立即被归档。改为 archived key→anchor 集合与 parent anchors 相交才剪；并去掉 `完成` 状态后缀的同义合并（任务推进 vs 任务推进完成 不再判同）。新增 `__tests__/sediment-store.unit.test.ts` 回归。
3. `src/sediment/SedimentCompiler.ts` #609 的 `correction && topic && existing.length===0` 守卫在含 correction 的全历史编译中跳过全部 topic（27→3 条），90 天评测定向 timeline 变红；改为仅 correction-only 批次跳过 topic 新建。新增 `__tests__/sediment-compiler.unit.test.ts` 回归。
4. 复审①（`ce113c2c`）混合 A+B 仍被剪：`pruneArchived` 改为整父归档仅当 parent anchors 全属该 textKey 归档 anchor 集；分段剪枝查非归档 anchor 的 `memory_events` 源文本/相关文本支持，有支持则保段（`partial` 旧段仍可剪）；`joinRecent` 跳过同 key 重复句，`mergeSedimentText` 先去重再合并。`repro.ts` 15/15：混合 node/topic 保留原 fresh ID、不 superseded、无重复句、anchors 含 A+B、旧归档/账本保留、纯旧 A 归档、分段 fresh 支持保留。
5. 复审②（`ce113c2c`）correction+assistant：守卫改为按 topic `sourceEvents` 是否含 user 非 correction 历史判定（distilled 分支跟踪 `hasHistory`），correction/assistant-only 批次 0 topic；正常混合批次保留历史 topic、跳过 correction-only topic。新增 user-only、correction+assistant、无 eventIds full、mixed 回归测试。
6. 复审③（`ce113c2c`）list-all 点名：`shell/src/acp-memory.ts` 与 `shell/src/context-lanes.ts` 在明确“所有/全部/都列/全列”且无 `<name>的` 限定词时允许跨点名列出全部；`列出方老师的待办`/`王医生有哪些待办` 等负控仍按收件人收窄。新增 shell 断言。
7. 复审④（`ce113c2c`）清理 `eval/sediment-ab-{main,integration}.md` 末尾空行；修正前 `git diff --check origin/main..a175ad4f` rc=2，清理后重新复核。

## 验收② 评测对比

### 90 天合成长期记忆（`eval/sediment-ab/run.ts --arm rules`，278 轮 / 90 天 / 48 问；真实模型答题，规则编译）

| 指标 | main `a70e2007` | 集成 `90ea9aa5` |
| --- | ---: | ---: |
| 编译沉淀行 / 溯源可验 | 27 / 27 | 27 / 27 |
| off 答对 | 44/48 = 91.7% | 43/48 = 89.6% |
| on（sediment）答对 | 46/48 = 95.8% | 46/48 = 95.8% |
| rawRecallHit（off/on） | 45/48 双方 | 45/48 双方 |
| contextCoverage | 48/48 双方 | 48/48 双方 |
| exclusion 通过 | 3/3 双方 | 3/3 双方 |
| on prompt tokens 合计/均值 | 58192 / 1212.3 | 29875 / 622.4（-48.7%） |
| on context tokens 合计/均值 | 34629 / 721.4 | 14974 / 312.0（-56.8%） |
| 模型调用/失败（on） | 51 / 0 | 51 / 0 |
| 定向探针通过 | 1/3（timeline） | 1/3（timeline） |
| 过期探针：状态断言 | oldSuperseded true / active 无旧值 | 同左 true |
| 过期探针：模型回答断言 | true | false（同 49 token 上下文，模型答“冲突”） |
| 负例探针（泄露/正常沉淀） | 通过 | 通过 |
| 编译/查询/总墙钟 ms | 317 / 43503 / 82769 | 312 / 57669 / 77181 |

说明：off 的 43 vs 44 差异为单次模型答错 q21（contextCoverage 仍 48/48，rawRecallHit 45/48 相同）；expiry 模型回答断言在相同文本/相同 49 token 上下文下因模型复述（“记录有冲突”）判 false，非检索/编译差异；两次均为单次样本。

**复审提示**：上表为 `90ea9aa5` 的 90 天真实模型结果，按本次任务不重跑 90/100 天全量真实模型长测。`ce113c2c` 收紧 correction topic 守卫后，确定性全历史编译（无 eventIds、含 correction）由 27 行变为 **11 行**（8 历史 topic + node/global 3；correction-only topic 不再新建），上表 token/答对/定向数字不代表最新 head；最新 head 以 `repro.ts`、`data-shape.ts`、`#609 strict` 与全套测试为准。

### #609 strict 堆积探针（确定性、无模型）

- 集成 `ce113c2c`：`eval/sediment-accumulation/run.ts --strict` → `ok=true` 9/9 checks，rc=0；池 22（active 9 / superseded 12 / archived 1），active topic 8 重复 0，重复编译增长 0，8/8 查询通过，重复注入 0，注入 token 57 合计 / 14 峰值 / 7.13 均值，单查询延迟均值 1.017ms / 峰值 1.365ms，121 active 规模目标命中 3.199ms。
- main 基线（#609 证据，a70e2007 无该探针脚本）：池 31（15/15/1），重复 topic 5，查询 0/8，token 736/92/92，延迟均值 0.923ms，checks 3/9，121 active 目标未命中 2.662ms。

### 100 天长测

- 原 `~/omp-cog/long100-20261219` 基线：2000 轮、2675 次模型调用、live 探针 61/66，P58 真实未命中（缺方老师）。
- 本次未复跑完整 100 天真实模型长测，阻塞：100 天×20 轮=2000 轮、约 2675 次真实模型调用、原平均 12.2s/轮（约 6.8h 墙钟）与约 29.8M prompt token；原运行仅保留 transcript/报告，无 100 天 DB 快照可离线重评；按票面不新增付费或大规模线上成本。P58 结构已由 #608 真实模型探针 `fang_completed` 覆盖（8/8），不宣称完整 100 天长测通过。

## 验收③ 真实数据形状验证

`TMPDIR=/tmp ~/bin/bot-test-run bun eval/627-integration/data-shape.ts --strict --out eval/627-integration/results/data-shape.json`（`ce113c2c`）：8/8 checks 通过。

- 长期归档（40 天 decay）后新鲜来源再次确认同一事实：旧归档记录保留原 anchor 与文本；新鲜 node/topic 保持 active，带新 anchor 且被召回；原账本两条事件原文均保留。
- 不同来源/项目：旧归档不剪新鲜来源，其他项目同文本不受影响。
- 状态变化：`任务推进` / `任务完成` / `任务推进完成` 生成 3 个独立 active topic，同义判定均 false，node 保留三项（未去重）。
- 实证失败与修正：修正前 fresh node 被同文本旧归档剪成 archived；`任务推进` 与 `任务推进完成` 被 `RELATED_SUFFIX` 判相关。已按上文最小修正并留回归。
- 复审确定性探针 `TMPDIR=/tmp ~/bin/bot-test-run bun eval/627-integration/repro.ts --strict --out eval/627-integration/results/repro.json`（`ce113c2c`）：15/15 checks 通过，覆盖混合 A+B（fresh node/topic 保持原 ID active、文本单次、anchors A+B、旧归档/原账本保留）、纯旧 A 归档、分段 fresh 源支持保留、correction user-only / correction+assistant / 无 eventIds full 均 0 topic、normal mixed 保留历史 topic 且跳过 correction-only topic；node 同时保留视觉规范与苏晚晴。

## 验收④ 测试与门禁

- 命令：根 `TMPDIR=$PWD/.cogmem/tmp ~/bin/bot-test-run bun test __tests__`；shell `cd shell && TMPDIR=$PWD/../.cogmem/tmp ~/bin/bot-test-run bun test test`。
- main `a70e2007`：根 **1921 pass / 0 fail / 273 files / 10781 expect**（367.44s）；shell **1060 pass / 10 skip / 5 fail / 152 files / 31215 expect**（347.18s；4 条 bwrap #348×2/#359/#277 + soak-memory heap slope 77537 > 65536）。
- 集成 `90ea9aa5`（前一轮）：根 **1938 pass / 0 fail / 275 files / 10945 expect**（470.94s）；shell **1072 pass / 10 skip / 4 fail / 153 files / 31053 expect**（342.81s）。
- 集成 `ce113c2c`（复审最终代码）：根 **1942 pass / 0 fail / 275 files / 10966 expect**（402.98s）；shell **1072 pass / 10 skip / 4 fail / 153 files / 30043 expect**（354.48s；4 fail 均为既有 bwrap #348×2/#359/#277；soak-memory 本次通过 heap slope 42120 < 65536）。
- 新增测试：相对 main 根 +21（前批 +17 + 复审 +4：store 1 + compiler 3），shell +11（复审新增断言未增测试块）；文件 +2 根、+1 shell。
- 定向复跑：`acp-memory.unit.test.ts` + `commitment-context.test.ts` 23 pass / 0 fail（复审后全套亦通过）。
- 静态门禁：根/壳 typecheck 0；`budget-check` OK（74 areas / 103307 lines，14 tools / 28 commands / 6 states / 90 tables / 812 export symbols）；`reachability` OK（431 files / 25 entries / 16 api-only）；`leak:check` OK；`test-timing` OK；`build` OK；`npm pack --dry-run` OK；`git diff --check origin/main..HEAD` rc=0（前轮 a175ad4f 的 2 处证据 md EOF 空行已清并复核）。

## 残留与建议合并顺序

- 残留：完整 100 天真实模型长测未复跑（阻塞见上）；90 天 `extraction-recall` 模型抽取臂未复跑；90 天 sediment-ab 数字停留在 `90ea9aa5`，`ce113c2c` 后确定性全历史 compile 为 11 行（correction-only topic 按 #609 不再新建，27→11）；`sediment-ab` 定向 probe-entity/probe-recipient 在 main 与集成均失败（既有）；expiry 模型回答断言单次波动；#602 走插件直连真实 OMP 而非整壳 CLI；#608 旧库缺 recipient 不回填、复姓/英文名/代词未扩；#609 `restore` 仅 store API；`pruneArchived` 分段支持依赖 `memory_events` 源文本，store-only 无事件表时退回旧剪枝语义；list-all 点名例外仅识别“所有/全部/都列/全列”且无 `<name>的`，代词/多收件人混合句式仍保守。
- 建议合并顺序：`feat/602-acp-memory-readonly` → `feat/608-commitment-recipient-recall` → `feat/609-sediment-compaction` → 本集成分支的修正提交（`f0b1b423`、`90ea9aa5`、`ce113c2c` 及证据提交）；或在独立验证通过后直接合并 `feat/627-integration`。不要丢弃本分支对 `pruneArchived`、状态后缀、correction 历史 topic 与 ACP 承诺作用域/列表面的修正。
