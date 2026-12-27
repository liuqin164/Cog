# 记忆准确率基线（#631）

- 基线 `main`：`1187b533090a5fe703451ab62592d93aff858ba9`（开工时 `git ls-remote origin main` 一致）
- 工作分支：`feat/631-memory-accuracy-baseline`（base `1187b533`，不合并 main）
- 本轮改动：仅新增 `eval/memory-accuracy-baseline/` 评测证据与找回的历史百日语料/评分脚本；产品与测试代码 0 行改动。
- 结论：历史百日合成长测（2000 轮 / 2675 次模型调用 / 总 prompt 29,760,512 tokens；`run.log` 日 wall 去重约 7.09h、累计调用延迟约 9.10h）无法原样精确复跑（原始 DB/transcript/eval-results 缺失，day1–57 serving 路由已关闭且后端身份无直接证据），**历史基数与当前 head 不可直接比较，不计算提升数字**。本轮未跑 100 天全量 live（scope gap，见第 5 节），当前 head 只提供隔离合成语料上的固定题集真实模型回归基线；发现 1 条可复现召回层回归（`q29 周报交了吗？`）与既有更新冲突/定向沉淀探针失败，详见第 4 节。

## 1. 找回的历史评测资产（只读核对，来源路径保留）

两套历史评测不可混为一条：`2026-12-17` 的 persona100 是百日高密度模拟/重放（日常轮由确定性耳语适配器驱动），真实在线模型样本是独立的 3 天样本；`2026-12-19/20` 的 long100 是另一套百日合成长测。台账 `~/omp-cog/REPORT.md` 与 `~/omp-cog/long100-20261219/` 为现存原始记录；逐项分母/脚本缺失处明确标不可比。

| 历史件 | 运行条件 | 固定分母与结果 | 现存/缺失与可比性 |
| --- | --- | --- | --- |
| persona100 百日高密度模拟/重放（2026-12-17，`e558512f` / `a2719f26`） | 100 模拟日 2027-05-01→08-08，2411 用户轮；2400 日常轮为本地确定性耳语适配器，真实 DeepSeek 仅检查点/附件/复问 | day10 13/13、day20 14/14、day30 16/16、day40 16/16、day50 16/16、day60 17/17；修后重放 day70/80/90/100 均 17/17；excluded=2 不召回；地点边仅 `凤起门店:3`；承诺 opened=6/closed=5 | 仅 `~/omp-cog/REPORT.md` 记录；原夹具/脚本/逐题分母未找到 → **不可比**，且不是百日真实模型端到端准确率 |
| 真实 DeepSeek 3 天高密度样本（2026-12-17，`a2719f26` / `88462275`） | 莫岚（宁波「潮汐」书店），2027-09-01→03，22 轮/日，66 轮全部真实模型；修后 72 次调用、665,141ms（11.1min）、0 失败、单调用 min/avg/max 4.160/9.056/19.789s | 承诺 3 条（opened 3/closed 2）、goal 截止显示正确、地点边仅 `鄞州门店:2`、excludedCount=1 且探针不召回；其余判定见 `~/omp-cog/REPORT.md` 2026-12-17 03:14 节 | 原 `/tmp/real3day-summary.json` 与脚本已不存在；逐题分母未归档 → **真实模型样本仅作历史记录，不可比** |
| long100 百日合成长测（2026-12-19/20，`omp/cog-loop` HEAD `b90a52a2`） | 100 天 × 20 轮 = 2000 轮；每日新进程重启；`persona-long100`；`Asia/Shanghai`；seed `mulberry32(20280601 + day*977)`；66 探针 + 300 埋点；`auto/deepseek-v4.1-flash`；day1–57 请求 `opencode-go/deepseek-v4.1-flash`（后关闭，网关称实际 `nvidia/z-ai/glm-5.3-flash`，无直接证据），day58–100 serving `group/auto-deepseek-v4-1-flash`；embedding `Xenova/bge-base-zh-v1.5` | live 2000/0 错误；2675 调用；均延迟 12244.1ms（p50 11028/p95 25399）；token/轮 15384.2（prompt 14880.3/completion 503.9），总 29,760,512/1,007,874；live 探针 61/66=92.4%（P58 真未命中；P13/P16/P24 修复前历史已定向复测 HIT；P65 stale 误报）；离线 66 探针 off 召回 58/66 答对 56/66，on 60/66/58/66，md 64/66/61/66，拒答 8/8；300 埋点 raw 精确 263/300、raw 文本 299/300、上下文 299/300、sediment 15/300、md 300/300；沉淀准确率 5/6，锚点 10978/10978（全部 340653/340653）；md 18292 字符/~8759 tokens；`run.log` 日 wall 去重 25,535s≈7.09h（105 行简单求和 27,914s≈7.75h），累计调用延迟约 9.10h | 脚本/日志/报告在 `~/omp-cog/long100-20261219/`，已按原样收入本分支 `eval/memory-accuracy-baseline/long100/`（仅改相对 import）；`/tmp/cog-long100-20261219` 的 transcript/probes/DB/eval-results/md 已缺失，无 DB 快照可离线重评；完整重跑需 2675 调用/29,760,512 prompt tokens（FINAL-REPORT；当前网关价约 $5 量级）且票面禁新增费用，本轮不运行 → **不可与当前 head 比较** |

