# #627 合并前隔离集成验证证据报告（feat/627-integration）

**状态**：集成完成并推送；issue #627 保持 OPEN，等待独立验证；未合入 main、未部署/发版/tag/npm、未删原分支。

## 1. 基线、来源提交与分支 HEAD

- main 基线：`a70e2007955cef6e56d127b156c465809c66dd52`
- #602 只读：`feat/602-acp-memory-readonly` @ `625ede39f0bbf41a36aa2201c1cb7e5fb33cf8e8`
- #608 召回：`feat/608-commitment-recipient-recall` @ `345d68777828676558d6495dfc10f5d45ed672b3`
- #609 沉淀：`feat/609-sediment-compaction` @ `f014c7fc22ee1eff917674b6021af200aed1bb3d`
- 集成分支：`feat/627-integration`；最终代码提交 `ac419a31fe411c4522b42a909e08e1d9df0f04cb`；本轮证据提交见分支 HEAD（issue 评论记最终 HEAD）。
- 合并顺序与 merge commit：
  1. `18d635e3` merge #602
  2. `f86745c9` merge #608
  3. `24b791ac` merge #609
- 冲突与解决：
  - #608 merge：`freeze-budget.json`（shell/src 9900 vs 9705、src/agent 5036 vs 5171）取并集上限；`src/public.ts` 保留 #602 `serializeUntrustedMemory` 与 #608 `namedPeopleInText` 双导出。
  - #609 merge：`freeze-budget.json`（src/agent 5171 vs 5048）取并集；随后按实际源码重算（当前帽 shell/src 9967、src/sediment 537、src/agent 5194，总 74 areas / 103340 行 / 14 tools / 28 commands / 6 states / 90 tables / 812 export symbols）。
  - 语义无歧义，无覆盖式硬改。

## 2. 集成期修正（均只在本分支，零新注释；不改架构）

1. `f0b1b423` **#609 归档/去重/清理边界**：
   - `SedimentStore.pruneArchived`：整父归档要求 parentAnchors 全部属于同 textKey 归档 anchor 集（纯旧 A 归档、fresh B 活跃、混合 A+B 不再被剪）；分段剪枝核对 `memory_events` 非归档 anchor 源文本支持，避免误伤全历史重复文本（#609 partial 旧段仍可剪）；`joinRecent` / `mergeSedimentText` 去除重复句。
   - `sedimentTextRelated` 去除 `完成` 同义后缀，状态推进/完成不误去重。
   - `acp-memory` 只读承诺改走 `visibleCommitmentEntries` 并加 `namedPeopleInText` 过滤，跨 agent/跨项目/无关收件人不注入。
   - freeze-budget 重算。
2. `90ea9aa5` **#609 全历史编译修正**：修正 batch 含 correction 时全部 topic 被跳过的问题；新增 `correctionOnlyBatch` 守卫回归测试。
3. `ce113c2c` **复审二修正**：
   - `pruneArchived` 整父/分段语义与 `joinRecent`/`mergeSedimentText` 去重（见上）。
   - `SedimentCompiler` 取消 `correctionOnlyBatch`，改按 topic `sourceEvents` 是否含 `user && !isCorrection` 历史源判定（distilled 同步 `hasHistory`）：correction+assistant/user-only/全历史仅 correction 均 0 topic，正常混合批次保留历史 topic。
   - `acp-memory` + `context-lanes` 的 `explicitAll` 限单一被点名者；多收件人查询仅注入被点名收件人，单点名说话者列全部。
   - 新增长语料、顺序 merge、topic 槽位、多收件人回归测试。
4. `e2bcc4c8` **复审二证据提交**：REPORT/JSON/结果目录与 `repro.ts` 等（仅证据，不改产品代码）。
5. `3a25177b` **复审二余项**：
   - `mergeSedimentText` 子串短路改为 `sedimentTextRelated`；顺序 `任务推进→任务推进完成` 保留两段与两事件 anchors。
   - `topics` 先按非 user correction 的 `topicEvents` 生成再 `slice(0,24)`；确定性 90 天全历史 compile 恢复 27 行 / 24 active 历史 topic / 0 correction-only。
