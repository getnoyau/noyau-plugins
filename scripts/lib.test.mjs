import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildIndex, changedVersions, checkChange, checkEntry, checkImage, checkPackage, compareVersions, derivedFields, readCatalog, serializeIndex, signIndex, verifyIndex } from "./lib.mjs";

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

test("changes: members of the catalogue's organization maintain its entries", () => {
  const entry = (maintainers) => ({ standup: { meta: meta({ maintainers }), versions: [version()] } });
  const next = (maintainers) => ({ standup: { meta: meta({ maintainers }), versions: [version(), version({ file: "1.1.0.json", version: "1.1.0" })] } });
  const check = (maintainers, author, association, organization = "acme", ownBranch = false) => checkChange(entry(maintainers), next(maintainers), author, { association, organization, ownBranch });
  for (const association of ["MEMBER", "OWNER"]) assert.deepEqual(check(["Acme"], "robin", association), []);
  assert.deepEqual(checkChange({}, next(["acme"]), "robin", { association: "MEMBER", organization: "acme" }), [], "new entry");
  for (const association of ["CONTRIBUTOR", "COLLABORATOR", "FIRST_TIME_CONTRIBUTOR", "NONE", "", undefined]) assert.match(check(["acme"], "mallory", association).join(), /only its maintainers/, String(association));
  // Membership of the catalogue's organization says nothing about another one, nor about personal entries.
  assert.match(check(["globex"], "robin", "MEMBER").join(), /only its maintainers/);
  assert.match(check(["atlas"], "robin", "MEMBER").join(), /only its maintainers/);
  assert.match(check(["acme"], "robin", "MEMBER", "").join(), /only its maintainers/);
  // A private member looks like an outsider, but their branch is in the catalogue itself.
  assert.deepEqual(check(["acme"], "robin", "CONTRIBUTOR", "acme", true), []);
  assert.match(check(["globex"], "robin", "CONTRIBUTOR", "acme", true).join(), /only its maintainers/);
  assert.match(check(["atlas"], "robin", "CONTRIBUTOR", "acme", true).join(), /only its maintainers/);
  assert.match(check(["acme"], "mallory", "CONTRIBUTOR", "acme", "false").join(), /only its maintainers/);
  // Personal maintainers work as before, whatever their association.
  assert.deepEqual(check(["atlas"], "Atlas", "NONE"), []);
  assert.deepEqual(checkChange(entry(["atlas"]), next(["atlas"]), "atlas"), []);
  // Who may change an entry is read from the catalogue as it was, not from the pull request.
  assert.match(checkChange(entry(["atlas"]), next(["acme"]), "robin", { association: "MEMBER", organization: "acme" }).join(), /only its maintainers/);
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
  await fs.mkdir(path.join(dir, "ui"));
  await fs.writeFile(path.join(dir, "ui", "icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]));
  const validateManifest = (raw, options) => ({ errors: raw.id.startsWith("noyau-") && !options.official ? ["reserved"] : [] });
  assert.deepEqual(await checkPackage(dir, "standup", version({ contributes: {}, icon: null }), { validateManifest }), []);
  await fs.writeFile(path.join(dir, "tool.exe"), Buffer.from([0x4d, 0x5a, 0]));
  await fs.writeFile(path.join(dir, "bundle.js"), `${"x".repeat(3000)}\n`);
  const errors = await checkPackage(dir, "standup", version({ version: "1.0.1", permissions: [] }), { validateManifest });
  for (const pattern of [/tool\.exe looks binary/, /bundle\.js looks minified/, /manifest version/, /permissions differ/]) assert.ok(errors.some((error) => pattern.test(error)), pattern.source);
});

test("package: links are refused", async (t) => {
  const dir = await tempDir(t);
  const manifest = { manifestVersion: 1, id: "standup", version: "1.0.0", license: "MIT", noyau: ">=0.286.0", permissions: ["notes:read"] };
  await fs.writeFile(path.join(dir, "noyau-plugin.json"), JSON.stringify(manifest));
  await fs.writeFile(path.join(dir, "server.js"), "export default {};\n");
  await fs.symlink("server.js", path.join(dir, "linked.js"));
  const errors = await checkPackage(dir, "standup", version(), { validateManifest: () => ({ errors: [] }) });
  assert.ok(errors.some((error) => /linked\.js is not a regular file/.test(error)), errors.join("\n"));
});

test("images: raster formats under ui/ or assets/, real signature, 512 KB each, 10 MB in all", async (t) => {
  const webp = Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP", "latin1"), Buffer.alloc(8)]);
  const avif = Buffer.concat([Buffer.from("\0\0\0\x1cftypavif", "latin1"), Buffer.alloc(8)]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]);
  assert.equal(checkImage("ui/a.webp", 100, webp), null);
  assert.equal(checkImage("assets/b.avif", 100, avif), null);
  assert.equal(checkImage("ui/photos/c.jpg", 100, jpg), null);
  assert.match(checkImage("a.webp", 100, webp), /under ui\/ or assets\//);
  assert.match(checkImage("ui/a.png", 100, jpg), /not a real png/);
  assert.match(checkImage("ui/a.webp", 600 * 1024, webp), /over 512 KB/);

  const dir = await tempDir(t);
  const manifest = { manifestVersion: 1, id: "standup", version: "1.0.0", license: "MIT", noyau: ">=0.286.0", permissions: ["notes:read"] };
  await fs.writeFile(path.join(dir, "noyau-plugin.json"), JSON.stringify(manifest));
  await fs.mkdir(path.join(dir, "assets"));
  for (let i = 0; i < 21; i += 1) await fs.writeFile(path.join(dir, "assets", `p${i}.webp`), Buffer.concat([webp, Buffer.alloc(500 * 1024)]));
  await fs.writeFile(path.join(dir, "font.woff2"), Buffer.from("wOF2\0", "latin1"));
  await fs.writeFile(path.join(dir, "logo.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>\n");
  const errors = await checkPackage(dir, "standup", version(), { validateManifest: () => ({ errors: [] }) });
  assert.ok(errors.some((error) => /images are over 10 MB/.test(error)));
  assert.ok(errors.some((error) => /font\.woff2 looks binary/.test(error)));
  assert.ok(!errors.some((error) => /logo\.svg/.test(error)));
});

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 4h16v16H4z"/></svg>';

test("derived fields: contributes and icon must describe the manifest at the pinned commit", async (t) => {
  const dir = await tempDir(t);
  const manifest = { manifestVersion: 1, id: "standup", version: "1.0.0", license: "MIT", noyau: ">=0.286.0", permissions: ["notes:read"], icon: "icon.svg", contributes: { views: [{ id: "main" }], tools: [{ name: "a" }, { name: "b" }], offline: true, widgets: [] } };
  await fs.writeFile(path.join(dir, "noyau-plugin.json"), JSON.stringify(manifest));
  await fs.writeFile(path.join(dir, "icon.svg"), `${ICON}\n`);
  assert.deepEqual(await derivedFields(dir, manifest), { contributes: { offline: 1, tools: 2, views: 1 }, icon: ICON });
  const validateManifest = () => ({ errors: [] });
  assert.deepEqual(await checkPackage(dir, "standup", version({ contributes: { views: 1, tools: 2, offline: 1 }, icon: ICON }), { validateManifest }), [], "key order does not matter");
  const missing = await checkPackage(dir, "standup", version(), { validateManifest });
  assert.match(missing.join(), /set them to \{"contributes":\{"offline":1,"tools":2,"views":1\}/, "the error gives the exact value to paste");
  assert.match((await checkPackage(dir, "standup", version({ contributes: { views: 3, tools: 2, offline: 1 }, icon: ICON }), { validateManifest })).join(), /must describe the manifest/);
  assert.match((await checkPackage(dir, "standup", version({ contributes: { views: 1, tools: 2, offline: 1 }, icon: "<svg/>" }), { validateManifest })).join(), /must describe the manifest/);
  assert.match(checkEntry("standup", { meta: meta(), versions: [version({ contributes: { views: 0 }, icon: "<script/>" })] }).join(), /contributes must map.*icon must be/s);
});

test("derived fields: may be added to a published version, are re-checked, and reach the index", () => {
  const base = { standup: { meta: meta(), versions: [version()] } };
  const head = { standup: { meta: meta(), versions: [version({ contributes: { views: 1 }, icon: ICON })] } };
  assert.deepEqual(checkChange(base, head, "atlas"), []);
  assert.deepEqual(changedVersions(base, head).map(({ version: item }) => item.version), ["1.0.0"]);
  assert.deepEqual(changedVersions(head, head), []);
  const [listed] = buildIndex(head).plugins.standup.versions;
  assert.deepEqual([listed.contributes, listed.icon], [{ views: 1 }, ICON]);
  assert.equal("icon" in buildIndex(base).plugins.standup.versions[0], false);
});
