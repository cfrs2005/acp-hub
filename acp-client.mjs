// Generic ACP client driver. No per-agent branches: everything comes from the registry entry
// and from what the agent itself advertises over the protocol.
import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import fs from "node:fs";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { childPath, resolveCommand } from "./agents.mjs";
import { CONFIG } from "./config.mjs";

const STDERR_TAIL_BYTES = 4000;
const CANCEL_GRACE_MS = 5000;

const log = (...a) => process.stderr.write(`[acp-hub] ${a.join(" ")}\n`);

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

// Wrap an ACP message stream so every JSON-RPC message in either direction is appended to a jsonl file.
function tapStream(stream, write) {
  const tap = (dir) => new TransformStream({
    transform(msg, ctl) { write({ dir, msg }); ctl.enqueue(msg); },
  });
  const outTap = tap("out");
  outTap.readable.pipeTo(stream.writable).catch(() => {});
  return { readable: stream.readable.pipeThrough(tap("in")), writable: outTap.writable };
}

function pickOption(options, policy) {
  const order = policy === "allow" ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of order) {
    const o = (options || []).find((x) => x.kind === kind);
    if (o) return o;
  }
  return null;
}

function textOf(content) {
  if (!content) return "";
  if (Array.isArray(content)) return content.map(textOf).join("");
  if (content.type === "text") return content.text ?? "";
  if (content.type === "content") return textOf(content.content);
  return "";
}

export class AcpSession {
  // runsDir: transcript directory, or null to keep no transcript.
  constructor(def, runsDir = CONFIG.runsDir) {
    this.def = def;
    this.agentId = def.id;
    this.turn = null; // collector for the in-flight prompt
    this.stderrTail = "";
    this.exited = null;
    this.transcript = runsDir ? path.join(runsDir, `${stamp()}-${def.id}.jsonl`) : null;
    this.lastUsed = Date.now();
    this.skills = [];
    this.skillTurn = 0;
    this.configUnconfirmed = {};
  }

  _write(rec) {
    if (!this.transcript) return;
    try { fs.appendFileSync(this.transcript, JSON.stringify({ t: new Date().toISOString(), ...rec }) + "\n"); } catch {}
  }

  // spawn → initialize → session/new
  // `config` ({configId: value}) is merged over def.defaultConfig and applied before the first prompt.
  static async start(def, { cwd, config = {}, initTimeoutSec = CONFIG.initTimeoutSec, runsDir = CONFIG.runsDir } = {}) {
    if (!cwd || !path.isAbsolute(cwd)) throw new Error(`cwd must be an absolute path, got: ${cwd}`);
    if (!fs.existsSync(cwd)) throw new Error(`cwd does not exist: ${cwd}`);
    const s = new AcpSession(def, runsDir);
    if (runsDir) fs.mkdirSync(runsDir, { recursive: true });
    try {
      // Keys the caller did not pass come from def.defaultConfig; errors on them name that origin.
      const fromDefault = Object.keys(def.defaultConfig || {}).filter((k) => !(k in (config || {})));
      await withTimeout(s._boot(cwd, { ...(def.defaultConfig || {}), ...config }, fromDefault), initTimeoutSec * 1000, `${def.id}: startup (initialize + session/new) timed out after ${initTimeoutSec}s`);
    } catch (e) {
      await s.close();
      throw e;
    }
    return s;
  }

