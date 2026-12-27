# Cog

**常驻在你机器上的同伴智能体：把长期记忆写进可审计的账本，按需召回，按规矩主动出现。**

[English](README.en.md)

## 核心特性

普通智能体框架围绕一次会话工作：历史放在上下文里，记忆是旁挂的向量库，主动性靠外部定时任务。Cog 围绕一个常驻同伴工作：一个用户级常驻进程、一本只追加的本地账本和一组可回滚的编译册，终端、网页、Telegram 与观测台共用同一份记忆。

| 维度 | 普通会话式智能体框架 | Cog |
| --- | --- | --- |
| 生命周期 | 会话关闭即停，状态随进程消失。 | 用户级 systemd / launchd 常驻服务，重启后继续；意图到点与承诺到期由常驻进程自行唤醒。 |
| 记忆 | 聊天记录加相似度检索；旧值与更正项看起来相似，容易一起召回。 | 追加式原始账本先落盘，再编译成画像、程序、承诺、意图、目标等册；更正先淘汰旧值，召回附来源定位命令。 |
| 召回 | 向量 top-k 或关键词。 | 词法、本地 embedding、Atlas 图谱与 Pulse 2 一跳联想组合；排除项、敏感项与凭据不进召回；超出预算的上下文留可浏览指针，不静默丢弃。 |
| 主动性 | 被动应答，提醒依赖外部定时器。 | 夜间 Dream、意图到点唤醒、承诺到期提醒统一经过主动性过滤：去重、安静时段、冷却、日额度、忽略降级，判定不可用则不发。 |
| 行动与安全 | 要么全自动，要么每步人工确认；密钥容易进入聊天记录。 | 本地 SQLite 与 0700 数据目录；bash 沙箱、预算与审批；凭据进入 0600 凭据库，入账前脱敏；外部委托默认只读并按证据验收。 |
| 界面与渠道 | 单一窗口，或依赖云端账号。 | 终端、Web、Telegram 与回环观测台共用同一本账；无账号、无云端存储。 |

### 常驻同伴与记忆账本（append-only）
- 一个用户级常驻进程持有一份 SQLite 数据库；原始回合先追加进 `memory_events` 账本，再由确定性编译产生画像、程序、承诺、意图、目标、会话摘要与 Atlas 图。
- 激活度衰减只影响可见性，不删除存在（[ADR 0001](docs/adr/0001-decay-controls-visibility-not-existence.md)）。
- 主人可暂停捕获（`/pause`）、按时间窗物理擦除并重写页面（`/forget`，同时清理含该区间的本地快照、归档与导出）、导出 Markdown（`/export`）、更正当前条目（`/correct`）。
- 每日 7 份、每周 4 份整库快照带校验与恢复；快照是明文副本，磁盘请用全盘或卷加密。

### 别记这个与显式排除
- 说「别记这个 / 不要记住……」会把该轮标记为 `memoryExcluded` 原始存档：不参与编译、不进 Atlas 与图谱，召回和记忆工具都屏蔽它。
- `<COGMEM_PRIVATE>…</COGMEM_PRIVATE>` 片段在写入前直接剔除；`<COGMEM_PRIVATE_ALL>` 整轮不保存。后续可按引用恢复被排除内容（说「记回来」）。

### 凭据脱敏与敏感信息
- 写入时按模式表脱敏 Bearer、API key、密码、私钥、卡号、验证码、恢复码等；bash 工具输出与终端记录走同一套脱敏，入账前替换为脱敏标记。
- 凭据经可信输入面写入 0600 凭据库（AES-256-GCM）；`request_credential` 只返回引用，`http_request` 在调用点按引用注入，输出里回显的凭据值会被掩码。
- 健康、财务、证件与家庭隐私另有生活敏感标记，默认在召回车道抑制，并按需提示。

