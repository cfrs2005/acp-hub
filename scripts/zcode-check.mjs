#!/usr/bin/env node
// Verify ZCode through the saved Codex MCP transport and check process cleanup.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AcpSession } from "../acp-client.mjs";
import { getAgent } from "../agents.mjs";

const entry = JSON.parse(execFileSync("codex", ["mcp", "get", "acp-hub", "--json"], { encoding: "utf8" }));
assert.equal(entry.enabled, true);
assert.equal(entry.transport.type, "stdio");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "acp-hub-zcode-check-"));
const token = crypto.randomBytes(16).toString("hex");
fs.writeFileSync(path.join(cwd, "token.txt"), token);
const client = new Client({ name: "zcode-integration-check", version: "0.1.0" });
const transport = new StdioClientTransport({ ...entry.transport,
  env: { ...process.env, ...entry.transport.env }, stderr: "inherit" });
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 300_000 });
  assert.ok(!r.isError, r.content?.[0]?.text);
  return JSON.parse(r.content[0].text);
};
let handle, session;
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const run = tools.find(t => t.name === "run_task");
  assert.match(run.description, /complex tasks.*glm-5\.4/);
  const listed = await call("list_agents", {});
  assert.equal(listed.agents.find(a => a.id === "zcode").defaultConfig.model, "glm-5.3-flash");
  const result = await call("run_task", { agent: "zcode", cwd, permission: "reject", timeout_sec: 90,
    prompt: "Read token.txt in the current directory with your file reading tool. Reply only with its contents. Do not change files or contact other agents." });
  handle = result.handle;
  assert.equal(result.config.model, "glm-5.3-flash");
  assert.equal(result.stopReason, "end_turn");
  assert.ok(result.reply.includes(token));
  assert.ok(result.toolCalls.length > 0);
  const again = await call("reply_task", { handle, permission: "reject", timeout_sec: 60,
    prompt: "Repeat the token from the previous turn without using any tools." });
  assert.equal(again.stopReason, "end_turn");
  assert.ok(again.reply.includes(token));
  await call("close_task", { handle }); handle = null;
  assert.equal((await call("list_agents", {})).openHandles.length, 0);
  console.log("PASS saved Codex MCP entry: default Flash, actual file read, follow-up, cleanup, complex-model guidance");

  // Keep a real command alive long enough to cancel, then verify its PID is gone.
  session = await AcpSession.start(getAgent("zcode"), { cwd, runsDir: null });
  const pid = session.child.pid;
  const marker = path.join(cwd, "command.pid");
  const pending = session.prompt("Run exactly this Bash command in the foreground: echo $$ > command.pid; exec sleep 60. Do not background it. Do not run other tools. Then reply DONE.",
    { permission: "allow", timeoutSec: 25 });
  const deadline = Date.now() + 20000;
  while (!fs.existsSync(marker) && Date.now() < deadline) await new Promise(r => setTimeout(r, 200));
  assert.ok(fs.existsSync(marker), "Bash must actually start before cancellation");
  const commandPid = Number(fs.readFileSync(marker, "utf8").trim());
  assert.ok(Number.isSafeInteger(commandPid) && commandPid > 1);
  const timed = await pending;
  assert.equal(timed.stopReason, "timeout");
  assert.equal(timed.sessionClosed, true);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.throws(() => process.kill(commandPid, 0), { code: "ESRCH" });
  console.log("PASS timeout closes the adapter and its running Bash command");
  session = await AcpSession.start(getAgent("zcode"), { cwd, runsDir: null });
  const recoveryPid = session.child.pid;
  const recovered = await session.prompt("Reply exactly RECOVERED. Do not use tools.", { permission: "reject", timeoutSec: 60 });
  assert.equal(recovered.stopReason, "end_turn");
  assert.match(recovered.reply, /RECOVERED/);
  await session.close(); session = null;
  assert.throws(() => process.kill(recoveryPid, 0), { code: "ESRCH" });
  console.log("PASS fresh session after cancellation and normal process shutdown");
} finally {
  if (handle) await call("close_task", { handle }).catch(() => {});
  await session?.close();
  await client.close();
  fs.rmSync(cwd, { recursive: true, force: true });
}
