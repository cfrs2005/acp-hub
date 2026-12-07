#!/usr/bin/env node
// Prove run_task's `config` works end to end over MCP: requested model is applied (config.model echoes it)
// and the model actually replies; bad values / mode overrides are refused before any prompt.
// usage: node scripts/model-check.mjs [--only <agent>]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1] : null;
const parse = (r) => JSON.parse(r.content[0].text);
const tempDirs = [];
process.on("exit", () => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "acp-hub-model-")); tempDirs.push(d); return d; };

const POSITIVE = [
  ["zcode", "glm-5.3-flash"],
  ["zcode", "glm-5.4"],
  ["workbuddy", "deepseek-v4.1-flash"],
  ["workbuddy", "hy4flash-free"],
  ["codex", "gpt-6.2-sol"],
  ["opencode", "opencode-go/deepseek-v4.1-flash"],
  ["opencode", "opencode-go/glm-5.3"],
  ["antigravity", "gemini-pro-orchestrator"],
].filter(([a]) => !only || a === only);
const MODE_REFUSE = ["codex", "opencode", "antigravity", "workbuddy", "zcode"].filter((a) => !only || a === only);

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(HERE, "..", "server.mjs")], stderr: "inherit" });
const client = new Client({ name: "acp-hub-model-check", version: "0.1.0" });
await client.connect(transport);
const results = [];
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); results.push(cond); };
const run = (args) => client.callTool({ name: "run_task", arguments: { cwd: tmp(), permission: "reject", timeout_sec: 240, ...args } }, undefined, { timeout: 300_000 });

for (const [agent, model] of POSITIVE) {
  const r = await run({ agent, prompt: "Reply with one short sentence that includes the word BANANA.", config: { model } });
  if (r.isError) { check(false, `${agent} model=${model} -> error: ${r.content[0].text.slice(0, 600)}`); continue; }
  const res = parse(r);
  const reply = res.reply.trim();
  check(res.config?.model === model && res.stopReason === "end_turn" && /banana/i.test(reply),
    `${agent} request model=${model} -> config.model=${res.config?.model} mode=${res.config?.mode} stop=${res.stopReason} ${res.durationMs}ms reply=${JSON.stringify(reply.slice(0, 200))}${res.error ? ` error=${res.error}` : ""}`);
  await client.callTool({ name: "close_task", arguments: { handle: res.handle } });
}

for (const agent of ["codex", "workbuddy", "zcode"].filter((a) => !only || a === only)) {
  const expected = agent === "zcode" ? "glm-5.4" : agent === "workbuddy" ? "hy4flash-free" : "gpt-6.2-sol";
  const r = await run({ agent, prompt: "Reply with exactly: SHOULD-NOT-RUN", config: { model: "not-a-model" } });
  const text = r.content[0].text;
  check(r.isError === true && text.includes(expected) && !text.includes("SHOULD-NOT-RUN\""),
    `${agent} model=not-a-model -> isError=${r.isError} lists ${expected}=${text.includes(expected)} msg=${JSON.stringify(text.slice(0, 300))}`);
  const r2 = await run({ agent, prompt: "x", config: { modle: expected } });
  check(r2.isError === true && /valid configIds: .*model/.test(r2.content[0].text), `${agent} configId typo -> ${JSON.stringify(r2.content[0].text.slice(0, 300))}`);
}

for (const agent of MODE_REFUSE) {
  const r = await run({ agent, prompt: "Reply with exactly: SHOULD-NOT-RUN", config: { mode: "agent-full-access" } });
  check(r.isError === true && /session mode and cannot be set/.test(r.content[0].text), `${agent} config {mode:"agent-full-access"} -> isError=${r.isError} msg=${JSON.stringify(r.content[0].text.slice(0, 200))}`);
}

const la = parse(await client.callTool({ name: "list_agents", arguments: {} }));
check(la.openHandles.length === 0, `openHandles at end = ${la.openHandles.length}`);
await client.close();
const fails = results.filter((x) => !x).length;
console.log(`\nMODEL CHECK: ${results.length - fails}/${results.length} PASS`);
process.exit(fails ? 1 : 0);