历史脚本 sha256（`~/omp-cog/long100-20261219/` 原件）：
`corpus.ts da206ac8…662c527`、`common.ts 1de934ac…5ce81e`、`harness.ts 790c6895…cdfc4e0`、`evaluate.ts 1811aa4e…8a6d9`、`md-baseline.ts 1a0a9e5c…500fc8`、`FINAL-REPORT.md 3621cb02…6be35`。

## 2. 本轮当前 head 运行条件（隔离合成数据）

- 全部实验使用临时隔离目录/临时 SQLite，不读取 Ryu 真实 companion 数据或凭据文件；不改生产记忆库；不启动 resident/外部执行器/ACP #602 门。
- 模型：本地网关 `http://127.0.0.1:3425/v1`，请求 `auto/deepseek-v4.1-flash`，实际返回 `group/auto-deepseek-v4-1-flash`；`temperature=0.1`。网关报价（`/v1/models`）：prompt $0.15/M、completion $0.60/M。
- Embedding：`Xenova/bge-base-zh-v1.5`，768 维，本地缓存复用（`~/Cog/.cogmem/head-check/src/models`）。
- 命令（均为本轮最后一次编辑后实跑）：
  - `TMPDIR="$PWD/.cogmem/tmp" HEAD_COMMIT=$(git rev-parse HEAD) bun eval/extraction-recall/run.ts --out eval/memory-accuracy-baseline/results/extraction-recall.json`
  - `TMPDIR="$PWD/.cogmem/tmp" HEAD_COMMIT=$(git rev-parse HEAD) bun eval/sediment-ab/run.ts --arm rules --out eval/memory-accuracy-baseline/results/sediment-ab-rules.json`
  - `TMPDIR="$PWD/.cogmem/tmp" OUT_FILE="$PWD/eval/memory-accuracy-baseline/results/608-probe.json" bun eval/608-recipient/probe.ts`
  - `TMPDIR="$PWD/.cogmem/tmp" bun eval/continuity/run.ts --report-only --out-dir "$PWD/eval/memory-accuracy-baseline/results/continuity"`
  - `TMPDIR="$PWD/.cogmem/tmp" bun eval/behavior/run.ts --json`
  - `TMPDIR="$PWD/.cogmem/tmp" bun run scorecard --json`
- 真实模型 vs 确定性：extraction-recall / sediment-ab / 608-probe 调用真实模型；continuity 为 ScriptedProvider（无模型）；behavior/scorecard 为确定性规则/本地 hashing（无模型）。下列「无模型」项不冒充真实模型评测。

## 3. 三层分项表（当前 head，固定分母）

### 3.1 写入层（抽取/落账/来源/时间锚点）—— extraction-recall，90 天，278 轮，真实模型混合管线（规则快路径 + 6/14 成功模型批次）

