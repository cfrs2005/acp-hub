<h1 align="center">acp-hub</h1>

<h3 align="center">One MCP entry point. Multiple coding agents.</h3>

<p align="center">
  Connect <strong>Codex · OpenCode · Antigravity · WorkBuddy · ZCode</strong><br>
  Dispatch tasks, continue conversations, and share local skills over ACP.
</p>

<p align="center">
  <a href="package.json"><img src="https://img.shields.io/badge/version-0.1.0-6366f1?style=flat-square" alt="Version 0.1.0"></a>
  <a href="#requirements"><img src="https://img.shields.io/badge/Node.js-%E2%89%A520-339933?style=flat-square" alt="Node.js 20 or newer"></a>
  <a href="#how-it-works"><img src="https://img.shields.io/badge/protocol-MCP_%E2%86%92_ACP-0ea5e9?style=flat-square" alt="MCP to ACP"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-f59e0b?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#agent-start"><strong>Setup prompt</strong></a> ·
  <a href="#quick-start">Manual setup</a> ·
  <a href="#features">Features</a> ·
  <a href="#shared-skills">Shared skills</a> ·
  <a href="#mcp-tools">MCP tools</a> ·
  <a href="#documentation">Documentation</a>
</p>

---

<a id="agent-start"></a>

## Let your AI agent install and use it

Give this prompt to your local coding agent to check the environment, install the hub, and register MCP. AI agents can start here and read the reference sections only as needed.

```text
Install https://github.com/cfrs2005/acp-hub using docs/AGENT-SETUP.md. Preserve existing
configuration and use this machine's actual paths. After registration, call
list_agents to find available executors, then list_skills with my project's cwd to
find installed skills and their absolute directories. Read relevant skills, resolve
same-name conflicts by source, and pass their ids in run_task.skills for authorized
tasks. Run npm run skills-check and npm run config-check -- --offline, then report
available executors, skills, and blockers. Installation alone does not authorize
other development tasks or model spending. Do not copy credentials, private configs,
catalogs or transcripts into Git.
```

The [complete setup prompt and directory map](docs/AGENT-SETUP.md) cover Codex,
Claude Code, OpenCode, Antigravity, Gemini CLI, WorkBuddy/CodeBuddy and ZCode. The
hub detects registered launchers and skill roots; it does not install or log in to
all agents automatically.


### Already installed? Assign a task

Replace `<absolute project path>` and `<task and acceptance criteria>` with the actual task details:

```text
Use acp-hub in <absolute project path> for this authorized task:
<task and acceptance criteria>.
Call list_agents to check executors and defaults, then list_skills with the project
cwd. Read relevant skills and resolve same-name conflicts by source and exact ID.
If no skill applies, omit skills. Use run_task with the allowed file scope,
constraints, and validation commands. If this task already has an open session,
continue with reply_task instead of starting a duplicate.
Inspect actual files and validation results; the executor's report alone is not
proof of success. Finish with close_task and report changes, checks, and blockers.
```

ACP execution does not require the `workbuddy-orchestrator` skill. Select task-specific skills only when relevant.

---

<a id="features"></a>

## One hub for your coding agents

acp-hub is a local **stdio MCP server**. Let Claude Code, Codex, or another MCP client plan the work, then dispatch tasks to local coding CLIs over the **Agent Client Protocol (ACP)**.

| Capability | What it does |
| :--- | :--- |
| **🤝 Multiple agents** | Built-in launcher definitions for five executors; add or override agents through local configuration. |
| **🧩 Shared local skills** | Discover skills, resolve same-name conflicts, and pass instructions with absolute directories to an executor. |
| **💬 Ongoing conversations** | Start a task, send follow-ups, and close the session; idle processes are cleaned up automatically. |
| **🎛️ Per-task models** | Choose from the executor's advertised models and options, validated before a prompt is sent. |
| **🔐 Permission responses** | Allow or reject permission requests raised by an executor; this is not sandbox isolation. |
| **📝 Optional local records** | Keep session transcripts and skill assignment records, or disable disk logging. |

