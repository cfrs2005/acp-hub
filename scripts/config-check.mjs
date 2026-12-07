#!/usr/bin/env node
// Prove the config file is honored, using throwaway configs passed via ACP_HUB_CONFIG:
//   1. invalid configs make the server refuse to start (offline, no model calls)
//   2. defaultPermission="reject": tools/list advertises default "reject", and run_task WITHOUT `permission`
//      cannot write a file (>=1 permission request rejected); runsDir=null -> transcript null;
//      a config-added agent shows up in list_agents.
// usage: node scripts/config-check.mjs [--only codex|opencode|antigravity] [--offline]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server.mjs");
const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1] : null;
const offline = argv.includes("--offline");
const AGENTS = ["codex", "opencode", "antigravity"].filter((a) => !only || a === only);
const tmp = (p = "acp-hub-config-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const parse = (r) => JSON.parse(r.content[0].text);
const results = [];
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); results.push(cond); };
const writeConfig = (obj) => { const f = path.join(tmp(), "config.json"); fs.writeFileSync(f, typeof obj === "string" ? obj : JSON.stringify(obj)); return f; };

// 1. Bad configs: server must exit non-zero with a message naming the problem.
const BAD = [
  ["unknown key", { defaultPermision: "reject" }, /unknown key "defaultPermision"/],
  ["bad permission", { defaultPermission: "yes" }, /defaultPermission must be/],
  ["bad timeout", { idleTimeoutSec: -1 }, /idleTimeoutSec must be a positive number/],
  ["bad agent key", { agents: { codex: { sessionmode: "x" } } }, /unknown key "sessionmode"/],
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
const cfgFile = writeConfig({ defaultPermission: "reject", runsDir: null, agents: { "fake-agent": { command: "acp-hub-no-such-binary", args: ["acp"] } } });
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
check(la.settings.defaultPermission === "reject" && la.settings.runsDir === null && la.settings.configFile === cfgFile && fake && fake.available === false && la.agents.length === 4,
  `list_agents settings=${JSON.stringify(la.settings)} agents=${la.agents.map((a) => `${a.id}:${a.available}`).join(",")}`);
const fr = await client.callTool({ name: "run_task", arguments: { agent: "fake-agent", prompt: "x", cwd: tmp() } });
check(fr.isError === true && /executable not found/.test(fr.content[0].text), `run_task(fake-agent) -> ${JSON.stringify(fr.content[0].text.slice(0, 120))}`);

if (!offline) {
  for (const agent of AGENTS) {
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
console.log(`\nCONFIG CHECK: ${results.length - fails}/${results.length} PASS`);
process.exit(fails ? 1 : 0);
