// Catalogue rules shared by validate.mjs (pull requests) and build-index.mjs (main). Pure: the manifest validator is injected.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
export const COMMIT = /^[0-9a-f]{40}$/;
export const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const REPOSITORY = /^https:\/\/(?:github\.com|gitlab\.com|codeberg\.org)\/[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*(?<!\.git)$/;
export const OFFICIAL_REPOSITORY = /^https:\/\/github\.com\/getnoyau\/[A-Za-z0-9][\w.-]*$/;
export const RESERVED_PREFIX = "noyau-";
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;
export const CATEGORIES = ["agents", "automation", "communication", "data", "developer", "finances", "home", "media", "productivity", "security", "themes", "other"];
// OSI-approved licences accepted in the catalogue (SPDX identifiers).
export const LICENSES = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MPL-2.0", "LGPL-2.1-only", "LGPL-2.1-or-later", "LGPL-3.0-only", "LGPL-3.0-or-later", "GPL-2.0-only", "GPL-2.0-or-later", "GPL-3.0-only", "GPL-3.0-or-later", "AGPL-3.0-only", "AGPL-3.0-or-later", "EUPL-1.2", "0BSD", "Unlicense", "Zlib", "BlueOak-1.0.0"]);
const TEXT = new Set([".js", ".mjs", ".cjs", ".jsx", ".tsx", ".json", ".md", ".txt", ".html", ".css", ".svg", ".yml", ".yaml", ".ts", ".map", ".csv", ".xml", ".toml", ".gitignore", ".gitattributes", ".npmignore", ".editorconfig", ""]);
// Raster images only (SVG stays text: it can carry script), under ui/ or assets/, checked by their signature.
export const MAX_IMAGE_BYTES = 512 * 1024;
export const MAX_IMAGES_BYTES = 10 * 1024 * 1024;
const IMAGE_DIRS = ["ui", "assets"];
const IMAGES = {
  ".png": (head) => head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  ".jpg": (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff,
  ".jpeg": (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff,
  ".webp": (head) => head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP",
  ".avif": (head) => head.toString("latin1", 4, 8) === "ftyp" && ["avif", "avis"].includes(head.toString("latin1", 8, 12)),
};

// One image file: allowed place, real format, size. Returns an error or null.
export function checkImage(rel, size, head) {
  const ext = path.extname(rel).toLowerCase();
  if (!IMAGE_DIRS.includes(rel.split(/[\\/]/)[0])) return `${rel}: images belong under ui/ or assets/.`;
  if (!IMAGES[ext](head)) return `${rel}: not a real ${ext.slice(1)} image.`;
  if (size > MAX_IMAGE_BYTES) return `${rel}: image is over 512 KB.`;
  return null;
}
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

// Derived from the manifest at the pinned commit so Noyau can show what a plugin adds before installing it.
// Re-checked against that commit whenever they change, so they are the only fields a published version may gain.
export const DERIVED_FIELDS = ["contributes", "icon"];
export const MAX_ICON_BYTES = 16 * 1024;
const CONTRIBUTES_KEY = /^[a-zA-Z]{1,30}$/;

// What the version file must say: contribution counts per kind, and the SVG icon text (null without one).
export async function derivedFields(dir, manifest) {
  const contributes = Object.fromEntries(Object.entries(manifest.contributes || {})
    .map(([key, value]) => [key, Array.isArray(value) ? value.length : value ? 1 : 0]).filter(([, count]) => count).sort(([a], [b]) => a.localeCompare(b)));
  let icon = null;
  if (typeof manifest.icon === "string" && manifest.icon.toLowerCase().endsWith(".svg")) {
    icon = (await fs.readFile(path.join(dir, manifest.icon), "utf8").catch(() => "")).trim() || null;
  }
  return { contributes, icon };
}

export function compareVersions(a, b) {
  const [x, y] = [SEMVER.exec(a), SEMVER.exec(b)];
  for (let i = 1; i <= 3; i += 1) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) - Number(y[i]);
  if (x[4] === y[4]) return 0;
  if (!x[4]) return 1;
  if (!y[4]) return -1;
  return x[4] < y[4] ? -1 : 1;
}

const readJson = async (file) => JSON.parse(await fs.readFile(file, "utf8"));

// plugins/<id>/plugin.json and plugins/<id>/versions/<version>.json, read from disk without any network.
export async function readCatalog(root) {
  const plugins = {};
  const dir = path.join(root, "plugins");
  for (const id of (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
    const meta = await readJson(path.join(dir, id, "plugin.json"));
    const versions = [];
    for (const name of (await fs.readdir(path.join(dir, id, "versions")).catch(() => [])).filter((file) => file.endsWith(".json"))) {
      versions.push({ file: name, ...(await readJson(path.join(dir, id, "versions", name))) });
    }
    plugins[id] = { meta, versions };
  }
  return plugins;
}

// Static checks: no network, no package download. Returns a list of errors.
export function checkEntry(id, { meta, versions }) {
  const errors = [];
  const where = `plugins/${id}`;
  if (!ID.test(id)) errors.push(`${where}: invalid id (2-41 lowercase letters, digits, dashes).`);
  if (!meta || typeof meta !== "object") return [`${where}/plugin.json: must be an object.`];
  if (meta.id !== id) errors.push(`${where}/plugin.json: id must be "${id}".`);
  if (typeof meta.name !== "string" || !meta.name.trim() || meta.name.length > 60) errors.push(`${where}/plugin.json: name is required (60 characters max).`);
  if (typeof meta.description !== "string" || !meta.description.trim() || meta.description.length > 300) errors.push(`${where}/plugin.json: description is required (300 characters max).`);
  if (!REPOSITORY.test(String(meta.repository || ""))) errors.push(`${where}/plugin.json: repository must be an https GitHub, GitLab or Codeberg URL without .git.`);
  if (id.startsWith(RESERVED_PREFIX) && !OFFICIAL_REPOSITORY.test(String(meta.repository || ""))) errors.push(`${where}: the "${RESERVED_PREFIX}" prefix is reserved for plugins hosted by github.com/getnoyau.`);
  if (!Array.isArray(meta.maintainers) || !meta.maintainers.length || meta.maintainers.some((login) => !LOGIN.test(String(login)))) errors.push(`${where}/plugin.json: maintainers must list GitHub logins.`);
  if (!Array.isArray(meta.categories) || !meta.categories.length || meta.categories.some((category) => !CATEGORIES.includes(category))) errors.push(`${where}/plugin.json: categories must be taken from ${CATEGORIES.join(", ")}.`);
  const justified = meta.network && typeof meta.network === "object" ? meta.network : {};
  for (const version of versions) {
    const file = `${where}/versions/${version.file}`;
    if (!SEMVER.test(String(version.version || "")) || `${version.version}.json` !== version.file) { errors.push(`${file}: version must be SemVer and match the file name.`); continue; }
    if (!COMMIT.test(String(version.commit || ""))) errors.push(`${file}: commit must be a full 40-character hash.`);
    if (!LICENSES.has(version.license)) errors.push(`${file}: license must be an OSI-approved SPDX identifier.`);
    if (typeof version.noyau !== "string" || !version.noyau.trim()) errors.push(`${file}: noyau (compatible Noyau range) is required.`);
    if (!Array.isArray(version.permissions)) errors.push(`${file}: permissions must be a list.`);
    for (const permission of version.permissions || []) {
      if (String(permission).startsWith("network:") && !String(justified[String(permission).slice(8)] || "").trim()) errors.push(`${file}: ${permission} needs a reason in plugin.json "network".`);
    }
    if (Number.isNaN(Date.parse(version.publishedAt))) errors.push(`${file}: publishedAt must be an ISO date.`);
    const counts = version.contributes;
    if (counts !== undefined && (!counts || typeof counts !== "object" || Array.isArray(counts) || Object.entries(counts).some(([key, count]) => !CONTRIBUTES_KEY.test(key) || !Number.isInteger(count) || count < 1 || count > 1000))) errors.push(`${file}: contributes must map each contribution kind to a count.`);
    if (version.icon !== undefined && version.icon !== null && (typeof version.icon !== "string" || !version.icon.startsWith("<svg") || Buffer.byteLength(version.icon) > MAX_ICON_BYTES)) errors.push(`${file}: icon must be the plugin's SVG text (16 KB max) or null.`);
  }
  return errors;
}

// Package checks on a checked-out commit: manifest matches the entry, licence, size, binaries, minified code.
export async function checkPackage(dir, id, version, { validateManifest }) {
  const errors = [];
  let raw;
  try { raw = await readJson(path.join(dir, "noyau-plugin.json")); } catch { return [`${id}@${version.version}: noyau-plugin.json missing or invalid at ${version.commit}.`]; }
  const official = OFFICIAL_REPOSITORY.test(String(version.repository || ""));
  const result = validateManifest(raw, { official });
  for (const error of result.errors) errors.push(`${id}@${version.version}: manifest: ${error}`);
  if (raw.id !== id) errors.push(`${id}@${version.version}: manifest id is "${raw.id}".`);
  if (raw.version !== version.version) errors.push(`${id}@${version.version}: manifest version is "${raw.version}".`);
  if (raw.license !== version.license) errors.push(`${id}@${version.version}: manifest license is "${raw.license}", entry says "${version.license}".`);
  if (raw.noyau !== version.noyau) errors.push(`${id}@${version.version}: manifest noyau is "${raw.noyau}", entry says "${version.noyau}".`);
  const declared = [...new Set(raw.permissions || [])].sort().join(",");
  if (declared !== [...new Set(version.permissions || [])].sort().join(",")) errors.push(`${id}@${version.version}: permissions differ from the manifest (${declared || "none"}).`);
  const expected = await derivedFields(dir, raw);
  const sorted = (counts) => (counts && typeof counts === "object" ? JSON.stringify(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) : String(counts));
  if (sorted(version.contributes) !== sorted(expected.contributes) || (version.icon ?? null) !== expected.icon || version.icon === undefined) {
    errors.push(`${id}@${version.version}: "contributes" and "icon" must describe the manifest at ${version.commit}; set them to ${JSON.stringify(expected)}.`);
  }
  if (expected.icon && Buffer.byteLength(expected.icon) > MAX_ICON_BYTES) errors.push(`${id}@${version.version}: ${raw.icon} is over 16 KB.`);
  let total = 0, images = 0;
  for (const file of await listFiles(dir)) {
    const stat = await fs.lstat(file);
    const rel = path.relative(dir, file);
    if (!stat.isFile()) { errors.push(`${id}@${version.version}: ${rel} is not a regular file; links are not allowed.`); continue; }
    total += stat.size;
    if (stat.size > MAX_FILE_BYTES) errors.push(`${id}@${version.version}: ${rel} is over 5 MB.`);
    const ext = path.extname(rel).toLowerCase();
    const head = (await fs.readFile(file)).subarray(0, 8192);
    if (IMAGES[ext]) {
      images += stat.size;
      const problem = checkImage(rel, stat.size, head);
      if (problem) errors.push(`${id}@${version.version}: ${problem}`);
      continue;
    }
    if (!TEXT.has(ext) || head.includes(0)) { errors.push(`${id}@${version.version}: ${rel} looks binary; ship source files only.`); continue; }
    if ([".js", ".mjs", ".cjs"].includes(ext) && (await fs.readFile(file, "utf8")).split("\n").some((line) => line.length > 2000)) errors.push(`${id}@${version.version}: ${rel} looks minified; ship readable source.`);
  }
  if (images > MAX_IMAGES_BYTES) errors.push(`${id}@${version.version}: images are over 10 MB in all.`);
  if (total > MAX_PACKAGE_BYTES) errors.push(`${id}@${version.version}: package is over 20 MB.`);
  return errors;
}

async function listFiles(dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) out.push(full);
    else if (entry.isDirectory()) out.push(...await listFiles(full));
    else out.push(full);
  }
  return out;
}

const withoutMutable = (version) => Object.fromEntries(Object.entries(version).filter(([key]) => key !== "yanked" && !DERIVED_FIELDS.includes(key)));

// An organization cannot open a pull request: its members do, or whoever can push a branch to the catalogue itself
// (GitHub hides private members). Both signals only speak for the organization that owns the catalogue, so any other
// organization listed as maintainer gives no right here.
const ORGANIZATION_ASSOCIATIONS = new Set(["OWNER", "MEMBER"]);

// Changes that only the plugin's maintainers may make, and versions that can never be rewritten.
export function checkChange(base, head, author, { association = "", ownBranch = false, organization = "" } = {}) {
  const logins = [author, ownBranch === true || ORGANIZATION_ASSOCIATIONS.has(association) ? organization : ""].filter(Boolean).map((login) => String(login).toLowerCase());
  const errors = [];
  for (const [id, entry] of Object.entries(head)) {
    const before = base[id];
    const touched = !before || JSON.stringify(before.meta) !== JSON.stringify(entry.meta) || JSON.stringify(before.versions) !== JSON.stringify(entry.versions);
    if (!touched) continue;
    const owners = (before || entry).meta?.maintainers || [];
    if (!owners.some((login) => logins.includes(String(login).toLowerCase()))) errors.push(`plugins/${id}: only its maintainers (${owners.join(", ") || "none"}) can change it; ${author || "unknown"} is not listed.`);
    for (const old of before?.versions || []) {
      const now = entry.versions.find((version) => version.file === old.file);
      if (!now) errors.push(`plugins/${id}/versions/${old.file}: published versions cannot be removed (mark them "yanked": true instead).`);
      else if (JSON.stringify(withoutMutable(now)) !== JSON.stringify(withoutMutable(old))) errors.push(`plugins/${id}/versions/${old.file}: published versions are immutable.`);
    }
  }
  for (const id of Object.keys(base)) if (!head[id]) errors.push(`plugins/${id}: removing a plugin is done by the catalogue maintainers.`);
  return errors;
}

// Versions added or changed by a pull request (commit or derived fields): only these need their package checked.
export function changedVersions(base, head) {
  const out = [];
  for (const [id, entry] of Object.entries(head)) {
    for (const version of entry.versions) {
      const old = base[id]?.versions.find((item) => item.file === version.file);
      const derivedChanged = old && DERIVED_FIELDS.some((key) => JSON.stringify(old[key]) !== JSON.stringify(version[key]));
      if (!old || old.commit !== version.commit || derivedChanged) out.push({ id, version: { ...version, repository: entry.meta.repository } });
    }
  }
  return out;
}

// index.json read by Noyau: versions sorted oldest first (Noyau installs the last one), yanked versions left out.
export function buildIndex(catalog) {
  const plugins = {};
  for (const [id, { meta, versions }] of Object.entries(catalog).sort(([a], [b]) => a.localeCompare(b))) {
    const listed = versions.filter((version) => !version.yanked).sort((a, b) => compareVersions(a.version, b.version));
    if (!listed.length) continue;
    plugins[id] = {
      name: meta.name, description: meta.description, repository: meta.repository, categories: meta.categories, maintainers: meta.maintainers,
      versions: listed.map((version) => ({
        version: version.version, source: { git: `${meta.repository}.git`, commit: version.commit }, license: version.license, noyau: version.noyau, permissions: version.permissions, publishedAt: version.publishedAt,
        ...(version.contributes ? { contributes: version.contributes } : {}), ...(version.icon ? { icon: version.icon } : {}),
      })),
    };
  }
  return { format: 1, plugins };
}

export const serializeIndex = (index) => Buffer.from(`${JSON.stringify(index, null, 2)}\n`);
export const signIndex = (bytes, privateKeyPem) => crypto.sign(null, bytes, crypto.createPrivateKey(privateKeyPem)).toString("base64");
export const verifyIndex = (bytes, signature, publicKeyPem) => crypto.verify(null, bytes, crypto.createPublicKey(publicKeyPem), Buffer.from(signature.trim(), "base64"));
