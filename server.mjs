#!/usr/bin/env node
// acp-hub: stdio MCP server that dispatches tasks to coding CLI agents over ACP.
// stdout carries MCP protocol only; all logging goes to stderr.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AGENTS, getAgent, resolveCommand } from "./agents.mjs";
import { AcpSession, log } from "./acp-client.mjs";
import { CONFIG } from "./config.mjs";
import { defaultSkillRoots, discoverSkills, readSkill, prepareSkills } from "./skills.mjs";

const DEFAULT_PERMISSION = CONFIG.defaultPermission;
const DEFAULT_AGENT = CONFIG.defaultAgent;
if (DEFAULT_AGENT && !AGENTS.some((a) => a.id === DEFAULT_AGENT)) {
  log(`defaultAgent "${DEFAULT_AGENT}" is not a registered agent`);
  process.exit(1);
}
const IDLE_MS = CONFIG.idleTimeoutSec * 1000;
const pool = new Map(); // handle -> AcpSession
const skillRoots = CONFIG.skillRoots ?? defaultSkillRoots();
const skillsAudit = CONFIG.runsDir ? path.join(CONFIG.runsDir, "skills-audit.jsonl") : null;

function auditSkills(tool, data) {
  if (!skillsAudit) return;
  fs.mkdirSync(CONFIG.runsDir, { recursive: true });
  fs.appendFileSync(skillsAudit, JSON.stringify({ t: new Date().toISOString(), tool, ...data }) + "\n");
}

function skillError(tool, error, data = {}) {
  const message = String(error.message || error);
  try { auditSkills(tool, { ...data, status: "error", error: message }); } catch (e) { log(`skill audit failed: ${e.message}`); }
  return fail(message);
}

const PERMISSION_DOC =
  `permission (default "${DEFAULT_PERMISSION}", set by the acp-hub config): how acp-hub answers the sub-agent's ` +
  'session/request_permission. "allow" picks an allow option, so the agent edits files in cwd and runs commands; ' +
  '"reject" picks a reject option, so permission-gated writes / commands are refused (effectively read-only). ' +
  "Prefer an isolated git worktree or temp dir as cwd. " +
  "Note: some agents read files (and may run some commands) without asking for permission at all.";

const CONFIG_DOC =
  'config: optional {configId: value} applied with ACP session/set_config_option after session/new and before the prompt, ' +
  'e.g. {"model":"gpt-6.2-sol","reasoning_effort":"high"} for codex, {"model":"opencode-go/glm-5.3"} for opencode, ' +
  '{"model":"gemini-pro-orchestrator"} for antigravity, {"model":"deepseek-v4.1-flash"} for workbuddy (default hy4flash-free). ' +
  'For zcode, omit model for glm-5.3-flash; for complex tasks explicitly use {"model":"glm-5.4"}. Ids/values come from what the agent advertises (configOptions), except that an agent with a pinned model list in the registry (workbuddy) only accepts those models; ' +
  "a wrong configId or value fails fast without sending the prompt and the error lists every valid configId / value, so " +
  "if unsure, pass a guess and read the error. Setting the session mode (configId \"mode\" or any mode-category option) is refused. " +
  "The result's `config` shows the final value of every option (check config.model); `configSource` says per option whether the agent reported it (agent-reported) or only the hub's request is known (requested-unconfirmed).";

const json = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] });
const fail = (msg) => ({ isError: true, content: [{ type: "text", text: msg }] });

async function closeHandle(handle) {
  const s = pool.get(handle);
  if (!s) return false;
  pool.delete(handle);
  await s.close();
  return true;
}

const server = new McpServer({ name: "acp-hub", version: "0.1.0" }, {
  instructions: "For authorized delegated tasks: first call list_agents to discover registered executors and their resolved local paths. " +
    "Then call list_skills with the task's absolute cwd and short relevant keywords; retry without query if needed. " +
    "Read matching instructions with read_skill, resolve same-name conflicts by source directory, and pass exact ids in run_task.skills. " +
    "The hub supplies skill instructions and absolute directories; the executor uses those directories for scripts, references and assets. " +
    "Do not guess another machine's paths or ids. Missing external tools or login are not provided by a skill. " +
    "Executable availability is not proof of login. Verify task output, use reply_task for follow-up, and close_task when finished. " +
    "Keep local configurations, skill catalogs and transcripts private. See docs/AGENT-SETUP.md for installation and conventional directories.",
});

server.registerTool("list_skills", {
  description: "Discover local skills synchronously before dispatch. Returns stable ids, names, descriptions, absolute directory/skillFile, SKILL.md hashes, aliases and same-name conflicts. Pass the task cwd to include project skills. No content is loaded into the child agent by this call. Use exact ids in run_task.skills when names conflict. Availability of external tools/credentials is not verified.",
  inputSchema: {
    cwd: z.string().optional().describe("Absolute task directory; omit for user skill roots only"),
    query: z.string().optional().describe("Case-insensitive substring of name or description"),
  },
}, async ({ cwd, query }) => {
  try {
    const catalog = discoverSkills({ cwd, roots: skillRoots });
    const needle = query?.toLowerCase();
    const skills = catalog.skills.filter((s) => !needle || `${s.name}\n${s.description}`.toLowerCase().includes(needle));
    auditSkills("list_skills", { cwd, query, status: "ok", ids: skills.map((s) => s.id) });
    return json({ ...catalog, skills, total: catalog.skills.length, roots: skillRoots, audit: skillsAudit });
  } catch (e) { return skillError("list_skills", e, { cwd, query }); }
});