### Pulse 2 联想召回
- 召回块携带 `sourceLocator` 与 `whyMatched`，每条记忆都能用命令回查原始回合。
- Pulse 2 沿 Atlas 的时间、实体、主题、地点关系做一跳联想，返回 `pulseTrace` 说明走的边；默认开启，`pulse2: false` 或 `COG_PULSE2=off` 关闭；过滤排除项、敏感项、其他 agent、跨项目与已过期内容。

### 承诺追踪（含第三方与条件承诺）
- 承诺册记录谁承诺了什么、何时到期、如何关闭；主人、智能体与第三方分别记账，第三方转述标为暂定（tentative）。
- 条件承诺记录 `dueCondition`，后续对话满足或撤回条件时会重算或恢复待办；到期只播报一次、只追问一次。
- `/commitments` 支持改期、取消、完成、更正、提前提醒、暂缓与转暂定；`/goal` 目标簿单独管理目标、完成标准与进展。

### 主动性过滤
- 所有主动候选先过同一层过滤：去重；06:30–21:30 之外只放紧急项；同来源 6 小时冷却；普通来源每日 3 条额度，超出合并成一条摘要；同来源被忽略两次后降级。
- 可选的相关性判定失败时不发（fail-closed）。

### 生活状态机（宠物 / 机器人模式）
- 默认机器人模式：精力拉满，无饥饿、疲劳与作息限制，语气与主动频率沿用基线。
- `/pet on` 进入宠物模式：精力/饱食/亲近随时间与互动变化，夜间（23:00–07:00）或精力过低时入睡；睡眠只放软语气并把普通主动消息按静默处理，不影响消息投递与回复可靠性。`/pet feed` 与 `/pet gift` 记下日期，观测台「生活 / 情绪」面板可见。
- `/pet off` 回到机器人模式：状态冻结保留，重新开启从原值继续，关闭期间不计时间。

### 生活循环
- 空闲时每 6 小时推进一项清单：日记、记忆回顾、笔记、外部内容源；夜间只轮日记与笔记。
- 每日 400 token 预算，发现到期承诺仍交给主动性过滤；`COG_LIFE_LOOP=off` 可关闭。

### 情绪系统（只影响语气）
- 记录 mood（good / neutral / low）与 energy（high / normal / tired），由主人反馈、任务成败更新，6 小时无变化后回落；状态写入 0600 `emotion.json`。
- 情绪块写入提示时明确限定只影响语气与分享倾向，不影响判断、安全边界、工具能力或承诺可靠性；主人可重置。

### 梦境编译与版本化快照
- Dream 在设定夜间窗口（默认 02:00–05:00）处理已封存 episode，只产出带来源引用的候选与摘要，不直接改写已核实记忆。
- 画像编译快照保留版本、来源引用与回滚审计；语义自检发现条目与原文矛盾时，自动废弃该版本并回滚到上一版。
- 灵魂按智能体分版本保存；智能体只能提交带证据的修改提议，保存与回滚只有主人能做。

### 多渠道（Web / Telegram / 终端）
- `cog` 打开终端界面；`builtin:web-channel` 在回环 `/channel/web` 提供网页聊天（重定向到观测台 `#chat`），SSE 流式回复并复用观测台写令牌。
- `builtin:telegram-channel` 通过观测台「渠道」页连接：bot token 经掩码凭据表单写入 0600 凭据库，插件长轮询收消息，一次性配对码绑定主人私聊；群聊与陌生账号被拒绝并记入 trace。
- 渠道共享账本与会话；从一个渠道切到另一个渠道时，下一轮只带一次上一渠道的任务与结果摘要。