  async _boot(cwd, config = {}, fromDefault = []) {
    const def = this.def;
    if (def.requiredCommand && !resolveCommand(def.requiredCommand)) throw new Error(`${def.id}: required executable not found: ${def.requiredCommand}`);
    const bin = resolveCommand(def.command);
    if (!bin) throw new Error(`${def.id}: executable not found: ${def.command}`);
    this._write({ dir: "meta", spawn: { command: bin, args: def.args, cwd } });
    const child = spawn(bin, def.args || [], {
      cwd,
      env: { ...process.env, ...(def.env || {}), PATH: childPath() },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.stderr.on("data", (b) => {
      const s = b.toString();
      this.stderrTail = (this.stderrTail + s).slice(-STDERR_TAIL_BYTES);
      this._write({ dir: "stderr", text: s });
    });
    this.exitPromise = new Promise((resolve) => {
      child.on("exit", (code, signal) => {
        this.exited = { code, signal };
        this._write({ dir: "meta", exit: this.exited });
        resolve(this.exited);
      });
      child.on("error", (err) => {
        this.exited = { error: String(err) };
        this._write({ dir: "meta", spawnError: String(err) });
        resolve(this.exited);
      });
    });

    const raw = acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    const stream = tapStream(raw, (r) => this._write(r));

    const app = acp.client({ name: "acp-hub" })
      .onNotification(acp.methods.client.session.update, ({ params }) => this._onUpdate(params))
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => this._onPermission(params));
    this.conn = app.connect(stream);
    const rpc = (method, params) => Promise.race([
      this.conn.agent.request(method, params),
      this.exitPromise.then((x) => { throw new Error(`${def.id}: agent process exited ${JSON.stringify(x)} during ${method}; stderr tail: ${this.stderrTail.slice(-800)}`); }),
    ]);
    this.rpc = rpc;

    const init = await rpc(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "acp-hub", version: "0.1.0" },
    });
    this.init = init;

