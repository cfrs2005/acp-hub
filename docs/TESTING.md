# 测试记录

测试包括真实 agent 调用及不消耗模型额度的配置校验。第 2–4 节保留首版三家 agent 的历史结果；第 6 节起记录本次 WorkBuddy 与本地 Codex MCP 验证，不能据此声称本次重跑了所有 agent。任务使用系统临时目录作为 `cwd`，避免改动仓库。

## 1. 五个验证脚本

| 脚本 | 经过 MCP 吗 | 测什么 | 判定 |
|---|---|---|---|
| `scripts/smoke.mjs [--agent id]` | 否，直接用 `acp-client.mjs` | a. 回指定短语 PONG；b. 读临时目录里随机生成的 `secret.txt` 并回出内容；c.（opencode / workbuddy）两轮续聊，第二轮答出第一轮让它记住的词 | a/c 看回复；b 要求回复含随机 token **且**至少 1 次工具调用，证明真读了文件 |
| `scripts/mcp-check.mjs [--agent id]` | 是，起 `server.mjs` 当 MCP 子进程 | tools/list 有四个工具；list_agents 所选 agent 可执行文件存在；run_task 回 PONG；reply_task 同会话答出上一轮；close_task 后 openHandles=0 | 全部 PASS |
| `scripts/model-check.mjs [--only id]` | 是 | 正例：`config.model` 指定模型后回显一致且模型真回答；负例：非法 model、拼错的 configId、三家各传 `mode` 都必须在发 prompt 前报错 | 正例看 `config.model` 与回复；负例看 `isError` 与报错内容 |
| `scripts/write-check.mjs [--only id]` | 是 | 不传 `permission`（默认 allow）时 run_task 真写出 `hello.txt`；reply_task 续聊真写出 `hello2.txt`；传 `reject` 时 `no.txt` 不存在且至少 1 次权限请求被拒 | 直接检查磁盘上的文件 |
| `scripts/config-check.mjs [--only id] [--offline]` | 是，用临时配置 `ACP_HUB_CONFIG` | 非法配置（含默认 agent 和启动策略）+ 不存在的配置文件都让服务启动即失败；`defaultPermission: "reject"` 时工具 schema 默认值变 reject、run_task 不传 permission 写不出文件；`runsDir: null` 时 transcript 为 null；配置里新增的 agent 出现在 list_agents 且可执行文件缺失时报错 | `--offline` 只跑不耗模型额度的部分 |

`model-check` 里的模型 id 是作者账号可用的，换账号要改脚本里的 `POSITIVE` 列表。`write-check` 要求生效配置的 `defaultPermission` 是 `allow`，否则直接退出（reject 默认值由 `config-check` 覆盖）。

`smoke`、`model-check`、`write-check`、`config-check` 遍历 agent 真跑时，`list_agents` 报 `available=false`（本机没装该 agent 的可执行文件或前置程序）的 agent 打印 `SKIP  <id>: runtime not installed (...)`，不计入 PASS/FAIL，汇总行附 `N SKIP (...)`。SKIP 不是通过；用 `--only <id>`（smoke 是 `--agent <id>`）显式点名时不跳过，缺运行时照常 FAIL。注册表 `defaultConfig` 的值在当前账号下不合法（例如账号没有该模型）时，报错会注明来源是默认配置，并提示在 `run_task` 的 `config` 里显式传合法值或在 `acp-hub.config.json` 的 `agents.<id>.defaultConfig` 覆盖；不会静默换成别的值。

## 2. 实测环境

macOS arm64，Node 22.23.2；`@agentclientprotocol/codex-acp` 2.13.0（内含 `@openai/codex` 0.172）、OpenCode 2.3.2、Antigravity CLI（`agy`）1.5.25，三家都已登录。

首次握手（`initialize`）回报三家都是 `protocolVersion=1`，`agentInfo` 分别为 `@agentclientprotocol/codex-acp 2.13.0`、`OpenCode 2.3.2`、`Antigravity ACP Server 1.5.25`；首次接入时从拉起进程到 PONG 回来分别用了 11.3s、6.0s、6.1s。