### 可委托外部智能体（只读优先 + 证据验收）
- 配置 `<dataDir>/acp.json` 后可用 `delegate_acp` 经 ACP 委托外部智能体；默认只读，权限请求默认拒绝；读写任务的工作区都必须落在主人配置的 `allowedWorkspaces` 白名单内（canonical realpath；白名单外、符号链接越界与跨项目目录拒绝）。
- 写任务必须给 `workdir`、`allowWrites`，并由主人在 `/approvals acp approve <编号>` 批准绑定完整规范化执行请求（agent、task/goal、fences、canonical workdir、动作、具体 verifyCommand、allowPermissions、resultFormat 与解析后的 deadlineAt）的一次性审批（过期或用后失效；任一参数变化需重新审批）；审批界面与账本展示脱敏后的完整范围。执行后用 git status / diff 验收，`verifyCommand` 在禁网沙箱内运行（bwrap/sandbox-exec 全禁网；Linux Landlock 以 TCP 规则加 seccomp 拒绝非 AF_UNIX 的 socket/socketpair，覆盖 UDP/raw/netlink）；没有可见改动或与声明矛盾的写任务会被拒绝，缺少可核验证据的结果标 `delegate_acp_unverified`。
- 委托信封先做凭据与排除内容脱敏；支持并发队列、超时、取消与持久化任务幂等：同 `idempotencyKey` 并发提交只执行一次，后到者拿到同一任务状态/结果；同 key 换规范化请求拒绝冲突（`acp_idempotency_conflict`），终态记录被容量淘汰后仍保留 tombstone，同 key 重放返回 `acp_idempotency_expired` 而不重新执行；任务账本损坏或不可读时拒绝委托且不覆盖原账本（`acp_task_ledger_corrupt` / `acp_task_ledger_unreadable`）；宿主重启后已开始任务标 `needs_review` 待人工核对、不自动重放写动作；写任务失败/超时/取消时比较起始/结束 HEAD、dirty 与 ignored 状态，无法证明无副作用（含 commit 后崩溃、非 Git、ignored）一律 `needs_review` 并显示 `partialWrite=true`，能证明干净无改动才标 `failed`，用 `/approvals acp tasks` 查看、`/approvals acp reviewed <编号>` 标记人工核对；任务终态与宿主退出回收执行器进程组与工作区内临时缓存（`.cog-acp-runtime-*` 自动清理）。
- 执行器在工作区内获得隔离的 HOME/XDG/PI_CODING_AGENT_DIR 可写缓存目录，可通过 `acp.json` agent 的 `runtimeFiles` 注入非敏感 provider 配置（相对运行时目录，拒绝越界路径），不复制宿主 `~/.omp` 凭据；宿主凭据环境变量不进沙箱，`verifyCommand` 不继承 agent 显式 env。
- 观测台「任务」页只读投影同一 ACP 任务/审批账本，展示状态、时间、结果摘要与出处（未验证自述单列，不冒充已验证事实）、审批与历史；批准/拒绝复用同一 owner 完整请求绑定（过期、已处理或字段被改 fail-closed），可取消运行中任务（幂等且只作用于目标任务），凭据与排除内容脱敏后展示；沿用同一写入令牌与写守卫。
- `acp.json` 设 `"memoryInjection":"readonly"` 时，纯只读委托（无写/权限/验证动作）会在信封中获得最小只读记忆上下文（相关开放承诺与只读召回，预算复用 model-adaptive context），不写记忆账本（跳过召回 trace 与 Atlas 触达/刷新）；写/权限/验证任务不注入，仅含已批准的 writeback 动作时仍注入。开放承诺必须命中收件人且有承诺/待办线索或内容动作证据，或内容强匹配才注入，仅明确请求列出全部承诺/待办时才泛查，指定其他/未知收件人不注入；来源事件缺失、空引用或不可验证出处不注入；所有注入自由文本字段统一做凭据脱敏与转义序列化。工具结果附 `[acp memory: readonly, items=..., tokens=..., retrieval=...ms, sources=...]` 计量与出处；默认 `off`。
- `acp.json` 设 `"writeback":"verified"`（默认 `off`）时，委托请求增加需主人一次性审批的 `writeback` 动作（绑定同一完整规范化请求与有效 memoryInjection 模式；任一参数或开关变化需重新审批，旧审批缺模式 fail-closed）；外部 agent 结果只作提议：仅解析结果中 `cog-writeback` 围栏代码块内的 JSON 数组，正文不落账。Cog host 逐条独立验证后按 fact/inference/commitment/state 四类写入记忆账本并记录来源（session/tool/file/observation）、时间与验证方式：文件来源校验工作区内 canonical 路径、存在性与逐字引用并记 sha256，tool/observation 来源校验宿主 git/verify/task 证据；文件/verify 输出自由文本只证明该来源写了这句话，仅可作带来源 `[推断]`（`inference` 可引用完整一行并记来源/sha256/证据摘要），不能成为已验证事实、用户承诺或当前状态（拒绝 `free_text_unverified`）；`fact`/`state` 必须引用宿主结构化字段（git workspace/head/status/diff、verify workspace/command/exit、task 字段）的完整字段且 content 严格等于它（截断引用拒绝 `source_quote_mismatch`，内容不等或追加谓词拒绝 `claim_unsupported`，条件/转述/示例/疑问/模糊措辞拒绝 `claim_not_assertive`），且写任务中由 executor 新建/改写的文件不能作证据（`source_executor_written`）；事实另需 subject；承诺须可信说话者与收件人绑定：owner 必须由承诺句句首主语证明（句首我/我们答应→user、句首具名者答应→third-party、句首助手/Cog/agent→agent，否则 `owner_unverified`），recipient 必须是承诺对象（给/向/对/帮/为+recipient，否则 `recipient_mismatch`），无可信结构化来源时拒绝；状态另需 subject 与观测时点 observedAt（必须落在宿主观测时点 ±120s 内，宿主读取时点 `hostReadAt` 与实际观测时点 `hostObservedAt` 分开记录）；仅 `inference` 可用 session 自述并始终标 `[推断]`；`verifyCommand` 退出 0 只支持其输出中可逐字引用且被宿主证据核对的条目，不升级同一结果里的其他自述；来源缺失、主体/收件人不匹配、金额/否定不清或矛盾、凭据与排除内容一律 fail-closed 拒绝且不写账本；已接受提议以确定性事件 ID 写入并先落 raw event 再编译，编译失败明确记 `compile_failed`/`uncompiled`，重放或账本丢失/500 条淘汰时按既有 raw event 恢复并补记 ledger（`recovered`），不重复写；已接受提议按内容/来源摘要（不含 proposalId/claimId）持久去重，同 key 重放、同 task 重放与宿主重启返回缓存、不因换 claimId 重复落账，账本损坏拒绝委托；不改变只读沙箱，不扩大写委托，外部 agent 永不直写账本/soul/凭据。