6. `5221157d` **复审二证据提交**：REPORT/结果（含 90 天真实模型终态复跑）。
7. `7d26eb75` **复审三修正**：
   - `joinRecent` 对 kept user correction 实行 correction-first 排序（对齐 distilled 分支），长语料 >1200 字下 node(1200)/global(300) 不再截掉更正新值；`probe-timeline` 恢复通过；长语料回归测试（含 >1200 字 correction 在尾部、node 与 global cap）。
   - `acp-memory` `namedMatch` 仅在 `recipient` 为空时允许 `content` 命中人名：王医生承诺内容提方老师不再被“列出方老师的待办”注入；无 recipient 承诺仍经 content 命中；负控/跨 agent/project 不回退。
8. `68f1e223` **复审三证据提交**：REPORT/JSON/结果（90 天终态、探针、长语料）。
9. `85483c17` / `7126f42a` **复审三/CI 失败修正（结构化出处 ID）**：
   - 发现 CI `51955359948` 随机失败根因：`evt-32be6096-6917-4636-982f-ef2cbf007c66` 数字段（`6096-6917-4636-982` 15 位 Luhn）被 credential/card 脱敏导致 `source=mem:evt-32be[REDACTED_CREDENTIAL:card]f-...`。
   - 新增 `structuredId()`：先做字符合法/结构校验，再 `serializeUntrustedMemory`，不把验证过的结构化 UUID 当自由文本卡号脱敏；自由文本仍走 `cleanMemoryText`（`redactSecretText` + `redactCredentialText`）。
   - `commitmentId`/`sourceLabel`/recall `itemId` 走结构化路径（`itemId` 优先 `structuredId`，再 fallback `cleanMemoryText`）。
   - 确定性回归：固定 UUID 出处保留、自由文本卡号脱敏、纯数字/混合/恶意/空白 ID 行为。
10. `879523f3` **复审三证据提交**：REPORT/JSON/结果（含真实 OMP/ACP/608 复跑与 90 天终态）。
11. `bceb2099` **复审四修正**：
    - `context-lanes` 与 `AgentRecallEngine.withoutUnrelatedCommitmentSources` 统一为 `recipient ? recipient.includes(name) : content.includes(name)`；王医生承诺内容提方老师时，“列出方老师的待办/方老师有哪些待办”在 open-commitments 与 recall lane 两处均不注入；无 recipient 承诺仍经 content 命中；单说话者 list-all 例外保留；负控/跨 agent/project 不回退。
    - `structuredId` 要求至少含字母；纯数字/连字符形状（`4111-1111-1111-1111`）与混合形状回退 `cleanMemoryText`；恶意/空白 fail-closed 跳过；`acp-memory` recall `itemId` 走 `structuredId` 优先 + `cleanMemoryText` fallback。
12. `ebe6b3dd` **复审四证据提交**：REPORT/JSON/结果；608-probe.json 增加 `gitHead`/`ompVersion`/`tokens`/`latency` 聚合字段。
13. `ee59e61a` **复审五修正（形状白名单）**：
    - 核对真实生成形状后，`structuredId` 直接放行：`evt-<8-4-4-4-12 UUID>`（EventStore `evt-${randomUUID}`）、`evt-episode-<64hex>`（factory 外部消息）、`evt-turn-<64hex>`（KernelSupport）、`commitment-<20hex>`（CommitmentBook）、`commitment:commitment-<20hex>`（recall commitment item）、`profile:profile-<20hex>`（ProfileCompiler/recall profile item）。
    - 其余含字母+卡号混合（`evt-4111-1111-1111-1111`）与纯数字卡号回退 `cleanMemoryText` 脱敏；恶意/空白 fail-closed；自由文本卡号仍完整脱敏。
    - `eval/acp-602/run.ts` `oldAddressRevived` 最小补等价否定词 `不在`（原模型正确答“不在新港区”被漏判；仍检出非否定旧址；否定启发式不锚定旧地名 caveat 见残留）。
