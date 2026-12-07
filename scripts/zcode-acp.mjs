#!/usr/bin/env node
// ACP embedding adapter for the installed ZCode CLI 0.18.0 runtime.
// stdout is reserved for ACP. Model credentials stay in ZCode's own provider runtime.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

const root = process.env.ZCODE_SOURCE || path.join(process.env.ZCODE_INSTALL || path.join(os.homedir(), ".local/share/zcode"), "source");
const dist = path.join(root, "apps/zcode-cli/packages/cli/dist");
const require = createRequire(import.meta.url);
const zcode = require(path.join(dist, "acp-hub-runtime.cjs"));
const sessions = new Map();
const MODEL_IDS = ["glm-5.3-flash", "glm-5.4"];
let providers, runtimeEnv, connection, closing = false;
const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-hub-zcode-"));
const projectConfigPath = path.join(runtimeDir, "zcode.json");
fs.writeFileSync(projectConfigPath, JSON.stringify({
  hooks: { enabled: false }, plugins: { enabled: false },
  features: { mcp: false }, mcp: { servers: {} },
}));

function getSession(id) {
  const s = sessions.get(id);
  if (!s) throw new Error(`Unknown session ${id}`);
  return s;
}

function configOptions(s) {
  return [{ id: "model", name: "Model", category: "model", type: "select",
    currentValue: s.model, options: [...s.models].map(([value, option]) => ({ value, name: option.label })) }];
}

function notify(s, update) {
  s.notifications = s.notifications.then(() => connection.client.notify(
    acp.methods.client.session.update, { sessionId: s.app.sessionId, update },
  ));
  // Retain the failure for prompt(), but prevent an unhandled rejection between events.
  s.notifications.catch(() => {});
}

function toolKind(name = "") {
  if (/write|edit|patch/i.test(name)) return "edit";
  if (/bash|exec|shell/i.test(name)) return "execute";
  if (/read|glob|grep|search/i.test(name)) return "read";
  return "other";
}

function observe(s, event) {
  if (!s.abort) return;
  const p = event.payload || {};
  if (event.type === "turn_complete") {
    if (typeof p.response === "string") s.response = p.response;
    s.resultType = p.resultType;
  }
  if (event.type === "model_error") s.modelError = p.error?.message || "ZCode model request failed";
  if (event.type === "tool_call_scheduled") {
    s.toolNames.set(p.toolCallId, p.toolName);
    notify(s, { sessionUpdate: "tool_call", toolCallId: String(p.toolCallId),
      title: p.toolName, kind: toolKind(p.toolName), status: "pending" });
  } else if (["tool_call_started", "tool_call_result", "tool_call_error"].includes(event.type)) {
    notify(s, { sessionUpdate: "tool_call_update", toolCallId: String(p.toolCallId),
      status: event.type === "tool_call_started" ? "in_progress"
        : event.type === "tool_call_error" || p.result?.isError ? "failed" : "completed" });
  }
}

async function initialize() {
  runtimeEnv = { ...process.env, ...await zcode.prepareCliProviderRuntimeEnv({
    argv: ["--prompt", "ACP"], env: process.env, entrypoint: path.join(dist, "zcode.cjs"),
  }) };
  providers = await zcode.startProcessProviderRegistryRuntime(runtimeEnv, { standalone: {} });
  return { protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false } },
    agentInfo: { name: "acp-hub-zcode", version: "0.18.0" } };
}

