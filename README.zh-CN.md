<h1 align="center">acp-hub</h1>

<h3 align="center">一个 MCP 入口，调度多个编码 Agent</h3>

<p align="center">
  连接 <strong>Codex · OpenCode · Antigravity · WorkBuddy · ZCode</strong><br>
  通过 ACP 分配任务、延续会话，并共享本机技能。
</p>

<p align="center">
  <a href="package.json"><img src="https://img.shields.io/badge/version-0.1.0-6366f1?style=flat-square" alt="Version 0.1.0"></a>
  <a href="#requirements"><img src="https://img.shields.io/badge/Node.js-%E2%89%A520-339933?style=flat-square" alt="Node.js 20 or newer"></a>
  <a href="#how-it-works"><img src="https://img.shields.io/badge/protocol-MCP_%E2%86%92_ACP-0ea5e9?style=flat-square" alt="MCP to ACP"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-f59e0b?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="#agent-start"><strong>安装提示词</strong></a> ·
  <a href="#quick-start">手动安装</a> ·
  <a href="#features">功能概览</a> ·
  <a href="#shared-skills">共享技能</a> ·
  <a href="#mcp-tools">MCP 工具</a> ·
  <a href="#documentation">文档导航</a>
</p>

---

<a id="agent-start"></a>

## 让 AI agent 安装并找到本机技能

把下面的提示词交给本地 AI agent，由它完成环境检查、安装和 MCP 注册。AI agent 也可以直接从这里开始，按需读取后面的参考说明。

```text
请安装 https://github.com/cfrs2005/acp-hub，先阅读 docs/AGENT-SETUP.md。
保留现有配置，使用这台机器实际存在的 Node 和仓库绝对路径注册 MCP。
安装后先调用 list_agents，确认哪些执行器可用；再以我的项目绝对路径作为 cwd
调用 list_skills，按任务关键词找到技能、来源和绝对目录。
读取相关技能；同名时按目录明确选择 ID；在已授权任务的 run_task.skills 中传入 ID。
让执行 agent 按收到的技能目录读取 references、scripts 和 assets，验证结果后关闭会话。
找不到技能时只检查 docs/AGENT-SETUP.md 中的约定目录及我提供的目录，必要时调整本地 skillRoots；
运行 npm run skills-check 和 npm run config-check -- --offline，报告可用执行器、技能和阻碍。
安装本身不代表授权执行其他开发任务或消耗模型额度。
不要全盘扫描、复制登录凭据，或把本机配置、技能清单及调用日志提交到 Git。
```