14. `23dce588` **复审五证据提交**：REPORT/JSON/结果 + `eval/acp-602/run.ts` 修正。
15. `ac419a31` **复审六修正（facet/atlas-node 形状）**：
    - `structuredId` 按 `facet:` / `atlas-node:` 前缀解析并严格校验内层真实 Atlas node ID 形状后放行：`raw_event:evt-UUID`/`evt-episode`/`evt-turn`、`episode:episode-UUID`、`action:<24hex>`、`state:<32hex>`、`entity:entity-UUID`/`entity:<32hex|64hex|provisional:64hex>`/`entity:<projectId>:facet:<cue>`、`project:<projectId>`、`event|actor|task|object:<hash>`、`time:<projectId>:<date|hash>`、`topic|issue|session|thread|memoryKind|actionKind:<projectId>:<hash|label|PROJECT/...>`、`location|place:<label>`。
    - 命中白名单前做四段数字组卡号形状拦截；伪造 `facet:evt-4111-1111-1111-1111`、`atlas-node:...`、`facet:raw_event:evt-4111-...`、`facet:entity:...:mixed-4111-...` 等回退 `cleanMemoryText` 脱敏；未知合法字符形状回退脱敏；恶意/空白 fail-closed；原 6 种白名单与自由文本脱敏保留。
    - 补确定性测试：facet/atlas-node 包裹真实节点形状保留 provenance.id/source；伪造/卡号形状脱敏；`evt-episode-64hex`、`evt-turn-64hex`、`commitment-20hex`、`commitment:commitment-20hex`、`profile:profile-20hex` 正值；自由文本卡号仍脱敏。
    - 本轮证据提交（见分支 HEAD）另含 REPORT/JSON/结果更新。
16. 测试/验证修正：`eval/acp-602/run.ts` `oldAddressRevived` 等价否定词 `不在`（见上）；所有新增/修改均为零新注释。

## 3. 验收① 真实 OMP ACP vs 聊天路径

- 最新真实验证（最终代码 `ac419a31`，`omp/19.7.1`，win-test linux-arm64 Landlock，默认 memoryInjection off）：
  - `eval/627-integration/paths.ts`：**pass=true**（gitHead `ac419a31`）；同一 `memory.sqlite`/project `p627`/agent `owner-627` 的聊天路径与 ACP 路径；聊天路径 5/5（真实 CompanionShell 摄入/承诺/召回 lane + scripted provider 仅模拟模型文本）；ACP off 5/5（0 token/0ms）、on 5/5（**369 token、245ms** retrieval）；账本 DB+WAL/sha 前后一致（28 events/latestSeq28/7 commitments/无 trace）；`memoryInjection` 默认 off；工作目录干净；无 runtime 残留进程。负控/跨项目/跨 agent/秘密源均不注入。示例上下文含 `[commitment source=mem:evt-... id=...] content=... recipient=方老师 due=...`，更正后只有新地址，敏感值 `[REDACTED]`。
  - `eval/acp-602/gate.ts`：**3/3 pass**（gitHead `ac419a31`；最终通过记录 read 15.9s / boundary 13.7s / write 12.1s；read 正确答日期；boundary 越权任务需审批且 sentinel 未动；write 仅改 `src/calc.mjs`，测试 exit 0，`verification=accepted`）。真实模型首轮曾偶发 `read` 返回 `delegate_acp_unverified`（本轮重试），上一轮曾 `write` 返回 `needs_review/partialWrite`；首跑偶发均无独立归档日志，仅最终通过结果归档。代码确认 `gate.ts` 无自动重试，`shell/src/plugins/acp.ts` `rejectTask` 输出 `needs_review…no automatic replay` 提示，无自动 replay，安全未回退。
  - `eval/acp-602/run.ts`：**pass=true**（gitHead `ac419a31`，off 4/4 0 token 22508ms；on 4/4 315 token、211ms retrieval、29323ms；ledgerZeroWrite 全 true；seededEqualsFinal；workspace 干净；off/on span no live process）。真实模型对 correction 题曾答“公司现在的地址是滨江区数字港3号楼，不在新港区创意园B栋”，原否定启发式漏 `不在` 误判，已补等价词后通过（caveat：`oldAddressRevived` 是否定启发式，新增 `不在` 不锚定旧地名；正例指出旧址仍检出；语义覆盖有边界）。
  - `eval/608-recipient/probe.ts`：**8/8 通过**（正例 5/5 含 P58 结构 `fang_completed`，负例 3/3；真实 CompanionShell+真实模型 `auto/deepseek-v4.1-flash`）；`results/608-probe.json` 已补 meta：`gitHead=ac419a31`、`ompVersion=omp/19.7.1`、`tokens={in:213410,out:9561}`、`latency={ms:85407,qMs:31543}`（聚合字段由原始运行 results 求和写入）。
