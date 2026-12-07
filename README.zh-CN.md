# acp-hub（中文说明）

[English](README.md)

本地 **stdio MCP 服务**：让 Claude Code（或任意 MCP 客户端）当「大脑」，通过官方 **ACP（Agent Client Protocol）** 把任务派给编码 CLI——**Codex**、**OpenCode**、**Antigravity**、**WorkBuddy**——当子 agent 用。

- **MCP**（Model Context Protocol）：Claude Code 接外部工具的标准。对 Claude Code 来说，acp-hub 只是一个 MCP 工具箱。
- **ACP**（Agent Client Protocol）：编辑器/客户端与编码 agent 之间的 JSON-RPC over stdio 协议。acp-hub 是 ACP *客户端*，每个编码 CLI 是一个 ACP *agent* 子进程。

不模拟终端、不用私有 API：每家 agent 负责模型认证。WorkBuddy 启动脚本可把已有本地密钥传入子进程环境，不把密钥写进配置或命令参数。

```
Claude Code ──MCP──▶ acp-hub ──ACP──▶ codex-acp ──▶ codex app-server
                              ├─ACP──▶ opencode acp
                              ├─ACP──▶ agy acp（Antigravity）
                              └─ACP──▶ WorkBuddy CodeBuddy --serve --acp
```

代码结构：`server.mjs`（MCP 工具）→ `acp-client.mjs`（通用 ACP 驱动）→ `agents.mjs`（agent 注册表，纯数据）+ `config.mjs`（可选的本地配置）。ACP 驱动里不按 agent id 分支，接新一家 = 加一条数据。

设计说明见 [docs/DESIGN.md](docs/DESIGN.md)，测试记录见 [docs/TESTING.md](docs/TESTING.md)。

## 账号条款与接入范围

本项目让 Claude Code 作为 MCP 调用方；本版不注册 Claude ACP 执行器，也不加入 Claude adapter 依赖。协议可连接与账号允许使用是两件事。详见[法律、服务条款与接入边界](docs/COMPLIANCE.md)：包含官方来源、订阅与 API 的区别、本机接入状态及数据流向，核对日期为 2026-12-06。本项目不承诺账号不会受限。

## 前置条件

- Node.js >= 20（在 Node 22、macOS arm64 上开发和实测）。
- 要用的 agent CLI 已安装，并且**已用各自 CLI 登录**：

| id | 启动方式 | 前置 |
|---|---|---|
| `codex` | `node_modules/.bin/codex-acp`（`npm install` 装好的官方转换器 `@agentclientprotocol/codex-acp`，内部拉起 `codex app-server`） | `~/.codex` 里有 Codex 登录（先跑一次 `codex login`） |
| `opencode` | `opencode acp` | `opencode` 在 `PATH` 上，已登录某个模型提供方 |
| `antigravity` | `agy acp` | Antigravity CLI `agy` 在 `PATH` 上，已登录 |
| `workbuddy` | `scripts/workbuddy-acp.sh` → WorkBuddy 内置 CodeBuddy | 本地 WorkBuddy 应用及已有 CLI 认证或 API key，详见下节 |

acp-hub 不代登录；`session/new` 因认证失败时，报错里会列出该 agent 声明的登录方式。

## 安装

```bash
git clone https://github.com/cfrs2005/acp-hub.git
cd acp-hub
npm install
claude mcp add -s user acp-hub -- node /path/to/acp-hub/server.mjs
claude mcp get acp-hub        # 应显示 Connected
```

## WorkBuddy 本地接入

本项目直接使用 WorkBuddy 内置 CodeBuddy 的 ACP 接口。`workbuddy-orchestrator` 技能负责限定任务和验收，本项目负责启动、权限应答和多轮会话；不需要把技能本身封装成 agent。

- 默认模型：`deepseek-v4.1-flash`。
- 可选模型：`hy4flash-free`，注意不是 `hy4-flash-free`。两者均已通过真实请求验证。
- 自动查找 `/Applications/WorkBuddy.app`、`/Applications/WorkBuddy AI.app` 或 `~/Applications/WorkBuddy.app`；其他位置用启动环境变量 `WORKBUDDY_CLI` 指向内置 `cli/bin/codebuddy`。
- 认证顺序：已有 `CODEBUDDY_API_KEY` → `WORKBUDDY_API_KEY_FILE` 指定的文件（默认 `~/.config/workbuddy/api-key`）→ CLI 自身登录态。应用登录态与 CLI 登录态可能不同。
- CodeBuddy 2.181.0 实测需要 `--serve --acp`，单独 `--acp` 会提前退出。通信仍走 stdio；伴随的 HTTP 服务仅监听 `127.0.0.1` 的随机端口，要求密码认证，关闭会话时一起退出。
- 使用进程级 `default` 权限模式、`--setting-sources none` 和空 MCP 配置，避免继承全局自动批准规则或递归接入其他 MCP 服务；不修改全局设置。`permission: "reject"` 已验证会拒绝写入。