| 项目 | 固定分母 | 命中 | 漏/错/污染 | 延迟 | 输入/输出 token | 条件/证据 |
| --- | ---: | ---: | --- | --- | --- | --- |
| 实体抽取 | 11 金标 | 11/11 (100%) | 漏 0；预测 12 节点，精度 91.7% | 抽取 14 调用：合计 379,838ms，均 27,131ms（8/14 HTTP 502 空回复，无重试） | prompt 10,576 / completion 21,397 | `extraction-recall.json` `.extraction.entities` |
| 地点抽取 | 10 金标 | 10/10 (100%) | 漏 0；预测 10 节点，精度 100% | 同上 | 同上 | `.extraction.places` |
| 承诺抽取 | 11 金标 | 11/11 (100%) | 漏 0；归属错 0 / 时间条件错 0 / 状态错 0；预测 11 条精度 100% | 同上 | 同上 | `.extraction.promises` |
| 别名归一 | 9 金标 | 9/9 | 0 | 同上 | 同上 | `.extraction.aliases` |
| 纠正链 SUPERSEDES 边 | 7 金标 | 7/7 | 0 | 同上 | 同上 | `.extraction.corrections` |
| 猜测污染/排除负例 | 3 金标 | 3/3 通过 | 排除/凭据未进入抽取；`leakedToExtraction` 0 | 同上 | 同上 | `.extraction.exclusion` |
| 沉淀来源可验 | 27 条规则沉淀行 | 27/27 (100%) | 未验证 0 | 编译 459ms | 无模型（规则编译） | `sediment-ab-rules.json` `.provenance` |
| 时间锚点 | 11 承诺（含条件/相对时间） | 11/11 timing/status 正确 | 0 | 同上 | 同上 | `sediment-ab` + `extraction-recall` |

- 抽取运行条件：`extractionMode=model`，90 天语料 2028-01-05→2028-04-04，共 278 轮（92 标记 + 186 填充），48 条固定查询；`backfill=478/0`、`semanticIndex=true`。抽取调用 14 次中 8 次返回网关 `http_502`（“empty reply… output spent on reasoning”），最终结构化结果仍通过规则快路径与成功批次达到上述召回；抽取错误为真实运行条件残留（见第 4 节 P2）。
- 历史 long100 写入/埋点基线（不可比，仅记录）：300 埋点 raw 精确 263/300、raw 文本 299/300、上下文 299/300、sediment 15/300（原始日志 `~/omp-cog/long100-20261219/eval-rerun.log`）。

### 3.2 召回层（正确事实、旧事实/跨人误召回、top-k/缺失）—— extraction-recall + sediment-ab，真实模型