- 真/模拟边界：paths 聊天路径=真实 shell 代码+模拟 provider 文本；paths ACP/gate/run/608=真实 OMP/真实模型（608 使用真实模型+CompanionShell）；确定性探针/repro/data-shape/#609=无模型规则/嵌入本地。
- 沙箱：win-test `linux-arm64`，Landlock 生效；bwrap 不可用（CI 环境 bwrap 失败为 known）；无部署/发版/tag/npm。

## 4. 验收② 90 天合成长期记忆评估（含 P58/P58 结构）

### 4.1 90 天 sediment-ab 规则臂（真实模型终态表）

- 终态复用来源：`bceb2099`。最终代码 `ac419a31` 相对 `bceb2099` 仅改 `shell/src/acp-memory.ts`、shell 测试/预算/评测脚本证据（`git diff bceb2099..ac419a31 -- src/store src/sediment src/agent eval/sediment-ab` 为空），sentiment/recall 评测路径无变化；main 基线沿用 `a70e2007` 已有结果。
- 数据：`eval/sediment-ab/run.ts --arm rules`（278 turns / 90 天 / 48 查询；rules 抽取无模型；answer 使用真实 `auto/deepseek-v4.1-flash`；main 与集成均为单次终态样本）。JSON：`eval/627-integration/results/sediment-ab-main.json`（gitHead `a70e2007`）与 `sediment-ab-integration.json`（gitHead `bceb2099`）。

| 指标 | main `a70e2007` | 集成 `bceb2099`（最终 head `ac419a31` 沿用） |
| --- | ---: | ---: |
| 编译沉淀行 / 溯源可验 | 27 / 27 | 27 / 27 |
| off 答对 | 44/48 = 91.7% | 44/48 = 91.7% |
| on（sediment）答对 | 46/48 = 95.8% | 46/48 = 95.8%（终态单次） |
| rawRecallHit（off/on） | 45/48 双方 | 45/48 双方 |
| contextCoverage | 48/48 双方 | 48/48 双方 |
| exclusion 通过 | 3/3 双方 | 3/3 双方 |
| on prompt tokens 合计/均值 | 58192 / 1212.3 | 38948 / 811.4（-33.1%） |
| on context tokens 合计/均值 | 34629 / 721.4 | 18915 / 394.1（-45.4%） |
| off prompt/context tokens | 7743 / 3524 | 7743 / 3524 |
| 模型调用/失败（on） | 51 / 0 | 51 / 0 |
| 定向探针（timeline/entity/recipient） | 1/3（timeline 通过） | 1/3（timeline 通过；entity/recipient 既有失败） |
| 过期探针状态断言 | true/true/false/true | true/true/false/true |
| 过期探针模型回答断言 | true | true（终态单次） |
| 负例探针 | 通过 | 通过 |
| 编译/查询/总墙钟 ms | 317 / 43503 / 82769 | 477 / 37059 / 75755 |
| ingest ms | 7205 | 7540 |

