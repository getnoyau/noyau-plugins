# Noyau plugin catalogue

The signed list of community plugins that Noyau offers in **Administration › Plugins › Install › Noyau catalogue**.

Noyau downloads `index.json` and `index.json.sig` from this repository. It checks the Ed25519 signature against the key built into Noyau, then installs the exact commit listed. A plugin is never fetched from a branch, so a later push to a plugin repository changes nothing until a new version is added here.

## Publish a plugin

1. Start from [noyau-plugin-template](https://github.com/getnoyau/noyau-plugin-template). Validate it locally with `npx noyau-plugin validate`, then try it in Noyau (Install › Git).
2. Push a commit of your public repository and copy its full 40-character hash.
3. Open a pull request here that adds:

```text
plugins/<id>/plugin.json
plugins/<id>/versions/<version>.json
```

`plugin.json`:

```json
{
  "id": "standup",
  "name": "Standup",
  "description": "Collects each agent's daily standup into one note.",
  "repository": "https://github.com/you/noyau-standup",
  "maintainers": ["your-github-login"],
  "categories": ["productivity"],
  "network": { "api.example.org": "Posts the summary to the team chat." }
}
```

`versions/1.0.0.json`:

```json
{
  "version": "1.0.0",
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "license": "MIT",
  "noyau": ">=0.286.0",
  "permissions": ["notes:read", "network:api.example.org"],
  "publishedAt": "2026-12-03T00:00:00Z",
  "contributes": { "views": 1, "tools": 2 },
  "icon": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\">…</svg>"
}
```

`contributes` counts each kind of contribution in the manifest (`views`, `widgets`, `tools`…), and `icon` is the text of the manifest's SVG icon (`null` without one, 16 KB max). Noyau shows them in its catalogue before installation. If they are wrong or missing, the check prints the exact values to paste.

For a new version, add one more file under `versions/`. Earlier files never change, except to add or correct `contributes` and `icon`, which are checked again against the pinned commit.

## What the check verifies

The **Validate** workflow runs on every pull request. It uses the scripts of `main`, so a pull request cannot change its own check. It downloads the pinned commit and never runs its code.

| Rule | Detail |
|---|---|
| Ownership | Only logins listed in `maintainers` can change an entry. When `maintainers` lists `getnoyau`, the organization that owns this catalogue, its members can, and so can a pull request whose branch is in this repository rather than in a fork. |
| Immutable versions | A published version file cannot be edited or deleted; set `"yanked": true` to withdraw it. Only `contributes` and `icon` can be added or corrected later. |
| What it adds | `contributes` and `icon` match the manifest and its SVG icon at that commit. |
| Manifest | `noyau-plugin.json` at that commit is valid, and its `id`, `version`, `license`, `noyau` and `permissions` match the entry. |
| Licence | OSI-approved SPDX identifier. |
| Source only | No binaries, no minified bundles, 5 MB per file, 20 MB in total. |
| Images | PNG, JPEG, WebP and AVIF only, under `ui/` or `assets/`, checked by their signature: 512 KB per image, 10 MB of images per version. SVG is read as text. |
| Network | Every `network:<host>` permission has a reason in `plugin.json`. |
| Reserved names | The `noyau-` prefix is reserved for plugins hosted by `github.com/getnoyau`. |

A catalogue maintainer then reviews the code and the permissions before merging. The catalogue lowers risk but does not make a plugin safe. Noyau still shows every permission before installation.

## How the index is signed

After a merge, the **Publish index** workflow runs `scripts/build-index.mjs`. It signs `index.json` with the `REGISTRY_SIGNING_KEY` secret and commits the signed index. The matching public key is `keys/registry.pub`, which is also built into Noyau. Pull requests from forks never receive the secret.

## Report a plugin

Open an issue with the **Report a plugin** form. For a vulnerability in a plugin, write to the plugin's maintainers. For a vulnerability in Noyau itself, use [GitHub's private reporting](https://github.com/getnoyau/noyau/security/advisories/new).

## Licence

Catalogue scripts: MIT. Each plugin keeps its own licence.
