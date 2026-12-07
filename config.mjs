// Optional local configuration. Every key has a built-in default, so acp-hub runs without any file.
// Lookup order (first hit wins):
//   1. $ACP_HUB_CONFIG                  (must exist if set)
//   2. <repo>/acp-hub.config.json        (gitignored)
//   3. ~/.config/acp-hub/config.json
// See acp-hub.config.example.json. Unknown keys are rejected so typos fail loudly.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.dirname(fileURLToPath(import.meta.url));

const DEFAULTS = {
  defaultAgent: null,         // null requires callers to choose an agent explicitly
  defaultPermission: "allow", // project owner's choice; set "reject" for read-only-by-default
  runsDir: "runs",            // transcript dir (relative to repo root); null/false = do not write transcripts
  idleTimeoutSec: 900,        // idle sessions are closed after this long
  defaultTimeoutSec: 600,     // per-turn timeout when the caller does not pass timeout_sec
  initTimeoutSec: 120,        // spawn + initialize + session/new timeout
  skillRoots: null,           // null = conventional user directories; [] = project skills only
  agents: {},                 // {id: partial agent def | null}, merged over the built-in registry (agents.mjs)
};

const AGENT_KEYS = ["command", "requiredCommand", "args", "env", "sessionMode", "closeOnTimeout", "defaultConfig", "models"];

function expandHome(p) {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}

function findConfigFile() {
  const fromEnv = process.env.ACP_HUB_CONFIG;
  if (fromEnv) {
    const p = path.resolve(expandHome(fromEnv));
    if (!fs.existsSync(p)) throw new Error(`ACP_HUB_CONFIG points to a missing file: ${p}`);
    return p;
  }
  for (const p of [path.join(REPO_ROOT, "acp-hub.config.json"), path.join(os.homedir(), ".config/acp-hub/config.json")]) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function fail(file, msg) {
  throw new Error(`acp-hub config ${file}: ${msg}`);
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const posNum = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

function validateAgent(file, id, def, baseDir) {
  if (def === null) return null; // removes a built-in agent
  if (!isObj(def)) fail(file, `agents.${id} must be an object or null`);
  for (const k of Object.keys(def)) if (!AGENT_KEYS.includes(k)) fail(file, `agents.${id}: unknown key "${k}" (allowed: ${AGENT_KEYS.join(", ")})`);
  const out = { ...def };
  for (const key of ["command", "requiredCommand"]) {
    if (!(key in def)) continue;
    if (typeof def[key] !== "string" || !def[key]) fail(file, `agents.${id}.${key} must be a non-empty string`);
    const c = expandHome(def[key]);
    // A path with a separator is resolved against the config file's directory; a bare name goes through PATH.
    out[key] = c.includes("/") && !path.isAbsolute(c) ? path.resolve(baseDir, c) : c;
  }
  if ("args" in def && !(Array.isArray(def.args) && def.args.every((a) => typeof a === "string"))) fail(file, `agents.${id}.args must be a string array`);
  if ("env" in def && !(isObj(def.env) && Object.values(def.env).every((v) => typeof v === "string"))) fail(file, `agents.${id}.env must be an object of strings`);
  if ("sessionMode" in def && def.sessionMode !== null && typeof def.sessionMode !== "string") fail(file, `agents.${id}.sessionMode must be a string or null`);
  if ("closeOnTimeout" in def && typeof def.closeOnTimeout !== "boolean") fail(file, `agents.${id}.closeOnTimeout must be a boolean`);
  if ("defaultConfig" in def && !isObj(def.defaultConfig)) fail(file, `agents.${id}.defaultConfig must be an object`);
  if ("models" in def && def.models !== null && !(Array.isArray(def.models) && def.models.length && def.models.every((m) => typeof m === "string" && m)))
    fail(file, `agents.${id}.models must be a non-empty array of non-empty strings, or null`);
  return out;
}

export function loadConfig() {
  const file = findConfigFile();
  let raw = {};
  if (file) {
    try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { fail(file, `cannot parse JSON: ${e.message}`); }
    if (!isObj(raw)) fail(file, "top level must be a JSON object");
  }
  const baseDir = file ? path.dirname(file) : REPO_ROOT;
  for (const k of Object.keys(raw)) {
    if (k.startsWith("$") || k.startsWith("_")) continue; // comments / $schema
    if (!(k in DEFAULTS)) fail(file, `unknown key "${k}" (allowed: ${Object.keys(DEFAULTS).join(", ")})`);
  }
  const cfg = { ...DEFAULTS, ...raw, file };

  if (cfg.defaultAgent !== null && (typeof cfg.defaultAgent !== "string" || !cfg.defaultAgent.trim())) fail(file, "defaultAgent must be a non-empty string or null");
  if (!["allow", "reject"].includes(cfg.defaultPermission)) fail(file, `defaultPermission must be "allow" or "reject"`);
  for (const k of ["idleTimeoutSec", "defaultTimeoutSec", "initTimeoutSec"]) if (!posNum(cfg[k])) fail(file, `${k} must be a positive number`);
  if (cfg.defaultTimeoutSec > 3600) fail(file, "defaultTimeoutSec must be <= 3600");

  if (cfg.runsDir === null || cfg.runsDir === false) cfg.runsDir = null;
  else if (typeof cfg.runsDir === "string" && cfg.runsDir) cfg.runsDir = path.resolve("runsDir" in raw ? baseDir : REPO_ROOT, expandHome(cfg.runsDir));
  else fail(file, "runsDir must be a non-empty string, null or false");

  if (cfg.skillRoots !== null) {
    if (!Array.isArray(cfg.skillRoots) || !cfg.skillRoots.every((p) => typeof p === "string" && p.trim())) {
      fail(file, "skillRoots must be an array of non-empty paths or null");
    }
    cfg.skillRoots = [...new Set(cfg.skillRoots.map((p) => path.resolve(baseDir, expandHome(p))))];
  }

  if (!isObj(cfg.agents)) fail(file, "agents must be an object keyed by agent id");
  cfg.agents = Object.fromEntries(Object.entries(cfg.agents).map(([id, def]) => [id, validateAgent(file, id, def, baseDir)]));
  return cfg;
}

// A bad config is fatal: print one clear line instead of a stack trace and exit.
export const CONFIG = (() => {
  try { return loadConfig(); } catch (e) {
    process.stderr.write(`[acp-hub] ${e.message}\n`);
    process.exit(1);
  }
})();
