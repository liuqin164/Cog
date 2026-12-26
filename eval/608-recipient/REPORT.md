# Cog #608 承诺收件人召回：三字人名、承诺行上下文与全上下文隔离

日期：2026-12-26（含 15:31 复核返工）
分支：`feat/608-commitment-recipient-recall`（从 `main` `a70e2007` 单独开）
基线：`main` `a70e2007955cef6e56d127b156c465809c66dd52`

## 复现与定位

- 原 100 天长测（2026-12-19/20）live 探针 61/66（92.4%），P58 真实未命中：答对内容/期限、漏「方老师」；全轮平均 token 15384.2（prompt 14880.3 / completion 503.9），平均延迟 12244.1ms。
- 当前 `main` 已含 8e195c4c/c1acac61/743be700/df79900f 的收件人字段持久化与渲染；按本票验收复测发现剩余缺口：
  1. 抽取：`PERSON_NAME` 只吃姓后 1 个汉字，三字人名被截成两字（陈思远→陈思、林晓梅→林晓）。
  2. 注入：特定承诺问答只召回原始消息，不注入承诺行；已完成承诺缺绝对期限，开放承诺在会话尾部被排除时缺出处；跨收件人/同名非承诺问题没有在承诺召回层过滤。
  3. 复核返工：原 probe 负例只查 `whyMatched !== commitment_match`，但实际注入上下文（`<open-commitments>` + recall lane）仍会看到无关承诺：开放承诺块固定展示前 5 条，raw recall 也会返回承诺原文；`withCommitmentItems` / `followUpStateChanges` 只校验第一条 `sourceRefs`，缺失/空第二引用、secret/life/memoryExcluded、跨 agent/workspace/project 未整条拦截。
- 修复：`CommitmentRecognition.ts` 支持姓后 1-2 字并带动作/边界前瞻，新增 `namedPeopleInText`；`AgentRecallEngine.ts` 为匹配的承诺生成召回项：`承诺「内容（收件人：…）」｜期限：YYYY/MM/DD HH:mm｜状态：…｜出处：mem:<eventId>`，按收件人/内容词项门槛过滤；新增 `commitmentSourceEvents` 对全部 `sourceRefs` 做非空、可验证、排除/secret/life 与范围校验（`withCommitmentItems`、`followUpTopicAnchors`、`followUpStateChanges` 的承诺与打算共用，任一来源不合格即整条不注入）；新增 `withoutUnrelatedCommitmentSources` 在点名无关人物的查询下过滤承诺原文召回；`ContextLanes.openCommitmentsBlock` 按当前用户文本与承诺问题线索过滤开放承诺块。未硬编码人名，未改 #602 ACP 路径。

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
- 正例上下文同时包含内容、绝对期限、收件人与 `mem:evt-` 出处；问题问“什么时候”时回答断言核日期/时间，已完成场景核完成语义，内容/期限/收件人/出处由上下文断言与 `recipient_stored` 覆盖。

## 测试与检查

- 根测试：`~/bin/bot-test-run bun test __tests__` → **1926 pass / 0 fail** / 274 files / 10862 expect（379.01s；基线 main 1921/0，返工新增全上下文/来源 fail-closed 负例）。
- Shell 全套：`cd shell && ~/bin/bot-test-run bun test test` → **1062 pass / 10 skip / 4 fail** / 30593 expect（347.38s；4 fail 均为既有 bwrap 环境：#348×2、#359、#277）。
- 根+shell typecheck、freeze-budget（74 areas / 102804 lines）、reachability（430 files / 16 api-only）、test-timing、leak:check、build 全绿。
- #602 兼容对照：将本分支两份源码 diff 应用于 `feat/602-acp-memory-readonly` @ `625ede39` 临时工作树，`shell/test/acp-memory.unit.test.ts` + `__tests__/agent-recall-readonly.unit.test.ts` → **8 pass / 0 fail**。

## 残留

- 未重跑 100 天完整长测；修复后真模型指标为 5 正 3 负定向探针（单次样本，token/延迟受模型路由波动）。
- 历史库中小于本次修复的旧承诺行若缺 `recipient` 字段则不回填；仅新抽取/已存收件人字段的行参与收件人召回。
- 复姓、英文名、代词未扩展。
- 开放承诺块与承诺原文过滤以当前用户文本中的点名/承诺线索为条件；当前用户文本为空（主动/系统调用）时仍展示开放承诺块；未确保非点名类型的间接指代完全隔离。