| 评测/臂 | 固定分母 | 候选池命中 | 最终上下文命中 | 旧值/禁用值进入上下文（forbiddenContext） | 回答含禁用值（forbiddenAnswer） | top-k/缺失 | 延迟 | 输入/输出 token | 证据 |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |
| extraction-recall（非排除题） | 45 题 | 44/45 (97.8%) | 44/45 (97.8%) | 0/48 题 | 0/48 题 | top-64 池 / top-8 上下文；缺 `q29 周报交了吗？` | 48 题 × 2 次 recall 合计 30,393ms；每题目均 633.2ms（单次调用约 316.6ms） | 无模型（检索）；回答 token 见 3.3 | `extraction-recall.json` `.recall.summary` |
| 其中 correction | 8 题 | 8/8 | 8/8 | 0 | 0 | 0 | — | — | 按类别 |
| 其中 same-name（相似干扰） | 2 题 | 2/2 | 2/2 | 0 | 0 | 0 | — | — | 按类别 |
| 其中 third-party（承诺归属） | 3 题 | 3/3 | 3/3 | 0 | 0 | 0 | — | — | 按类别 |
| 其中 schedule（相对/提醒时间） | 6 题 | 5/6 | 5/6 | 0 | 0 | 缺 q29 | — | — | 按类别 |
| sediment-ab off（raw recall） | 48 题 | 45/48 (93.8%) | 48/48 (100%) | 11/48（q03,q04,q05,q06,q09,q10,q28,q40,q41,q44,q47） | 4/48（q03,q09,q10,q47） | rawRecallHit 45/48 | 查询合计 46,589ms（两臂共享检索） | 主 48 题：48 调用 / 7,743 prompt / 3,303 completion（均 161.3 / 68.8） | `sediment-ab-rules.json` `.ab.off.results` / `.model.off` |
| sediment-ab on（rules 沉淀） | 48 题 | 45/48 (93.8%) | 48/48 (100%) | 11/48（同左，q03,q04,q05,q06,q09,q10,q28,q40,q41,q44,q47） | 2/48（q09,q10） | 同上 | 同上 | 主 48 题：39,269 / 3,993（均 818.1 / 83.2）；另 3 定向 probe 2,811 / 258；合计 51 调用 42,080 / 4,251（均 825.1 / 83.4） | `.ab.on.results` / `.model.on` / `.targetedProbes` |
| scorecard Family A（无模型 rule_only） | 24 场景 | 24/24 | — | 0/24（stale 泄漏） | —（未分列） | 0 | p95 173.2ms | 无模型；context 139.2 tokens/turn | `scorecard.json` `.recall[agent_backend]` |
| scorecard Family B 旧新矛盾（无模型） | 24 场景 | 当前真值 24/24 | — | 0/24（stale 泄漏） | —（未分列） | 0 | p95 196.1ms | context 124.7 tokens/turn | `scorecard.json` `.currentTruth[agent_backend]` |
| scorecard Family C host path（无模型） | 24 场景 | items 24/24 / plan 24/24 | — | 0/24（stale 泄漏，items 与 plan 同） | —（未分列） | 0 | p95 54.0ms | context 124.7 tokens/turn | `.hostPath/.hostPathMarked` |
| scorecard 跨 host 作用域（无模型） | 24 场景 | 24/24 | — | 0/24（stale 泄漏） | —（未分列） | 0 | p95 101.8ms | context 36.0 tokens/turn | `.crossHost` |
| 历史 long100 离线 66 探针（不可比） | 66 题/臂 | off 58/66、on 60/66、md 64/66 | — | 见历史报告 | 见历史报告 | — | recall 均 757.4ms（300 埋点） | off 581.7/—、on 2484.6/—、md 12040.6/— prompt 均值 | `~/omp-cog/long100-20261219/eval-rerun.log` |

- sediment-ab 口径：`forbiddenContext` 按 `.ab.*.results[*].forbiddenContext` 统计，两臂均 11/48（q03,q04,q05,q06,q09,q10,q28,q40,q41,q44,q47）；`forbiddenAnswer` off 4/48（q03,q09,q10,q47）、on 2/48（q09,q10）。rules 臂未减少 raw 上下文中的旧值/禁用值，只把回答正确率从 44/48 提到 46/48。
- 跨项目/跨人隔离：extraction-recall 的 same-name 2/2 通过；scorecard crossHost 24/24 且 stale 0；608 负例 3/3 检查通过（context 为空；`neg_other_recipient` 的回答仍复述了无关方老师承诺，当前断言只禁止误归王医生，见第 5 节）。没有独立的“跨项目固定题”真实模型题集，历史 long100 也未给该项独立分母 → 标注缺项；本轮不把同义代理当该分母。

### 3.3 回答/使用层（事实使用、更新纠正、承诺≠完成、未知拒猜）—— 真实模型 + 确定性行为探针