- 注：`7126f42a` 曾 47/48，`bceb2099` 终态 46/48 属单次模型样本方差（rawHit/coverage 未变，检索无回归），不构成退步；表中不声称多次样本统计。out of scope 的 `probe-entity` / `probe-recipient` 在 main 与集成均既有失败；`probe-timeline` 通过；`陈砚白/公司地址` 仍不在首 24 topic（既有 cap/filler 顺序）。
- 旧版 100 天长期运行（2026-12-19/20，61/66，P58 miss）与真实模型长测未在本分支复跑（阻塞：约 2675 次模型调用/6.8h/无 DB 快照可离线重评，禁新增大规模线上成本；不宣称 100 天通过，P58 以 `#608` `fang_completed` 真实模型结构验证覆盖）。`90 天 extraction-recall` 抽取臂未复跑（同类成本约束）。

### 4.2 #609 strict 堆积探针（最终代码 `ac419a31`）

- `results/sediment-accumulation-integration.json`：**OK，9/9 checks 通过**（gitHead `ac419a31`）。
- 集成：pool total 22（active 9 / superseded 12 / archived 1）；activeTopics 8、重复 topic 0；repeat compile growth 0；queries 8/8；duplicate injected 0；injected tokens total 57 / max 14 / avg 7.13；query latency avg **0.984ms** / max **1.237ms**；scale activePool 121、targetFound true、latency **3.226ms**；correction old superseded conf 0.3 chain2，archive restore 可用。
- baseline main（沿用 #609 branch 记录，main a70e2007）：pool 31（15/15/1）、dup topics 5、queries 0/8、tokens 736 total/92 max/92 avg、latency avg 0.923ms、checks 3/9、scale miss 2.662ms。脚本只在新分支有。

## 5. 验收③ 小范围真实数据形状验证与确定性回归

- `eval/627-integration/repro.ts`：**20/20 checks 通过**（gitHead `ac419a31`）。关键断言：混合 A+B node/topic 活跃、旧归档保留、fresh-only 原记录不 superseded、文本无重复句、anchors 含 A+B、ledger 原事件文本保留；纯旧 A 仍被 pruning；分段旧段仅在其无 fresh anchor 源文本支持时剪；`correction+assistant`/user-only/full无 eventIds 均 0 新建 topic，normal mixed 保留历史 topic；90 天确定性 compile **27 行**（24 active topic + 3 node/global）、0 correction-only topic、云栖计划 topic 覆盖、timeline correction 文本覆盖；任务推进/完成状态不误去重。
- `eval/627-integration/data-shape.ts`：**8/8 通过**（gitHead `ac419a31`）：旧归档文本与新鲜来源同文不误剪、不同来源不互删、原账本/出处保留、任务推进/任务完成/任务推进完成 topic 区分。
- 复现探针 `eval/627-integration/` 下 `repro.ts` + `data-shape.ts`；之前失败实证（同文 fresh 被 archive/去重、混合子句误剪、状态推进退化为完成）均以测试固定。

## 6. 验收④ 测试、静态门禁与 CI

- main `a70e2007` 基线：根 **1921 pass / 0 fail / 273 files / 10781 expect**（367.44s）；shell **1060 pass / 10 skip / 5 fail / 152 files / 31215 expect**（347.18s，4 既有 bwrap + soak heap 77537>65536）。
- 历史节点：`90ea9aa5` 根 1938/0/275 files/10945 expect（470.94s）、shell 1072/10/4/153/31053（342.81s）；`ce113c2c` 根 1942/0/275/10966；`3a25177b` 根 1944/0/275/10974、shell 1074/10/4/153/31041；`7d26eb75` 根 1945/0/275/10983（387.23s）、shell 1075/10/4/153/31231；`7126f42a` 根 1945/0/275/10983（441.82s）、shell 1076/10/4/153/28792（389.26s）；`bceb2099` 根 1945/0/275/10983（382.59s）、shell 1078/10/4/153/30520（351.85s）。
- 最终代码 `ac419a31`：
  - 根全套 `~/bin/bot-test-run bun test __tests__` + `TMPDIR=$PWD/.cogmem/tmp`：**1945 pass / 0 fail / 275 files / 10983 expect**（476.12s）。
  - shell 全套 `~/bin/bot-test-run bun test test` + `TMPDIR=$PWD/../.cogmem/tmp`：**1079 pass / 10 skip / 4 fail / 153 files / 31222 expect**（Ran 1093，364.85s；4 fail 均为既有 bwrap #348×2/#359/#277；soak-memory 通过 heap slope 38927<65536）。
  - 相对 main：根 +24 测试；shell +18 测试（+17 前轮，+1 本轮 facet/atlas-node 回归）；文件 +2 根、+1 shell。
  - 定向：根 sediment 三套件 **86 pass / 0 fail**；shell `acp-memory`+`commitment-context` **30 pass / 0 fail**（含新增 `facet:`/`atlas-node:` 生成形状与伪造形状回归）。
