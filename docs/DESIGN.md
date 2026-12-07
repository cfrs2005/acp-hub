# acp-hub 原始设计（2026-12-06）

> 状态：以 v0 设计为基础，已补充 WorkBuddy 与当前账号接入边界（2026-12-06）。验证方法与实测结果见 [`docs/TESTING.md`](TESTING.md)。
> 调研对象：6 个多 agent 编排项目（Alma / Raft-oar / Multica / Orca / T3 Code / Codeg）的接入方式。

## 1. 要解决的问题

开发者手上常有多个编码 CLI agent（Codex、OpenCode、Antigravity……），各自独立运行、各存各的会话。
目标：**让 Claude Code 或其他 MCP 客户端当「大脑」，把这些 CLI 当成自己的子 agent 来派活**——拆任务、派出去、收结果、审结果，
并且接入方式只用**官方标准协议**，不靠模拟终端、不靠私有 API、不代理 Claude 登录。WorkBuddy 启动脚本可传入已有本地 API key，具体边界见[法律与服务条款说明](COMPLIANCE.md)。

非目标（v0 不做）：图形界面、任务看板、多人协作、远程/手机端、自动合并代码。

## 2. 调研结论：六个项目的接入方式归类

| 项目 | 怎么驱动 agent | 对我们的启发 |
|---|---|---|
| Alma / Herdr | 开 PTY 跑 CLI，解析终端字节流（OSC 7501） | 通用但脆，靠解析屏幕，**不采用** |
| Multica | 起子进程跑 `-p` 单次模式，搬 stdout | 每家 flag 不同，需逐家适配，**不采用** |
| Orca | 三档：终端 / ACP / 专属 SDK | ACP 档是「数据描述启动方式」的范本 |
| T3 Code | 统一 ACP + 少数专属适配器 | 能力声明、权限审批回给人 |
| Codeg | 全量 ACP（Claude/Codex 走官方翻译包） | 证明 codex-acp 这条路可行 |
| oar | ACP / stream-json / SDK 三种 | 需 Node 24（开发环境是 Node 22），且是第三方库 |

**收敛点：ACP（Agent Client Protocol）已是这类工具的事实标准。** 我们直接用 ACP 官方 SDK，不再包一层第三方运行时。

## 3. 架构

```mermaid
flowchart TB
    B["Claude Code（大脑）<br/>拆任务 / 派活 / 审结果"]
    H["acp-hub（本项目，本地 stdio MCP 服务）<br/>注册表 + 通用 ACP 驱动 + 会话池"]
    C["codex-acp（ACP 官方转换器）"]
    CS["codex app-server"]
    O["opencode acp"]
    A["agy acp（Antigravity CLI）"]
    B -- "MCP（工具调用标准）" --> H
    H -- "ACP / JSON-RPC over stdio" --> C
    C -- "Codex 私有 app-server 协议" --> CS
    H -- "ACP" --> O
    H -- "ACP" --> A
    H -- "ACP" --> W["WorkBuddy CodeBuddy --serve --acp"]
```

两个标准各管一段：
- **MCP**（Model Context Protocol）：Claude Code 接外部工具的官方方式。acp-hub 对大脑来说是一个 MCP 工具箱。
- **ACP**：acp-hub 作为 ACP client 去驱动各家 agent。在本项目架构中，Claude Code 作为 MCP client，由 hub 负责 ACP 转接；这不是对所有扩展或适配器能力的断言。

## 4. ACP 一轮对话

```mermaid
sequenceDiagram
    participant H as acp-hub
    participant A as Agent 子进程
    H->>A: initialize（协议版本、客户端能力）
    A-->>H: agentInfo、agentCapabilities、authMethods
    H->>A: session/new {cwd, mcpServers:[]}
    A-->>H: sessionId
    H->>A: session/prompt {文本}
    loop 流式
        A-->>H: session/update（文本 / 思考 / tool_call / plan）
    end
    A->>H: session/request_permission（要改文件/跑命令）
    H-->>A: 按策略选 allow_once 或 reject
    A-->>H: prompt 响应 {stopReason}
    Note over H,A: 同一 sessionId 再 prompt = 多轮；超时发 session/cancel
```