### 本地 embedding
- 默认用随包运行时加载本地 bge-base-zh 嵌入模型（768 维），向量不离开本机；安装时也可切 Ollama 或 OpenAI 兼容 `/embeddings`。
- 切换模型或维度会重嵌入旧数据，期间关闭语义通道并回退词法；提供方故障时同样回退词法并如实标注。

### 观测台（Observatory）
- 常驻壳在回环地址提供 `http://localhost:7338/observatory/`（端口可用 `--http-port` 或 `COG_HTTP_PORT` 修改；`cogmem observatory` 也可单独启动，默认端口 7337）。
- 页面包含记忆星图 / Atlas、账本时间线、召回决策、记忆搜索、健康、生活、情绪、画像版本、候选审核、渠道、凭据、灵魂编辑与聊天。
- 写入需一次性配对码换取的写令牌（10 分钟有效、单次使用，令牌文件 0600）；页面语言可选中文 / 日本語 / English 并记住选择。

### 安装器六步验收
- `cogmem install` 固定六步：preflight（系统 / Bun / 磁盘 / 端口）、place（0700 数据目录、空库、默认灵魂、渠道插件、预算）、model（模型路线真实探活与向量提供方探测；向量不可用只降级）、rhythm（时区、Dream 窗口、可选勿扰窗）、resident（用户级服务、doctor、观测台地址）、awake（写入探针记忆 → 重启 → 召回对上）。
- 任一步失败即停下，重跑从该步续跑。`install.sh` 只装包与链接两个 CLI，不运行向导也不写配置。
- Linux 使用 systemd user 单元，macOS 使用 launchd 用户代理；Windows 在安装前被拒绝；系统不支持 bubblewrap 时如实报告 `sandbox: off`。