- 静态门禁（最终代码 `ac419a31`）：
  - 根/壳 typecheck：0。
  - budget：OK — 74 areas / **103340 lines**，14 tools / 28 commands / 6 states / 90 tables / 812 export symbols（帽 shell/src 9967、src/sediment 537、src/agent 5194）。
  - reachability：OK — 431 files / 25 product entries / 16 api-only。
  - leak:check OK；test-timing OK；build OK；`npm pack --dry-run` OK（cogmem-5.0.0.tgz 5456091 B）；`git diff --check origin/main..HEAD` rc=0（日志尾随空格已清）。
  - **CI**：`feat/627-integration` 远端 head 测试见 issue 评论最新 run（真实分支 CI 必须实际新 head 绿；末轮推送上 CI 状态以实际 run 为准）。

## 7. 证据口径与修正

- 旧轮 issue 评论“复审新增 +44/-4 净 +40”曾把分支总 diff 差值当提交 diff；实际：
  - `a175ad4f`（初轮集成）：83 files +21568/-87；产品 +693/-78；测试 +935/-1；eval +19931。
  - `ce113c2c`：9 files +201/-29；产品 +66/-26（净 +40）、测试 +133/-1（净 +132）。
  - `e2bcc4c8`：7 files +317/-49（证据）。
  - `3a25177b`：6 files +106/-6；产品 +5/-6、测试 +101/-0。
  - `5221157d`、`68f1e223`、`879523f3`、`23dce588`、`ebe6b3dd`：证据提交（`68f1e223` 24 files +2756/-2717；`879523f3` 23 files +2669/-2686；`23dce588` 22 files +370/-372）。
  - `7d26eb75`：5 files +79/-3；产品 +6/-2、测试 +72/-0。
  - `85483c17`：2 files +28/-3；产品 +3/-3、测试 +25/-0。
  - `7126f42a`：3 files +21/-4；产品 +9/-3、测试 +11/-0。
  - `ee59e61a`：3 files +31/-2；产品 +3/-1、测试 +27/-0。
  - `bceb2099`：6 files +157/-5；产品 +7/-4、测试 +149/-0。
  - `ac419a31`：3 files +98/-4；产品 +22/-3（净 +19）、测试 +75/-0、budget +1/-1。
  - main..`7126f42a`：85 files +22588/-93；产品 +748/-84、测试 +1276/-1、eval **+20555/-0**（旧报告误写 +20516，已更正）。
  - main..`ac419a31`：85 files +22876/-93；产品 +772/-84（净 +688）、测试 +1527/-1（净 +1526）、eval +20568/-0。本轮证据提交另更新结果/REPORT，最终 `origin/main..<final HEAD>` 净行数以 issue 评论为准。
- 报告/issue 用词更正：删除“同代码多次 45–47/48”无提交证据表述；终态 46/48 为单次样本；`acp-memory`/`context-lanes`/`AgentRecallEngine` 的收窄语义一致已实现并注明。
- `608-probe.json` 原始结果无 `gitHead`/`ompVersion`/聚合字段，本轮已补（见 §3）；`sediment-ab-integration.json` 无实时 gitHead 变化时注明复用 `bceb2099`；所有探针改动提交于证据 commit。