传输：stdin/stdout 每行一条 JSON-RPC 2.0；stderr 只进日志。

## 5. 内置接入

| id | 启动命令 | ACP 来源 | 登录态 |
|---|---|---|---|
| codex | `node_modules/.bin/codex-acp` | ACP 官方组织的转换器 `@agentclientprotocol/codex-acp`，内部 spawn `codex app-server` 并双向翻译 | 复用 `~/.codex`（ChatGPT 登录） |
| opencode | `opencode acp` | 原生 | OpenCode 自己的凭据 |
| antigravity | `agy acp` | 原生 | agy 自己的 Google 登录 |
| workbuddy | `scripts/workbuddy-acp.sh` → CodeBuddy `--serve --acp` | 内置 CLI ACP | 已有本地 API key；未验证 CLI 登录回退 |

当前不包含 Claude ACP 执行器。Claude Code 的 MCP 调用方身份与下游执行器注册是不同方向。

## 6. 关键设计决定

1. **注册表是数据不是代码**：`agents.mjs` 每家一行 `{id, command, args}`；ACP 驱动里禁止按 agent id 分支。接第四家 = 加一行。（借鉴 Orca 的 `AcpLaunchSpec`。）
2. **不提供 fs/terminal 客户端能力**：agent 用自己的文件与命令工具，acp-hub 只做派活、看进度、批权限、拿结果。
3. **权限默认 allow**（项目作者的选择，v0 初版是默认 reject；可在配置文件里用 `defaultPermission: "reject"` 改回）：写文件/跑命令的 `request_permission` 默认选 allow，子 agent 直接改 `cwd`；大脑传 `permission: "reject"` 即只读。每次请求都记进结果，供大脑审查。`cwd` 指向独立 git worktree 或临时目录更安全（只提醒，不强制）。codex `sessionMode: read-only` 与 opencode 注入的 `ask` 配置保留不动——它们保证每家写操作都真发 `request_permission`，`reject` 才咬得住；mode 类 config 仍禁改。验证脚本 `scripts/write-check.mjs`。
4. **认证留在 CLI**：不代登录，不收集 Claude 订阅凭据。WorkBuddy 包装脚本只把已有本地 API key 通过子进程环境传入，不写入注册表或命令参数。
5. **会话池**：`run_task` 返回 handle，进程保活，`reply_task` 续聊；空闲 15 分钟（`idleTimeoutSec`）回收，服务退出时杀光子进程。
6. **可复盘**：原始 JSON-RPC 往来逐行写 `runs/<时间>-<agent>.jsonl`（`runsDir` 可改目录或设 `null` 关闭）。
7. **同步调用 + 超时**：MCP 工具调用阻塞到本轮结束；超时发 `session/cancel` 并返回 `timeout`。WorkBuddy 启用 `closeOnTimeout`，随后关闭进程并回收句柄，避免下一轮沿用取消状态。
8. **本地配置不进仓库**：`$ACP_HUB_CONFIG` → 仓库根 `acp-hub.config.json`（gitignore）→ `~/.config/acp-hub/config.json`，全部键有内置默认值；`agents` 按 id 与内置注册表合并，仍是数据不是分支。

## 7. MCP 工具面

| 工具 | 参数 | 返回 |
|---|---|---|
| `list_agents` | — | 注册表 + 可执行文件是否存在 + 打开的 handle + 生效配置 |
| `run_task` | agent（有 defaultAgent 时可省略）, prompt, cwd, permission=defaultPermission, timeout_sec=600, config? | handle, sessionId, config, stopReason, reply, toolCalls[], permissionRequests[], durationMs, transcript |
| `reply_task` | handle, prompt, permission=defaultPermission, timeout_sec? | 同上 |
| `close_task` | handle | ok |

