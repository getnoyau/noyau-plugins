#!/usr/bin/env node
// Pull request check: node scripts/validate.mjs [--base origin/main]. Reads catalogue files, fetches each new pinned
// commit and inspects it; plugin code is never executed. PR_AUTHOR (GitHub login) enables the maintainer check;
// PR_AUTHOR_ASSOCIATION, PR_OWN_BRANCH (head branch in this repository, not a fork) and CATALOGUE_ORGANIZATION let members of that organization maintain its entries.
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { validateManifest } from "@getnoyau/plugin-sdk/manifest";
import { changedVersions, checkChange, checkEntry, checkPackage, readCatalog } from "./lib.mjs";

const option = (name, fallback) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback;
// --root lets CI run the trusted scripts of the base branch against the files of the pull request.
const root = path.resolve(option("--root", path.join(import.meta.dirname, "..")));
const base = option("--base", "origin/main");
const git = (args, cwd) => execFileSync("git", ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

async function baseCatalog(tmp) {
  const dir = path.join(tmp, "base");
  await fs.mkdir(dir, { recursive: true });
  try { execFileSync("sh", ["-c", `git archive ${JSON.stringify(base)} plugins | tar -x -C ${JSON.stringify(dir)}`], { cwd: root, stdio: ["ignore", "ignore", "ignore"] }); } catch { /* base without plugins yet */ }
  return readCatalog(dir);
}

async function fetchCommit(repository, commit, dir) {
  await fs.mkdir(dir, { recursive: true });
  git(["init", "-q"], dir);
  git(["fetch", "-q", "--depth", "1", "--no-tags", `${repository}.git`, commit], dir);
  git(["-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD"], dir);
  if (git(["rev-parse", "HEAD"], dir).trim() !== commit) throw new Error(`HEAD differs from ${commit}`);
}

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "noyau-catalogue-"));
const errors = [];
try {
  const head = await readCatalog(root);
  for (const [id, entry] of Object.entries(head)) errors.push(...checkEntry(id, entry));
  const before = await baseCatalog(tmp);
  if (process.env.PR_AUTHOR) errors.push(...checkChange(before, head, process.env.PR_AUTHOR, { association: process.env.PR_AUTHOR_ASSOCIATION, ownBranch: process.env.PR_OWN_BRANCH === "true", organization: process.env.CATALOGUE_ORGANIZATION }));
  for (const { id, version } of changedVersions(before, head)) {
    const dir = path.join(tmp, `${id}-${version.version}`);
    try { await fetchCommit(version.repository, version.commit, dir); } catch (error) { errors.push(`${id}@${version.version}: cannot fetch ${version.commit} from ${version.repository} (${String(error.stderr || error.message).trim().split("\n").at(-1)}).`); continue; }
    errors.push(...await checkPackage(dir, id, version, { validateManifest }));
    console.log(`checked ${id}@${version.version} (${version.commit.slice(0, 12)})`);
  }
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
const report = errors.length ? `### Catalogue check failed\n\n${errors.map((error) => `- ${error}`).join("\n")}\n` : "### Catalogue check passed\n";
if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, report);
console.log(report);
process.exit(errors.length ? 1 : 0);