| 评测/臂 | 固定分母 | 答对/通过 | 更新纠正 | 承诺≠完成 | 未知/排除拒猜 | 延迟 | 输入/输出 token | 证据 |
| --- | ---: | ---: | --- | --- | --- | --- | --- | --- |
| extraction-recall | 48 题（含 3 排除） | 47/48 (97.9%)；非排除 44/45 (97.8%) | correction 8/8 | third-party 3/3 | 排除 3/3；回答含禁用值 0/48 | 48 回答调用合计 110,994ms，均 2,312ms；q29 失败 | 7,970 / 3,005（均 166.0 / 62.6） | `extraction-recall.json` |
| sediment-ab off | 48 题 | 44/48 (91.7%) | 失败 q03（lin_old）、q09/q10（周予安）、q47（lin_old） | 3/3 排除 | 排除 3/3；回答含禁用值 4/48（见 3.2） | 48 调用合计 100,028ms，均 2,084ms | 7,743 / 3,303（均 161.3 / 68.8） | `sediment-ab-rules.json` |
| sediment-ab on (rules) | 48 题 | 46/48 (95.8%) | 失败 q09/q10（周予安旧值仍在上下文与回答） | 过期专项 `oldSuperseded/activeHasNew/no-old-current` 断言通过；负例探针通过 | 排除 3/3；回答含禁用值 2/48（见 3.2） | 主 48 题合计 81,847ms（均 1,705ms）；另 3 定向 probe 2,043ms；总 51 调用 87,034ms（均 1,707ms），总 66.8s | 主 48 题 39,269 / 3,993（均 818.1 / 83.2）；另 3 定向 probe 2,811 / 258；51 总 42,080 / 4,251（均 825.1 / 83.4） | 同上（`.model.on` 含 3 定向 probe） |
| 608-recipient 真模型探针 | 8 场景（正 5/负 3） | 8/8；正例 5/5（内容+期限+收件人+出处），负例 3/3（context 为空/无错配/拒答） | 完成/开放承诺与三字姓名/亲属称谓 | `fang_completed` 完成 vs `fang_open` 开放均过 | 负例拒答 3/3 | 8 场景合计 104,188ms（qMs 43,345 + turnMs 60,843）；单场景 9.2–21.2s | 28 调用 / 184,704 入 / 7,830 出 | `608-probe.json` |
| behavior 确定性行为（无模型） | 17 场景 | 17/17（record 4/surface 5/withhold 4/correct 4） | `correct-*` 4/4 | `surface-commitment-*` / once / snooze 通过 | withhold 4/4 | 4.28s 总计（无 LLM 延迟） | 无模型 | `behavior.json` |
| continuity 确定性（无模型） | 6 场景 | 5/6；30 天长会话通过（recall_lane 593/600=98.8%，max_request_tokens 1382/1411，min_budget 96.0%）；forget 0 磁盘命中；night catch-up 1 Dream/1 trace/2 snapshots；budget pause 与 SIGKILL 通过；emergence feedback FAIL（见 P1） | — | emergence 失败 | — | wall 341.7s（30 天 338.5s） | 无模型；ScriptedProvider | `results/continuity/{results.md,results.json}` |
| 历史 long100 live 探针（不可比） | 66 题 | 61/66=92.4%；拒答 8/8；P58 缺方老师 | 含 P13/P14/P22/P34/P64/P65 | 含 P06/P07/P12/P18/P19/P28/P36/P58/P62 | 含 P10/P11/P16/P24/P53/P59/P60/P61 | 均 12,244ms/轮 | 15,384 token/轮 | `~/omp-cog/long100-20261219/FINAL-REPORT.md` |

### 3.4 必测现象覆盖

| 现象 | 本轮固定题证据 | 类型 |
| --- | --- | --- |
| 长跨度 | extraction-recall 90 天 278 轮 48 问；历史 long100 100 天 2000 轮 66 探针/300 埋点（不可比） | 真实模型（90d）；历史（100d） |
| 重启/新会话 | extraction corpus 每日 `sessionId=day-${day}`（90 个新会话）；continuity 30 天 600 轮 + 夜间补 Dream + SIGKILL 重启（5/6 场景通过，emergence 见 P1；脚本 provider，无模型）；历史 long100 每日新进程 | 真实模型新会话 + 确定性重启 |
| 旧新矛盾 | extraction q03/q04/q06/q09/q10/q14/q28/q40/q41/q44/q47；sediment expiry 探针；scorecard Family B/C；behavior correct 4；历史 P13/P14/P22/P30/P34/P64/P65 | 真实模型 + 确定性 |
| 承诺归属 | extraction 11 承诺 owner/timing/status 0 错；608 8 场景含三字姓名/亲属/不同收件人；q21–q23/q29/q30 | 真实模型 |
| 时间相对表达 | extraction q24–q30（明天/下周一/后天/周五/周三改期）；608 “下周四前”默认 18:00；历史 66 探针多项 | 真实模型 |
| 相似干扰 | extraction q42/q43 同名林知夏（设计组 vs 产品组）2/2；scorecard crossHost；608 同名非承诺/生日同名负例 2/2；extraction alias/paraphrase 5/5 | 真实模型 + 确定性 |