`run_task.config`（2026-12-06 追加）：`{configId: value}` 经 `session/set_config_option` 在首轮 prompt 前生效，校验数据全部来自 agent 的 `configOptions`（不按 agent id 分支）；填错返回合法值列表；mode 类配置一律拒绝，保住权限闸门。验证脚本 `scripts/model-check.mjs`。

## 8. 验收标准（v0）

- 三家各自：回指定短语；在临时目录读文件并回出随机 token（证明工具调用真实发生）。
- 多轮续聊：同一会话第二轮能答出第一轮让它记住的词。
- MCP 层：MCP client 拉起 server，`list_agents` + `run_task` 通。
- 端到端：注册进 Claude Code 后，用 `claude -p` 让大脑通过 acp-hub 派活给子 agent 并拿回结果。

## 9. 已知风险与后续方向

- 上游版本敏感：codex-acp 钉了 `@openai/codex` 版本，与本机 codex CLI 版本不同；各家 ACP 实现随版本变化。
- 同步阻塞：长任务会占住大脑一次工具调用；后续可加 `start_task` + `poll_task` 异步模式。
- `cwd` 不是隔离边界：没有容器/VM，agent 可能访问目录外；worktree 用于分开代码改动。
- 后续候选：异步任务、并行扇出、worktree 自动管理、结果 git 事实核对（借鉴 Codeg 的「不听口头汇报，自己核对 git」）。

- 当前范围不包含 Claude 订阅中转或账号共享；未来接入方式变更需重新核对官方条款。协议兼容不等于使用授权，见[接入边界](COMPLIANCE.md)。

## 10. 统一技能目录与分配（2026-12-06）

技能选择由主 agent 决定，Hub 负责发现、读取、消除路径别名、报告同名冲突、传入任务和记录。执行 agent 使用自己的文件工具访问技能目录。第一版增加 `skills.mjs`、MCP 工具 `list_skills` / `read_skill`、配置 `skillRoots` 和 `run_task.skills`；无需新服务或数据库。

`list_skills(cwd)` 返回稳定 ID、用途、真实绝对目录、来源路径和正文 SHA-256。相同真实文件的不同路径合并；同名不同文件不覆盖，必须用 ID 选择。`run_task` 在启动执行器之前完成全部选择，正文与目录作为普通 ACP 文本一并传入。使用文本不要求执行器支持嵌入资源，也不向执行器暴露 Hub 的任务派发工具。

会话保存选定的正文快照，续聊重新传入，避免目录内容更新导致说明与调用记录不一致。配套文件仍从原目录实时读取，不属于快照。结果中的 `skills` 与 `skillTurn`，以及 transcript 中的 `skills_assigned` / `skills_turn_completed`，记录每轮传递情况；`skills-audit.jsonl` 记录发现、读取和选择，包括失败。关闭 `runsDir` 时不写磁盘日志。

仅支持本机可访问的技能包。没有安装依赖、复制登录状态或替换执行器原有技能加载机制。`compatibility` 为声明信息；模型是否实际遵守说明需通过任务产物验证。目录访问限制仅应用于 Hub 的 `read_skill`，不构成子 agent 的文件系统沙箱。

## 11. ZCode 执行器与安装入口（2026-12-06）

ZCode 通过本地适配器把指定版本的源码运行时映射到 ACP；它不是原生 `zcode acp`，也不是官方 ACP 发行版。通用 ACP 驱动仍不按 agent id 分支。默认模型为 `glm-5.3-flash`，复杂任务由调用方显式选择 `glm-5.4`。依赖、模型、权限和生命周期约定见 [ZCODE.md](ZCODE.md)。

安装后的主 agent 按 `list_agents → list_skills(cwd, query) → read_skill → run_task(skills)` 工作。`list_agents` 只检查注册表中的已知执行器；`list_skills` 使用约定目录及用户显式配置，返回本机真实目录。完整安装提示词和目录表见 [AGENT-SETUP.md](AGENT-SETUP.md)，避免在提示词里写死使用者的路径。
