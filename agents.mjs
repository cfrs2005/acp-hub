// Agent registry: data, not branches. Adding an agent = adding one line here, or one entry under
// `agents` in the local config file (config.mjs), which is merged over these built-ins key by key.
// `command` may be an absolute path or a bare name resolved via PATH (+ EXTRA_PATH_DIRS).
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { CONFIG, REPO_ROOT } from "./config.mjs";

// Optional fields:
//   requiredCommand  prerequisite executable checked before launching a wrapper
//   closeOnTimeout   close agents that cannot safely reuse a cancelled session
//   env          extra env for the child process only (never touches the agent's global config files)
//   sessionMode  ACP mode id set via session/set_mode right after session/new
//   defaultConfig  {configId: value} applied via session/set_config_option before the first prompt;
//                  run_task's `config` overrides it key by key. Validated against the agent's advertised
//                  configOptions; mode-category options are refused (they would bypass sessionMode).
//   models       fixed allow-list for config.model. When set, the hub validates `model` against this list
//                instead of the agent's advertised options (some CLIs advertise an incomplete or account-dependent
//                list) and still sends it via session/set_config_option. Agents without it are unchanged.
// Goal of both: make every write / command go through session/request_permission, so acp-hub's
// allow|reject policy is the single gate. Defaults observed 2026-12-06: codex mode "agent" and
// opencode `permission` both auto-approve edits without asking; antigravity "default" already asks.
// A config override that drops codex's sessionMode or opencode's env makes permission "reject" ineffective.
const ASK_ALL = { edit: "ask", bash: "ask", webfetch: "ask", external_directory: "ask" };
const WORKBUDDY_CLI = process.env.WORKBUDDY_CLI || [
  "/Applications/WorkBuddy.app",
  "/Applications/WorkBuddy AI.app",
  path.join(os.homedir(), "Applications/WorkBuddy.app"),
].map((app) => path.join(app, "Contents/Resources/app.asar.unpacked/cli/bin/codebuddy"))
  .find((cli) => fs.existsSync(cli)) || "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy";

export const BUILTIN_AGENTS = [
  { id: "zcode", command: path.join(REPO_ROOT, "scripts/zcode-acp.sh"), requiredCommand: "zcode", args: [],
    sessionMode: "build", closeOnTimeout: true, defaultConfig: { model: "glm-5.3-flash" } },
  { id: "codex", command: path.join(REPO_ROOT, "node_modules/.bin/codex-acp"), args: [], sessionMode: "read-only", defaultConfig: {} },
  { id: "opencode", command: "opencode", args: ["acp"], env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: ASK_ALL }) }, defaultConfig: {} },
  { id: "antigravity", command: "agy", args: ["acp"], defaultConfig: {} },
  {
    id: "workbuddy",
    command: path.join(REPO_ROOT, "scripts/workbuddy-acp.sh"),
    requiredCommand: WORKBUDDY_CLI,
    args: ["--serve", "--acp", "--acp-transport", "stdio", "--host", "127.0.0.1", "--port", "0", "--auth", "password",
      "--permission-mode", "default", "--setting-sources", "none", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'],
    env: { WORKBUDDY_CLI },
    sessionMode: "default",
    closeOnTimeout: true, // CodeBuddy 2.181.0 retains cancellation state across turns.
    // Pinned list: the CLI's advertised list depends on a remote fetch that can fail, and set_config_option
    // accepts any string (a bad id only fails at prompt time), so the hub list is the gate.
    models: ["hy4flash-free", "deepseek-v4.1-flash"],
    defaultConfig: { model: "hy4flash-free" },
  },
];

// Built-ins overridden field by field (each field replaced whole, e.g. `env`), plus new ids; null removes one.
function mergeAgents(builtin, overrides) {
  const byId = new Map(builtin.map((a) => [a.id, a]));
  for (const [id, o] of Object.entries(overrides || {})) {
    if (o === null) { byId.delete(id); continue; }
    const base = byId.get(id);
    if (!base && !o.command) {
      process.stderr.write(`[acp-hub] acp-hub config ${CONFIG.file}: new agent "${id}" needs a "command"\n`);
      process.exit(1);
    }
    byId.set(id, { args: [], defaultConfig: {}, ...(base || {}), ...o, id });
  }
  return [...byId.values()];
}

export const AGENTS = mergeAgents(BUILTIN_AGENTS, CONFIG.agents);

// GUI-launched MCP hosts often get a minimal PATH; make the usual install dirs visible.
export const EXTRA_PATH_DIRS = [
  path.join(os.homedir(), ".local/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  path.dirname(process.execPath), // node, for `#!/usr/bin/env node` shims like codex-acp
];

export function childPath(base = process.env.PATH || "") {
  const parts = base.split(path.delimiter).filter(Boolean);
  for (const d of EXTRA_PATH_DIRS) if (!parts.includes(d)) parts.push(d);
  return parts.join(path.delimiter);
}

export function resolveCommand(command) {
  const isExec = (p) => {
    try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
  };
  if (path.isAbsolute(command)) return isExec(command) ? command : null;
  for (const dir of childPath().split(path.delimiter)) {
    const p = path.join(dir, command);
    if (isExec(p)) return p;
  }
  return null;
}

export function getAgent(id) {
  const def = AGENTS.find((a) => a.id === id);
  if (!def) throw new Error(`unknown agent "${id}"; known: ${AGENTS.map((a) => a.id).join(", ")}`);
  return def;
}
