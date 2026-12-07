# Install and discover agents and skills

Give the following prompt to a local coding agent. It installs the hub, discovers
registered executors and skill packages, and produces a usable local setup.
It does not assume that every supported CLI is installed or authenticated.
The MCP initialization response also supplies a short discovery-and-dispatch
workflow; clients that consume server instructions can use it after connecting.

## Copyable setup prompt

```text
Set up https://github.com/cfrs2005/acp-hub for this machine and the current MCP client.

1. Read README.md and docs/AGENT-SETUP.md. Use an existing checkout if present;
   preserve local changes. Otherwise clone into a suitable user-owned directory.
   Resolve the real checkout and Node executable paths; never copy another user's
   absolute paths. Install the locked dependencies with npm ci (Node.js 20+).

2. Register server.mjs as a local stdio MCP server in the current client's supported
   configuration, using absolute paths. Preserve unrelated MCP entries. Prefer the
   client's own registration command. Keep credentials out of arguments and config.
   Reconnect that MCP connection if the client still shows the old tool list.

3. Call acp-hub list_agents. Record agent id, resolved executable, availability and
   model defaults. Availability is an executable check, not proof of login or a
   complete runtime. Do not assume the hub found all installed applications.
   For unavailable entries, use command -v for the documented CLI names and check
   the bounded installation locations in this guide. Add a local override only
   when the executable and its ACP launch method are verified. Never scan the
   entire home directory or print authentication files. Do not install every agent.
   ZCode uses a local embedding adapter; follow docs/ZCODE.md and build its runtime
   with Node.js 24+ before calling it. Do not assume `zcode acp` exists.

4. Use the intended task's absolute project directory (normally the repository
   root) as cwd. Call list_skills({cwd, query}) with short task-related keywords.
   If no match, retry without query to inspect metadata, conflicts and warnings;
   this is substring search, not semantic search. Do not dump all skill bodies.
   The catalog returns id, name, description, directory, skillFile and sha256.
   A skill's installation source does not restrict which executor may use it.

5. For a relevant skill, call read_skill({cwd, id}). Resolve referenced files through
   read_skill({cwd, id, path}) or the returned absolute directory. Check declared
   compatibility and needed tools. Skill text does not install tools or copy login
   state. If names conflict, select the intended exact id from its source directory;
   never silently choose the first same-named skill. IDs are machine-local path
   identifiers: discover again on another machine rather than copying an old id.

6. If an expected skill is missing, inspect only the conventional roots listed in
   this guide and explicit user-supplied paths. Confirm SKILL.md exists. Add extra
   roots to the gitignored acp-hub.config.json under skillRoots, preserving existing
   settings. A non-null skillRoots array REPLACES user defaults, so include any
   default roots still needed. Project roots under cwd are still scanned.
   Hub does not search parent directories or plugin caches automatically. Do not
   copy or rename installed skills just to make them visible.

7. When the user has authorized a task, call run_task with agent, cwd, prompt and
   skills: [exact ids]. Describe the goal, scope and expected output. The hub sends
   the selected SKILL.md snapshots and their absolute directories to the executor;
   the executor uses its own file tools for scripts, references and assets there.
   For ZCode use the default glm-5.3-flash normally; explicitly select glm-5.4 for
   complex work. Use reply_task for follow-up and close_task when finished.
   Verify the actual output. Returned skills records show what was provided,
   not proof that the model complied. A new task is needed to change selected skills.

8. Validate installation with list_agents, list_skills and one read_skill call.
   Run npm run skills-check and npm run config-check -- --offline. A live task may
   spend provider quota; use it when model execution is within the user's request.
   Report available executors, usable skill directories and any specific blocker.
   Keep local paths in the local report only. Do not publish local configs, catalogs,
   transcripts, credentials, account identifiers or copied skill contents to Git.
```

For an already installed hub, the short task prompt is:

```text
Use acp-hub for this task. First call list_agents and list_skills with this project's
absolute cwd and relevant keywords. Read the matching skill, resolve any name
conflict by its directory, and pass its exact id in run_task.skills. Tell the
executor to use the supplied skill directory for references, scripts and assets.
Verify its output and close the session. Do not guess paths or copy skill files.
```

## Executor discovery

`list_agents` inspects the built-in registry plus local `agents` overrides. It is
not an operating-system application inventory. `resolved` is the hub launcher;
`requiredCommand`, where present, is an additional prerequisite.