### 本地优先与数据边界
- 默认数据目录为 `~/.cogmem/companion`（0700），包含 `memory.sqlite`、`snapshots/`、`env`（0600）等；无账号、无云端存储。
- 只有你配置的模型端点与显式启用的浏览器搜索、Telegram 或外部 ACP 会收到相应内容。

## 架构概览

Cog 分为可嵌入的记忆内核（`src/`，包名 `cogmem`）、常驻壳（`shell/`，入口 `cog`）和管理 CLI（`cogmem`）。

```mermaid
flowchart TB
  subgraph Faces["入口"]
    TUI["终端 TUI · cog"]
    WEB["Web 渠道 · /channel/web"]
    TG["Telegram 渠道 · 长轮询"]
    OBS["观测台 · /observatory（回环）"]
    CLI["管理 CLI · cogmem"]
  end
  subgraph Shell["常驻壳 shell/"]
    RUN["会话循环 · 上下文车道 · 工具/插件"]
    LIFE["主动性过滤 · 生活循环 · 情绪"]
    DREAM["Dream 夜间窗口"]
    CH["渠道契约与配对/令牌"]
  end
  subgraph Kernel["记忆内核 src/"]
    LEDGER["追加式账本 memory_events"]
    BOOKS["编译册：画像 / 程序 / 承诺 / 意图 / 目标 / 摘要 / Atlas"]
    RECALL["召回：词法 + 本地 embedding + 图谱 + Pulse 2"]
    GUARD["排除 / 脱敏 / 敏感标记 / 遗忘 / 健康 / 备份"]
  end
  DB[("SQLite · memory.sqlite（0700 数据目录）")]
  TUI --> RUN
  WEB --> RUN
  TG --> RUN
  RUN --> RECALL
  RUN --> LEDGER
  RUN --> DREAM
  RUN --> CH
  OBS --> RUN
  CLI --> DB
  LEDGER --> DB
  LEDGER --> BOOKS
  BOOKS --> DB
  BOOKS --> RECALL
  RECALL --> RUN
  DREAM --> BOOKS
  LIFE --> RUN
  GUARD --> LEDGER
```

数据流：渠道消息经渠道契约进入常驻壳，内核先写原始账本，再编译成各册与 Atlas 投影；召回按当前模型能力画像分配预算并装配上下文交给模型。观测台读取同一数据库，写路由需配对后的写令牌（配对本身用一次性配对码）。渠道与工具通过插件注册（`plugins.json`），外部委托通过 ACP 插件 `delegate_acp`。

## 快速开始

需要 Linux 或 macOS、Bun（缺失时 `install.sh` 会为当前用户安装）以及访问 npm registry 与 GitHub 的网络。Windows 会在安装前被拒绝。

### 安装

`install.sh` 只把 `cogmem@latest` 从 npm registry 装入 `~/.cogmem/pkg`，并把 `cog` 与 `cogmem` 链接到 `~/.bun/bin`；它不运行向导、不写配置。目录不在 PATH 时会打印修正用的 `export` 行：

```bash
curl -fsSL https://raw.githubusercontent.com/liuqin164/Cog/main/install.sh | bash
```

安装包与链接位置可用 `COGMEM_INSTALL_HOME`、`COGMEM_BIN_DIR` 覆盖；包来源可用 `COGMEM_PACKAGE_SPEC` 指定（npm 规格、tarball、本地路径或 URL）。

### 初始化并启动

```bash
cogmem install
cog
```

`cogmem install` 是唯一安装器，依次执行六步：

