// Local skill catalog: synchronous discovery and reading. No script execution and no writes.
// A skill is a directory containing SKILL.md with YAML frontmatter (name, description, optional
// compatibility). Discovery is bounded (depth, directory count, file size) and deduplicates both
// physical directories and physical SKILL.md files while keeping every alias path in `sources`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { parseDocument } from "yaml";

const MAX_SKILL_BYTES = 256 * 1024;
const MAX_PREPARE_BYTES = 512 * 1024;
const MAX_DEPTH = 6;
const MAX_DIRS = 3000;
const MAX_PREPARE_SKILLS = 16;
const SKILL_FILE = "SKILL.md";
const IGNORED_DIRS = new Set([".trash", ".git", "node_modules"]);
const USER_SKILL_ROOTS = [
  ".agents/skills",
  ".codex/skills",
  ".claude/skills",
  ".codebuddy/skills",
  ".config/opencode/skills",
  ".gemini/skills",
  ".gemini/config/skills",
  ".gemini/antigravity-cli/skills",
  ".gemini/antigravity/skills",
  ".zcode/skills",
];
const PROJECT_SKILL_ROOTS = [
  ".agents/skills",
  ".claude/skills",
  ".codex/skills",
  ".codebuddy/skills",
  ".opencode/skills",
  ".gemini/skills",
  ".agent/skills",
  ".zcode/skills",
];

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function decodeUtf8(bytes, label) {
  if (bytes.indexOf(0) !== -1) throw new Error(`${label} contains NUL bytes (binary data)`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} is not valid UTF-8`);
  }
}

// Parse the leading YAML document only; the markdown body is deliberately ignored.
function parseSkillMarkdown(bytes) {
  const text = decodeUtf8(bytes, "SKILL.md");
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = withoutBom.split(/\r?\n/);
  if (lines[0] !== "---") throw new Error('missing YAML frontmatter (first line must be "---")');

  let close = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === "---" || lines[i] === "...") {
      close = i;
      break;
    }
  }
  if (close === -1) throw new Error("unterminated YAML frontmatter");

  let doc;
  try {
    doc = parseDocument(lines.slice(1, close).join("\n"), { uniqueKeys: true, prettyErrors: false });
  } catch (error) {
    throw new Error(`invalid YAML frontmatter: ${error.message}`);
  }
  if (doc.errors.length > 0) {
    throw new Error(`invalid YAML frontmatter: ${doc.errors[0].message.split("\n")[0]}`);
  }

  let data;
  try {
    data = doc.toJS();
  } catch (error) {
    throw new Error(`invalid YAML frontmatter: ${error.message}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("YAML frontmatter must be a mapping");
  }

  const name = typeof data.name === "string" ? data.name.trim() : "";
  const description = typeof data.description === "string" ? data.description.trim() : "";
  if (!name) throw new Error("frontmatter requires a non-empty string name");
  if (!description) throw new Error("frontmatter requires a non-empty string description");

  let compatibility;
  if (data.compatibility !== undefined) {
    if (typeof data.compatibility !== "string") {
      throw new Error("frontmatter compatibility must be a string");
    }
    compatibility = data.compatibility.trim();
  }
  return { name, description, compatibility };
}

function normalizeRelativePath(value) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("skill path must be a non-empty relative path");
  }
  if (value.includes("\0")) throw new Error("skill path must not contain NUL bytes");
  if (path.isAbsolute(value) || path.win32.isAbsolute(value) || /^[A-Za-z]:/.test(value)) {
    throw new Error(`skill path must be relative: ${value}`);
  }
  const parts = value.split(/[\\/]+/);
  if (parts.includes("..")) throw new Error(`skill path must not contain "..": ${value}`);
  const normalized = path.normalize(value);
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    throw new Error(`skill path must stay inside the skill directory: ${value}`);
  }
  return normalized;
}

function isInside(directory, target) {
  return target === directory || target.startsWith(directory.endsWith(path.sep) ? directory : `${directory}${path.sep}`);
}

function describeForError(skill) {
  return `  - ${skill.name} (${skill.id}) at ${skill.directory}`;
}

