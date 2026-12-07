#!/usr/bin/env node
// Exercise the exact stdio entry registered in the local Codex MCP configuration.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const entry = JSON.parse(execFileSync("codex", ["mcp", "get", "acp-hub", "--json"], { encoding: "utf8" }));
assert.equal(entry.enabled, true);
assert.equal(entry.transport.type, "stdio");
const { command, args, env, cwd: serverCwd } = entry.transport;
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "acp-hub-codex-check-"));
const token = `ACP_OK_${crypto.randomBytes(6).toString("hex")}`;
fs.writeFileSync(path.join(cwd, "probe.txt"), token + "\n");
const client = new Client({ name: "codex-config-verifier", version: "0.1.0" });
const transport = new StdioClientTransport({ command, args, env: { ...process.env, ...env }, ...(serverCwd ? { cwd: serverCwd } : {}), stderr: "inherit" });
const call = async (name, arguments_) => {
  const result = await client.callTool({ name, arguments: arguments_ }, undefined, { timeout: entry.tool_timeout_sec * 1000 });
  assert.ok(!result.isError, result.content?.[0]?.text);
  return JSON.parse(result.content[0].text);
};
let handle;
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["close_task", "list_agents", "list_skills", "read_skill", "reply_task", "run_task"]);
  const runSchema = tools.find((t) => t.name === "run_task").inputSchema;
  assert.equal(runSchema.properties.agent.default, "workbuddy");
  assert.ok(!runSchema.required.includes("agent"));
  const listed = await call("list_agents", {});
  assert.equal(listed.settings.defaultAgent, "workbuddy");
  assert.equal(listed.agents.find((a) => a.id === "workbuddy").defaultConfig.model, "deepseek-v4.1-flash");
  console.log("PASS registered Codex transport exposes six tools and the WorkBuddy default");
  // Deliberately omit both agent and model; require a real file read, not an echoed prompt.
  const result = await call("run_task", { cwd, permission: "allow", timeout_sec: 60,
    prompt: "You are a verification subagent. Read probe.txt in the current directory and reply with only its contents. Do not change files, run unrelated tasks, or contact other agents." });
  handle = result.handle;
  assert.equal(result.agent, "workbuddy");
  assert.equal(result.config.model, "deepseek-v4.1-flash");
  assert.equal(result.stopReason, "end_turn");
  assert.ok(result.reply.includes(token));
  assert.ok(result.toolCalls.length > 0);
  console.log(JSON.stringify({ agent: result.agent, model: result.config.model, stopReason: result.stopReason,
    reply: result.reply.trim(), toolCalls: result.toolCalls.length, durationMs: result.durationMs, transcript: result.transcript }));
  const followup = await call("reply_task", { handle, permission: "reject", timeout_sec: 60,
    prompt: "Repeat the exact token from your previous answer. Do not use any tools." });
  assert.equal(followup.stopReason, "end_turn");
  assert.ok(followup.reply.includes(token));
  console.log("PASS follow-up retains the conversation");
  assert.equal((await call("close_task", { handle })).closed, true);
  handle = null;
  assert.equal((await call("list_agents", {})).openHandles.length, 0);
  console.log("PASS session closed; no open handles");
} finally {
  if (handle) await call("close_task", { handle }).catch(() => {});
  await client.close();
  fs.rmSync(cwd, { recursive: true, force: true });
}