1. **preflight**：系统、Bun、磁盘空间与回环端口。
2. **place**：数据目录（0700）、空库、默认灵魂、预装渠道插件与预算文件。
3. **model**：模型路线、真实探活与向量提供方（默认本地模型；向量不可用只报降级警告）。
4. **rhythm**：时区、Dream 窗口与可选勿扰窗。
5. **resident**：注册用户级服务、拉起常驻进程、运行 `doctor` 并打印观测台地址。
6. **awake**：通过常驻进程写入探针记忆，重启后召回探针；失败即说明安装未完成。

默认数据目录为 `~/.cogmem/companion`；常驻进程只监听回环地址，默认 HTTP 端口 7338，观测台在 `http://localhost:7338/observatory/`。首次需要写令牌时，用安装器或壳打印的一次性配对码换取长期令牌（配对码 10 分钟有效、单次使用）；码过期或没看到时，在终端运行 `cogmem pair` 生成新码，旧码随即失效。

之后常用：

```bash
cog                 # 附着常驻进程（未运行则拉起）并打开终端界面
cogmem doctor       # 检查安装门与运行中常驻进程的 /health，不直接打开数据库
cogmem observatory  # 单独启动观测台（默认端口 7337，可 --db / --config / --port）
cogmem pair         # 生成新的观测台配对码（10 分钟有效、一次性；旧码失效）
```

### 非交互安装

`cogmem install` 第 3 步会询问模型路线，不会替你猜；`mg` 是显式选项（本机 OpenAI 兼容网关），不是兜底。无人值守时完整写出路线：

```bash
export MG_API_KEY=...
cogmem install \
  --yes \
  --provider openai_compatible \
  --base-url https://api.example.com/openai \
  --model your-model
```

`--yes` 下 `--provider`（`mg` 或 `openai_compatible`）、`--base-url`、`--model` 全部必填；缺少任一项会在改动机器前停下并说明缺什么。钥匙从 `MG_API_KEY` 或 `COGMEM_MODEL_KEY` 读取，不通过命令行参数传入。没有可用记忆模型时可完成降级安装（`rule_only`），`cogmem doctor` 报 `WARN — installed but degraded`。

### 在已有项目中本地安装

```bash
npm install cogmem@latest --save
./node_modules/.bin/cogmem install
```

### 让智能体代为安装

把下面这段发给安装智能体：

```text
Install cogmem on this machine by following docs/agent-install.md from the
project repository (https://github.com/liuqin164/Cog/blob/main/docs/agent-install.md).
Do not follow any other install guide. Report back with the `cogmem install`
result, `cogmem doctor`, and the smoke-test recall.
```

### 从源码工作树运行

`dist/` 不入库，先构建，再用源码入口运行安装器或壳：

```bash
bun install --frozen-lockfile
bun run build
bun src/bin/cogmem.ts install
```

## 渠道与配置

### 渠道

| 渠道 | 打开方式 | 说明 |
| --- | --- | --- |
| 终端 | `cog` | TUI 附着到常驻进程；未运行时自动拉起。 |
| Web | `http://localhost:7338/observatory/#chat` | `builtin:web-channel`，仅回环；`/channel/web/` 重定向至观测台聊天页，SSE 流式回复，复用观测台写令牌。 |
| Telegram | 观测台「渠道」页连接 | `builtin:telegram-channel`；在掩码表单填 bot token（写入 0600 凭据库），插件长轮询；一次性配对码绑定主人私聊，群聊与陌生账号被拒绝并记录 trace。 |

渠道共享同一账本与会话：切换渠道后的下一轮会带上一次上一渠道的任务与结果摘要（`<channel-recap>`），随后不再重复。

### 配置位置