function resolveSelector(skills, selector) {
  if (typeof selector !== "string" || selector.trim().length === 0) {
    throw new Error("skill selector must be a non-empty string");
  }
  const byId = skills.find((skill) => skill.id === selector);
  if (byId) return byId;

  const matches = skills.filter((skill) => skill.name === selector);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(
      `ambiguous skill name "${selector}" matches ${matches.length} skills; use a stable id:\n` +
        matches.map(describeForError).join("\n"),
    );
  }
  throw new Error(
    `unknown skill "${selector}"; known skills:\n` +
      (skills.length > 0 ? skills.map(describeForError).join("\n") : "  (none)"),
  );
}

// Read one validated relative file inside a canonical skill directory. Used by both readSkill and
// prepareSkills so the same safety rules apply to explicit reads and selected snapshots.
function readSkillFile(skill, relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  const target = path.resolve(skill.directory, normalized);
  if (!isInside(skill.directory, target)) {
    throw new Error(`skill path escapes the skill directory: ${normalized}`);
  }

  let realDirectory;
  let realTarget;
  try {
    realDirectory = fs.realpathSync(skill.directory);
  } catch {
    throw new Error(`skill directory is unavailable: ${skill.directory}`);
  }
  try {
    realTarget = fs.realpathSync(target);
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error(`skill path not found: ${normalized}`);
    throw new Error(`cannot resolve skill path ${normalized}: ${error.message}`);
  }
  if (!isInside(realDirectory, realTarget)) {
    throw new Error(`skill path resolves outside the skill directory: ${normalized}`);
  }

  let stat;
  try {
    stat = fs.statSync(realTarget);
  } catch (error) {
    throw new Error(`cannot stat skill path ${normalized}: ${error.message}`);
  }
  if (!stat.isFile()) throw new Error(`skill path is not a regular file: ${normalized}`);
  if (stat.size > MAX_SKILL_BYTES) throw new Error(`skill file exceeds 256 KiB: ${normalized}`);

  let bytes;
  try {
    bytes = fs.readFileSync(realTarget);
  } catch (error) {
    throw new Error(`cannot read skill path ${normalized}: ${error.message}`);
  }
  if (bytes.length > MAX_SKILL_BYTES) {
    throw new Error(`skill file exceeds 256 KiB: ${normalized}`);
  }

  return {
    path: normalized,
    absolutePath: target,
    sha256: sha256Hex(bytes),
    content: decodeUtf8(bytes, `skill file ${normalized}`),
  };
}

export function defaultSkillRoots(home = os.homedir()) {
  const base = path.resolve(home);
  return USER_SKILL_ROOTS.map((relative) => path.join(base, relative));
}

