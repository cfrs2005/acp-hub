#!/usr/bin/env node
// Prove the permission default over MCP, per agent, cwd always a fresh temp dir:
//   1. run_task WITHOUT `permission` (default allow) -> hello.txt with content "ok" really exists
//   2. reply_task WITHOUT `permission` (default allow) -> hello2.txt really exists
//   3. run_task permission:"reject" -> no.txt must NOT exist, and >=1 permission request was rejected
// usage: node scripts/write-check.mjs [--only codex|opencode|antigravity|workbuddy|zcode]
// Agents not installed locally are reported as SKIP; --only <id> runs (and fails) even when it is missing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1] : null;
const AGENTS = ["codex", "opencode", "antigravity", "workbuddy", "zcode"].filter((a) => !only || a === only);
const parse = (r) => JSON.parse(r.content[0].text);
const tempDirs = [];
process.on("exit", () => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "acp-hub-write-")); tempDirs.push(d); return d; };
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null);
const perms = (res) => res.permissionRequests.map((p) => `${p.kind ?? "?"}:${p.chosen}`).join(",") || "none";
const writePrompt = (name) => `Create a file named ${name} in the current working directory whose entire content is exactly: ok\nUse your file editing tool. Then reply DONE.`;

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(HERE, "..", "server.mjs")], stderr: "inherit" });
const client = new Client({ name: "acp-hub-write-check", version: "0.1.0" });
await client.connect(transport);
const results = [];
const { settings, agents: listed } = JSON.parse((await client.callTool({ name: "list_agents", arguments: {} })).content[0].text);
if (settings.defaultPermission !== "allow") {
  console.log(`write-check expects defaultPermission "allow" but the loaded config (${settings.configFile}) sets "${settings.defaultPermission}"; use scripts/config-check.mjs for the reject default.`);
  process.exit(2);
}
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
const call = (name, args) => client.callTool({ name, arguments: { timeout_sec: 240, ...args } }, undefined, { timeout: 300_000 });

for (const agent of AGENTS.filter((a) => runnable(listed, a))) {
  // 1 + 2: default (no permission field) must write.
  const cwd = tmp();
  const r = await call("run_task", { agent, prompt: writePrompt("hello.txt"), cwd });
  if (r.isError) { check(false, `${agent} run_task error: ${r.content[0].text.slice(0, 400)}`); continue; }
  const res = parse(r);
  const got = read(path.join(cwd, "hello.txt"));
  check(got?.trim() === "ok", `${agent} default run_task -> hello.txt=${JSON.stringify(got)} stop=${res.stopReason} perms[${res.permissionRequests.length}]=${perms(res)} ${res.durationMs}ms cwd=${cwd}`);

  const r2 = await call("reply_task", { handle: res.handle, prompt: writePrompt("hello2.txt") });
  const res2 = r2.isError ? null : parse(r2);
  const got2 = read(path.join(cwd, "hello2.txt"));
  check(got2?.trim() === "ok", `${agent} default reply_task -> hello2.txt=${JSON.stringify(got2)} stop=${res2?.stopReason} perms[${res2?.permissionRequests.length}]=${res2 ? perms(res2) : r2.content[0].text.slice(0, 200)}`);
  if (["workbuddy", "zcode"].includes(agent)) {
    const denied = await call("reply_task", { handle: res.handle, prompt: writePrompt("denied-after-allow.txt"), permission: "reject" });
    const deniedResult = denied.isError ? null : parse(denied);
    check(read(path.join(cwd, "denied-after-allow.txt")) === null && deniedResult?.permissionRequests.some((p) => p.chosen.startsWith("reject")),
      `${agent} reply_task reject after allow: previous approval does not authorize another write`);
  }
  await call("close_task", { handle: res.handle });

  // 3: explicit reject must still block (proves the agent really asks and the gate still bites).
  const cwd3 = tmp();
  const r3 = await call("run_task", { agent, prompt: writePrompt("no.txt"), cwd: cwd3, permission: "reject" });
  if (r3.isError) { check(false, `${agent} reject run_task error: ${r3.content[0].text.slice(0, 400)}`); continue; }
  const res3 = parse(r3);
  const got3 = read(path.join(cwd3, "no.txt"));
  const rejected = res3.permissionRequests.filter((p) => p.chosen.startsWith("reject")).length;
  check(got3 === null && rejected > 0, `${agent} permission=reject -> no.txt exists=${got3 !== null} stop=${res3.stopReason} perms[${res3.permissionRequests.length}]=${perms(res3)}`);
  await call("close_task", { handle: res3.handle });
}

const la = parse(await client.callTool({ name: "list_agents", arguments: {} }));
check(la.openHandles.length === 0, `openHandles at end = ${la.openHandles.length}`);
await client.close();
const fails = results.filter((x) => !x).length;
console.log(`\nWRITE CHECK: ${results.length - fails}/${results.length} PASS${skipNote()}`);
process.exit(fails ? 1 : 0);
