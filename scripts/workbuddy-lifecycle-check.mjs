#!/usr/bin/env node
// Real macOS integration check: loopback authentication, cancellation, and process cleanup.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { AcpSession } from "../acp-client.mjs";
import { getAgent } from "../agents.mjs";

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "acp-hub-wb-lifecycle-"));
let session;
let pid;
let endpoint;
try {
  session = await AcpSession.start(getAgent("workbuddy"), { cwd, runsDir: null });
  pid = session.child.pid;
  assert.equal(session.configSummary().model, "deepseek-v4.1-flash");
  console.log("PASS default model is deepseek-v4.1-flash");
  const listeners = execFileSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" })
    .split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1));
  assert.ok(listeners.length > 0 && listeners.every((line) => /^127\.0\.0\.1:\d+$/.test(line)), "listeners must be loopback-only");
  endpoint = `http://${listeners[0]}/api/v1/acp`;
  const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } }),
    signal: AbortSignal.timeout(5000) });
  await response.body?.cancel();
  assert.ok([401, 403].includes(response.status), `unauthenticated ACP returned ${response.status}`);
  console.log("PASS local HTTP listener requires authentication");
  const cancelled = await session.prompt("You are a test subagent. Run sleep 10 using Bash, then reply DONE. Do nothing else.", { permission: "allow", timeoutSec: 2 });
  assert.equal(cancelled.stopReason, "timeout");
  assert.equal(cancelled.sessionClosed, true);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await assert.rejects(fetch(endpoint, { signal: AbortSignal.timeout(2000) }));
  console.log("PASS timeout closes the cancelled process and listener");
  session = await AcpSession.start(getAgent("workbuddy"), { cwd, runsDir: null });
  pid = session.child.pid;
  const newListeners = execFileSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" })
    .split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1));
  assert.ok(newListeners.length > 0 && newListeners.every((line) => /^127\.0\.0\.1:\d+$/.test(line)));
  endpoint = `http://${newListeners[0]}/api/v1/acp`;
  const recovered = await session.prompt("The earlier test was cancelled. Reply with exactly PONG. Do not use tools.", { permission: "reject", timeoutSec: 60 });
  assert.equal(recovered.stopReason, "end_turn");
  assert.match(recovered.reply, /\bPONG\b/);
  console.log("PASS a fresh session works after cancellation");
} finally {
  await session?.close();
  fs.rmSync(cwd, { recursive: true, force: true });
}
assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
await assert.rejects(fetch(endpoint, { signal: AbortSignal.timeout(2000) }));
console.log("PASS close stops the process and its HTTP listener");