export function discoverSkills({ cwd, roots = defaultSkillRoots() } = {}) {
  let base = null;
  if (cwd !== undefined && cwd !== null) {
    if (typeof cwd !== "string" || cwd.trim().length === 0) {
      throw new Error("cwd must be an absolute existing directory");
    }
    if (!path.isAbsolute(cwd)) throw new Error(`cwd must be absolute: ${cwd}`);
    base = path.resolve(cwd);
    let stat;
    try {
      stat = fs.statSync(base);
    } catch {
      throw new Error(`cwd does not exist: ${base}`);
    }
    if (!stat.isDirectory()) throw new Error(`cwd is not a directory: ${base}`);
  }

  if (!Array.isArray(roots)) throw new Error("roots must be an array of absolute paths");
  for (const root of roots) {
    if (typeof root !== "string" || !path.isAbsolute(root)) {
      throw new Error(`skills root must be an absolute path: ${String(root)}`);
    }
  }

  const starts = [];
  if (base) {
    for (const relative of PROJECT_SKILL_ROOTS) starts.push(path.join(base, relative));
  }
  for (const root of roots) starts.push(root);

  const skillsByFile = new Map();
  const dirIndex = new Map();
  const activeDirs = new Set();
  const badFiles = new Set();
  const warnings = [];
  const seenStarts = new Set();
  let dirCount = 0;
  let dirLimitWarned = false;

  const warn = (message) => warnings.push(message);

  function inspectSkillFile(aliasSkillPath) {
    let canonical;
    try {
      canonical = fs.realpathSync(aliasSkillPath);
    } catch (error) {
      warn(`${aliasSkillPath}: cannot resolve SKILL.md: ${error.message}`);
      return null;
    }

    const existing = skillsByFile.get(canonical);
    if (existing) {
      existing.sources.add(path.resolve(aliasSkillPath));
      return canonical;
    }
    if (badFiles.has(canonical)) return null;

    let stat;
    try {
      stat = fs.statSync(canonical);
    } catch (error) {
      warn(`${canonical}: cannot stat SKILL.md: ${error.message}`);
      badFiles.add(canonical);
      return null;
    }
    if (!stat.isFile()) {
      warn(`${canonical}: SKILL.md is not a regular file`);
      badFiles.add(canonical);
      return null;
    }
    if (stat.size > MAX_SKILL_BYTES) {
      warn(`${canonical}: SKILL.md exceeds 256 KiB`);
      badFiles.add(canonical);
      return null;
    }

    let bytes;
    try {
      bytes = fs.readFileSync(canonical);
    } catch (error) {
      warn(`${canonical}: cannot read SKILL.md: ${error.message}`);
      badFiles.add(canonical);
      return null;
    }
    if (bytes.length > MAX_SKILL_BYTES) {
      warn(`${canonical}: SKILL.md exceeds 256 KiB`);
      badFiles.add(canonical);
      return null;
    }

    let parsed;
    try {
      parsed = parseSkillMarkdown(bytes);
    } catch (error) {
      warn(`${canonical}: ${error.message}`);
      badFiles.add(canonical);
      return null;
    }

    const skill = {
      id: `skill:${sha256Hex(canonical).slice(0, 24)}`,
      name: parsed.name,
      description: parsed.description,
      directory: path.dirname(canonical),
      skillFile: canonical,
      sha256: sha256Hex(bytes),
      compatibility: parsed.compatibility,
      sources: new Set([path.resolve(aliasSkillPath)]),
    };
    skillsByFile.set(canonical, skill);
    return canonical;
  }

  function walk(aliasDir, depth) {
    let stat;
    try {
      stat = fs.statSync(aliasDir);
    } catch (error) {
      warn(`${aliasDir}: cannot access directory: ${error.message}`);
      return new Map();
    }
    if (!stat.isDirectory()) {
      if (depth === 0) warn(`${aliasDir}: skills root is not a directory`);
      return new Map();
    }

    let realDir;
    try {
      realDir = fs.realpathSync(aliasDir);
    } catch (error) {
      warn(`${aliasDir}: cannot resolve directory: ${error.message}`);
      return new Map();
    }

    // An ancestor's partial catalog must not be expanded through a symlink cycle.
    if (activeDirs.has(realDir)) return new Map();
    const cached = dirIndex.get(realDir);
    if (cached) {
      // The physical tree was already walked. Reuse its relative skill paths but record this
      // alias location for every skill underneath, so no source alias is lost. Return a copy:
      // a cached map can be the map an ancestor is still building (a symlink cycle), and the
      // caller mutates the returned map while iterating it.
      for (const [relative, canonical] of cached) {
        const skill = skillsByFile.get(canonical);
        if (skill) skill.sources.add(path.resolve(aliasDir, relative));
      }
      return new Map(cached);
    }

    if (dirCount >= MAX_DIRS) {
      if (!dirLimitWarned) {
        warn(`skill discovery stopped after ${MAX_DIRS} directories`);
        dirLimitWarned = true;
      }
      dirIndex.set(realDir, new Map());
      return new Map();
    }
    dirCount += 1;

    // Register before descending to stop symlink cycles that point back to an ancestor.
    const entries = new Map();
    dirIndex.set(realDir, entries);
    activeDirs.add(realDir);

    let dirents;
    try {
      dirents = fs.readdirSync(aliasDir, { withFileTypes: true });
    } catch (error) {
      warn(`${aliasDir}: cannot read directory: ${error.message}`);
      activeDirs.delete(realDir);
      return entries;
    }
    dirents.sort((a, b) => compareText(a.name, b.name));

    if (dirents.some((entry) => entry.name === SKILL_FILE)) {
      const canonical = inspectSkillFile(path.join(aliasDir, SKILL_FILE));
      if (canonical) entries.set(SKILL_FILE, canonical);
    }

    if (depth >= MAX_DEPTH) {
      if (dirents.some((entry) => entry.isDirectory() && !IGNORED_DIRS.has(entry.name))) {
        warn(`${aliasDir}: skill discovery reached maximum depth ${MAX_DEPTH}`);
      }
      activeDirs.delete(realDir);
      return entries;
    }

    for (const entry of dirents) {
      if (entry.name === SKILL_FILE || IGNORED_DIRS.has(entry.name)) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;

      const childPath = path.join(aliasDir, entry.name);
      let childStat;
      try {
        childStat = fs.statSync(childPath);
      } catch (error) {
        if (error?.code === "ENOENT") warn(`${childPath}: broken symlink or missing directory`);
        else warn(`${childPath}: cannot access directory: ${error.message}`);
        continue;
      }
      if (!childStat.isDirectory()) continue;

      const childEntries = walk(childPath, depth + 1);
      for (const [relative, canonical] of childEntries) {
        entries.set(path.join(entry.name, relative), canonical);
      }
    }
    activeDirs.delete(realDir);
    return entries;
  }

  for (const start of starts) {
    const key = path.normalize(start);
    if (seenStarts.has(key)) continue;
    seenStarts.add(key);

    let stat;
    try {
      stat = fs.statSync(start);
    } catch (error) {
      // A missing root is normal; anything else is worth surfacing.
      if (error?.code !== "ENOENT") warn(`${start}: cannot access skills root: ${error.message}`);
      continue;
    }
    if (!stat.isDirectory()) {
      warn(`${start}: skills root is not a directory`);
      continue;
    }
    walk(start, 0);
  }

  const skills = [...skillsByFile.values()]
    .map((skill) => {
      const metadata = {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        directory: skill.directory,
        skillFile: skill.skillFile,
        sha256: skill.sha256,
      };
      if (skill.compatibility !== undefined) metadata.compatibility = skill.compatibility;
      metadata.sources = [...skill.sources].sort(compareText);
      return metadata;
    })
    .sort((a, b) => compareText(a.name, b.name) || compareText(a.skillFile, b.skillFile));

  const byName = new Map();
  for (const skill of skills) {
    const ids = byName.get(skill.name);
    if (ids) ids.push(skill.id);
    else byName.set(skill.name, [skill.id]);
  }
  const conflicts = [...byName]
    .filter(([, ids]) => ids.length > 1)
    .map(([name, ids]) => ({ name, ids: [...ids].sort(compareText) }))
    .sort((a, b) => compareText(a.name, b.name));

  return { skills, conflicts, warnings };
}