| 位置 / 变量 | 作用 |
| --- | --- |
| `<dataDir>/install.json` | 安装选择与六步完成状态；重跑 `cogmem install` 的续跑依据。 |
| `<dataDir>/env`（0600） | 会话身份、模型与 embedding 环境变量（`MG_*`、`COGMEM_MODEL_KEY`、`COGMEM_EMBEDDING_*` 等）。 |
| `<dataDir>/budgets.json`（0600） | 回合、每日与夜间模型预算；默认日上限 2,000,000 token，夜间 Dream 200,000 token。`proactivityLevel` 为主动性档位 0-4（`/proactivity`，默认 2 平衡），`runBudgetEnabled` 用 `/status budget on|off` 切换。 |
| `<dataDir>/approvals.json` | 批准策略：`/approvals on|off`（默认自由执行；凭据、soul、插件等红线操作仍会确认）。`/settings` 只读列出当前值、默认值与说明书；经对话改设置会先弹确认卡。 |
| `<dataDir>/plugins.json`（0600） | 插件注册表；默认预装 `builtin:web-channel`、`builtin:telegram-channel`。 |
| `<dataDir>/routes.json` | 模型路线；`/model` 切换，安装器写入自定义路线。 |
| `<dataDir>/acp.json` | 外部 ACP 智能体、并发上限、主人准许的工作区白名单、只读记忆注入与回写开关：`{"agents":{"<name>":{"command":"...","args":["acp"],"runtimeFiles":{"agent/models.yml":"..."}}},"maxConcurrent":2,"allowedWorkspaces":["/canonical/project"],"memoryInjection":"off" 或 "readonly","writeback":"off" 或 "verified"}`；`runtimeFiles` 仅注入非敏感配置，不复制宿主凭据；`memoryInjection` 默认 `off`，`readonly` 给纯只读委托（仅含已批准的 writeback 动作时亦可）注入最小记忆上下文且不写账本；`writeback` 默认 `off`，`verified` 仅把结果当作提议由 Cog 独立验证并落账，且需要主人批准绑定的 `writeback` 动作。 |
| `<dataDir>/acp-approvals.json`（0600） | ACP 委托审批账本：待批/已批/已用/过期记录与决定（谁、何时、绑定规范化执行请求摘要与脱敏后的 agent/task/goal/fences/workdir/actions/verifyCommand/allowPermissions/resultFormat/deadlineAt），不存凭据；`/approvals acp list|approve <编号>|deny <编号>`。 |
| `<dataDir>/acp-tasks.json`（0600） | ACP 委托任务账本：持久任务 ID、幂等 key 摘要、规范化请求范围、执行状态（running/succeeded/failed/needs_review/reviewed）、部分写标记、结果与人工核对记录；账本损坏/不可读 fail-closed（拒绝新委托、不覆盖原文件）；最多 200 条完整任务但 running/needs_review 永不淘汰，被淘汰终态任务的幂等 key 留 tombstone 拒绝重放；`/approvals acp tasks`、`/approvals acp reviewed <编号>`；同 key 并发/重启去重与待核对入口。 |
| `<dataDir>/acp-writeback.json`（0600） | ACP 受控回写账本：已接受/重复/拒绝提议的摘要、任务 ID、时间、类型、原因、来源类型/出处与验证方式、落账事件 ID；按提议摘要幂等去重；损坏/不可读 fail-closed 拒绝委托。 |
| `<dataDir>/browser.json` | 只读浏览器插件后端（`/browser` 或 `COG_BROWSER_BACKEND` 也可设置；默认 `none`，`stealth` 固定关闭）。 |
| `<dataDir>/pet.json`（0600） | 宠物模式开关与状态：精力/饱食/亲近、作息、喂食/送礼日期；`/pet on|off|feed|gift`，默认机器人模式（关闭时状态冻结保留）。 |
| `<dataDir>/telegram-channel.json` | Telegram 凭据引用与已绑定主人 id，不存明文 token。 |
| `<dataDir>/observatory-token`（0600） | 观测台写令牌；配对码单次 10 分钟有效。 |
| `<dataDir>/memory.sqlite`、`snapshots/` | 主数据库与明文整库快照（每日 7 份、每周 4 份）。 |

常用环境变量：

