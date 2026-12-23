import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { installSkill, readLedger, targetDirectory, uninstallSkill } from "../installer.js";
import { TARGETS, type Category, type Skill } from "../types.js";

async function cleanup(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function fixture(): Promise<{ root: string; category: Category; skill: Skill }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "hua-installer-"));
  const sourcePath = path.join(root, "source");
  await mkdir(sourcePath);
  await writeFile(path.join(sourcePath, "SKILL.md"), "# Source\n");
  await writeFile(path.join(sourcePath, "note.txt"), "copied");
  const skill: Skill = { id: "source-skill", name: "Source skill", sourcePath };
  return { root, category: { id: "test", name: "Test", skills: [skill] }, skill };
}

test("copies a skill, records it, and only uninstalls its tracked destination", async (t) => {
  const data = await fixture();
  t.after(() => cleanup(data.root));
  const result = await installSkill(data.root, data.category, data.skill, "codex");
  assert.equal(result.kind, "installed");
  const destination = path.join(targetDirectory(data.root, "codex"), data.skill.id);
  assert.equal(await readFile(path.join(destination, "note.txt"), "utf8"), "copied");
  await assert.rejects(access(path.join(data.root, ".hua")));
  await access(path.join(targetDirectory(data.root, "codex"), ".hua-installed.json"));
  const ledger = await readLedger(data.root);
  assert.equal(ledger.entries.length, 1);
  await uninstallSkill(data.root, ledger.entries[0]);
  assert.equal((await readLedger(data.root)).entries.length, 0);
});

test("installs a skill into the Codefree project directory", async (t) => {
  const data = await fixture();
  t.after(() => cleanup(data.root));

  const result = await installSkill(data.root, data.category, data.skill, "codefree");
  assert.equal(result.kind, "installed");

  const destination = path.join(data.root, ".codefree", "skills", data.skill.id);
  assert.equal(targetDirectory(data.root, "codefree"), path.dirname(destination));
  assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), "# Source\n");
  assert.equal((await readLedger(data.root)).entries[0].target, "codefree");
  await access(path.join(data.root, ".codefree", "skills", ".hua-installed.json"));
});

test("installs a skill into the WorkBuddy project directory", async (t) => {
  const data = await fixture();
  t.after(() => cleanup(data.root));

  assert.ok(TARGETS.includes("workbuddy"));
  const result = await installSkill(data.root, data.category, data.skill, "workbuddy");
  assert.equal(result.kind, "installed");

  const destination = path.join(data.root, ".workbuddy", "skills", data.skill.id);
  assert.equal(targetDirectory(data.root, "workbuddy"), path.dirname(destination));
  assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), "# Source\n");
  assert.equal((await readLedger(data.root)).entries[0].target, "workbuddy");
  await access(path.join(data.root, ".workbuddy", "skills", ".hua-installed.json"));

  await uninstallSkill(data.root, (await readLedger(data.root)).entries[0]);
  assert.equal((await readLedger(data.root)).entries.length, 0);
  await assert.rejects(access(destination));
});

test("migrates the legacy root .hua ledger into target skill directories", async (t) => {
  const data = await fixture();
  t.after(() => cleanup(data.root));
  const destination = path.join(targetDirectory(data.root, "cursor"), data.skill.id);
  await mkdir(path.join(data.root, ".hua"));
  await writeFile(path.join(data.root, ".hua", "installed.json"), JSON.stringify({
    version: 1,
    entries: [{
      skillId: data.skill.id,
      skillName: data.skill.name,
      categoryId: data.category.id,
      target: "cursor",
      sourcePath: data.skill.sourcePath,
      destination,
      installedAt: "2026-01-01T00:00:00.000Z",
    }],
  }));

  const ledger = await readLedger(data.root);
  assert.equal(ledger.entries.length, 1);
  await access(path.join(targetDirectory(data.root, "cursor"), ".hua-installed.json"));
  await assert.rejects(access(path.join(data.root, ".hua")));
});

test("copies an arbitrary source file into the skill directory", async (t) => {
  const data = await fixture();
  t.after(() => cleanup(data.root));
  const sourcePath = path.join(data.root, "guide.txt");
  await writeFile(sourcePath, "# Guide\n");
  const skill: Skill = { id: "guide", name: "Guide", sourcePath };
  const result = await installSkill(data.root, data.category, skill, "codex");
  assert.equal(result.kind, "installed");
  const destination = path.join(targetDirectory(data.root, "codex"), skill.id, "SKILL.md");
  assert.equal(await readFile(destination, "utf8"), "# Guide\n");
});

test("copies markdown siblings and nested resources when a markdown file is selected", async (t) => {
  const data = await fixture();
  t.after(() => cleanup(data.root));
  const sourcePath = path.join(data.root, "markdown-skill", "instructions.md");
  await mkdir(path.dirname(sourcePath), { recursive: true });
  await writeFile(sourcePath, "# Instructions\n");
  await writeFile(path.join(path.dirname(sourcePath), "reference.md"), "# Reference\n");
  await mkdir(path.join(path.dirname(sourcePath), "examples"));
  await writeFile(path.join(path.dirname(sourcePath), "examples", "example.txt"), "example");

  const skill: Skill = { id: "markdown-skill", name: "Markdown skill", sourcePath };
  const result = await installSkill(data.root, data.category, skill, "cursor");
  assert.equal(result.kind, "installed");
  const destination = path.join(targetDirectory(data.root, "cursor"), skill.id);
  assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), "# Instructions\n");
  assert.equal(await readFile(path.join(destination, "reference.md"), "utf8"), "# Reference\n");
  assert.equal(await readFile(path.join(destination, "examples", "example.txt"), "utf8"), "example");
});

test("reports a conflict without replacing an existing skill", async (t) => {
  const data = await fixture();
  t.after(() => cleanup(data.root));
  const existing = path.join(targetDirectory(data.root, "cursor"), data.skill.id);
  await mkdir(existing, { recursive: true });
  await writeFile(path.join(existing, "keep.txt"), "do not remove");
  const result = await installSkill(data.root, data.category, data.skill, "cursor");
  assert.equal(result.kind, "conflict");
  assert.equal(await readFile(path.join(existing, "keep.txt"), "utf8"), "do not remove");
});

test("replaces a confirmed conflict and refreshes the ledger entry", async (t) => {
  const data = await fixture();
  t.after(() => cleanup(data.root));
  const existing = path.join(targetDirectory(data.root, "claude"), data.skill.id);
  await mkdir(existing, { recursive: true });
  await writeFile(path.join(existing, "old.txt"), "old");
  const result = await installSkill(data.root, data.category, data.skill, "claude", true);
  assert.equal(result.kind, "installed");
  assert.equal(await readFile(path.join(existing, "note.txt"), "utf8"), "copied");
  assert.equal((await readLedger(data.root)).entries[0].target, "claude");
});