## 3. 2026-12-06 实测结果（配置化之前）

### smoke：7/7 PASS
codex pong / read，opencode pong / read / multi-turn，antigravity pong / read 全部通过。

### mcp-check：PASS
tools/list → `list_agents, run_task, reply_task, close_task`；三家可执行文件都在；run_task / reply_task 都回 PONG；close_task 成功；结束时 openHandles=0。

### model-check：10/10 PASS

| agent | 请求的 model | `config.model` 回显 | 耗时 |
|---|---|---|---|
| codex | `gpt-6.2-sol` | 一致 | 5.3s |
| opencode | `opencode-go/deepseek-v4.1-flash` | 一致 | 5.0s |
| opencode | `opencode-go/glm-5.3` | 一致 | 3.7s |
| antigravity | `gemini-pro-orchestrator` | 一致 | 15.0s |

负例：codex 非法 model 报错并列出合法值（含 `gpt-6.2-sol`）；拼错的 configId（`modle`）报错并列出合法 configId；三家传 `{mode: "agent-full-access"}` 都被拒；所有负例的 prompt 都没有发出去。

### write-check：10/10 PASS

| agent | 默认 allow 写 `hello.txt` | 权限请求次数 | 耗时 | reply_task 写 `hello2.txt` | 传 reject |
|---|---|---|---|---|---|
| codex | 写成 | 2 | 60.4s | 写成 | 没写出，stopReason `cancelled` |
| opencode | 写成 | 3 | 14.0s | 写成 | 没写出，stopReason `cancelled` |
| antigravity | 写成 | 1 | 11.9s | 写成 | 没写出，被拒后 `end_turn` |

另外人工验过：`timeout_sec=2` 返回 `timeout` 且 transcript 里有 `session/cancel`，同会话下一轮正常；关闭 MCP 客户端后所有子进程退出，无残留；三家并行派活（各自读文件 / 审一段有 bug 的代码）在约 15 秒墙钟内全部返回，且 `reject` 下文件未被改动。

## 4. 配置化之后的回归（2026-12-06）

改完配置化（`config.mjs`、`defaultPermission` / `runsDir` 等可配置、agent 注册表可覆盖）后，五个脚本依次重跑，进程工作目录与每个 agent 的 `cwd` 都是临时目录，没有配置文件（内置默认值）：

| 脚本 | 结果 | 墙钟 |
|---|---|---|
| smoke | 7/7 PASS（codex pong 9.7s / read 16.0s，opencode pong 7.8s / read 7.6s / multi 9.3s，antigravity pong 9.5s / read 14.1s） | 75s |
| mcp-check | PASS（openHandles=0） | 9s |
| model-check | 10/10 PASS（codex 5.0s，opencode deepseek 4.1s、glm 3.0s，antigravity 9.0s；负例全部在发 prompt 前报错） | 46s |
| write-check | 10/10 PASS（默认 allow：codex 2 次权限请求 45.7s，opencode 4 次 14.7s，antigravity 1 次 13.9s；reject 下三家都没写出） | 144s |
| config-check | 14/14 PASS | 50s |

config-check 的关键几条：
- 非法配置（拼错的键 `defaultPermision`、`defaultPermission: "yes"`、负的 `idleTimeoutSec`、agent 里拼错的 `sessionmode`、没有 `command` 的新 agent、不是 JSON）和指向不存在文件的 `ACP_HUB_CONFIG`，服务都以 exit 1 退出并打印一行指明问题。
- 临时配置 `{"defaultPermission":"reject","runsDir":null,"agents":{"fake-agent":{...}}}` 下：`run_task` / `reply_task` 的 schema 默认值都是 `reject`；`list_agents` 回报生效配置并多出 `fake-agent`（available=false，调用时报 executable not found）。
- 同一配置下 run_task **不传 permission** 让三家写文件：三家都只发 1 次 `edit` 权限请求、被以 `reject_once` 拒绝，文件都没写出；`transcript` 为 `null`。stopReason：codex / opencode `cancelled`，antigravity `end_turn`。

