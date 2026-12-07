# acp-hub

[中文说明](README.zh-CN.md)

A local **stdio MCP server** that lets Claude Code (or any MCP client) act as the "brain" and dispatch work to coding CLI agents — **Codex**, **OpenCode**, **Antigravity** and **WorkBuddy** — as sub-agents over the official **Agent Client Protocol (ACP)**.

- **MCP** (Model Context Protocol) is how Claude Code talks to external tools. To Claude Code, acp-hub is just an MCP toolbox.
- **ACP** (Agent Client Protocol) is JSON-RPC over stdio between an editor/client and a coding agent. acp-hub is the ACP *client*; each coding CLI is an ACP *agent* child process.

No terminal scraping or private APIs: each agent owns model authentication. The WorkBuddy launcher can pass an existing local API key through the child environment without putting it in arguments or registry data.

```
Claude Code ──MCP──▶ acp-hub ──ACP──▶ codex-acp ──▶ codex app-server
                              ├─ACP──▶ opencode acp
                              ├─ACP──▶ agy acp (Antigravity)
                              └─ACP──▶ WorkBuddy CodeBuddy --serve --acp
```

Code layout: `server.mjs` (MCP tools, `@modelcontextprotocol/sdk`) → `acp-client.mjs` (generic ACP driver, `@agentclientprotocol/sdk`) → `agents.mjs` (agent registry, plain data) + `config.mjs` (optional local config). The ACP driver never branches on agent id; adding an agent is one data entry.

Design notes: [docs/DESIGN.md](docs/DESIGN.md) (Chinese). Test record: [docs/TESTING.md](docs/TESTING.md) (Chinese).

## Account terms and integration scope

Claude Code acts as an MCP client here; this release does not register Claude as an ACP executor or add a Claude adapter dependency. Protocol support is separate from account authorization. See [legal, account and data boundaries](docs/COMPLIANCE.md) (Chinese, checked 2026-12-06) for official sources, subscription/API distinctions and the current local setup. This project does not guarantee protection against account restrictions.

## Requirements

- Node.js >= 20 (developed and tested on Node 22, macOS arm64).
- The agent CLIs you want to use, installed and **already logged in** with their own CLI:

