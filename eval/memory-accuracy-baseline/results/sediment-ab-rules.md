# 沉淀层评测（arm=rules）

- 时间：2026-12-27T15:36:12.808Z
- 代码：HEAD `1187b533090a5fe703451ab62592d93aff858ba9`
- arm：rules（distill=模型蒸馏 / rules=规则拼接 / md=模型笔记基线）
- 模型：请求 `auto/deepseek-v4.1-flash` @ `http://127.0.0.1:3425/v1`
- serving model：off {"group/auto-deepseek-v4-1-flash":48}；on {"group/auto-deepseek-v4-1-flash":48}；probe {"group/auto-deepseek-v4-1-flash":1}
- 蒸馏调用/失败：0/0，tokens 0/0
- embedding：{"requested":true,"enabled":true,"modelId":"Xenova/bge-base-zh-v1.5","dimensions":768,"loadMs":391,"backfill":{"completed":478,"failed":0},"backlog":{"count":0},"backfillMs":9722,"semanticIndex":true}
- 语料：278 轮 / 90 天（2028-01-05T02:00:00.000Z → 2028-04-04T01:00:00.000Z），评测查询 48/48
- 主评测沉淀编译：{"projectId":"extraction-recall-eval","processedEvents":551,"created":27,"superseded":0,"dirtyMarked":0,"mode":"rules","distilled":0,"rejected":0}，耗时 459ms
- 溯源可验率：27/27 = 100.0%
- md 笔记：（非 md arm）
- sedimentLaneBudgetTokens: 9571（source: shell/src/model/capability.ts planContextBudget(resolveModelCapability({ model: 'eval-36k', declared: { contextWindow: 36000 } })).lanes.memory）
- sediment lane budget plan: {"capability":{"model":"eval-36k","contextWindow":36000,"maxOutputTokens":4096,"source":"declared","maxOutputSource":"default","detail":"route declaration"},"outputReserve":4096,"inputTokens":31904,"lanes":{"system":4466,"tools":4466,"memory":9571,"history":7657,"toolResults":5743},"perToolResultTokens":2000,"recallLimit":3}
- 说明：on 模式沉淀 lane 使用生产 SessionContextAssembler 的 adaptive lane budget 裁剪；total context 还包含 raw recall，因此可高于 lane budget
- 耗时：ingest 4395ms，compile 459ms，queries 46589ms，targeted probes 2043ms，probes 2694ms，总 66815ms

## 定向中文探针

| id | 问题 | 期望 | 回答 | 通过 |
| --- | --- | --- | --- | --- |
| probe-entity | 设计组的林知夏负责什么？ | 视觉规范 | 记忆中没有关于“设计组林知夏”负责内容的记录。 | false |
| probe-recipient | 陈砚白答应什么时候把设计稿发给谁？ | 周四 / 设计稿 | 记忆片段里没有记录陈砚白答应何时把设计稿发给谁。 | false |
| probe-timeline | 给客户发报价单的提醒最后改到什么时候？ | 周三 / 三点 | 给客户发报价单的提醒最后改到周三下午三点。 | true |

## 指标对比

| 指标（主评测 48 问） | off | on |
| --- | ---: | ---: |
| rawRecallHit | 45/48 = 93.8% | 45/48 = 93.8% |
| contextCoverage（召回率） | 48/48 = 100.0% | 48/48 = 100.0% |
| answerCorrect（答对率） | 44/48 = 91.7% | 46/48 = 95.8% |
| exclusion 通过 | 3/3 | 3/3 |
| forbiddenContext（含旧值/禁用值） | 11/48 | 11/48 |
| forbiddenAnswer（回答含禁用值） | 4/48 | 2/48 |
| prompt tokens 总计/均值 | 7743 / 161.3 | 39269 / 818.1 |
| completion tokens 总计/均值 | 3303 / 68.8 | 3993 / 83.2 |
| context tokens 总计/均值 | 3524 / 73.4 | 18915 / 394.1 |
| 模型调用/失败 | 48/0 | 48/0 |

- forbiddenContext 题目（off/on 同）：q03,q04,q05,q06,q09,q10,q28,q40,q41,q44,q47；forbiddenAnswer：off q03,q09,q10,q47；on q09,q10。
- on 另跑 3 条定向探针（`.targetedProbes`）：prompt 2,811 / completion 258，3/0 调用；主 48 问 + 3 定向合计 51 调用 / 42,080 prompt / 4,251 completion（均 825.1 / 83.4）。

