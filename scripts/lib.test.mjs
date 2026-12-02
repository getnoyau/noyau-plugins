import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildIndex, changedVersions, checkChange, checkEntry, checkPackage, compareVersions, readCatalog, serializeIndex, signIndex, verifyIndex } from "./lib.mjs";

const COMMIT = "c".repeat(40);
const meta = (extra = {}) => ({ id: "standup", name: "Standup", description: "Daily standup notes.", repository: "https://github.com/atlas/noyau-standup", maintainers: ["atlas"], categories: ["productivity"], network: { "api.example.org": "Posts the summary to the team chat." }, ...extra });
const version = (extra = {}) => ({ file: "1.0.0.json", version: "1.0.0", commit: COMMIT, license: "MIT", noyau: ">=0.286.0", permissions: ["notes:read"], publishedAt: "2026-12-02T00:00:00Z", ...extra });

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "noyau-catalogue-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("entries: valid entry passes, each rule has its error", () => {
  assert.deepEqual(checkEntry("standup", { meta: meta(), versions: [version()] }), []);
  const bad = checkEntry("noyau-standup", { meta: meta({ id: "x", repository: "https://github.com/atlas/noyau-standup.git", maintainers: [], categories: ["games"] }), versions: [version({ file: "2.0.0.json", commit: "abc" }), version({ file: "1.0.1.json", version: "1.0.1", license: "Proprietary", permissions: ["network:evil.example"] })] });
  for (const pattern of [/id must be/, /repository must be/, /reserved/, /maintainers/, /categories/, /match the file name/, /license/, /needs a reason/]) assert.ok(bad.some((error) => pattern.test(error)), pattern.source);
  assert.deepEqual(checkEntry("noyau-budget", { meta: meta({ id: "noyau-budget", repository: "https://github.com/getnoyau/noyau-budget" }), versions: [] }), []);
});

test("changes: only maintainers, published versions immutable, yanking allowed", () => {
  const base = { standup: { meta: meta(), versions: [version()] } };
  assert.deepEqual(checkChange(base, base, "someone"), [], "untouched entries are not checked");
  const added = { ...base, standup: { meta: meta(), versions: [version(), version({ file: "1.1.0.json", version: "1.1.0", commit: "d".repeat(40) })] } };
  assert.deepEqual(checkChange(base, added, "Atlas"), []);
  assert.match(checkChange(base, added, "mallory").join(), /only its maintainers/);
  assert.match(checkChange(base, { standup: { meta: meta(), versions: [version({ commit: "e".repeat(40) })] } }, "atlas").join(), /immutable/);
  assert.match(checkChange(base, { standup: { meta: meta(), versions: [] } }, "atlas").join(), /cannot be removed/);
  assert.deepEqual(checkChange(base, { standup: { meta: meta(), versions: [version({ yanked: true })] } }, "atlas"), []);
  assert.match(checkChange(base, {}, "atlas").join(), /catalogue maintainers/);
  assert.match(checkChange({}, { other: { meta: meta({ id: "other", maintainers: ["sam"] }), versions: [] } }, "atlas").join(), /sam/);
  assert.deepEqual(changedVersions(base, added).map(({ id, version: item }) => [id, item.version, item.repository]), [["standup", "1.1.0", "https://github.com/atlas/noyau-standup"]]);
});

test("index: sorted versions, yanked left out, signature verifies with the matching key only", async (t) => {
  assert.ok(compareVersions("1.10.0", "1.9.0") > 0 && compareVersions("1.0.0-beta", "1.0.0") < 0);
  const catalog = { standup: { meta: meta(), versions: [version({ file: "1.10.0.json", version: "1.10.0" }), version(), version({ file: "1.2.0.json", version: "1.2.0", yanked: true })] } };
  const index = buildIndex(catalog);
  assert.deepEqual(index.plugins.standup.versions.map((item) => item.version), ["1.0.0", "1.10.0"]);
  assert.deepEqual(index.plugins.standup.versions[0].source, { git: "https://github.com/atlas/noyau-standup.git", commit: COMMIT });
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const bytes = serializeIndex(index);
  const signature = signIndex(bytes, privateKey.export({ type: "pkcs8", format: "pem" }));
  const pem = publicKey.export({ type: "spki", format: "pem" });
  assert.equal(verifyIndex(bytes, signature, pem), true);
  assert.equal(verifyIndex(Buffer.from(`${bytes} `), signature, pem), false);
  const root = await tempDir(t);
  await fs.mkdir(path.join(root, "plugins", "standup", "versions"), { recursive: true });
  await fs.writeFile(path.join(root, "plugins", "standup", "plugin.json"), JSON.stringify(meta()));
  await fs.writeFile(path.join(root, "plugins", "standup", "versions", "1.0.0.json"), JSON.stringify({ version: "1.0.0", commit: COMMIT }));
  assert.deepEqual((await readCatalog(root)).standup.versions, [{ file: "1.0.0.json", version: "1.0.0", commit: COMMIT }]);
});

test("package: manifest must match the entry; binaries, minified code and size are refused", async (t) => {
  const dir = await tempDir(t);
  const manifest = { manifestVersion: 1, id: "standup", version: "1.0.0", license: "MIT", noyau: ">=0.286.0", permissions: ["notes:read"] };
  await fs.writeFile(path.join(dir, "noyau-plugin.json"), JSON.stringify(manifest));
  await fs.writeFile(path.join(dir, "server.js"), "export default {};\n");
  await fs.writeFile(path.join(dir, "icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
  const validateManifest = (raw, options) => ({ errors: raw.id.startsWith("noyau-") && !options.official ? ["reserved"] : [] });
  assert.deepEqual(await checkPackage(dir, "standup", version(), { validateManifest }), []);
  await fs.writeFile(path.join(dir, "tool.exe"), Buffer.from([0x4d, 0x5a, 0]));
  await fs.writeFile(path.join(dir, "bundle.js"), `${"x".repeat(3000)}\n`);
  const errors = await checkPackage(dir, "standup", version({ version: "1.0.1", permissions: [] }), { validateManifest });
  for (const pattern of [/tool\.exe looks binary/, /bundle\.js looks minified/, /manifest version/, /permissions differ/]) assert.ok(errors.some((error) => pattern.test(error)), pattern.source);
});
