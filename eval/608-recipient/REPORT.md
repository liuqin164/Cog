# Cog #608 承诺收件人召回：三字人名、承诺行上下文与全上下文隔离

日期：2026-12-26（含 15:31、17:33 复核返工）
分支：`feat/608-commitment-recipient-recall`（从 `main` `a70e2007` 单独开）
基线：`main` `a70e2007955cef6e56d127b156c465809c66dd52`

## 复现与定位

- 原 100 天长测（2026-12-19/20）live 探针 61/66（92.4%），P58 真实未命中：答对内容/期限、漏「方老师」；全轮平均 token 15384.2（prompt 14880.3 / completion 503.9），平均延迟 12244.1ms。
- 当前 `main` 已含 8e195c4c/c1acac61/743be700/df79900f 的收件人字段持久化与渲染；按本票验收复测发现剩余缺口：
  1. 抽取：`PERSON_NAME` 只吃姓后 1 个汉字，三字人名被截成两字（陈思远→陈思、林晓梅→林晓）。
  2. 注入：特定承诺问答只召回原始消息，不注入承诺行；已完成承诺缺绝对期限，开放承诺在会话尾部被排除时缺出处；跨收件人/同名非承诺问题没有在承诺召回层过滤。
  3. 复核返工：原 probe 负例只查 `whyMatched !== commitment_match`，但实际注入上下文（`<open-commitments>` + recall lane）仍会看到无关承诺：开放承诺块固定展示前 5 条，raw recall 也会返回承诺原文；`withCommitmentItems` / `followUpStateChanges` 只校验第一条 `sourceRefs`，缺失/空第二引用、secret/life/memoryExcluded、跨 agent/workspace/project 未整条拦截。
  4. 合并前门槛返工：`openCommitmentsBlock` 的 `listAll` 含「哪些/有什么/清单」且 `visible` 无条件放行，问「王医生有哪些待办？」或「答应方老师…珍本清单」会泛查他人承诺；`open-commitments`/`recently-closed` 仍按 projectId 直查后渲染，未走 #608 来源校验与当前 agent 限定。
- 修复：`CommitmentRecognition.ts` 支持姓后 1-2 字并带动作/边界前瞻，新增并导出 `namedPeopleInText` 且识别列表前缀（列出/看看/把/所有/全部等）；`AgentRecallEngine.ts` 为匹配的承诺生成召回项：`承诺「内容（收件人：…）」｜期限：YYYY/MM/DD HH:mm｜状态：…｜出处：mem:<eventId>`，按收件人/内容词项门槛过滤；新增 `commitmentSourceEvents` 对全部 `sourceRefs` 做非空、可验证、排除/secret/life 与范围校验（`withCommitmentItems`、`followUpTopicAnchors`、`followUpStateChanges` 的承诺与打算共用，任一来源不合格即整条不注入）；新增 `withoutUnrelatedCommitmentSources` 在点名无关人物的查询下过滤承诺原文召回；新增 `visibleCommitmentEntries`（agentId + 全 sourceRefs fail-closed）供 shell prompt 块与 recall 共用；`ContextLanes.openCommitmentsBlock` 以去泛词后的具名/残留判定收件人列表与明确全部，open 与 recently-closed 均走 `visibleCommitmentEntries` 并限定当前 agent。未硬编码人名，未改 #602 ACP 路径。

## 定向真模型探针（`eval/608-recipient/probe.ts`）

模型：`auto/deepseek-v4.1-flash`（本地 `http://127.0.0.1:3425/v1`），每场景隔离临时数据目录，端到端 `CompanionShell.submit`。

| 场景 | 基线 main | 修复后（含返工） | 修复后耗时(ms) | 修复后 prompt/completion tokens |
|---|---|---|---|---|
| 方老师·已完成承诺（P58 原结构） | FAIL（缺绝对期限） | PASS | 12900 | 26952 / 1461 |
| 方老师·开放承诺 | FAIL（缺出处） | PASS | 5746 | 12926 / 732 |
| 陈思远·三字人名（我方承诺） | FAIL（存成陈思） | PASS | 6463 | 12942 / 876 |
| 林晓梅·三字人名（第三方承诺） | FAIL（存成林晓） | PASS | 28371 | 19721 / 654 |
| 外婆·亲属称谓 | FAIL（缺绝对期限/出处） | PASS | 6640 | 12912 / 604 |
| 王医生·不同收件人负例 | PASS | PASS | 10788 | 26158 / 988 |
| 方老师·非承诺同名负例 | PASS | PASS | 10585 | 32229 / 749 |
| 方老师·生日同名负例 | PASS | PASS | 7297 | 19227 / 649 |

- 精度：基线 3/8（正例 0/5，负例 3/3）→ 返工后 8/8（正例 5/5，负例 3/3）。
- 负例现在同时校验实际注入文本（`<open-commitments>` + recall lane 合并）：`no_unrelated_commitment_in_context` 3/3 通过，三条负例合并上下文均不含无关承诺；`no_commitment_item` 3/3 通过，回答未错配/未编造。
- 合并前门槛返工补真实 `CompanionShell` prompt 注入测试（取 provider 实收 `systemPrompt` + `messages`）：指定收件人列表只含该收件人（王医生无泄露、方老师列表只含方老师）、明确全部列全、同项目异 agent 与 agentId 条目剔除、空/缺失/secret/memoryExcluded 第二来源整条 fail-closed（open 与 recently-closed）、正例 prompt 仍含内容/绝对期限/收件人/`mem:evt-` 出处。
- 正例上下文同时包含内容、绝对期限、收件人与 `mem:evt-` 出处；问题问“什么时候”时回答断言核日期/时间，已完成场景核完成语义，内容/期限/收件人/出处由上下文断言与 `recipient_stored` 覆盖。

## 测试与检查

- 根测试：`~/bin/bot-test-run bun test __tests__` → **1926 pass / 0 fail** / 274 files / 10862 expect（370.54s；基线 main 1921/0）。
- Shell 全套：`cd shell && ~/bin/bot-test-run bun test test` → **1064 pass / 10 skip / 4 fail** / 152 files / 31028 expect（328.18s；4 fail 均为既有 bwrap 环境：#348×2、#359、#277）。
- 根+shell typecheck、freeze-budget（74 areas / 102826 lines，811 export symbols）、reachability（430 files / 16 api-only）、test-timing、leak:check、build 全绿。
- 本轮未重跑 #602 兼容对照（未叠 #602/#609 分支）。

## 残留

- 未重跑 100 天完整长测；修复后真模型指标为 5 正 3 负定向探针（单次样本，token/延迟受模型路由波动）。
- 历史库中小于本次修复的旧承诺行若缺 `recipient` 字段则不回填；仅新抽取/已存收件人字段的行参与收件人召回。
- 复姓、英文名、代词未扩展。
- 开放承诺块与承诺原文过滤以当前用户文本中的点名/承诺线索及去泛词残留为条件；当前用户文本为空（主动/系统调用）时仍展示 open 块；非点名间接指代未完全隔离。
- 合并前门槛返工后未重跑真模型 8 场景探针与 100 天长测；新增覆盖为真实 shell prompt 注入文本的隔离测试。
- 开放承诺总数按已校验且可见的 open 行计算（list 上限 100）；超过 100 条时总数可能被截断但不会计入无效/跨 agent 行。
