# ZCode integration

`agent: "zcode"` runs the installed ZCode CLI runtime through an ACP adapter. The
existing MCP `run_task`, `reply_task`, and `close_task` tools remain the entry points.

## Model policy

- Normal tasks: omit `config.model`; the default is `glm-5.3-flash`.
- Complex implementation, architecture, or investigation: explicitly pass
  `config: {"model":"glm-5.4"}`.
- The caller chooses task complexity. There is no keyword classifier or automatic
  escalation after a failed request.
- Lowercase hub IDs map to the account catalog's `GLM-5.3-Flash` and `GLM-5.4`.
  The adapter uses the configured provider, validates availability, and checks the
  applied selection. Unknown models fail before the prompt is sent.
- Choosing a model for a hub session does not change the user's standalone CLI
  default.

```json
{
  "agent": "zcode",
  "cwd": "/absolute/path/to/worktree",
  "prompt": "Implement the requested change and verify it.",
  "config": { "model": "glm-5.4" }
}
```

The hub's overall default agent remains unchanged. Select `zcode` explicitly.

## Installation and compatibility

Validated with ZCode repository version 4.0.0, CLI 0.18.0, source commit
`a4b4445141eb7d3b3e99eada9292775383bfc44e`, Node 24.14.0 on macOS arm64.

The official `app-server` uses the desktop host's provider setup. It cannot be
treated as native ACP or assumed to inherit standalone account setup. This adapter
embeds the same standalone provider registry and app factory used by the CLI,
with an ACP permission broker. It is a local integration, not an official ZCode ACP
distribution. Its embedding API must be checked again after a ZCode upgrade.

The default source location is `~/.local/share/zcode/source`; this is a hub
convention, not a guaranteed location for every ZCode installer. Follow the
[upstream build instructions](https://github.com/zai-org/ZCode) for the validated
revision, or point ZCODE_SOURCE to an existing compatible source checkout. Build the embedding
bundle after building the official CLI and its workspace dependencies:

```sh
node scripts/build-zcode-runtime.mjs
```

Use Node 24 for that command. The bundle is written beside `dist/zcode.cjs`, so
native libraries and the official runtime resources resolve from the same install.
`ZCODE_SOURCE` overrides the source path; `ZCODE_NODE` overrides the adapter's Node
executable (absolute path to Node.js 24+); `ZCODE_INSTALL` overrides the default installation root. Set these in
the registry entry's `env` when using a different installation. Without ZCODE_NODE, the launcher checks Node on PATH and then compatible binaries
under ZCODE_INSTALL/toolchain/node-*/bin/node; no OS/architecture-specific Node path
is required. No API key belongs
in the hub configuration: configure the official CLI with `/login` first.

## Session and permission contract

- One ZCode app and provider runtime per ACP process; follow-up prompts reuse the
  same app. Text prompts only. Session restore across processes is not exposed.
- `build` mode is fixed. Each requested approval is forwarded as ACP
  `session/request_permission`; only the selected `allow_once` response permits it.
  The adapter never persists an approval or offers an always-allow option.
- The embedding app skips user runtime settings and uses an adapter-owned project
  settings file with hooks, plugins, and nested MCP disabled. Account/model settings
  are still loaded by the official standalone provider runtime. This prevents
  recursive hub calls and settings that silently bypass hub approval.
- Read operations may run without approval, as with the other hub agents. This is
  a tool permission policy, not an operating-system sandbox.
- Native tool lifecycle events become ACP tool updates. Final assistant output is
  returned after the runtime reports no active or queued turn/background work.
  Turn failures are reported as errors, not successful empty answers.
- Cancellation aborts the active turn. The hub closes the process on timeout and
  returns `sessionClosed: true`; use a new `run_task` afterward.
- EOF and termination signals close the app and provider runtime. A deadline
  prevents cleanup from hanging indefinitely.

## Verification

```sh
npm run mcp-check -- --agent zcode
npm run model-check -- --only zcode
npm run write-check -- --only zcode
npm run config-check -- --offline
node scripts/zcode-check.mjs
```

The last check reads the actual saved Codex MCP launch configuration, verifies a
random file read and conversation continuity, then cancels a real foreground Bash
command and checks that both the command and adapter processes have exited.

Verified locally on 2026-12-06 (America/Los_Angeles):

- MCP discovery, default invocation, follow-up, close, timeout handle removal: PASS.
- Model checks: 6/6 PASS, including actual Flash and GLM-5.4 responses and invalid
  model/config/mode rejection before sending the prompt.
- File permission checks: 5/5 PASS, including two allowed writes, rejection after
  allowance in the same conversation, a fresh rejected write, and no open handles.
- Configuration checks on the current shared checkout: 21/21 PASS.
- Saved Codex transport: real random-file read and follow-up passed. A real Bash
  process and the adapter exited on cancellation; a fresh session then succeeded.
- JavaScript/shell syntax and `git diff --check`: PASS.

The existing chat's already-running MCP connection still reported the old agent
list. Reconnect that MCP client, or start a fresh chat/connection, to load the new
registry and model guidance. No desktop restart was performed. Other agents'
model calls and non-macOS installations were not re-tested for this change.

## Skills

Hub searches `~/.zcode/skills` and `<cwd>/.zcode/skills`, as well as shared
`.agents/skills` roots. Call `list_skills` then pass exact IDs in `run_task.skills`.
The same assigned-skill mechanism works for ZCode and the other executors. See the
[setup prompt and directory map](AGENT-SETUP.md).
