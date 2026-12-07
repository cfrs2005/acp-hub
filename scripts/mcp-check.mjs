#!/usr/bin/env node
// Prove the MCP layer works: spawn server.mjs over stdio, call list_agents, run_task, reply_task, close_task.
// usage: node scripts/mcp-check.mjs [--agent <id>]   (default opencode)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const agent = argv.includes("--agent") ? argv[argv.indexOf("--agent") + 1] : "opencode";
const parse = (r) => JSON.parse(r.content[0].text);

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(HERE, "..", "server.mjs")], stderr: "inherit" });
const client = new Client({ name: "acp-hub-mcp-check", version: "0.1.0" });
await client.connect(transport);
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); ok &&= cond; };

const tools = await client.listTools();
check(["list_agents", "run_task", "reply_task", "close_task"].every((n) => tools.tools.some((t) => t.name === n)), `tools/list -> ${tools.tools.map((t) => t.name).join(", ")}`);

const la = parse(await client.callTool({ name: "list_agents", arguments: {} }));
for (const a of la.agents) console.log(`      ${a.id.padEnd(12)} available=${a.available} ${a.resolved ?? a.command}`);
check(la.agents.some((a) => a.id === agent && a.available), `list_agents: selected agent ${agent} is available`);

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "acp-hub-mcp-"));
process.on("exit", () => fs.rmSync(cwd, { recursive: true, force: true }));
const r = await client.callTool({ name: "run_task", arguments: { agent, prompt: "Reply with exactly: PONG", cwd, permission: "reject", timeout_sec: 240 } }, undefined, { timeout: 300_000 });
if (r.isError) { check(false, `run_task error: ${r.content[0].text}`); }
else {
  const res = parse(r);
  check(res.stopReason === "end_turn" && /\bPONG\b/.test(res.reply), `run_task(${agent}) stop=${res.stopReason} reply=${JSON.stringify(res.reply.trim())} ${res.durationMs}ms handle=${res.handle}`);
  const r2 = parse(await client.callTool({ name: "reply_task", arguments: { handle: res.handle, prompt: "What did you just reply? Answer with that single word only.", permission: "reject", timeout_sec: 240 } }));
  check(r2.stopReason === "end_turn" && /PONG/.test(r2.reply), `reply_task stop=${r2.stopReason} reply=${JSON.stringify(r2.reply.trim())} ${r2.durationMs}ms`);
  const c = parse(await client.callTool({ name: "close_task", arguments: { handle: res.handle } }));
  check(c.closed === true, `close_task closed=${c.closed}`);
  const la2 = parse(await client.callTool({ name: "list_agents", arguments: {} }));
  check(la2.openHandles.length === 0, `openHandles after close = ${la2.openHandles.length}`);
}
if (["workbuddy", "zcode"].includes(agent)) {
  const timeout = await client.callTool({ name: "run_task", arguments: { agent, cwd, permission: "allow", timeout_sec: 1,
    prompt: "You are a test subagent. Run sleep 10 using Bash, then reply DONE. Do nothing else." } }, undefined, { timeout: 30_000 });
  if (timeout.isError) check(false, `timeout test: ${timeout.content[0].text}`);
  else {
    const timed = parse(timeout);
    check(timed.stopReason === "timeout" && timed.sessionClosed === true, `${agent} timeout reports sessionClosed=true`);
    const after = parse(await client.callTool({ name: "list_agents", arguments: {} }));
    check(after.openHandles.length === 0, "timeout removes the closed handle from the pool");
    const followup = await client.callTool({ name: "reply_task", arguments: { handle: timed.handle, prompt: "PONG" } });
    check(followup.isError === true && /unknown or closed handle/.test(followup.content[0].text), "timed-out handle cannot accept another turn");
  }
}
await client.close();
console.log(ok ? "\nMCP CHECK: PASS" : "\nMCP CHECK: FAIL");
process.exit(ok ? 0 : 1);