MCP 调用示例（`cwd` 换成你的工作目录）：

```json
{
  "agent": "workbuddy",
  "cwd": "/absolute/path/to/project",
  "prompt": "Inspect the project and report your findings. Do not edit files.",
  "permission": "reject"
}
```

在 `run_task` 参数中加入 `"config": {"model": "hy4flash-free"}` 即可切换。要改持久默认值，在本地 `acp-hub.config.json` 中写：

```json
{
  "agents": {
    "workbuddy": { "defaultConfig": { "model": "hy4flash-free" } }
  }
}
```

`list_agents` 同时检查启动脚本和 WorkBuddy 程序是否存在，并返回 `defaultConfig`。`available` 只表示本地程序可执行，不代表账号认证成功。`requiredCommand` 是供包装脚本使用的可选前置程序检查。

## 接入本地 Codex

在本地 `acp-hub.config.json` 设置 `"defaultAgent": "workbuddy"`，并将
`agents.workbuddy.defaultConfig.model` 设为 `deepseek-v4.1-flash`。这样调用
`run_task` 时可以省略 `agent` 和 `config.model`。

用 `codex mcp add acp-hub --env ACP_HUB_CONFIG=/absolute/path/to/acp-hub/acp-hub.config.json -- /absolute/path/to/node /absolute/path/to/acp-hub/server.mjs` 注册。
用 `codex mcp get acp-hub --json` 查看配置。

`npm run codex-mcp-check` 会读取 Codex 实际保存的启动配置，连接 MCP，省略 agent 和模型后发起真实文件读取请求，再验证续聊和关闭。它验证保存的配置及其 MCP 通道，不代表已经打开的 Codex 聊天完成了工具热加载。

## MCP 工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `list_agents` | — | 注册表、可执行文件是否找得到、打开的 handle、生效配置 |
| `run_task` | `agent`、`prompt`、`cwd`（绝对路径）、`permission?`、`timeout_sec?`（默认 600）、`config?` | `{ handle, agent, sessionId, config, stopReason, reply, toolCalls[], permissionRequests[], durationMs, transcript, agentInfo }` |
| `reply_task` | `handle`、`prompt`、`permission?`、`timeout_sec?` | 同一会话的下一轮 |
| `close_task` | `handle` | 关会话、杀子进程 |

- 会话在两轮之间保活，空闲 15 分钟（`idleTimeoutSec`）自动回收；服务退出时杀光子进程。
- 超时发 `session/cancel`，返回 `stopReason: "timeout"`。WorkBuddy 2.181.0 在取消后会保留取消状态，因此内置 `closeOnTimeout: true` 会关闭其会话，并返回 `sessionClosed: true`；继续工作需重新调用 `run_task`。其他 agent 默认保留会话。
- `config` 指定模型等会话配置项：`{configId: value}`，例如 codex `{"model":"gpt-6.2-sol","reasoning_effort":"high"}`、opencode `{"model":"opencode-go/glm-5.3"}`、antigravity `{"model":"gemini-pro-orchestrator"}`（可用模型取决于你的账号和 CLI 版本）。合法 id 与取值完全来自 agent 在 `session/new` 里声明的 `configOptions`；填错在发 prompt 之前就报错，并列出全部合法值。**不能通过 `config` 改会话 mode**（会绕过权限闸门）。返回的 `config` 是每个配置项的最终值。
- 每次会话的原始 JSON-RPC 往来（含子进程 stderr）逐行写入 `runs/<时间>-<agent>.jsonl`，可在配置里关闭。

## 权限（务必读）

agent 要改文件或跑命令时发 ACP `session/request_permission`，acp-hub 按 `permission` 应答：

- `"allow"`（**默认**）：选 allow 选项，子 agent **会直接修改 `cwd` 里的文件、执行命令**，中间没有人工确认。
- `"reject"`：选 reject 选项，需要权限的写文件、跑命令都被拒（相当于只读）。

默认值可用配置文件的 `defaultPermission` 改。每一次权限请求和应答都回在 `permissionRequests[]` 里，供大脑审查。

