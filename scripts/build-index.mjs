#!/usr/bin/env node
// Rebuilds index.json from plugins/ and, with REGISTRY_SIGNING_KEY (PEM) set, signs it into index.json.sig.
// The signature must verify against keys/registry.pub, the key embedded in Noyau.
import fs from "node:fs/promises";
import path from "node:path";
import { buildIndex, checkEntry, readCatalog, serializeIndex, signIndex, verifyIndex } from "./lib.mjs";

const root = path.resolve(import.meta.dirname, "..");
const catalog = await readCatalog(root);
const errors = Object.entries(catalog).flatMap(([id, entry]) => checkEntry(id, entry));
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
const bytes = serializeIndex(buildIndex(catalog));
await fs.writeFile(path.join(root, "index.json"), bytes);
const key = process.env.REGISTRY_SIGNING_KEY;
if (key) {
  const signature = signIndex(bytes, key);
  if (!verifyIndex(bytes, signature, await fs.readFile(path.join(root, "keys", "registry.pub"), "utf8"))) { console.error("Signing key does not match keys/registry.pub."); process.exit(1); }
  await fs.writeFile(path.join(root, "index.json.sig"), `${signature}\n`);
}
console.log(`index.json: ${Object.keys(JSON.parse(bytes).plugins).length} plugin(s)${key ? ", signed" : ""}.`);
