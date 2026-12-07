# 法律、服务条款与接入边界

核对日期：**2026-12-06（America/Los_Angeles）**。这是项目接入说明，不是对某个账号或司法辖区的法律意见。官方页面会更新；下列日期是本次页面显示的版本，不代表未来仍有效。

## 1. 不把协议能力等同于使用授权

| 层次 | 需要判断什么 | 本项目的边界 |
|---|---|---|
| 法律法规 | 所在地、组织、数据及使用场景适用哪些法律 | 不能仅凭使用 ACP 判断合法或违法，也不能把服务商规则统称为法律 |
| 服务合同与平台政策 | 账号类型、认证方式、用途、地区、额度是否符合约定 | 接口能调用成功，不等于获得合同授权；账号处置也不自动等于违法认定 |
| 技术协议 | 客户端和 agent 能否交换请求与结果 | MCP、ACP 负责连接，不授予模型访问权，也不豁免上游条款 |

本次没有确定使用者的实际所在地、组织归属或数据类型，因此不列出未经适用性核实的国家法律结论。涉及个人数据、受保护资料或跨境传输时，需要按实际情况确认处理权限与适用规则。Anthropic 消费者条款也要求遵守适用法律，包括有关数据或软件出口的法律；这属于合同中的合规义务，不代表所有地区限制都来自法律。[消费者条款，第 3 节](https://www.anthropic.com/legal/consumer-terms)

## 2. 官方材料说明了什么

| 材料 | 本次可确认的内容 |
|---|---|
| [Claude Code 法律与合规说明](https://code.claude.com/docs/en/legal-and-compliance) | 区分消费者与商业协议。开发面向用户的产品或服务，应采用 Console API key 或支持的云渠道；不得代用户通过个人套餐凭据转发请求或收集中介 Claude.ai 凭据。托管未修改的 Claude Code 另有条件，并非一概禁止用户自行登录。 |
| [消费者条款](https://www.anthropic.com/legal/consumer-terms)，页面生效日 2025-10-08 | 约束个人服务使用、账号访问、允许用途及地区政策。账号凭据不可分享，账号持有人对活动负责。不要把“本地个人使用”当成自动豁免。 |
| [商业条款](https://www.anthropic.com/legal/commercial-terms)，页面生效日 2025-06-17 | 适用于 API key 等指定服务，并在合同条件下允许面向自己的用户提供产品。采用 API key 后仍须遵守相关限制，不是免审查或免封禁承诺。 |
| [Agent SDK 与 Claude 套餐说明](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)，页面日期 2026-10-30 | 页面说明：用套餐登录的 Agent SDK、`claude -p` 仍使用订阅额度；关联 Console 的 API key 可按相应套餐规则使用 API 额度。因此不能声称“所有 SDK 或非交互调用均禁止”。额度说明也不能代替具体产品接入授权。 |
| [Supported Regions Policy](https://www.anthropic.com/legal/supported-regions)，页面生效日 2026-11-12 | 涵盖应用、API 及支持的转售渠道；除使用者实际所在地，还规定组织及控制关系条件。换成 MCP、ACP 或 API key 不会消除这些条件。具体名单以原文为准。 |
| [Usage Policy](https://www.anthropic.com/legal/aup)，页面生效日 2026-11-12 | 同时覆盖应用、开发者平台及集成服务的用户；不同用途可能有额外要求。自动化工具仍受约束。 |
| [Claude Code MCP 文档](https://code.claude.com/docs/en/mcp) | 官方支持外部 MCP 工具及本地 stdio 服务。这说明连接方式受支持，不代表 Anthropic 对本项目或每个下游服务作出合规认证。 |

阅读时应区分“个人使用”“向其他用户提供服务”和“额度如何计算”。不能只摘取一条计费说明，就推导所有订阅中转都允许；也不能只看到开发者认证限制，就推导所有个人 SDK 使用都禁止。对具体商业部署仍有疑问时，应向服务商确认。

## 3. 本项目采用的接入方式

```text
User
  -> Official Claude Code / Codex MCP client
      -> acp-hub (local MCP server)
          -> ACP -> WorkBuddy / Codex / other configured agents
```

- Claude Code 作为 MCP 调用方，由官方客户端处理其自身认证。Hub 不需要读取或复制 Claude 的 OAuth token、Cookie 或登录会话。
- 当前内置执行器为 `codex`、`opencode`、`antigravity`、`workbuddy`。**不包含 Claude ACP 执行器，也未加入 Claude Agent SDK / Claude ACP adapter 依赖。**
- 技术上存在 [Claude ACP adapter](https://github.com/agentclientprotocol/claude-agent-acp)，但 adapter 的存在不是 Anthropic 对所有认证和部署方式的授权。本项目当前不采用它，是接入范围选择，不是认定 adapter 本身违法。
- WorkBuddy 默认模型为 `deepseek-v4.1-flash`，可显式选择 `hy4flash-free`。本机 Codex 的本地配置另设 `defaultAgent: workbuddy`；仓库内通用默认值仍是 `null`。
- 本项目不实现 Claude 订阅转 API、共享账号池、代理用户登录或绕过额度与账号限制。通用注册表仍可扩展；此说明不是阻止用户自行修改配置的技术机制。
- 下游服务各自的账号、费用、模型授权和数据规则仍需分别遵守。本次 Anthropic 条款核对不构成对 WorkBuddy、OpenAI 或其他提供方的全面合规审计。

## 4. 凭据、数据与执行权限

WorkBuddy 启动脚本可读取已有本地 API key，并仅通过子进程环境传给其 CLI。该处理不是 Claude 订阅凭据转发。不要把任何密钥放入注册表参数、任务提示词、提交文件或公开日志。

`permission: allow/reject` 只决定如何应答 agent 的工具权限请求，不表示服务商授权。`reject` 不阻止所有读文件和联网行为；`cwd` 只是工作目录，不能限制进程访问目录外的文件。需要隔离时使用适合任务的系统隔离措施。

提示词、读取的文件和任务结果可能发送给对应模型服务；结果还可能返回主客户端及其模型服务。本地中转不代表所有数据只留在本机。默认 `runs/` 记录请求、结果及 stderr，可能含文件原文；可设 `runsDir: null` 关闭。不要公开提交这些记录。

## 5. 已验证与未承诺

本次已验证 WorkBuddy 两个模型的真实响应，以及保存于本机 Codex MCP 配置中的默认调用路径，详细结果见[测试记录](TESTING.md)。本次未调用 Claude 模型来验证 ACP 执行器，也未重启桌面应用来证明当前聊天已加载 MCP 工具。

本机检查中，Codex 和 Claude Code 配置含 acp-hub；Claude Desktop 和 WorkBuddy 的 MCP 配置未含 acp-hub。它们是不同客户端，安装应用不等于注册 MCP；注册 MCP 调用方也不等于成为 ACP 执行器。这个记录是本机快照，不是仓库安装脚本会自动完成的动作。

**不能保证账号不会受限或被停用，也未评估封号概率。** 新增 Claude 执行器、改用订阅认证、开放多人服务、改变部署地区或更新上游版本之前，应重新核对对应官方条款与认证要求。
