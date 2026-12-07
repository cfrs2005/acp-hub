#!/usr/bin/env node
// Standalone checks for skills.mjs. Uses only temporary directories and cleans them up.
// usage: node scripts/skills-unit-check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { defaultSkillRoots, discoverSkills, readSkill, prepareSkills } from "../skills.mjs";

const MAX_SKILL_BYTES = 256 * 1024;
const tempDirs = [];
process.on("exit", () => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tmp(prefix = "acp-hub-skills-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function makeSkill(root, relativeDir, content) {
  const dir = path.join(root, relativeDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), content);
  return dir;
}

function simpleSkill(root, relativeDir, name, { description = `Description of ${name}.`, compatibility, body = "# Body\n" } = {}) {
  const frontmatter = ["---", `name: ${JSON.stringify(name)}`, `description: ${JSON.stringify(description)}`];
  if (compatibility !== undefined) frontmatter.push(`compatibility: ${JSON.stringify(compatibility)}`);
  frontmatter.push("---", body);
  return makeSkill(root, relativeDir, frontmatter.join("\n"));
}

function throws(fn, pattern, label) {
  try {
    fn();
  } catch (error) {
    assert.match(error.message, pattern, `${label || "call"} threw an unexpected message`);
    return error;
  }
  assert.fail(`${label || "call"} did not throw`);
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test("defaultSkillRoots returns the documented absolute user roots", () => {
  const roots = defaultSkillRoots("/tmp/example-home");
  assert.deepEqual(roots, [
    "/tmp/example-home/.agents/skills",
    "/tmp/example-home/.codex/skills",
    "/tmp/example-home/.claude/skills",
    "/tmp/example-home/.codebuddy/skills",
    "/tmp/example-home/.config/opencode/skills",
    "/tmp/example-home/.gemini/skills",
    "/tmp/example-home/.gemini/config/skills",
    "/tmp/example-home/.gemini/antigravity-cli/skills",
    "/tmp/example-home/.gemini/antigravity/skills",
    "/tmp/example-home/.zcode/skills",
  ]);
  for (const root of roots) assert.equal(path.isAbsolute(root), true);
});

test("discovers a skill with a YAML block description and returns metadata only", () => {
  const root = tmp();
  const skillDir = makeSkill(root, "alpha", [
    "---",
    "name: alpha-skill",
    "description: |",
    "  First line.",
    "  Second line.",
    'compatibility: "agent>=1"',
    "---",
    "# Alpha",
    "Body of alpha.",
    "",
  ].join("\n"));

  const { skills, conflicts, warnings } = discoverSkills({ roots: [root] });
  assert.equal(warnings.length, 0);
  assert.deepEqual(conflicts, []);
  assert.equal(skills.length, 1);

  const [skill] = skills;
  assert.equal(skill.name, "alpha-skill");
  assert.equal(skill.description, "First line.\nSecond line.");
  assert.equal(skill.compatibility, "agent>=1");
  assert.equal(skill.directory, fs.realpathSync(skillDir));
  assert.equal(skill.skillFile, fs.realpathSync(path.join(skillDir, "SKILL.md")));
  assert.equal(skill.id, `skill:${sha256(skill.skillFile).slice(0, 24)}`);
  assert.equal(skill.sha256, sha256(fs.readFileSync(skill.skillFile)));
  assert.deepEqual(skill.sources, [path.resolve(root, "alpha", "SKILL.md")]);
  assert.equal(Object.hasOwn(skill, "content"), false);
  assert.equal(Object.hasOwn(skill, "body"), false);
});

test("readSkill resolves by exact id and unique name, and defaults to SKILL.md", () => {
  const root = tmp();
  const skillDir = simpleSkill(root, "reader", "reader-skill", { body: "# Reader\nRead me.\n" });
  const { skills } = discoverSkills({ roots: [root] });
  const [skill] = skills;

  for (const selector of [skill.id, "reader-skill"]) {
    const result = readSkill({ id: selector, roots: [root] });
    assert.equal(result.skill.id, skill.id);
    assert.equal(result.path, "SKILL.md");
    assert.equal(result.absolutePath, result.skill.skillFile);
    assert.equal(result.sha256, sha256(fs.readFileSync(path.join(skillDir, "SKILL.md"))));
    assert.match(result.content, /# Reader/);
  }
});

test("malformed and oversized skills warn without aborting the catalog", () => {
  const root = tmp();
  makeSkill(root, "missing-name", "---\ndescription: no name\n---\nbody\n");
  makeSkill(root, "empty-description", "---\nname: empty-desc\ndescription: '   '\n---\nbody\n");
  makeSkill(root, "invalid-yaml", "---\nname: [unterminated\ndescription: x\n---\nbody\n");
  makeSkill(root, "no-frontmatter", "name: no-frontmatter\ndescription: x\n");
  makeSkill(root, "bad-compatibility", "---\nname: bad-compat\ndescription: fine\ncompatibility: 42\n---\nbody\n");
  makeSkill(root, "huge", `---\nname: huge\ndescription: too big\n---\n${"x".repeat(MAX_SKILL_BYTES)}`);
  simpleSkill(root, "good", "good-skill");

  const { skills, warnings } = discoverSkills({ roots: [root] });
  assert.deepEqual(skills.map((skill) => skill.name), ["good-skill"]);
  assert.ok(warnings.length >= 6, `expected at least 6 warnings, got ${warnings.length}`);
  assert.ok(warnings.some((warning) => /compatibility must be a string/.test(warning)));
  assert.ok(warnings.some((warning) => /exceeds 256 KiB/.test(warning)));
});

test("same names at different files are retained, reported as conflicts, and rejected by name", () => {
  const root = tmp();
  const dirA = simpleSkill(root, "a", "duplicate", { description: "First duplicate." });
  const dirB = simpleSkill(root, "b", "duplicate", { description: "Second duplicate." });

  const { skills, conflicts } = discoverSkills({ roots: [root] });
  assert.equal(skills.length, 2);
  assert.deepEqual(conflicts, [{ name: "duplicate", ids: skills.map((skill) => skill.id).sort() }]);

  const error = throws(() => readSkill({ id: "duplicate", roots: [root] }), /ambiguous/, "ambiguous name");
  for (const skill of skills) {
    assert.match(error.message, new RegExp(skill.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(error.message, new RegExp(fs.realpathSync(path.dirname(skill.skillFile)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }

  const first = readSkill({ id: skills[0].id, roots: [root] });
  const second = readSkill({ id: skills[1].id, roots: [root] });
  assert.equal(new Set([first.content, second.content]).size, 2);
  assert.equal(first.skill.directory, fs.realpathSync(skills[0].directory));
  assert.equal(second.skill.directory, fs.realpathSync(skills[1].directory));
  assert.ok(dirA && dirB);
});

test("symlink roots and directory aliases dedup the physical skill but keep every source alias", () => {
  const workspace = tmp();
  const realRoot = path.join(workspace, "real");
  simpleSkill(realRoot, "shared-skill", "shared-skill");

  const aliasRoot = path.join(workspace, "alias");
  fs.symlinkSync(realRoot, aliasRoot, "dir");
  const collection = path.join(workspace, "collection");
  fs.mkdirSync(collection);
  fs.symlinkSync(realRoot, path.join(collection, "linked"), "dir");

  const { skills, conflicts, warnings } = discoverSkills({ roots: [realRoot, aliasRoot, collection] });
  assert.equal(warnings.length, 0);
  assert.deepEqual(conflicts, []);
  assert.equal(skills.length, 1);
  assert.deepEqual(skills[0].sources, [
    path.resolve(realRoot, "shared-skill", "SKILL.md"),
    path.resolve(aliasRoot, "shared-skill", "SKILL.md"),
    path.resolve(collection, "linked", "shared-skill", "SKILL.md"),
  ].sort());
});

test("trash is skipped, .system is allowed, nested skills are found, and symlink cycles are bounded", () => {
  const root = tmp();
  for (const ignored of [".trash", ".git", "node_modules"]) {
    simpleSkill(root, path.join(ignored, "hidden"), `${ignored}-hidden`);
  }
  simpleSkill(root, path.join(".system", "system-skill"), "system-skill");
  simpleSkill(root, path.join("nested", "deep", "nested-skill"), "nested-skill");
  fs.symlinkSync(root, path.join(root, "loop"), "dir");

  const { skills, warnings } = discoverSkills({ roots: [root] });
  assert.deepEqual(skills.map((skill) => skill.name).sort(), ["nested-skill", "system-skill"]);
  assert.equal(warnings.length, 0);
});

test("the recursive walk stops below depth 6", () => {
  const root = tmp();
  simpleSkill(root, "a/b/c/d/e/f", "depth-six");
  simpleSkill(root, "a/b/c/d/e/f/g", "depth-seven");

  const { skills, warnings } = discoverSkills({ roots: [root] });
  assert.deepEqual(skills.map((skill) => skill.name), ["depth-six"]);
  assert.ok(warnings.some((warning) => /maximum depth/.test(warning)));
});

test("selection rejects a skill changed between cataloging and content delivery", () => {
  const root = tmp();
  const directory = simpleSkill(root, "changing", "changing");
  const target = fs.realpathSync(path.join(directory, "SKILL.md"));
  const read = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function (filename, ...args) {
    const bytes = read.call(this, filename, ...args);
    if (filename === target && ++reads === 2) return Buffer.concat([bytes, Buffer.from("\nChanged.")]);
    return bytes;
  };
  try {
    throws(() => prepareSkills({ skills: ["changing"], roots: [root] }), /changed during selection/, "changed skill");
  } finally { fs.readFileSync = read; }
});

test("readSkill permits safe files and rejects traversal, escaping symlinks, binaries and oversize files", () => {
  const root = tmp();
  const skillDir = simpleSkill(root, "reader", "reader-skill");
  const notes = path.join(skillDir, "references", "notes.md");
  fs.mkdirSync(path.dirname(notes), { recursive: true });
  fs.writeFileSync(notes, "notes\n");

  const good = readSkill({ id: "reader-skill", path: "./references/notes.md", roots: [root] });
  assert.equal(good.path, path.join("references", "notes.md"));
  assert.equal(good.absolutePath, path.join(good.skill.directory, "references", "notes.md"));
  assert.equal(good.content, "notes\n");
  assert.equal(good.sha256, sha256(fs.readFileSync(notes)));

  throws(() => readSkill({ id: "reader-skill", path: "../secret.txt", roots: [root] }), /\.\./, "parent traversal");
  throws(() => readSkill({ id: "reader-skill", path: "..\\secret.txt", roots: [root] }), /\.\./, "backslash traversal");
  throws(() => readSkill({ id: "reader-skill", path: notes, roots: [root] }), /relative/, "absolute path");
  throws(() => readSkill({ id: "reader-skill", path: "missing.md", roots: [root] }), /not found/, "missing file");

  const secret = path.join(root, "secret.txt");
  fs.writeFileSync(secret, "secret\n");
  fs.symlinkSync(secret, path.join(skillDir, "escape.txt"));
  throws(() => readSkill({ id: "reader-skill", path: "escape.txt", roots: [root] }), /outside/, "escaping symlink");

  fs.writeFileSync(path.join(skillDir, "binary.dat"), Buffer.from([0x61, 0x00, 0x62]));
  throws(() => readSkill({ id: "reader-skill", path: "binary.dat", roots: [root] }), /NUL|binary/, "NUL bytes");

  fs.writeFileSync(path.join(skillDir, "big.txt"), Buffer.alloc(MAX_SKILL_BYTES + 1, 0x61));
  throws(() => readSkill({ id: "reader-skill", path: "big.txt", roots: [root] }), /256 KiB/, "oversize file");
});

test("unknown selectors describe available candidates with ids and directories", () => {
  const root = tmp();
  simpleSkill(root, "known", "known-skill");
  const error = throws(() => readSkill({ id: "nope", roots: [root] }), /unknown skill/, "unknown skill");
  assert.match(error.message, /known-skill/);
  assert.match(error.message, /skill:[0-9a-f]{24}/);
  assert.match(error.message, new RegExp(fs.realpathSync(path.join(root, "known")).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("prepareSkills resolves all selectors once, dedups ids, and returns content snapshots", () => {
  const root = tmp();
  simpleSkill(root, "one", "one", { body: "# One\nFirst body.\n" });
  simpleSkill(root, "two", "two", { body: "# Two\nSecond body.\n" });
  const { skills } = discoverSkills({ roots: [root] });
  const one = skills.find((skill) => skill.name === "one");
  const two = skills.find((skill) => skill.name === "two");

  const prepared = prepareSkills({ skills: [one.id, "two", one.id], roots: [root] });
  assert.deepEqual(prepared.map((skill) => skill.name), ["one", "two"]);
  assert.match(prepared[0].content, /# One/);
  assert.match(prepared[1].content, /# Two/);
  assert.equal(prepared[0].sha256, one.sha256);
  assert.equal(sha256(Buffer.from(prepared[0].content, "utf8")), one.sha256);
  assert.equal(Object.hasOwn(prepared[0], "sources"), true);
  assert.deepEqual(prepareSkills({ skills: [], roots: [root] }), []);

  throws(() => prepareSkills({ skills: Array(17).fill(one.id), roots: [root] }), /16/, "selector limit");
  throws(() => prepareSkills({ skills: ["missing"], roots: [root] }), /unknown skill/, "unknown selector");
});

test("prepareSkills rejects ambiguous names and the 512 KiB total budget", () => {
  const conflictRoot = tmp();
  simpleSkill(conflictRoot, "a", "same-name");
  simpleSkill(conflictRoot, "b", "same-name");
  throws(() => prepareSkills({ skills: ["same-name"], roots: [conflictRoot] }), /ambiguous/, "conflict selector");

  const bigRoot = tmp();
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    const name = `big-${i}`;
    simpleSkill(bigRoot, name, name, { body: `${"x".repeat(180 * 1024)}\n` });
    ids.push(name);
  }
  throws(() => prepareSkills({ skills: ids, roots: [bigRoot] }), /512 KiB/, "total budget");
});

test("cwd project roots are included, missing project roots are quiet, and bad cwd/roots are rejected", () => {
  const cwd = tmp();
  const userRoot = path.join(tmp(), "user");
  simpleSkill(userRoot, "user-skill", "user-skill");
  for (const [relative, name] of [
    [".agents/skills", "project-agents"],
    [".claude/skills", "project-claude"],
    [".codex/skills", "project-codex"],
    [".codebuddy/skills", "project-codebuddy"],
    [".opencode/skills", "project-opencode"],
    [".gemini/skills", "project-gemini"],
    [".agent/skills", "project-antigravity-legacy"],
    [".zcode/skills", "project-zcode"],
  ]) {
    simpleSkill(cwd, path.join(relative, name), name);
  }

  const withCwd = discoverSkills({ cwd, roots: [userRoot] });
  assert.equal(withCwd.warnings.length, 0);
  assert.deepEqual(withCwd.skills.map((skill) => skill.name).sort(), [
    "project-agents",
    "project-antigravity-legacy",
    "project-claude",
    "project-codebuddy",
    "project-codex",
    "project-gemini",
    "project-opencode",
    "project-zcode",
    "user-skill",
  ]);

  const withoutCwd = discoverSkills({ roots: [userRoot] });
  assert.deepEqual(withoutCwd.skills.map((skill) => skill.name), ["user-skill"]);

  throws(() => discoverSkills({ cwd: "relative/path", roots: [] }), /absolute/, "relative cwd");
  throws(() => discoverSkills({ cwd: path.join(cwd, "missing"), roots: [] }), /does not exist/, "missing cwd");
  throws(() => discoverSkills({ roots: ["relative/root"] }), /absolute/, "relative root");
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL  ${name}\n${error.stack}`);
  }
}
console.log(`\nSKILLS UNIT CHECK: ${tests.length - failed}/${tests.length} PASS`);
process.exit(failed ? 1 : 0);
