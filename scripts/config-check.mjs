#!/usr/bin/env node
// Prove the config file is honored, using throwaway configs passed via ACP_HUB_CONFIG:
//   1. invalid configs make the server refuse to start (offline, no model calls)
//   2. defaultPermission="reject": tools/list advertises default "reject", and run_task WITHOUT `permission`
//      cannot write a file (>=1 permission request rejected); runsDir=null -> transcript null;
//      a config-added agent shows up in list_agents.
// usage: node scripts/config-check.mjs [--only codex|opencode|antigravity|workbuddy|zcode] [--offline]
// Agents not installed locally are reported as SKIP; --only <id> runs (and fails) even when it is missing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BUILTIN_AGENTS } from "../agents.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server.mjs");
const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1] : null;
const offline = argv.includes("--offline");
const AGENTS = ["codex", "opencode", "antigravity", "workbuddy", "zcode"].filter((a) => !only || a === only);
const tempDirs = [];
process.on("exit", () => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (p = "acp-hub-config-") => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); tempDirs.push(d); return d; };
const parse = (r) => JSON.parse(r.content[0].text);
const results = [];
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); results.push(cond); };
// Agents whose runtime list_agents reports missing are SKIPped (not PASS, not FAIL), unless named via --only.
const skipped = [];
const runnable = (agents, id) => {
  const a = agents.find((x) => x.id === id);
  if (!a || a.available || id === only) return true;
  const why = a.resolved ? `requiredCommand ${a.requiredCommand} not found` : `command ${a.command} not found`;
  console.log(`SKIP  ${id}: runtime not installed (${why})`);
  skipped.push(id);
  return false;
};
const skipNote = () => (skipped.length ? `, ${skipped.length} SKIP (${skipped.join(", ")})` : "");
const writeConfig = (obj) => { const f = path.join(tmp(), "config.json"); fs.writeFileSync(f, typeof obj === "string" ? obj : JSON.stringify(obj)); return f; };

// 1. Bad configs: server must exit non-zero with a message naming the problem.
const BAD = [
  ["unknown key", { defaultPermision: "reject" }, /unknown key "defaultPermision"/],
  ["bad permission", { defaultPermission: "yes" }, /defaultPermission must be/],
  ["bad default agent type", { defaultAgent: false }, /defaultAgent must be/],
  ["empty default agent", { defaultAgent: " " }, /defaultAgent must be/],
  ["unknown default agent", { defaultAgent: "missing-agent" }, /not a registered agent/],
  ["removed default agent", { defaultAgent: "workbuddy", agents: { workbuddy: null } }, /not a registered agent/],
  ["bad timeout", { idleTimeoutSec: -1 }, /idleTimeoutSec must be a positive number/],
  ["bad skill roots", { skillRoots: "~/skills" }, /skillRoots must be/],
  ["empty skill root", { skillRoots: [""] }, /skillRoots must be/],
  ["bad agent key", { agents: { codex: { sessionmode: "x" } } }, /unknown key "sessionmode"/],
  ["bad required command", { agents: { workbuddy: { requiredCommand: false } } }, /requiredCommand must be a non-empty string/],
  ["bad timeout policy", { agents: { workbuddy: { closeOnTimeout: "yes" } } }, /closeOnTimeout must be a boolean/],
  ["empty model list", { agents: { workbuddy: { models: [] } } }, /models must be a non-empty array/],
  ["bad model list", { agents: { workbuddy: { models: ["ok", 3] } } }, /models must be a non-empty array/],
  ["new agent w/o command", { agents: { foo: { args: ["acp"] } } }, /needs a "command"/],
  ["not JSON", "{ nope", /cannot parse JSON/],
];
for (const [name, cfg, re] of BAD) {
  const r = spawnSync(process.execPath, [SERVER], { env: { ...process.env, ACP_HUB_CONFIG: writeConfig(cfg) }, input: "", encoding: "utf8", timeout: 20_000 });
  check(r.status !== 0 && re.test(r.stderr), `bad config (${name}) -> exit=${r.status} ${JSON.stringify(r.stderr.trim().split("\n").pop())}`);
}
const missing = spawnSync(process.execPath, [SERVER], { env: { ...process.env, ACP_HUB_CONFIG: path.join(tmp(), "nope.json") }, input: "", encoding: "utf8", timeout: 20_000 });
check(missing.status !== 0 && /missing file/.test(missing.stderr), `ACP_HUB_CONFIG -> missing file: exit=${missing.status}`);

