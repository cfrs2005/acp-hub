#!/usr/bin/env node
// acp-hub: stdio MCP server that dispatches tasks to coding CLI agents over ACP.
// stdout carries MCP protocol only; all logging goes to stderr.
import crypto from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AGENTS, getAgent, resolveCommand } from "./agents.mjs";
import { AcpSession, log } from "./acp-client.mjs";
import { CONFIG } from "./config.mjs";

const DEFAULT_PERMISSION = CONFIG.defaultPermission;
const DEFAULT_AGENT = CONFIG.defaultAgent;
if (DEFAULT_AGENT && !AGENTS.some((a) => a.id === DEFAULT_AGENT)) {
  log(`defaultAgent "${DEFAULT_AGENT}" is not a registered agent`);
  process.exit(1);
}
const IDLE_MS = CONFIG.idleTimeoutSec * 1000;
const pool = new Map(); // handle -> AcpSession

const PERMISSION_DOC =
  `permission (default "${DEFAULT_PERMISSION}", set by the acp-hub config): how acp-hub answers the sub-agent's ` +
  'session/request_permission. "allow" picks an allow option, so the agent edits files in cwd and runs commands; ' +
  '"reject" picks a reject option, so permission-gated writes / commands are refused (effectively read-only). ' +
  "Prefer an isolated git worktree or temp dir as cwd. " +
  "Note: some agents read files (and may run some commands) without asking for permission at all.";

const CONFIG_DOC =
  'config: optional {configId: value} applied with ACP session/set_config_option after session/new and before the prompt, ' +
  'e.g. {"model":"gpt-6.2-sol","reasoning_effort":"high"} for codex, {"model":"opencode-go/glm-5.3"} for opencode, ' +
  '{"model":"gemini-pro-orchestrator"} for antigravity, {"model":"hy4flash-free"} for workbuddy (default deepseek-v4.1-flash). Ids/values come from what the agent advertises (configOptions); ' +
  "a wrong configId or value fails fast without sending the prompt and the error lists every valid configId / value, so " +
  "if unsure, pass a guess and read the error. Setting the session mode (configId \"mode\" or any mode-category option) is refused. " +
  "The result's `config` shows the final value of every option (check config.model).";

const json = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: "text", text: msg }] });

async function closeHandle(handle) {
  const s = pool.get(handle);
  if (!s) return false;
  pool.delete(handle);
  await s.close();
  return true;
}

const server = new McpServer({ name: "acp-hub", version: "0.1.0" });

server.registerTool("list_agents", {
  description: "List the coding sub-agents acp-hub can drive over ACP (Agent Client Protocol), whether their executable exists, open task handles, and the effective acp-hub settings.",
  inputSchema: {},
}, async () => json({
  settings: { configFile: CONFIG.file, defaultAgent: DEFAULT_AGENT, defaultPermission: DEFAULT_PERMISSION, runsDir: CONFIG.runsDir, idleTimeoutSec: CONFIG.idleTimeoutSec, defaultTimeoutSec: CONFIG.defaultTimeoutSec },
  agents: AGENTS.map((a) => ({ id: a.id, command: a.command, args: a.args, resolved: resolveCommand(a.command),
    ...(a.requiredCommand ? { requiredCommand: a.requiredCommand } : {}), defaultConfig: a.defaultConfig,
    closeOnTimeout: a.closeOnTimeout ?? false,
    available: !!resolveCommand(a.command) && (!a.requiredCommand || !!resolveCommand(a.requiredCommand)) })),
  openHandles: [...pool.entries()].map(([h, s]) => ({ handle: h, agent: s.agentId, sessionId: s.sessionId, idleSec: Math.round((Date.now() - s.lastUsed) / 1000), busy: !!s.turn })),
}));

