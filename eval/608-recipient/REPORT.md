# Cog #608 承诺收件人召回：三字人名与承诺行上下文

日期：2026-12-26
分支：`feat/608-commitment-recipient-recall`（从 `main` `a70e2007` 单独开）
基线：`main` `a70e2007955cef6e56d127b156c465809c66dd52`

## 复现与定位

- 原 100 天长测（2026-12-19/20）live 探针 61/66（92.4%），P58 真实未命中：答对内容/期限、漏「方老师」；全轮平均 token 15384.2（prompt 14880.3 / completion 503.9），平均延迟 12244.1ms。
- 当前 `main` 已含 8e195c4c/c1acac61/743be700/df79900f 的收件人字段持久化与渲染；按本票验收复测发现剩余缺口：
  1. 抽取：`PERSON_NAME` 只吃姓后 1 个汉字，三字人名被截成两字（陈思远→陈思、林晓梅→林晓）。
  2. 注入：特定承诺问答只召回原始消息，不注入承诺行；已完成承诺缺绝对期限，开放承诺在会话尾部被排除时缺出处；跨收件人/同名非承诺问题没有在承诺召回层过滤。
- 修复：`CommitmentRecognition.ts` 支持姓后 1-2 字并带动作/边界前瞻，新增 `namedPeopleInText`；`AgentRecallEngine.ts` 为匹配的承诺生成召回项：`承诺「内容（收件人：…）」｜期限：YYYY/MM/DD HH:mm｜状态：…｜出处：mem:<eventId>`，校验 `sourceEvent` 范围与安全标记，按收件人/内容词项门槛过滤，显式其他收件人及同名非承诺问题不注入；`followUpStateChanges` 同步带期限与出处。未硬编码人名，未改 #602 ACP 路径。

## 定向真模型探针（`eval/608-recipient/probe.ts`）

模型：`auto/deepseek-v4.1-flash`（本地 `http://127.0.0.1:3425/v1`），每场景隔离临时数据目录，端到端 `CompanionShell.submit`。

| 场景 | 基线 main | 修复后 | 修复后耗时(ms) | 修复后 prompt/completion tokens |
|---|---|---|---|---|
| 方老师·已完成承诺（P58 原结构） | FAIL（缺绝对期限） | PASS | 15817 | 26758 / 2288 |
| 方老师·开放承诺 | FAIL（缺出处） | PASS | 8113 | 12925 / 926 |
| 陈思远·三字人名（我方承诺） | FAIL（存成陈思） | PASS | 5974 | 12919 / 816 |
| 林晓梅·三字人名（第三方承诺） | FAIL（存成林晓） | PASS | 9038 | 19628 / 661 |
| 外婆·亲属称谓 | FAIL（缺绝对期限/出处） | PASS | 6336 | 12929 / 596 |
| 王医生·不同收件人负例 | PASS | PASS | 9142 | 26249 / 875 |
| 方老师·非承诺同名负例 | PASS | PASS | 9810 | 32646 / 856 |
| 方老师·生日同名负例 | PASS | PASS | 9259 | 19380 / 923 |

- 精度：基线 3/8（正例 0/5，负例 3/3）→ 修复后 8/8（正例 5/5，负例 3/3）。
- 正例平均：prompt tokens 18331 → 17032，completion 1020 → 1057；查询轮延迟均值 1908ms → 2496ms；总耗时均值 7772ms → 9056ms（单次样本，模型路由/工具轮次波动明显，不作为性能回归结论）。
- 正例上下文同时包含内容、绝对期限、收件人与 `mem:evt-` 出处；负例无 `commitment_match` 承诺召回项且回答未错配/未编造。

## 测试与检查

- 根测试：`~/bin/bot-test-run bun test __tests__` → **1924 pass / 0 fail** / 274 files / 10821 expect（381.39s；基线 main 1921/0，新增 3 条 `__tests__/commitment-recipient-recall.unit.test.ts`）。
- Shell 全套：`cd shell && ~/bin/bot-test-run bun test test` → **1061 pass / 10 skip / 4 fail** / 30087 expect（340.26s；4 fail 均为既有 bwrap 环境：#348×2、#359、#277）。
- 根+shell typecheck、budget-check、reachability、test-timing、leak:check、build 全绿。
- #602 兼容对照：将本分支两份源码 diff 应用于 `feat/602-acp-memory-readonly` @ `625ede39` 临时工作树，`shell/test/acp-memory.unit.test.ts` + `__tests__/agent-recall-readonly.unit.test.ts` → **8 pass / 0 fail**。

## 残留

- 未重跑 100 天完整长测；修复后真模型指标为 5 正 3 负定向探针（单轮样本，token/延迟受模型路由波动）。
- 历史库中小于本次修复的旧承诺行若缺 `recipient` 字段则不回填；仅新抽取/已存收件人字段的行参与收件人召回。
- 复姓、英文名、代词未扩展；带真实开放承诺时「生日」类同名问题仍可能从既有 `<open-commitments>` 块看到该承诺（本票只保证不额外注入承诺匹配项）。
