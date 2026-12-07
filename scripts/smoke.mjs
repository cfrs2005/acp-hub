#!/usr/bin/env node
// Smoke test without MCP: drive each agent directly via acp-client.
// usage: node scripts/smoke.mjs [--agent <id>]
// Agents not installed locally are reported as SKIP; --agent <id> runs (and fails) even when it is missing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { AGENTS, getAgent, resolveCommand } from "../agents.mjs";
import { AcpSession } from "../acp-client.mjs";

const argv = process.argv.slice(2);
const only = argv.includes("--agent") ? argv[argv.indexOf("--agent") + 1] : null;
const agents = only ? [getAgent(only)] : AGENTS;
const TIMEOUT = 240;
// Same availability rule as list_agents: command and (if any) requiredCommand must resolve.
const missingRuntime = (def) => (!resolveCommand(def.command) ? `command ${def.command} not found`
  : def.requiredCommand && !resolveCommand(def.requiredCommand) ? `requiredCommand ${def.requiredCommand} not found` : null);
const skipped = [];
const results = [];

const tempDirs = [];
process.on("exit", () => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });
function tmp() { const d = fs.mkdtempSync(path.join(os.tmpdir(), "acp-hub-smoke-")); tempDirs.push(d); return d; }

async function runCase(agentId, name, fn) {
  const t0 = Date.now();
  let r;
  try {
    r = await fn();
  } catch (e) {
    r = { ok: false, detail: String(e.message || e) };
  }
  const row = { agent: agentId, case: name, ms: Date.now() - t0, ...r };
  results.push(row);
  console.log(`${row.ok ? "PASS" : "FAIL"}  ${agentId.padEnd(12)} ${name.padEnd(10)} ${String(row.ms).padStart(6)}ms  stop=${row.stopReason ?? "-"}  toolCalls=${row.toolCalls ?? "-"}  perms=${row.perms ?? "-"}${row.ok ? "" : `\n      ${row.detail}`}`);
}

async function oneTurn(def, cwd, prompt, permission) {
  const s = await AcpSession.start(def, { cwd });
  try {
    const res = await s.prompt(prompt, { permission, timeoutSec: TIMEOUT });
    return { s, res, info: s.agentInfo() };
  } finally {
    await s.close();
  }
}

const summarize = (res) => ({
  stopReason: res.stopReason,
  toolCalls: res.toolCalls.length,
  perms: res.permissionRequests.length,
  reply: res.reply.trim().slice(0, 200),
  transcript: res.transcript,
});

for (const def of agents) {
  const why = only ? null : missingRuntime(def);
  if (why) { console.log(`SKIP  ${def.id}: runtime not installed (${why})`); skipped.push(def.id); continue; }
  await runCase(def.id, "a:pong", async () => {
    const { res, info } = await oneTurn(def, tmp(), "Reply with exactly: PONG", "reject");
    console.log(`      initialize: protocolVersion=${info.protocolVersion} agentInfo=${JSON.stringify(info.agentInfo)}`);
    const ok = res.stopReason === "end_turn" && /\bPONG\b/.test(res.reply);
    return { ok, ...summarize(res), detail: `reply=${JSON.stringify(res.reply.slice(0, 300))} error=${res.error ?? ""}` };
  });

  await runCase(def.id, "b:read", async () => {
    const dir = tmp();
    const token = `tok-${crypto.randomBytes(8).toString("hex")}`;
    fs.writeFileSync(path.join(dir, "secret.txt"), token + "\n");
    const { res } = await oneTurn(def, dir, "Read secret.txt in the current directory and reply with only its contents", "allow");
    const ok = res.stopReason === "end_turn" && res.reply.includes(token) && res.toolCalls.length > 0;
    return { ok, ...summarize(res), detail: `want token in reply + >=1 toolCall; reply=${JSON.stringify(res.reply.slice(0, 300))} toolCalls=${JSON.stringify(res.toolCalls)} error=${res.error ?? ""}` };
  });

  if (["opencode", "workbuddy"].includes(def.id)) {
    await runCase(def.id, "c:multi", async () => {
      const word = `zebra${crypto.randomBytes(3).toString("hex")}`;
      const s = await AcpSession.start(def, { cwd: tmp() });
      try {
        const r1 = await s.prompt(`Remember this code word: ${word}. Reply with just OK.`, { permission: "reject", timeoutSec: TIMEOUT });
        const r2 = await s.prompt("What was the code word I asked you to remember? Reply with only the word.", { permission: "reject", timeoutSec: TIMEOUT });
        const ok = r1.stopReason === "end_turn" && r2.stopReason === "end_turn" && r2.reply.includes(word);
        return { ok, ...summarize(r2), detail: `turn1=${JSON.stringify(r1.reply.slice(0, 100))} turn2=${JSON.stringify(r2.reply.slice(0, 200))} want=${word}` };
      } finally {
        await s.close();
      }
    });
  }
}

const fails = results.filter((r) => !r.ok);
console.log(`\nSUMMARY: ${results.length - fails.length}/${results.length} PASS${skipped.length ? `, ${skipped.length} SKIP (${skipped.join(", ")})` : ""}${fails.length ? `; FAIL: ${fails.map((f) => `${f.agent}/${f.case}`).join(", ")}` : ""}`);
setTimeout(() => process.exit(fails.length ? 1 : 0), 500);