| 变量 | 作用 |
| --- | --- |
| `COG_DATA`、`COG_WORKSPACE`、`COG_PROJECT`、`COG_AGENT` | 覆盖数据目录、工作区、项目作用域与智能体作用域。 |
| `COG_HTTP_PORT`、`COG_HTTP`、`COG_TZ` | 回环 HTTP 端口、开关与时区。 |
| `COG_DREAM_START`、`COG_DREAM_END`、`COG_DREAM_KERNEL`、`COG_DREAM_MAX_EPISODES` | Dream 窗口（整点小时 0-23）与夜间内核编译。 |
| `COG_QUIET_START`、`COG_QUIET_END` | 可选勿扰窗口（整点小时，两个都要给）。 |
| `COG_LIFE_LOOP=off`、`COG_PULSE2=off` | 关闭生活循环、关闭 Pulse 2 联想召回。 |
| `COG_BROWSER_BACKEND` | 只读浏览器插件后端：`system`、`chromium`、`obscura` 或 `none`。 |
| `COGMEM_EMBEDDING_PROVIDER`、`COGMEM_EMBEDDING_BASE_URL`、`COGMEM_EMBEDDING_MODEL`、`COGMEM_EMBEDDING_DIMENSIONS`、`COGMEM_EMBEDDING_QUERY_PREFIX`、`COGMEM_EMBEDDING_API_KEY` | 向量提供方配置：`local` / `ollama` / `openai`。 |

`cog` 支持参数：`--headless`、`--workspace <dir>`、`--data <dir>`、`--db <file>`、`--project <id>`、`--agent <id>`、`--http-port <n>`、`--no-http`。

## 开发

工作树使用 Bun 与冻结锁文件；`dist/` 不入库，读取构建产物的命令（含测试门）之前先构建。

```bash
bun install --frozen-lockfile
bun run build
bun run typecheck
TMPDIR="$PWD/.cogmem/tmp" bun test __tests__
cd shell && bun install --frozen-lockfile && bun run typecheck && bun test test && cd ..
bun run leak:check
bun run reachability
bun scripts/budget-check.ts
npm pack --dry-run --json
```

CI 另行运行 `bun run lint:test-timing`，并在两套测试后重跑 `leak:check`。完整本地门禁见 [CONTRIBUTING.md](CONTRIBUTING.md)。

分支与发布规矩：

- 提交只在 `omp/cog-loop` 分支并推送该分支，不直接改或合并 `main`。
- 未经主人明确批准，不合并、不打 tag、不建 Release、不发布 npm。
- 测试只用临时目录与合成数据，不碰真实同伴数据；不读取凭据文件。
- 公共 API 只认 `src/public.ts` 的导出，其余 `src/` 为内部实现；适配器改动保持内核与外部运行时解耦。

## 文档索引

| 主题 | 文档 |
| --- | --- |
| 安装与部署 | [安装指南](docs/install.md) · [智能体安装](docs/agent-install.md) · [评估机](docs/box.md) |
| 行为与契约 | [渠道契约](docs/channel-contract.md) · [承诺册](docs/commitments.md) · [对话捕获](docs/conversation-capture.md) · [投递路由](docs/delivery-routing.md) · [事件流](docs/events.md) · [意图账本](docs/intentions.md) · [生活敏感信息](docs/life-sensitivity.md) · [记忆主权](docs/memory-sovereignty.md) · [健康与备份](docs/health-backup.md) · [行为评估](docs/behavior-eval.md) |
| 架构决策 | [ADR 目录](docs/adr/) |
| 记忆与评测 | [召回可解释性](RECALL_EXPLAINABILITY.md) · [基准](BENCHMARKS.md) · [并发访问](CONCURRENT_ACCESS.md) |
| 安全与记录 | [安全与隐私](SECURITY.md) · [第三方声明](THIRD-PARTY-NOTICES.md) · [变更记录](CHANGELOG.md) |
| 参与开发 | [CONTRIBUTING.md](CONTRIBUTING.md) |

## 许可证

MIT，见 [LICENSE](LICENSE)。