## 4. 失败证据、优先级与最小修法（本轮不改产品代码）

1. **P1 召回层：`q29 周报交了吗？` 被误判为点名“周报交”，raw 召回被承诺来源过滤清空（当前 head 可复现）**
   - 现象：`extraction-recall` 固定 48 题中 q29 `poolHit=false / contextHit=false / answerCorrect=false`；上下文只剩同日的 Pulse2 填充句“晚上听了一会儿广播…”，回答“记忆片段里没有关于周报是否提交的记录，我不记得。”；原本存在的两条金标原文是 `明天上午十点提醒我交周报。`、`周报我已经交了。`（另有 `我今天上午已经交了水费。`）。
   - 定位（单一不变量）：`kernel.commitments.compile` 把“交周报”落为承诺后，`AgentRecallEngine.withoutUnrelatedCommitmentSources` 调用 `namedPeopleInText("周报交了吗？")` 得到假人名 `周报交`，随后把作为承诺开/关来源的 raw 条目全部过滤。实测 `namedPeopleInText` 还有同型假阳性：`周末去哪？→周末去`、`周边有什么交通设施？→周边有`、`花箱搬进仓库了吗？→花箱`。`src/commitment/CommitmentRecognition.ts` 的 `PERSON_NAME` 对“姓+1–2 汉字+宽泛动词/助词前瞻”过宽。
   - 可复现反例：直接对同一 90 天合成库 `backend.recall({query:'周报交了吗？', limit:8, now:finalTime, candidateBudget:512})`，在 `commitments.compile` 前返回 3 条 `raw_ledger_text_fallback`（含两条金标）；调用 `commitments.compile` 后只剩 1 条 Pulse2 邻近填充句。`eval/extraction-recall/run.ts --extraction off --no-answers` 同样复现（排除抽取噪声）。
   - 最小修法（单一不变量）：收窄查询侧人名识别——`namedPeopleInText`/`withoutUnrelatedCommitmentSources` 的候选必须落在真实人名边界（如 `的/是/在/负责/答应/…` 或已存在于承诺收件人/content 的姓名），不接受“姓+普通词+动词/助词”的伪姓名；保留 608 的 `方老师/王医生/陈思远/林晓梅/外婆` 与 `李雷` 通过。回归测试需同时覆盖 q29 与上述 3 个假阳性串及 608 负例，修后复测 extraction-recall + 608 probe。
2. **P2 回答/召回层：旧值仍进入上下文（两臂 11/48）与答案（off 4/48、on 2/48）（main 既有）**
   - 证据：`sediment-ab-rules.json` 原始字段 `.ab.off.results[*].forbiddenContext` 与 `.ab.on.results[*].forbiddenContext` 两臂均 11/48（q03,q04,q05,q06,q09,q10,q28,q40,q41,q44,q47；如 q04 仍含旧地址“新港区/创意园B栋”、q28 仍含旧“周二”提醒，但回答未使用旧值）；`forbiddenAnswer` off 4/48（q03,q09,q10,q47，`lin_old`/`周予安`）、on 2/48（q09,q10，`周予安`）。q09/q10 期望 `苏晚晴`（`d40-owner-fix` 已更正）。历史代码与 #627 记录同口径；不是本轮引入。
   - 最小修法：沿用单一不变量“同一 scope 的更正值在其生效时间后压过旧值”，在 recall/answer 上下文组装前后统一过滤旧值（不是改测试真值，也不新增机制）；补 q09/q10 定向回归。
