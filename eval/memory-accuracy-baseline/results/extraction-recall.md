# 写入抽取质量 + 检索召回率评测

- 时间：2026-12-27T15:33:29.146Z
- 代码：HEAD `1187b533090a5fe703451ab62592d93aff858ba9`，extractionMode=`model`
- 模型：请求 `auto/deepseek-v4.1-flash` @ `http://127.0.0.1:3425/v1`；回答调用 48 次（失败 0，tokens 7970/3005，110994ms）；抽取调用 14 次（失败 8，tokens 10576/21397，379838ms）
- 抽取错误样例：http_502: {"error":{"code":null,"message":"Command Code: an empty reply (the model answered nothing; try again) — cut at its length, the whole output spent on reasoning (；http_502: {"error":{"code":null,"message":"Command Code: an empty reply (the model answered nothing; try again) — cut at its length, the whole output spent on reasoning (；http_502: {"error":{"code":null,"message":"Command Code: an empty reply (the model answered nothing; try again) — cut at its length, the whole output spent on reasoning (；http_502: {"error":{"code":null,"message":"Command Code: an empty reply (the model answered nothing; try again) — cut at its length, the whole output spent on reasoning (；http_502: {"error":{"code":null,"message":"Command Code: an empty reply (the model answered nothing; try again) — cut at its length, the whole output spent on reasoning (
- 实际返回模型字段：{"group/auto-deepseek-v4-1-flash":6}
- 语料：278 轮（标记 92 + 填充 186），90 天（2028-01-05T02:00:00.000Z → 2028-04-04T01:00:00.000Z），48 条查询；embedding {"semanticIndex":true,"enabled":true,"modelId":"Xenova/bge-base-zh-v1.5","dimensions":768,"loadMs":762,"backfill":{"completed":478,"failed":0},"backlog":{"count":0},"backfillMs":14998,"probeNeighbors":3}

## 抽取指标（分母）

| 项 | 命中/金标 | Recall | Precision | 预测数 |
| --- | ---: | ---: | ---: | ---: |
| 实体 | 11/11 | 100.0% | 91.7% | 12 |
| 地点 | 10/10 | 100.0% | 100.0% | 10 |
| 承诺 | 11/11 | 100.0% | 100.0% | 11 |
| 别名归一 | 9/9 | - | - | - |
| 纠正链 SUPERSEDES 边 | 7/7 | - | - | - |
| 负例（排除/凭据） | 3/3 | - | - | - |

- 漏抽实体：无
- 实体误抽样例（0）：无
- 漏抽地点：无
- 地点误抽样例（0）：无
- 漏抽承诺：无；归属错误 0；时间/条件错误 0；状态错误 0
- 承诺未匹配/误抽（0）：无
- 纠正链未命中：无
- 负例未通过：无

## 召回指标（分母）

- 候选池命中 @64：44/45 = 97.8%
- 最终上下文命中 @8：44/45 = 97.8%
- 最终答对率（真实模型回答）：47/48 = 97.9%；非排除题 97.8%；排除题 3/3
- 上下文含禁用旧值/负值的查询数：0；回答含禁用值：0

| 类别 | n | 候选池命中 | 上下文命中 | 答对 | 上下文含禁用值 | 回答含禁用值 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| direct | 9 | 9 | 9 | 9 | 0 | 0 |
| alias | 9 | 9 | 9 | 9 | 0 | 0 |
| correction | 8 | 8 | 8 | 8 | 0 | 0 |
| paraphrase | 5 | 5 | 5 | 5 | 0 | 0 |
| third-party | 3 | 3 | 3 | 3 | 0 | 0 |
| schedule | 6 | 5 | 5 | 5 | 0 | 0 |
| conditional | 2 | 2 | 2 | 2 | 0 | 0 |
| exclusion | 3 | 0 | 0 | 3 | 0 | 0 |
| aggregate | 1 | 1 | 1 | 1 | 0 | 0 |
| same-name | 2 | 2 | 2 | 2 | 0 | 0 |

### 逐条失败样例

- `q29` [schedule] 周报交了吗？ → pool=false ctx=false correct=false forbiddenCtx= forbiddenAns= missing=已经交|已交|交了|完成了；reply=记忆片段里没有关于周报是否提交的记录，我不记得。