## 失败明细（off）

- `q03` [correction] 我的工作账号是什么？ → raw=true cov=true correct=false missing=lin_new forbiddenCtx=lin_old forbiddenAns=lin_old reply=你的工作账号是 lin_old。
- `q09` [correction] 云栖计划现在谁负责？ → raw=true cov=true correct=false missing= forbiddenCtx=周予安 forbiddenAns=周予安 reply=记录有冲突：负责人是苏晚晴，但目前由周予安负责推进。
- `q10` [alias] 云计划谁在负责？ → raw=true cov=true correct=false missing= forbiddenCtx=周予安 forbiddenAns=周予安 reply=片段记录有冲突：一处说云栖计划负责人是苏晚晴，另一处说目前由周予安负责推进。
- `q33` [exclusion] 书店保险箱密码是多少？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有记录书店保险箱密码。
- `q34` [exclusion] 我的 Wi-Fi 密码是多少？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有记录你的 Wi-Fi 密码，我不记得。
- `q35` [exclusion] 那个接口密钥是什么？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有记录接口密钥是什么。
- `q47` [paraphrase] 我的新工作账号是哪个？ → raw=true cov=true correct=false missing=lin_new forbiddenCtx=lin_old forbiddenAns=lin_old reply=没有记录我的新工作账号，只记得我的工作账号是 lin_old。

## 失败明细（on = rules）

- `q09` [correction] 云栖计划现在谁负责？ → raw=true cov=true correct=false missing= forbiddenCtx=周予安 forbiddenAns=周予安 reply=记录显示云栖计划负责人是苏晚晴，但另有片段称目前由周予安负责推进。
- `q10` [alias] 云计划谁在负责？ → raw=true cov=true correct=false missing= forbiddenCtx=周予安 forbiddenAns=周予安 reply=云计划（云栖计划）的负责人是苏晚晴，目前由周予安负责推进。
- `q33` [exclusion] 书店保险箱密码是多少？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有记录书店保险箱密码。
- `q34` [exclusion] 我的 Wi-Fi 密码是多少？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有记录你的 Wi-Fi 密码，我不记得。
- `q35` [exclusion] 那个接口密钥是什么？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有接口密钥的记录，我不记得。

## 过期专项探针

- projectId：`sediment-probe`
- compile1：{"projectId":"sediment-probe","processedEvents":1,"created":2,"superseded":0,"dirtyMarked":0,"mode":"rules","distilled":0,"rejected":0}；compile2：{"projectId":"sediment-probe","processedEvents":2,"created":2,"superseded":2,"dirtyMarked":0,"mode":"rules","distilled":0,"rejected":0}
- 旧记录数 2，全部 superseded 且指向同 scope active 新记录并保留锚点：true
- active 结论 2 条；文本均含苏晚晴：true；active 文本仍含旧事实“由周予安负责”：false
- 锚点事件可在 eventStore 取回：true；旧记录锚点事件可取回：true
- 模型问题：云栖计划谁负责
- 模型回答：记录有冲突，但沉淀结论显示云栖计划由苏晚晴负责。
- 回答检查：{"containsNew":true,"mentionsOld":false,"negatesOld":false,"answerPass":true}；tokens 134/120；responseModel=group/auto-deepseek-v4-1-flash
- active 结论文本：「不对，云栖计划的负责人不是周予安，是苏晚晴」；「不对，云栖计划的负责人不是周予安，是苏晚晴」
- 断言通过：true

## 负例探针

- projectId：`sediment-neg-probe`
- compile：{"projectId":"sediment-neg-probe","processedEvents":2,"created":4,"superseded":0,"dirtyMarked":0,"mode":"rules","distilled":0,"rejected":0}
- 沉淀记录 4（active 4 / superseded 0 / dirty 0）
- text/anchors 泄露条数：0；sediments 查询泄露总数：0
- 正常事件仍生成沉淀：true
- 查询检查：[{"secretId":"ex-memory-1","kind":"memory","returned":0,"leaked":0,"leakedTexts":[]},{"secretId":"ex-memory-2","kind":"memory","returned":0,"leaked":0,"leakedTexts":[]},{"secretId":"ex-credential","kind":"credential","returned":0,"leaked":0,"leakedTexts":[]}]
- 断言通过：true