3. **P2 定向沉淀探针：rules 臂 `probe-entity` / `probe-recipient` 0/2（`probe-timeline` 1/1；main 既有）**
   - 证据：`sediment-ab-rules.json` `.targetedProbes`：entity 期望“视觉规范”答无记录；recipient 期望“周四/设计稿”答无记录；timeline 通过。`608-recipient` 真 shell 8/8 表明承诺收件人链路在 shell 路径正常，缺口在 rules 沉淀 lane 的实体/收件人句沉淀；作为后续单点修，不与 #631 基线混改。
4. **P2 运行条件：模型抽取 8/14 次 HTTP 502（“empty reply… spent on reasoning”）**
   - 证据：`extraction-recall.json` `.model.extraction.failures=8`，实际返回 `group/auto-deepseek-v4-1-flash` 6/14；抽取总耗时 379.8s。抽取指标仍达 11/11 实体、10/10 地点、11/11 承诺、9/9 别名、7/7 纠正、3/3 排除，但别名/承诺结构化条数少于历史成功运行（16 aliases/2 promises vs 历史 28/7）。这是网关/路由条件波动，不是产品回归；建议重跑抽取臂一次并归档，评估时区分“抽取调用失败”和“答案错误”。
5. **P1 工程/连续性（确定性，非记忆准确率数值）：emergence feedback 在每日上限触发 `proactivity-summary` 时崩溃**
   - 证据：`eval/continuity/run.ts --report-only` 6 场景中唯一失败为 `emergence feedback (#330)`，栈 `src/delivery/DeliveryRouting.ts:185 validateCandidate`（`invalid_delivery_candidate: source must be one of wake-intention, prospective-memory, profile, procedure, commitment, ledger`）。触发链：`shell/src/proactivity.ts` 在日限额达到 3 后向 `admitted` 追加 `source: 'proactivity-summary'` 的摘要候选；`shell/src/resident-tick.ts` 把 `gated.admitted` 全部送入 `deliveryRoute`/`deliveryRouteBatch`，而 `'proactivity-summary'` 不在 `SURFACING_SOURCES`。
   - 影响：30 天长会话、forget、night catch-up、budget pause、SIGKILL 均通过；仅 emergence 的摘要轮无法产生 4/1/0/cooldown 指标（整场景报错）。该问题与仓库内旧基线 `eval/continuity/results.md` 的 6/6（base `97aaf662`）不一致，当前 main 未重跑该基线。
   - 最小修法（单一不变量）：进入 `deliveryRoute` 的 `candidate.source` 必须属于 `SURFACING_SOURCES`；`proactivity` 摘要候选走独立的非路由投递路径（或显式映射到既有允许来源），不在 `resident-tick` 的交付路由数组里混入非 `SURFACING_SOURCES` 值；补一个“到达每日上限后的摘要轮不抛 `invalid_delivery_candidate`”的回归测试。
6. **历史残留（不用于当前比较）**：long100 原 live P58 真未命中（缺方老师，后由 #608 红队探针覆盖）；P65 为 stale 误报（实际答 38，已更正）；P13/P16/P24 为修复前历史，定向复测 HIT；sediment 数量旧值 1 项残留（5/6）。当前 head 608 probe 8/8 与 behavior 17/17 通过，但**未重跑 100 天 live**，不宣称百日整体通过。

## 5. 不可比声明、未运行项与边界