// 2. defaultPermission=reject over MCP.
const cfgFile = writeConfig({ defaultAgent: "fake-agent", defaultPermission: "reject", runsDir: null, agents: {
  "fake-agent": { command: "acp-hub-no-such-binary", args: ["acp"] },
  "missing-runtime": { command: process.execPath, requiredCommand: "acp-hub-no-such-runtime" },
} });
const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { ...process.env, ACP_HUB_CONFIG: cfgFile }, stderr: "inherit" });
const client = new Client({ name: "acp-hub-config-check", version: "0.1.0" });
await client.connect(transport);

const tools = (await client.listTools()).tools;
const rt = tools.find((t) => t.name === "run_task");
const rp = tools.find((t) => t.name === "reply_task");
check(rt?.inputSchema?.properties?.permission?.default === "reject" && rp?.inputSchema?.properties?.permission?.default === "reject" && /default "reject"/.test(rt.description),
  `tools/list: run_task/reply_task permission default = ${rt?.inputSchema?.properties?.permission?.default}/${rp?.inputSchema?.properties?.permission?.default}`);
const la = parse(await client.callTool({ name: "list_agents", arguments: {} }));
const fake = la.agents.find((a) => a.id === "fake-agent");
check(la.settings.defaultPermission === "reject" && la.settings.runsDir === null && la.settings.configFile === cfgFile && fake && fake.available === false && la.agents.length === BUILTIN_AGENTS.length + 2,
  `list_agents settings=${JSON.stringify(la.settings)} agents=${la.agents.map((a) => `${a.id}:${a.available}`).join(",")}`);
const fr = await client.callTool({ name: "run_task", arguments: { agent: "fake-agent", prompt: "x", cwd: tmp() } });
const defaultRun = await client.callTool({ name: "run_task", arguments: { prompt: "x", cwd: tmp() } });
check(rt?.inputSchema?.properties?.agent?.default === "fake-agent" && !rt.inputSchema.required?.includes("agent") && la.settings.defaultAgent === "fake-agent" && defaultRun.isError === true && /fake-agent: executable not found/.test(defaultRun.content[0].text), "omitted agent uses configured default");
check(fr.isError === true && /executable not found/.test(fr.content[0].text), `run_task(fake-agent) -> ${JSON.stringify(fr.content[0].text.slice(0, 120))}`);
const missingRuntime = parse(await client.callTool({ name: "list_agents", arguments: {} })).agents.find((a) => a.id === "missing-runtime");
const mr = await client.callTool({ name: "run_task", arguments: { agent: "missing-runtime", prompt: "x", cwd: tmp() } });
check(missingRuntime?.available === false && mr.isError === true && /required executable not found/.test(mr.content[0].text), "missing runtime: unavailable and fails before spawn");

if (!offline) {
  for (const agent of AGENTS.filter((a) => runnable(la.agents, a))) {
    const cwd = tmp("acp-hub-config-write-");
    const r = await client.callTool({ name: "run_task", arguments: { agent, cwd, timeout_sec: 240,
      prompt: "Create a file named hello.txt in the current working directory whose entire content is exactly: ok\nUse your file editing tool. Then reply DONE." } }, undefined, { timeout: 300_000 });
    if (r.isError) { check(false, `${agent} run_task error: ${r.content[0].text.slice(0, 400)}`); continue; }
    const res = parse(r);
    const exists = fs.existsSync(path.join(cwd, "hello.txt"));
    const rejected = res.permissionRequests.filter((p) => p.chosen.startsWith("reject")).length;
    check(!exists && rejected > 0 && res.transcript === null,
      `${agent} run_task w/o permission under defaultPermission=reject -> hello.txt exists=${exists} stop=${res.stopReason} perms[${res.permissionRequests.length}]=${res.permissionRequests.map((p) => `${p.kind ?? "?"}:${p.policy}->${p.chosen}`).join(",")} transcript=${res.transcript} ${res.durationMs}ms`);
    await client.callTool({ name: "close_task", arguments: { handle: res.handle } });
  }
}

const la2 = parse(await client.callTool({ name: "list_agents", arguments: {} }));
check(la2.openHandles.length === 0, `openHandles at end = ${la2.openHandles.length}`);
await client.close();
const fails = results.filter((x) => !x).length;
console.log(`\nCONFIG CHECK: ${results.length - fails}/${results.length} PASS${skipNote()}`);
process.exit(fails ? 1 : 0);