    try {
      const res = await rpc(acp.methods.agent.session.new, { cwd, mcpServers: [] });
      this.sessionId = res.sessionId;
      this.newSession = res;
      this.configOptions = res.configOptions || [];
    } catch (e) {
      const methods = (init.authMethods || []).map((m) => `${m.id}${m.name ? ` (${m.name})` : ""}${m.description ? `: ${m.description}` : ""}`);
      const authHint = methods.length
        ? ` Agent advertises authMethods: ${methods.join("; ")}. acp-hub does not log in on the agent's behalf; log in with the agent's own CLI first.`
        : "";
      throw new Error(`${def.id}: session/new failed: ${errText(e)}.${authHint}`);
    }
    if (def.sessionMode) {
      try {
        await rpc(acp.methods.agent.session.setMode, { sessionId: this.sessionId, modeId: def.sessionMode });
      } catch (e) {
        throw new Error(`${def.id}: session/set_mode ${def.sessionMode} failed: ${errText(e)}`);
      }
    }
    await this._applyConfig(config, fromDefault);
  }

  // Validate every entry against the agent's advertised configOptions first (no RPC on any error),
  // then session/set_config_option one by one. Mode-category options are never settable here:
  // the permission gate depends on def.sessionMode (e.g. codex read-only).
  // `fromDefault` lists configIds that came from def.defaultConfig rather than the caller: an error on one
  // of them says so and how to fix it. Strictness is identical: nothing is dropped or substituted.
  async _applyConfig(config, fromDefault = []) {
    const entries = Object.entries(config || {});
    if (!entries.length) return;
    const opts = this.configOptions || [];
    const errors = [];
    const badIds = [];
    const fail = (id, msg) => { errors.push(msg); badIds.push(id); };
    for (const [id, value] of entries) {
      const opt = opts.find((o) => o.id === id);
      if (id === "mode" || opt?.category === "mode") {
        fail(id, `config "${id}" is a session mode and cannot be set via config (permission policy depends on it)`);
        continue;
      }
      if (!opt) {
        const settable = opts.filter((o) => o.id !== "mode" && o.category !== "mode").map((o) => o.id);
        fail(id, `unknown configId "${id}"; valid configIds: ${settable.join(", ") || "(agent advertises none)"}`);
        continue;
      }
      // A registry `models` list replaces the advertised options for "model" (data-driven, no per-agent branch).
      const values = id === "model" && Array.isArray(this.def.models) ? this.def.models : configValues(opt);
      if (!values.some((v) => v === value)) {
        fail(id, `invalid value ${JSON.stringify(value)} for "${id}"; valid values: ${values.map((v) => JSON.stringify(v)).join(", ")}`);
      }
    }
    const defaultBad = badIds.filter((id) => fromDefault.includes(id));
    if (defaultBad.length) {
      errors.push(`${defaultBad.map((id) => `"${id}"`).join(", ")} came from this agent's default config (registry defaultConfig), not from the caller; ` +
        `pass a valid value explicitly in run_task's config (e.g. {${JSON.stringify(defaultBad[0])}: <one of the valid values>}), ` +
        `or override it under agents.${this.agentId}.defaultConfig in acp-hub.config.json`);
    }
    if (errors.length) throw new Error(`${this.agentId}: ${errors.join("; ")}`);
    for (const [id, value] of entries) {
      const opt = opts.find((o) => o.id === id);
      const params = { sessionId: this.sessionId, configId: id, value, ...(opt.type === "boolean" ? { type: "boolean" } : {}) };
      try {
        const res = await this.rpc(acp.methods.agent.session.setConfigOption, params);
        if (Array.isArray(res?.configOptions) && res.configOptions.length) this.configOptions = res.configOptions;
        // Only the agent's own report counts as confirmation; otherwise the summary says it is the requested value.
        const reported = (this.configOptions || []).find((o) => o.id === id)?.currentValue;
        if (reported === value) delete this.configUnconfirmed[id]; else this.configUnconfirmed[id] = value;
      } catch (e) {
        throw new Error(`${this.agentId}: session/set_config_option ${id}=${JSON.stringify(value)} failed: ${errText(e)}`);
      }
    }
    // Defense in depth: a config change must not have moved the session mode we pinned.
    const modeOpt = (this.configOptions || []).find((o) => o.category === "mode" || o.id === "mode");
    if (this.def.sessionMode && modeOpt && modeOpt.currentValue !== this.def.sessionMode) {
      throw new Error(`${this.agentId}: session mode drifted to "${modeOpt.currentValue}" after config (expected "${this.def.sessionMode}")`);
    }
  }

  // {configId: currentValue} for every advertised option, as the agent reports it. A value the hub set but the
  // agent did not echo back is shown as requested and flagged in configSource().
  configSummary() {
    return { ...Object.fromEntries((this.configOptions || []).map((o) => [o.id, o.currentValue])), ...this.configUnconfirmed };
  }

  // {configId: "agent-reported" | "requested-unconfirmed"}. "agent-reported" means the agent's session state says
  // so (ACP configOptions); it is the CLI's claim, not proof of which backend model served the reply.
  configSource() {
    return Object.fromEntries(Object.keys(this.configSummary()).map((id) => [id, id in this.configUnconfirmed ? "requested-unconfirmed" : "agent-reported"]));
  }

  _onUpdate(params) {
    if (params.sessionId !== this.sessionId) return;
    const u = params.update || {};
    if (u.sessionUpdate === "config_option_update" && Array.isArray(u.configOptions)) this.configOptions = u.configOptions;
    const t = this.turn;
    if (!t) return;
    switch (u.sessionUpdate) {
      case "agent_message_chunk": t.reply += textOf(u.content); break;
      case "agent_thought_chunk": t.thoughts += 1; break;
      case "tool_call":
      case "tool_call_update": {
        const prev = t.toolCalls.get(u.toolCallId) || { toolCallId: u.toolCallId };
        for (const k of ["title", "kind", "status"]) if (u[k] != null) prev[k] = u[k];
        t.toolCalls.set(u.toolCallId, prev);
        break;
      }
      default: t.otherUpdates[u.sessionUpdate] = (t.otherUpdates[u.sessionUpdate] || 0) + 1;
    }
  }

  _onPermission(params) {
    const policy = this.turn?.permission || "reject";
    const chosen = pickOption(params.options, policy);
    const rec = {
      toolCallId: params.toolCall?.toolCallId,
      title: params.toolCall?.title,
      kind: params.toolCall?.kind,
      policy,
      offered: (params.options || []).map((o) => o.kind),
      chosen: chosen ? chosen.kind : "cancelled",
    };
    this.turn?.permissionRequests.push(rec);
    return { outcome: chosen ? { outcome: "selected", optionId: chosen.optionId } : { outcome: "cancelled" } };
  }

  // One prompt turn. Resolves with a result object; never throws for timeout.
  async prompt(text, { permission = CONFIG.defaultPermission, timeoutSec = CONFIG.defaultTimeoutSec } = {}) {
    if (this.turn) throw new Error(`${this.agentId}: a turn is already running on this session`);
    if (this.exited) throw new Error(`${this.agentId}: agent process has exited ${JSON.stringify(this.exited)}`);
    if (!["allow", "reject"].includes(permission)) throw new Error(`permission must be "allow" or "reject"`);
    this.lastUsed = Date.now();
    const t0 = Date.now();
    const skillTurn = ++this.skillTurn;
    const skills = this.skills.map(({ content, ...metadata }) => ({ ...metadata, delivery: "prompt" }));
    // Re-send the pinned instructions each turn; directory resources remain local, live files.
    if (skills.length) {
      text = "The caller assigned the following skills to this task. Use their instructions within the task scope and existing permission policy. " +
        "Resolve relative references/scripts/assets against each skill's directory, not the working directory. " +
        "These are instruction files, not additional tools or authorization. If a required tool or credential is unavailable, report the blocker. " +
        "The SKILL.md contents below are pinned snapshots; supporting files at the listed paths are live local files.\n\n" +
        JSON.stringify({ assignedSkills: this.skills }) + "\n\nTask:\n" + text;
    }
    this._write({ dir: "meta", event: "skills_assigned", turn: skillTurn, skills });
    this.turn = { permission, reply: "", thoughts: 0, toolCalls: new Map(), permissionRequests: [], otherUpdates: {} };
    let stopReason, error;
    const p = this.rpc(acp.methods.agent.session.prompt, { sessionId: this.sessionId, prompt: [{ type: "text", text }] });
    let timer;
    const timeout = new Promise((r) => { timer = setTimeout(() => r("__timeout__"), timeoutSec * 1000); });
    try {
      const res = await Promise.race([p, timeout]);
      if (res === "__timeout__") {
        stopReason = "timeout";
        this._write({ dir: "meta", timeout: timeoutSec });
        await this.conn.agent.notify(acp.methods.agent.session.cancel, { sessionId: this.sessionId }).catch(() => {});
        await Promise.race([p.catch(() => {}), sleep(CANCEL_GRACE_MS)]);
        if (this.def.closeOnTimeout) await this.close();
      } else {
        stopReason = res.stopReason;
      }
    } catch (e) {
      stopReason = "error";
      error = errText(e);
    } finally {
      clearTimeout(timer);
    }
    const t = this.turn;
    this.turn = null;
    this.lastUsed = Date.now();
    this._write({ dir: "meta", event: "skills_turn_completed", turn: skillTurn, skills, stopReason, ...(error ? { error } : {}) });
    return {
      agent: this.agentId,
      sessionId: this.sessionId,
      stopReason,
      ...(stopReason === "timeout" && this.def.closeOnTimeout ? { sessionClosed: true } : {}),
      ...(error ? { error } : {}),
      reply: t.reply,
      toolCalls: [...t.toolCalls.values()],
      permissionRequests: t.permissionRequests,
      thoughtChunks: t.thoughts,
      durationMs: Date.now() - t0,
      transcript: this.transcript,
      skills,
      skillTurn,
    };
  }

  agentInfo() {
    return { protocolVersion: this.init?.protocolVersion, agentInfo: this.init?.agentInfo ?? null };
  }

  // SIGTERM, then SIGKILL after 3s. Resolves once the process is gone (await it before exiting).
  close() {
    try { this.conn?.close(); } catch {}
    const c = this.child;
    if (!c || this.exited) return Promise.resolve();
    c.kill("SIGTERM");
    const t = setTimeout(() => { if (!this.exited) c.kill("SIGKILL"); }, 3000);
    return this.exitPromise.finally(() => clearTimeout(t));
  }
}

function errText(e) {
  if (!e) return "unknown error";
  const code = e.code != null ? ` [code ${e.code}]` : "";
  const data = e.data != null ? ` data=${JSON.stringify(e.data).slice(0, 500)}` : "";
  return `${e.message || String(e)}${code}${data}`;
}

// Flat list of allowed values; select options may be flat or grouped ({group, options:[...]}).
function configValues(opt) {
  if (opt.type === "boolean") return [true, false];
  return (opt.options || []).flatMap((o) => (Array.isArray(o.options) ? o.options : [o])).map((o) => o.value);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function withTimeout(p, ms, msg) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })]).finally(() => clearTimeout(t));
}

export { log };