| Agent | How the hub finds/launches it | What to inspect if missing |
|---|---|---|
| Codex | Repository `node_modules/.bin/codex-acp` | Run `npm ci`; authentication stays with Codex |
| OpenCode | `opencode` on PATH, arguments `acp` | `command -v opencode`; verify the installed version supports ACP |
| Antigravity | `agy` on PATH, arguments `acp` | `command -v agy` |
| WorkBuddy / CodeBuddy | Hub wrapper and the desktop app's packaged CLI | On macOS: `/Applications/WorkBuddy.app`, `/Applications/WorkBuddy AI.app`, `~/Applications/WorkBuddy.app`; other location: `WORKBUDDY_CLI` |
| ZCode | Hub adapter; `zcode` on PATH is a prerequisite | `command -v zcode`; source checkout and built embedding bundle as described in [ZCODE.md](ZCODE.md) |
| Claude Code | MCP caller; not a built-in ACP executor | `command -v claude` for client setup; its local skills can still be discovered |

Bare commands are searched on PATH plus `~/.local/bin`, `/opt/homebrew/bin`,
`/usr/local/bin`, and the hub's Node directory. Custom installs belong in local
configuration, not source edits. MCP registration does not log in to providers.

## Skill directory map

These are the **hub's default search paths**, not a claim that every native agent
loads all of them. `~` means the account running the MCP server; project paths are
relative to the exact `cwd` passed to the tool. Directories that do not exist are
skipped. Each package must contain `SKILL.md` with `name` and `description`.

| Ecosystem | User-level roots searched by Hub | Roots under task cwd |
|---|---|---|
| Shared / Codex | `~/.agents/skills`, `~/.codex/skills` | `.agents/skills`, `.codex/skills` |
| Claude Code | `~/.claude/skills` | `.claude/skills` |
| WorkBuddy / CodeBuddy | `~/.codebuddy/skills` | `.codebuddy/skills` |
| OpenCode | `~/.config/opencode/skills` | `.opencode/skills` |
| Gemini CLI | `~/.gemini/skills` | `.gemini/skills` |
| Antigravity | `~/.gemini/config/skills`, `~/.gemini/antigravity-cli/skills`, `~/.gemini/antigravity/skills` (legacy), plus `~/.gemini/skills` | `.agents/skills`, `.agent/skills` (legacy) |
| ZCode | `~/.zcode/skills`, plus `~/.agents/skills` | `.zcode/skills`, `.agents/skills` |

Hub also searches nested synchronization folders, up to its documented scan limits,
and deduplicates symlink aliases. It does not search `.trash`, `.git` or
`node_modules`. Native Codex/Claude/OpenCode/Antigravity/ZCode may additionally
search ancestors; Hub currently only searches roots directly under the given cwd.
Use the repository root as cwd when its skills should apply. For custom `CODEX_HOME`,
`XDG_CONFIG_HOME`, managed directories such as `/etc/codex/skills`, or plugin caches,
add the actual skill root explicitly to `skillRoots`. Cloud-only/plugin-tool skills
are not automatically portable to a local executor.

Example local override (replace placeholders, and retain the desired defaults):

```json
{
  "skillRoots": ["~/.agents/skills", "~/.claude/skills", "~/.zcode/skills", "/absolute/path/to/team-skills"],
  "agents": {
    "opencode": {"command": "/absolute/path/to/opencode", "args": ["acp"]}
  }
}
```

## Reference sources

Directory conventions checked on 2026-12-06; verify again after upstream changes.
Hub's exact list is implemented in [skills.mjs](../skills.mjs).

- [Codex skill locations](https://developers.openai.com/codex/skills): shared `.agents/skills`, managed and bundled sources. Hub also searches `.codex/skills` for existing local installations.
- [Claude Code skill locations](https://code.claude.com/docs/en/skills): personal/project `.claude/skills`, including synced packages.
- [OpenCode skill discovery](https://opencode.ai/docs/skills/): user `.config/opencode/skills` and project `.opencode/skills`, plus compatibility roots.
- [Antigravity skill locations](https://antigravity.google/docs/skills/): current, CLI and legacy directories differ.
- [Gemini CLI skills](https://geminicli.com/docs/cli/skills/).
- [CodeBuddy skills](https://www.codebuddy.ai/docs/ide/Features/Skills).
- [ZCode source at the validated revision](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/adapters/src/skills/roots.ts): `.zcode/skills` and `.agents/skills`.