server.registerTool("read_skill", {
  description: "Read a discovered skill's SKILL.md or a text resource inside its directory. id is a stable id from list_skills or an unambiguous exact name. Returns content, absolute paths and SHA-256. Does not execute scripts or grant tools/permissions. Pass the same cwd used for discovery. Paths cannot escape the skill directory.",
  inputSchema: {
    id: z.string().min(1),
    cwd: z.string().optional(),
    path: z.string().optional().describe("Relative resource path within the skill; default SKILL.md"),
  },
}, async ({ id, cwd, path: resourcePath }) => {
  try {
    const result = readSkill({ id, cwd, roots: skillRoots, path: resourcePath });
    auditSkills("read_skill", { status: "ok", id: result.skill.id, directory: result.skill.directory, path: result.path, sha256: result.sha256, cwd });
    return json({ ...result, audit: skillsAudit });
  } catch (e) { return skillError("read_skill", e, { id, cwd, path: resourcePath }); }
});

server.registerTool("list_agents", {
  description: "Start here after installing acp-hub: list registered coding executors, resolved executable paths, availability, defaults and open handles. This checks known registry entries, not every app on the machine; executable presence does not prove authentication or runtime readiness. Next use list_skills with the task cwd and query to discover installed skills and their absolute directories; pass selected ids in run_task.skills.",
  inputSchema: {},
}, async () => json({
  settings: { configFile: CONFIG.file, defaultAgent: DEFAULT_AGENT, defaultPermission: DEFAULT_PERMISSION, runsDir: CONFIG.runsDir, idleTimeoutSec: CONFIG.idleTimeoutSec, defaultTimeoutSec: CONFIG.defaultTimeoutSec, skillRoots, skillsAudit },
  agents: AGENTS.map((a) => ({ id: a.id, command: a.command, args: a.args, resolved: resolveCommand(a.command),
    ...(a.requiredCommand ? { requiredCommand: a.requiredCommand } : {}), defaultConfig: a.defaultConfig,
    ...(Array.isArray(a.models) ? { models: a.models } : {}),
    closeOnTimeout: a.closeOnTimeout ?? false,
    available: !!resolveCommand(a.command) && (!a.requiredCommand || !!resolveCommand(a.requiredCommand)) })),
  openHandles: [...pool.entries()].map(([h, s]) => ({ handle: h, agent: s.agentId, sessionId: s.sessionId, idleSec: Math.round((Date.now() - s.lastUsed) / 1000), busy: !!s.turn })),
}));

server.registerTool("run_task", {
  description:
    `Start a new ACP session with a coding sub-agent (${AGENTS.map((a) => a.id).join(" / ")}) in \`cwd\` and run one prompt turn. ` +
    (DEFAULT_AGENT ? `When agent is omitted, use ${DEFAULT_AGENT}. ` : "") +
    "Returns { handle, agent, sessionId, config, stopReason, reply, toolCalls[], permissionRequests[], durationMs, transcript } (transcript is null when transcripts are disabled). " +
    "Use list_skills(cwd) to find skills, then pass their ids in skills. The hub synchronously resolves all selections BEFORE starting the agent, and injects each SKILL.md with its absolute directory and SHA-256. Unknown/ambiguous skills fail without spawning. Selected instructions are pinned and sent on every turn; results.skills records delivery, not proof of compliance. External dependencies are not provisioned. " +
    "The agent process stays alive; continue the same conversation with reply_task(handle), finish with close_task(handle) " +
    `(idle sessions are reaped after ${CONFIG.idleTimeoutSec}s). ` + CONFIG_DOC + " " + PERMISSION_DOC,
  inputSchema: {
    agent: DEFAULT_AGENT ? z.string().default(DEFAULT_AGENT).describe(`Agent id from list_agents; defaults to ${DEFAULT_AGENT}`) : z.string().describe("Agent id from list_agents"),
    prompt: z.string().describe("Task prompt for the sub-agent"),
    cwd: z.string().describe("Absolute working directory for the sub-agent session (prefer a git worktree or temp dir)"),
    permission: z.enum(["reject", "allow"]).default(DEFAULT_PERMISSION).describe(PERMISSION_DOC),
    timeout_sec: z.number().int().positive().max(3600).default(CONFIG.defaultTimeoutSec).describe("Turn timeout; sends session/cancel and returns stopReason=timeout. WorkBuddy and ZCode also close the session (sessionClosed=true); start a new run_task afterward."),
    config: z.record(z.string(), z.union([z.string(), z.boolean()])).optional().describe(CONFIG_DOC),
    skills: z.array(z.string().min(1)).max(16).optional().describe("Skill ids from list_skills or unambiguous exact names; default []. Pass the same cwd as discovery. Fixed for this session; start a new task to change skills."),
  },
}, async ({ agent, prompt, cwd, permission, timeout_sec, config, skills }) => {
  let s;
  let selected;
  const handle = `${agent}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    selected = prepareSkills({ skills: skills || [], cwd, roots: skillRoots });
    auditSkills("run_task", { status: "selected", handle, agent, cwd, skills: selected.map(({ content, ...metadata }) => metadata) });
    s = await AcpSession.start(getAgent(agent), { cwd, config: config || {} });
    s.skills = selected;
  } catch (e) {
    return skillError("run_task", e, { handle, agent, cwd, requestedSkills: skills || [] });
  }
  pool.set(handle, s);
  s.exitPromise.then(() => pool.get(handle) === s && pool.delete(handle));
  const res = await s.prompt(prompt, { permission, timeoutSec: timeout_sec });
  return json({ handle, config: s.configSummary(), configSource: s.configSource(), ...res, ...s.agentInfo() });
});

server.registerTool("reply_task", {
  description: "Send the next prompt turn into an existing sub-agent session (same conversation context). The original selected skill snapshots and directories are re-sent and returned in skills on every turn. Start a new task to select different skills. " + PERMISSION_DOC,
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
    return json({ handle, config: s.configSummary(), configSource: s.configSource(), ...res });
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
