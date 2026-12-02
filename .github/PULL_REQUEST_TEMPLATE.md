<!-- One plugin per pull request. Read README.md first. -->

**Plugin:** `<id>` version `<x.y.z>`

- [ ] `plugins/<id>/plugin.json` lists me in `maintainers` (new plugin) or I am already listed.
- [ ] `versions/<x.y.z>.json` pins the full 40-character commit, and that commit is pushed to the public repository.
- [ ] `license`, `noyau` and `permissions` match `noyau-plugin.json` at that commit.
- [ ] Every `network:` host has a reason in `plugin.json` → `network`.
- [ ] I tried this exact commit in Noyau (Administration › Plugins › Install › Git).
- [ ] The repository ships readable source: no binaries, no minified bundles, no secrets.

**What changed for users:**

**Why each permission is needed:**