export function readSkill({ id, cwd, roots, path: relativePath = SKILL_FILE } = {}) {
  const { skills } = discoverSkills({ cwd, roots });
  const skill = resolveSelector(skills, id);
  const read = readSkillFile(skill, relativePath);
  if (read.path === SKILL_FILE && read.sha256 !== skill.sha256) {
    throw new Error(`skill changed during read; retry: ${skill.id}`);
  }
  return {
    skill,
    path: read.path,
    absolutePath: read.absolutePath,
    sha256: read.sha256,
    content: read.content,
  };
}

export function prepareSkills({ skills = [], cwd, roots } = {}) {
  if (!Array.isArray(skills)) throw new Error("skills must be an array of selectors");
  if (skills.length > MAX_PREPARE_SKILLS) {
    throw new Error(`at most ${MAX_PREPARE_SKILLS} skills may be prepared at once`);
  }
  for (const selector of skills) {
    if (typeof selector !== "string" || selector.trim().length === 0) {
      throw new Error("each skill selector must be a non-empty string");
    }
  }
  if (skills.length === 0) return [];

  const catalog = discoverSkills({ cwd, roots });
  const selected = new Map();
  for (const selector of skills) {
    const skill = resolveSelector(catalog.skills, selector);
    if (!selected.has(skill.id)) selected.set(skill.id, skill);
  }

  const prepared = [];
  let totalBytes = 0;
  for (const skill of selected.values()) {
    const read = readSkillFile(skill, SKILL_FILE);
    if (read.sha256 !== skill.sha256) {
      throw new Error(`skill changed during selection; retry: ${skill.id}`);
    }
    const bytes = Buffer.byteLength(read.content, "utf8");
    if (totalBytes + bytes > MAX_PREPARE_BYTES) {
      throw new Error(`prepared SKILL.md text exceeds 512 KiB at skill ${skill.id}`);
    }
    totalBytes += bytes;
    prepared.push({ ...skill, content: read.content });
  }
  return prepared;
}
