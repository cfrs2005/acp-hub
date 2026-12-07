# 测试记录

acp-hub 的正确性全部靠**真打三家 agent** 的脚本证明，不用 mock：协议层的坑（谁发不发权限请求、配置项长什么样、子进程是否真退出）只有真跑才看得见。每个脚本给每家 agent 新建一个系统临时目录当 `cwd`，不碰仓库本身。

## 1. 五个验证脚本

| 脚本 | 经过 MCP 吗 | 测什么 | 判定 |
|---|---|---|---|
| `scripts/smoke.mjs [--agent id]` | 否，直接用 `acp-client.mjs` | a. 回指定短语 PONG；b. 读临时目录里随机生成的 `secret.txt` 并回出内容；c.（仅 opencode）两轮续聊，第二轮答出第一轮让它记住的词 | a/c 看回复；b 要求回复含随机 token **且**至少 1 次工具调用，证明真读了文件 |
| `scripts/mcp-check.mjs [--agent id]` | 是，起 `server.mjs` 当 MCP 子进程 | tools/list 有四个工具；list_agents 三家可执行文件都在；run_task 回 PONG；reply_task 同会话答出上一轮；close_task 后 openHandles=0 | 全部 PASS |
| `scripts/model-check.mjs [--only id]` | 是 | 正例：`config.model` 指定模型后回显一致且模型真回答；负例：非法 model、拼错的 configId、三家各传 `mode` 都必须在发 prompt 前报错 | 正例看 `config.model` 与回复；负例看 `isError` 与报错内容 |
| `scripts/write-check.mjs [--only id]` | 是 | 不传 `permission`（默认 allow）时 run_task 真写出 `hello.txt`；reply_task 续聊真写出 `hello2.txt`；传 `reject` 时 `no.txt` 不存在且至少 1 次权限请求被拒 | 直接检查磁盘上的文件 |
| `scripts/config-check.mjs [--only id] [--offline]` | 是，用临时配置 `ACP_HUB_CONFIG` | 6 种非法配置 + 不存在的配置文件都让服务启动即失败；`defaultPermission: "reject"` 时工具 schema 默认值变 reject、run_task 不传 permission 写不出文件；`runsDir: null` 时 transcript 为 null；配置里新增的 agent 出现在 list_agents 且可执行文件缺失时报错 | `--offline` 只跑不耗模型额度的部分 |

`model-check` 里的模型 id 是作者账号可用的，换账号要改脚本里的 `POSITIVE` 列表。`write-check` 要求生效配置的 `defaultPermission` 是 `allow`，否则直接退出（reject 默认值由 `config-check` 覆盖）。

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

## 6. 未验证

- 未登录时的报错路径（实测时三家都已登录）。
- opencode 注入的 `ask` 配置与用户全局 permission 规则冲突时谁优先。
- codex 在 `read-only` 下联网是否一定需要批准（预期需要，因此 `reject` 时不能联网）。
- 非 macOS 平台、Node 20。