## 5. 已知观察

- **子 agent 会读到用户级全局指令文件而「认错身份」**：例如 opencode 读到用户的全局指令后自称主 agent。派活 prompt 里应写明它是子 agent、只做被派的事。
- **opencode 的默认模型可能是免费模型**：不传 `config.model` 时用的是 opencode 自己的默认值，质量与速度未必符合预期，建议显式指定。
- **opencode 非法 model 的报错很长**：列出 423 个合法值，约 10KB，会占掉大脑不少上下文。
- **被拒后的 stopReason 各家不同**：codex / opencode 是 `cancelled`，antigravity 是 `end_turn`，判断「是否写成」要看磁盘或 `permissionRequests[]`，不能只看 stopReason。
- **codex 写一次文件可能发多次权限请求**（实测 2 次），opencode 3 次；allow 下都由 hub 自动放行。

## 6. WorkBuddy 本地接入（2026-12-06）

环境：macOS arm64，Node 22.22.2，WorkBuddy 5.12.3，内置 CodeBuddy 2.181.0。
使用已有本地 API key，由启动脚本放入子进程环境；测试在临时目录中执行，不修改应用配置。

| 检查 | 结果 |
|---|---|
| `smoke -- --agent workbuddy` | 3/3 PASS：回复、读取随机文件、多轮记忆 |
| `mcp-check -- --agent workbuddy` | PASS：发现、默认模型调用、续聊、关闭、超时回收和拒绝复用已关闭句柄 |
| `model-check -- --only workbuddy` | 6/6 PASS：DeepSeek 与 Hy4 真实响应、错误模型、错误配置键、禁止修改 mode、无残留句柄 |
| `write-check -- --only workbuddy` | 5/5 PASS：默认写入、续聊写入、同一会话先允许后拒绝、新会话拒绝、无残留句柄 |
| `config-check -- --offline` | 14/14 PASS：配置校验、前置程序缺失、默认权限声明 |
| `config-check -- --only workbuddy` | 默认 reject 的真实写入请求被拒绝，文件未创建，transcript 为 null；该次脚本 14/14 PASS，随后新增超时策略类型校验已通过上方离线检查 |
| `workbuddy-lifecycle-check` | 5 项 PASS：默认模型、仅本地监听及 HTTP 认证、超时关闭、新会话可用、正常关闭进程及端口 |
| 静态检查 | 所有 `.mjs` 通过 `node --check`，启动脚本通过 `bash -n`，`git diff --check` 通过 |

关键兼容行为：

- `--acp` 单独启动会在 initialize 前退出；`--serve --acp` 可用，仍通过 stdio 通信。
- 当时默认模型为 `deepseek-v4.1-flash`，可选 `hy4flash-free`，后者不是 `hy4-flash-free`（2026-12-06 起改为写死清单，默认 `hy4flash-free`，见文末）。
- `--port 0 --host 127.0.0.1 --auth password` 避免端口冲突；未经认证的 HTTP ACP 请求返回拒绝状态。
- WorkBuddy 在 `session/cancel` 后会让下一轮也返回 `cancelled`，已在 0.1 秒及 2 秒超时下观察到。本项目为其启用 `closeOnTimeout`，返回 `sessionClosed: true` 并回收句柄；调用方需要新建任务，不自动重试原任务。
- 关闭会话后，测试用进程 PID 不存在，原本地端口无法连接。

本次没有重跑 Codex / Antigravity 的模型请求；OpenCode 在此 Mac 上未找到。未验证没有 API key 时的 CLI 登录回退、其他 WorkBuddy 版本和非 macOS 平台。

## 7. 未验证

- 未登录时的报错路径（实测时三家都已登录）。
- opencode 注入的 `ask` 配置与用户全局 permission 规则冲突时谁优先。
- codex 在 `read-only` 下联网是否一定需要批准（预期需要，因此 `reject` 时不能联网）。
- 非 macOS 平台、Node 20。