async function newSession({ cwd, mcpServers = [] }) {
  if (closing || !providers) throw new Error("ZCode runtime is not ready");
  if (sessions.size) throw new Error("This adapter supports one session per process");
  if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error("cwd must be an existing absolute directory");
  if (mcpServers.length) throw new Error("Nested MCP servers are not supported by this adapter");
  const s = { model: MODEL_IDS[0], notifications: Promise.resolve(), toolNames: new Map() };
  const permissionBroker = { requestPermission: async (request, options) => {
    const turn = s.abort;
    if (!turn || turn.signal.aborted || options?.signal?.aborted) return { decision: "deny" };
    const response = await connection.client.request(acp.methods.client.session.requestPermission, {
      sessionId: String(s.app.sessionId),
      toolCall: { toolCallId: String(request.toolCallId), title: request.toolName,
        kind: toolKind(request.toolName), status: "pending", rawInput: request.input },
      options: [{ optionId: "allow", kind: "allow_once", name: "Allow once" },
        { optionId: "deny", kind: "reject_once", name: "Reject once" }],
    });
    const allowed = s.abort === turn && !turn.signal.aborted && !options?.signal?.aborted
      && response.outcome.outcome === "selected" && response.outcome.optionId === "allow";
    return { decision: allowed ? "allow" : "deny", reason: "ACP hub permission policy", resolvedAt: new Date() };
  } };
  try {
    s.app = await zcode.createZCodeApp({
      modelSelectionMode: "cli-default", standaloneSessionControl: true, env: runtimeEnv,
      skipUserConfig: true, projectConfigPath,
      providerRegistry: providers.runtime.registryService,
      configuredDefaultModelSelection: providers.configuredDefaultModelSelection,
      providerRuntimeHeadersPort: providers.providerRuntimeHeadersPort,
      providerEndpointRoutingPort: zcode.createDefaultProviderEndpointRoutingPort({
        appVersion: "0.18.0", env: runtimeEnv, workingDirectory: cwd,
      }),
      permissionBroker,
      runtimeConfig: { mode: "build", workingDirectory: cwd, modelStreaming: "on",
        titleGeneration: { enabled: false }, subagents: { alwaysBackground: false } },
      version: "0.18.0",
    });
    const catalog = await s.app.listModels();
    const preferred = providers.configuredDefaultModelSelection?.providerId;
    s.models = new Map(MODEL_IDS.flatMap(id => {
      const matches = catalog.filter(o => o.ref.modelId.toLowerCase() === id && !o.disabledReason);
      const option = matches.find(o => o.ref.providerId === preferred) || (matches.length === 1 ? matches[0] : undefined);
      return option ? [[id, option]] : [];
    }));
    if (!s.models.has(s.model)) throw new Error(`Configured ZCode account does not offer ${s.model}`);
    await setModel(s, s.model);
    s.detach = s.app.runtime.subscribeEvents({ onSessionEvent: event => observe(s, event) });
    if (!zcode.readHeadlessRuntimeFacts(s.app.runtime)) throw new Error("Unsupported ZCode runtime: background lifecycle API missing");
    sessions.set(String(s.app.sessionId), s);
    return { sessionId: String(s.app.sessionId), configOptions: configOptions(s),
      modes: { currentModeId: "build", availableModes: [{ id: "build", name: "Hub approvals" }] } };
  } catch (e) { await s.app?.close(); throw e; }
}

async function setModel(s, value) {
  const option = s.models.get(value);
  if (!option) throw new Error(`Invalid model; valid values: ${[...s.models.keys()].join(", ")}`);
  const selection = zcode.resolveTuiModelSelection("", [...s.models.values()], option.ref);
  // CLI default selection is session-local; do not call its global remember helper.
  await s.app.setModel(selection);
  if (s.app.getModel() !== `${selection.providerId}/${selection.modelId}`) throw new Error("ZCode model selection was not applied");
  s.model = value;
}

async function prompt({ sessionId, prompt }) {
  const s = getSession(sessionId);
  if (s.abort) throw new Error("A turn is already running");
  if (prompt.some(block => block.type !== "text")) throw new Error("Only text prompts are supported");
  s.abort = new AbortController();
  s.response = ""; s.modelError = null; s.resultType = null;
  try {
    const result = await s.app.submitPrompt(prompt.map(b => b.text).join("\n"), { abortSignal: s.abort.signal });
    await zcode.waitForHeadlessSettle({ runtime: zcode.readHeadlessRuntimeFacts(s.app.runtime), signal: s.abort.signal });
    if (s.abort.signal.aborted || s.resultType === "cancelled") return { stopReason: "cancelled" };
    const response = s.response || result.response;
    if (s.resultType?.startsWith("error_") || result.projection.status === "error" || (!response && s.modelError)) {
      throw new Error(s.modelError || `ZCode turn failed: ${s.resultType || result.projection.status}`);
    }
    if (response) notify(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: response } });
    await s.notifications;
    return { stopReason: "end_turn" };
  } catch (e) {
    if (s.abort.signal.aborted) return { stopReason: "cancelled" };
    throw e;
  } finally { s.abort = null; }
}

async function shutdown() {
  if (closing) return;
  closing = true;
  const deadline = setTimeout(() => process.exit(1), 2500);
  for (const s of sessions.values()) s.abort?.abort();
  await Promise.allSettled([...sessions.values()].map(async s => { s.detach?.(); await s.app.close(); }));
  providers?.dispose();
  fs.rmSync(runtimeDir, { recursive: true, force: true });
  clearTimeout(deadline);
  process.exit(0);
}

const agent = acp.agent({ name: "acp-hub-zcode" })
  .onRequest(acp.methods.agent.initialize, initialize)
  .onRequest(acp.methods.agent.session.new, ({ params }) => newSession(params))
  .onRequest(acp.methods.agent.session.setMode, ({ params }) => {
    getSession(params.sessionId);
    if (params.modeId !== "build") throw new Error("Only hub-controlled build mode is supported");
    return {};
  })
  .onRequest(acp.methods.agent.session.setConfigOption, async ({ params }) => {
    const s = getSession(params.sessionId);
    if (s.abort || params.configId !== "model") throw new Error("Only model can be changed while idle");
    await setModel(s, params.value);
    return { configOptions: configOptions(s) };
  })
  .onRequest(acp.methods.agent.session.prompt, ({ params }) => prompt(params))
  .onNotification(acp.methods.agent.session.cancel, ({ params }) => getSession(params.sessionId).abort?.abort());
connection = agent.connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
process.stdin.on("end", shutdown);
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, shutdown);