server.registerTool("run_task", {
  description:
    `Start a new ACP session with a coding sub-agent (${AGENTS.map((a) => a.id).join(" / ")}) in \`cwd\` and run one prompt turn. ` +
    (DEFAULT_AGENT ? `When agent is omitted, use ${DEFAULT_AGENT}. ` : "") +
    "Returns { handle, agent, sessionId, config, stopReason, reply, toolCalls[], permissionRequests[], durationMs, transcript } (transcript is null when transcripts are disabled). " +
    "The agent process stays alive; continue the same conversation with reply_task(handle), finish with close_task(handle) " +
    `(idle sessions are reaped after ${CONFIG.idleTimeoutSec}s). ` + CONFIG_DOC + " " + PERMISSION_DOC,
  inputSchema: {
    agent: DEFAULT_AGENT ? z.string().default(DEFAULT_AGENT).describe(`Agent id from list_agents; defaults to ${DEFAULT_AGENT}`) : z.string().describe("Agent id from list_agents"),
    prompt: z.string().describe("Task prompt for the sub-agent"),
    cwd: z.string().describe("Absolute working directory for the sub-agent session (prefer a git worktree or temp dir)"),
    permission: z.enum(["reject", "allow"]).default(DEFAULT_PERMISSION).describe(PERMISSION_DOC),
    timeout_sec: z.number().int().positive().max(3600).default(CONFIG.defaultTimeoutSec).describe("Turn timeout; sends session/cancel and returns stopReason=timeout. WorkBuddy also closes the session (sessionClosed=true); start a new run_task afterward."),
    config: z.record(z.string(), z.union([z.string(), z.boolean()])).optional().describe(CONFIG_DOC),
  },
}, async ({ agent, prompt, cwd, permission, timeout_sec, config }) => {
  let s;
  try {
    s = await AcpSession.start(getAgent(agent), { cwd, config: config || {} });
  } catch (e) {
    return fail(String(e.message || e));
  }
  const handle = `${agent}-${crypto.randomBytes(4).toString("hex")}`;
  pool.set(handle, s);
  s.exitPromise.then(() => pool.get(handle) === s && pool.delete(handle));
  const res = await s.prompt(prompt, { permission, timeoutSec: timeout_sec });
  return json({ handle, config: s.configSummary(), ...res, ...s.agentInfo() });
});

server.registerTool("reply_task", {
  description: "Send the next prompt turn into an existing sub-agent session (same conversation context). " + PERMISSION_DOC,
  inputSchema: {
    handle: z.string().describe("Handle returned by run_task"),
    prompt: z.string(),
    permission: z.enum(["reject", "allow"]).default(DEFAULT_PERMISSION).describe(PERMISSION_DOC),
    timeout_sec: z.number().int().positive().max(3600).default(CONFIG.defaultTimeoutSec),
  },
}, async ({ handle, prompt, permission, timeout_sec }) => {
  const s = pool.get(handle);
  if (!s) return fail(`unknown or closed handle: ${handle}`);
  try {
    const res = await s.prompt(prompt, { permission, timeoutSec: timeout_sec });
    return json({ handle, ...res });
  } catch (e) {
    return fail(String(e.message || e));
  }
});

server.registerTool("close_task", {
  description: "Close a sub-agent session and kill its process.",
  inputSchema: { handle: z.string() },
}, async ({ handle }) => json({ handle, closed: await closeHandle(handle) }));

// Reap idle sessions.
setInterval(() => {
  for (const [h, s] of pool) {
    if (!s.turn && Date.now() - s.lastUsed > IDLE_MS) {
      log(`reaping idle ${h}`);
      closeHandle(h);
    }
  }
}, 60 * 1000).unref();

let shuttingDown = false;
async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.race([Promise.all([...pool.keys()].map(closeHandle)), new Promise((r) => setTimeout(r, 4000))]);
  process.exit(code);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.stdin.on("close", () => shutdown(0));
process.on("exit", () => { for (const s of pool.values()) try { s.child?.kill("SIGKILL"); } catch {} });

await server.connect(new StdioServerTransport());
log(`acp-hub MCP server ready on stdio (config: ${CONFIG.file ?? "built-in defaults"}, defaultPermission=${DEFAULT_PERMISSION})`);
