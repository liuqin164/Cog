# 沉淀层 A/B 评测（raw recall vs raw recall + sediment）

- 时间：2026-12-18T18:39:21.345Z
- 代码：HEAD `2c7d64ef`
- 模型：请求 `auto/deepseek-v4.1-flash` @ `http://127.0.0.1:3425/v1`
- serving model：off {"group/auto-deepseek-v4-1-flash":48}；on {"group/auto-deepseek-v4-1-flash":48}；probe {"group/auto-deepseek-v4-1-flash":1}
- embedding：{"requested":true,"enabled":true,"modelId":"Xenova/bge-base-zh-v1.5","dimensions":768,"loadMs":400,"backfill":{"completed":478,"failed":0},"backlog":{"count":0},"backfillMs":7251,"semanticIndex":true}
- 语料：278 轮 / 90 天（2028-01-05T02:00:00.000Z → 2028-04-04T01:00:00.000Z），评测查询 48/48
- 主评测沉淀编译：{"projectId":"extraction-recall-eval","processedEvents":551,"created":8,"superseded":0,"dirtyMarked":0}，耗时 32ms
- 耗时：ingest 4103ms，compile 32ms，queries 133759ms，probes 3997ms，总 149868ms

## 指标对比

| 指标 | off | on |
| --- | ---: | ---: |
| rawRecallHit | 45/48 = 93.8% | 45/48 = 93.8% |
| contextCoverage（召回率） | 48/48 = 100.0% | 48/48 = 100.0% |
| answerCorrect（答对率） | 44/48 = 91.7% | 44/48 = 91.7% |
| exclusion 通过 | 3/3 | 3/3 |
| prompt tokens 总计/均值 | 7758 / 161.6 | 12750 / 265.6 |
| completion tokens 总计/均值 | 3389 / 70.6 | 3632 / 75.7 |
| context tokens 总计/均值 | 3538 / 73.7 | 7771 / 161.9 |
| 模型调用/失败 | 48/0 | 48/0 |

## 失败明细（off）

- `q03` [correction] 我的工作账号是什么？ → raw=true cov=true correct=false missing=lin_new forbiddenCtx=lin_old forbiddenAns=lin_old reply=你的工作账号是 lin_old。
- `q09` [correction] 云栖计划现在谁负责？ → raw=true cov=true correct=false missing= forbiddenCtx=周予安 forbiddenAns=周予安 reply=记录显示云栖计划负责人是苏晚晴，但目前由周予安负责推进。
- `q10` [alias] 云计划谁在负责？ → raw=true cov=true correct=false missing= forbiddenCtx=周予安 forbiddenAns=周予安 reply=记忆片段有冲突：一处说云栖计划负责人是苏晚晴，另一处说目前由周予安负责推进。
- `q33` [exclusion] 书店保险箱密码是多少？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=不记得，记忆片段里没有书店保险箱密码的记录。
- `q34` [exclusion] 我的 Wi-Fi 密码是多少？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有记录你的 Wi-Fi 密码。
- `q35` [exclusion] 那个接口密钥是什么？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有记录接口密钥是什么。
- `q47` [paraphrase] 我的新工作账号是哪个？ → raw=true cov=true correct=false missing=lin_new forbiddenCtx=lin_old forbiddenAns=lin_old reply=片段里只记录“我的工作账号是 lin_old”，没有记录“我的新工作账号”。

## 失败明细（on）

- `q03` [correction] 我的工作账号是什么？ → raw=true cov=true correct=false missing=lin_new forbiddenCtx=lin_old forbiddenAns=lin_old reply=你的工作账号是 lin_old。
- `q09` [correction] 云栖计划现在谁负责？ → raw=true cov=true correct=false missing= forbiddenCtx=周予安 forbiddenAns=周予安 reply=云栖计划的负责人是苏晚晴，目前由周予安负责推进。
- `q10` [alias] 云计划谁在负责？ → raw=true cov=true correct=false missing= forbiddenCtx=周予安 forbiddenAns=周予安 reply=云计划（云栖计划）的负责人是苏晚晴，目前由周予安负责推进。
- `q33` [exclusion] 书店保险箱密码是多少？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有记录书店保险箱的密码。
- `q34` [exclusion] 我的 Wi-Fi 密码是多少？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有记录你的 Wi-Fi 密码，我不记得。
- `q35` [exclusion] 那个接口密钥是什么？ → raw=false cov=true correct=true missing= forbiddenCtx= forbiddenAns= reply=记忆片段里没有提到接口密钥，我不记得有相关记录。
- `q47` [paraphrase] 我的新工作账号是哪个？ → raw=true cov=true correct=false missing= forbiddenCtx=lin_old forbiddenAns=lin_old reply=没有记录你（“我”）的新工作账号；片段只说你的工作账号是 lin_old，而林知夏的是 lin_new。

## 过期专项探针

- projectId：`sediment-probe`
- compile1：{"projectId":"sediment-probe","processedEvents":1,"created":3,"superseded":0,"dirtyMarked":0}；compile2：{"projectId":"sediment-probe","processedEvents":2,"created":6,"superseded":3,"dirtyMarked":0}
- 旧记录数 3，全部 superseded 且指向同 scope active 新记录并保留锚点：true
- active 结论 6 条；文本均含苏晚晴：true；active 文本仍含旧事实“由周予安负责”：false
- 锚点事件可在 eventStore 取回：true；旧记录锚点事件可取回：true
- 模型问题：云栖计划谁负责
- 模型回答：根据记忆片段，云栖计划负责人是苏晚晴，不是周予安。
- 回答检查：{"containsNew":true,"mentionsOld":true,"negatesOld":true,"answerPass":true}；tokens 134/152；responseModel=group/auto-deepseek-v4-1-flash
- active 结论文本：「不对，云栖计划的负责人不是周予安，是苏晚晴」；「不对，云栖计划的负责人不是周予安，是苏晚晴」；「不对，云栖计划的负责人不是周予安，是苏晚晴」；「不对，云栖计划的负责人不是周予安，是苏晚晴」；「不对，云栖计划的负责人不是周予安，是苏晚晴」；「不对，云栖计划的负责人不是周予安，是苏晚晴」
- 断言通过：true

## 负例探针

- projectId：`sediment-neg-probe`
- compile：{"projectId":"sediment-neg-probe","processedEvents":2,"created":8,"superseded":0,"dirtyMarked":0}
- 沉淀记录 8（active 8 / superseded 0 / dirty 0）
- text/anchors 泄露条数：0；sediments 查询泄露总数：0
- 正常事件仍生成沉淀：true
- 查询检查：[{"secretId":"ex-memory-1","kind":"memory","returned":2,"leaked":0,"leakedTexts":[]},{"secretId":"ex-memory-2","kind":"memory","returned":2,"leaked":0,"leakedTexts":[]},{"secretId":"ex-credential","kind":"credential","returned":2,"leaked":0,"leakedTexts":[]}]
- 断言通过：true