完整流程见 [Agent 安装指南](docs/AGENT-SETUP.md)；技能搜索范围见[技能目录](#skill-directories)。

### 已安装？直接交代任务

将 `<项目绝对路径>` 和 `<任务及验收标准>` 换成本次任务的实际内容：

```text
使用 acp-hub，在 <项目绝对路径> 完成以下已授权任务：<任务及验收标准>。
先调用 list_agents，确认执行器及默认配置；再用该项目 cwd 调用 list_skills，
按需读取相关技能。同名技能必须按来源选择明确 ID，没有相关技能时不必强行指定。
通过 run_task 分配任务，写清允许修改的范围、限制和验证命令。
已有同一任务的会话时用 reply_task 续聊，不要重复启动。
检查实际文件和验证结果，不把执行器的完成报告直接当作成功证据。
完成后调用 close_task，报告改动、验证结果和仍未解决的问题。
```

调用 ACP 不需要安装 `workbuddy-orchestrator`。任务专用技能按需选择。

---

<a id="features"></a>

## 一个入口，统一协作

acp-hub 是本地 **stdio MCP 服务**。让 Claude Code、Codex 或其他 MCP 客户端负责规划，再通过 **Agent Client Protocol（ACP）** 将任务交给本机编码 CLI。

| 能力 | 用途 |
| :--- | :--- |
| **🤝 多 Agent 接入** | 内置五种执行器的启动配置；通过本地配置添加或调整执行器。 |
| **🧩 共享本机技能** | 查找技能、区分同名来源，将技能正文和绝对目录传给执行器。 |
| **💬 多轮任务会话** | 发起任务、追问补充、关闭会话；空闲后自动回收进程。 |
| **🎛️ 按任务选择模型** | 使用执行器声明的模型和配置选项，发送任务前检查参数。 |
| **🔐 权限应答** | 对执行器发出的权限请求选择允许或拒绝；不提供沙箱隔离。 |
| **📝 可选本地记录** | 保存会话与技能分配记录，或通过配置关闭磁盘记录。 |

<a id="how-it-works"></a>

## 工作原理

```text
Claude Code / Codex / ... ──MCP──▶ acp-hub ──ACP──▶ Codex (codex-acp)
                                           ├─ACP──▶ OpenCode
                                           ├─ACP──▶ Antigravity
                                           ├─ACP──▶ WorkBuddy (CodeBuddy)
                                           └─ACP──▶ ZCode (local adapter)
```

- **MCP** 连接主 agent 与 Hub，提供任务和技能工具。
- **ACP** 连接 Hub 与编码 CLI，通过 stdio 交换结构化消息，无需模拟终端。
- 每个执行器使用自己的 CLI 认证。ZCode 需要构建本地适配器，详见 [ZCode 接入说明](docs/ZCODE.md)。

<a id="quick-start"></a>

## 手动安装参考

<a id="requirements"></a>

### 前置条件

- Node.js >= 20（在 Node 22、macOS arm64 上开发和实测）。
- 要用的 agent CLI 已安装，并且**已用各自 CLI 登录**：

| id | 启动方式 | 前置 |
|---|---|---|
| `codex` | `node_modules/.bin/codex-acp`（`npm install` 装好的官方转换器 `@agentclientprotocol/codex-acp`，内部拉起 `codex app-server`） | `~/.codex` 里有 Codex 登录（先跑一次 `codex login`） |
| `opencode` | `opencode acp` | `opencode` 在 `PATH` 上，已登录某个模型提供方 |
| `antigravity` | `agy acp` | Antigravity CLI `agy` 在 `PATH` 上，已登录 |
| `workbuddy` | `scripts/workbuddy-acp.sh` → WorkBuddy 内置 CodeBuddy | 本地 WorkBuddy 应用及已有 CLI 认证或 API key，详见下节 |

ZCode 使用 `scripts/zcode-acp.sh` 启动本地适配器，需要已安装的 `zcode`、Node.js 24+、构建后的运行时及 CLI 登录。默认模型为 `glm-5.3-flash`，复杂任务显式指定 `glm-5.4`，详见 [ZCode 安装说明](docs/ZCODE.md)。

acp-hub 不代登录；`session/new` 因认证失败时，报错里会列出该 agent 声明的登录方式。

### 安装

```bash
git clone https://github.com/cfrs2005/acp-hub.git
cd acp-hub
npm ci
claude mcp add -s user acp-hub -- node /path/to/acp-hub/server.mjs
claude mcp get acp-hub        # 应显示 Connected
```

## WorkBuddy 本地接入

本项目直接使用 WorkBuddy 内置 CodeBuddy 的 ACP 接口，无需安装 `workbuddy-orchestrator` 技能。Hub 负责启动、权限应答和多轮会话；调用方负责限定任务范围并验证结果。

- 模型清单在注册表里写死（`models` 字段）：`hy4flash-free`（默认）和 `deepseek-v4.1-flash`，注意不是 `hy4-flash-free`。清单外的值（包括 CLI 自己广告的其他模型）在发 prompt 前报错，错误里列出这两个值。
- 写死的原因：CLI 广告的模型列表依赖远端拉取，拉取失败时会缺项；而 `session/set_config_option` 对任意字符串都不拒，错误的 id 要到发 prompt 才报「模型不可用」。本地配置的 `agents.workbuddy.models` 可覆盖清单，写 `null` 回到按 CLI 广告列表校验。
- 结果里 `configSource.model` 为 `agent-reported` 表示 CLI 的会话状态确认了该模型；这是 CLI 的自报，不能证明后端实际由哪个模型应答。
- 自动查找 `/Applications/WorkBuddy.app`、`/Applications/WorkBuddy AI.app` 或 `~/Applications/WorkBuddy.app`；其他位置用启动环境变量 `WORKBUDDY_CLI` 指向内置 `cli/bin/codebuddy`。
- 认证顺序（CLI 只认 `CODEBUDDY_AUTH_TOKEN`，包装脚本负责填它）：已有 `CODEBUDDY_AUTH_TOKEN` → 旧变量 `CODEBUDDY_API_KEY` 的值 → `WORKBUDDY_API_KEY_FILE` 指定的文件（默认 `~/.config/workbuddy/api-key`）→ CLI 自身登录态。应用登录态与 CLI 登录态可能不同。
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

在 `run_task` 参数中加入 `"config": {"model": "deepseek-v4.1-flash"}` 即可切换。要改持久默认值，在本地 `acp-hub.config.json` 中写：

```json
{
  "agents": {
    "workbuddy": { "defaultConfig": { "model": "deepseek-v4.1-flash" } }
  }
}
```

`list_agents` 同时检查启动脚本和 WorkBuddy 程序是否存在，并返回 `defaultConfig`。`available` 只表示本地程序可执行，不代表账号认证成功。`requiredCommand` 是供包装脚本使用的可选前置程序检查。

## 接入本地 Codex

在本地 `acp-hub.config.json` 设置 `"defaultAgent": "workbuddy"`。这样调用
`run_task` 时可以省略 `agent` 和 `config.model`（注册表默认模型是 `hy4flash-free`，
要换用 `agents.workbuddy.defaultConfig.model` 覆盖）。

用 `codex mcp add acp-hub --env ACP_HUB_CONFIG=/absolute/path/to/acp-hub/acp-hub.config.json -- /absolute/path/to/node /absolute/path/to/acp-hub/server.mjs` 注册。
用 `codex mcp get acp-hub --json` 查看配置。

`npm run codex-mcp-check` 会读取 Codex 实际保存的启动配置，连接 MCP，省略 agent 和模型后发起真实文件读取请求，再验证续聊和关闭。它验证保存的配置及其 MCP 通道，不代表已经打开的 Codex 聊天完成了工具热加载。

<a id="mcp-tools"></a>

## MCP 工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `list_agents` | — | 注册表、可执行文件是否找得到、打开的 handle、生效配置 |
| `list_skills` | `cwd?`、`query?` | 技能信息、绝对目录、同名冲突、扫描提示 |
| `read_skill` | `id`、`cwd?`、`path?` | 技能正文或配套文本、绝对路径、SHA-256 |
| `run_task` | `agent`、`prompt`、`cwd`（绝对路径）、`permission?`、`timeout_sec?`（默认 600）、`config?`, `skills?` | `{ handle, agent, sessionId, config, stopReason, reply, toolCalls[], permissionRequests[], durationMs, transcript, agentInfo, skills, skillTurn }` |
| `reply_task` | `handle`、`prompt`、`permission?`、`timeout_sec?` | 同一会话的下一轮 |
| `close_task` | `handle` | 关会话、杀子进程 |

- 会话在两轮之间保活，空闲 15 分钟（`idleTimeoutSec`）自动回收；服务退出时杀光子进程。
- 超时发 `session/cancel`，返回 `stopReason: "timeout"`。WorkBuddy 2.181.0 在取消后会保留取消状态，因此内置 `closeOnTimeout: true` 会关闭其会话，并返回 `sessionClosed: true`；继续工作需重新调用 `run_task`。其他 agent 默认保留会话。
- `config` 指定模型等会话配置项：`{configId: value}`，例如 codex `{"model":"gpt-6.2-sol","reasoning_effort":"high"}`、opencode `{"model":"opencode-go/glm-5.3"}`、antigravity `{"model":"gemini-pro-orchestrator"}`（可用模型取决于你的账号和 CLI 版本）。合法 id 与取值完全来自 agent 在 `session/new` 里声明的 `configOptions`；填错在发 prompt 之前就报错，并列出全部合法值。**不能通过 `config` 改会话 mode**（会绕过权限闸门）。返回的 `config` 是每个配置项的最终值。
- 每次会话的原始 JSON-RPC 往来（含子进程 stderr）逐行写入 `runs/<时间>-<agent>.jsonl`，可在配置里关闭。

<a id="shared-skills"></a>

## 统一技能发现与任务分配

<a id="skill-directories"></a>

### 技能目录

Hub 默认检查的技能目录如下。`~` 指运行 MCP 服务的用户目录；项目目录相对于本次 `cwd`。
这是 **Hub 的搜索范围**，不代表各家原生客户端会读取表中所有目录。

| 来源 | 用户目录 | 项目目录 |
|---|---|---|
| 通用 / Codex | `~/.agents/skills`、`~/.codex/skills` | `.agents/skills`、`.codex/skills` |
| Claude Code | `~/.claude/skills` | `.claude/skills` |
| WorkBuddy / CodeBuddy | `~/.codebuddy/skills` | `.codebuddy/skills` |
| OpenCode | `~/.config/opencode/skills` | `.opencode/skills` |
| Gemini CLI | `~/.gemini/skills` | `.gemini/skills` |
| Antigravity | `~/.gemini/config/skills`、`~/.gemini/antigravity-cli/skills`、`~/.gemini/antigravity/skills`（旧版），以及 `~/.gemini/skills` | `.agents/skills`、`.agent/skills`（旧版） |
| ZCode | `~/.zcode/skills`、`~/.agents/skills` | `.zcode/skills`、`.agents/skills` |

每个技能是含 `SKILL.md` 的目录。插件缓存和自定义安装目录通过 `skillRoots` 显式添加。
Hub 不向上扫描父目录，通常应使用项目根目录作为 `cwd`。主 agent 不必记住这些路径，优先用
`list_skills` 返回的 `directory` 和 `skillFile`。完整安装流程、执行程序查找规则和官方来源见
[安装提示词与目录说明](docs/AGENT-SETUP.md)。

### 分配技能

主 agent 可以通过同一个 MCP 服务同步找到技能，再告知执行 agent 使用哪个技能、哪个目录。无需把技能复制到每个 agent 的私有目录。

1. 调用 `list_skills({"cwd":"/absolute/project","query":"文档"})`，取得匹配技能的 `id`、`directory`（绝对目录）、`skillFile`、`sha256`、`description` 和来源 `sources`。
2. 需要检查内容时，调用 `read_skill({"cwd":"/absolute/project","id":"<返回的 id>"})`。读取配套文件可加 `"path":"references/guide.md"`。
3. 调用 `run_task`，在 `skills` 中指定返回的 ID。名称唯一时，也可以直接使用完整名称，不必先查列表：

```json
{
  "agent": "workbuddy",
  "cwd": "/absolute/project",
  "prompt": "Complete the task using the assigned skill. Resolve its references from its skill directory.",
  "skills": ["<id from list_skills>"],
  "permission": "allow"
}
```

Hub 在启动 agent 之前解析全部技能；不存在或同名有多个来源时直接返回错误及候选项，不启动任务。每个技能的正文、绝对目录和 SHA-256 一起放入 ACP 任务文本。子 agent 用自己的文件工具读取该目录下的脚本、参考文档和模板。`read_skill` 是主 agent 的 MCP 工具，不会自动安装到子 agent。

默认扫描本节目录表列出的用户与项目技能目录，包括 ZCode、OpenCode 和 Antigravity 的兼容目录。不扫描工作目录的祖先目录；项目技能须放在本次 `cwd` 下。支持嵌套同步目录，排除 `.trash`、`.git` 和 `node_modules`。

配置 `skillRoots` 可替换用户扫描目录：`null` 为上述默认目录，`[]` 为只扫描项目目录，也可给路径数组；相对路径以配置文件目录为基准，支持 `~/`。插件缓存等其他位置需要显式加入。`list_skills` 不传 `cwd` 时只查用户目录。项目技能会作为任务指令交给执行 agent，调用方应选择自己信任的项目及技能。

同一个真实文件的软链接别名合并；不同真实文件即使名字、内容相同，也保留各自 ID，列入 `conflicts`，必须明确选择。没有静默覆盖。无效元数据或扫描限制通过 `warnings` 返回。

每次任务最多指定 16 个技能；每个文本文件最多 256 KiB，所选技能正文合计最多 512 KiB。`read_skill` 只读取技能目录内的 UTF-8 普通文件，拒绝目录外路径和逃逸软链接。图片等二进制资源由本地执行 agent 自行读取。

`run_task` 和 `reply_task` 的 `skills` 结果记录实际传入的技能、目录、正文 hash 和 `delivery: "prompt"`。`SKILL.md` 在任务开始时固定，续聊每轮重新传入相同正文；换技能须开新任务。hash 仅覆盖 `SKILL.md`，配套文件仍是实时本地文件，不是整个技能包快照。日志不能证明模型遵守了说明，仍需验证任务产物。

读取和选择记录存到 `runsDir/skills-audit.jsonl`；每轮传入及完成记录写入原会话 transcript。`runsDir: null` 会同时关闭这些磁盘日志，但结果仍返回技能记录。技能正文也会随 ACP prompt 写入 transcript。

第一版只支持本机共享文件系统。不自动同步技能、不安装依赖、不转移登录状态，也不改变 agent 原有的技能自动加载行为。`compatibility` 仅展示技能声明；外部工具和凭据是否可用，仍由执行端确认。技能不能扩大任务已有权限。

验证：`npm run skills-check` 不调用模型；`npm run skills-live-check` 调用真实 WorkBuddy，验证指定目录下的参考文件读取、输出文件和多轮正文固定。指定其他 agent：`npm run skills-live-check -- --agent codex`。

## 账号条款与接入范围

本项目让 Claude Code 作为 MCP 调用方；本版不注册 Claude ACP 执行器，也不加入 Claude adapter 依赖。协议可连接与账号允许使用是两件事。详见[法律、服务条款与接入边界](docs/COMPLIANCE.md)：包含官方来源、订阅与 API 的区别、本机接入状态及数据流向，核对日期为 2026-12-06。本项目不承诺账号不会受限。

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
| `skillRoots` | `null` | 用户技能扫描目录；null 使用默认目录，[] 仅扫描项目目录 |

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

<a id="documentation"></a>

## 文档导航

| 文档 | 内容 |
| :--- | :--- |
| [安装指南](docs/AGENT-SETUP.md) | 交给 AI 的安装提示词、客户端注册与技能目录。 |
| [设计说明](docs/DESIGN.md) | MCP → ACP 架构、模块职责与扩展方式。 |
| [ZCode 接入](docs/ZCODE.md) | 本地运行时构建、版本要求与配置。 |
| [测试记录](docs/TESTING.md) | 已执行检查的范围、结果与限制。 |
| [账号与数据边界](docs/COMPLIANCE.md) | 接入范围、账号条款与数据流向。 |

代码入口：`server.mjs`（MCP 工具）→ `acp-client.mjs`（ACP 驱动）→ `agents.mjs`（执行器注册表）与 `config.mjs`（本地配置）。

## 许可

[MIT](LICENSE)