这道闸只有在 agent 真的来问时才有效。Codex（默认 mode `agent`）和 OpenCode 出厂都会自动批准编辑，所以内置注册表：

- Codex：`session/new` 之后立刻把会话 mode 设为 `read-only`（`sessionMode: "read-only"`）；
- OpenCode：只给子进程注入 `OPENCODE_CONFIG_CONTENT`，把 `edit/bash/webfetch/external_directory` 设为 `ask`（不改你的全局配置）。

Antigravity 默认就会问。**如果你在配置里覆盖了这两家的 `sessionMode` 或 `env`，`reject` 对它们就会静默失效。**

WorkBuddy 使用 `default` 模式并忽略全局权限设置；覆盖它的 `args` 或 `sessionMode` 也可能绕过权限询问。

其他注意：
- 读文件通常不需要权限，`reject` 不是沙箱；`cwd` 只是工作目录，不能限制目录外访问；没有容器或虚拟机。`cwd` 最好用独立 git worktree 或临时目录。
- `runs/` 下的 transcript 会记录子 agent 读到的文件原文，没有自动清理；设 `runsDir: null` 可关闭。
- 子 agent 会加载它自己的用户级全局指令文件（例如全局 `AGENTS.md`），可能把自己当成主 agent。prompt 里最好写明它是子 agent。

## 配置（可选）

所有键都有内置默认值，没有配置文件也能跑。按顺序找，第一个找到的生效：

1. `$ACP_HUB_CONFIG`（设了就必须存在）
2. 仓库根目录的 `acp-hub.config.json`（已 gitignore）
3. `~/.config/acp-hub/config.json`

从 [`acp-hub.config.example.json`](acp-hub.config.example.json) 复制起步。未知键直接报错，拼错在启动时就暴露。

| 键 | 默认值 | 含义 |
|---|---|---|
| `defaultAgent` | `null` | 未指定 agent 时使用的默认项；`null` 表示调用方必须明确指定 |
| `defaultPermission` | `"allow"` | `run_task` / `reply_task` 的 `permission` 默认值（`"allow"` 或 `"reject"`），工具 schema 和描述随之生成 |
| `runsDir` | `"runs"` | transcript 目录（相对路径以配置文件所在目录为基准）；`null` 或 `false` 不写 transcript |
| `idleTimeoutSec` | `900` | 空闲多少秒回收会话 |
| `defaultTimeoutSec` | `600` | 每轮默认超时（上限 3600） |
| `initTimeoutSec` | `120` | 拉起进程 + `initialize` + `session/new` 的超时 |
| `agents` | `{}` | 按 id 覆盖/新增 agent，与内置注册表合并 |

`agents` 每项可写 `command`、`requiredCommand`、`args`、`env`、`sessionMode`、`closeOnTimeout`、`defaultConfig`。给出的字段整体替换内置字段（覆盖 `env` 会丢掉内置 `env`）；新 id 至少要有 `command`；值为 `null` 表示移除一个内置 agent。`command` 含 `/` 时以配置文件所在目录为基准解析，裸命令名走 `PATH`（另加 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 和 Node 自身目录，因为 GUI 拉起的 MCP 宿主 `PATH` 往往很短）。示例见英文 README。

## 测试

只检查本地 WorkBuddy：

```bash
npm run smoke -- --agent workbuddy
npm run mcp-check -- --agent workbuddy
npm run model-check -- --only workbuddy
npm run write-check -- --only workbuddy
npm run config-check -- --only workbuddy
npm run workbuddy-lifecycle-check  # macOS: 本地认证、取消、进程和端口清理
```


在线检查会调用真实 agent（消耗模型额度），`config-check -- --offline` 不调用模型。任务在新建的临时目录里运行；`--agent` / `--only` 只测一家。

```bash
npm run smoke          # 不经 MCP 直连 ACP：回 PONG、读文件、opencode 多轮续聊
npm run mcp-check      # 经 MCP：tools/list、list_agents、run_task、reply_task、close_task
npm run model-check    # config.model 真生效；填错 / 改 mode 被拒
npm run write-check    # 默认 allow 真写出文件；permission=reject 写不出来
npm run config-check   # 非法配置启动即失败；defaultPermission=reject 生效（--offline 只跑不耗模型的部分）
```

`model-check` 里的模型 id 是作者账号可用的，换成你自己的再跑。参考结果见 [docs/TESTING.md](docs/TESTING.md)。

## 许可

[MIT](LICENSE)