## 8. 本地 Codex MCP 注册（2026-12-06）

- `codex mcp get acp-hub --json` 确认 stdio 服务已启用，启动命令与配置文件均使用绝对路径；启动超时 30 秒，工具超时 750 秒。
- 本地 `acp-hub.config.json` 设置 `defaultAgent: workbuddy` 和默认模型 `deepseek-v4.1-flash`；未在 Codex 配置中写入模型密钥。
- `scripts/codex-mcp-check.mjs` 读取 Codex 保存的实际启动配置，发现四个 MCP 工具。调用 `run_task` 时不传 agent 和 model，实际返回 agent=workbuddy、config.model=deepseek-v4.1-flash、stopReason=end_turn。
- 真实读取临时文件，返回随机校验串 随机校验串（不公开具体值），产生 1 次工具调用，耗时 3865 毫秒。随后续聊成功，关闭后 openHandles=0，临时目录已清理。
- 新增默认 agent 校验后，`config-check -- --offline` 19/19 PASS；默认值类型错误、空值、未注册和已移除 agent 都被拒绝。配置允许 null，保持原有显式指定 agent 的行为。
- 静态语法检查和 `git diff --check` 通过。

验证覆盖保存的 Codex MCP 启动配置及其真实模型调用；本次没有重启桌面应用，当前已打开聊天的工具热加载未验证。

## 9. 条款与文档更新（2026-12-06）

- 核对 Anthropic 官方条款、地区政策、使用政策、Agent SDK 套餐说明及 MCP 文档，来源和日期见 [COMPLIANCE.md](COMPLIANCE.md)。
- 未加入 Claude ACP 执行器或 adapter 依赖；本次不进行 Claude 模型调用。
- 客户端注册只记录本地配置读取结果，不视为桌面应用已加载工具，也不视为下游执行器注册。
- 推送前复测：`config-check -- --offline` 19/19 PASS；11 个 JavaScript 文件语法、启动脚本语法、文档本地链接及 `git diff --check` 通过。
- 再次通过 Codex 保存的 MCP 配置调用 WorkBuddy，省略 agent 和模型，返回 `deepseek-v4.1-flash`、随机文件内容 随机校验串（不公开具体值），1 次工具调用，3809 毫秒；续聊与关闭成功，结束时无打开句柄。

## 10. 统一技能发现、读取与任务分配（2026-12-06）

| 检查 | 结果 |
|---|---|
| `npm run skills-check` | 14/14 技能单元检查、18/18 MCP/ACP 传递检查通过；不调用模型 |
| `npm run config-check -- --offline` | 21/21 通过，包括 skillRoots 配置校验 |
| `node scripts/skills-mcp-check.mjs --registered` | 21/21 通过：Codex 保存的启动入口提供两个技能工具，完成本机目录发现、同名冲突报告和技能读取（不公开技能清单） |
| `npm run skills-live-check` | 真实 WorkBuddy 17/17 通过，默认模型 deepseek-v4.1-flash |
| 静态检查 | 改动的 JavaScript 语法及 `git diff --check` 通过 |

技能单元检查覆盖 YAML 多行描述、无效元数据、同名冲突、稳定 ID、软链接别名合并、循环链接、扫描深度提示、垃圾目录排除、路径穿越、逃逸链接、二进制和大小限制、正文总量限制、读取期间内容变化，以及项目目录发现。MCP 检查证明同名或未知技能在 ACP 进程启动之前失败，正文/绝对目录/hash 被传入，续聊固定正文，调用与会话日志有记录。

真实验证在临时目录中创建技能和 `references/proof.txt`。随机值只放在参考文件内，不放进任务提示。WorkBuddy 根据分配的技能目录读取文件，写出包含随机值、技能目录和固定标记的 `proof.json`。随后修改磁盘上的技能正文并删除输出文件，再续聊；输出被重新创建，仍使用原始技能标记。结束时所有测试会话已关闭，临时目录已清理。

