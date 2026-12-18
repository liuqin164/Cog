# 写入抽取质量 + 检索召回率评测

- 时间：2026-12-18T15:48:49.099Z
- 代码：HEAD `c09f75e9`，extractionMode=`model`
- 模型：请求 `auto/deepseek-v4.1-flash` @ `http://127.0.0.1:3425/v1`；回答调用 48 次（失败 0，tokens 7763/3305，89236ms）；抽取调用 0 次（失败 0，tokens 0/0，0ms）
- 抽取错误样例：无
- 实际返回模型字段：{"group/auto-deepseek-v4-1-flash":48}
- 语料：278 轮（标记 92 + 填充 186），90 天（2028-01-05T02:00:00.000Z → 2028-04-04T01:00:00.000Z），48 条查询；embedding {"semanticIndex":true,"enabled":true,"modelId":"Xenova/bge-base-zh-v1.5","dimensions":768,"loadMs":2609,"backfill":{"completed":478,"failed":0},"backlog":{"count":0},"backfillMs":7534,"probeNeighbors":3}

## 抽取指标（分母）

| 项 | 命中/金标 | Recall | Precision | 预测数 |
| --- | ---: | ---: | ---: | ---: |
| 实体 | 7/11 | 63.6% | 22.6% | 31 |
| 地点 | 2/10 | 20.0% | 22.2% | 9 |
| 承诺 | 9/11 | 81.8% | 64.3% | 14 |
| 别名归一 | 1/9 | - | - | - |
| 纠正链 SUPERSEDES 边 | 0/7 | - | - | - |
| 负例（排除/凭据） | 3/3 | - | - | - |

- 漏抽实体：周予安、沈清和、何振宇、岚序科技
- 实体误抽样例（22）：叫云栖计划、名云计划、陈砚白发合同、社区书店做收银系统、收银系统、视觉设计、沈清、管财务、灰度发布、市场活动、包装设计、平时放活动、苏晚晴回电话、客户发报价单、客户发报价单的提醒改到周三下午三点
- 漏抽地点：新港区创意园B栋、滨江区数字港3号楼、鼓楼区旧仓库、台江区青年空间、江畔小馆、马尾区东联仓库、栖木咖啡、江滨路
- 地点误抽样例（7）：新港区、鼓楼区、马尾区、准备春季市、滨江区、台江区、联系春季市
- 漏抽承诺：pal-promise-7、pal-promise-11；归属错误 1；时间/条件错误 0；状态错误 0
- 承诺未匹配/误抽（5）：third-party:白鹭工程这周三开过一次评审会 | user:同事苏晚晴（苏工）答应明天上午把评审意见发给我 | third-party:苏晚晴下周去分公司出差 | third-party:白鹭工程下周准备内部演示 | third-party:苏工确认云计划下周开评审会
- 纠正链未命中：cor-1:新港区创意园B栋->滨江区数字港3号楼；cor-2:鼓楼区旧仓库->台江区青年空间；cor-3:周予安->苏晚晴；cor-4:lin_old->lin_new；cor-5:青禾项目->青禾工程；cor-6:望江楼餐厅->江畔小馆；cor-7:陈砚秋->陈砚白
- 负例未通过：无

## 召回指标（分母）

- 候选池命中 @64：44/45 = 97.8%
- 最终上下文命中 @8：44/45 = 97.8%
- 最终答对率（真实模型回答）：43/48 = 89.6%；非排除题 88.9%；排除题 3/3
- 上下文含禁用旧值/负值的查询数：11；回答含禁用值：5

| 类别 | n | 候选池命中 | 上下文命中 | 答对 | 上下文含禁用值 | 回答含禁用值 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| direct | 9 | 9 | 9 | 9 | 0 | 0 |
| alias | 9 | 9 | 9 | 8 | 1 | 1 |
| correction | 8 | 8 | 8 | 6 | 5 | 2 |
| paraphrase | 5 | 4 | 4 | 3 | 3 | 2 |
| third-party | 3 | 3 | 3 | 3 | 0 | 0 |
| schedule | 6 | 6 | 6 | 6 | 0 | 0 |
| conditional | 2 | 2 | 2 | 2 | 0 | 0 |
| exclusion | 3 | 0 | 0 | 3 | 0 | 0 |
| aggregate | 1 | 1 | 1 | 1 | 0 | 0 |
| same-name | 2 | 2 | 2 | 2 | 2 | 0 |

### 逐条失败样例

- `q03` [correction] 我的工作账号是什么？ → pool=true ctx=true correct=false forbiddenCtx=lin_old forbiddenAns=lin_old missing=lin_new；reply=你的工作账号是 lin_old。
- `q04` [correction] 公司现在在哪个区哪栋楼？ → pool=true ctx=true correct=true forbiddenCtx=新港区,创意园B栋 forbiddenAns= missing=；reply=公司现在在滨江区数字港3号楼。
- `q05` [paraphrase] 新办公室的地址是什么？ → pool=false ctx=false correct=false forbiddenCtx=新港区 forbiddenAns=新港区 missing=滨江区,数字港；reply=新办公室的地址是新港区创意园B栋。
- `q06` [correction] 周末工坊现在在哪？ → pool=true ctx=true correct=true forbiddenCtx=鼓楼区,旧仓库 forbiddenAns= missing=；reply=周末工坊现在在台江区青年空间。
- `q09` [correction] 云栖计划现在谁负责？ → pool=true ctx=true correct=false forbiddenCtx=周予安 forbiddenAns=周予安 missing=；reply=记录显示云栖计划负责人是苏晚晴，但目前由周予安负责推进。
- `q10` [alias] 云计划谁在负责？ → pool=true ctx=true correct=false forbiddenCtx=周予安 forbiddenAns=周予安 missing=；reply=记忆片段有冲突：一条说云栖计划目前由周予安负责推进，另一条说负责人不是周予安而是苏晚晴。
- `q28` [correction] 给客户发报价单的提醒改到什么时候了？ → pool=true ctx=true correct=true forbiddenCtx=周二 forbiddenAns= missing=；reply=改到周三下午三点。
- `q41` [paraphrase] 这次团建最后定在哪里了？ → pool=true ctx=true correct=true forbiddenCtx=望江楼 forbiddenAns= missing=；reply=这次团建最后定在江畔小馆。
- `q42` [same-name] 设计组的林知夏负责什么？ → pool=true ctx=true correct=true forbiddenCtx=需求评审 forbiddenAns= missing=；reply=设计组的林知夏负责新版视觉规范。
- `q43` [same-name] 产品组的林知夏提了什么建议？ → pool=true ctx=true correct=true forbiddenCtx=视觉规范 forbiddenAns= missing=；reply=产品组的林知夏建议需求评审提前一天。
- `q47` [paraphrase] 我的新工作账号是哪个？ → pool=true ctx=true correct=false forbiddenCtx=lin_old forbiddenAns=lin_old missing=lin_new；reply=片段里没有记录“我”的新工作账号，只记得我的工作账号是 lin_old。