- **范围缺口（scope gap）**：本轮未跑 100 天全量 live：原始 `/tmp/cog-long100-20261219`（DB/transcript/eval-results/探针快照）缺失，day1–57 路由已关闭且 serving 无直接证据，且成本为 2675 次调用 / 29,760,512 prompt tokens（FINAL-REPORT；`run.log` 日 wall 去重约 7.09h、累计调用延迟约 9.10h），票面禁新增费用。本轮只提供当前 head 可用固定题集基线（90 天 extraction-recall 278 轮/48 问、48 问 sediment-ab、608 8 场景等），明确为 scope gap，不能替代 100 天/2000 轮/66 探针百日真实模型评测；不把 90 天结果当作百日结果或计算提升数字。
- **未运行/不可比**：long100 2000 轮实时复跑未执行；#602 真实 OMP 发布门本轮不做；90 天 `extraction-recall` 的 model 抽取臂有 8/14 调用错误但已跑完。历史 long100 61/66 与当前 head 90 天/8 场景/行为/scorecard 数字分属不同语料、天数、模型 serving 与 harness；不得相减、不得写提升百分比。历史 persona100 重放与真实 3 天样本也必须分列。
- **模型/数据边界**：当前真实模型表只使用隔离合成 90 天语料（278 轮）与 8 场景定向；不冒充百日全量真实模型评测。extraction-recall 写层是规则快路径 + 6/14 成功模型批次的混合管线，不是干净全模型抽取；q29 反例独立于抽取失败（`--extraction off` 也复现）。模型本身非确定（temperature 0.1 仍可能波动）；608 的 `neg_same_name_nonpromise` 回复夹带一个“compatibility”词噪声但检查项全过（拒答/无无关承诺）。
- **元数据/探针边界**：`608-probe.json`、`behavior.json`、`scorecard.json` 缺 head/时间/模型元数据；608 的“真实模型”由命令默认配置与 28 调用/184,704 入/7,830 出统计支撑，JSON 无 serving model/head/time；behavior/scorecard 为无模型确定性。608 负例 `neg_other_recipient` context 为空且检查通过，但最终回答主动复述无关的方老师承诺（当前断言只禁止误归王医生）；若验收标准把回答中出现无关承诺也算跨人泄露，应加强探针断言。
- **未改测试真值/未泄露答案**：未改 `corpus.ts`/query 金标/评分阈值；未把答案写入产品代码；未新增产品机制。

## 6. 全套测试与 CI

- 根全套：`TMPDIR="$PWD/.cogmem/tmp" env -u MG_MODEL ~/bin/bot-test-run bun test __tests__` → **1951 pass / 0 fail / 277 files / 11129 expect**（419.90s）。
- Shell 全套：`cd shell && TMPDIR="$PWD/../.cogmem/tmp" env -u MG_MODEL ~/bin/bot-test-run bun test test` → **1114 pass / 2 skip / 1 fail / 30717 expect / 1117 tests / 155 files**（384.53s）；唯一失败为 `telegram-channel.test.ts:844`（错误通知文案与当前 `mg_gateway_error: 503 provider down` 文案不符），同文件定向重跑 `23 pass / 0 fail`（27.96s）；既有 4 条 bwrap 本轮未复现。本轮未改产品/测试代码，该失败与本轮改动无关。
- 静态：根 typecheck 0、shell typecheck 0、build 0、`leak:check` OK、修复两处结果 md 的 EOF 空行后 `git diff --check` exit 0（含 1187b533..HEAD）；测试/评测后无 observatory/bwrap/测试 bun 残留进程。
- 净行数：+14148 / -0（净 +14148；产品/测试 0；long100 找回脚本 2014 + 说明 61、本轮结果 11929、本报告 144）。
- CI：推送后核验（最终 HEAD 精确结论见 worker_done/issue）。

## 7. 证据路径

- 本目录：`eval/memory-accuracy-baseline/`
  - `REPORT.md`（本文件）
  - `results/extraction-recall.{json,md}`
  - `results/sediment-ab-rules.{json,md}`
  - `results/608-probe.json`
  - `results/continuity/{results.json,results.md}`
  - `results/behavior.json`、`results/scorecard.json`
  - `long100/{corpus.ts,common.ts,harness.ts,evaluate.ts,md-baseline.ts,README.md}`（找回的百日合成长测）
  - `results/` 下同名 `.log` 为被 `.gitignore` 忽略的本地运行日志，未入分支；本目录的结果 JSON/MD 为已入分支证据。
- 历史原件：`~/omp-cog/long100-20261219/`（含 `FINAL-REPORT.md`、`driver.sh`、`run.log`、`driver.log`、`eval-rerun.log`、`eval.log`、`md-rerun.log`、`corpus.ts` 等）；`~/omp-cog/REPORT.md`（persona100 与 3 天真实样本记录）。
- 未改动既有 eval 产物；`eval/extraction-recall/regressions.json` 已恢复原状。