真实证据仅保存在本机被忽略的 `runs/skills-live-*/`，不公开路径清单、会话正文或测试随机值。

本次验证了新的 MCP 连接及真实 WorkBuddy 执行；未声明其他执行器全部实测通过。当前已打开的桌面聊天工具列表未验证热更新，旧连接需要重新连接 Hub 才能加载新增工具。第一版不自动安装技能依赖或传递宿主专属工具，配套资源不做版本快照。

## 11. ZCode 与公开安装指引（2026-12-06）

- 补充可直接交给 AI agent 的安装提示词、执行器发现步骤和通用技能目录表，见 [AGENT-SETUP.md](AGENT-SETUP.md)；中文简版位于 README.zh-CN.md。
- 默认发现增加 ZCode、OpenCode 项目目录、Gemini 项目目录和 Antigravity 新旧用户目录；扩展后的技能单元检查 14/14、MCP 传递检查 18/18、配置检查 21/21 通过。
- `skills-live-check -- --agent zcode` 17/17 通过：真实目录读取、产物核对、正文更新后的续聊固定与会话关闭均通过。此前 WorkBuddy 同项验证也已通过。
- ZCode 启动器通过显式 ZCODE_NODE、PATH 或安装目录内的工具链查找 Node.js 24+，移除了固定的 macOS arm64 Node 路径；本次真实验证仍仅覆盖 macOS arm64。
- 公开材料仅包含源码、通用示例、验证摘要及官方来源。私人配置、技能目录清单、完整调用日志和随机验证值不随提交发布。

发布前补充验证：

- ZCode 模型检查 6/6、写入权限检查 5/5 通过；保存的 MCP 入口、真实取消后的子进程退出及新会话恢复通过。
- 从暂存区导出的干净公开副本完成 `npm ci` 和离线检查；公开文件通过 Gitleaks 密钥扫描与个人路径检查。运行日志和本地配置未进入暂存区。
- MCP 初始化增加安装后的发现与分配指引，客户端可从连接响应读取；新增对应断言后，MCP 离线检查为 19/19。

## 12. 本机缺运行时的 SKIP 与 WorkBuddy 写死模型清单（2026-12-06）

- 遍历 agent 真跑的四个脚本对 `available=false` 的 agent 打印 SKIP，汇总行注明 SKIP 数；`--only` / `--agent` 显式点名时不跳过。本机未装 ZCode：`config-check` 27/27 PASS、1 SKIP；`config-check --only zcode` 失败（required executable not found）；`smoke` 10/10 PASS、1 SKIP。
- 实测 CodeBuddy 2.181.0：`session/set_config_option` 对任意字符串（包括 `__bad__`）都返回成功并回显为 currentValue，错误 id 要到 prompt 才报 400「模型不可用」；广告的模型列表随远端拉取成败而变。因此 WorkBuddy 的模型清单写死在注册表 `models` 字段（`hy4flash-free` 默认、`deepseek-v4.1-flash`），模型仍经 `session/set_config_option` 设置，无需启动参数通道。
- 经 MCP：不传 model 回 PONG 且 `config.model=hy4flash-free`；显式 `deepseek-v4.1-flash` 回 PONG；`glm-5.4` 与 `__bad__` 在发 prompt 前报错，只列清单两项。`model-check --only workbuddy` 10/10 PASS（含续聊保持模型），`workbuddy-lifecycle-check` 5 项 PASS，`mcp-check`（opencode 与 workbuddy）、`skills-unit-check` 14/14、`skills-mcp-check` 19/19 通过。
- `configSource.model` 为 `agent-reported` 表示 CLI 会话状态确认了该值，不证明后端实际应答模型。
- 默认配置里的值不合法时（例如换账号后），报错注明来自默认配置，并提示在 `run_task` 的 `config` 显式传值或覆盖 `agents.<id>.defaultConfig`。