| id | launched as | prerequisite |
|---|---|---|
| `codex` | `node_modules/.bin/codex-acp` (installed by `npm install`; the official [`@agentclientprotocol/codex-acp`](https://www.npmjs.com/package/@agentclientprotocol/codex-acp) adapter, which spawns `codex app-server`) | a Codex login in `~/.codex` (run `codex login` once) |
| `opencode` | `opencode acp` | `opencode` on `PATH`, logged in to a provider |
| `antigravity` | `agy acp` | Antigravity CLI `agy` on `PATH`, logged in |
| `workbuddy` | `scripts/workbuddy-acp.sh` → packaged CodeBuddy | local WorkBuddy app and existing CLI authentication or API key |

acp-hub never logs in on an agent's behalf; if `session/new` fails for auth reasons the error lists the agent's advertised auth methods.

## Install

```bash
git clone https://github.com/cfrs2005/acp-hub.git
cd acp-hub
npm install
claude mcp add -s user acp-hub -- node /path/to/acp-hub/server.mjs
claude mcp get acp-hub        # should show Connected
```

Any other MCP client can launch `node /path/to/acp-hub/server.mjs` as a stdio server. stdout carries MCP only; logs go to stderr.

## WorkBuddy

The built-in `workbuddy` agent uses native ACP. Its default model is `deepseek-v4.1-flash`; select `hy4flash-free` with `run_task`'s `config: {"model":"hy4flash-free"}`. Both IDs have been verified with real requests; `hy4-flash-free` is not the product ID.

The registry finds WorkBuddy under `/Applications/WorkBuddy.app`, `/Applications/WorkBuddy AI.app`, or `~/Applications/WorkBuddy.app`. Set `WORKBUDDY_CLI` in the hub's launch environment for another packaged `cli/bin/codebuddy` path. Authentication uses an existing `CODEBUDDY_API_KEY`, then the file specified by `WORKBUDDY_API_KEY_FILE` (default `~/.config/workbuddy/api-key`), then the CLI's own login. An app login alone does not prove CLI authentication.

CodeBuddy 2.181.0 requires `--serve --acp`; `--acp` alone exits before initialization. ACP still uses stdio. The accompanying HTTP server binds to a random loopback port with password authentication and exits with the session. The launcher uses `default` permission mode, `--setting-sources none`, and an empty strict MCP configuration so global permission grants and recursive MCP connections do not bypass the hub. Global settings are untouched.

The existing `workbuddy-orchestrator` skill can define bounded prompts and review the results; `acp-hub` supplies the transport and session lifecycle. There is no need to wrap the one-shot `wb-run.sh` output as ACP.

```json
{
  "agent": "workbuddy",
  "cwd": "/absolute/path/to/project",
  "prompt": "Inspect the project. Do not edit files.",
  "permission": "reject"
}
```

To change the persistent default, set `agents.workbuddy.defaultConfig.model` in the local hub config. `list_agents` reports `defaultConfig` and checks both the launcher and its `requiredCommand`; availability means executable presence, not successful authentication. `requiredCommand` is an optional prerequisite executable for wrapper-based agents, resolved like `command`.

Validate with `npm run smoke -- --agent workbuddy`, `npm run mcp-check -- --agent workbuddy`, `npm run model-check -- --only workbuddy`, `npm run write-check -- --only workbuddy`, and `npm run config-check -- --only workbuddy`. On macOS, `npm run workbuddy-lifecycle-check` also checks HTTP authentication, cancellation and process cleanup.

## Local Codex registration

Set `defaultAgent: "workbuddy"` and `agents.workbuddy.defaultConfig.model: "deepseek-v4.1-flash"` in the local hub config. Then `run_task` can omit both the agent and model.

Register with `codex mcp add acp-hub --env ACP_HUB_CONFIG=/absolute/path/to/acp-hub/acp-hub.config.json -- /absolute/path/to/node /absolute/path/to/acp-hub/server.mjs`.

`npm run codex-mcp-check` reads the saved entry via `codex mcp get acp-hub --json`, starts that exact transport, and verifies a real file read using the defaults, a follow-up, and cleanup. This checks the saved configuration and MCP channel; it does not prove tool hot-reload in an already open Codex chat.

## MCP tools

| tool | arguments | returns |
|---|---|---|
| `list_agents` | — | registry, whether each executable resolves, open handles, effective settings |
| `run_task` | `agent`, `prompt`, `cwd` (absolute), `permission?`, `timeout_sec?` (default 600), `config?` | `{ handle, agent, sessionId, config, stopReason, reply, toolCalls[], permissionRequests[], durationMs, transcript, agentInfo }` |
| `reply_task` | `handle`, `prompt`, `permission?`, `timeout_sec?` | next turn in the same session |
| `close_task` | `handle` | closes the session and kills the agent process |

- Sessions stay alive between turns; idle sessions are closed after 15 minutes (`idleTimeoutSec`); all children are killed when the server exits.
- On timeout acp-hub sends `session/cancel` and returns `stopReason: "timeout"`. WorkBuddy 2.181.0 retains cancellation state, so its built-in `closeOnTimeout: true` also closes the session and returns `sessionClosed: true`; start a new `run_task` to continue. Other agents keep their sessions by default.
- `config` picks a model or other session option: `{configId: value}`, e.g. codex `{"model":"gpt-6.2-sol","reasoning_effort":"high"}`, opencode `{"model":"opencode-go/glm-5.3"}`, antigravity `{"model":"gemini-pro-orchestrator"}` (model ids depend on your accounts and CLI versions). Ids and values are validated against the `configOptions` the agent advertises in `session/new`; a wrong id or value fails before any prompt is sent and the error lists the valid ones. **Session mode cannot be changed through `config`** (it would bypass the permission gate). The result's `config` shows the final value of every option.
- Every JSON-RPC message (plus agent stderr) is appended to `runs/<timestamp>-<agent>.jsonl` unless transcripts are disabled.

## Permissions — read this

When an agent wants to edit a file or run a command it sends ACP `session/request_permission`; acp-hub answers it according to `permission`:

- `"allow"` (**the default**) — picks an allow option. The sub-agent **will modify files in `cwd` and run commands** without a human in the loop.
- `"reject"` — picks a reject option, so permission-gated writes and commands are refused (effectively read-only).

Change the default with `defaultPermission` in the config file (below). Every request and the answer given are returned in `permissionRequests[]` for the brain to audit.

The gate only works if each agent actually asks. Out of the box Codex (mode `agent`) and OpenCode both auto-approve edits, so the built-in registry:

- sets Codex's session mode to `read-only` right after `session/new` (`sessionMode: "read-only"`), and
- injects `OPENCODE_CONFIG_CONTENT` with `edit/bash/webfetch/external_directory: "ask"` into the OpenCode child process only (your global OpenCode config is untouched).

Antigravity asks by default. **If you override `sessionMode` or `env` for these agents in your config, `reject` silently stops working for them.**

WorkBuddy pins `default` mode and disables inherited settings. Overriding its `args` or `sessionMode` can also bypass permission requests.

Further caveats:
- Reading files usually needs no permission at all; `reject` is not a sandbox. `cwd` is a working directory, not an access boundary; no container or VM is provided. Prefer a dedicated git worktree or temp dir.
- Under `read-only`, Codex is expected to ask before network access too, so with `reject` it likely cannot reach the network (not verified).
- Transcripts in `runs/` contain whatever the agents read, including file contents. There is no automatic cleanup; set `runsDir: null` to disable them.
- Sub-agents load their own user-level instruction files (e.g. a global `AGENTS.md`), which can make them behave as if they were the main agent. Say explicitly in the prompt that they are a sub-agent.

## Configuration (optional)

Everything has a built-in default; no file is needed. The first file found wins:

1. `$ACP_HUB_CONFIG` (must exist if set)
2. `acp-hub.config.json` in the repo root (gitignored)
3. `~/.config/acp-hub/config.json`

Start from [`acp-hub.config.example.json`](acp-hub.config.example.json). Unknown keys are an error, so typos fail at startup.

| key | default | meaning |
|---|---|---|
| `defaultAgent` | `null` | agent used when omitted from run_task; null requires an explicit choice |
| `defaultPermission` | `"allow"` | default for `permission` in `run_task` / `reply_task` (`"allow"` or `"reject"`); the tool schema and description follow it |
| `runsDir` | `"runs"` | transcript directory (relative paths resolve against the config file's directory); `null` or `false` disables transcripts |
| `idleTimeoutSec` | `900` | idle sessions are closed after this many seconds |
| `defaultTimeoutSec` | `600` | default `timeout_sec` per turn (max 3600) |
| `initTimeoutSec` | `120` | timeout for spawn + `initialize` + `session/new` |
| `agents` | `{}` | per-id overrides merged over the built-in registry |

`agents` entries accept `command`, `requiredCommand`, `args`, `env`, `sessionMode`, `closeOnTimeout`, `defaultConfig`. Each field you give replaces the built-in field as a whole (so overriding `env` drops the built-in `env`); a new id needs at least `command`; `null` removes a built-in agent. A `command` containing `/` is resolved against the config file's directory; a bare name is looked up on `PATH` (plus `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` and Node's own directory, because GUI-launched MCP hosts often get a minimal `PATH`).

```json
{
  "defaultPermission": "reject",
  "runsDir": null,
  "agents": {
    "opencode": { "command": "/opt/homebrew/bin/opencode" },
    "antigravity": null,
    "my-agent": { "command": "my-agent", "args": ["acp"], "defaultConfig": { "model": "some-model" } }
  }
}
```

`defaultConfig` is applied before the first prompt; `run_task`'s `config` overrides it key by key.

## Tests

Live checks talk to real agents and spend model quota. Agent tasks run in fresh temp directories. `config-check -- --offline` does not call models. `--agent` / `--only` restricts to one agent.

```bash
npm run smoke          # node scripts/smoke.mjs [--agent id]       direct ACP, no MCP: PONG, read a file, multi-turn (opencode)
npm run mcp-check      # node scripts/mcp-check.mjs [--agent id]   over MCP: tools/list, list_agents, run_task, reply_task, close_task
npm run model-check    # node scripts/model-check.mjs [--only id]  config.model really applied; bad id/value and mode changes refused
npm run write-check    # node scripts/write-check.mjs [--only id]  default allow really writes; permission=reject blocks writes
npm run config-check   # node scripts/config-check.mjs [--only id] [--offline]  bad configs refused; defaultPermission=reject honored
```

Model ids in `model-check` are the ones available to the author's accounts; edit the `POSITIVE` list for yours. Results of the reference run are in [docs/TESTING.md](docs/TESTING.md).

## Limitations

- Tool calls are synchronous: a long task holds one brain tool call until the turn ends or times out.
- Upstream sensitive: `codex-acp` pins its own `@openai/codex` version, and each agent's ACP implementation changes between releases.
- Stop reasons after a rejected permission differ per agent (`cancelled` for Codex / OpenCode, `end_turn` for Antigravity).

## License

[MIT](LICENSE)