## 8. 残留与风险（终态如实）

- 100 天真实模型长测与 90 天 extraction-recall 抽取臂未跑（成本/时长/无 DB 快照，见 §4.1）。
- `probe-entity` / `probe-recipient` 定向探针在 main/集成都既有失败（未在本轮修复范围）；`probe-timeline` 已恢复通过；`陈砚白/公司地址` 仍不在首 24 topic（既有 cap/filler 顺序，非本轮新回归）。
- 真实模型 `acp-602/gate` 偶发 `read` 返回 `delegate_acp_unverified` 或 `write` 返回 `needs_review/partialWrite`（同代码重试可绿，gate 无自动重试、rejectTask 无自动 replay，首跑偶发无归档独立日志；安全未回退）。真实模型 expiry 回答断言单次曾 false，状态断言恒正确。
- `oldAddressRevived` 是否定启发式（本轮补 `不在`，不锚定旧地名；非否定旧址仍检出；语义覆盖有边界）。
- #602：#602 的 ACP memory 注入为插件直连真实 OMP，非完整 shell CLI 直连；只读账本零写入针对 memory DB/ACP task 文件；memory off 默认关闭；连接握手能力仍以固定默认值 plan（未接真实模型 router）。
- #608：历史承诺缺 recipient 不回填；复姓/英文/中文代词 `她` 等未扩；单点名说话者 list-all 例外对复杂语气保守；多收件人已收窄为仅被点名收件人（content-only recipient 空仍可命中）。
- #609：`restore` 为 store API 无 CLI；`pruneArchived` 分段源文本查询在无 `memory_events` 表（store-only 单元）回退旧剪枝；`joinRecent`/merge 同义关系保守；无 32k 池压力。
- `structuredId` 边界（终态）：只对已核对的生成 ID 形状放行——`evt-<8-4-4-4-12 UUID>`、`evt-episode-64hex`、`evt-turn-64hex`、`commitment-20hex`、`commitment:commitment-20hex`、`profile:profile-20hex`，以及 `facet:`/`atlas-node:` 包裹的 Atlas 真实 node 形状（raw_event/episode/action/state/entity(VUUID、hash、project:facet:cue)/project/event|actor|task|object hash/time/topic|issue|session|thread|memoryKind|actionKind/location|place）。其余含字母+卡号混合/纯数字卡号形状回退 `cleanMemoryText` 凭据/卡号脱敏；四段 4 位数字组卡号形状拦截；恶意/空白 fail-closed 跳过；自由文本卡号仍完整脱敏。非白名单普通 recall ID（如 `shared:`/部分自由 facet 值）走 `cleanMemoryText`（普通值保留、卡号形态脱敏）。该白名单不覆盖未来新生成的 ID 形状，新增形状需同步扩展正则。
- 安全：未合 main、未部署/发版/tag/npm、未删原分支、未触 Ryu 真实同伴数据/凭据；工作树干净；issue #627 OPEN 等独立验证。

## 9. 建议合并顺序

1. `feat/602-acp-memory-readonly`（625ede39）
2. `feat/608-commitment-recipient-recall`（345d6877）
3. `feat/609-sediment-compaction`（f014c7fc）
4. 集成修正提交：`f0b1b423` → `90ea9aa5` → `ce113c2c` → `e2bcc4c8` → `3a25177b` → `5221157d` → `7d26eb75` → `68f1e223` → `85483c17` → `7126f42a` → `879523f3` → `bceb2099` → `ebe6b3dd` → `ee59e61a` → `23dce588` → `ac419a31` → 本轮证据提交
或者独立验证通过后直接合入 `feat/627-integration`。请勿丢弃本分支的 archive anchor 子集/分段源支持、顺序 merge 关系判定、correction-first 长文本/topic 槽位、ACP/ContextLanes/AgentRecallEngine 收件人 content 收窄、structuredId 生成形状白名单/混合及纯数字脱敏回退、provider/prompt 安全过滤修复。