<a id="how-it-works"></a>

## How it works

```text
Claude Code / Codex / ... ──MCP──▶ acp-hub ──ACP──▶ Codex (codex-acp)
                                           ├─ACP──▶ OpenCode
                                           ├─ACP──▶ Antigravity
                                           ├─ACP──▶ WorkBuddy (CodeBuddy)
                                           └─ACP──▶ ZCode (local adapter)
```

- **MCP** connects the controlling agent to the hub's task and skill tools.
- **ACP** connects the hub to coding CLIs through structured messages over stdio. No terminal scraping.
- Each executor uses its own CLI authentication. ZCode requires a locally built adapter; see [ZCode setup](docs/ZCODE.md).

<a id="quick-start"></a>

## Manual setup reference

<a id="requirements"></a>

### Requirements

- Node.js >= 20 (developed and tested on Node 22, macOS arm64).
- The agent CLIs you want to use, installed and **already logged in** with their own CLI:

| id | launched as | prerequisite |
|---|---|---|
| `codex` | `node_modules/.bin/codex-acp` (installed by `npm install`; the official [`@agentclientprotocol/codex-acp`](https://www.npmjs.com/package/@agentclientprotocol/codex-acp) adapter, which spawns `codex app-server`) | a Codex login in `~/.codex` (run `codex login` once) |
| `opencode` | `opencode acp` | `opencode` on `PATH`, logged in to a provider |
| `antigravity` | `agy acp` | Antigravity CLI `agy` on `PATH`, logged in |
| `workbuddy` | `scripts/workbuddy-acp.sh` → packaged CodeBuddy | local WorkBuddy app and existing CLI authentication or API key |
| `zcode` | `scripts/zcode-acp.sh` → local embedding adapter | installed `zcode`, Node.js 24+, built runtime and CLI login; see [ZCode setup](docs/ZCODE.md) |

acp-hub never logs in on an agent's behalf; if `session/new` fails for auth reasons the error lists the agent's advertised auth methods.

### Install

```bash
git clone https://github.com/cfrs2005/acp-hub.git
cd acp-hub
npm ci
claude mcp add -s user acp-hub -- node /path/to/acp-hub/server.mjs
claude mcp get acp-hub        # should show Connected
```

Any other MCP client can launch `node /path/to/acp-hub/server.mjs` as a stdio server. stdout carries MCP only; logs go to stderr.

## WorkBuddy

The built-in `workbuddy` agent uses native ACP. Its model list is pinned in the registry (`models`) to `hy4flash-free` (default) and `deepseek-v4.1-flash`; select the latter with `run_task`'s `config: {"model":"deepseek-v4.1-flash"}`. Any other value, including ids the CLI itself advertises, is refused before the prompt and the error lists the pinned ids. The pin exists because the CLI's advertised list depends on a remote fetch that can fail, while `session/set_config_option` accepts any string and a bad id only fails at prompt time. `hy4-flash-free` is not the product ID. Override or drop the list with `agents.workbuddy.models` in the local hub config (`null` falls back to the advertised options). The result's `configSource.model` is `agent-reported` when the CLI's session state confirms the model; that is the CLI's claim, not proof of which backend served the reply.

The registry finds WorkBuddy under `/Applications/WorkBuddy.app`, `/Applications/WorkBuddy AI.app`, or `~/Applications/WorkBuddy.app`. Set `WORKBUDDY_CLI` in the hub's launch environment for another packaged `cli/bin/codebuddy` path. The CLI authenticates only through `CODEBUDDY_AUTH_TOKEN`; the wrapper uses an existing `CODEBUDDY_AUTH_TOKEN`, then a legacy `CODEBUDDY_API_KEY` value, then the file specified by `WORKBUDDY_API_KEY_FILE` (default `~/.config/workbuddy/api-key`), then the CLI's own login. An app login alone does not prove CLI authentication.

CodeBuddy 2.181.0 requires `--serve --acp`; `--acp` alone exits before initialization. ACP still uses stdio. The accompanying HTTP server binds to a random loopback port with password authentication and exits with the session. The launcher uses `default` permission mode, `--setting-sources none`, and an empty strict MCP configuration so global permission grants and recursive MCP connections do not bypass the hub. Global settings are untouched.

The `workbuddy-orchestrator` skill is not required. The hub handles transport, permission responses, and session lifecycle; the caller defines task scope and verifies results. There is no need to wrap the one-shot `wb-run.sh` output as ACP.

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

Set `defaultAgent: "workbuddy"` in the local hub config. Then `run_task` can omit both the agent and model (the registry default is `hy4flash-free`; `agents.workbuddy.defaultConfig.model` changes it).

Register with `codex mcp add acp-hub --env ACP_HUB_CONFIG=/absolute/path/to/acp-hub/acp-hub.config.json -- /absolute/path/to/node /absolute/path/to/acp-hub/server.mjs`.

`npm run codex-mcp-check` reads the saved entry via `codex mcp get acp-hub --json`, starts that exact transport, and verifies a real file read using the defaults, a follow-up, and cleanup. This checks the saved configuration and MCP channel; it does not prove tool hot-reload in an already open Codex chat.

<a id="mcp-tools"></a>

## MCP tools

| tool | arguments | returns |
|---|---|---|
| `list_agents` | — | registry, whether each executable resolves, open handles, effective settings |
| `list_skills` | `cwd?`, `query?` | metadata, absolute directories, conflicts, warnings |
| `read_skill` | `id`, `cwd?`, `path?` | instructions or a bundled text file, absolute path, SHA-256 |
| `run_task` | `agent`, `prompt`, `cwd` (absolute), `permission?`, `timeout_sec?` (default 600), `config?`, `skills?` | `{ handle, agent, sessionId, config, stopReason, reply, toolCalls[], permissionRequests[], durationMs, transcript, agentInfo, skills, skillTurn }` |
| `reply_task` | `handle`, `prompt`, `permission?`, `timeout_sec?` | next turn in the same session |
| `close_task` | `handle` | closes the session and kills the agent process |

- Sessions stay alive between turns; idle sessions are closed after 15 minutes (`idleTimeoutSec`); all children are killed when the server exits.
- On timeout acp-hub sends `session/cancel` and returns `stopReason: "timeout"`. WorkBuddy 2.181.0 retains cancellation state, so its built-in `closeOnTimeout: true` also closes the session and returns `sessionClosed: true`; start a new `run_task` to continue. ZCode also closes on timeout. Other agents keep their sessions by default.
- `config` picks a model or other session option: `{configId: value}`, e.g. codex `{"model":"gpt-6.2-sol","reasoning_effort":"high"}`, opencode `{"model":"opencode-go/glm-5.3"}`, antigravity `{"model":"gemini-pro-orchestrator"}` (model ids depend on your accounts and CLI versions). Ids and values are validated against the `configOptions` the agent advertises in `session/new`; a wrong id or value fails before any prompt is sent and the error lists the valid ones. **Session mode cannot be changed through `config`** (it would bypass the permission gate). The result's `config` shows the final value of every option.
- Every JSON-RPC message (plus agent stderr) is appended to `runs/<timestamp>-<agent>.jsonl` unless transcripts are disabled.

<a id="shared-skills"></a>

## Shared skills

The controlling agent can discover local skills and pass them to an executor through this same MCP server:

- `list_skills({cwd?, query?})`: synchronously returns metadata, stable IDs, canonical absolute `directory` / `skillFile`, source aliases, `sha256`, conflicts and scan warnings. Query matches names/descriptions. Pass the task's absolute `cwd` to include project skills.
- `read_skill({id, cwd?, path?})`: reads `SKILL.md` by default, or a relative UTF-8 resource inside that skill. Returns content and the resource hash. Traversal, escaping symlinks, binary files and files over 256 KiB are rejected.
- `run_task({agent, cwd, prompt, skills: [idOrUniqueName], ...})`: resolves all selections before starting the agent, rejects missing or ambiguous skills, and injects each selected skill's full instructions, absolute directory and hash into the ACP prompt. A unique exact name can be used directly without a preceding list call.

No skills are selected by default. Select at most 16, with a combined 512 KiB instruction budget. Same physical files are deduplicated through symlinks. Different files with the same name remain separate choices, even if their content matches; use exact IDs from `conflicts`. Malformed skills produce warnings. Discovery does not run scripts.

Default user roots include the shared, Codex, Claude, CodeBuddy, OpenCode, Gemini, Antigravity and ZCode skill directories; see the [complete directory map](docs/AGENT-SETUP.md#skill-directory-map). Project roots: `.agents/skills`, `.claude/skills`, `.codex/skills`, `.codebuddy/skills`, `.opencode/skills`, `.gemini/skills`, `.agent/skills`, `.zcode/skills` directly under `cwd`; parent directories are not searched. Nested sync directories are supported; trash, Git metadata and dependencies are excluded. Choose trusted project skills because they become task instructions.

Configure `skillRoots: null` for the default user roots, `[]` for project roots only, or a path array to replace user roots. Relative paths resolve against the configuration file; `~/` is expanded. Additional plugin caches must be explicitly configured. Omitting `cwd` on discovery/reading searches user roots only.

The executor receives the directory explicitly and uses its own file tools for references, scripts and assets. `read_skill` belongs to the controlling MCP client, not automatically to the executor. This version assumes a shared local filesystem; it does not install dependencies, transfer credentials, or disable the executor's native skill discovery. `compatibility` is declared information, not a verified capability check. Skill instructions do not grant permissions.

`SKILL.md` is pinned at task start and re-sent on every `reply_task` turn; start a new task to change skills. Its hash covers only that file; supporting files remain live. Each turn returns `skills` metadata with `delivery: "prompt"` and `skillTurn`. These fields prove what was provided, not model compliance. Discovery, reads and task selections are recorded in `runsDir/skills-audit.jsonl`; assignments and completion are recorded in the session transcript. `runsDir: null` disables disk records, while results still include skill metadata. Prompt transcripts contain the skill instructions.

Run `npm run skills-check` for offline discovery, boundary, conflict and MCP/ACP transport checks. Run `npm run skills-live-check` for a real WorkBuddy test that reads a random value from the assigned skill's bundled reference, writes a proof file, and reuses the pinned instructions on the next turn. Use `-- --agent <id>` to test another executor. Live evidence is retained under `runs/skills-live-*`.

## Account terms and integration scope

Claude Code acts as an MCP client here; this release does not register Claude as an ACP executor or add a Claude adapter dependency. Protocol support is separate from account authorization. See [legal, account and data boundaries](docs/COMPLIANCE.md) (Chinese, checked 2026-12-06) for official sources, subscription/API distinctions and the current local setup. This project does not guarantee protection against account restrictions.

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
| `skillRoots` | `null` | user skill search roots; null = defaults, [] = project roots only |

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

<a id="documentation"></a>

## Documentation

The setup and ZCode guides are in English. Design notes, test records, and account boundaries are in Chinese.

| Guide | Contents |
| :--- | :--- |
| [Agent setup](docs/AGENT-SETUP.md) | Copyable installation prompt, client registration, and skill directory map. |
| [Design](docs/DESIGN.md) | MCP → ACP architecture, module responsibilities, and extension points. |
| [ZCode integration](docs/ZCODE.md) | Local runtime build, version requirements, and configuration. |
| [Test record](docs/TESTING.md) | Recorded checks, results, and validation limits. |
| [Account and data boundaries](docs/COMPLIANCE.md) | Integration scope, account terms, and data flow. |

Code map: `server.mjs` (MCP tools) → `acp-client.mjs` (ACP driver) → `agents.mjs` (agent registry) and `config.mjs` (local configuration). The ACP driver does not branch on agent IDs.

## License

[MIT](LICENSE)
